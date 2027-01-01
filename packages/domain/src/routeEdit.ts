// 点の列を直す計算（DK-0207。UI-DEC-0033・0136・0143、TIME-DEC-0009・0010・0026）。
//
// どの関数も、いまの姿（`RouteWork`）を受けて、直したあとの姿を返す。受けた物は、書き換えない。触っていない点は、同じ物のまま渡る。
// - 番号は、どれも、受けた列の番号（直したあとの番号は、答えの `chosen`・`touched`・`seams`）。
// - 通る所（`via`）は、その次の、通る所でない点に付く。点で始まる範囲を動かす・消す・置き換えると、点に付く通る所も、一緒に動く・消える。
//   通る所で始まる範囲は、そのまま扱う。
// - できない頼みは、断る訳を返す（`Computed`）。予定敵数の合計は、見ない。
import { has, hasNot, type Computed } from './basis.ts';
import type { MapPosition } from './map.ts';
import { ROUTE_LIMITS, routeStopSchema, type RouteStop } from './route.ts';

/** 続いた点。点の列の番号で、両端を含む（`RouteSegment` と、同じ書き方）。 */
export interface StopSpan {
  readonly first: number;
  readonly last: number;
}

/**
 * 直している途中の姿。
 * - `chosen`：選んでいる範囲。無ければ null。
 * - `seams`：継ぎ目。番号 n は、n 番めと n+1 番めの点のあいだ。並べ替え・入れる・消すで、新しくとなり合い、まだ道筋を見直していない所。
 *   小さい順。次の点がワープの所には、無い。
 * - `apart`：前は続いていて（継ぎ目でなく）、離れたことのある2点。同じ場所の2点が、もう1度となり合ったときに、継ぎ目にしないため。
 */
export interface RouteWork {
  readonly stops: readonly RouteStop[];
  readonly chosen: StopSpan | null;
  readonly seams: readonly number[];
  readonly apart: readonly (readonly [RouteStop, RouteStop])[];
}

/** 直したあとの姿。`touched`：足した・動かした・直した点の範囲（動かしたときは、頼まれた範囲の行き先）。消したときは null。 */
export interface EditedRoute extends RouteWork {
  readonly touched: StopSpan | null;
}

/**
 * 直せない訳。
 * - `out-of-range`：番号か範囲が、列に収まらない。
 * - `empty`：入れる点が、1つも無い。
 * - `too-many`：点の数が、上限（`ROUTE_LIMITS.stops`）を越える。
 * - `other-kind`：その種類の点には、できない（ワープは、場所を動かせない。通る所に、名前は無い。予定敵数は、敵群だけ）。
 * - `bad-value`：値が、点の形に合わない。
 */
export type EditRefusal = 'out-of-range' | 'empty' | 'too-many' | 'other-kind' | 'bad-value';
export type StopsEdit = Computed<EditedRoute, EditRefusal>;

/** 直しはじめる。 */
export function startWork(stops: readonly RouteStop[]): RouteWork {
  return { stops, chosen: null, seams: [], apart: [] };
}

const samePlace = (a: MapPosition, b: MapPosition): boolean => a.map === b.map && a.floor === b.floor && a.x === b.x && a.y === b.y;
function sameStop(a: RouteStop, b: RouteStop): boolean {
  if (a === b) return true;
  if (!samePlace(a.at, b.at)) return false;
  if (a.kind === 'warp') return b.kind === 'warp' && a.warp === b.warp && a.name === b.name;
  if (a.kind === 'enemyGroup') return b.kind === 'enemyGroup' && a.plannedCount === b.plannedCount && a.name === b.name;
  return b.kind === 'via';
}

/** 2つの列の中身が、名前まで、全部同じか。 */
export function sameStops(a: readonly RouteStop[], b: readonly RouteStop[]): boolean {
  return a === b || (a.length === b.length && a.every((stop, at) => sameStop(stop, b[at] as RouteStop)));
}

const isAt = (at: number, count: number): boolean => Number.isInteger(at) && at >= 0 && at < count;
const isSpan = ({ first, last }: StopSpan, count: number): boolean => isAt(first, count) && isAt(last, count) && first <= last;

/** 番号 `at` の点に付く、通る所のはじまり。無ければ（その点が、通る所でも、列の終わりでも）、`at`。 */
function wayOf(stops: readonly RouteStop[], at: number): number {
  let first = at;
  if (at < stops.length && stops[at]?.kind !== 'via') while (stops[first - 1]?.kind === 'via') first -= 1;
  return first;
}
/** 範囲に、はじめの点に付く通る所を足したもの。 */
const withWay = (stops: readonly RouteStop[], { first, last }: StopSpan): StopSpan => ({ first: wayOf(stops, first), last });

/** 通る所だけの範囲か。動かす・消すのは、道筋そのものを直すこと（継ぎ目にしない）。 */
const isWay = (stops: readonly RouteStop[], { first, last }: StopSpan): boolean => stops.slice(first, last + 1).every(({ kind }) => kind === 'via');

/** 点の並べ方：前の列の番号か、新しい点。 */
type Order = readonly (number | RouteStop)[];
/** 前の列の番号 `from` から、`to` の手前まで。 */
const run = (from: number, to: number): number[] => Array.from({ length: Math.max(to - from, 0) }, (_, at) => from + at);

/**
 * 並べ直す。選んでいる範囲と、継ぎ目を、新しい番号にする。
 * `isDrawn`：人が、地図の上で、道筋そのものを直した（新しくとなり合った所を、継ぎ目にしない）。
 * `moved`：動かした、前の列の範囲。
 */
function arrange(work: RouteWork, order: Order, touched: StopSpan | null, { isDrawn = false, moved = null }: { readonly isDrawn?: boolean; readonly moved?: StopSpan | null } = {}): EditedRoute {
  const stops = order.map((from) => (typeof from === 'number' ? (work.stops[from] as RouteStop) : from));
  const now = new Map<number, number>();
  order.forEach((from, at) => {
    if (typeof from === 'number') now.set(from, at);
  });

  const before = new Set(work.seams);
  const isApart = (list: RouteWork['apart'], a: RouteStop, b: RouteStop): boolean => list.some(([c, d]) => samePlace(a.at, c.at) && samePlace(b.at, d.at));
  // どちらかが残る組だけを、覚える（まとめて消した範囲の中は、覚えない）。1手で増えるのは、範囲の端の分だけになる。
  const parted = work.stops.flatMap((stop, at): (readonly [RouteStop, RouteStop])[] => {
    const next = work.stops[at + 1];
    if (next === undefined || next.kind === 'warp' || before.has(at)) return [];
    const [here, there] = [now.get(at), now.get(at + 1)];
    if (here === undefined ? there === undefined : there === here + 1) return [];
    return isApart(work.apart, stop, next) ? [] : [[stop, next]];
  });
  const apart = parted.length === 0 ? work.apart : [...work.apart, ...parted];
  const seams = run(0, order.length - 1).filter((at) => {
    const from = order[at];
    const to = order[at + 1];
    if (typeof from === 'number' && to === from + 1) return before.has(from);
    if (isDrawn || (typeof from !== 'number' && typeof to !== 'number')) return false;
    const a = stops[at] as RouteStop;
    const b = stops[at + 1] as RouteStop;
    return b.kind !== 'warp' && !isApart(apart, a, b);
  });
  return { stops, chosen: follow(work.chosen, now, touched, moved), seams, apart, touched };
}

/**
 * 選んでいた範囲の行き先。
 * - 残った点の、はじめから終わりまで（あいだに入った点も、含む）。1つも残らなければ、代わりに入った点。それも無ければ、null。
 * - 動かして、ばらばらになったら、動かなかった点の、はじめから終わりまで。
 */
function follow(chosen: StopSpan | null, now: ReadonlyMap<number, number>, touched: StopSpan | null, moved: StopSpan | null): StopSpan | null {
  if (chosen === null) return null;
  const olds = run(chosen.first, chosen.last + 1).filter((at) => now.has(at));
  const spanOf = (list: readonly number[]): StopSpan => {
    const places = list.map((at) => now.get(at) as number);
    return { first: places.reduce((a, b) => Math.min(a, b)), last: places.reduce((a, b) => Math.max(a, b)) };
  };
  if (olds.length === 0) return touched;
  const all = spanOf(olds);
  if (moved === null || all.last - all.first + 1 === olds.length) return all;
  return spanOf(olds.filter((at) => at < moved.first || at > moved.last));
}

/** 範囲を選ぶ（null なら、外す）。 */
export function chooseStops(work: RouteWork, span: StopSpan | null): Computed<RouteWork, 'out-of-range'> {
  if (span !== null && !isSpan(span, work.stops.length)) return hasNot('out-of-range');
  return has({ ...work, chosen: span });
}

/** 継ぎ目の道筋を、見直した。 */
export function settleSeam(work: RouteWork, seam: number): RouteWork {
  return { ...work, seams: work.seams.filter((at) => at !== seam) };
}

/**
 * 手で、点を1つ足す。`before` 番めの点の、すぐ前（列の長さなら、終わり）。通る所の途中にも、そのまま入る。
 * 継ぎ目は、できない。継ぎ目に足したら、その継ぎ目は、無くなる。
 */
export function addStop(work: RouteWork, before: number, stop: RouteStop): StopsEdit {
  const { stops } = work;
  if (!isAt(before, stops.length + 1)) return hasNot('out-of-range');
  if (stops.length >= ROUTE_LIMITS.stops) return hasNot('too-many');
  const added = routeStopSchema.safeParse(stop);
  if (!added.success) return hasNot('bad-value');
  return has(arrange(work, [...run(0, before), added.data, ...run(before, stops.length)], { first: before, last: before }, { isDrawn: true }));
}

/** 続いた点（ほかの列から写したもの）を、入れる。`before` 番めの点と、それに付く通る所の、前（列の長さなら、終わり）。 */
export function bringStops(work: RouteWork, before: number, added: readonly RouteStop[]): StopsEdit {
  const { stops } = work;
  if (!isAt(before, stops.length + 1)) return hasNot('out-of-range');
  const at = wayOf(stops, before);
  return put(work, at, at, added);
}

/** 続いた点を、ほかの点（ほかの列から写したもの）に、置き換える。 */
export function replaceStops(work: RouteWork, span: StopSpan, added: readonly RouteStop[]): StopsEdit {
  if (!isSpan(span, work.stops.length)) return hasNot('out-of-range');
  return put(work, wayOf(work.stops, span.first), span.last + 1, added);
}

/** `from` 番めから、`to` 番めの手前までを、`added` に替える。 */
function put(work: RouteWork, from: number, to: number, added: readonly RouteStop[]): StopsEdit {
  const count = work.stops.length;
  if (added.length === 0) return hasNot('empty');
  if (count - (to - from) + added.length > ROUTE_LIMITS.stops) return hasNot('too-many');
  const copies: RouteStop[] = [];
  for (const stop of added) {
    const copy = routeStopSchema.safeParse(stop);
    if (!copy.success) return hasNot('bad-value');
    copies.push(copy.data);
  }
  return has(arrange(work, [...run(0, from), ...copies, ...run(to, count)], { first: from, last: from + copies.length - 1 }));
}

/** 続いた点を、消す。 */
export function removeStops(work: RouteWork, span: StopSpan): StopsEdit {
  const { stops } = work;
  if (!isSpan(span, stops.length)) return hasNot('out-of-range');
  const { first, last } = withWay(stops, span);
  return has(arrange(work, [...run(0, first), ...run(last + 1, stops.length)], null, { isDrawn: isWay(stops, span) }));
}

/**
 * 続いた点を、`before` 番めの点と、それに付く通る所の、前へ動かす（列の長さなら、終わりへ）。ワープの境目も、またげる。
 * 通る所だけを動かすときは、`before` 番めの点の、すぐ前へ。行き先が、その範囲の中か、すぐとなりなら、何も動かない。
 */
export function moveStops(work: RouteWork, span: StopSpan, before: number): StopsEdit {
  const { stops } = work;
  if (!isSpan(span, stops.length) || !isAt(before, stops.length + 1)) return hasNot('out-of-range');
  const { first, last } = withWay(stops, span);
  const isDrawn = isWay(stops, span);
  const to = isDrawn ? before : wayOf(stops, before);
  if ((before >= span.first && before <= span.last + 1) || (to >= first && to <= last + 1)) return has({ ...work, touched: span });
  const block = run(first, last + 1);
  const order = to < first ? [...run(0, to), ...block, ...run(to, first), ...run(last + 1, stops.length)] : [...run(0, first), ...run(last + 1, to), ...block, ...run(to, stops.length)];
  const by = to < first ? to - first : to - last - 1;
  return has(arrange(work, order, { first: span.first + by, last: span.last + by }, { isDrawn, moved: { first, last } }));
}

/** 点1つを、書き換える。`change` が null を返せば、その種類の点には、できない。 */
function rewrite(work: RouteWork, at: number, change: (stop: RouteStop) => RouteStop | null): StopsEdit {
  const stop = work.stops[at];
  if (stop === undefined) return hasNot('out-of-range');
  const wanted = change(stop);
  if (wanted === null) return hasNot('other-kind');
  const next = routeStopSchema.safeParse(wanted);
  if (!next.success) return hasNot('bad-value');
  return has({ ...work, stops: work.stops.with(at, next.data), touched: { first: at, last: at } });
}

/** 敵群か、通る所の、場所を動かす。前後の通る所は、そのまま。 */
export function placeStop(work: RouteWork, at: number, place: MapPosition): StopsEdit {
  return rewrite(work, at, (stop) => (stop.kind === 'warp' ? null : { ...stop, at: place }));
}

/** 敵群の、予定敵数を直す。 */
export function setPlannedCount(work: RouteWork, at: number, plannedCount: number): StopsEdit {
  return rewrite(work, at, (stop) => (stop.kind === 'enemyGroup' ? { ...stop, plannedCount } : null));
}

/** 敵群か、ワープの、名前を直す（null なら、付けない）。 */
export function nameStop(work: RouteWork, at: number, name: string | null): StopsEdit {
  return rewrite(work, at, (stop) => (stop.kind === 'via' ? null : { ...stop, name }));
}
