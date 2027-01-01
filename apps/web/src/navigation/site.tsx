// 画面を移る仕組みの、中心（DK-0138・DK-0139）。ルーター（TanStack Router。DK-0003）を読むのは、このフォルダだけ。
// 画面と枠は、link.tsx（リンク・移る）と here.ts（いまの所）だけを使う。
//
// - どの画面かを決めるのは、住所の表（packages/domain の pages.ts）だけ。ルーターの木は、同じ表から作る（合っているかは、試験が見る）。
// - `?` は、ルーターには、1本の文字のまま持たせる（ルーターの書き方では、並びの `,` が崩れ、知らない名前の順も変わる）。
import { changeSheets, crumbsOf, cut, nameOf, PAGE_KEYS, type PageAddress, type PageKey, PAGES, readAddress, type Sheet, SHEETS } from '@eliterundb/domain';
import { type AnyRoute, type BlockerFn, createBrowserHistory, createRootRoute, createRoute, createRouter, type HistoryLocation, Outlet, rootRouteId, type RouterHistory, RouterProvider, useLoaderData } from '@tanstack/react-router';
import { createContext, type ReactNode, useMemo } from 'react';
import { nowhere, rest } from '../ui/hand-off.ts';
import { closeTop } from '../ui/layers.tsx';
import { type Fresh, withoutHash } from './fresh.ts';
import { leaving } from './leaving.ts';
import { SHEET_PANE, Spots } from './spots.ts';

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** 来た所の住所（`#` は除く）。 */
    from?: string;
    /** 重ねた入れ物（下から）の1つずつを、開いた所の番号（`depth`）。null なら、足して開いたのではない（住所を直接開いた、など）。 */
    over?: readonly (number | null)[];
  }
}

/** いまの所。 */
export type Here = PageAddress & {
  /** 履歴の1件の鍵。 */
  readonly key: string;
  /** サイトの中で、いくつ移ってきたか。0 なら、戻る先は、サイトの外か、無い。 */
  readonly depth: number;
  readonly from: string | null;
  /** `sheets` と同じ並び。その入れ物を開いた所の番号。無ければ null。 */
  readonly over: readonly (number | null)[];
};

type Part<Props = object> = (props: Props) => ReactNode;
/** 画面ごとの束。 */
export type Screens = { readonly [Page in PageKey]: () => Promise<Part> };
/** 画面が替わっても残る、外側の束（DK-0200）。名前は、住所の表の `shell` と同じ。無い名前なら、画面は、じかに枠の中に入る。`children`：いまの画面。 */
export type Shells = Readonly<Record<string, () => Promise<Part<{ children: ReactNode }>>>>;
/** 重ねて開く入れ物の、中身の束。名前は、住所の表（SHEETS）と同じ。 */
export type SheetParts = Readonly<Record<string, () => Promise<Part>>>;

export type SiteOptions = {
  screens: Screens;
  shells?: Shells;
  /** その画面が、もう作られているか。まだなら、外側（`shells`）の中には入れず、じかに枠の中に出す。 */
  made?: (page: PageKey) => boolean;
  sheets?: SheetParts;
  /** 枠。中に、<Screen /> を1つ置く。 */
  Frame: Part;
  /** 画面と、外側の1つずつを包む物（端末のデータの口など）。`page` は、画面にだけ渡す。ここで落ちても、待っても、枠は残る。 */
  Inside?: Part<{ page?: PageKey; children: ReactNode }>;
  /** 画面の束が届くのを、待っているあいだ。 */
  Waiting: Part;
  /** 画面の束が届かなかった（Unreached）か、画面が描けなかったとき。 */
  Failed: Part<{ error: unknown; again: () => Promise<void> }>;
  fresh: Fresh;
  /** 画面に入るとき（「もう一度」も）に、先に始めておくこと。 */
  entering?: () => void;
  /** その画面の束を、読んでよいか（入室の前は、中の画面を読まない）。null：重ねた入れ物の中身。だめだった画面は、`admit` が読む。 */
  may?: (page: PageKey | null) => boolean;
  history?: RouterHistory;
};

/** 画面の束が、届かなかった。 */
export class Unreached extends Error {
  override name = 'Unreached';
}

/** この長さより早く届けば、前の画面のまま待つ（待っている印を、一瞬だけ出さない）。 */
const PATIENCE = 400;
/** 読み込み直し始めた・よそへ出かけ始めたページが、まだ残っていたら、終わらなかったと見るまで（ms）。 */
const RELOADING = 8000;
/** 頼んだ「戻る・進む」が、遅い端末でも、もう届いているはずの時間（ms）。 */
const SLOW = 1000;
/** よそへ出かけるときの、束の取りやめと、出かける合図が、出そろうまで（ms）。Safari の「戻る」では、合図が、取りやめより、数ミリ秒おくれる。 */
const SIGNAL = 100;
/**
 * 版が替わっていないのに、束が続けて届かないとき、頼み直す数。はじめの1度は、すぐ。あとは、PAUSE（ms）おき。
 * よそのサイトへの「戻る」が、合図の無いまま始まっていても、ふつうは、そのあいだ（4 秒あまり）に着く。
 */
const TRIES = 5;
const PAUSE = 1000;
/** はじめて届かなかったときから、これを過ぎたら、もう頼み直さない（ms）。長くかかって切れる回線で、待たせ続けない。 */
const TRYING = 20_000;
const after = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 表の道を、ルーターの書き方に（`$public?` → `{-$public}`）。 */
const routerPath = (path: string) => path.replace(/\$(\w+)\?$/, '{-$$$1}');

/** 履歴の1件から、いまの所を読む。 */
export function hereOf({ href, state }: Pick<HistoryLocation, 'href' | 'state'>): Here {
  const at = readAddress(href);
  return { ...at, key: state.__TSR_key ?? '', depth: state.__TSR_index ?? 0, from: state.from ?? null, over: at.sheets.map((_, i) => state.over?.[i] ?? null) };
}

/** 重ねた入れ物（と `#`）を除いた、住所。同じなら、違うのは、入れ物だけ。 */
const underSheets = (href: string) => changeSheets(withoutHash(href), []);

/**
 * now から next へ替わると、中身が消えるのは、下から何枚目からか。0：画面から。1・2：入れ物。何も消えなければ Infinity。
 * `?` の条件と、入れ物の中の切り替えでは、同じ中身のまま。
 */
export function lossOf(now: PageAddress, next: PageAddress): number {
  if (cut(now.href).path !== cut(next.href).path) return 0;
  const kept = now.sheets.findIndex(({ name, id }, i) => next.sheets[i]?.name !== name || next.sheets[i]?.id !== id);
  return kept < 0 ? Number.POSITIVE_INFINITY : kept + 1;
}

/** 領域：ホームのすぐ下。公開記録の画面は、ホームと1つの領域。 */
const RECORDS: readonly PageKey[] = ['home', 'records', 'record', 'submit'];
function areaOf(page: PageKey): PageKey {
  const up = PAGES[page].up as PageKey | undefined;
  if (RECORDS.includes(page)) return 'home';
  return up === undefined || up === 'home' ? page : areaOf(up);
}

/**
 * いまの所に、どう着いたか（UI-DEC-0098。DK-0156）。画面を移る動きは、これで選ぶ。
 * - open：開いたときの、はじめの画面。back：戻る・進むで、前に見ていた所。
 * - called：英字の付いた固定のボタン（`data-calls`）を押した。着いた先の大きな英字が、押した言葉を受ける。
 * - within：同じ領域の中。other：ほかの領域から。
 */
export type Came = 'open' | 'back' | 'called' | 'within' | 'other';

/** before から here への、着き方。again：前に見ていた所か。called：固定のボタンを押したか。 */
export function cameOf(before: Here | null, here: Here, { again, called }: { again: boolean; called: boolean }): Came {
  if (before === null) return 'open';
  if (again) return 'back';
  if (called) return 'called';
  return before.page !== null && here.page !== null && areaOf(before.page) === areaOf(here.page) ? 'within' : 'other';
}

/** 「← 戻る」の先。name は、ほかの領域か、重ねた入れ物から来たときだけ（UI-DEC-0129）。names：出したことのある入れ物の名前。 */
export function backOf(here: Here, names: ReadonlyMap<string, string>): { href: string; name: string | null } | null {
  if (here.depth > 0 && here.from !== null) {
    const from = readAddress(here.from);
    const sheet = from.sheets.at(-1);
    if (sheet) return { href: from.href, name: names.get(from.href) ?? SHEETS[sheet.name]?.title ?? null };
    const far = from.page !== null && here.page !== null && from.page !== 'home' && areaOf(from.page) !== areaOf(here.page);
    return { href: from.href, name: far && from.page ? nameOf(from.page, from.id) : null };
  }
  const parent = here.page === null ? '/' : crumbsOf(here.page, here.id).at(-2)?.href;
  return parent === undefined ? null : { href: parent, name: null };
}

/** 書きかけ1つ。level：どこの物か（0 は画面、1・2 は入れ物）。given：消してよいと、答えてもらった（移り終わるまで）。saved：保存し終わった。 */
type Draft = { readonly level: number; given: boolean; saved: boolean };
type GoOptions = { replace?: boolean; went?: () => void };

const stateOf = (from: string | null, over: Here['over']) => ({ ...(from === null ? {} : { from }), ...(over.length ? { over } : {}) });
const focused = () => document.activeElement as HTMLElement | null;
/** 入れ物の中の位置を、覚える名前（`data-pane`）。 */
export const paneOf = ({ name, id }: Pick<Sheet, 'name' | 'id'>) => `${SHEET_PANE}${name}.${id ?? ''}`;

export class Site {
  readonly fresh: Fresh;
  readonly spots = new Spots();
  readonly router;
  /** 画面と、入れ物の中身の、1つずつを包む物。 */
  readonly Inside: Part<{ page?: PageKey; children: ReactNode }>;
  /** 出したことのある入れ物の名前（住所 → 名前）。「← 戻る」に使う。本人の付けた名前も入るので、履歴には書かない（DK-0139）。 */
  readonly names = new Map<string, string>();
  readonly #screens: Screens;
  /** その画面が入る、外側の名前。外側の束が無いか、画面が、まだ作られていなければ、undefined（じかに枠の中）。 */
  readonly #shellOf: (page: PageKey) => string | undefined;
  readonly #shells: Shells;
  /** 届いている束（画面と、外側）。 */
  readonly #ready = new Map<string, Part<never>>();
  readonly #sheets: SheetParts;
  readonly #sheetReady = new Map<string, Part>();
  readonly #sheetComing = new Map<string, Promise<Part>>();
  readonly #entering: () => void;
  readonly #may: (page: PageKey | null) => boolean;
  /** いま、画面に出ている所。住所が先に替わり、束を待っているあいだは、前の所のまま。 */
  #shown: Here | null = null;
  /** 自分で戻し始めて、まだ着いていない。 */
  #leaving = false;
  #tired: ReturnType<typeof setTimeout> | undefined;
  /** 止めた戻るのずれを、見に行く（#steady）。 */
  #calm: ReturnType<typeof setTimeout> | undefined;
  /** 自分で動く前に、そのずれが直るのを待っている（#straight）。 */
  #turn: ReturnType<typeof setTimeout> | undefined;
  /** 着いてから・待ち終わってから、すること。 */
  #later: (() => void)[] = [];
  /** 戻る操作を止めた。住所は、もとのまま。 */
  #held = false;
  /** 足した1件が、まだ画面に出ていないとき、その1つ下の鍵。 */
  #unseen: string | null = null;
  #asked = false;
  /** ページごと、よそへ出かけ始めた時（ページを開いてからの ms。戻らない時計）。 */
  #left = Number.NEGATIVE_INFINITY;
  /** 出ている画面に、どう着いたか。 */
  #came: Came = 'open';
  /** いまの移動は、固定のボタンを押したものか。 */
  #called = false;
  readonly #drafts = new Set<Draft>();
  /** いま押したリンク。 */
  #pressed: HTMLElement | null = null;
  /** 入れ物（下から1・2）を開いた物。閉じたら、焦点を戻す。 */
  readonly #openers: (HTMLElement | null)[] = [];

  constructor({ screens, shells = {}, made = () => true, sheets = {}, Frame, Inside = ({ children }) => children, Waiting, Failed, fresh, entering = () => {}, may = () => true, history = createBrowserHistory() }: SiteOptions) {
    this.fresh = fresh;
    this.Inside = Inside;
    this.#screens = screens;
    this.#shells = shells;
    this.#shellOf = (page) => {
      const { shell } = PAGES[page];
      return shell !== undefined && Object.hasOwn(shells, shell) && made(page) ? shell : undefined;
    };
    this.#sheets = sheets;
    this.#entering = entering;
    this.#may = may;
    const root = createRootRoute({
      beforeLoad: ({ location }): { here: Here } => ({ here: hereOf(location) }),
      component: Frame,
      notFoundComponent: () => null, // 表に無い道は、枠が、here を見て出す
      // 枠そのものが描けないときは、画面が描けないときと違って、残る物が無い。いちばん外（入口）に渡す。
      errorComponent: ({ error }) => {
        throw error;
      },
    });
    // 読んではいけないあいだも、もう届いている束は渡す：覆っているあいだに、番号だけが違う所へ戻っても、下の画面は外れない。
    const partOf = (page: PageKey, name: string) => (may(page) ? this.part(name, () => this.#load(name)) : this.#ready.get(name));
    const pageOf = <T extends AnyRoute>(page: PageKey, parent: T) =>
      createRoute({
        getParentRoute: () => parent,
        path: routerPath(PAGES[page].path),
        loader: () => {
          entering();
          return partOf(page, `page.${page}`);
        },
        component: function Page() {
          // 束は、ルーターから受け取る。じかに `#ready` を見ると、届く前に1度描かれたとき（入れるようになった、その時）、届いても、描き直されない。
          const Screen: Part | undefined = useLoaderData({ strict: false });
          return Screen ? (
            <Inside page={page}>
              <Screen />
            </Inside>
          ) : null;
        },
        // 番号が別の物になったら、作り直す。番号が、無くてもよい画面は、1つの画面のまま（一覧と、選んだ物）。
        ...(PAGES[page].path.endsWith('?') ? {} : { remountDeps: ({ params }: { params: unknown }) => params }),
      });
    /** 外側は、道の無い親。中の画面が替わっても、この1つが残る。 */
    const around = (shell: string) => {
      const pages = PAGE_KEYS.filter((page) => this.#shellOf(page) === shell);
      const parent = createRoute({
        getParentRoute: () => root,
        id: `shell.${shell}`,
        loader: () => partOf(pages[0] as PageKey, `shell.${shell}`),
        component: function Shell() {
          const Around: Part<{ children: ReactNode }> | undefined = useLoaderData({ strict: false });
          return Around ? (
            <Inside>
              <Around>
                <Outlet />
              </Around>
            </Inside>
          ) : null;
        },
      });
      return parent.addChildren(pages.map((page) => pageOf(page, parent)));
    };
    const alone = PAGE_KEYS.filter((page) => this.#shellOf(page) === undefined);
    this.router = createRouter({
      routeTree: root.addChildren([...alone.map((page) => pageOf(page, root)), ...Object.keys(shells).map(around)]),
      history,
      parseSearch: (raw) => ({ raw }),
      stringifySearch: ({ raw }) => (typeof raw === 'string' ? raw : ''),
      scrollRestoration: () => false, // 位置は、spots.ts が持つ
      disableGlobalCatchBoundary: true,
      defaultPendingComponent: Waiting,
      defaultPendingMs: 0, // 開いたときは、枠を先に出す。最初の画面が出たら、PATIENCE に替える
      defaultPendingMinMs: 0,
      defaultErrorComponent: ({ error }) => <Failed error={error} again={this.#again} />,
    });
    history.subscribe(({ action, location }) => {
      // これから出る入れ物の中身は、前に届かなかったのなら、取りに行き直す（開いたままの物は、「もう一度」）。
      for (const { name, id } of readAddress(location.href).sheets) if (!this.#shown?.sheets.some((one) => one.name === name && one.id === id)) this.#sheetComing.delete(name);
      const held = this.#held;
      this.#held = false;
      if (held || action.type === 'PUSH' || action.type === 'REPLACE') return;
      this.#unseen = null;
      this.#landed();
    });
    history.block({ blockerFn: this.#popped, enableBeforeUnload: () => this.#unsaved(0) });
    const leaves = () => void (this.#left = performance.now());
    window.addEventListener('beforeunload', leaves);
    // Safari は、よそのサイトへのリンクでは、上を出さない（iPhone・iPad では、いつも）。よそのサイトへの「戻る」では、どちらも無い。
    if ('navigation' in window) {
      window.navigation.addEventListener('navigate', ({ destination, downloadRequest }) => {
        if (!destination.sameDocument && downloadRequest === null) leaves();
      });
    }
    // 出かけた先から戻って、ページがそのまま出た。
    window.addEventListener('pageshow', ({ persisted }) => {
      if (persisted) this.#left = Number.NEGATIVE_INFINITY;
    });
  }

  /** ページごと、よそへ出かけるところか。出かけられずに残っても、知らされないので、しばらくしたら、残ったと見る。 */
  #going() {
    return performance.now() - this.#left < RELOADING;
  }

  /** よそへ出かけるところなら、残ったと分かるまで待つ。返すもの：出かけるところだったか。 */
  async #stayed() {
    await after(SIGNAL);
    const leaving = this.#going();
    while (this.#going()) await after(SIGNAL);
    return leaving;
  }

  /** 画面（`page.`）か、外側（`shell.`）の束を、読む。届いていれば、すぐ終わる。 */
  async #load(name: string): Promise<Part<never>> {
    const [kind, one = ''] = name.split('.');
    const part = this.#ready.get(name) ?? (await (kind === 'shell' ? this.#shells[one] : this.#screens[one as PageKey])?.());
    if (!part) throw new Error(`束が、ありません（${name}）`);
    this.#ready.set(name, part);
    return part;
  }

  /**
   * あとから読む束を、読む。届かなければ：
   * 1. ページごと、よそへ出かけるところなら、待つ。Firefox と Safari は、出かけ始めると、読みかけの物を取りやめる。そこで読み込み直すと、
   *    出かけるのを、止めてしまう。出かけられずに残ったら、はじめから頼み直す。
   * 2. サイトの版が、開いたときのままなら、束はあるので、しばらく頼み直す。Safari は、よそのサイトへの「戻る」では、合図を出さないので、すぐには、読み込み直さない。
   * 3. それでも届かないか、新しい版が載っていたら（前の版の束は、消えている）、ページを読み込み直す。1つの版の、1つの束（name）で、1度だけ。
   *    Safari は、束が読む、その先の束が1度届かないと、頼み直しても、もう取りに行かない。
   * 本人が「もう一度」を押したときは、待たせない：1度だけ頼み直して、だめなら、読み込み直す（何度でも）。
   */
  readonly part = async <T,>(name: string, load: () => Promise<T>): Promise<T> => {
    const asked = this.#asked;
    /** 続けて、届かなかった数。時間では見ない：合図の無いまま、間をおいて出かけ直すと、読みかけの頼み直しが、そのたびに取りやめになる。 */
    let lost = 0;
    let since = 0;
    for (;;) {
      let cause: unknown;
      try {
        return await load();
      } catch (error) {
        cause = error;
      }
      lost++;
      if (lost === 1) since = performance.now();
      let left = await this.#stayed();
      const found = left ? 'same' : await this.fresh.look(true);
      left ||= (found === 'unknown' || this.#going()) && (await this.#stayed()); // 見に行った答えも、取りやめになる。答えを待つあいだに、出かけ始めることもある
      if (left) {
        lost = 0;
        continue;
      }
      if (found === 'same' && (lost === 1 || (!asked && lost <= TRIES && performance.now() - since < TRYING))) {
        if (lost > 1) await after(PAUSE);
        continue;
      }
      let reloading = asked && found !== 'unknown';
      if (reloading) this.fresh.reload();
      else if (found !== 'unknown') reloading = this.fresh.once(name, () => this.#free() && this.#wants(name));
      if (reloading) await after(RELOADING);
      throw new Unreached('束が、届きませんでした', { cause });
    }
  };

  /** 束を頼んだ所に、まだ居るか（待つあいだに、別の画面へ移ったり、入れ物を閉じたりしていないか）。 */
  #wants(name: string) {
    const { page, sheets } = readAddress(this.router.history.location.href);
    const [kind, one = ''] = name.split('.');
    if (kind === 'page') return one === page;
    if (kind === 'shell') return page !== null && this.#shellOf(page) === one;
    if (kind !== 'sheet') return true;
    return SHEETS[one] ? sheets.some((open) => open.name === one) : !this.#may(page); // 住所に出ない入れ物は、入口（中の画面を読めないあいだだけ、出ている）
  }
  /** かってに読み込み直してよいか。書きかけがあるとき・よそへ出かけるところなら、しない。 */
  readonly #free = () => !this.#unsaved(0) && !this.#going();
  /** 新しい版があれば、ページを、1度だけ、読み込み直す（fresh.ts）。返すもの：読み込み直し始めたか。 */
  readonly reloadOnce = (what: string) => this.fresh.reloadOnce(what, this.#free);

  /** 「もう一度」：いまの画面を、束から読み直して、描き直す。 */
  readonly #again = async () => {
    this.#asked = true;
    try {
      await this.router.invalidate(); // 束を読み始めるのは、すぐとは限らない（ブラウザで違う）ので、終わるまで立てておく
    } finally {
      this.#asked = false;
    }
  };

  /** 中に入れるようになった：いまの住所の画面に、入り直す（束を読む。もう届いている画面は、作り直されない）。枠まで入り直すと、束が届くまで、枠ごと隠れる。 */
  readonly admit = () => void this.router.invalidate({ forcePending: true, filter: ({ routeId }) => routeId !== rootRouteId });

  async #loadSheet(name: string): Promise<Part> {
    const load = this.#sheets[name];
    if (!load) throw new Error(`入れ物の中身が、ありません（${name}）`);
    const part = await load();
    this.#sheetReady.set(name, part);
    return part;
  }
  /** 入れ物の中身。まだ届いていなければ、待つ物（いつも同じ1つ）。 */
  readonly sheet = (name: string): Part | Promise<Part> => {
    const ready = this.#sheetReady.get(name);
    if (ready) return ready;
    const coming = this.#sheetComing.get(name) ?? this.part(`sheet.${name}`, () => this.#loadSheet(name));
    this.#sheetComing.set(name, coming);
    return coming;
  };
  /** 画面の中の「もう一度」：`part` と同じ。本人が押したので、待たせない（1度だけ頼み直して、だめなら、ページを読み込み直す）。 */
  readonly partAgain: Site['part'] = async (name, load) => {
    this.#asked = true;
    try {
      return await this.part(name, load);
    } finally {
      this.#asked = false;
    }
  };
  /** 入れ物の中の「もう一度」。 */
  readonly sheetAgain = async (name: string) => {
    this.#entering();
    this.#sheetComing.delete(name);
    this.#asked = true;
    try {
      await this.sheet(name);
    } catch {
      // 訳は、描き直した所に出る
    } finally {
      this.#asked = false;
    }
  };

  /** 移りそうな所の束を、先に読んでおく。届かなくても、押すまでは、何もしない。 */
  readonly preload = (to: string) => {
    const { page, sheets } = readAddress(to);
    const shell = page && this.#shellOf(page);
    if (page && this.#may(page)) for (const name of [`page.${page}`, ...(shell ? [`shell.${shell}`] : [])]) this.#load(name).catch(() => {});
    if (this.#may(null)) for (const { name } of sheets) if (!this.#sheetReady.has(name)) this.#loadSheet(name).catch(() => {});
  };

  /** 出ている画面が、いまの住所の画面か（移っている途中ではないか）。 */
  #settled() {
    return this.#shown !== null && this.#shown.key === (this.router.history.location.state.__TSR_key ?? '');
  }

  /** リンクを押した。閉じたとき・やめたときに、焦点を戻す。 */
  press(link: HTMLAnchorElement) {
    this.spots.press(link);
    this.#pressed = link;
    queueMicrotask(() => (this.#pressed = null));
  }

  /**
   * 移る。重ねる入れ物だけが違う住所なら、開く（足す）・中身を替える（置き換える）・閉じる（開く前へ戻る）を、ここで見分ける。
   * went：動き出したときに呼ぶ（書きかけがあって、やめたときは、呼ばない）。
   */
  readonly go = (to: string, options: GoOptions = {}) => this.#go(readAddress(to), options, this.#pressed ?? focused());

  #go(next: PageAddress, { replace = false, went }: GoOptions, pressed: HTMLElement | null) {
    if (this.#leaving || this.#turn !== undefined) {
      this.#later.push(() => this.#go(next, { replace, ...(went && { went }) }, pressed));
      return;
    }
    const { location } = this.router.history;
    if (next.href === location.href) {
      if (this.#settled() && next.sheets.length === 0) window.scrollTo(0, 0); // いまの所をもう一度押したら、頭へ
      went?.();
      return;
    }
    this.#leave(lossOf(this.#shown ?? hereOf(location), next), pressed, () => {
      this.#move(next, replace, pressed);
      went?.();
    });
  }

  #move(next: PageAddress, replace: boolean, pressed: HTMLElement | null) {
    const { location } = this.router.history;
    this.#called = pressed?.dataset['calls'] !== undefined;
    const now = this.#shown ?? hereOf(location);
    const settled = this.#shown === null || this.#settled();
    // 前に押した行き先が、まだ画面に出ていない。見ていない画面を、履歴に残さない：もとの所なら、やめて戻る。別の所なら、置き換える。
    // 1つ下が、出ている画面とは限らない（ブラウザの戻るの途中で押した・置き換えの途中で押した）。
    const below = this.#unseen === now.key;
    if (below && next.href === now.href) {
      this.#pop(-1);
      return;
    }
    const onlySheets = underSheets(next.href) === underSheets(now.href);
    const more = next.sheets.length - now.sheets.length;
    const lost = lossOf(now, next);
    if (onlySheets && next.sheets.length > 0 && (more > 0 || lost <= next.sheets.length)) this.#openers[more > 0 ? now.sheets.length + 1 : lost] = pressed;
    if (onlySheets && settled && more < 0) {
      this.#closeTo(next);
      return;
    }
    const { state } = location;
    if (onlySheets && next.sheets.length > 0) {
      const known = settled || below;
      const over = next.sheets.map((_, i) => (!known ? null : i < now.sheets.length ? (now.over[i] ?? null) : i === now.sheets.length ? now.depth : null));
      const from = known ? now.from : (state.from ?? null);
      if (more > 0 ? settled || this.#unseen === null : !settled && this.#unseen === null) this.#push(next.href, from, over);
      else this.#replace(next.href, from, over);
    } else if (this.#unseen !== null || replace) this.#replace(next.href, state.from ?? null, next.sheets.length ? (state.over ?? []) : []);
    else this.#push(next.href, withoutHash(location.href), []);
  }

  #push(href: string, from: string | null, over: Here['over']) {
    const { history } = this.router;
    this.#unseen = history.location.state.__TSR_key ?? '';
    history.push(href, stateOf(from, over), { ignoreBlocker: true });
  }
  #replace(href: string, from: string | null, over: Here['over']) {
    this.router.history.replace(href, stateOf(from, over), { ignoreBlocker: true });
  }
  /** 自分で戻る（確かめ済み）。着くまで、ほかの移動は待たせる。 */
  #pop(steps: number) {
    this.#leaving = true;
    clearTimeout(this.#tired);
    this.#tired = setTimeout(() => this.#landed(), SLOW);
    if (steps === -1) this.router.history.back();
    else this.router.history.go(steps);
  }
  /** ブラウザの履歴が、いまの所から、いくつずれているか。 */
  #drift(): number {
    this.router.history.flush(); // 足したばかりの1件が、まだブラウザに届いていないことがある
    const here = this.router.history.location.state.__TSR_index ?? 0;
    const real: unknown = window.history?.state?.__TSR_index;
    return typeof real === 'number' ? here - real : 0;
  }
  /**
   * 止めた戻るのあと：続けて押されると、もとの所へ戻す分が、打ち消されることがある。ずれていたら、直す。
   * 戻す分は、遅い端末では、届くまでにかかる。届く前にもう1つ出すと、行きすぎて、別の画面へ移るので、間を置いてから見る。
   */
  #steady(tries = 5) {
    clearTimeout(this.#calm);
    this.#calm = setTimeout(() => {
      const drift = this.#leaving ? 0 : this.#drift();
      if (drift === 0) return;
      window.history.go(drift);
      if (tries > 1) this.#steady(tries - 1);
    }, SLOW);
  }
  /**
   * 履歴に触るのは、止めた戻るのずれが、直ってから（#steady）。ずれたまま戻ると、行きすぎる。ずれたまま足すと、見ていた画面が履歴から消えて、
   * 次の「戻る」で、住所だけが替わる。待つあいだに頼まれた移動は、そのあとに。
   */
  #straight(act: () => void, tries = 50) {
    clearTimeout(this.#turn);
    if (this.#drift() !== 0 && tries > 0) {
      this.#turn = setTimeout(() => this.#straight(act, tries - 1), 100);
      return;
    }
    this.#turn = undefined;
    act();
    if (!this.#leaving) this.#next();
  }
  #next() {
    for (const next of this.#later.splice(0)) next();
  }
  /** 戻る操作を、止める。 */
  #hold(): true {
    this.#held = true;
    this.#steady();
    return true;
  }
  #landed() {
    this.#leaving = false;
    clearTimeout(this.#tired);
    if (this.#turn !== undefined) return; // 待っていたずれが、直っただけ。動くのは、これから
    if (this.#settled()) for (const draft of this.#drafts) draft.given = false; // 移らなかった（やめた・戻る動きが起きなかった）
    this.#next();
  }

  /** 入れ物を閉じて、next の形にする：開く前の所まで戻り、そこが違う形なら（直接開いた・下も入れ替えた）、置き換えて直す。 */
  #closeTo(next: PageAddress) {
    const { history } = this.router;
    const now = hereOf(history.location);
    const count = next.sheets.length;
    const put = () => {
      const at = hereOf(history.location);
      if (withoutHash(at.href) !== next.href) this.#replace(next.href, at.from, at.over.slice(0, count));
    };
    const base = now.over.slice(count).find((depth) => depth !== null);
    if (typeof base !== 'number') return put();
    this.#later.unshift(put);
    this.#pop(base - now.depth);
  }

  /** 入れ物を閉じる。level：下から何枚目から上を閉じるか（1・2）。 */
  readonly close = (level: number) => {
    const now = this.#shown;
    if (this.#leaving || this.#turn !== undefined || !now || !this.#settled()) return; // 続けて押して、戻りすぎない
    const next = readAddress(changeSheets(withoutHash(now.href), now.sheets.slice(0, level - 1)));
    this.#leave(level, focused(), () => this.#closeTo(next));
  };

  /** 「← 戻る」。サイトの中で移ってきていれば、ブラウザの戻ると同じ、1つ前へ。無ければ、意味の上の親に、置き換える。 */
  readonly back = (parent: string) => {
    const now = this.#shown;
    if (this.#leaving || this.#turn !== undefined || !now || !this.#settled()) return; // 続けて押して、2つ戻らない（サイトの外へ出てしまう）
    const pressed = this.#pressed;
    this.#leave(0, pressed, () => {
      if (now.depth > 0) this.#pop(-1);
      else this.#move(readAddress(parent), true, pressed);
    });
  };

  /** 書きかけがあることを、覚える（unsaved.tsx の useUnsaved）。 */
  draft(level: number): Draft & { drop: () => void } {
    const draft: Draft = { level, given: false, saved: false };
    this.#drafts.add(draft);
    const drop = () => {
      this.#drafts.delete(draft);
      const asked = leaving.shown();
      if (asked && !this.#unsaved(asked.level)) leaving.answer(false); // 尋ねているあいだに、保存し終わった・中身が外れた
    };
    return Object.assign(draft, { drop });
  }
  /** 書きかけがあるか。 */
  readonly writing = () => this.#unsaved(0);
  /** 下から level 枚目から上に、書きかけがあるか（0 は、画面から）。 */
  #unsaved(level: number) {
    return [...this.#drafts].some((draft) => !draft.given && !draft.saved && draft.level >= level);
  }
  /** level 枚目から上の中身を消す前に：書きかけがあれば、尋ねてから。 */
  #leave(level: number, from: HTMLElement | null, act: () => void) {
    if (!this.#unsaved(level)) return this.#straight(act);
    leaving.ask({
      level,
      from,
      go: () => {
        for (const draft of this.#drafts) if (draft.level >= level) draft.given = true;
        this.#straight(act);
      },
    });
  }

  /** サイトの外（ログイン）へ出かける。書きかけがあれば、尋ねてから（ブラウザの尋ねる窓には任せない：WebKit は、よそのサイトへ移るとき、尋ねないことがある）。
   *  asking：尋ねる前に呼ぶ。返すもの：やめたとき、焦点を戻す所。away が返すもの：もう出かけたか。 */
  readonly away = (act: () => void, asking: () => HTMLElement | null): boolean => {
    if (!this.#unsaved(0)) {
      act();
      return true;
    }
    this.#leave(0, asking(), () => {
      act();
      // 出かける途中で止めた・戻ってきたなら、書きかけは、まだある。また守る。
      setTimeout(() => {
        for (const draft of this.#drafts) draft.given = false;
      }, 1000);
    });
    return false;
  };

  /** ブラウザの戻る・進む（スマホの戻る操作も）。true を返すと、もとの所へ戻す。 */
  readonly #popped = ({ currentLocation, nextLocation, action }: Parameters<BlockerFn>[0]): boolean => {
    if (action === 'PUSH' || action === 'REPLACE' || this.#leaving) return false; // 自分で動いた物は、確かめ済み
    const steps = (nextLocation.state.__TSR_index ?? 0) - (currentLocation.state.__TSR_index ?? 0);
    if (steps === 0 || window.history.state === null) return false; // 何番目かが分からない（ページの中の `#` のリンク）。止めても、戻せない
    if (closeTop()) return this.#hold(); // 総合メニューや知らせは、閉じるだけ（DK-0152）
    const lost = lossOf(this.#shown ?? hereOf(currentLocation), readAddress(nextLocation.href));
    if (!this.#unsaved(lost)) return false;
    this.#leave(lost, focused(), () => this.#pop(steps));
    return this.#hold();
  };

  /** 入れ物が閉じ終わったとき、焦点を置く物（部品が聞く）。false：もう置いてあるか、ここで置いた。 */
  readonly focusAfter = (level: number): HTMLElement | false => {
    // Safari では、後ろの候補を押すと、焦点は、候補ではなく、中身の面（<main>）に移る。それも、置いてある所とはみない。
    const placed = !nowhere() && focused()?.tagName !== 'MAIN';
    if (placed) return false;
    const opener = this.#openers[level];
    const back = opener?.isConnected && opener.checkVisibility() ? opener : this.spots.pressed();
    if (back) return back;
    rest();
    return false;
  };

  /** 出ている所の、履歴の1件の鍵。 */
  readonly key = () => this.#shown?.key ?? '';

  /** 外側（DK-0200）の中に出す画面か。 */
  readonly isShelled = (page: PageKey | null): boolean => page !== null && this.#shellOf(page) !== undefined;

  /** 場所の印。同じなら、スクロール・焦点・ヘッダーの出入りを、そのままにする。番号が、無くてもよい画面は、別の物を選んでも、1つの場所。同じ外側に入る画面も。 */
  readonly placeOf = ({ page, id, href }: Pick<Here, 'page' | 'id' | 'href'>): string => {
    if (page === null) return withoutHash(href);
    const shell = this.#shellOf(page);
    if (shell !== undefined) return `+${shell}`;
    return id === null || PAGES[page].path.endsWith('?') ? page : `${page} ${id}`;
  };

  /** here に、どう着いたか。描いている途中（着く前）に聞いても、着いたあとに聞いても、同じ。 */
  readonly came = (here: Here): Came => {
    const before = this.#shown;
    if (before !== null && this.placeOf(before) === this.placeOf(here)) return this.#came;
    return cameOf(before, here, { again: this.spots.has(here.key), called: this.#called });
  };

  /** 画面が替わった、すぐあと（塗る前）に、枠が呼ぶ。返すもの：別の場所に来たか。 */
  arrive(here: Here, main: HTMLElement | null): boolean {
    const before = this.#shown;
    this.#came = this.came(here);
    this.#shown = here;
    if (before?.key === here.key) return false;
    // 移り終わっても残っている書きかけは、また守る（閉じていく入れ物の中の物は、もう外れている。unsaved.tsx）。
    for (const draft of this.#drafts) draft.given = false;
    if (this.#settled()) this.#unseen = null;
    this.router.options.defaultPendingMs = PATIENCE;
    const moved = before === null || this.placeOf(before) !== this.placeOf(here);
    if (moved) this.#openers.length = 0;
    // 深さが同じで、鍵が違えば、前の1件は、置き換えたか、そこから別の道へ進んだか。どちらでも、もう戻れない。
    const instead = before !== null && before.depth === here.depth;
    // 入れ物の開け閉めだけなら、後ろの画面は、いまの位置のまま（開いているあいだに、後ろを動かせる入れ物もある）。
    if (before !== null && underSheets(before.href) === underSheets(here.href)) {
      this.spots.start(here.key, true, here.sheets.map(paneOf), instead);
      return false;
    }
    const known = this.spots.has(here.key);
    if (!known) this.spots.start(here.key, !moved, [], instead);
    if (moved && before !== null) main?.focus({ preventScroll: true });
    // 外側が残り、中の本文だけが替わって戻ったときも、焦点は、押したリンクへ（見つかるまでは、本文が、題に置く）。
    if (known) this.spots.restore(here.key, moved || this.isShelled(here.page));
    else if (moved && before !== null) window.scrollTo(0, 0);
    return moved;
  }
}

/** 前に見ていた1件（`site.key()`）として開くための、履歴の中身。外へ出かけて戻ったときに、位置を戻す。 */
export const resumed = (key: string) => ({ key, __TSR_key: key, __TSR_index: 0 });

export const SiteContext = createContext<Site | null>(null);

export function SiteView({ site }: { site: Site }) {
  const view = useMemo(() => <RouterProvider router={site.router} />, [site]);
  return <SiteContext value={site}>{view}</SiteContext>;
}
