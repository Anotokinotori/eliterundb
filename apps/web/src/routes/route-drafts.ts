// 本人のルートと、その下書きを読む（DK-0211・DK-0213）。どれも、読むだけ（`useLive` で包める）。
//
// 下書きの見分け：
// - 直しかけ：本人の、名前の無い下書き。ふつうは、1つのルートに1つ。2台で、別々に直しはじめると、2つになる。
// - 別案：本人の、名前のある下書き。 - AI の案：`origin` が `ai`。本人が採用するまで、どちらにも数えない。
// `name`（あるか）と `origin` は、作ったあとで、替えない（別の端末の直しと、欄ごとに混ざり、中身の違う別案になる）。
import { sameStops, type Route, type RouteDraft, type RouteId, type RouteVersion } from '@eliterundb/domain';
import { isReadable, sameAsAny, type Records } from '../store/records.ts';

type Reading = Pick<Records, 'get' | 'list' | 'putAside'>;

export interface RouteDrafts {
  /** 直しかけ（新しい順）。もとの版や、今の版と、同じ中身のものは、除く。 */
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

/** もとの無い（まだ、ルートになっていない）下書き。 */
export async function readNewDrafts(records: Reading): Promise<RouteDrafts> {
  return readDrafts(records, null, null);
}

async function readDrafts(records: Reading, route: RouteId | null, current: RouteVersion | null): Promise<RouteDrafts> {
  const drafts = (await records.list('routeDraft')).filter(isOf(route)).toSorted((a, b) => b.createdAt - a.createdAt);
  const ongoing: RouteDraft[] = [];
  for (const draft of drafts.filter(({ origin, name }) => origin === 'own' && name === null)) {
    const base = draft.base === null ? { stops: [] } : await records.get('routeVersion', draft.base.version);
    if (![base, current].some((version) => version && sameStops(version.stops, draft.stops))) ongoing.push(draft);
  }
  return {
    ongoing,
    plans: drafts.filter(({ origin, name }) => origin === 'own' && name !== null),
    ideas: drafts.filter(({ origin }) => origin === 'ai'),
  };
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
