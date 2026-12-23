import type { MapEnemies, MapFloors, MapWarps } from '@eliterundb/domain';
import { describe, expect, test } from 'vitest';
import { answerOf, fakeMap, type FakeMap, type FakePoint, NOISE, pictureUrl, versionOf } from './fake-official.ts';
import { PartError } from './official.ts';
import { compareEnemies, compareFloors, compareWarps, type EnemyClass, POINT_LABELS, readEnemies, readEnemyClasses, readFloors, readMaps, readSheet, readWarps } from './read.ts';

// 公式の地図のデータの、読み方と、前の版との比べ（DK-0107〜DK-0109・DK-0111）。答えは、作り物。

const answer = (map: Partial<FakeMap>, path: string, labels?: string, id = '2') => answerOf(new Map([[id, fakeMap(map)]]), path, new URLSearchParams({ map_id: id, ...(labels === undefined ? {} : { label_ids: labels }) }));
const FLOORS = new Set(['372', '373']);
const warpsOf = (map: Partial<FakeMap> = {}): MapWarps => readWarps(answer(map, 'v3/map/point/list', POINT_LABELS.warps), answer(map, 'v1/map/map_anchor/list'), FLOORS);

describe('地図の一覧と、大きさ', () => {
  test('公式が出している地図だけを、公式の並びで', () => {
    const maps = new Map([['7', fakeMap()], ['2', fakeMap()], ['10', fakeMap({ parent: 0 })]]);
    expect(readMaps(answerOf(maps, 'v1/map/list', new URLSearchParams()))).toStrictEqual(['7', '2']);
    for (const data of [undefined, { all_map_list: [] }, { all_map_list: [{ id: 2, parent_id: 0, children: [] }] }, { list: [] }]) expect(() => readMaps(data)).toThrow(PartError);
  });

  test('ほかの地図の答え・おかしな大きさや版は、投げる', () => {
    expect(readSheet(answer({}, 'v3/map/info'), '2')).toStrictEqual({ name: '試験の地図', version: versionOf(1), origin: [56, 112], size: [512, 512], zooms: [-1, 0] });
    expect(() => readSheet(answer({}, 'v3/map/info', undefined, '7'), '2')).toThrow('ほかの地図');
    for (const over of [{ size: [500, 512] }, { size: [0, 512] }, { size: [200_000 * 256, 512] }, { version: 'latest' }, { zooms: [1, 0] }, { zooms: [-9, 0] }, { name: '' }, { parent: 0 }] as Partial<FakeMap>[]) expect(() => readSheet(answer(over, 'v3/map/info'), '2'), JSON.stringify(over)).toThrow(PartError);
    expect(() => readSheet(undefined, '2')).toThrow('形が、違う');
  });
});

describe('階', () => {
  test('番号 0 の階は、持たない。絵の無い階は、枠も無い', () => {
    expect(readFloors(answer({}, 'v2/map/point_group'), '2')).toStrictEqual([
      { id: '248', floors: [{ id: '372', name: '試験の駅_B1', short: 'B1', box: [-10, -20, 40, 30], url: pictureUrl('floor-372'), pixels: [100, 100] }, { id: '373', name: '試験の駅_B2', short: '', box: null, url: null, pixels: [0, 0] }] },
    ]);
    expect(readFloors(answer({ groups: [] }, 'v2/map/point_group'), '2')).toStrictEqual([]);
  });

  test('ほかの地図の階・重なった番号・よその場所の絵・裏返った枠は、投げる', () => {
    const [group] = fakeMap().groups;
    const floor = group?.floors[0];
    if (group === undefined || floor === undefined) throw new Error('empty');
    const withFloor = (over: object) => ({ groups: [{ id: 1, floors: [{ ...floor, ...over }] }] });
    expect(() => readFloors(answer({}, 'v2/map/point_group', undefined, '7'), '2')).toThrow('ほかの地図');
    expect(() => readFloors(answer({ groups: [group, { ...group, id: 249 }] }, 'v2/map/point_group'), '2')).toThrow('重なっている');
    for (const over of [{ url: 'https://evil.example/map_manage/x.png' }, { url: 'http://act-upload.hoyoverse.com/map_manage/x.png' }, { url: 'https://act-upload.hoyoverse.com/map_manage/../x.png' }, { box: [40, 0, -10, 30] }]) expect(() => readFloors(answer(withFloor(over), 'v2/map/point_group'), '2'), JSON.stringify(over)).toThrow('場所か枠');
  });
});

describe('ワープ', () => {
  test('ワープポイント・七天神像・秘境だけを、番号の順に。深さ・階・いちばん狭い地名。要らない欄は、残らない', () => {
    const { warps } = warpsOf();
    expect(warps).toHaveLength(33);
    expect(warps.slice(0, 3)).toStrictEqual([
      { id: '3', kind: 'waypoint', x: 10.12, y: 20, depth: 'surface', floor: null, place: '狭い所' },
      { id: '12', kind: 'statue', x: -20, y: 60, depth: 'underground', floor: '372', place: '広い所' },
      { id: '40', kind: 'domain', x: 150, y: 150, depth: 'underwater', floor: null, place: '広い所' },
    ]);
    expect(JSON.stringify(warps)).not.toContain(NOISE);
    const odd: FakePoint[] = [{ id: 5, label: 3, x: 500, y: 500, sign: 9, floor: 0 }, { id: 6, label: 3, x: 0, y: 0, floor: 999 }];
    // 知らない深さは、地上。番号 0 の階・一覧に無い階は、階なし。どの地名にも入らなければ、null。
    expect(warpsOf({ warps: odd }).warps).toMatchObject([{ depth: 'surface', floor: null, place: null }, { floor: null }]);
    expect(warpsOf({ anchors: [] }).warps[0]?.place).toBeNull();
  });

  test('1つも無い・番号が重なっている・分類が付け替わっている・形が違うものは、投げる', () => {
    const [first] = fakeMap().warps;
    if (first === undefined) throw new Error('empty');
    expect(() => warpsOf({ warps: [] })).toThrow('1つも無い');
    expect(() => warpsOf({ warps: [first, first] })).toThrow('重なっている');
    const data = answer({}, 'v3/map/point/list', '1') as { point_list: object[]; label_list: { id: number; name: string }[] };
    const anchors = { list: [] };
    expect(() => readWarps({ ...data, label_list: data.label_list.map((label) => ({ ...label, name: '宝箱' })) }, anchors, FLOORS)).toThrow('付け替わっている');
    for (const over of [{ x_pos: '1' }, { x_pos: 1e9 }, { id: 1.5 }, { icon_sign: null }]) expect(() => readWarps({ ...data, point_list: [{ ...data.point_list[0], ...over }] }, anchors, FLOORS), JSON.stringify(over)).toThrow('形が、違う');
    expect(() => readWarps(data, null, FLOORS)).toThrow('地名の一覧');
  });

  test('前の版と：1つ2つ消えた・動いただけなら、番号を返す。多ければ、投げる（数が同じでも）', () => {
    const before = warpsOf();
    const { warps } = fakeMap();
    expect(compareWarps(before, before)).toStrictEqual({ lost: [], moved: [] });
    expect(compareWarps(before, warpsOf({ warps: warps.slice(2) }))).toStrictEqual({ lost: ['3', '12'], moved: [] });
    expect(compareWarps(before, warpsOf({ warps: warps.map((warp, i) => ({ ...warp, x: warp.x + (i === 0 ? 51 : 49) })) }))).toStrictEqual({ lost: [], moved: ['3'] });
    expect(() => compareWarps(before, warpsOf({ warps: warps.slice(3) }))).toThrow('消えすぎ');
    expect(() => compareWarps(before, warpsOf({ warps: warps.map((warp) => ({ ...warp, id: warp.id + 5000 })) }))).toThrow('消えすぎ');
    expect(() => compareWarps(before, warpsOf({ warps: warps.map((warp) => ({ ...warp, y: warp.y + 51 })) }))).toThrow('動きすぎ');
    expect(() => compareWarps(before, warpsOf({ warps: [...warps, ...Array.from({ length: 60 }, (_, i) => ({ id: 9000 + i, label: 3, x: 0, y: 0 }))] }))).toThrow('増えすぎ');
  });
});

test('階を、前の版と：多く消えたら、投げる', () => {
  const many = (from: number, to: number) => readFloors(answer({ groups: [{ id: 1, floors: Array.from({ length: to - from }, (_, i) => ({ id: from + i, name: '', short: '', url: '', box: [0, 0, 0, 0] as [number, number, number, number] })) }] }, 'v2/map/point_group'), '2');
  const before = { groups: many(1, 41) } as unknown as MapFloors;
  expect([compareFloors(before, many(1, 60)), compareFloors(before, many(3, 41))]).toStrictEqual([[], ['1', '2']]);
  expect(() => compareFloors(before, many(4, 60))).toThrow('消えすぎ');
  expect(() => compareFloors(before, [])).toThrow('消えすぎ');
});

describe('敵の印', () => {
  const HOW = readEnemyClasses(answer({}, 'v2/map/label/tree'));
  const listsOf = (maps: Record<string, Partial<FakeMap>>) => new Map(Object.entries(maps).map(([id, map]) => [id, { data: answer(map, 'v3/map/point/list', POINT_LABELS.enemies, id), floors: FLOORS }]));
  const read = (maps: Record<string, Partial<FakeMap>> = { 2: {} }, extra: Record<string, EnemyClass> = {}) => readEnemies(listsOf(maps), HOW, new Map(Object.entries(extra)));
  const shownOf = (got: ReturnType<typeof read>, map = '2') => got.maps.get(map)?.map(({ id, elite, marks }) => [id, elite, marks.length]);
  const asBefore = (got: ReturnType<typeof read>) => new Map([...got.maps].map(([map, kinds]) => [map, { kinds } as unknown as MapEnemies]));

  test('区分の読み方は、公式の名前から。変わったら、投げる', () => {
    expect([HOW.field, ...HOW.of]).toStrictEqual(['2', [47, 'normal'], [48, 'elite'], [49, 'boss']]);
    for (const tree of [[], [{ id: 50, ext_attr_list: null }], [{ id: 50, ext_attr_list: [{ id: 2, children: [{ id: 47, name: '敵' }, { id: 48, name: 'エリート' }, { id: 49, name: '敵（BOSS）' }] }] }]]) expect(() => readEnemyClasses({ tree })).toThrow('読み方が、変わった');
  });

  test('精鋭の種類は、区分の無い印も、全部。普通とボスの種類は、区分の無い印も、出さない。区分の分からない種類は、全部', () => {
    const got = read();
    expect(shownOf(got)).toStrictEqual([['149', true, 40], ['878', false, 4]]);
    expect(got.maps.get('2')?.[1]).toStrictEqual({ id: '878', name: '', elite: false, url: 'https://act-webstatic.hoyoverse.com/map_manage/20240726/kind-878.png', marks: [140, 141, 142, 143].map((y) => [7.3, y, 1, '372']) });
    expect(JSON.stringify([...got.maps])).not.toContain(NOISE);
  });

  test('区分は、全部の地図の印を見て決める（区分の付いた印の無い地図でも、普通の敵が出ない）', () => {
    const plain = [{ id: 1, label: 55, x: 0, y: 0 }, { id: 2, label: 149, x: 1, y: 0 }];
    expect(shownOf(read({ 2: {}, 7: { enemies: plain } }), '7')).toStrictEqual([['149', true, 1]]);
  });

  test('追加の分類：公式の区分が無い種類にだけ、効く。精鋭は精鋭として出し、普通とボスは、出さない', () => {
    expect(shownOf(read({ 2: {} }, { 878: 'elite' }))).toStrictEqual([['149', true, 40], ['878', true, 4]]);
    for (const extra of ['normal', 'boss'] as const) expect(shownOf(read({ 2: {} }, { 878: extra }))).toStrictEqual([['149', true, 40]]);
    expect(shownOf(read({ 2: {} }, { 149: 'normal', 55: 'elite', 999: 'boss' }))).toStrictEqual(shownOf(read()));
  });

  test('公式の区分が、印によって違う種類は、精鋭として出す。公式の外を指す絵は、使わない', () => {
    const { enemies } = fakeMap();
    expect(shownOf(read({ 2: { enemies: [...enemies, { id: 8, label: 56, x: 0, y: 0, type: 47 }, { id: 9, label: 55, x: 0, y: 0, type: 48 }] } }))).toContainEqual(['55', true, 7]);
    const [[map, { data, floors }] = ['', { data: null, floors: FLOORS }]] = listsOf({ 2: {} });
    const { label_list, ...rest } = data as { label_list: object[] };
    const got = readEnemies(new Map([[map, { data: { ...rest, label_list: label_list.map((label) => ({ ...label, icon: 'https://evil.example/map_manage/a.png' })) }, floors }]]), HOW, new Map());
    expect(got.maps.get('2')?.map(({ url }) => url)).toStrictEqual([null, null]);
  });

  test('区分が、1つも付いていなければ、投げる（全部が「分からない」になって、普通の敵が出るのを、防ぐ）', () => {
    // 普通の区分だけが付いていても、精鋭の区分だけが付いていても。
    for (const type of [47, 48]) expect(() => read({ 2: { enemies: fakeMap().enemies.filter((point) => (point.type ?? type) === type) } }), String(type)).toThrow('区分が付いていない');
    expect(() => read({ 2: { enemies: fakeMap().enemies.map(({ id, label, x, y }) => ({ id, label, x, y })) } })).toThrow('区分が付いていない');
    expect(() => read({ 2: { enemies: [] } })).toThrow('区分が付いていない');
  });

  test('前の版と：少しの増えと減りは、通す。多く消えた・場所が入れ替わった・精鋭でなくなった・増えすぎは、投げる', () => {
    const before = asBefore(read());
    const { enemies } = fakeMap();
    const now = (change: (point: FakePoint, i: number) => FakePoint | null) => read({ 2: { enemies: enemies.flatMap((point, i) => change(point, i) ?? []) } });
    compareEnemies(before, read());
    compareEnemies(before, now((point) => (point.id >= 1035 && point.id < 1040 ? null : point)));
    expect(() => compareEnemies(before, now((point) => (point.id >= 1034 && point.id < 1040 ? null : point)))).toThrow('消えすぎ');
    // 数は同じでも、場所が違う。
    expect(() => compareEnemies(before, now((point) => ({ ...point, x: point.x + 0.5 })))).toThrow('消えすぎ');
    // 1つの地図だけが、空になった。
    const two = { 2: {}, 7: {} };
    expect(() => compareEnemies(asBefore(read(two)), read({ 2: {}, 7: { enemies: [] } }))).toThrow('地図 7');
    const many = Array.from({ length: 5 }, (_, i) => ({ id: 5000 + i, label: 300 + i, x: i, y: 0, type: 48 }));
    const elites = asBefore(read({ 2: { enemies: [...enemies, ...many] } }));
    expect(() => compareEnemies(elites, read({ 2: { enemies: [...enemies, ...many.map((point) => ({ ...point, type: 47 }))] } }))).toThrow('精鋭の種類が、外れすぎ');
    expect(() => compareEnemies(before, read({ 2: { enemies: [...enemies, ...Array.from({ length: 600 }, (_, i) => ({ id: 9000 + i, label: 878, x: i, y: 1 }))] } }))).toThrow('増えすぎ');
  });

  test('管理者が、普通と決めた種類の印は、消えたと数えない', () => {
    compareEnemies(asBefore(read({ 2: { enemies: [...fakeMap().enemies, ...Array.from({ length: 200 }, (_, i) => ({ id: 9000 + i, label: 878, x: i, y: 1 }))] } })), read({ 2: {} }, { 878: 'normal' }));
  });
});
