// 地図の絵を、canvas（2D）に描く（DK-0175）。何を取ってくるかは cells.ts・shelf.ts、いつ描くかは stage.ts。
//
// - マスの絵がまだ無い所は、1つ細かい段の絵か、粗い段の絵を引き伸ばしたものを敷く。色だけのマスは、その色で塗る。
// - マスの端は、画面の画素にそろえる（となりとの間に、すきまの線が出ない）。
// - 絵の色の扱いは、UI-DEC-0079@r3。
import { mapCellAt, type MapTiles, MAP_TILE_SIDE } from '@eliterundb/domain';
import { cellsIn } from './cells.ts';
import type { Shelf } from './shelf.ts';
import { type Box, type Point, scaleOf, type View } from './view.ts';

/** 届いた絵が、下の粗い絵から、入れ替わる長さ（ミリ秒）。 */
export const FADE_MS = 160;
/** 地図の絵の外の色。公式の絵の、陸の無い所の色に、近いもの。 */
export const OUTSIDE = '#10171f'; /* 規格外：地図の外 */

export interface Ground2D {
  readonly tiles: MapTiles;
  readonly shelf: Shelf<ImageBitmap>;
  readonly view: View;
  /** 視点の場所が来る点（px）と、1px に入る画素の数。 */
  readonly middle: Point;
  readonly ratio: number;
  readonly level: number;
  readonly box: Box;
  readonly now: number;
  /** 0 なら、すぐ入れ替える。 */
  readonly fade: number;
  /** 絵がまだ無く、下に敷くものも無いマスの色。省けば、塗らない（地図の外の色のまま）。 */
  readonly blank?: string;
}

/** 場所の軸1つを、canvas の画素にする式。 */
const axis = (middle: number, view: number, { ratio, view: { zoom } }: Ground2D) => (spot: number) => Math.round((middle + (spot - view) * scaleOf(zoom)) * ratio);

/** 地面を描く。canvas は、はじめに、地図の外の色で塗ってあるものとする。返すもの：まだ入れ替わっている途中か。 */
export function paintGround(pen: CanvasRenderingContext2D, ground: Ground2D): boolean {
  const { tiles, shelf, view, middle, level, box, now, fade, blank } = ground;
  const [across, down] = [axis(middle.x, view.x, ground), axis(middle.y, view.y, ground)];
  const from = tiles.zooms[0];
  let isFading = false;
  /** マス（`at` の段の `x, y`）の中の、`part` 分の1の升目 (`px, py`) を、画素の枠に描く。 */
  const cell = (at: number, x: number, y: number, part: number, px: number, py: number, x0: number, y0: number, w: number, h: number, alpha = 1): boolean => {
    const what = mapCellAt(tiles, at, x, y);
    if (what === null) return false;
    if (what.kind === 'color') {
      pen.fillStyle = what.color;
      pen.fillRect(x0, y0, w, h);
      return true;
    }
    const got = shelf.take(what.path, now);
    if (got === null) return false;
    const side = MAP_TILE_SIDE / part;
    if (alpha < 1) pen.globalAlpha = alpha;
    pen.drawImage(got.bitmap, px * side, py * side, side, side, x0, y0, w, h);
    if (alpha < 1) pen.globalAlpha = 1;
    return true;
  };
  const side = MAP_TILE_SIDE / scaleOf(level);
  const edges = (origin: number, project: (spot: number) => number) => (at: number) => project(at * side - origin);
  const [column, row] = [edges(tiles.origin[0], across), edges(tiles.origin[1], down)];
  const { left, top, right, bottom } = cellsIn(tiles, level, box);
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const [x0, y0] = [column(x), row(y)];
      const [w, h] = [column(x + 1) - x0, row(y + 1) - y0];
      const what = mapCellAt(tiles, level, x, y);
      if (what === null) continue;
      const got = what.kind === 'picture' ? shelf.take(what.path, now) : null;
      const isWhole = what.kind === 'color' || (got !== null && got.age >= fade);
      if (!isWhole) {
        // 粗い段へ、絵があるまでさかのぼる。
        let hasUnder = false;
        for (let up = 1; !hasUnder && level - up >= from; up++) {
          const part = 2 ** up;
          hasUnder = cell(level - up, Math.floor(x / part), Math.floor(y / part), part, x % part, y % part, x0, y0, w, h);
        }
        if (got === null) {
          if (!hasUnder && blank !== undefined) {
            pen.fillStyle = blank;
            pen.fillRect(x0, y0, w, h);
          }
          // 引いた直後は、さっきまで見えていた、細かい段の絵がある。
          if (level < tiles.zooms[1]) {
            const [halfW, halfH] = [Math.round(w / 2), Math.round(h / 2)];
            for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
              cell(level + 1, 2 * x + dx, 2 * y + dy, 1, 0, 0, x0 + dx * halfW, y0 + dy * halfH, dx === 0 ? halfW : w - halfW, dy === 0 ? halfH : h - halfH);
            }
          }
          continue;
        }
        isFading = true;
      }
      cell(level, x, y, 1, 0, 0, x0, y0, w, h, got === null || isWhole ? 1 : got.age / fade);
    }
  }
  return isFading;
}

/** 階の絵を、枠に重ねる。返すもの：`paintGround` と同じ。 */
export function paintFloor(pen: CanvasRenderingContext2D, ground: Ground2D, key: string, [left, top, right, bottom]: Box): boolean {
  const got = ground.shelf.take(key, ground.now);
  if (got === null) return false;
  const [across, down] = [axis(ground.middle.x, ground.view.x, ground), axis(ground.middle.y, ground.view.y, ground)];
  const isWhole = got.age >= ground.fade;
  pen.globalAlpha = isWhole ? 1 : got.age / ground.fade;
  pen.drawImage(got.bitmap, across(left), down(top), across(right) - across(left), down(bottom) - down(top));
  pen.globalAlpha = 1;
  return !isWhole;
}
