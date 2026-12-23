import type { EnemyProposal } from '@eliterundb/domain/enemyProposals';
import { expect, test } from 'vitest';
import { answerOf, fakeMap, type FakeMap, NOISE } from './fake-official.ts';
import { listKinds } from './kinds.ts';

// 未分類の敵の種類を並べる命令（DK-0117）。公式の答えは、作り物。毎週の道具の知らせ（kindNotices）は、make.test.ts で見る。

const list = (maps: Record<string, Partial<FakeMap>>, proposals: readonly EnemyProposal[]) => {
  const all = new Map(Object.entries(maps).map(([id, map]) => [id, fakeMap(map)]));
  return listKinds({ data: async (path, map, labels) => answerOf(all, path, new URLSearchParams({ map_id: map, ...(labels === undefined ? {} : { label_ids: labels }) })) }, proposals);
};
const urlOf = (id: number) => `https://act-webstatic.hoyoverse.com/map_manage/20240726/kind-${id}.png`;

test('公式の区分が無い種類を、まだ調べていないものと、調べて残したものに分けて、番号・名前・印の数・地図・絵を出す。案と合わないものも出す', async () => {
  const enemies = [...fakeMap().enemies, ...[901, 901, 902, 903, 904, 905].map((label, i) => ({ id: 5000 + i, label, x: i, y: 7, ...(label === 904 || label === 905 ? { type: 48 } : {}) }))];
  const lines = await list({ 2: { enemies, names: { 903: '別の敵' } }, 7: { name: '別の地図', enemies: [{ id: 1, label: 901, x: 0, y: 0 }] } }, [
    { id: '878', name: '', class: null },
    { id: '902', name: '種類902', class: 'elite' },
    { id: '903', name: '種類903', class: 'normal' },
    { id: '904', name: '種類904', class: 'elite' },
    { id: '905', name: '種類905', class: 'boss' },
    { id: '906', name: '種類906', class: 'boss' },
    // 公式の区分があって、名前も違う（ほかの敵の案）：公式のとおりなので、言うことは無い。
    { id: '149', name: '前の敵', class: 'boss' },
  ]);
  expect(lines).toStrictEqual([
    '公式の敵の種類 9。公式の区分あり 5・なし 4。案 7（うち、公式が、あとから区分を付けたもの 3）。',
    'まだ調べていない種類（1）：',
    `- 901「種類901」 印 3（試験の地図 2・別の地図 1） ${urlOf(901)}`,
    '調べて、分けずに残した種類（1）：',
    `- 878（名前なし） 印 4（試験の地図 4） ${urlOf(878)}`,
    '案と、公式の今が、合わない種類（3）：',
    '- 公式の名前が変わったので、追加の分類（普通）を、使っていない種類：903「別の敵」 印 1（試験の地図 1）。前の名前は、「種類903」',
    '- 公式の区分（精鋭。こちらを使います）が、追加の分類（ボス）と違う種類：905「種類905」 印 1（試験の地図 1）',
    '- 追加の分類（ボス）があるのに、公式から消えた種類：906「種類906」',
  ]);
  expect(lines.join()).not.toContain(NOISE);
});

test('残した種類の、名前が変わっていれば、前の名前も出す。無いところは、数だけ', async () => {
  expect(await list({ 2: { names: { 878: '新しい名前' } } }, [{ id: '878', name: '', class: null }])).toStrictEqual([
    '公式の敵の種類 4。公式の区分あり 3・なし 1。案 1（うち、公式が、あとから区分を付けたもの 0）。',
    'まだ調べていない種類（0）',
    '調べて、分けずに残した種類（1）：',
    `- 878「新しい名前」 印 4（試験の地図 4）。案の名前は、「」 ${urlOf(878)}`,
    '案と、公式の今が、合わない種類（0）',
  ]);
});
