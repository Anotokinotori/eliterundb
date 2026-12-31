// 地図の視点の計算（DK-0174）。DOM を使わない、ただの関数。
//
// - 場所（Spot）は、いつもゲームの座標（DK-0111）。画面の点（Point）は、地図の左上からの、CSS の px。
// - 視点（View）は「板に隠れていない所の真ん中（middle）に、どの場所が来るか」と、寄り方（zoom。1 増えると2倍。0 で、ゲームの1が 1px）。
//   真ん中を基準に持つので、板が開いて middle が動いても、視点は変わらない（見ていた所が、見える所の真ん中に残る）。
import { MAP_CELL, type MapTiles, mapGridOf, MAP_TILE_SIDE, mapSpotOf } from '@eliterundb/domain';

export interface Spot {
  readonly x: number;
  readonly y: number;
}
export type Point = Spot;
/** ゲームの座標の範囲（左・上・右・下）。階の枠と、同じ形。 */
export type Box = readonly [left: number, top: number, right: number, bottom: number];
export interface Size {
  readonly width: number;
  readonly height: number;
}
/** 板や頭に隠れる分（px）。 */
export interface Sides {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}
export interface View extends Spot {
  readonly zoom: number;
}
/** 地図1枚の、動ける広さ。 */
export interface Ground {
  /** 絵のある所の全部。視点は、この外へ出ない。 */
  readonly whole: Box;
  /** 寄れる限り。 */
  readonly max: number;
}
/**
 * 見せたい所。
 * - `spot`：その場所を、見える所の真ん中に。`zoom` を省くと、今の寄り方のまま。
 * - `fit`：範囲の全部が、隠れていない所に入るように。`zoom` は、それより寄らない限り。
 * - `fill`：板の下まで含めた画面の全部を、範囲の中で埋めるように（範囲の外を見せない）。`spot` を真ん中に。
 */
export type Aim = { readonly spot: Spot; readonly zoom?: number } | { readonly fit: Box; readonly zoom?: number } | { readonly fill: Box; readonly spot?: Spot };

export const NO_SIDES: Sides = { top: 0, right: 0, bottom: 0, left: 0 };
/** いちばん細かい絵を、この段だけ引き伸ばした所まで寄れる。 */
const BEYOND = 1;
/** 範囲を収めるときの、まわりの空き（px。狭い所では、幅の 8% まで）。 */
const MARGIN = 24;
const LEAST = 160;
/** 隠れていない所が、縦か横で、これより狭ければ、地図は、もう見えていないとみる（px）。 */
const SEEN = 64;
/** 端の外へ引っ張ったときに、付いてくる限り（px）。 */
const STRETCH = 120;

export const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), Math.max(min, max));
export const scaleOf = (zoom: number): number => 2 ** zoom;
export const middleSpot = ([left, top, right, bottom]: Box): Spot => ({ x: (left + right) / 2, y: (top + bottom) / 2 });
export const isInside = ([left, top, right, bottom]: Box, { x, y }: Spot): boolean => x >= left && x <= right && y >= top && y <= bottom;
export const overlaps = (a: Box, b: Box): boolean => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

/** 隠れていない所の大きさ。ほとんど隠れているときも、`LEAST` は見えるものとして数える（地図が、点になるまで引かない）。 */
export const openOf = ({ width, height }: Size, { top, right, bottom, left }: Sides): Size => ({ width: Math.max(1, Math.min(width, LEAST), width - left - right), height: Math.max(1, Math.min(height, LEAST), height - top - bottom) });
/** 数える、隠れる分。板をいっぱいに開いて、地図が見えなくなったら、前に数えた分のまま（見ていた所と、選んだ階が、残る）。前の分でも見えない大きさに替わっていたら、無いものとする。 */
export function sidesOf(now: Sides, was: Sides, { width, height }: Size): Sides {
  const isSeen = ({ top, right, bottom, left }: Sides): boolean => width - left - right >= SEEN && height - top - bottom >= SEEN;
  return isSeen(now) ? now : isSeen(was) ? was : NO_SIDES;
}
/** 隠れていない所の、真ん中。 */
export const middleOf = ({ width, height }: Size, { top, right, bottom, left }: Sides): Point => ({ x: clamp((left + width - right) / 2, 0, width), y: clamp((top + height - bottom) / 2, 0, height) });

/** 場所が出る、画面の点。 */
export const pointOf = (view: View, middle: Point, { x, y }: Spot): Point => ({ x: middle.x + (x - view.x) * scaleOf(view.zoom), y: middle.y + (y - view.y) * scaleOf(view.zoom) });
/** 画面の点にある、場所。 */
export const spotOf = (view: View, middle: Point, { x, y }: Point): Spot => ({ x: view.x + (x - middle.x) / scaleOf(view.zoom), y: view.y + (y - middle.y) / scaleOf(view.zoom) });
/** 場所 `spot` を、画面の点 `point` に置いた視点。 */
export const viewWith = (spot: Spot, point: Point, zoom: number, middle: Point): View => ({ x: spot.x - (point.x - middle.x) / scaleOf(zoom), y: spot.y - (point.y - middle.y) / scaleOf(zoom), zoom });
/** 画面の点 `point` の下の場所を動かさずに、寄り方を替えた視点。 */
export const zoomedAt = (view: View, middle: Point, point: Point, zoom: number): View => viewWith(spotOf(view, middle, point), point, zoom, middle);

/** 画面に出ている範囲。`sides` を渡すと、隠れている分を除く。 */
export function boxOf(view: View, middle: Point, { width, height }: Size, { top, right, bottom, left }: Sides = NO_SIDES): Box {
  const from = spotOf(view, middle, { x: left, y: top });
  const to = spotOf(view, middle, { x: Math.max(left, width - right), y: Math.max(top, height - bottom) });
  return [from.x, from.y, to.x, to.y];
}

/** 範囲の全部が、隠れていない所に入る寄り方。 */
export function fitZoom([left, top, right, bottom]: Box, { width, height }: Size, margin = MARGIN): number {
  const room = (side: number): number => Math.max(1, side - 2 * Math.min(margin, side * 0.08));
  return Math.log2(Math.min(room(width) / Math.max(1, right - left), room(height) / Math.max(1, bottom - top)));
}

/** 引ける限りと、寄れる限り。引ける限りは、全部がちょうど入る所。 */
export function limitsOf({ whole, max }: Ground, size: Size, sides: Sides): { readonly min: number; readonly max: number } {
  return { min: Math.min(max, fitZoom(whole, openOf(size, sides))), max };
}

/** 視点を、寄れる・引ける限りと、動ける広さの中に収める。 */
export function kept(view: View, ground: Ground, size: Size, sides: Sides): View {
  const { min, max } = limitsOf(ground, size, sides);
  const [left, top, right, bottom] = ground.whole;
  return { x: clamp(view.x, left, right), y: clamp(view.y, top, bottom), zoom: clamp(view.zoom, min, max) };
}

/** 引っ張っているあいだの視点。端の外へは、外へ出るほど重くなりながら、`STRETCH` まで付いてくる。 */
export function stretched(view: View, ground: Ground, size: Size, sides: Sides): View {
  const home = kept(view, ground, size, sides);
  const scale = scaleOf(home.zoom);
  const soft = (over: number): number => {
    const px = Math.abs(over) * scale;
    return (Math.sign(over) * ((px * STRETCH) / (px + 2 * STRETCH))) / scale;
  };
  return { x: home.x + soft(view.x - home.x), y: home.y + soft(view.y - home.y), zoom: home.zoom };
}

/** 見せたい所の視点（限りの中に収めたもの）。`now`：寄り方を省いたときに使う、今の視点。 */
export function aimed(aim: Aim, now: View, ground: Ground, size: Size, sides: Sides): View {
  const keep = (view: View): View => kept(view, ground, size, sides);
  if ('fit' in aim) return keep({ ...middleSpot(aim.fit), zoom: Math.min(aim.zoom ?? ground.max, fitZoom(aim.fit, openOf(size, sides))) });
  if (!('fill' in aim)) return keep({ ...aim.spot, zoom: aim.zoom ?? now.zoom });
  // 真ん中から、画面の4つの端までの長さが、どれも、範囲の端までに収まる所まで寄る。
  const [left, top, right, bottom] = aim.fill;
  const middle = middleOf(size, sides);
  const spot = aim.spot === undefined || !isInside(aim.fill, aim.spot) ? null : aim.spot;
  if (spot === null) {
    const zoom = clamp(Math.log2(Math.max(size.width / Math.max(1, right - left), size.height / Math.max(1, bottom - top))), -Infinity, ground.max);
    return keep(viewWith(middleSpot(aim.fill), { x: size.width / 2, y: size.height / 2 }, zoom, middle));
  }
  const need = [middle.x / (spot.x - left), (size.width - middle.x) / (right - spot.x), middle.y / (spot.y - top), (size.height - middle.y) / (bottom - spot.y)];
  return keep({ ...spot, zoom: Math.log2(Math.max(...need.filter((one) => one > 0))) });
}

/** 地図1枚の、動ける広さ。絵のあるマス（色だけ・何も無いマスの外）を、いちばん細かい段で囲む。絵が1枚も無ければ、組の全体。 */
export function groundOf(tiles: MapTiles): Ground {
  const [, max] = tiles.zooms;
  const [columns, rows] = mapGridOf(tiles, max) ?? [0, 0];
  const cells = tiles.cells.at(-1) ?? '';
  const [side, scale] = [MAP_TILE_SIDE, scaleOf(max)];
  let [left, top, right, bottom] = [columns, rows, 0, 0];
  for (let at = cells.indexOf(MAP_CELL.picture); at >= 0; at = cells.indexOf(MAP_CELL.picture, at + 1)) {
    const [x, y] = [at % columns, Math.floor(at / columns)];
    [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x + 1), Math.max(bottom, y + 1)];
  }
  const [width, height] = tiles.size;
  const found = left < right ? [left, top, right, bottom].map((cell) => (cell * side) / scale) : [0, 0, width, height];
  const [from, to] = [mapSpotOf(tiles, { x: found[0] ?? 0, y: found[1] ?? 0 }), mapSpotOf(tiles, { x: Math.min(width, found[2] ?? 0), y: Math.min(height, found[3] ?? 0) })];
  return { whole: [from.x, from.y, to.x, to.y], max: max + BEYOND };
}
