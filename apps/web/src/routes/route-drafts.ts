// 本人のルートと、その下書きを読む（DK-0211・DK-0213）。どれも、読むだけ（`useLive` で包める）。
//
// 下書きの見分け：
// - 直しかけ：本人の、名前の無い下書き。ふつうは、1つのルートに1つ。2台で、別々に直しはじめると、2つになる。
// - 別案：本人の、名前のある下書き。 - AI の案：`origin` が `ai`。本人が採用するまで、どちらにも数えない。
// `name`（あるか）と `origin` は、作ったあとで、替えない（別の端末の直しと、欄ごとに混ざり、中身の違う別案になる）。
import { comparableRuns, ownId, personalBest, runDateStart, sameStops, type Route, type RouteDraft, type RouteId, type RouteVersion, type RouteVersionRef, type Run } from '@eliterundb/domain';
import { isReadable, sameAsAny, type Records } from '../store/records.ts';

type Reading = Pick<Records, 'get' | 'list' | 'putAside'>;

export interface RouteDrafts {
  /** 直しかけ（新しい順）。もとの版や、今の版と、同じ中身のものは、除く。同じ中身のものが2つあれば、新しい1つ。 */
  readonly ongoing: readonly RouteDraft[];
  readonly plans: readonly RouteDraft[];
  readonly ideas: readonly RouteDraft[];
}

export interface RouteView extends RouteDrafts {
  readonly route: Route;
  /** 今の版。この端末に、まだ届いていなければ、null。 */
  readonly version: RouteVersion | null;
}

/** 負けた分の1つ。`draft` は、負けたときの姿。戻す・捨てるときは、`from` の表の `n` を渡す。 */
export interface LostDraft {
  readonly from: 'trash' | 'stash';
  readonly n: number;
  readonly at: number;
  readonly draft: RouteDraft;
}

/** その下書きは、`route` のものか（null なら、もとの無い、新しいルートの下書きか）。 */
const isOf = (route: RouteId | null) => (draft: RouteDraft): boolean => (draft.base?.route ?? null) === route;

/** ルート1つと、その下書き。無い・消してあるなら、null。 */
export async function readRoute(records: Reading, id: RouteId): Promise<RouteView | null> {
  const route = await records.get('route', id);
  if (route === undefined) return null;
  const version = (await records.get('routeVersion', route.currentVersion)) ?? null;
  return { route, version, ...(await readDrafts(records, id, version)) };
}

/** 住所の番号（ID の、頭の12字）から、ルート1つと、その下書き。無い・消してあるなら、null。 */
export async function readByNumber(records: Reading, own: string): Promise<RouteView | null> {
  const route = (await records.list('route')).find(({ id }) => ownId(id) === own);
  return route === undefined ? null : readRoute(records, route.id);
}

/** 消してあるルートの、ごみ箱の行。 */
export interface GoneRoute {
  readonly n: number;
  readonly id: RouteId;
  readonly name: string;
}
/**
 * ルートが無い訳。`gone`：この端末のごみ箱にある（いちばん新しい行）。
 * `waiting`：同期を選んでいて、まだ1度も、受け取り終えていない。`linked`：同期を選んでいる（この番号は、まだ届いていないのかもしれない）。
 */
export interface Missing {
  readonly gone: GoneRoute | null;
  readonly waiting: boolean;
  readonly linked: boolean;
}
export async function readMissing(records: Pick<Records, 'putAside' | 'link' | 'syncing'>, own: string | null): Promise<Missing> {
  const row = own === null ? undefined : (await records.putAside('route')).trash.find(({ id, value }) => ownId(id) === own && isReadable('route', value));
  const linked = (await records.link())?.phase === 'on';
  const waiting = linked && (await records.syncing(false)).syncedAt === null;
  return { gone: row === undefined ? null : { n: row.n, id: row.value.id, name: row.value.name }, waiting, linked };
}

/** ルート1つの、保存の様子。 */
export interface RouteState {
  /** ルートか、今の版が、サーバーに届いていない。 */
  readonly unsent: boolean;
  /** この端末で変えたことで、ほかの端末の変更が残ったもの。`what`：いまのルートにした版・名前（両方のこともある）。`n`：片付ける、知らせの行。 */
  readonly missed: { readonly what: readonly ('version' | 'name')[]; readonly n: readonly number[] } | null;
}
export async function readState(records: Pick<Records, 'mark' | 'notices' | 'putAside'>, { id, name, currentVersion }: Pick<Route, 'id' | 'name' | 'currentVersion'>): Promise<RouteState> {
  const marks = await Promise.all([records.mark('route', id), records.mark('routeVersion', currentVersion)]);
  const told = (await records.notices()).filter((row) => row.kind === 'route' && row.id === id && row.what === 'conflict');
  // 知らせには、何が入らなかったかが無いので、同じときに入った退避から読む。戻した・同じ値になったものは、言わない。
  const lost = told.length === 0 ? [] : (await records.putAside('route', id)).stash.filter(({ why, at }) => why === 'lost' && told.some((row) => row.at === at)).map(({ value }) => value);
  const isLost = (what: 'currentVersion' | 'name', now: string): boolean => lost.some((value) => value[what] !== undefined && value[what] !== now);
  const what = [...(isLost('currentVersion', currentVersion) ? ['version' as const] : []), ...(isLost('name', name) ? ['name' as const] : [])];
  return { unsent: marks.some((mark) => mark?.unsent), missed: what.length === 0 ? null : { what, n: told.map(({ n }) => n) } };
}

/** この端末で変えて、まだ送っていないうちに、ほかの端末で消されていたルート。`n`：片付ける、知らせの行。 */
export interface BeatenRoute {
  readonly id: RouteId;
  readonly name: string;
  readonly n: readonly number[];
}
export async function readBeaten(records: Pick<Records, 'get' | 'notices' | 'putAside'>): Promise<BeatenRoute[]> {
  const told = (await records.notices()).filter((row) => row.kind === 'route' && row.what === 'gone');
  const all = [...new Set(told.map(({ id }) => id))].map(async (id): Promise<BeatenRoute[]> => {
    const row = (await records.putAside('route', id)).trash[0];
    // もう戻した・そのあとで本人が消した・前の形で戻せないものは、言わない。
    if (row?.why !== 'gone' || !isReadable('route', row.value) || (await records.get('route', row.value.id)) !== undefined) return [];
    return [{ id: row.value.id, name: row.value.name, n: told.filter((one) => one.id === id).map(({ n }) => n) }];
  });
  return (await Promise.all(all)).flat();
}

/** もとの無い（まだ、ルートになっていない）下書き。 */
export async function readNewDrafts(records: Reading): Promise<RouteDrafts> {
  return readDrafts(records, null, null);
}

/** 本人の、名前の無い下書きか。 */
const isUnnamed = ({ origin, name }: RouteDraft): boolean => origin === 'own' && name === null;
const byNew = (a: RouteDraft, b: RouteDraft): number => b.createdAt - a.createdAt;

/** 直しかけ（新しい順）。もとの版・今の版と同じ中身のものと、前に並べたものと同じ中身のものは、除く。 */
async function ongoingOf(records: Pick<Records, 'get'>, drafts: readonly RouteDraft[], current: RouteVersion | null): Promise<RouteDraft[]> {
  const ongoing: RouteDraft[] = [];
  for (const draft of drafts.filter(isUnnamed).toSorted(byNew)) {
    const { base } = draft;
    const from = base === null ? { stops: [] } : base.version === current?.id ? current : await records.get('routeVersion', base.version);
    if (![from, current, ...ongoing].some((other) => other && sameStops(other.stops, draft.stops))) ongoing.push(draft);
  }
  return ongoing;
}

async function readDrafts(records: Reading, route: RouteId | null, current: RouteVersion | null): Promise<RouteDrafts> {
  const drafts = (await records.list('routeDraft')).filter(isOf(route)).toSorted(byNew);
  return {
    ongoing: await ongoingOf(records, drafts, current),
    plans: drafts.filter(({ origin, name }) => origin === 'own' && name !== null),
    ideas: drafts.filter(({ origin }) => origin === 'ai'),
  };
}

/** 指しているルートごとに、分ける（指していないものは、null の組）。 */
function byRoute<Row>(rows: readonly Row[], refOf: (row: Row) => RouteVersionRef | null): Map<RouteId | null, Row[]> {
  const groups = new Map<RouteId | null, Row[]>();
  for (const row of rows) {
    const id = refOf(row)?.route ?? null;
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }
  return groups;
}

/** 一覧の1行。 */
export interface RouteLine {
  readonly route: Route;
  /** 今の版。この端末に、まだ届いていなければ、null。 */
  readonly version: RouteVersion | null;
  /** 自己ベスト（どの版で走ったかは、問わない）。完走が無ければ、null。 */
  readonly best: Run | null;
  readonly isOngoing: boolean;
}

/**
 * ルートの全部（さいごに、走った・直した順）と、もとの無い直しかけ。
 * 今の版と、下書きのもとの版のほかは、版を読まない（前の版は、いくつもあり、点の列が長い）。
 */
export async function readRoutes(records: Pick<Records, 'get' | 'list'>): Promise<{ readonly lines: readonly RouteLine[]; readonly fresh: readonly RouteDraft[] }> {
  const [routes, drafts, runs] = await Promise.all([records.list('route'), records.list('routeDraft'), records.list('run')]);
  const draftsOf = byRoute(drafts, ({ base }) => base);
  const runsOf = byRoute(runs, ({ route }) => route);
  const all = await Promise.all(
    routes.map(async (route) => {
      const version = (await records.get('routeVersion', route.currentVersion)) ?? null;
      const ongoing = await ongoingOf(records, draftsOf.get(route.id) ?? [], version);
      const ran = runsOf.get(route.id) ?? [];
      const best = personalBest(ran, route.id);
      const usedAt = Math.max(version?.createdAt ?? route.createdAt, ongoing[0]?.createdAt ?? 0, ...ran.map(({ startedAt, date }) => startedAt ?? runDateStart(date)));
      return { usedAt, line: { route, version, best: best.has ? best.value : null, isOngoing: ongoing.length > 0 } satisfies RouteLine };
    }),
  );
  // 同じ時なら、ルートの番号の順（読むたびに、入れ替わらない）。
  return { lines: all.toSorted((a, b) => b.usedAt - a.usedAt).map(({ line }) => line), fresh: await ongoingOf(records, draftsOf.get(null) ?? [], null) };
}

/** この版で完走した数と、いちばん速いもの。この版では無いが、前の版で完走していれば、`count` は 0 で、`best` は自己ベスト。 */
export interface Ran {
  readonly count: number;
  readonly best: Run;
}
/** そのルートの、走った記録。完走が無ければ、null。 */
export async function readRan(records: Pick<Records, 'list'>, { id, currentVersion }: Pick<Route, 'id' | 'currentVersion'>): Promise<Ran | null> {
  const all = comparableRuns(await records.list('run'), id);
  const here = all.filter(({ route }) => route?.version === currentVersion);
  const best = personalBest(here.length > 0 ? here : all, id);
  return best.has ? { count: here.length, best: best.value } : null;
}

/**
 * この端末で直して、ほかの端末の変更に負けた分（新しい順）。中身が、いまある下書きか、どれかの版と同じものは、除く。
 * 負けた分があるときは、全部の版を読むので、画面は、`readRoute` の答えを、待たせずに出す。
 */
export async function readLost(records: Reading, route: RouteId | null): Promise<LostDraft[]> {
  const { trash, stash } = await records.putAside('routeDraft');
  const [goneRows, lostRows] = [trash.filter(({ why }) => why === 'gone'), stash.filter(({ why }) => why === 'lost')];
  if (goneRows.length + lostRows.length === 0) return [];
  const drafts = await records.list('routeDraft');
  const gone = goneRows.map(({ n, at, value }): LostDraft => ({ from: 'trash', n, at, draft: value }));
  const beaten = lostRows.flatMap(({ n, at, id, value }): LostDraft[] => {
    // 退避は、負けた項目だけ。ほかの項目は、いまの行か、ごみ箱に入ったときの姿から（あとで、片付いていることもある）。
    const rest = drafts.find((draft) => draft.id === id) ?? trash.find((row) => row.id === id)?.value;
    return rest === undefined || value.stops === undefined ? [] : [{ from: 'stash', n, at, draft: { ...rest, ...value } }];
  });
  // 前の形の行は、続きから直せない（戻す一覧には、そう書いて残る）。
  const all = [...gone, ...beaten].filter(({ draft }) => isReadable('routeDraft', draft) && isOf(route)(draft));
  if (all.length === 0) return [];
  const isKept = sameAsAny([...drafts, ...(await records.list('routeVersion'))].map(({ stops }) => stops));
  return all.filter(({ draft }) => !isKept(draft.stops)).toSorted((a, b) => b.at - a.at);
}
