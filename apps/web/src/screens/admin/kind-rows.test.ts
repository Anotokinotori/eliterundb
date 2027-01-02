import type { MapEnemies } from '@eliterundb/domain';
import { expect, test } from 'vitest';
import { fateOf, groupsOf, type Live, onMaps, recordOf, type Review, type Row, type Said, totalsOf } from './kind-rows.ts';

// 敵の種類の、いまと、決めたあと（DK-0116）。種類は、作り物。
const T = Date.UTC(2026, 11, 23, 3, 0);
type Item = Review['items'][number];
const item = (id: string, over: Partial<Item> = {}): Item => ({ id, name: `種類${id}`, now: null, proposed: 'normal', waiting: true, ...over });
const now = (said: Said) => ({ name: 'x', class: said });
const kind = (id: string, count: number, over: Partial<MapEnemies['kinds'][number]> = {}) => ({ id, name: `種類${id}`, elite: false, picture: `/pictures/${id}.webp`, marks: Array.from({ length: count }, () => [1, 2] as [number, number]), ...over });
const liveOf = (kinds: MapEnemies['kinds'], record: unknown = { classes: {}, extra: { at: null, kinds: {} } }): Live => ({ kinds: onMaps([{ kinds }]), record: recordOf(record) });
const first = ({ choice }: Row) => choice?.first ?? null;
const rowsOf = (items: readonly Item[], live: Live | null) => groupsOf({ items }, live).flatMap(({ rows }) => rows);
/** 番号 → いまの様子と、said に決めたときの行き先（省けば、はじめの選び）。 */
const seen = (items: readonly Item[], live: Live | null, said?: Said) => Object.fromEntries(rowsOf(items, live).map((row) => [row.id, [row.left, fateOf(row, said === undefined ? first(row) : said)]]));

test('何枚もの地図の、同じ種類は、印を合わせる。絵は、ある物を使う', () => {
  const all = onMaps([{ kinds: [kind('1', 3, { picture: null }), kind('2', 1)] }, { kinds: [kind('1', 4)] }]);
  expect([...all.values()].map(({ id, marks, picture }) => [id, marks, picture])).toEqual([['1', 7, '/pictures/1.webp'], ['2', 1, '/pictures/2.webp']]);
});

test('名前が、どれかの地図で欠けていても、ある名前で見る（道具と同じ）', () => {
  for (const names of [['種類1', ''], ['', '種類1']] as const) {
    const live = { kinds: onMaps(names.map((name) => ({ kinds: [kind('1', 2, { name })] }))), record: recordOf({ extra: { at: null, kinds: {} } }) };
    expect([live.kinds.get('1')?.name, rowsOf([item('1')], live)[0]?.notes, seen([item('1')], live)]).toEqual(['種類1', [], { 1: ['出ている（区分なし）', 'leaves'] }]);
  }
});

test('並びは、案の、普通・ボス・精鋭・なし、前に決めたもの、調べていないもの、公式の精鋭。案が、はじめから選んである', () => {
  const items = [item('4', { proposed: null }), item('3', { proposed: 'elite' }), item('12'), item('2'), item('5', { proposed: 'boss' }), item('7', { now: now('boss'), proposed: 'elite', waiting: false })];
  const live = liveOf([kind('12', 1), kind('2', 10), kind('3', 5), kind('4', 7), kind('9', 2), kind('8', 6, { elite: true })]);
  expect(groupsOf({ items }, live).map(({ title, rows }) => [title, rows.map((row) => `${row.id}:${row.choice === null ? '-' : first(row)}`).join(' ')])).toEqual([
    ['案は、普通（外す）', '2:normal 12:normal'],
    ['案は、ボス（外す）', '5:boss'],
    ['案は、精鋭（出す）', '3:elite'],
    ['案を、決められなかったもの（出す）', '4:null'],
    ['前に決めたもの', '7:boss'],
    ['まだ調べていないもの（出したまま）', '9:-'],
    ['公式が、精鋭としているもの', '8:-'],
  ]);
  const rows = rowsOf(items, live);
  expect(totalsOf(rows, first)).toEqual({ leaves: 2, returns: 0, kinds: [6, 4], marks: [31, 20] }); // 5 は、いまの地図に無い
  expect(totalsOf(rows, ({ id }) => (id === '3' ? 'normal' : null))).toEqual({ leaves: 1, returns: 0, kinds: [6, 5], marks: [31, 26] });
});

test('公式の区分があるもの・公式の名前が変わったものは、何を選んでも、そのとおりにならない', () => {
  const items = [item('1', { now: now(null) }), item('2'), item('3')];
  const live = liveOf([kind('1', 4), kind('2', 3, { name: '別の敵' }), kind('3', 2, { elite: true })], { classes: { 3: 'elite' }, extra: { at: T, kinds: {} } });
  expect(rowsOf(items, live).map(({ notes }) => notes.join(''))).toEqual(['前に決めたのは、分けない。', '公式の名前が「別の敵」に変わっています。ここで決めても、効きません。', '公式の区分は、精鋭。付いているあいだは、公式のとおりになります。']);
  expect(seen(items, live)).toEqual({ 1: ['出ている（区分なし）', 'leaves'], 2: ['出ている（区分なし）', 'stays'], 3: ['出ている（精鋭）', 'stays'] });
});

test('公式の区分が外れた種類：決めれば、そのとおり。「分けない」は、前の区分のまま', () => {
  const items = [item('1', { proposed: 'elite' }), item('2', { proposed: 'boss' }), item('3', { proposed: 'boss' })];
  const live = liveOf([kind('1', 39, { elite: true })], { classes: { 1: 'elite', 2: 'boss', 3: 'boss' }, lapsed: ['1', '2'], extra: { at: null, kinds: {} } });
  expect(rowsOf(items, live).at(-1)?.notes).toEqual(['公式の区分が、外れています（前は、精鋭）。「分けない」にすると、前の区分のままになります。']);
  expect(seen(items, live)).toEqual({ 1: ['出ている（精鋭）', 'stays'], 2: ['外してある（ボス）', 'stays'], 3: ['外してある（ボス）', 'stays'] });
  expect(seen(items, live, null)).toMatchObject({ 1: ['出ている（精鋭）', 'stays'], 2: ['外してある（ボス）', 'stays'] });
  expect(seen(items, live, 'normal')[1]).toEqual(['出ている（精鋭）', 'leaves']);
  expect([seen(items, live, 'elite')[2]?.[1], seen(items, live, 'elite')[3]?.[1]]).toEqual(['returns', 'stays']); // いまも付いているものは、公式のとおり
  expect(totalsOf(rowsOf(items, live), () => 'elite')).toEqual({ leaves: 0, returns: 1, kinds: [1, 2], marks: [39, 39] }); // また出る種類も、数に入る。印の数は、分からない
});

test('いまの地図のデータに無い種類は、何を選んでも「また出る」にしない。外してあるかは、いまの地図に使った分けで見る', () => {
  // 1：精鋭と決めて出ていたのに、公式から消えた。2：普通だったのを、精鋭に決め直して、まだ地図に出ていない。3：公式の区分が、精鋭のまま消えた。4：3 と同じで、普通という分けも渡してあった。
  const items = [item('1', { now: now('elite'), proposed: 'elite', waiting: false }), item('2', { now: now('elite'), proposed: 'elite', waiting: false }), item('3', { proposed: 'elite' }), item('4', { now: now('normal'), waiting: false })];
  const live = liveOf([kind('9', 1, { elite: true })], { classes: { 3: 'elite', 4: 'elite' }, lapsed: [], extra: { at: T - 1, kinds: { 1: now('elite'), 2: now('normal'), 4: now('normal') } } });
  expect(seen(items, live)).toMatchObject({ 1: ['出ていない', 'stays'], 2: ['外してある（普通）', 'returns'], 3: ['出ていない', 'stays'], 4: ['出ていない', 'stays'] });
  for (const said of ['normal', 'boss', 'elite', null] as const) expect(['1', '3', '4'].map((id) => seen(items, live, said)[id]?.[1])).toEqual(['stays', 'stays', 'stays']);
});

test('道具の記録が、おかしい・読めないときは、分かる分だけ使う', () => {
  const items = [item('1'), item('2', { now: now('boss'), proposed: 'boss', waiting: false })];
  const odd: readonly [unknown, boolean][] = [
    [{ classes: { 1: ['normal'], 2: 5 }, lapsed: 7, extra: { at: T, kinds: { 1: { class: ['boss'] }, 2: null } } }, true],
    [{ classes: { 1: '知らない区分' }, extra: { at: 'x', kinds: { 1: { class: 'Normal' } } } }, true],
    [{ classes: 'normal', extra: 7 }, true],
    [[], true],
    [5, false],
    [null, false],
  ];
  for (const [record, isRead] of odd) {
    const live = liveOf([kind('1', 4)], record);
    expect([live.record.used !== null, seen(items, live)]).toEqual([isRead, { 1: ['出ている（区分なし）', 'leaves'], 2: [isRead ? '出ていない' : '外してある（ボス）', 'stays'] }]); // 記録が読めなければ、さいごに決めた分けで見る
  }
});

test('地図が読めなければ、決めた分けだけで見くらべる', () => {
  const items = [item('1'), item('2', { now: now('boss'), proposed: 'elite' }), item('3', { now: now(null), waiting: false, proposed: null })];
  expect(seen(items, null)).toEqual({ 1: ['まだ決めていない（出ている）', 'leaves'], 2: ['ボス（外す）', 'returns'], 3: ['分けない（出す）', 'stays'] });
  expect(totalsOf(rowsOf(items, null), first)).toMatchObject({ leaves: 1, returns: 1 });
});
