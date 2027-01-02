// ルートを直す画面の言葉と、小さな計算（DK-0226・DK-0227）。ただの関数。
import { type MapWarp, type RouteStop, plannedTotal, ROUTE_LIMITS, routeSegments, type StopSpan } from '@eliterundb/domain';
import { segmentsOf } from '../../map/route-shape.ts';
import type { Spot } from '../../map/view.ts';
import { type RoutePick, readPick, WHOLE } from '../../workspace/route-pick.ts';
import type { Place } from '../../workspace/work.ts';

/** 文の中に入れる名前の長さ。 */
const NAME = 14;
const short = (name: string): string => (Array.from(name).length > NAME ? `${Array.from(name).slice(0, NAME).join('')}…` : name);

/** 地点の、短い呼び名（「区間1の敵地点2」）。 */
export function shortName(stops: readonly RouteStop[], at: number): string {
  const stop = stops[at];
  if (stop === undefined) return '';
  const segment = segmentsOf(stops)[at] ?? 0;
  const label = `区間${segment + 1}の`;
  if (stop.kind === 'via') return `${label}曲がり目`;
  if (stop.name !== null) return `${label}「${short(stop.name)}」`;
  if (stop.kind === 'warp') return `${label}ワープ`;
  const first = routeSegments(stops)[segment]?.first ?? 0;
  return `${label}敵地点${stops.slice(first, at + 1).filter(({ kind }) => kind === 'enemyGroup').length}`;
}

/** 次に置く点が、入る所（`addStop` の `before`）：選んでいる地点のつぎ。区間なら、その終わり。何も選んでいなければ、ルートの終わり。 */
export function slotOf(pick: RoutePick, stops: readonly RouteStop[]): number {
  if (pick.kind === 'stop') return pick.at + 1;
  return pick.kind === 'whole' ? stops.length : (routeSegments(stops)[pick.last]?.last ?? stops.length - 1) + 1;
}

/** 選びを、点の範囲にする（元に戻す姿と一緒に、覚える形）。全体なら null。 */
export function spanOf(pick: RoutePick, stops: readonly RouteStop[]): StopSpan | null {
  if (pick.kind === 'whole') return null;
  if (pick.kind === 'stop') return { first: pick.at, last: pick.at };
  const segments = routeSegments(stops);
  const [first, last] = [segments[pick.first]?.first, segments[pick.last]?.last];
  return first === undefined || last === undefined ? null : { first, last };
}
export function pickOf(span: StopSpan | null, stops: readonly RouteStop[]): RoutePick {
  if (span === null) return WHOLE;
  const segments = segmentsOf(stops);
  const pick = span.first === span.last ? { kind: 'stop', at: span.first } : { kind: 'legs', first: segments[span.first], last: segments[span.last] };
  return readPick(pick, stops) ?? WHOLE;
}

/** 付いてくる、通る所の数（消すと、一緒に消える）。 */
export function viasOf(stops: readonly RouteStop[], at: number): number {
  if (stops[at]?.kind === 'via') return 0;
  let count = 0;
  while (stops[at - 1 - count]?.kind === 'via') count += 1;
  return count;
}
const withVias = (count: number): string => (count === 0 ? '' : `（曲がり目${count}つも）`);
/** 消す操作の名前。 */
export const eraseWord = (stops: readonly RouteStop[], at: number): string => `${shortName(stops, at)}を消す${withVias(viasOf(stops, at))}`;

/** 2つの姿の違う所。触っていない点は、同じ物のまま渡ってくる。`first` から、前の姿の `removed` 個が、後の姿の `added` 個になった。 */
function between(before: readonly RouteStop[], after: readonly RouteStop[]) {
  const most = Math.min(before.length, after.length);
  let first = 0;
  while (first < most && before[first] === after[first]) first += 1;
  let tail = 0;
  while (tail < most - first && before.at(-1 - tail) === after.at(-1 - tail)) tail += 1;
  return { first, removed: before.length - first - tail, added: after.length - first - tail };
}
/** 前の姿から後の姿へ、何をしたか（「区間1の敵地点2を足す」）。 */
export function changeWord(before: readonly RouteStop[], after: readonly RouteStop[]): string {
  const { first, removed, added } = between(before, after);
  if (removed === 0 && added > 0) return `${shortName(after, first + added - 1)}を足す`;
  if (added === 0 && removed > 0) return `${shortName(before, first + removed - 1)}を消す${withVias(before.slice(first, first + removed - 1).filter(({ kind }) => kind === 'via').length)}`;
  const [was, is] = [before[first], after[first]];
  if (removed !== 1 || added !== 1 || !was || !is) return '直したこと';
  if (was.kind === 'enemyGroup' && is.kind === 'enemyGroup' && was.plannedCount !== is.plannedCount) return `${shortName(after, first)}の数を${was.plannedCount}から${is.plannedCount}にする`;
  return `${shortName(after, first)}を動かす`;
}
/** 違う所の、地図の上の場所。後の姿に無ければ（消えた）、前の姿の場所。 */
export function changedPlace(before: readonly RouteStop[], after: readonly RouteStop[]): Place | null {
  const { first, removed, added } = between(before, after);
  const all = (added > 0 ? after.slice(first, first + added) : before.slice(first, first + removed)).map(({ at }) => at);
  const [one] = all;
  if (!one) return null;
  const here = all.filter(({ map }) => map === one.map);
  const [xs, ys] = [here.map(({ x }) => x), here.map(({ y }) => y)];
  return { map: one.map, box: [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)], ...(here.every(({ floor }) => floor === one.floor) && { floor: one.floor }) };
}

const KINDS: Readonly<Record<MapWarp['kind'], string>> = { waypoint: 'ワープポイント', statue: '七天神像', domain: '秘境' };
const WAYS = ['右', '右下', '下', '左下', '左', '左上', '上', '右上'] as const;
/** 一覧に並べるワープの名前：地名（無ければ、種類）と、見えている所の真ん中からの向き。 */
export function warpWord({ kind, place, x, y }: MapWarp, middle: Spot): string {
  const [right, down] = [x - middle.x, y - middle.y];
  const way = Math.hypot(right, down) < 1 ? '真ん中' : WAYS[(Math.round(Math.atan2(down, right) / (Math.PI / 4)) + 8) % 8];
  return `${place ?? ''}${place === null ? '' : 'の'}${KINDS[kind]}（${way}）`;
}

/** 点の列の印：中身が同じなら、同じ字（欄の並び順には、よらない）。 */
export function printOf(stops: readonly RouteStop[]): string {
  const all = stops.map((stop) => [stop.kind, stop.at.map, stop.at.floor, stop.at.x, stop.at.y, stop.kind === 'warp' ? stop.warp : null, stop.kind === 'via' ? null : stop.name, stop.kind === 'enemyGroup' ? stop.plannedCount : null]);
  const text = JSON.stringify(all);
  let [a, b] = [0x811c9dc5, 0x1000193];
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x1000193);
    b = Math.imul(b ^ code, 0x5bd1e995) ^ (b >>> 15);
  }
  return `${stops.length}~${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`;
}

/** 中身の大きさ（「5区間・予定40体」）。 */
export const sizeWord = (stops: readonly RouteStop[]): string => `${routeSegments(stops).length}区間・予定${plannedTotal(stops)}体`;

/** 打った字から、数：はじめの数字の並び。無ければ null。全角も読み、多すぎれば上限にする。 */
export function countOf(typed: string): number | null {
  const digits = /\d+/.exec(typed.normalize('NFKC').replaceAll(',', ''))?.[0];
  return digits === undefined ? null : Math.min(Number(digits), ROUTE_LIMITS.plannedCount);
}
