// 画面を移る仕組みの、中心（DK-0136・DK-0137）。ルーター（TanStack Router。DK-0003）を読むのは、このフォルダだけ。
// 画面と枠は、link.tsx（リンク・移る）と here.ts（いまの所）だけを使う。
//
// - どの画面かを決めるのは、住所の表（packages/domain の pages.ts）だけ。ルーターの木は、同じ表から作る（合っているかは、試験が見る）。
// - `?` は、ルーターには、1本の文字のまま持たせる（ルーターの書き方では、並びの `,` が崩れ、知らない名前の順も変わる）。
import { crumbsOf, nameOf, PAGE_KEYS, type PageAddress, type PageKey, PAGES, readAddress } from '@eliterundb/domain';
import { createBrowserHistory, createRootRoute, createRoute, createRouter, type HistoryLocation, type RouterHistory, RouterProvider } from '@tanstack/react-router';
import { createContext, type ReactNode, useMemo } from 'react';
import { type Fresh, withoutHash } from './fresh.ts';
import { Spots } from './spots.ts';

declare module '@tanstack/react-router' {
  interface HistoryState {
    /** 来た所の住所（`#` は除く）。 */
    from?: string;
  }
}

/** いまの所。 */
export type Here = PageAddress & {
  /** 履歴の1件の鍵。 */
  readonly key: string;
  /** サイトの中で、いくつ移ってきたか。0 なら、戻る先は、サイトの外か、無い。 */
  readonly depth: number;
  readonly from: string | null;
};

type Part<Props = object> = (props: Props) => ReactNode;
/** 画面ごとの束。 */
export type Screens = { readonly [Page in PageKey]: () => Promise<Part> };

export type SiteOptions = {
  screens: Screens;
  /** 枠。中に、<Screen /> を1つ置く。 */
  Frame: Part;
  /** 画面の1つずつを包む物（端末のデータの口など）。ここで落ちても、待っても、枠は残る。 */
  Inside?: Part<{ children: ReactNode }>;
  /** 画面の束が届くのを、待っているあいだ。 */
  Waiting: Part;
  /** 画面の束が届かなかった（Unreached）か、画面が描けなかったとき。 */
  Failed: Part<{ error: unknown; again: () => Promise<void> }>;
  fresh: Fresh;
  /** 画面に入るとき（「もう一度」も）に、先に始めておくこと。 */
  entering?: () => void;
  history?: RouterHistory;
};

/** 画面の束が、届かなかった。 */
export class Unreached extends Error {
  override name = 'Unreached';
}

/** この長さより早く届けば、前の画面のまま待つ（待っている印を、一瞬だけ出さない）。 */
const PATIENCE = 400;
const RELOADING = 8000;

/** 表の道を、ルーターの書き方に（`$public?` → `{-$public}`）。 */
const routerPath = (path: string) => path.replace(/\$(\w+)\?$/, '{-$$$1}');

/** 場所の印。同じなら、スクロール・焦点・ヘッダーの出入りを、そのままにする。番号が、無くてもよい画面は、別の物を選んでも、1つの場所。 */
export function placeOf({ page, id, href }: Pick<Here, 'page' | 'id' | 'href'>): string {
  if (page === null) return withoutHash(href);
  return id === null || PAGES[page].path.endsWith('?') ? page : `${page} ${id}`;
}

/** 履歴の1件から、いまの所を読む。 */
export const hereOf = ({ href, state }: Pick<HistoryLocation, 'href' | 'state'>): Here => ({ ...readAddress(href), key: state.__TSR_key ?? '', depth: state.__TSR_index ?? 0, from: state.from ?? null });

/** 領域：ホームのすぐ下。公開記録の画面は、ホームと1つの領域。 */
const RECORDS: readonly PageKey[] = ['home', 'records', 'record', 'submit'];
function areaOf(page: PageKey): PageKey {
  const up = PAGES[page].up as PageKey | undefined;
  if (RECORDS.includes(page)) return 'home';
  return up === undefined || up === 'home' ? page : areaOf(up);
}

/** 「← 戻る」の先。name は、ほかの領域から来たときだけ（UI-DEC-0129）。 */
export function backOf(here: Here): { href: string; name: string | null } | null {
  if (here.depth > 0 && here.from !== null) {
    const from = readAddress(here.from);
    const far = from.page !== null && here.page !== null && from.page !== 'home' && areaOf(from.page) !== areaOf(here.page);
    return { href: from.href, name: far && from.page ? nameOf(from.page, from.id) : null };
  }
  const parent = here.page === null ? '/' : crumbsOf(here.page, here.id).at(-2)?.href;
  return parent === undefined ? null : { href: parent, name: null };
}

export class Site {
  readonly fresh: Fresh;
  readonly spots = new Spots();
  readonly router;
  readonly #screens: Screens;
  readonly #ready = new Map<PageKey, Part>();
  /** いま、画面に出ている所。住所が先に替わり、束を待っているあいだは、前の所のまま。 */
  #shown: Here | null = null;
  #leaving = false;
  /** 足した1件が、まだ画面に出ていない。 */
  #unseen = false;
  #asked = false;

  constructor({ screens, Frame, Inside = ({ children }) => children, Waiting, Failed, fresh, entering, history = createBrowserHistory() }: SiteOptions) {
    this.fresh = fresh;
    this.#screens = screens;
    const root = createRootRoute({
      beforeLoad: ({ location }): { here: Here } => ({ here: hereOf(location) }),
      component: Frame,
      notFoundComponent: () => null, // 表に無い道は、枠が、here を見て出す
      // 枠そのものが描けないときは、画面が描けないときと違って、残る物が無い。いちばん外（入口）に渡す。
      errorComponent: ({ error }) => {
        throw error;
      },
    });
    const pages = PAGE_KEYS.map((page) =>
      createRoute({
        getParentRoute: () => root,
        path: routerPath(PAGES[page].path),
        loader: () => {
          entering?.();
          return this.part(() => this.#load(page));
        },
        component: () => {
          const Screen = this.#ready.get(page);
          return Screen ? (
            <Inside>
              <Screen />
            </Inside>
          ) : null;
        },
        // 番号が別の物になったら、作り直す。番号が、無くてもよい画面は、1つの画面のまま（一覧と、選んだ物）。
        ...(PAGES[page].path.endsWith('?') ? {} : { remountDeps: ({ params }: { params: unknown }) => params }),
      }),
    );
    this.router = createRouter({
      routeTree: root.addChildren(pages),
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
    history.subscribe(({ action }) => {
      this.#leaving = false;
      if (action.type !== 'REPLACE') this.#unseen = action.type === 'PUSH'; // 見ている所の置き換えは、見た物とみる
    });
  }

  /** 画面の束を、読む。届いていれば、すぐ終わる。 */
  async #load(page: PageKey) {
    if (!this.#ready.has(page)) this.#ready.set(page, await this.#screens[page]());
  }

  /**
   * あとから読む束を、読む。届かなければ、サイトにつながるかぎり、その住所を1度だけ、読み込み直す：新しい版が載って、
   * 前の版の束が消えたのなら、今の版が届く（ブラウザは、1度届かなかった束を、覚えたままにすることがあるので、同じ版でも、読み込み直す）。
   * 本人が「もう一度」を押したときは、何度でも。
   */
  readonly part = async <T,>(load: () => Promise<T>): Promise<T> => {
    const asked = this.#asked;
    try {
      return await load();
    } catch (cause) {
      let reloading: boolean;
      if (asked) {
        reloading = (await this.fresh.look(true)) !== 'unknown';
        if (reloading) this.fresh.reload();
      } else reloading = await this.fresh.reloadOnce(this.router.history.location.href, true);
      if (reloading) await new Promise((resolve) => setTimeout(resolve, RELOADING));
      throw new Unreached('束が、届きませんでした', { cause });
    }
  };

  /** 「もう一度」：いまの画面を、束から読み直して、描き直す。 */
  readonly #again = async () => {
    this.#asked = true;
    try {
      await this.router.invalidate(); // 束を読み始めるのは、すぐとは限らない（ブラウザで違う）ので、終わるまで立てておく
    } finally {
      this.#asked = false;
    }
  };

  /** 移りそうな所の束を、先に読んでおく。届かなくても、押すまでは、何もしない。 */
  readonly preload = (to: string) => {
    const { page } = readAddress(to);
    if (page) this.#load(page).catch(() => {});
  };

  /** 出ている画面が、いまの住所の画面か（移っている途中ではないか）。 */
  #settled() {
    return this.#shown !== null && this.#shown.key === (this.router.history.location.state.__TSR_key ?? '');
  }

  readonly go = (to: string, { replace = false }: { replace?: boolean } = {}) => {
    const { href } = readAddress(to);
    const { history } = this.router;
    const { location } = history;
    if (href === location.href) {
      if (this.#settled()) window.scrollTo(0, 0); // いまの所をもう一度押したら、頭へ
      return;
    }
    // 前に押した行き先が、まだ画面に出ていない。見ていない画面を、履歴に残さない：もとの所なら、やめて戻る。別の所なら、置き換える。
    if (this.#unseen && href === this.#shown?.href) history.back();
    else if (this.#unseen || replace) history.replace(href, location.state.from === undefined ? {} : { from: location.state.from });
    else history.push(href, { from: withoutHash(location.href) });
  };

  /** 「← 戻る」。サイトの中で移ってきていれば、ブラウザの戻ると同じ、1つ前へ。無ければ、意味の上の親に、置き換える。 */
  readonly back = (parent: string) => {
    if (this.#leaving || !this.#settled()) return; // 続けて押して、2つ戻らない（サイトの外へ出てしまう）
    if (this.#shown && this.#shown.depth > 0) {
      this.#leaving = true;
      setTimeout(() => (this.#leaving = false), 1000);
      this.router.history.back();
    } else this.go(parent, { replace: true });
  };

  /** 画面が替わった、すぐあと（塗る前）に、枠が呼ぶ。返すもの：別の場所に来たか。 */
  arrive(here: Here, main: HTMLElement | null): boolean {
    const before = this.#shown;
    this.#shown = here;
    if (before?.key === here.key) return false;
    if (this.#settled()) this.#unseen = false;
    this.router.options.defaultPendingMs = PATIENCE;
    const moved = before === null || placeOf(before) !== placeOf(here);
    const known = this.spots.has(here.key);
    if (!known) this.spots.start(here.key, !moved);
    if (moved && before !== null) main?.focus({ preventScroll: true });
    if (known) this.spots.restore(here.key, moved);
    else if (moved && before !== null) window.scrollTo(0, 0);
    return moved;
  }
}

export const SiteContext = createContext<Site | null>(null);

export function SiteView({ site }: { site: Site }) {
  const view = useMemo(() => <RouterProvider router={site.router} />, [site]);
  return <SiteContext value={site}>{view}</SiteContext>;
}
