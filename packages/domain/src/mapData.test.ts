import { describe, expect, test } from 'vitest';
import { MAP_COLOR_CELLS, MAP_DEPTHS, mapCellAt, mapEnemiesSchema, mapEntrySchema, mapFloorsSchema, mapGridOf, mapIndexSchema, mapPixelOf, mapSpotOf, type MapTiles, mapTilesSchema, mapWarpsSchema } from './mapData.ts';
import { mapPositionSchema } from './map.ts';
import { neighborOriginOf } from './neighbor.ts';

// 地図のデータの形と、座標の決まり（DK-0110〜DK-0112）。

const SET = '2-0123456789abcdef';
/** 段 0 が 4×2 マス、段 -1 が 2×1 マスの、小さな地図。 */
const TILES: MapTiles = { set: SET, origin: [300, 100], size: [1024, 512], zooms: [-1, 0], colors: ['#296873', '#101820'], cells: ['.b', '..a b.  '] };
const ENTRY = { id: '2', name: '試験の地図', tiles: TILES, floors: '/floors/2-0123456789abcdef.json', warps: '/warps/2-0123456789abcdef.json', enemies: null };

describe('マスを引く', () => {
  test('画像・1色・地図の外を、見分ける', () => {
    expect(mapCellAt(TILES, 0, 0, 0)).toStrictEqual({ kind: 'picture', path: `/tiles/${SET}/0/0_0.webp` });
    expect(mapCellAt(TILES, 0, 2, 0)).toStrictEqual({ kind: 'color', color: '#296873' });
    expect(mapCellAt(TILES, 0, 3, 0)).toBeNull();
    expect(mapCellAt(TILES, 0, 0, 1)).toStrictEqual({ kind: 'color', color: '#101820' });
    expect(mapCellAt(TILES, 0, 1, 1)).toStrictEqual({ kind: 'picture', path: `/tiles/${SET}/0/1_1.webp` });
    expect(mapCellAt(TILES, -1, 0, 0)).toStrictEqual({ kind: 'picture', path: `/tiles/${SET}/-1/0_0.webp` });
    expect(mapCellAt(TILES, -1, 1, 0)).toStrictEqual({ kind: 'color', color: '#101820' });
  });

  test('範囲の外・無い段・整数でない番号は、null（隣の行のマスを、返さない）', () => {
    for (const [zoom, x, y] of [[0, 4, 0], [0, -1, 1], [0, 0, 2], [0, 0, -1], [1, 0, 0], [-2, 0, 0], [0, 0.5, 0], [-0.5, 0, 0], [0, Number.NaN, 0]] as const) expect(mapCellAt(TILES, zoom, x, y), `${zoom} ${x} ${y}`).toBeNull();
    expect([mapGridOf(TILES, 0), mapGridOf(TILES, -1), mapGridOf(TILES, 1), mapGridOf(TILES, -2)]).toStrictEqual([[4, 2], [2, 1], null, null]);
  });
});

test('深さの並びは、印に書いてある番号の順（敵の印は、番号で持つ）', () => {
  expect(MAP_DEPTHS).toStrictEqual(['surface', 'underground', 'underwater', 'cave']);
});

describe('座標', () => {
  test('ゲームの座標に、原点を足すと、段 0 の画素。戻すと、もとの座標', () => {
    expect(mapPixelOf(TILES, { x: 373.5, y: -45.25 })).toStrictEqual({ x: 673.5, y: 54.75 });
    expect(mapSpotOf(TILES, mapPixelOf(TILES, { x: 373.5, y: -45.25 }))).toStrictEqual({ x: 373.5, y: -45.25 });
  });

  test('組が変わって、原点と大きさが変わっても、同じ座標は、同じ場所を指す（画素のずれは、原点の差と同じ）', () => {
    // 公式のテイワットの地図で、実際にあった変わり方（2026-10 → 11）。
    const [before, after] = [{ origin: [24_206, 8918] as [number, number] }, { origin: [24_207, 16_411] as [number, number] }];
    const spot = { x: 577, y: -233 };
    const [a, b] = [mapPixelOf(before, spot), mapPixelOf(after, spot)];
    expect([b.x - a.x, b.y - a.y]).toStrictEqual([1, 7493]);
    expect(mapSpotOf(after, b)).toStrictEqual(spot);
  });
});

describe('形', () => {
  test('タイルの組：マスの数・知らない字・段の並びが、合わなければ、通さない', () => {
    expect(mapTilesSchema.parse(TILES)).toStrictEqual(TILES);
    const bad: Record<string, Partial<MapTiles>> = {
      マスが足りない: { cells: ['.b', '..a b. '] },
      段が足りない: { cells: ['..a b.  '] },
      知らない字: { cells: ['.b', '..c b.  '] },
      段が逆: { zooms: [0, -1] },
      色の書き方: { colors: ['#296873', 'red'] },
      組の名前: { set: '../2-0123456789abcdef' },
      大きさ: { size: [0, 512] },
      終わりの段が無い: { cells: TILES.cells.slice(0, -1) },
    };
    for (const [name, part] of Object.entries(bad)) expect(mapTilesSchema.safeParse({ ...TILES, ...part }).success, name).toBe(false);
    expect(new Set(MAP_COLOR_CELLS).size).toBe(52);
  });

  test('一覧：足された欄は、読み飛ばす。置き場所の外を指す道・空の一覧は、通さない', () => {
    expect(mapIndexSchema.parse({ maps: [{ ...ENTRY, later: 1 }], later: 2 })).toStrictEqual({ maps: [ENTRY] });
    expect(mapIndexSchema.safeParse({ maps: [] }).success).toBe(false);
    for (const floors of ['//evil.example/2-0123456789abcdef.json', '/floors/../2-0123456789abcdef.json', '/warps/2-0123456789abcdef.json', 'https://evil.example/']) expect(mapEntrySchema.safeParse({ ...ENTRY, floors }).success, floors).toBe(false);
  });

  test('階・ワープ・敵の印', () => {
    const picture = '/pictures/0123456789abcdef.webp';
    const floors = { groups: [{ id: '248', floors: [{ id: '372', name: '試験の駅_B1', short: 'B1', picture, box: [-10, -20, 30.5, 40] }, { id: '373', name: '', short: '', picture: null, box: null }] }] };
    expect(mapFloorsSchema.parse(floors)).toStrictEqual(floors);
    const warps = { warps: [{ id: '3', kind: 'waypoint', x: 373.5, y: 145.5, depth: 'surface', floor: null, place: '試験の谷' }, { id: '12', kind: 'statue', x: 1, y: 2, depth: 'underwater', floor: '372', place: null }] };
    expect(mapWarpsSchema.parse(warps)).toStrictEqual(warps);
    const enemies = { kinds: [{ id: '149', name: '試験の敵', elite: true, picture: null, marks: [[1, 2], [3.5, 4, 1, '372'], [5, 6, 2, null]] }] };
    expect(mapEnemiesSchema.parse(enemies)).toStrictEqual(enemies);
    expect(mapEnemiesSchema.safeParse({ kinds: [{ ...enemies.kinds[0], marks: [[1, 2, 9, null]] }] }).success).toBe(false);
    // ルートの点の場所は、地図・階の名前と、座標を、そのまま写せる（DK-0036）。
    expect(mapPositionSchema.safeParse({ map: ENTRY.id, floor: '372', x: 3.5, y: 4 }).success).toBe(true);
  });
});

test('置き場所の住所：サイトと同じアカウントの、隣の Worker。手元では、決めたポート。ほかの住所なら、null', () => {
  expect(neighborOriginOf('www.some-name.workers.dev', 'mapdata')).toBe('https://mapdata.some-name.workers.dev');
  expect(neighborOriginOf('localhost', 'mapdata')).toBe('http://localhost:8282');
  for (const hostname of ['', 'example.com', 'mapdata.some-name.workers.dev', 'www.a.b.workers.dev', '127.0.0.1']) expect(neighborOriginOf(hostname, 'mapdata'), hostname).toBeNull();
});
