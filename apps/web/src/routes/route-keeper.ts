// ルートを直している画面1つ分の、下書きと保存（DK-0211）。画面ごとに、1つ作る。画面も、地図も、知らない。
//
// - 直した姿は、変わるたびに `keep` に渡す（引っ張っている途中は、離したとき）。下書きは、はじめて変わったときに、1件できる。
// - 下書きの行が、自分の最後に書いた（読んだ）ものから変わっていたら、上書きせずに、別の行を作る（`apart`）。
// - 保存は、版・ルート・下書きの片付けを、1つの取引で行う。今の版が、画面の見ていたものから替わっていて、中身も違えば、何も書かずに、そう返す。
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
import { sameAsAny, type Records, type RecordsHand } from '../store/records.ts';
import type { LostDraft } from './route-drafts.ts';

/**
 * 直しはじめる姿。どちらか1つ：
 * - 版から（`base`：画面が読み込んだ版。新しいルートなら null。`stops`：はじめの中身）。
 * - 下書きの続きから（直しかけ・別案・AI の案）。もとの版も中身も、その下書きのもの（ほかの版や中身を、一緒には渡せない）。
 */
export type RouteStart =
  | { readonly base: RouteVersionRef | null; readonly stops: readonly RouteStop[]; readonly draft?: never }
  | { readonly draft: RouteDraft; readonly base?: never; readonly stops?: never };

export interface KeeperSetup {
  readonly records: Pick<Records, 'together' | 'list' | 'putAside'>;
  /** 待たせている下書きを、いま送る（`Device.sendDrafts`）。 */
  readonly send: () => void;
  readonly now?: () => EpochMs;
}

/**
 * 保存の答え。
 * - `saved`：新しい版ができて、今の版になった。`same`：今の版と同じ中身なので、版は作らなかった。
 * - `moved`：今の版が、直しはじめたときの版から替わっていて、中身も違う（か、くらべられない）。何も書いていない。`current` は、今の版（この端末に、まだ無ければ null）。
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

/** 名前を変える。ルートが無い・消してあるなら、偽。替えるのは名前だけ（今の版は、いまの行のもの）。 */
export async function renameRoute(records: Pick<Records, 'together'>, id: RouteId, name: string): Promise<boolean> {
  return records.together(async (hand) => {
    const now = await hand.get('route', id);
    if (now === undefined || now === null) return false;
    await hand.put('route', { ...now, name });
    return true;
  });
}

/**
 * 負けた分を、新しい直しかけにする。もとの行（勝った中身）は、書き換えない。別案・AI の案だったものも、直しかけになる。
 * 書いてから、負けた分を片付ける：あいだで途切れても、失わない（中身が同じものは、`readLost` が、除く）。
 */
export async function takeLost(records: Pick<Records, 'together' | 'discard'>, { from, n, draft: { base, stops } }: LostDraft, now: EpochMs = clockNow()): Promise<RouteDraft> {
  const draft: RouteDraft = { id: newId<RouteDraftId>(), origin: 'own', base, name: null, createdAt: now, stops };
  await records.together((hand) => hand.put('routeDraft', draft));
  await records.discard(from, n);
  return draft;
}

/** 捨てた直しかけを、戻す。新しい1件にする（もとの行は、ごみ箱にある）。 */
export async function bringDraftBack(records: Pick<Records, 'together'>, { origin, base, name, createdAt, stops }: RouteDraft): Promise<RouteDraft> {
  const draft: RouteDraft = { id: newId<RouteDraftId>(), origin, base, name, createdAt, stops };
  await records.together((hand) => hand.put('routeDraft', draft));
  return draft;
}

/** その行は、自分が最後に書いた下書きのままか（全部の欄を見る）。 */
const isMine = (row: RouteDraft | null | undefined, mine: RouteDraft): boolean =>
  row !== null && row !== undefined && row.origin === mine.origin && row.name === mine.name && row.createdAt === mine.createdAt && isSameBase(row.base, mine.base) && sameStops(row.stops, mine.stops);
const isSameBase = (a: RouteVersionRef | null, b: RouteVersionRef | null): boolean => a?.route === b?.route && a?.version === b?.version;

/** 押された操作の1つ。`stops`：順番が来て、使った姿（来るまでは null）。 */
interface Press {
  readonly what: string;
  stops: readonly RouteStop[] | null;
  readonly answer: Promise<Saved>;
}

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
  #pressed: Press | null = null;

  constructor(setup: KeeperSetup, start: RouteStart) {
    const { base, stops } = start.draft ?? start;
    this.#setup = setup;
    this.#now = setup.now ?? clockNow;
    this.#base = base;
    this.#stops = stops;
    this.#draft = start.draft ?? null;
    this.#settled = start.draft === undefined ? stops : null;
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

  /**
   * 押された操作を、順に並べる。すぐ前に押されたものが、まだ済んでいなくて、操作（`what`）も中身も同じなら、並べずに、その答えを返す（二度押し）。
   * `work` に渡すのは、順番が来たときの、画面の姿。
   */
  #press(what: string, work: (stops: readonly RouteStop[]) => Promise<Saved>): Promise<Saved> {
    const last = this.#pressed;
    if (last?.what === what && (last.stops === null || sameStops(last.stops, this.#stops))) return last.answer;
    const answer = this.#inTurn(async () => {
      press.stops = this.#stops;
      return work(press.stops);
    }).finally(() => {
      if (this.#pressed === press) this.#pressed = null;
    });
    const press: Press = { what, stops: null, answer };
    this.#pressed = press;
    return answer;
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
    return this.#press(`save:${over ?? ''}:${name ?? ''}`, async (stops) => {
      const base = this.#base;
      if (base === null) return this.#make(stops, name);
      const saved = await this.#setup.records.together(async (hand): Promise<Saved> => {
        const route = await hand.get('route', base.route);
        if (route === undefined || route === null) return { type: 'gone' };
        const current = (await hand.get('routeVersion', route.currentVersion)) ?? null;
        if (current !== null && sameStops(current.stops, stops)) {
          await this.#clear(hand);
          return { type: 'same', route, version: current };
        }
        const known = over ?? base.version;
        if (route.currentVersion !== known) {
          // 版が替わっていても、中身が、見ていた版と同じなら、本人に聞くことは無い。
          const seen = await hand.get('routeVersion', known);
          if (!current || !seen || !sameStops(seen.stops, current.stops)) return { type: 'moved', route, current };
        }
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
    return this.#press(`new:${name ?? ''}`, async (stops) => this.#make(stops, name));
  }

  async #make(stops: readonly RouteStop[], name?: string): Promise<Saved> {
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
    return this.#press(`aside:${name}`, async (stops) => {
      const draft: RouteDraft = { id: newId<RouteDraftId>(), origin: 'own', base: this.#base, name, createdAt: this.#now(), stops: [...stops] };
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
   * 直しかけを捨てる。順番を待っている `keep` も、離れるときの `leave` も、同じ中身を、また作らない。
   * 返すもの：捨てたもの（戻すときは `bringDraftBack`。まだ書けていなかった姿も、入っている）。捨てる物が無ければ null。
   */
  discard(): Promise<RouteDraft | null> {
    return this.#inTurn(async () => {
      const [mine, stops, before] = [this.#draft, this.#stops, this.#draft?.stops ?? this.#settled];
      if (mine !== null) await this.#setup.records.together((hand) => this.#clear(hand));
      this.#draft = null;
      this.#settled = stops;
      if (mine === null && before !== null && sameStops(stops, before)) return null;
      return { ...(mine ?? { id: newId<RouteDraftId>(), origin: 'own', base: this.#base, name: null, createdAt: this.#now() }), stops: [...stops] };
    });
  }

  /**
   * 画面を離れる。待たせている下書きも、送る。
   * - 直して、もとと同じ中身に戻した直しかけは、片付ける。
   * - 書いた行が、同期で別の中身になっていて、自分の中身が退避かごみ箱にあれば、それを新しい下書きにする。どちらにも無ければ（相手が見たうえで直した・消した）、作り直さない。
   */
  async leave(): Promise<void> {
    await this.#inTurn(async () => {
      // 前に書けなかった姿が、残っていれば、もう1度。
      await this.#write(this.#stops);
      const mine = this.#draft;
      if (mine === null) return;
      const { trash, stash } = await this.#setup.records.putAside('routeDraft', mine.id);
      const isBeaten = sameAsAny([...trash, ...stash].filter(({ why }) => why === 'gone' || why === 'lost').map(({ value }) => value.stops))(mine.stops);
      const draft: RouteDraft = { ...mine, id: newId<RouteDraftId>(), createdAt: this.#now() };
      const left = await this.#setup.records.together(async (hand): Promise<'copied' | 'cleared' | 'as-is'> => {
        const base = mine.base === null ? { stops: [] } : await hand.get('routeVersion', mine.base.version);
        if (isMine(await hand.get('routeDraft', mine.id), mine)) {
          if (mine.origin !== 'own' || mine.name !== null || !base || !sameStops(base.stops, mine.stops)) return 'as-is';
          await hand.remove('routeDraft', mine.id);
          return 'cleared';
        }
        if (!isBeaten) return 'as-is';
        const route = mine.base === null ? null : await hand.get('route', mine.base.route);
        const current = route ? await hand.get('routeVersion', route.currentVersion) : null;
        if (current && sameStops(current.stops, mine.stops)) return 'as-is';
        await hand.put('routeDraft', draft);
        return 'copied';
      });
      if (left === 'copied') this.#draft = draft;
      if (left === 'cleared') {
        this.#draft = null;
        this.#settled = mine.stops;
      }
    }).finally(this.#setup.send);
  }
}
