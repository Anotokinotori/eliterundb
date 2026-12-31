// ルートの線と地点の計算（DK-0188〜DK-0191）。DOM を知らない、ただの関数。
//
// - 線は、点と点のあいだ。次の点がワープなら、飛ぶ線（点線）、ほかは、歩く線。通る所（via）で、曲がる。
// - 描くのは、いまの地図の分だけ。ほかの地図へ続く所は、`Door` になる。
// - 強さは2つで、別々に決まる：選んだ区間か（`tone`。太さ）と、いまの階か（`isOff`。薄さ）。
// - 点の場所は、点の列の写し。ワープは、番号が、いまの地図のデータにあれば、いまの場所（DK-0110）。
import { type MapPosition, routeSegments, type RouteStop } from '@eliterundb/domain';
import { Grid, isFrom, stepOf } from './marks.ts';
import { type Box, type Point, scaleOf, type Spot } from './view.ts';

/** 続いた区間。区間の番号（0 から）で、両端を含む。 */
export interface RouteRange {
  readonly first: number;
  readonly last: number;
}
/** `strong`：選んだ区間。`dim`：選んだ区間があるときの、ほかの区間。`plain`：何も選んでいないときと、走っているときの、次の区間。 */
export type Tone = 'dim' | 'plain' | 'strong';
interface Part {
  /** 区間の番号（0 から）。飛ぶ線は、飛んだ先の区間。 */
  readonly segment: number;
  readonly tone: Tone;
  /** 見ている階に、無い。 */
  readonly isOff: boolean;
}
export interface Stop extends Part, Spot {
  /** 点の列の番号。 */
  readonly at: number;
  readonly kind: RouteStop['kind'];
  /** 予定敵数（敵地点だけ）。 */
  readonly count: number;
  readonly isChosen: boolean;
  /** いまの地図のデータに、無いワープ。 */
  readonly isGone: boolean;
  /** 同じ場所のワープが重なるとき、横へずらす長さ（px）。 */
  readonly dx: number;
}
export interface Leg extends Part {
  readonly kind: 'walk' | 'warp';
  readonly from: Spot;
  readonly to: Spot;
  /** この番号の点と、次の点のあいだ。 */
  readonly after: number;
}
/** ほかの地図へ（から）続く所。`at`：いまの地図の側の点。`isOut`：ここから出る。 */
export interface Door extends Part, Spot {
  readonly at: number;
  readonly map: string;
  readonly isOut: boolean;
}
export interface RouteShape {
  /** 下から描く順。 */
  readonly stops: readonly Stop[];
  readonly legs: readonly Leg[];
  readonly doors: readonly Door[];
}
export interface ShapeInput {
  readonly stops: readonly RouteStop[];
  readonly map: string;
  readonly floor: string | null;
  readonly range: RouteRange | null;
  readonly next: number | null;
  readonly chosen: number | null;
  /** いまの地図のワープの場所。まだ分からなければ null（写しの場所に描く）。 */
  readonly warps: ReadonlyMap<string, Spot> | null;
  /** 引っ張っている途中の点。 */
  readonly moved?: { readonly stop: number; readonly spot: Spot } | null;
  /** この区間だけの形にする（ほかの区間は、無いものとする）。 */
  readonly only?: RouteRange | null;
}

/** 点ごとの、区間の番号（0 から）。 */
export function segmentsOf(stops: readonly RouteStop[]): number[] {
  return routeSegments(stops).flatMap(({ first, last }, segment) => Array<number>(last - first + 1).fill(segment));
}

const RANK: Readonly<Record<Tone, number>> = { dim: 0, plain: 1, strong: 2 };
/** 上に描くものほど、大きい：選んだもの → 強いもの → いまの階のもの → 区間の番号 → 番号の小さいもの。 */
const order = (a: Stop, b: Stop): number => Number(a.isChosen) - Number(b.isChosen) || RANK[a.tone] - RANK[b.tone] || Number(b.isOff) - Number(a.isOff) || Number(a.kind === 'warp') - Number(b.kind === 'warp') || b.at - a.at;
/** 同じ場所のワープを、横に並べる間（px）。 */
const BESIDE = 26;

export function shapeOf({ stops, map, floor, range, next, chosen, warps, moved = null, only = null }: ShapeInput): RouteShape {
  const segments = segmentsOf(stops);
  const isIn = (segment: number): boolean => only === null || (segment >= only.first && segment <= only.last);
  const toneOf = (segment: number): Tone => (range === null ? 'plain' : segment >= range.first && segment <= range.last ? 'strong' : segment === next ? 'plain' : 'dim');
  const isOff = (stop: RouteStop): boolean => floor !== null && stop.at.floor !== floor;
  const spotOf = (stop: RouteStop, at: number): Spot => (moved?.stop === at ? moved.spot : ((stop.kind === 'warp' ? warps?.get(stop.warp) : null) ?? stop.at));
  const shown: Stop[] = [];
  const legs: Leg[] = [];
  const doors: Door[] = [];
  const piles = new Map<string, number>();
  stops.forEach((stop, at) => {
    const segment = segments[at] ?? 0;
    if (!isIn(segment)) return;
    const here = stop.at.map === map;
    const { x, y } = spotOf(stop, at);
    if (here) {
      const pile = `${x} ${y}`;
      const under = stop.kind === 'warp' ? (piles.get(pile) ?? 0) : 0;
      if (stop.kind === 'warp') piles.set(pile, under + 1);
      shown.push({ x, y, at, kind: stop.kind, count: stop.kind === 'enemyGroup' ? stop.plannedCount : 0, segment, tone: toneOf(segment), isOff: isOff(stop), isChosen: at === chosen, isGone: stop.kind === 'warp' && warps !== null && !warps.has(stop.warp), dx: under * BESIDE });
    }
    const to = stops[at + 1];
    const ahead = segments[at + 1] ?? 0;
    if (to === undefined || !isIn(ahead)) return;
    // 飛ぶ線は、両側の区間の、弱いほうに合わせる（1つの区間を選んだとき、強いのは、その区間の歩く線だけ）。
    const [a, b] = [toneOf(segment), toneOf(ahead)];
    const part: Part = { segment: ahead, tone: RANK[a] < RANK[b] ? a : b, isOff: isOff(stop) || isOff(to) };
    if (here && to.at.map === map) legs.push({ ...part, kind: to.kind === 'warp' ? 'warp' : 'walk', from: { x, y }, to: spotOf(to, at + 1), after: at });
    else if (here) doors.push({ ...part, x, y, at, map: to.at.map, isOut: true });
    else if (to.at.map === map) doors.push({ ...part, ...pick(spotOf(to, at + 1)), at: at + 1, map: stop.at.map, isOut: false });
  });
  return { stops: shown.sort(order), legs, doors };
}
const pick = ({ x, y }: Spot): Spot => ({ x, y });

/** 点の列の、その地図の分（`range` があれば、その区間の分）の広さ。1つも無ければ null。 */
export function routeBox(stops: readonly RouteStop[], map: string, range: RouteRange | null = null): Box | null {
  const segments = segmentsOf(stops);
  const inside = stops.filter((stop, at) => stop.at.map === map && (range === null || ((segments[at] ?? 0) >= range.first && (segments[at] ?? 0) <= range.last)));
  if (inside.length === 0) return null;
  const [xs, ys] = [inside.map(({ at }) => at.x), inside.map(({ at }) => at.y)];
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
/** 点のいちばん多い地図。点が1つも無ければ null。 */
export function mainMap(stops: readonly RouteStop[], range: RouteRange | null = null): string | null {
  const segments = segmentsOf(stops);
  const counts = new Map<string, number>();
  stops.forEach(({ at: { map } }, at) => {
    const segment = segments[at] ?? 0;
    if (range === null || (segment >= range.first && segment <= range.last)) counts.set(map, (counts.get(map) ?? 0) + 1);
  });
  return [...counts].reduce<readonly [string, number] | null>((best, one) => (best === null || one[1] > best[1] ? one : best), null)?.[0] ?? null;
}

// ---- 混み合ったとき

/** 区間の番号と、敵地点の丸の大きさ（px）。3桁の丸は、少し大きい。 */
export const STEP_SIDE = 25;
export const countSide = (count: number): number => (count > 99 ? 32 : 26);
/** 敵地点の数を、出し始める寄り方。これより引いたら、選んだ区間と、選んだ地点の数だけ。 */
export const COUNTS_FROM = -3;

/** 数を出す敵地点。ほかの敵地点は、小さな点。いつも出ている区間の番号とも、先に選んだ数とも、重ならないものだけ（選んだ地点は、いつも）。 */
export function countedIn({ stops }: RouteShape, zoom: number, unit: number): ReadonlySet<number> {
  // 同じ段のあいだは、替わらない（少し動かすたびに、出たり消えたりしない）。
  const step = stepOf(zoom - Math.log2(unit));
  const scale = scaleOf(step);
  const taken = new Grid<Spot & { readonly half: number }>([], 48 / scale);
  const put = (one: Stop, half: number): void => taken.add({ x: one.x + one.dx / scale, y: one.y, half });
  const isFree = (one: Stop, half: number): boolean => {
    let isOpen = true;
    const far = 40 / scale;
    taken.near([one.x - far, one.y - far, one.x + far, one.y + far], (other) => {
      if (Math.hypot(other.x - one.x, other.y - one.y) * scale < other.half + half) isOpen = false;
    });
    return isOpen;
  };
  const counted = new Set<number>();
  for (const one of stops) if (one.kind === 'warp') put(one, STEP_SIDE / 2);
  for (const one of stops.toSorted((a, b) => order(b, a))) {
    if (one.kind !== 'enemyGroup') continue;
    const half = countSide(one.count) / 2;
    if (!one.isChosen && ((one.tone !== 'strong' && !isFrom(step, COUNTS_FROM)) || !isFree(one, half))) continue;
    counted.add(one.at);
    put(one, half);
  }
  return counted;
}

// ---- 線

/** 線の、枠の中にある分（はじめからの割合）。無ければ null。 */
export function clipped(a: Point, b: Point, [left, top, right, bottom]: Box): readonly [number, number] | null {
  let [from, to] = [0, 1];
  for (const [start, way, low, high] of [[a.x, b.x - a.x, left, right], [a.y, b.y - a.y, top, bottom]] as const) {
    if (way === 0) {
      if (start < low || start > high) return null;
      continue;
    }
    const [near, far] = way > 0 ? [(low - start) / way, (high - start) / way] : [(high - start) / way, (low - start) / way];
    [from, to] = [Math.max(from, near), Math.min(to, far)];
  }
  return from <= to ? [from, to] : null;
}
/** 向きの印を置く間と、端の地点から離す長さ（px）。 */
const ARROW = { every: 170, clear: 25 } as const;
/** 長さ `length` の線の上の、向きの印の場所（はじめからの px）。短い線では、真ん中に1つ。短すぎれば、無い。 */
export function* arrowsOn(length: number, [from, to]: readonly [number, number] = [0, length]): Generator<number> {
  const first = Math.min(ARROW.every, length) / 2;
  for (let at = first + Math.max(0, Math.ceil((from - first) / ARROW.every)) * ARROW.every; at <= Math.min(to, length - ARROW.clear); at += ARROW.every) yield at;
}

// ---- 押した所

export interface RouteHit extends Pick<Part, 'segment'> {
  /** `stop`：地点。`leg`：線（`at` の点と、次の点のあいだ）。 */
  readonly kind: 'stop' | 'leg';
  /** 点の列の番号。 */
  readonly at: number;
}
/** 点から線までの長さ。 */
const farFrom = ({ x, y }: Point, a: Point, b: Point): number => {
  const [wide, high] = [b.x - a.x, b.y - a.y];
  const long = wide ** 2 + high ** 2;
  const part = long === 0 ? 0 : Math.min(1, Math.max(0, ((x - a.x) * wide + (y - a.y) * high) / long));
  return Math.hypot(a.x + wide * part - x, a.y + high * part - y);
};
/** 指で押すときに受ける、真ん中からの長さ（px）と、マウスで線を押すときの長さ。 */
const REACH = { touch: 22, leg: 8 } as const;

/** 押した点の、地点。形の上なら、いちばん上のもの。指なら、形の外でも、近いもの。`reachOf`：見えている形の、真ん中からの長さ（px）。描いていなければ 0。 */
export function stopAt({ stops }: RouteShape, point: Point, place: (spot: Spot) => Point, unit: number, isTouch: boolean, reachOf: (stop: Stop) => number): Stop | null {
  let best: { readonly stop: Stop; readonly far: number } | null = null;
  for (const stop of stops.toReversed()) {
    const half = reachOf(stop) * unit;
    if (half === 0) continue;
    const { x, y } = place(stop);
    const [wide, high] = [Math.abs(x + stop.dx * unit - point.x), Math.abs(y - point.y)];
    const far = Math.hypot(wide, high);
    if ((stop.kind === 'warp' ? wide + high : far) <= half) return stop; // 区間の番号は、菱形
    if (isTouch && far <= Math.max(half, REACH.touch) && far < (best?.far ?? Infinity)) best = { stop, far };
  }
  return best?.stop ?? null;
}
/** 押した点の、線。いちばん近いもの（同じ近さなら、強いほう）。 */
export function legAt({ legs }: RouteShape, point: Point, place: (spot: Spot) => Point, unit: number, isTouch: boolean): Leg | null {
  let best: { readonly leg: Leg; readonly far: number } | null = null;
  for (const leg of legs) {
    const far = farFrom(point, place(leg.from), place(leg.to));
    if (far > (isTouch ? REACH.touch : REACH.leg * unit)) continue;
    if (best === null || far < best.far - 1 || (far < best.far + 1 && RANK[leg.tone] > RANK[best.leg.tone])) best = { leg, far };
  }
  return best?.leg ?? null;
}

// ---- 直す・呼ぶ

/** 点を動かした先。階は、そのまま。 */
export function movedTo({ at }: RouteStop, { x, y }: Spot): MapPosition {
  const round = (value: number): number => Math.round(value * 10) / 10;
  return { ...at, x: round(x), y: round(y) };
}
export const isMovable = (stop: RouteStop | undefined): boolean => stop !== undefined && stop.kind !== 'warp';

/** 読み上げで呼ぶ、点の名前。敵地点は、区間の中の順番で呼ぶ（名前があれば、名前も）。 */
export function stopName(stops: readonly RouteStop[], at: number): string {
  const stop = stops[at];
  if (stop === undefined) return '';
  const segment = segmentsOf(stops)[at] ?? 0;
  const label = `区間${segment + 1}`;
  if (stop.kind === 'warp') return `${label}の始まり${stop.name === null ? '' : `：${stop.name}`}`;
  if (stop.kind === 'via') return `${label}の曲がり目`;
  const { first = 0 } = routeSegments(stops)[segment] ?? {};
  const nth = stops.slice(first, at + 1).filter(({ kind }) => kind === 'enemyGroup').length;
  return `${label}の敵地点${nth}${stop.name === null ? '' : `：${stop.name}`}（予定${stop.plannedCount}体）`;
}
