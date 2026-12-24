// 公式のタイルを確かめて、配る形の組にする（DK-0112・DK-0114）。画像を変える部品（sharp）を使うのは、ここと shrink.ts だけ。
//
// - 1枚ごと：256 四方の WebP として、終わりまで読めるか。1枚でも欠けたら、組にしない。
// - 1色のタイルと、何も描かれていないタイルは、ファイルにせず、マスの字にする（地図の8割が、これ）。
// - 組の全部：粗い段の絵は、細かい段の絵を縮めたものか（升目ごとの、平均の色で見る。ほかの所のタイル・別の版が混ざると、気づく）。
// - 前の組と：ゲームの座標で重ねて、模様が合うか（版が変わって、原点が、まちがって出たときに、気づく）。
import { MAP_CELL, MAP_COLOR_CELLS, MAP_TILE_SIDE, type MapTiles, mapCellAt, mapGridOf, mapTilePath } from '@eliterundb/domain';
import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { AT_ONCE, eachOf, MixedError, PartError } from './official.ts';
import type { Sheet } from './read.ts';

/** 圧縮の強さ（WebP）。変えるときは、make.ts の `FORM` も上げる。 */
const WEBP = { quality: 85, smartSubsample: true, effort: 4 } as const;
/** 粗い段と細かい段の、升目ごとの、平均の色の差の上限（0〜255）。今の7つの地図では、大きくても 3.2。 */
const STEP_DIFF = 6;

export const hashOf = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex').slice(0, 16);

/** 組の、画像のあるマスの全部。段・上から・左からの順。 */
export function* tilesOf(tiles: MapTiles): Generator<{ readonly key: string; readonly path: string }> {
  for (let zoom = tiles.zooms[0]; zoom <= tiles.zooms[1]; zoom++) {
    const [columns, rows] = mapGridOf(tiles, zoom) ?? [0, 0];
    for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) if (mapCellAt(tiles, zoom, x, y)?.kind === 'picture') yield { key: `${zoom}/${x}_${y}`, path: mapTilePath(tiles.set, zoom, x, y) };
  }
}

/** 組の名前。画像の全部の中身から決まる（置き場所から運ぶときも、これで確かめる）。`tiles` は、`tilesOf` の順。 */
export const setNameOf = (map: string, tiles: Iterable<readonly [key: string, data: Uint8Array]>): string => `${map}-${hashOf([...tiles].map(([key, data]) => `${key} ${hashOf(data)}\n`).join(''))}`;

/** タイル1枚を、縦横いくつの升目で見るか。 */
const BLOCKS = 8;
const BLOCK_SIDE = MAP_TILE_SIDE / BLOCKS;
interface Read {
  readonly cell: string;
  /** 升目ごとの、色（透けを掛けた、赤・緑・青）と濃さの、平均。左上から右へ、上から下へ。 */
  readonly means: Float32Array;
  readonly data: Uint8Array | null;
}

/** 頭が、WebP の印か。違えば、画像の部品に、渡さない。 */
const isWebp = (data: Uint8Array): boolean => /^RIFF....WEBP$/s.test(Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('latin1', 0, 12));

const pixelsOf = async (data: Uint8Array): Promise<Buffer> => sharp(data).ensureAlpha().raw().toBuffer();

/** タイル1枚を読む。`cell` は、`MAP_CELL` の字か、1色の色（#rrggbb）。 */
export async function readTile(data: Uint8Array): Promise<Read> {
  if (!isWebp(data)) throw new PartError('タイルが、WebP でない');
  let pixels: Buffer;
  try {
    const { format, width, height } = await sharp(data).metadata();
    if (format !== 'webp' || width !== MAP_TILE_SIDE || height !== MAP_TILE_SIDE) throw new PartError(`タイルの形が、違う（${format} ${width}×${height}）`);
    pixels = await pixelsOf(data);
  } catch (error) {
    throw error instanceof PartError ? error : new PartError('タイルが、壊れている');
  }
  const means = new Float32Array(BLOCKS * BLOCKS * 4);
  const first = pixels.readUInt32LE(0);
  let [flat, clear] = [true, true];
  for (let i = 0; i < pixels.length; i += 4) {
    const at = i / 4;
    const block = (Math.floor(at / MAP_TILE_SIDE / BLOCK_SIDE) * BLOCKS + Math.floor((at % MAP_TILE_SIDE) / BLOCK_SIDE)) * 4;
    const alpha = pixels[i + 3] as number;
    for (let c = 0; c < 4; c++) (means[block + c] as number) += (c === 3 ? alpha : ((pixels[i + c] as number) * alpha) / 255) / BLOCK_SIDE ** 2;
    if (alpha !== 0) clear = false;
    if (flat && pixels.readUInt32LE(i) !== first) flat = false;
  }
  if (clear) return { cell: MAP_CELL.nothing, means, data: null };
  if (flat && pixels[3] === 255) return { cell: `#${pixels.toString('hex', 0, 3)}`, means, data: null };
  return { cell: MAP_CELL.picture, means, data: await sharp(data).webp(WEBP).toBuffer() };
}

/** 粗い段のタイルの、4分の1（右なら `right` が 1、下なら `below` が 1）と、そこに当たる細かい段のタイルの、色の差のいちばん大きいもの。 */
export function stepDiff(coarse: Float32Array, fine: Float32Array, right: number, below: number): number {
  const half = BLOCKS / 2;
  let most = 0;
  for (let row = 0; row < half; row++) {
    for (let column = 0; column < half; column++) {
      for (let c = 0; c < 4; c++) {
        const of = (means: Float32Array, y: number, x: number): number => means[(y * BLOCKS + x) * 4 + c] as number;
        const four = (of(fine, row * 2, column * 2) + of(fine, row * 2, column * 2 + 1) + of(fine, row * 2 + 1, column * 2) + of(fine, row * 2 + 1, column * 2 + 1)) / 4;
        most = Math.max(most, Math.abs(of(coarse, row + below * half, column + right * half) - four));
      }
    }
  }
  return most;
}

export interface TileSet {
  readonly tiles: MapTiles;
  /** 画像のあるマスの、中身（道 → 画像）。 */
  readonly files: ReadonlyMap<string, Uint8Array>;
}

/** 地図1枚の、タイルの全部を取って、組にする。`tile` は、1枚を取って、`readTile` に通す。 */
export async function buildTiles(map: string, sheet: Sheet, tile: (zoom: number, x: number, y: number) => Promise<Read>, say: (line: string) => void): Promise<TileSet> {
  const { origin, size, zooms } = sheet;
  const spots: { zoom: number; x: number; y: number }[] = [];
  const grids = new Map<number, readonly [number, number]>();
  for (let zoom = zooms[0]; zoom <= zooms[1]; zoom++) {
    const grid = mapGridOf({ size, zooms }, zoom) as readonly [number, number];
    grids.set(zoom, grid);
    for (let y = 0; y < grid[1]; y++) for (let x = 0; x < grid[0]; x++) spots.push({ zoom, x, y });
  }
  const keyOf = (zoom: number, x: number, y: number): string => `${zoom}/${x}_${y}`;
  const read = new Map<string, Read>();
  say(`地図 ${map}（${sheet.name}）：タイル ${spots.length} 枚を、取ります。`);
  await eachOf(spots, AT_ONCE, async ({ zoom, x, y }) => {
    read.set(keyOf(zoom, x, y), await tile(zoom, x, y));
    if (read.size % 1000 === 0) say(`地図 ${map}：${read.size} 枚め。`);
  });
  const at = (zoom: number, x: number, y: number): Read => read.get(keyOf(zoom, x, y)) as Read;

  for (const { zoom, x, y } of spots) {
    if (zoom === zooms[0]) continue;
    const diff = stepDiff(at(zoom - 1, x >> 1, y >> 1).means, at(zoom, x, y).means, x & 1, y & 1);
    if (diff > STEP_DIFF) throw new MixedError(`粗い段と細かい段の絵が、合わない（${keyOf(zoom, x, y)}。差 ${diff.toFixed(1)}）`);
  }

  // 色の字は、出てくる順に付ける（同じ絵なら、同じ字）。今の7つの地図では、1つの地図に、多くて4色。
  const letters = new Map<string, string>();
  const pictures: [string, Uint8Array][] = [];
  const cells: string[] = [];
  for (const [zoom, [columns, rows]] of grids) {
    let row = '';
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < columns; x++) {
        const { cell, data } = at(zoom, x, y);
        if (cell.startsWith('#') && !letters.has(cell) && letters.size < MAP_COLOR_CELLS.length) letters.set(cell, MAP_COLOR_CELLS[letters.size] as string);
        if (cell.startsWith('#') && !letters.has(cell)) throw new MixedError('1色のタイルの、色の数が、多すぎる');
        row += letters.get(cell) ?? cell;
        if (data !== null) pictures.push([keyOf(zoom, x, y), data]);
      }
    }
    cells.push(row);
  }
  if (pictures.length === 0) throw new MixedError('絵のあるタイルが、1枚も無い');
  const tiles: MapTiles = { set: setNameOf(map, pictures), origin, size, zooms, colors: [...letters.keys()], cells };
  const files = new Map(pictures.map(([key, data]) => [`/tiles/${tiles.set}/${key}.webp`, data]));
  return { tiles, files };
}

/** 重ねて見る段の、マスの数の上限。 */
const OVERLAY_CELLS = 400;
/** 重ねるときに見る、画素の間。 */
const OVERLAY_STEP = 5;
/** 見た画素の数の下限。これより少なければ、重なっていないと見る。 */
const OVERLAY_MIN = 500;
/**
 * 重ねたときの、模様の合い方の下限（1 で、全く同じ。色の濃さの、隣の画素との差の、相関）。公式の版が変わったとき（2026-11 のテイワット）は
 * 0.74。同じ絵でも、2画素ずらすと、7つの地図のどれでも 0.25 より小さく、4画素では 0.1 より小さい。
 */
const OVERLAY_MATCH = 0.3;
/** 絵のあるタイルの数が、前の組の、これより少なければ、「急に減った」。同じ絵でも、升目がずれるだけで、多ければ 23% 減る（7つの地図の、どのずれでも）。 */
const FEWEST = 0.7;

/** 組の、1つの段の全部の、明るさ（赤・緑・青の和）。透けた所は、NaN。 */
async function brightnessOf(tiles: MapTiles, zoom: number, file: (path: string) => Promise<Uint8Array>): Promise<{ readonly width: number; readonly height: number; readonly at: Float32Array }> {
  const [columns, rows] = mapGridOf(tiles, zoom) as readonly [number, number];
  const [width, height] = [columns * MAP_TILE_SIDE, rows * MAP_TILE_SIDE];
  const at = new Float32Array(width * height).fill(Number.NaN);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const cell = mapCellAt(tiles, zoom, x, y);
      if (cell === null) continue;
      const from = cell.kind === 'picture' ? await pixelsOf(await file(cell.path)) : Buffer.alloc(MAP_TILE_SIDE ** 2 * 4, Buffer.from(`${cell.color.slice(1)}ff`, 'hex'));
      for (let i = 0; i < MAP_TILE_SIDE ** 2; i++) {
        if (from[i * 4 + 3] !== 255) continue;
        at[(y * MAP_TILE_SIDE + (i >> 8)) * width + x * MAP_TILE_SIDE + (i & 255)] = (from[i * 4] as number) + (from[i * 4 + 1] as number) + (from[i * 4 + 2] as number);
      }
    }
  }
  return { width, height, at };
}

/**
 * 前の組と、ゲームの座標で重ねて、模様が合わなければ、`MixedError`。前の組に比べて、絵が急に減ったときも。
 * `file` は、組の画像1枚を読む。
 */
export async function compareTiles(before: MapTiles, after: MapTiles, file: (path: string) => Promise<Uint8Array>): Promise<void> {
  const [was, is] = [before, after].map((tiles) => [...tilesOf(tiles)].length) as [number, number];
  if (is < was * FEWEST) throw new MixedError(`絵のあるタイルが、急に減った（${was} → ${is}）`);
  const small = (tiles: MapTiles, zoom: number): boolean => {
    const grid = mapGridOf(tiles, zoom);
    return grid !== null && grid[0] * grid[1] <= OVERLAY_CELLS;
  };
  let zoom = Math.min(before.zooms[1], after.zooms[1]);
  while (zoom >= before.zooms[0] && !(small(before, zoom) && small(after, zoom))) zoom -= 1;
  if (zoom < before.zooms[0]) throw new MixedError('前の組と、比べられる段が、無い');

  const [a, b] = [await brightnessOf(before, zoom, file), await brightnessOf(after, zoom, file)];
  const shift = [0, 1].map((i) => Math.round(((after.origin[i] as number) - (before.origin[i] as number)) * 2 ** zoom)) as [number, number];
  let [count, both, one, other] = [0, 0, 0, 0];
  for (let y = 0; y < a.height - 1; y += OVERLAY_STEP) {
    for (let x = 0; x < a.width - 1; x += OVERLAY_STEP) {
      const [tx, ty] = [x + shift[0], y + shift[1]];
      if (tx < 0 || ty < 0 || tx >= b.width - 1 || ty >= b.height - 1) continue;
      const [i, j] = [y * a.width + x, ty * b.width + tx];
      // 右の画素との差と、下の画素との差。
      for (const [di, dj] of [[1, 1], [a.width, b.width]] as const) {
        const [from, to] = [(a.at[i + di] as number) - (a.at[i] as number), (b.at[j + dj] as number) - (b.at[j] as number)];
        if (Number.isNaN(from + to)) continue;
        count += 1;
        both += from * to;
        one += from * from;
        other += to * to;
      }
    }
  }
  if (count < OVERLAY_MIN) throw new MixedError('前の組と、重ならない');
  const match = both / Math.sqrt(one * other);
  if (!(match >= OVERLAY_MATCH)) throw new MixedError(`前の組と重ねると、絵が合わない（段 ${zoom}。合い方 ${match.toFixed(2)}）`);
}
