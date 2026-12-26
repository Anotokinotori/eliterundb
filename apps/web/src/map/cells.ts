// 地図の絵の、どのマスが要るか（DK-0175）。DOM を使わない、ただの関数。
//
// 絵は、段（level）ごとに 256 四方のマスに分かれている。段 0 は、ゲームの1が1画素。1つ下がるごとに、半分の大きさ。
import { mapCellAt, mapGridOf, mapPixelOf, type MapTiles, MAP_TILE_SIDE } from '@eliterundb/domain';
import { type Box, clamp, scaleOf } from './view.ts';

/** 絵の細かさを決めるときに数える、画面の細かさの限り。3倍の画面でも、2倍の絵で足りる（通信と場所を、増やさない）。 */
const FINE = 2;
/** 絵を引き伸ばしてよい限り（2 の何乗か）。これより伸びるなら、1つ細かい段にする。 */
const LOOSE = 0.4;

/** マスの範囲（右と下は、含まない）。 */
export interface Cells {
  readonly level: number;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}
/** 1枚の絵。`side`：解くときの、長いほうの限り（画素。省けば、そのまま）。 */
export interface Wanted {
  readonly key: string;
  readonly path: string;
  readonly side?: number;
}

/** 画面に出すのに、ちょうどよい段。 */
export function levelFor({ zooms: [from, to] }: Pick<MapTiles, 'zooms'>, zoom: number, ratio: number): number {
  return clamp(Math.ceil(zoom + Math.log2(clamp(ratio, 1, FINE)) - LOOSE) || 0, from, to);
}

/** 範囲（ゲームの座標）に掛かる、その段のマス。`more`：まわりに足すマスの数。 */
export function cellsIn(tiles: MapTiles, level: number, [left, top, right, bottom]: Box, more = 0): Cells {
  const [columns, rows] = mapGridOf(tiles, level) ?? [0, 0];
  const side = MAP_TILE_SIDE / scaleOf(level);
  const [from, to] = [mapPixelOf(tiles, { x: left, y: top }), mapPixelOf(tiles, { x: right, y: bottom })];
  const near = (value: number, count: number): number => clamp(value, 0, count);
  return {
    level,
    left: near(Math.floor(from.x / side) - more, columns),
    top: near(Math.floor(from.y / side) - more, rows),
    right: near(Math.ceil(to.x / side) + more, columns),
    bottom: near(Math.ceil(to.y / side) + more, rows),
  };
}

/** 範囲の中の、絵のあるマスの道。範囲の真ん中に近い順。 */
export function picturesIn(tiles: MapTiles, { level, left, top, right, bottom }: Cells): string[] {
  const found: { readonly path: string; readonly far: number }[] = [];
  const [x0, y0] = [(left + right - 1) / 2, (top + bottom - 1) / 2];
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const cell = mapCellAt(tiles, level, x, y);
      if (cell?.kind === 'picture') found.push({ path: cell.path, far: Math.hypot(x - x0, y - y0) });
    }
  }
  return found.sort((a, b) => a.far - b.far).map(({ path }) => path);
}

/**
 * 取っておく絵を、取る順に並べる：いちばん粗い段の全部（どこへ動いても、下に敷ける）→ 階の絵 → `box` に見える所 → そのまわり1マス。
 * `box` は、いまの動きが終わったときに見える範囲を渡す（通り過ぎるだけの所は、取らない）。
 */
export function wantedFor(tiles: MapTiles, box: Box, level: number, floor: Wanted | null): Wanted[] {
  const [columns, rows] = mapGridOf(tiles, tiles.zooms[0]) ?? [0, 0];
  const all = [{ level: tiles.zooms[0], left: 0, top: 0, right: columns, bottom: rows }, null, cellsIn(tiles, level, box), cellsIn(tiles, level, box, 1)];
  const wanted = new Map<string, Wanted>();
  for (const cells of all) {
    if (cells === null) {
      if (floor !== null) wanted.set(floor.key, floor);
      continue;
    }
    for (const path of picturesIn(tiles, cells)) if (!wanted.has(path)) wanted.set(path, { key: path, path });
  }
  return [...wanted.values()];
}
