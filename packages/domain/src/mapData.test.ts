import { describe, expect, test } from 'vitest';
import { MAP_COLOR_CELLS, MAP_DEPTHS, mapCellAt, mapEnemiesSchema, mapEntrySchema, mapFloorsSchema, mapGridOf, mapIndexSchema, MAP_LIMITS, mapPixelOf, mapSpotOf, type MapTiles, mapTilesSchema, mapWarpsSchema } from './mapData.ts';
import { mapPositionSchema } from './map.ts';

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
    expect(mapWarpsSchema.parse(warps)).toStrictEqual(warps); // 絵の欄が無かったころのもの
    const drawn = { ...warps, pictures: { waypoint: picture, statue: null, domain: null } };
    expect(mapWarpsSchema.parse(drawn)).toStrictEqual(drawn);
    expect(mapWarpsSchema.safeParse({ ...warps, pictures: { ...drawn.pictures, waypoint: 'https://evil.example/x.webp' } }).success).toBe(false);
    const enemies = { kinds: [{ id: '149', name: '試験の敵', elite: true, picture: null, marks: [[1, 2], [3.5, 4, 1, '372'], [5, 6, 2, null]] }] };
    expect(mapEnemiesSchema.parse(enemies)).toStrictEqual(enemies);
    expect(mapEnemiesSchema.safeParse({ kinds: [{ ...enemies.kinds[0], marks: [[1, 2, 9, null]] }] }).success).toBe(false);
    // ルートの点の場所は、地図・階の名前と、座標を、そのまま写せる（DK-0036）。
    expect(mapPositionSchema.safeParse({ map: ENTRY.id, floor: '372', x: 3.5, y: 4 }).success).toBe(true);
  });

  test('上限：ちょうどまでは通し、1つ越えたら、通さない（名前の長さ・座標・数）', () => {
    const pass = (schema: { safeParse: (value: unknown) => { success: boolean } }, value: unknown): boolean => schema.safeParse(value).success;
    const letters = (count: number): string => '字'.repeat(count);
    const floorsOf = (floor: object, count = 1) => ({ groups: [{ id: '248', floors: Array.from({ length: count }, () => ({ id: '372', name: '', short: '', picture: null, box: null, ...floor })) }] });
    const warpsOf = (warp: object, count = 1) => ({ warps: Array.from({ length: count }, () => ({ id: '3', kind: 'waypoint', x: 0, y: 0, depth: 'surface', floor: null, place: null, ...warp })) });
    const kindOf = (over: object) => ({ id: '149', name: '', elite: true, picture: null, marks: [] as number[][], ...over });
    const marks = (count: number): number[][] => Array.from({ length: count }, () => [0, 0]);
    // 形は合うので、数だけで決まる（越えるほうは、縦横が整数になる、いちばん近い数）。
    const tilesOf = (columns: number, rows: number): MapTiles => ({ ...TILES, size: [256 * columns, 256 * rows], zooms: [0, 0], cells: [' '.repeat(columns * rows)] });
    expect([320 * 250, 291 * 275]).toStrictEqual([MAP_LIMITS.cells, MAP_LIMITS.cells + 25]);
    const cases: [string, Parameters<typeof pass>[0], (over: 0 | 1) => unknown][] = [
      ['地図の名前', mapEntrySchema, (over) => ({ ...ENTRY, name: letters(MAP_LIMITS.mapName + over) })],
      ['地図の数', mapIndexSchema, (over) => ({ maps: Array.from({ length: 50 + over }, () => ENTRY) })],
      ['原点', mapTilesSchema, (over) => ({ ...TILES, origin: [MAP_LIMITS.spot + over, -MAP_LIMITS.spot] })],
      ['マスの数', mapTilesSchema, (over) => (over === 0 ? tilesOf(320, 250) : tilesOf(291, 275))],
      ['階の名前', mapFloorsSchema, (over) => floorsOf({ name: letters(MAP_LIMITS.name + over) })],
      ['階の短い名前', mapFloorsSchema, (over) => floorsOf({ short: letters(MAP_LIMITS.shortName + over) })],
      ['階の範囲', mapFloorsSchema, (over) => floorsOf({ box: [-MAP_LIMITS.spot - over, 0, 1, 1] })],
      ['階の範囲の終わり', mapFloorsSchema, (over) => floorsOf({ box: [0, 0, 1, MAP_LIMITS.spot + over] })],
      ['階の数', mapFloorsSchema, (over) => floorsOf({}, MAP_LIMITS.floors + over)],
      ['ワープの座標', mapWarpsSchema, (over) => warpsOf({ y: -MAP_LIMITS.spot - over })],
      ['地名', mapWarpsSchema, (over) => warpsOf({ place: letters(MAP_LIMITS.name + over) })],
      ['ワープの数', mapWarpsSchema, (over) => warpsOf({}, MAP_LIMITS.warps + over)],
      ['敵の名前', mapEnemiesSchema, (over) => ({ kinds: [kindOf({ name: letters(MAP_LIMITS.name + over) })] })],
      ['印の座標', mapEnemiesSchema, (over) => ({ kinds: [kindOf({ marks: [[MAP_LIMITS.spot + over, 0]] })] })],
      ['階のある印の座標', mapEnemiesSchema, (over) => ({ kinds: [kindOf({ marks: [[0, MAP_LIMITS.spot + over, 1, '372']] })] })],
      ['種類の数', mapEnemiesSchema, (over) => ({ kinds: Array.from({ length: MAP_LIMITS.kinds + over }, () => kindOf({})) })],
      ['印の数（種類を合わせて）', mapEnemiesSchema, (over) => ({ kinds: [kindOf({ marks: marks(MAP_LIMITS.marks - 1) }), kindOf({ marks: marks(1 + over) })] })],
    ];
    for (const [what, schema, valueOf] of cases) expect([pass(schema, valueOf(0)), pass(schema, valueOf(1))], what).toStrictEqual([true, false]);
  });

  test('名前と番号：行を分ける字・文字の向きを変える字・前後の空白・数字でない番号は、通さない', () => {
    for (const name of ['試験\nの地図', '試験\u202eの地図', ' 試験', '試験\u0000', '']) expect(mapEntrySchema.safeParse({ ...ENTRY, name }).success, JSON.stringify(name)).toBe(false);
    const kind = { id: '149', name: '試験の敵', elite: true, picture: null, marks: [] };
    expect(mapEnemiesSchema.safeParse({ kinds: [kind, { ...kind, id: '1'.repeat(20) }] }).success).toBe(true);
    for (const over of [{ name: '試験\u2028の敵' }, { name: ' ' }, { id: '<b>' }, { id: '' }, { id: '1'.repeat(21) }]) expect(mapEnemiesSchema.safeParse({ kinds: [{ ...kind, ...over }] }).success, JSON.stringify(over)).toBe(false);
  });
});
