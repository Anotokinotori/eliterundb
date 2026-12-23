import type { EnemyClass } from '@eliterundb/domain';
import { ENEMY_PROPOSALS, type EnemyProposal } from '@eliterundb/domain/enemyProposals';
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Admin } from '../login/admin.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { approvedKinds, decideKinds, reviewKinds } from './enemyKinds.ts';
import { listLog } from './log.ts';

// 地図の敵の種類の、追加の分類の、管理の操作（DK-0116）。共有のデータは、試験の実行環境の本物。道を通した確かめは、api-map-kinds.test.ts。

const db: SharedDb = env.DB;
const BY = { account: 'acc-admin' } as Admin;
const NOW = 1_800_000_000_000;
const PROPOSALS: readonly EnemyProposal[] = [
  { id: '9', name: '群れ', class: 'normal' },
  { id: '40', name: '強い者', class: 'elite' },
  { id: '41', name: '主', class: 'boss' },
  { id: '100', name: '', class: null },
];
type Classes = Readonly<Record<string, EnemyClass | null>>;
const AS_PROPOSED: Classes = { 9: 'normal', 40: 'elite', 41: 'boss', 100: null };
const review = (proposals = PROPOSALS) => reviewKinds(db, BY, proposals);
const decide = async (classes: Classes = AS_PROPOSED, { at = NOW, proposals = PROPOSALS, stamp }: { at?: number; proposals?: readonly EnemyProposal[]; stamp?: string } = {}) => decideKinds(db, BY, stamp ?? (await review(proposals)).stamp, classes, at, proposals);
const waiting = async (proposals = PROPOSALS) => (await review(proposals)).items.filter((one) => one.waiting).map(({ id }) => id);
const logged = async () => (await listLog(db, BY)).entries.map(({ at, actor, action, subject }) => [at, actor, action, subject]);
const rows = async () => (await db.prepare(`SELECT id, decided_at FROM enemy_kind_sets ORDER BY id`).all<{ id: number; decided_at: number }>()).results.map((row) => [row.id, row.decided_at]);

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  for (const table of ['enemy_kind_sets', 'admin_log']) await db.prepare(`DELETE FROM ${table}`).run();
});

describe('案を見て、決める', () => {
  test('決めるまでは、案は、並ぶだけで、道具には、何も答えない', async () => {
    expect(await review()).toStrictEqual({
      stamp: expect.stringMatching(/^[0-9a-f]{16}$/),
      at: null,
      items: PROPOSALS.map(({ id, name, class: proposed }) => ({ id, name, now: null, proposed, waiting: true })),
      waitingTotal: 4,
      before: null,
    });
    expect(await approvedKinds(db)).toStrictEqual({ at: null, kinds: {} });
    expect(await logged()).toStrictEqual([]);
  });

  test('案のとおりに決める：名前ごと写って、答えに出る（分けないものは、出ない）。履歴に1行', async () => {
    expect(await decide()).toBe(true);
    expect(await approvedKinds(db)).toStrictEqual({ at: NOW, kinds: { 9: { name: '群れ', class: 'normal' }, 40: { name: '強い者', class: 'elite' }, 41: { name: '主', class: 'boss' } } });
    const { at, items, waitingTotal, before } = await review();
    expect([at, waitingTotal, before]).toStrictEqual([NOW, 0, {}]);
    expect(items[0]).toStrictEqual({ id: '9', name: '群れ', now: { name: '群れ', class: 'normal' }, proposed: 'normal', waiting: false });
    expect(await logged()).toStrictEqual([[NOW, 'acc-admin', 'map-kinds', '1']]);
  });

  test('1つだけ外す・替える：案のとおりでなくても、決めたことになる（確認待ちに、残らない）', async () => {
    expect(await decide({ ...AS_PROPOSED, 9: null, 40: 'normal' })).toBe(true);
    expect((await approvedKinds(db)).kinds).toStrictEqual({ 40: { name: '強い者', class: 'normal' }, 41: { name: '主', class: 'boss' } });
    expect(await waiting()).toStrictEqual([]);
  });

  test('足りない・余る・別の番号では、決めない（`kinds`）', async () => {
    const { 9: _nine, ...less } = AS_PROPOSED;
    for (const classes of [{}, less, { ...AS_PROPOSED, 7: 'elite' as const }, { ...less, 7: 'elite' as const }]) expect(await decide(classes)).toBe('kinds');
    expect([await rows(), await logged()]).toStrictEqual([[], []]);
  });
});

describe('見た中身と、決める中身が、同じ', () => {
  test('2度押し・同時：1回だけ。負けたほうは、何も変えない', async () => {
    const { stamp } = await review();
    expect(await Promise.all([decide(AS_PROPOSED, { stamp }), decide({ ...AS_PROPOSED, 9: 'boss' }, { stamp, at: NOW + 1 }), decide(AS_PROPOSED, { stamp, at: NOW + 2 })])).toStrictEqual(expect.arrayContaining([true, false, false]));
    expect(await decide(AS_PROPOSED, { stamp, at: NOW + 3 })).toBe(false);
    expect([(await rows()).length, (await logged()).length]).toStrictEqual([1, 1]);
  });

  test('あいだに、2度決め直されて、同じ中身に戻っていても、前に見た印では、決めない', async () => {
    await decide();
    const { stamp } = await review();
    await decide({ ...AS_PROPOSED, 9: null }, { at: NOW + 1 });
    await decide(AS_PROPOSED, { at: NOW + 2 });
    expect(await decide({ ...AS_PROPOSED, 9: 'elite' }, { stamp, at: NOW + 3 })).toBe(false);
  });

  test('読んでから書くまでのあいだに、ほかの人が決めたら、書かない。履歴も、入らない', async () => {
    const { stamp } = await review();
    let cut = true;
    const slow: SharedDb = {
      prepare: (sql) => db.prepare(sql),
      batch: async (statements) => {
        if (cut) {
          cut = false;
          expect(await decide({ ...AS_PROPOSED, 9: 'boss' }, { stamp })).toBe(true);
        }
        return db.batch(statements);
      },
    };
    expect(await decideKinds(slow, BY, stamp, AS_PROPOSED, NOW + 1, PROPOSALS)).toBe(false);
    expect((await approvedKinds(db)).kinds['9']).toStrictEqual({ name: '群れ', class: 'boss' });
    expect((await logged()).length).toBe(1);
  });

  test('見たあとに、案が変わったら（区分・名前・増えた・減った）、決めない', async () => {
    const { stamp } = await review();
    const [first, ...rest] = PROPOSALS as [EnemyProposal, ...EnemyProposal[]];
    for (const proposals of [[{ ...first, class: 'elite' as const }, ...rest], [{ ...first, name: '別の群れ' }, ...rest], [...PROPOSALS, { id: '101', name: '新顔', class: 'normal' as const }], rest]) {
      expect(await decide(AS_PROPOSED, { stamp, proposals })).toBe(false);
    }
    expect(await rows()).toStrictEqual([]);
    // 案の並びは、関わらない。
    expect(await decide(AS_PROPOSED, { stamp, proposals: PROPOSALS.toReversed() })).toBe(true);
  });
});

describe('あとから', () => {
  test('案が変わる・増えると、その分だけが、確認待ちになる。決め直すまで、前に決めたもののまま', async () => {
    await decide();
    const later = [...PROPOSALS.map((one) => (one.id === '40' ? { ...one, class: 'normal' as const } : one.id === '41' ? { ...one, name: '新しい主' } : one)), { id: '101', name: '新顔', class: 'normal' as const }];
    expect(await waiting(later)).toStrictEqual(['40', '41', '101']);
    expect((await review(later)).items.find(({ id }) => id === '41')).toStrictEqual({ id: '41', name: '新しい主', now: { name: '主', class: 'boss' }, proposed: 'boss', waiting: true });
    expect((await approvedKinds(db)).kinds['40']).toStrictEqual({ name: '強い者', class: 'elite' });
    expect(await decide({ ...AS_PROPOSED, 40: 'normal', 101: 'normal' }, { at: NOW + 1, proposals: later })).toBe(true);
    expect(await waiting(later)).toStrictEqual([]);
    expect(await approvedKinds(db)).toStrictEqual({ at: NOW + 1, kinds: { 9: { name: '群れ', class: 'normal' }, 40: { name: '強い者', class: 'normal' }, 41: { name: '新しい主', class: 'boss' }, 101: { name: '新顔', class: 'normal' } } });
  });

  test('案から行が消えても、決めたものは、残って、並ぶ（確認待ちには、ならない）。外すこともできる', async () => {
    await decide();
    const less = PROPOSALS.filter(({ id }) => id !== '40');
    expect((await review(less)).items.find(({ id }) => id === '40')).toStrictEqual({ id: '40', name: '強い者', now: { name: '強い者', class: 'elite' }, proposed: 'elite', waiting: false });
    expect(await decide({ ...AS_PROPOSED, 40: null }, { at: NOW + 1, proposals: less })).toBe(true);
    expect((await approvedKinds(db)).kinds).not.toHaveProperty('40');
  });

  test('取り消す：その前に決めてあったものが分かり、それで決め直せる。はじめて決めたものを取り消すと、どれも、分けない', async () => {
    await decide();
    expect((await review()).before).toStrictEqual({});
    await decide({ ...AS_PROPOSED, 9: null }, { at: NOW + 1 });
    const { before } = await review();
    expect(before).toStrictEqual(AS_PROPOSED);
    expect(await decide(before ?? {}, { at: NOW + 2 })).toBe(true);
    expect(await approvedKinds(db)).toMatchObject({ at: NOW + 2, kinds: { 9: { class: 'normal' } } });
    expect(await decide({ 9: null, 40: null, 41: null, 100: null }, { at: NOW + 3 })).toBe(true);
    expect(await approvedKinds(db)).toStrictEqual({ at: NOW + 3, kinds: {} });
    expect([await waiting(), (await logged()).map(([, , , subject]) => subject)]).toStrictEqual([[], ['4', '3', '2', '1']]);
  });

  test('時計が戻っていても、あとで決めたほうの時刻が、大きい', async () => {
    await decide();
    await decide(AS_PROPOSED, { at: NOW - 1000 });
    expect(await rows()).toStrictEqual([[1, NOW], [2, NOW + 1]]);
    // 履歴の時刻は、操作した時刻のまま。
    expect((await logged()).map(([at]) => at)).toStrictEqual([NOW - 1000, NOW]);
  });

  test('読めない行（新しい版のコードが書いた形）でも、落ちない。まだ決めていないのと、同じに答え、決め直せる', async () => {
    for (const kinds of ['nope', '[]', '{"9":{"name":"群れ","class":"giant","proposed":null}}']) {
      await db.prepare(`DELETE FROM enemy_kind_sets`).run();
      await db.prepare(`INSERT INTO enemy_kind_sets VALUES (5, ?, ?)`).bind(NOW, kinds).run();
      expect(await approvedKinds(db), kinds).toStrictEqual({ at: null, kinds: {} });
      expect(await waiting()).toHaveLength(4);
      expect(await decide(AS_PROPOSED, { at: NOW + 1 })).toBe(true);
      expect(await rows()).toStrictEqual([[5, NOW], [6, NOW + 1]]);
    }
  });
});

test('本物の案の全部を、決められる', async () => {
  const { stamp, items } = await reviewKinds(db, BY);
  expect(items.map(({ id }) => id)).toStrictEqual(ENEMY_PROPOSALS.map(({ id }) => id));
  expect(await decideKinds(db, BY, stamp, Object.fromEntries(items.map(({ id, proposed }) => [id, proposed])), NOW)).toBe(true);
  expect(Object.keys((await approvedKinds(db)).kinds)).toHaveLength(ENEMY_PROPOSALS.filter((one) => one.class !== null).length);
});
