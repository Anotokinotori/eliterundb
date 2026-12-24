import { type ApprovedKinds, type EnemyClass, MAP_LIMITS, type MapEnemies, type MapFloors, type MapWarps } from '@eliterundb/domain';
import { describe, expect, test } from 'vitest';
import { answerOf, fakeMap, type FakeMap, type FakePoint, kindName, NOISE, pictureUrl, untagged, versionOf } from './fake-official.ts';
import { PartError } from './official.ts';
import { compareDrawn, compareEnemies, compareFloors, compareWarps, POINT_LABELS, readEnemies, readEnemyClasses, readFloors, readMaps, readSheet, readWarps } from './read.ts';

// 公式の地図のデータの、読み方と、前の版との比べ（DK-0110〜DK-0112・DK-0114）。答えは、作り物。

const answer = (map: Partial<FakeMap>, path: string, labels?: string, id = '2') => answerOf(new Map([[id, fakeMap(map)]]), path, new URLSearchParams({ map_id: id, ...(labels === undefined ? {} : { label_ids: labels }) }));
const FLOORS = new Set(['372', '373']);
const compare = (before: MapWarps, after: MapWarps, floors: ReadonlySet<string> = FLOORS) => compareWarps(before, after, floors);
const warpsOf = (map: Partial<FakeMap> = {}): MapWarps => readWarps(answer(map, 'v3/map/point/list', POINT_LABELS.warps), answer(map, 'v1/map/map_anchor/list'), FLOORS);

describe('地図の一覧と、大きさ', () => {
  test('公式が出している地図だけを、公式の並びで', () => {
    const maps = new Map([['7', fakeMap()], ['2', fakeMap()], ['10', fakeMap({ parent: 0 })], ['11', fakeMap({ parent: 2 })]]);
    expect(readMaps(answerOf(maps, 'v1/map/list', new URLSearchParams()))).toStrictEqual(['7', '2']);
    for (const data of [undefined, { all_map_list: [] }, { all_map_list: [{ id: 2, parent_id: 0, children: [] }] }, { list: [] }]) expect(() => readMaps(data)).toThrow(PartError);
  });

  test('ほかの地図の答え・おかしな大きさや版は、投げる', () => {
    expect(readSheet(answer({}, 'v3/map/info'), '2')).toStrictEqual({ name: '試験の地図', version: versionOf(1), origin: [56, 112], size: [512, 512], zooms: [-1, 0] });
    expect(() => readSheet(answer({}, 'v3/map/info', undefined, '7'), '2')).toThrow('ほかの地図');
    for (const over of [{ size: [500, 512] }, { size: [0, 512] }, { size: [200_000 * 256, 512] }, { version: 'latest' }, { zooms: [1, 0] }, { zooms: [-9, 0] }, { name: '' }, { parent: 0 }] as Partial<FakeMap>[]) expect(() => readSheet(answer(over, 'v3/map/info'), '2'), JSON.stringify(over)).toThrow(PartError);
    expect(() => readSheet(undefined, '2')).toThrow('形が、違う');
    // 升目の数の、上限のちょうどと、1列多いもの。
    const cells = (columns: number) => () => readSheet(answer({ size: [columns * 256, 250 * 256], zooms: [0, 0] }, 'v3/map/info'), '2');
    expect(cells(MAP_LIMITS.cells / 250)().size).toStrictEqual([81_920, 64_000]);
    expect(cells(MAP_LIMITS.cells / 250 + 1)).toThrow('タイルが、多すぎる（80250）');
  });
});

test('公式の名前に、制御の文字・文字の向きを変える印・前後の空白があれば、投げる（地図・階・地名・印の種類）', () => {
  const [group] = fakeMap().groups;
  if (group === undefined) throw new Error('empty');
  const points = answer({}, 'v3/map/point/list', POINT_LABELS.warps) as { label_list: object[] };
  for (const bad of ['a\u0000b', 'a\u202Eb', 'a\nb', ' a']) {
    expect(() => readSheet(answer({ name: bad }, 'v3/map/info'), '2')).toThrow('形が、違う');
    for (const over of [{ name: bad }, { short: bad }]) expect(() => readFloors(answer({ groups: [{ ...group, floors: group.floors.map((floor) => ({ ...floor, ...over })) }] }, 'v2/map/point_group'), '2')).toThrow('形が、違う');
    expect(() => warpsOf({ anchors: [{ name: bad, box: [0, 0, 1, 1], children: [] }] })).toThrow('形が、違う');
    expect(() => readWarps({ ...points, label_list: points.label_list.map((label) => ({ ...label, name: bad })) }, { list: [] }, FLOORS)).toThrow('形が、違う');
  }
});

test('公式の名前の長さ：地図は 40、階と地名と印の種類は 80、階の短い名前は 20 まで。1字でも越えれば、投げる', () => {
  const [group] = fakeMap().groups;
  if (group === undefined) throw new Error('empty');
  const points = answer({}, 'v3/map/point/list', POINT_LABELS.warps) as { label_list: object[] };
  const floors = (over: object) => readFloors(answer({ groups: [{ ...group, floors: group.floors.map((floor) => ({ ...floor, ...over })) }] }, 'v2/map/point_group'), '2');
  const reads: [number, (name: string) => unknown][] = [
    [40, (name) => readSheet(answer({ name }, 'v3/map/info'), '2')],
    [80, (name) => floors({ name })],
    [20, (short) => floors({ short })],
    [80, (name) => warpsOf({ anchors: [{ name, box: [0, 0, 1, 1], children: [] }] })],
    [80, (name) => readWarps({ ...points, label_list: [...points.label_list, { id: 999_999, name, icon: '' }] }, { list: [] }, FLOORS)],
  ];
  for (const [most, read] of reads) {
    expect(() => read('あ'.repeat(most))).not.toThrow();
    expect(() => read('あ'.repeat(most + 1))).toThrow('形が、違う');
  }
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
    // 使っている分類の、名前の行が、無いときも。
    for (const label_list of [data.label_list.map((label) => ({ ...label, name: '宝箱' })), data.label_list.filter((label) => label.id !== 2), []]) expect(() => readWarps({ ...data, label_list }, anchors, FLOORS)).toThrow('付け替わっている');
    for (const over of [{ x_pos: '1' }, { x_pos: 1e9 }, { id: 1.5 }, { icon_sign: null }]) expect(() => readWarps({ ...data, point_list: [{ ...data.point_list[0], ...over }] }, anchors, FLOORS), JSON.stringify(over)).toThrow('形が、違う');
    expect(() => readWarps(data, null, FLOORS)).toThrow('地名の一覧');
  });

  test('前の版と：1つ2つ消えた・動いただけなら、番号を返す。多ければ、投げる（数が同じでも）', () => {
    const before = warpsOf();
    const { warps } = fakeMap();
    expect(compare(before, before)).toStrictEqual({ lost: [], moved: [] });
    expect(compare(before, warpsOf({ warps: warps.slice(2) }))).toStrictEqual({ lost: ['3', '12'], moved: [] });
    expect(compare(before, warpsOf({ warps: warps.map((warp, i) => ({ ...warp, x: warp.x - ([51, 49][i] ?? 0) })) }))).toStrictEqual({ lost: [], moved: ['3'] });
    // 座標の決め方が変わって、全部が、少しだけ、同じ向きに動いた。
    for (const shift of [0.1, 49]) expect(() => compare(before, warpsOf({ warps: warps.map((warp) => ({ ...warp, y: warp.y + shift })) })), `${shift}`).toThrow('場所が、変わりすぎ');
    expect(() => compare(before, warpsOf({ warps: warps.slice(3) }))).toThrow('消えすぎ');
    expect(() => compare(before, warpsOf({ warps: warps.map((warp) => ({ ...warp, id: warp.id + 5000 })) }))).toThrow('消えすぎ');
    expect(() => compare(before, warpsOf({ warps: warps.map((warp) => ({ ...warp, y: warp.y + 51 })) }))).toThrow('動きすぎ');
    expect(() => compare(before, warpsOf({ warps: [...warps, ...Array.from({ length: 60 }, (_, i) => ({ id: 9000 + i, label: 3, x: 0, y: 0 }))] }))).toThrow('増えすぎ');
  });

  test('前の版と：数が多ければ、境目は割合（消えた・動いた 3%、増えた 2倍と 20、欄の消え 5%）', () => {
    const many = (count: number, few = 0, over: Partial<FakePoint> = {}) => warpsOf({ warps: Array.from({ length: count }, (_, i) => ({ id: i + 1, label: 3, x: 0, y: 0, sign: 1, ...(i < few ? over : {}) })) });
    const before = many(100);
    const less = (count: number) => ({ warps: before.warps.slice(count) });
    expect(compare(before, less(3)).lost).toHaveLength(3);
    expect(() => compare(before, less(4))).toThrow('消えすぎ');
    expect(compare(before, many(100, 3, { x: 60 })).moved).toHaveLength(3);
    expect(() => compare(before, many(100, 4, { x: 60 }))).toThrow('動きすぎ');
    compare(before, many(220));
    expect(() => compare(before, many(221))).toThrow('増えすぎ');
    compare(before, many(100, 5, { sign: 0 }));
    expect(() => compare(before, many(100, 6, { sign: 0 }))).toThrow('深さが、消えすぎ');
  });

  test('前の版と：番号と場所が同じでも、深さ・階・地名が、多く消えたか変わったら、投げる。少しなら、通す。前に無かったものが付くのは、数えない', () => {
    /** 10 のワープ。はじめの `count` 個だけ、`over` にする。 */
    const ten = (count = 0, over: Partial<FakePoint> = {}, map: Partial<FakeMap> = {}) => warpsOf({ ...map, warps: Array.from({ length: 10 }, (_, i) => ({ id: i + 1, label: 3, x: i, y: 10, sign: 1, floor: 372, ...(i < count ? over : {}) })) });
    const before = ten();
    for (const [over, some, field] of [[{ sign: 0 }, 2, '深さが、消えすぎ'], [{ floor: 0 }, 2, '階が、消えすぎ'], [{ sign: 2 }, 3, '深さが、変わりすぎ'], [{ floor: 373 }, 3, '階が、変わりすぎ'], [{ x: 40 }, 3, '場所が、変わりすぎ']] as const) {
      compare(before, ten(some, over));
      expect(() => compare(before, ten(some + 1, over)), field).toThrow(field);
    }
    const [anchor] = fakeMap().anchors;
    if (anchor === undefined) throw new Error('empty');
    for (const [anchors, field] of [[[], '地名が、消えすぎ'], [[{ ...anchor, name: 'somewhere', children: [] }], '地名が、変わりすぎ']] as [FakeMap['anchors'], string][]) expect(() => compare(before, ten(0, {}, { anchors })), field).toThrow(field);
    expect(compare(ten(10, { sign: 0, floor: 0 }, { anchors: [] }), before)).toStrictEqual({ lost: [], moved: [] });
    // 像と秘境が、ワープポイントに替わったとき。ものが1つしか無くても、全部なら、投げる。
    const [all, some] = [warpsOf(), fakeMap().warps];
    for (const [label, name] of [[2, '七天神像'], [154, '秘境']] as const) {
      expect(() => compare(all, warpsOf({ warps: some.map((warp) => (warp.label === label ? { ...warp, label: 3 } : warp)) })), name).toThrow(`${name}が、消えすぎている（1 のうち 1）`);
      compare(ten(10, { label }), ten(8, { label }));
      expect(() => compare(ten(10, { label }), ten(7, { label })), name).toThrow(`${name}が、消えすぎている（10 のうち 3）`);
    }
    // 階そのものが、公式から消えたなら、指していたワープの階が無くなるのは、当たり前。
    expect(compare(before, ten(10, { floor: 0 }), new Set(['373']))).toStrictEqual({ lost: [], moved: [] });
  });
});

test('絵を、前の版と：3割より多くが、ほかの絵になったか、5% より多くが無くなったら、投げる。前に無かったものが付くのは、数えない', () => {
  /** 10 の絵。はじめの `count` 個だけ、`path` にする。 */
  const ten = (count = 0, path: string | null = null) => new Map<string, string | null>(Array.from({ length: 10 }, (_, i) => [`${i}`, i < count ? path : `/pictures/${i}.webp`]));
  compareDrawn('階', ten(), ten(3, '/pictures/other.webp'));
  expect(() => compareDrawn('階', ten(), ten(4, '/pictures/other.webp'))).toThrow('階の絵が、変わりすぎている（10 のうち 4）');
  compareDrawn('階', ten(), ten(2));
  expect(() => compareDrawn('階', ten(), ten(3))).toThrow('階の絵が、消えすぎている（10 のうち 3）');
  compareDrawn('階', ten(10), ten());
  compareDrawn('階', new Map(), ten());
});

describe('階を、前の版と', () => {
  type Floor = FakeMap['groups'][number]['floors'][number];
  const floorsOf = (floors: readonly Partial<Floor>[], group: (i: number) => number = () => 1) =>
    readFloors(answer({ groups: [...Map.groupBy(floors.map((floor, i) => ({ i, floor: { id: i + 1, name: '', short: '', url: '', box: [0, 0, 0, 0] as Floor['box'], ...floor } })), ({ i }) => group(i))].map(([id, some]) => ({ id, floors: some.map(({ floor }) => floor) })) }, 'v2/map/point_group'), '2');
  const asBefore = (groups: ReturnType<typeof floorsOf>) => ({ groups: groups.map((group) => ({ ...group, floors: group.floors.map(({ url, ...floor }) => ({ ...floor, picture: url })) })) }) as unknown as MapFloors;

  test('多く消えたら、投げる', () => {
    const many = (from: number, to: number) => floorsOf(Array.from({ length: to - from }, (_, i) => ({ id: from + i })));
    const before = asBefore(many(1, 41));
    expect([compareFloors(before, many(1, 60)), compareFloors(before, many(3, 41))]).toStrictEqual([[], ['1', '2']]);
    expect(() => compareFloors(before, many(4, 60))).toThrow('消えすぎ');
    expect(() => compareFloors(before, [])).toThrow('消えすぎ');
    // 数が多ければ、境目は割合（5%）。
    expect(compareFloors(asBefore(many(1, 101)), many(6, 101))).toHaveLength(5);
    expect(() => compareFloors(asBefore(many(1, 101)), many(7, 101))).toThrow('消えすぎ');
  });

  test('番号が同じでも、名前・短い名前・絵・枠・まとまりが、多く消えたか変わったら、投げる。少しなら、通す', () => {
    const ten = (count = 0, over: Partial<Floor> = {}, group?: (i: number) => number) => floorsOf(Array.from({ length: 10 }, (_, i) => ({ name: `階${i}`, short: `B${i}`, url: pictureUrl(`f${i}`), box: [i, 0, i + 5, 5] as Floor['box'], ...(i < count ? over : {}) })), group);
    const before = asBefore(ten());
    for (const [over, field] of [[{ name: '' }, '階の名前が、消えすぎ'], [{ short: '' }, '短い名前が、消えすぎ'], [{ url: '' }, '枠が、消えすぎ']] as const) {
      compareFloors(before, ten(2, over));
      expect(() => compareFloors(before, ten(3, over)), field).toThrow(field);
    }
    for (const [over, field] of [[{ name: 'x' }, '階の名前が、変わりすぎ'], [{ short: 'x' }, '短い名前が、変わりすぎ'], [{ box: [0, 0, 6, 6] }, '枠が、変わりすぎ']] as const) {
      compareFloors(before, ten(3, over as Partial<Floor>));
      expect(() => compareFloors(before, ten(4, over as Partial<Floor>)), field).toThrow(field);
    }
    expect(() => compareFloors(before, ten(0, {}, (i) => (i < 4 ? 2 : 1)))).toThrow('まとまりが、変わりすぎ');
    // 階が1つか2つしか無い地図でも、全部なら、投げる。
    const two = (count = 0, over: Partial<Floor> = {}, all = 2) => floorsOf(Array.from({ length: all }, (_, i) => ({ name: `階${i}`, url: pictureUrl(`f${i}`), box: [i, 0, i + 5, 5] as Floor['box'], ...(i < count ? over : {}) })));
    for (const [over, field] of [[{ url: '' }, '枠が、消えすぎ'], [{ box: [1000, 0, 1005, 5] }, '枠が、変わりすぎ'], [{ name: '' }, '名前が、消えすぎ']] as [Partial<Floor>, string][]) {
      compareFloors(asBefore(two()), two(1, over));
      expect(() => compareFloors(asBefore(two()), two(2, over)), field).toThrow(field);
      expect(() => compareFloors(asBefore(two(0, {}, 1)), two(1, over, 1)), field).toThrow(field);
    }
  });
});

describe('敵の印', () => {
  const HOW = readEnemyClasses(answer({}, 'v2/map/label/tree'));
  const listsOf = (maps: Record<string, Partial<FakeMap>>) => new Map(Object.entries(maps).map(([id, map]) => [id, { data: answer(map, 'v3/map/point/list', POINT_LABELS.enemies, id), floors: FLOORS }]));
  const approved = (extra: Record<string, EnemyClass>): ApprovedKinds['kinds'] => Object.fromEntries(Object.entries(extra).map(([kind, said]) => [kind, { name: kindName(Number(kind)), class: said }]));
  const read = (maps: Record<string, Partial<FakeMap>> = { 2: {} }, extra: Record<string, EnemyClass> = {}, past: ReadonlyMap<string, EnemyClass> = new Map()) => readEnemies(listsOf(maps), HOW, approved(extra), past);
  const shownOf = (got: ReturnType<typeof read>, map = '2') => got.maps.get(map)?.map(({ id, elite, marks }) => [id, elite, marks.length]);
  const asBefore = (got: ReturnType<typeof read>) => new Map([...got.maps].map(([map, kinds]) => [map, { kinds: kinds.map(({ url, ...kind }) => ({ ...kind, picture: url })) } as unknown as MapEnemies]));
  /** 比べる。前の回までに見た区分は、省けば、作り物の地図のとおり。 */
  const KNOWN = read().official;
  const compare = (maps: ReturnType<typeof asBefore>, now: ReturnType<typeof read>, official: ReadonlyMap<string, EnemyClass> = KNOWN, floors: ReadonlySet<string> = FLOORS, decided: readonly string[] = []) => compareEnemies({ maps, official, decided: new Set(decided) }, now, new Map([...maps.keys()].map((map) => [map, floors])));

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

  test('追加の分類：公式の名前が、承認したときと違えば、使わない。前の公式の区分があれば、そちらで見る', () => {
    const renamed = (said: EnemyClass) => ({ 878: { name: '別の名前', class: said } });
    for (const said of ['elite', 'normal', 'boss'] as const) expect(shownOf(readEnemies(listsOf({ 2: {} }), HOW, renamed(said), new Map()))).toStrictEqual([['149', true, 40], ['878', false, 4]]);
    const got = readEnemies(listsOf({ 2: { names: { 878: '別の名前' } } }), HOW, renamed('normal'), new Map());
    expect([shownOf(got), got.classes.get('878')]).toStrictEqual([[['149', true, 40]], 'normal']);
    expect([...readEnemies(listsOf({ 2: {} }), HOW, renamed('elite'), new Map([['878', 'boss']])).dropped]).toStrictEqual([['878', 'boss']]);
  });

  test('公式にある種類の全部を、出さないものも、番号の順に、名前・絵・地図ごとの印の数で返す', () => {
    const { kinds } = read({ 2: {}, 7: { enemies: [{ id: 1, label: 55, x: 0, y: 0 }, { id: 2, label: 149, x: 1, y: 0 }] } }, { 878: 'normal' });
    expect([...kinds].map(([kind, { name, marks }]) => [kind, name, Object.fromEntries(marks)])).toStrictEqual([['55', '普通の試験', { 2: 6, 7: 1 }], ['149', 'ヒルチャール試験', { 2: 40, 7: 1 }], ['700', 'ボスの試験', { 2: 1 }], ['878', '', { 2: 4 }]]);
    expect(kinds.get('700')?.url).toMatch(/^https:\/\/act-webstatic\.hoyoverse\.com\/.*kind-700\.png$/);
  });

  test('前の版と：管理者が、分類を取り消して、たくさんの印が戻っても・精鋭が減っても、投げない。決めていないのに戻れば、投げる', () => {
    const many = [...fakeMap().enemies, ...Array.from({ length: 700 }, (_, i) => ({ id: 5000 + i, label: 901, x: i, y: 7 })), ...[902, 903, 904].map((label, i) => ({ id: 6000 + i, label, x: i, y: 9 }))];
    const maps = { 2: { enemies: many } };
    const before = asBefore(read(maps, { 901: 'normal', 902: 'elite', 903: 'elite', 904: 'elite' }));
    const now = read(maps);
    expect(compare(before, now, KNOWN, FLOORS, ['901', '902', '903', '904'])).toStrictEqual([{ map: '2', all: 47, lost: 0 }]);
    expect(() => compare(before, now, KNOWN, FLOORS, ['902', '903', '904'])).toThrow('増えすぎている');
    expect(() => compare(before, now, KNOWN, FLOORS, ['901'])).toThrow('精鋭の種類が、外れすぎている');
  });

  test('公式の区分が、印によって違う種類は、精鋭として出す。公式の外を指す絵は、使わない', () => {
    const { enemies } = fakeMap();
    expect(shownOf(read({ 2: { enemies: [...enemies, { id: 8, label: 56, x: 0, y: 0, type: 47 }, { id: 9, label: 55, x: 0, y: 0, type: 48 }] } }))).toContainEqual(['55', true, 7]);
    // ボスと普通が混ざれば、ボス（出さないのは、同じ。記録に残す）。
    expect(read({ 2: { enemies: [...enemies, { id: 8, label: 700, x: 0, y: 0, type: 47 }] } }).official.get('700')).toBe('boss');
    const [[map, { data, floors }] = ['', { data: null, floors: FLOORS }]] = listsOf({ 2: {} });
    const { label_list, ...rest } = data as { label_list: { id: number }[] };
    const got = readEnemies(new Map([[map, { data: { ...rest, label_list: label_list.map((label) => (label.id === 878 ? { ...label, icon: 'https://evil.example/map_manage/a.png' } : label)) }, floors }]]), HOW, {}, new Map());
    expect(got.maps.get('2')?.map(({ id: kind, url }) => [kind, url])).toStrictEqual([['149', expect.stringContaining('https://')], ['878', null]]);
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
    compare(before, read());
    expect(compare(before, now((point) => (point.id >= 1035 && point.id < 1040 ? null : point)))).toStrictEqual([{ map: '2', all: 44, lost: 5 }]);
    expect(() => compare(before, now((point) => (point.id >= 1034 && point.id < 1040 ? null : point)))).toThrow('消えすぎ');
    // 数は同じでも、場所が違う。
    expect(() => compare(before, now((point) => ({ ...point, x: point.x + 0.5 })))).toThrow('消えすぎ');
    // 1つの地図だけが、空になった。
    const two = { 2: {}, 7: {} };
    expect(() => compare(asBefore(read(two)), read({ 2: {}, 7: { enemies: [] } }))).toThrow('地図 7');
    const many = Array.from({ length: 5 }, (_, i) => ({ id: 5000 + i, label: 300 + i, x: i, y: 0, type: 48 }));
    const elites = asBefore(read({ 2: { enemies: [...enemies, ...many] } }));
    expect(() => compare(elites, read({ 2: { enemies: [...enemies, ...many.map((point) => ({ ...point, type: 47 }))] } }))).toThrow('精鋭の種類が、外れすぎ');
    // 前に見た区分が、分からないとき（道具の記録が、読めない）。
    const untold = { 2: { enemies: [...enemies, ...many.map(({ id, label, x, y }) => ({ id, label, x, y }))] } };
    expect(() => compare(elites, read(untold))).toThrow('精鋭の種類が、外れすぎ');
    // 精鋭と決めていた管理者が、普通に決め直したのは、数えない。
    const said = (as: EnemyClass) => read(untold, Object.fromEntries(many.map(({ label }) => [label, as])));
    compare(asBefore(said('elite')), said('normal'));
    expect(() => compare(before, read({ 2: { enemies: [...enemies, ...Array.from({ length: 600 }, (_, i) => ({ id: 9000 + i, label: 878, x: i, y: 1 }))] } }))).toThrow('増えすぎ');
  });

  test('前の版と：数が多ければ、境目は割合（消えた 5%、増えた 2倍と 500、精鋭でなくなった種類 10%、区分で隠れた 10%）', () => {
    const normal = { id: 1, label: 55, x: 0, y: 0, type: 47 };
    const one = (count: number, from = 0) => read({ 2: { enemies: [normal, ...Array.from({ length: count }, (_, i) => ({ id: 10 + i, label: 149, x: i, y: 5, type: 48 })).slice(from)] } });
    compare(asBefore(one(200)), one(200, 10));
    expect(() => compare(asBefore(one(200)), one(200, 11))).toThrow('消えすぎ');
    compare(asBefore(one(10)), one(520));
    expect(() => compare(asBefore(one(10)), one(521))).toThrow('増えすぎ');
    /** 印が1つずつの種類。はじめの `few` 種類の区分は、普通。ほかは `type`（省けば、区分なし。1つだけは、精鋭）。 */
    const kinds = (count: number, few: number, type?: number) => read({ 2: { enemies: [normal, ...Array.from({ length: count }, (_, i) => ({ id: 10 + i, label: 300 + i, x: i, y: 5, ...(i < few ? { type: 47 } : i === count - 1 ? { type: 48 } : type === undefined ? {} : { type }) }))] } });
    compare(asBefore(kinds(20, 0, 48)), kinds(20, 2, 48));
    expect(() => compare(asBefore(kinds(20, 0, 48)), kinds(20, 3, 48))).toThrow('精鋭の種類が、外れすぎ');
    compare(asBefore(kinds(100, 0)), kinds(100, 10));
    expect(() => compare(asBefore(kinds(100, 0)), kinds(100, 11))).toThrow('区分で隠れすぎ');
  });

  test('管理者が、普通と決めた種類の印は、消えたと数えない', () => {
    compare(asBefore(read({ 2: { enemies: [...fakeMap().enemies, ...Array.from({ length: 200 }, (_, i) => ({ id: 9000 + i, label: 878, x: i, y: 1 }))] } })), read({ 2: {} }, { 878: 'normal' }));
  });

  test('前は付いていた公式の区分が、1つも無くなった種類は、前の区分のまま扱い、番号を返す。管理者が分類すれば、それに従う', () => {
    const before = asBefore(read());
    /** `labels` の区分を外した公式。どの区分も、ほかの種類には、付いている。 */
    const bare = (...labels: number[]) => ({ 2: { enemies: [...labels.reduce(untagged, fakeMap().enemies as readonly FakePoint[]), { id: 1, label: 56, x: 0, y: 0, type: 47 }, { id: 2, label: 57, x: 0, y: 1, type: 48 }] } });
    const got = read(bare(55, 700, 149), {}, KNOWN);
    expect([...got.dropped]).toStrictEqual([['149', 'elite'], ['55', 'normal'], ['700', 'boss']]);
    expect(shownOf(got)).toStrictEqual([['57', true, 1], ['149', true, 40], ['878', false, 4]]);
    compare(before, got);
    for (const [said, elite] of [['normal', null], ['boss', null], ['elite', true]] as const) {
      const now = read(bare(55, 700), { 55: said }, KNOWN);
      expect([[...now.dropped.keys()], shownOf(now)?.find(([kind]) => kind === '55')?.[1] ?? null], said).toStrictEqual([['700'], elite]);
      compare(before, now);
    }
    // 印が1つも無くなった種類は、外れたと数えない。前の回までに見ていなければ、分からないので、出す。
    expect(read({ 2: { enemies: fakeMap().enemies.filter((point) => point.label !== 700) } }, {}, KNOWN).dropped.size).toBe(0);
    expect(shownOf(read(bare(55)))).toContainEqual(['55', false, 6]);
  });

  test('前の版と：隠していた種類が、公式で精鋭に変わって、印が多く出てきたら、投げる（5つまでは、よい）', () => {
    const { enemies } = fakeMap();
    const before = asBefore(read());
    const normal = { id: 1, label: 56, x: 0, y: 0, type: 47 };
    // 普通の種類（印 6つ）は、1つの印に付いた区分のために、全部が出てくる。ボスの種類（印 1つ）は、通す。
    expect(() => compare(before, read({ 2: { enemies: [...enemies, normal, { id: 2, label: 55, x: 0, y: 0, type: 48 }] } }, {}, KNOWN))).toThrow('前は出さなかった敵の印が、出てくる（種類 55 の 7）');
    const boss = (count: number) => read({ 2: { enemies: [...enemies.filter((point) => point.label !== 700), ...Array.from({ length: count }, (_, i) => ({ id: 9000 + i, label: 700, x: i, y: 130, type: 48 }))] } }, {}, KNOWN);
    compare(before, boss(5));
    expect(() => compare(before, boss(6))).toThrow('種類 700 の 6');
  });

  test('前の版と：区分の無かった種類に、普通の区分が付いて、多くの印が隠れたら、投げる（決まりの値が、どの印にも付いたとき）', () => {
    const { enemies } = fakeMap();
    const more = [...enemies, ...Array.from({ length: 30 }, (_, i) => ({ id: 9000 + i, label: 900, x: i, y: 1 }))];
    const before = asBefore(read({ 2: { enemies: more } }));
    expect(() => compare(before, read({ 2: { enemies: more.map((point) => ({ type: 47, ...point })) } }))).toThrow('区分で隠れすぎ');
    // 印の少ない種類に、付いただけなら、通す。
    compare(before, read({ 2: { enemies: more.map((point) => (point.label === 878 ? { ...point, type: 47 } : point)) } }));
  });

  test('前の版と：場所が同じでも、名前・絵・深さ・階が、多く消えたか変わったら、投げる', () => {
    const kinds = Array.from({ length: 10 }, (_, i) => ({ id: 6000 + i, label: 300 + i, x: i, y: 1, type: 48, sign: 1, floor: 372 }));
    const lists = (enemies: readonly FakePoint[], label: (row: { id: number; name: string; icon: string }) => object = () => ({})) => {
      const data = answer({ enemies: [...fakeMap().enemies, ...enemies] }, 'v3/map/point/list', POINT_LABELS.enemies) as { label_list: { id: number; name: string; icon: string }[] };
      return readEnemies(new Map([['2', { data: { ...data, label_list: data.label_list.map((row) => ({ ...row, ...label(row) })) }, floors: FLOORS }]]), HOW, {}, new Map());
    };
    const before = asBefore(lists(kinds));
    /** はじめの `count` 種類だけ。 */
    const first = (count: number, over: object) => (row: { id: number }) => (row.id >= 300 && row.id < 300 + count ? over : {});
    for (const [over, field] of [[{ name: '' }, '名前が、消えすぎ'], [{ icon: 'https://act-webstatic.hoyoverse.com/other/a.webp' }, '絵が、消えすぎ']] as const) {
      compare(before, lists(kinds, first(2, over)));
      expect(() => compare(before, lists(kinds, first(3, over))), field).toThrow(field);
    }
    compare(before, lists(kinds, first(3, { name: 'x' })));
    expect(() => compare(before, lists(kinds, first(4, { name: 'x' })))).toThrow('名前が、変わりすぎ');
    for (const [over, field] of [[{ sign: 0 }, '深さが、消えすぎ'], [{ floor: 0 }, '階が、消えすぎ'], [{ sign: 3 }, '深さが、変わりすぎ'], [{ floor: 373 }, '階が、変わりすぎ']] as const) expect(() => compare(before, lists(kinds.map((point) => ({ ...point, ...over })))), field).toThrow(`敵の印（地図 2）の${field}`);
    compare(before, lists(kinds.map((point) => ({ ...point, floor: 0 }))), KNOWN, new Set(['373']));
  });

  test('出す種類の、半分より多くに、名前か絵が無ければ、投げる（はじめの回は、前の版と比べられない）', () => {
    const data = answer({ enemies: [...fakeMap().enemies, ...[1, 2, 3].map((i) => ({ id: i, label: 300 + i, x: i, y: 0 }))] }, 'v3/map/point/list', POINT_LABELS.enemies) as { label_list: { id: number }[] };
    const from = (label_list: readonly object[]) => readEnemies(new Map([['2', { data: { ...data, label_list }, floors: FLOORS }]]), HOW, {}, new Map());
    // 名前の行が1つも無い・絵の場所の形が、変わった。
    for (const rows of [[], data.label_list.map((row) => ({ ...row, icon: '' }))]) expect(() => from(rows)).toThrow('名前か絵の無い敵の種類が、多すぎる（5 のうち 5）');
    // 5 のうち、名前の無いものが 2つ（878 は、もとから無い）なら、よい。3つなら、投げる。
    expect(from(data.label_list.filter(({ id }) => id !== 301)).maps.get('2')).toHaveLength(5);
    expect(() => from(data.label_list.filter(({ id }) => id !== 301 && id !== 302))).toThrow('多すぎる（5 のうち 3）');
  });
});
