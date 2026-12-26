// 試験で使う、作り物の地図（DK-0174）。絵の中身は無い。
import { MAP_TILE_SIDE, type MapTiles } from '@eliterundb/domain';

const HASH = '0123456789abcdef';

/** 作り物の、タイルの組。`cellOf`：段と、マスの場所から、マスの字。 */
export function tilesOf({ set = '1', size = [4096, 3072], origin = [1000, 500], zooms = [-3, 0], colors = ['#296873'] /* 規格外：試験の作り物 */, cellOf = () => '.' }: { set?: string; size?: [number, number]; origin?: [number, number]; zooms?: [number, number]; colors?: string[]; cellOf?: (zoom: number, x: number, y: number) => string } = {}): MapTiles {
  const cells = Array.from({ length: zooms[1] - zooms[0] + 1 }, (_, i) => {
    const zoom = zooms[0] + i;
    const [columns, rows] = size.map((side) => Math.ceil((side * 2 ** zoom) / MAP_TILE_SIDE)) as [number, number];
    return Array.from({ length: columns * rows }, (_cell, at) => cellOf(zoom, at % columns, Math.floor(at / columns))).join('');
  });
  return { set: `${set}-${HASH}`, origin, size, zooms, colors, cells };
}

/** 種から決まる、でたらめな数（0 以上 1 未満）。 */
export function randomOf(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}
