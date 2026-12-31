// ルートの中の選び（DK-0202）：全体・続いた区間・地点の、どれか1つ。地図の線と、板の一覧で、同じ値を使う。ただの関数。
//
// 名前は、地図の地点の読み上げと同じ（`stopName`）。地図の束を読まない：地図が届かなくても、一覧の順と名前が出て、選べる。
import { routeSegments, type RouteStop } from '@eliterundb/domain';
import { mainMap, routeBox, type RouteHit, type RouteRange, segmentsOf, stopName } from '../map/route-shape.ts';
import type { Place, Thing } from './work.ts';

/** 区間の番号と、地点（点の列の番号）は、0 から。 */
export type RoutePick = { readonly kind: 'whole' } | ({ readonly kind: 'legs' } & RouteRange) | { readonly kind: 'stop'; readonly at: number };
export const WHOLE: RoutePick = { kind: 'whole' };
const legs = (first: number, last = first): RoutePick => ({ kind: 'legs', first, last });

/** 選んだ区間。地点なら、その地点のある区間。全体なら null。 */
export function rangeOf(pick: RoutePick, stops: readonly RouteStop[]): RouteRange | null {
  if (pick.kind === 'whole') return null;
  if (pick.kind === 'legs') return { first: pick.first, last: pick.last };
  const segment = segmentsOf(stops)[pick.at] ?? 0;
  return { first: segment, last: segment };
}
/** 1つ外へ：地点 → 区間 → 全体。 */
export function outer(pick: RoutePick, stops: readonly RouteStop[]): RoutePick {
  const range = pick.kind === 'stop' ? rangeOf(pick, stops) : null;
  return range === null ? WHOLE : legs(range.first, range.last);
}
/** 区間を押した。`isTo`：いま選んでいる所から、そこまで。 */
export function pressLeg(pick: RoutePick, segment: number, stops: readonly RouteStop[], isTo = false): RoutePick {
  const now = rangeOf(pick, stops);
  if (isTo && now !== null) return legs(Math.min(now.first, segment), Math.max(now.last, segment));
  return pick.kind === 'legs' && pick.first === segment && pick.last === segment ? WHOLE : legs(segment);
}
/** 地図の線か、地点を押した。もう選んでいる所なら、1つ外へ。ワープ（区間の番号）は、先に区間、もう1度で、地点。 */
export function pressOnMap(pick: RoutePick, { kind, at, segment }: Pick<RouteHit, 'kind' | 'at' | 'segment'>, stops: readonly RouteStop[], isTo = false): RoutePick {
  if (kind === 'leg' || isTo) return pressLeg(pick, segment, stops, isTo);
  if (pick.kind === 'stop' && pick.at === at) return outer(pick, stops);
  const isAlone = pick.kind === 'legs' && pick.first === segment && pick.last === segment;
  return stops[at]?.kind === 'warp' && !isAlone && !(pick.kind === 'stop' && rangeOf(pick, stops)?.first === segment) ? legs(segment) : { kind: 'stop', at };
}

/** 覚えにあった選び。いまの点の列に合わなければ、undefined。合えば、もらった物のまま。 */
export function readPick(kept: unknown, stops: readonly RouteStop[]): RoutePick | undefined {
  if (typeof kept !== 'object' || kept === null) return undefined;
  const { kind, first, last, at } = kept as Record<string, unknown>;
  const isIn = (value: unknown, count: number): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) < count;
  if (kind === 'whole') return WHOLE;
  if (kind === 'stop') return isIn(at, stops.length) ? (kept as RoutePick) : undefined;
  const count = routeSegments(stops).length;
  return kind === 'legs' && isIn(first, count) && isIn(last, count) && first <= last ? (kept as RoutePick) : undefined;
}

/** 選んだ所を見せる、地図の広さと階。点が1つも無ければ、null。 */
export function placeOf(pick: RoutePick, stops: readonly RouteStop[]): Place | null {
  if (pick.kind === 'stop') {
    const at = stops[pick.at]?.at;
    return at === undefined ? null : { map: at.map, box: [at.x, at.y, at.x, at.y], floor: at.floor };
  }
  const range = rangeOf(pick, stops);
  const map = mainMap(stops, range);
  const box = map === null ? null : routeBox(stops, map, range);
  if (map === null || box === null) return null;
  // どれも同じ階にあるときだけ、その階にする。
  const segments = segmentsOf(stops);
  const floors = new Set(stops.filter(({ at }, i) => at.map === map && (range === null || ((segments[i] ?? 0) >= range.first && (segments[i] ?? 0) <= range.last))).map(({ at }) => at.floor));
  const [floor] = floors;
  return { map, box, ...(floors.size === 1 && floor !== undefined && { floor }) };
}

/** 作業の場所に渡す、ルート1つ。`version`：版の番号。直している途中なら、その印（点の列が替わるたびに、別の印）。 */
export const routeThing = (id: string, version: string, stops: readonly RouteStop[], start: RoutePick = WHOLE): Thing<RoutePick> => ({
  id,
  version,
  start: readPick(start, stops) ?? WHOLE,
  read: (kept) => readPick(kept, stops),
  placeOf: (pick) => placeOf(pick, stops),
});

/** 板の一覧の、区間1つ。地図と同じ順・同じ名前。 */
export interface RouteRow {
  readonly segment: number;
  readonly name: string;
  readonly plannedCount: number;
  readonly stops: readonly { readonly at: number; readonly kind: RouteStop['kind']; readonly name: string }[];
}
export const rowsOf = (stops: readonly RouteStop[]): RouteRow[] =>
  routeSegments(stops).map(({ first, last, plannedCount }, segment) => ({
    segment,
    name: `区間${segment + 1}`,
    plannedCount,
    stops: stops.slice(first, last + 1).map(({ kind }, i) => ({ at: first + i, kind, name: stopName(stops, first + i) })),
  }));
/** 選んだ所の名前（題・知らせ・「この区間だけで…」などの操作に）。 */
export function pickName(pick: RoutePick, stops: readonly RouteStop[]): string {
  if (pick.kind === 'whole') return 'ルートの全体';
  if (pick.kind === 'stop') return stopName(stops, pick.at);
  return pick.first === pick.last ? `区間${pick.first + 1}` : `区間${pick.first + 1}〜${pick.last + 1}`;
}
