// ルートを直している画面1つ分の、下書きと保存（DK-0211）。画面ごとに、1つ作る。画面も、地図も、知らない。
//
// - 直した姿は、変わるたびに `keep` に渡す（引っ張っている途中は、離したとき）。下書きは、はじめて変わったときに、1件できる。
// - 自分の下書きに書くのは、そこに、自分が最後に書いた（読んだ）ものが、そのままあるときだけ。ほかのタブ・ほかの端末の分が
//   入っていれば、触らずに、自分の分を、新しい下書きにする。
// - 保存は、版・ルート・下書きの片付けを、1つの取引で行う。今の版が、画面の見ていた版でなければ、何も書かずに、そう返す。
// - 書く・保存するは、1つずつ、頼まれた順に行う。
import {
  epochMsSchema,
  newId,
  ROUTE_LIMITS,
  sameStops,
  type EpochMs,
  type Route,
  type RouteDraft,
  type RouteDraftId,
  type RouteId,
  type RouteStop,
  type RouteVersion,
  type RouteVersionId,
  type RouteVersionRef,
} from '@eliterundb/domain';
import type { Records, RecordsHand } from '../store/records.ts';

/** 直しはじめる姿。`base`：画面が読み込んだ版（新しいルートなら null）。`draft`：続きから直す下書き（直しかけ・別案・AI の案）。 */
export interface RouteStart {
  readonly base: RouteVersionRef | null;
  readonly stops: readonly RouteStop[];
  readonly draft?: RouteDraft;
}

export interface KeeperSetup {
  readonly records: Pick<Records, 'together' | 'list' | 'putAside'>;
  /** 待たせている下書きを、いま送る（`Device.sendDrafts`）。 */
  readonly send: () => void;
  readonly now?: () => EpochMs;
}

/**
 * 保存の答え。
 * - `saved`：新しい版ができて、今の版になった。`same`：今の版と同じ中身なので、版は作らなかった。
 * - `moved`：今の版が、直しはじめたときの版ではない。何も書いていない。`current` は、今の版（この端末に、まだ無ければ null）。
 *   本人が「今のルートを、これに替える」と答えたら、`save({ over: route.currentVersion })`。
 * - `gone`：ルートが、消されている。何も書いていない。残すなら `saveAsNew`。
 * - `aside`：別案にした。
 */
export type Saved =
  | { readonly type: 'saved' | 'same'; readonly route: Route; readonly version: RouteVersion }
  | { readonly type: 'moved'; readonly route: Route; readonly current: RouteVersion | null }
  | { readonly type: 'gone' }
  | { readonly type: 'aside'; readonly draft: RouteDraft };

/** 下書きに書いた答え。`apart`：自分の下書きに、ほかの分が入っていたので、新しい下書きに分けた。`none`：書くものが無い。 */
export type Kept = 'kept' | 'apart' | 'none';

const clockNow = (): EpochMs => epochMsSchema.parse(Date.now());

/** 名前の無いルートの呼び名：使っていない、いちばん小さい番号。 */
function freeName(names: readonly string[]): string {
  const taken = new Set(names);
  for (let n = 1; ; n += 1) if (!taken.has(`ルート ${n}`)) return `ルート ${n}`;
}

/** ルートと、最初の版を作る。 */
async function create(hand: RecordsHand, stops: readonly RouteStop[], name: string, now: EpochMs): Promise<{ readonly route: Route; readonly version: RouteVersion }> {
  const id = newId<RouteId>();
  const version: RouteVersion = { id: newId<RouteVersionId>(), route: id, parent: null, createdAt: now, stops: [...stops] };
  const route: Route = { id, name, currentVersion: version.id, createdAt: now };
  await hand.put('routeVersion', version);
  await hand.put('route', route);
  return { route, version };
}

/** 写したルートの名前。長さの上限に収まるまで、後ろの文字を落とす（つながった絵文字の途中では、切らない。名前の決まりに合わなくなる）。 */
function copyName(name: string): string {
  const tail = 'のコピー';
  let head = '';
  for (const { segment } of new Intl.Segmenter('ja').segment(name)) {
    if (Array.from(head + segment + tail).length > ROUTE_LIMITS.nameLength) break;
    head += segment;
  }
  return `${head.trimEnd()}${tail}`;
}

/** ルートを、まるごと写して、別のルートにする（下書きは、写さない）。 */
export async function copyRoute(records: Pick<Records, 'together'>, { name }: Route, { stops }: RouteVersion, now: EpochMs = clockNow()): Promise<Route> {
  return records.together(async (hand) => (await create(hand, stops, copyName(name), now)).route);
}

/** 名前を変える。ルートが無い・消してあるなら、偽。画面が読んだルートを、そのまま `put` しない（今の版まで、読んだときのものに戻る）。 */
export async function renameRoute(records: Pick<Records, 'together'>, id: RouteId, name: string): Promise<boolean> {
  return records.together(async (hand) => {
    const now = await hand.get('route', id);
    if (now === undefined || now === null) return false;
    await hand.put('route', { ...now, name });
    return true;
  });
}

/** その行は、自分が最後に書いた下書きのままか（全部の欄を見る）。 */
const isMine = (row: RouteDraft | null | undefined, mine: RouteDraft): boolean =>
  row !== null && row !== undefined && row.origin === mine.origin && row.name === mine.name && row.createdAt === mine.createdAt && isSameBase(row.base, mine.base) && sameStops(row.stops, mine.stops);
const isSameBase = (a: RouteVersionRef | null, b: RouteVersionRef | null): boolean => a?.route === b?.route && a?.version === b?.version;

export class RouteKeeper {
  readonly #setup: KeeperSetup;
  readonly #now: () => EpochMs;
  #base: RouteVersionRef | null;
  /** 画面の、いまの姿。 */
  #stops: readonly RouteStop[];
  /** 自分が最後に書いた（読んだ）下書き。まだ無ければ null。 */
  #draft: RouteDraft | null;
  /** 下書きが要らない姿（直しはじめ・保存したもの）。 */
  #settled: readonly RouteStop[] | null;
  #tail: Promise<unknown> = Promise.resolve();
  #writing: Promise<Kept> | null = null;
  #pressed: Promise<Saved> | null = null;

  constructor(setup: KeeperSetup, { base, stops, draft }: RouteStart) {
    this.#setup = setup;
    this.#now = setup.now ?? clockNow;
    this.#base = base;
    this.#stops = stops;
    this.#draft = draft ?? null;
    this.#settled = draft === undefined ? stops : null;
  }

  /** いま書いている下書き（まだ無ければ null）。 */
  get draft(): RouteDraft | null {
    return this.#draft;
  }

  /** 1つずつ、順に。前が失敗しても、次は行う。 */
  #inTurn<Answer>(work: () => Promise<Answer>): Promise<Answer> {
    const turn = this.#tail.then(work);
    this.#tail = turn.catch(() => {});
    return turn;
  }

  /** 直した姿を、下書きに残す。書いているあいだに、いくつ渡されても、次に書くのは、最後の姿だけ。書けなければ、投げる（姿は、画面にある）。 */
  keep(stops: readonly RouteStop[]): Promise<Kept> {
    this.#stops = stops;
    this.#writing ??= this.#inTurn(async () => {
      this.#writing = null;
      return this.#write(this.#stops);
    });
    return this.#writing;
  }

  async #write(stops: readonly RouteStop[]): Promise<Kept> {
    const mine = this.#draft;
    const last = mine?.stops ?? this.#settled;
    if (last !== null && sameStops(stops, last)) return 'none';
    const fresh = { id: newId<RouteDraftId>(), createdAt: this.#now(), stops: [...stops] };
    const [draft, answer] = await this.#setup.records.together(async (hand): Promise<[RouteDraft, Kept]> => {
      const isHere = mine !== null && isMine(await hand.get('routeDraft', mine.id), mine);
      const next: RouteDraft = isHere ? { ...mine, stops: fresh.stops } : mine === null ? { origin: 'own', base: this.#base, name: null, ...fresh } : { ...mine, ...fresh };
      await hand.put('routeDraft', next);
      return [next, mine === null || isHere ? 'kept' : 'apart'];
    });
    this.#draft = draft;
    return answer;
  }

  /** 自分の下書きを、片付ける（中身が、ほかに残ったあと）。ほかの分が入っていれば、触らない。 */
  async #clear(hand: RecordsHand): Promise<void> {
    const mine = this.#draft;
    if (mine !== null && isMine(await hand.get('routeDraft', mine.id), mine)) await hand.remove('routeDraft', mine.id);
  }

  /** 続けて押されたら、同じ答えを返す。 */
  #press(work: () => Promise<Saved>): Promise<Saved> {
    this.#pressed ??= this.#inTurn(work).finally(() => {
      this.#pressed = null;
    });
    return this.#pressed;
  }

  /** 保存が済んだ：次からは、この版から直す。 */
  #settle({ route, version }: { readonly route: Route; readonly version: RouteVersion }): void {
    this.#base = { route: route.id, version: version.id };
    this.#draft = null;
    this.#settled = version.stops;
  }

  /**
   * 変更を保存する。新しいルートなら、`name`（無ければ、番号の呼び名）で作る。
   * `over`：本人が見て、替えてよいと答えた、今の版。そのあいだに、また替わっていれば、また `moved`。
   */
  save({ name, over }: { readonly name?: string; readonly over?: RouteVersionId } = {}): Promise<Saved> {
    return this.#press(async () => {
      const base = this.#base;
      if (base === null) return this.#make(name);
      const stops = this.#stops;
      const saved = await this.#setup.records.together(async (hand): Promise<Saved> => {
        const route = await hand.get('route', base.route);
        if (route === undefined || route === null) return { type: 'gone' };
        const current = (await hand.get('routeVersion', route.currentVersion)) ?? null;
        if (current !== null && sameStops(current.stops, stops)) {
          await this.#clear(hand);
          return { type: 'same', route, version: current };
        }
        if (route.currentVersion !== (over ?? base.version)) return { type: 'moved', route, current };
        const version: RouteVersion = { id: newId<RouteVersionId>(), route: route.id, parent: route.currentVersion, createdAt: this.#now(), stops: [...stops] };
        const next: Route = { ...route, currentVersion: version.id };
        await hand.put('routeVersion', version);
        await hand.put('route', next);
        await this.#clear(hand);
        return { type: 'saved', route: next, version };
      });
      if (saved.type === 'saved' || saved.type === 'same') this.#settle(saved);
      return saved;
    });
  }

  /** いまの姿を、別のルートとして残す。もとのルートは、そのまま。 */
  saveAsNew(name?: string): Promise<Saved> {
    return this.#press(async () => this.#make(name));
  }

  async #make(name?: string): Promise<Saved> {
    const stops = this.#stops;
    const called = name ?? freeName((await this.#setup.records.list('route')).map((route) => route.name));
    const made = await this.#setup.records.together(async (hand) => {
      const both = await create(hand, stops, called, this.#now());
      await this.#clear(hand);
      return both;
    });
    this.#settle(made);
    return { type: 'saved', ...made };
  }

  /**
   * いまの姿を、別案として残す（写して、新しい1件にする）。直しかけは、片付ける。もとの別案・AI の案は、そのまま。
   * そのあと、画面は、今のルートか、できた別案で、直しはじめる（この画面の分は、作り直す）。
   */
  setAside(name: string): Promise<Saved> {
    return this.#press(async () => {
      const draft: RouteDraft = { id: newId<RouteDraftId>(), origin: 'own', base: this.#base, name, createdAt: this.#now(), stops: [...this.#stops] };
      await this.#setup.records.together(async (hand) => {
        await hand.put('routeDraft', draft);
        if (this.#draft?.origin === 'own' && this.#draft.name === null) await this.#clear(hand);
      });
      this.#draft = null;
      this.#settled = draft.stops;
      return { type: 'aside', draft };
    });
  }

  /**
   * 画面を離れる。待たせている下書きも、送る。
   * - 直して、もとと同じ中身に戻した直しかけは、片付ける。
   * - 開いているあいだに、ほかの端末の変更に負けた分は、新しい下書きにする。相手が、自分の直しを見たうえで直した・消した分は、作り直さない。
   */
  async leave(): Promise<void> {
    await this.#inTurn(async () => {
      // 前に書けなかった姿が、残っていれば、もう1度。
      await this.#write(this.#stops);
      const mine = this.#draft;
      if (mine === null) return;
      const { trash, stash } = await this.#setup.records.putAside('routeDraft', mine.id);
      const isBeaten = [...trash, ...stash].some(({ why, value }) => (why === 'gone' || why === 'lost') && value.stops !== undefined && sameStops(value.stops, mine.stops));
      const draft: RouteDraft = { ...mine, id: newId<RouteDraftId>(), createdAt: this.#now() };
      const isCopied = await this.#setup.records.together(async (hand): Promise<boolean> => {
        const base = mine.base === null ? { stops: [] } : await hand.get('routeVersion', mine.base.version);
        if (isMine(await hand.get('routeDraft', mine.id), mine)) {
          if (mine.origin === 'own' && mine.name === null && base && sameStops(base.stops, mine.stops)) await hand.remove('routeDraft', mine.id);
          return false;
        }
        if (!isBeaten) return false;
        const route = mine.base === null ? null : await hand.get('route', mine.base.route);
        const current = route ? await hand.get('routeVersion', route.currentVersion) : null;
        return current && sameStops(current.stops, mine.stops) ? false : hand.put('routeDraft', draft);
      });
      if (isCopied) this.#draft = draft;
    }).finally(this.#setup.send);
  }
}
