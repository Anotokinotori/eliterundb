// 地図の上で囲む範囲の計算（DK-0201）。DOM を使わない、ただの関数。
import { type Box, clamp, scaleOf, type Spot } from './view.ts';

/** 囲んだ範囲。ゲームの座標の、整数。 */
export interface MapAreaBox {
  readonly map: string;
  readonly box: Box;
}
/** 縦か横が、画面で、これより短い囲みは、囲んだことにしない（px。押しただけ・手がすべった）。 */
const LEAST = 16;

/** 向かい合う2つの角から、範囲を作る。どの角から引いても、同じ。地図の外へは、出ない。 */
export function areaOf(a: Spot, b: Spot, [left, top, right, bottom]: Box): Box {
  const [x, y] = [[a.x, b.x], [a.y, b.y]].map((ends, at) => ends.map((end) => Math.round(clamp(end, at === 0 ? left : top, at === 0 ? right : bottom))));
  return [Math.min(...x!), Math.min(...y!), Math.max(...x!), Math.max(...y!)];
}
/** 囲んだとみる大きさか。 */
export const isArea = ([left, top, right, bottom]: Box, zoom: number): boolean => Math.min(right - left, bottom - top) * scaleOf(zoom) >= LEAST;
