import { mapCellAt, type MapTiles, mapTilesSchema } from '@eliterundb/domain';
import sharp from 'sharp';
import { describe, expect, test } from 'vitest';
import { drawPicture, drawTile, fakeMap, type FakeMap, land, SEA, versionOf } from './fake-official.ts';
import { PartError } from './official.ts';
import type { Sheet } from './read.ts';
import { shrinkFloor, shrinkKind } from './shrink.ts';
import { buildTiles, compareTiles, readTile, setNameOf, tilesOf } from './tiles.ts';

// タイルを確かめて組にする所と、絵を直す所（DK-0112・DK-0114）。画像は、本物の部品（sharp）で作った、小さなもの。

const sheetOf = ({ name, version, origin, size, zooms }: FakeMap): Sheet => ({ name, version, origin, size, zooms });
const build = (map: FakeMap, key: string, swap: (zoom: number, x: number, y: number) => readonly [number, number, number] = (...at) => at) =>
  buildTiles('2', sheetOf(map), async (zoom, x, y) => readTile(await drawTile(map, ...swap(zoom, x, y), key)), () => {});
const PLAIN = fakeMap();
const flat = async (color: readonly [number, number, number, number], side = 256) => sharp({ create: { width: side, height: side, channels: 4, background: { r: color[0], g: color[1], b: color[2], alpha: color[3] / 255 } } }).webp({ lossless: true }).toBuffer();

describe('タイル1枚', () => {
  test('1色・何も無い・絵を、見分ける。壊れたもの・短く切れたもの・大きさや形の違うものは、投げる', async () => {
    expect(await readTile(await flat(SEA))).toMatchObject({ cell: '#296873', data: null });
    expect(await readTile(await flat([0, 0, 0, 0]))).toMatchObject({ cell: ' ', data: null });
    // 半分だけ透けた1色は、塗れないので、画像のまま持つ。
    expect((await readTile(await flat([10, 20, 30, 128]))).cell).toBe('.');
    const drawn = await drawTile(PLAIN, 0, 0, 0, 'plain');
    const { cell, data } = await readTile(drawn);
    expect([cell, (await sharp(data ?? undefined).metadata()).format]).toStrictEqual(['.', 'webp']);
    const bad = { 短い: drawn.slice(0, drawn.length - 200), 違う: new TextEncoder().encode('<!doctype html>'), 空: new Uint8Array(), 大きさ: await flat(SEA, 128), 横: await sharp(drawn).extract({ left: 0, top: 0, width: 128, height: 256 }).webp().toBuffer(), PNG: await sharp(drawn).png().toBuffer() };
    for (const [name, bytes] of Object.entries(bad)) await expect(readTile(bytes), name).rejects.toBeInstanceOf(PartError);
  });
});

describe('組', () => {
  test('一覧の形になり、マスが、描いたものと合う。同じ絵からは、同じ組。名前は、画像の全部の中身から決まる', async () => {
    const { tiles, files } = await build(PLAIN, 'plain');
    expect(mapTilesSchema.parse(tiles)).toStrictEqual(tiles);
    expect(tiles).toMatchObject({ origin: [56, 112], size: [512, 512], zooms: [-1, 0], colors: ['#296873'], cells: ['.', '.a.a'] });
    expect([...tilesOf(tiles)].map(({ path }) => path)).toStrictEqual([...files.keys()]);
    expect([mapCellAt(tiles, 0, 0, 1), mapCellAt(tiles, 0, 1, 1)]).toStrictEqual([{ kind: 'picture', path: `/tiles/${tiles.set}/0/0_1.webp` }, { kind: 'color', color: '#296873' }]);
    expect((await build(PLAIN, 'plain')).tiles).toStrictEqual(tiles);
    const pairs = [...tilesOf(tiles)].map(({ key, path }) => [key, files.get(path) as Uint8Array] as const);
    expect(setNameOf('2', pairs)).toBe(tiles.set);
    const [first, second, ...rest] = pairs;
    if (first === undefined || second === undefined) throw new Error('empty');
    expect(setNameOf('2', [[first[0], second[1]], [second[0], first[1]], ...rest])).not.toBe(tiles.set);
  });

  test('粗い段も、1色なら、色の字。地図の外は、何も無い字。1枚も絵が無ければ、組にしない', async () => {
    // 色は、出てくる順に、字を付ける。
    const wide = fakeMap({ size: [1024, 512], art: (x, y) => (x >= 712 ? [0, 0, 0, 0] : x >= 456 ? [1, 2, 3, 255] : land(x, y)) });
    expect((await build(wide, 'wide')).tiles).toMatchObject({ cells: ['..', '.ab .ab '], colors: ['#296873', '#010203'] });
    await expect(build(fakeMap({ art: () => SEA }), 'sea')).rejects.toThrow('絵のあるタイルが、1枚も無い');
    // 色の字は、52 まで。
    const stripes = fakeMap({ size: [256 * 54, 256], zooms: [0, 0], art: (x) => { const shade = Math.floor((x + 56) / 256); return [shade * 4, 100, 100, 255]; } });
    await expect(build(stripes, 'stripes')).rejects.toThrow('色の数が、多すぎる');
  });

  test('ほかの所のタイルが、混ざると、気づく（粗い段の絵と、合わない）', async () => {
    await expect(build(PLAIN, 'plain', (zoom, x, y) => (zoom === 0 && x === 1 && y === 0 ? [0, 0, 1] : [zoom, x, y]))).rejects.toThrow('粗い段と細かい段の絵が、合わない');
    // 縮め方の違いで出る、少しの色の差は、通す。
    const lit = (add: number) => {
      const map = fakeMap({ art: (x, y) => { const [r, g, b, a] = land(x, y); return [r + add, g + add, b + add, a]; } });
      return buildTiles('2', sheetOf(PLAIN), async (zoom, x, y) => readTile(await (zoom === 0 ? drawTile(PLAIN, zoom, x, y, 'plain') : drawTile(map, zoom, x, y, `lit ${add}`))), () => {});
    };
    await lit(4);
    await expect(lit(8)).rejects.toThrow('粗い段と細かい段の絵が、合わない');
  });
});

describe('前の組と重ねる', () => {
  test('原点と大きさが変わっても、同じ場所に、同じ絵なら、通す。原点が、まちがっていれば、止める。絵が急に減っても、止める', async () => {
    const before = await build(PLAIN, 'plain');
    const grown = fakeMap({ version: versionOf(2), origin: [156, 142], size: [1024, 1024] });
    const after = await build(grown, 'grown');
    const file = async (path: string) => (before.files.get(path) ?? after.files.get(path)) as Uint8Array;
    await compareTiles(before.tiles, before.tiles, file);
    await compareTiles(before.tiles, after.tiles, file);
    for (const [dx, dy] of [[4, 0], [0, -4], [24, 0], [-32, 32], [128, 0]] as const) {
      await expect(compareTiles(before.tiles, { ...after.tiles, origin: [156 + dx, 142 + dy] }, file), `${dx},${dy}`).rejects.toThrow('絵が合わない');
    }
    // 絵の描き方が、少し変わっただけ（全体に明るく）なら、通す。
    const bright = await build(fakeMap({ art: (x, y) => { const [r, g, b, a] = land(x, y); return [r + 12, g + 12, b + 12, a]; } }), 'bright');
    await compareTiles(before.tiles, bright.tiles, async (path) => (before.files.get(path) ?? bright.files.get(path)) as Uint8Array);
    await expect(compareTiles(after.tiles, { ...before.tiles, cells: [' ', '.aaa'] }, file)).rejects.toThrow('急に減った');
    const row = (cells: string): MapTiles => ({ ...before.tiles, size: [2560, 256], zooms: [0, 0], colors: ['#000000'], cells: [cells] });
    const same = await drawTile(PLAIN, 0, 0, 0, 'plain');
    await compareTiles(row('..........'), row('.......aaa'), () => Promise.resolve(same));
    await expect(compareTiles(row('..........'), row('......aaaa'), () => Promise.resolve(same))).rejects.toThrow('急に減った（10 → 6）');
    await expect(compareTiles(before.tiles, { ...after.tiles, origin: [5000, 5000] }, file)).rejects.toThrow('重ならない');
  });
});

test('マスの多い段は、重ねない（粗い段で重ねる）。原点の動きも、その段の画素に直す', async () => {
  // 段 0 が 420 マス、段 -1 が 110 マスの組。絵があるのは、段 -1 の、左上の 9 マスだけ。
  const setOf = (mark: string, origin: [number, number]): MapTiles => ({ set: `2-${mark.repeat(16)}`, origin, size: [21 * 256, 20 * 256], zooms: [-1, 0], colors: [], cells: [Array.from({ length: 110 }, (_, i) => (i % 11 < 3 && i < 33 ? '.' : ' ')).join(''), ' '.repeat(420)] });
  const [before, after] = [setOf('0', [1000, 1000]), setOf('1', [1240, 1120])];
  const read = new Set<string>();
  const file = async (path: string): Promise<Uint8Array> => {
    const [, set, zoom, x, y] = /^\/tiles\/(.+)\/(-?\d)\/(\d+)_(\d+)\.webp$/.exec(path) ?? [];
    read.add(String(zoom));
    const { origin } = set === before.set ? before : after;
    const pixels = Buffer.alloc(256 * 256 * 4);
    for (let py = 0; py < 256; py++) for (let px = 0; px < 256; px++) pixels.set(land((Number(x) * 256 + px) * 2 - origin[0], (Number(y) * 256 + py) * 2 - origin[1]).map(Math.round), (py * 256 + px) * 4);
    return sharp(pixels, { raw: { width: 256, height: 256, channels: 4 } }).webp({ lossless: true }).toBuffer();
  };
  await compareTiles(before, after, file);
  await expect(compareTiles(before, { ...after, origin: [1248, 1120] }, file)).rejects.toThrow('絵が合わない（段 -1');
  expect([...read]).toStrictEqual(['-1']);
});

describe('絵', () => {
  test('階の絵：1あたり4画素まで縮める。それより粗い絵は、そのまま。データに書いてある大きさと違えば、投げる', async () => {
    const sizeOf = async (data: Uint8Array) => { const { format, width, height } = await sharp(data).metadata(); return [format, width, height]; };
    expect(await sizeOf(await shrinkFloor(await drawPicture(800, 400), [800, 400], [-10, 0, 90, 50]))).toStrictEqual(['webp', 400, 200]);
    expect(await sizeOf(await shrinkFloor(await drawPicture(100, 50), [100, 50], [-10, 0, 90, 50]))).toStrictEqual(['webp', 100, 50]);
    await expect(shrinkFloor(await drawPicture(100, 50), [100, 60], [0, 0, 100, 60])).rejects.toThrow('大きさが、データと違う');
  });

  test('敵の絵：縦横 128 まで。何も描かれていない絵・壊れた絵・PNG でない絵は、投げる', async () => {
    expect(await sharp(await shrinkKind(await drawPicture(256, 200))).metadata()).toMatchObject({ format: 'webp', width: 128, height: 100 });
    expect(await sharp(await shrinkKind(await drawPicture(60, 60))).metadata()).toMatchObject({ width: 60 });
    const png = await drawPicture(256, 256);
    const empty = await sharp({ create: { width: 64, height: 64, channels: 4, background: { r: 9, g: 9, b: 9, alpha: 0 } } }).png().toBuffer();
    // 透けた所にだけ、色の残っている絵。
    const faint = await sharp(Buffer.from(Array.from({ length: 64 * 64 * 4 }, (_, i) => (i % 4 === 3 ? 0 : (i * 7) % 256))), { raw: { width: 64, height: 64, channels: 4 } }).png().toBuffer();
    for (const bytes of [empty, faint, png.slice(0, png.length - 60), await sharp(png).webp().toBuffer(), new TextEncoder().encode('<!doctype html>')]) await expect(shrinkKind(bytes)).rejects.toBeInstanceOf(PartError);
    // 頭が PNG でなければ、画像の部品に渡さずに、断る。
    for (const bytes of [new Uint8Array(), new TextEncoder().encode('<!doctype html>'), new Uint8Array([...png.slice(0, 7), 0x0b, ...png.slice(8)])]) await expect(shrinkKind(bytes)).rejects.toThrow('PNG でない');
  });
});
