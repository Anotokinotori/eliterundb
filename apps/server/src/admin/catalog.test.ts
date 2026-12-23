import { type CatalogEntry, type CatalogFacts, catalogEntrySchema } from '@eliterundb/domain';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { approvedCatalog, readCatalog } from '../catalog/entries.ts';
import { fakeData, fakeSource, NEW_CHARACTER, NEW_SET, NEW_WEAPON } from '../catalog/fake-source.ts';
import { CATALOG_LATE_MS, look } from '../catalog/watch.ts';
import type { Admin } from '../login/admin.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { approveFound, declineFound, reviewCatalog, setCost, withdrawEntry } from './catalog.ts';
import { listLog } from './log.ts';

// ゲームの中のものの表の、管理の操作（DK-0099）。共有のデータは、試験の実行環境の本物。取得元は、作り物。道を通した確かめは、api-catalog.test.ts。

const db: SharedDb = env.DB;
const BY = { account: 'acc-admin' } as Admin;
const NOW = 1_800_000_000_000;
const CHARACTER = { kind: 'character', key: '10000999' } as const;
const WEAPON = { kind: 'weapon', key: '11999' } as const;
const SET = { kind: 'artifactSet', key: '15999' } as const;
const FURINA = { kind: 'character', key: '10000089' } as const;

const lookAt = (at: number, ...more: readonly (CatalogEntry | CatalogFacts)[]) => look(db, fakeSource(fakeData(...more)).get, at);
const logged = async () => (await listLog(db, BY)).entries.map(({ at, actor, action, subject, accountId, discordId, endsAt }) => [at, actor, action, subject, accountId, discordId, endsAt]);
const line = (at: number, action: string, subject: string) => [at, 'acc-admin', action, subject, null, null, null];
const waiting = async () => (await reviewCatalog(db, BY, NOW)).waiting.map(({ found }) => found.key);
const declined = async () => (await reviewCatalog(db, BY, NOW)).declined.map(({ found }) => found.key);
const characterOf = async (key: string) => (await readCatalog(db)).catalog.character(key as never);
const renamed = (ja: string) => {
  const entry = CATALOG_BASE.find(({ key }) => key === FURINA.key) as CatalogEntry;
  return { ...entry, name: { ...entry.name, ja } } as CatalogEntry;
};

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  for (const table of ['catalog_entries', 'catalog_state', 'admin_log']) await db.prepare(`DELETE FROM ${table}`).run();
});

describe('一覧', () => {
  test('まだ見に行っていない：空。取得元は、遅れている', async () => {
    const { fiveStars: _fiveStars, ...review } = await reviewCatalog(db, BY, NOW);
    expect(review).toStrictEqual({ waiting: [], waitingTotal: 0, declined: [], declinedTotal: 0, approved: [], approvedTotal: 0, source: { checkedAt: null, late: true, failure: null, failedAt: null, missing: [], unreadable: [] } });
  });

  test('新しいものと、変わったもの（今の中身と、並べて）。見つけた順', async () => {
    await lookAt(NOW, NEW_CHARACTER);
    await lookAt(NOW + 1, NEW_CHARACTER, renamed('別の名前'));
    const { waiting: list, waitingTotal, source } = await reviewCatalog(db, BY, NOW + 2);
    expect(list).toStrictEqual([
      { foundAt: NOW, found: NEW_CHARACTER, current: null },
      { foundAt: NOW + 1, found: expect.objectContaining({ name: { ja: '別の名前', en: 'Furina' } }), current: CATALOG_BASE.find(({ key }) => key === FURINA.key) },
    ]);
    expect(list[1]?.found).not.toHaveProperty('cost');
    expect([waitingTotal, source.checkedAt, source.late]).toStrictEqual([2, NOW + 1, false]);
  });

  test('承認したもの：種類ごとに、番号の大きい順。分けを直した、はじめの表のものも。待っている中身があっても、載る', async () => {
    const entries = [{ ...NEW_CHARACTER, cost: 'limited5' }, { ...(CATALOG_BASE.find(({ key }) => key === FURINA.key) as CatalogEntry), cost: 'other' }, { ...NEW_WEAPON, cost: 'other' }];
    for (const entry of entries) await db.prepare(`INSERT INTO catalog_entries (kind, key, entry) VALUES (?, ?, ?)`).bind(entry.kind, entry.key, JSON.stringify(entry)).run();
    await lookAt(NOW, NEW_CHARACTER, NEW_WEAPON, renamed('別の名前'));
    const { approved, approvedTotal, waitingTotal } = await reviewCatalog(db, BY, NOW);
    expect(approved).toStrictEqual([entries[2], entries[0], entries[1]]);
    expect([approvedTotal, waitingTotal]).toStrictEqual([3, 1]);
  });

  test('分けを選べるもの：表にある、★5 の、キャラと武器の全部。承認したものも、直した分けで載る。待っているものは、載らない', async () => {
    const inTable = async () => (await reviewCatalog(db, BY, NOW)).fiveStars;
    const base = (['character', 'weapon'] as const).flatMap((kind) => CATALOG_BASE.filter((entry) => entry.kind === kind && entry.rarity === 5));
    expect(await inTable()).toStrictEqual(base);
    await lookAt(NOW, NEW_CHARACTER, NEW_WEAPON, NEW_SET);
    expect(await inTable()).toStrictEqual(base);
    await approveFound(db, BY, CHARACTER, NOW, 'standard5', NOW);
    await approveFound(db, BY, WEAPON, NOW, null, NOW);
    await approveFound(db, BY, SET, NOW, null, NOW);
    await setCost(db, BY, FURINA, 'other', NOW);
    const after = await inTable();
    expect(after).toHaveLength(base.length + 1);
    expect(after.filter((entry) => !base.includes(entry) && !base.some((one) => JSON.stringify(one) === JSON.stringify(entry)))).toMatchObject([{ key: FURINA.key, cost: 'other' }, { key: CHARACTER.key, cost: 'standard5' }]);
  });

  test('取得元の様子：落ちた訳・落ち始めた時刻・消えたもの・読めなかったもの。長く見終えていなければ、遅れている', async () => {
    const data = fakeData(NEW_WEAPON);
    delete data.avatars[FURINA.key];
    delete data.weapons[WEAPON.key]?.['Rarity'];
    await look(db, fakeSource(data).get, NOW);
    await look(db, fakeSource(data, { locs: () => new Response(null, { status: 500 }) }).get, NOW + 1);
    expect((await reviewCatalog(db, BY, NOW + CATALOG_LATE_MS)).source).toStrictEqual({ checkedAt: NOW, late: false, failure: 'unreachable', failedAt: NOW + 1, missing: ['character:10000089'], unreadable: ['weapon:11999'] });
    expect((await reviewCatalog(db, BY, NOW + CATALOG_LATE_MS + 1)).source.late).toBe(true);
  });

  test('見に行っているあいだに承認されて、同じ中身が残っても、見せない。次に見に行くと、外れる', async () => {
    await lookAt(NOW, NEW_WEAPON);
    await db.prepare(`UPDATE catalog_entries SET entry = ?`).bind(JSON.stringify({ ...NEW_WEAPON, cost: 'other' })).run();
    expect(await waiting()).toStrictEqual([]);
    await lookAt(NOW + 1, NEW_WEAPON);
    expect(await db.prepare(`SELECT found FROM catalog_entries`).first()).toStrictEqual({ found: null });
  });
});

describe('承認する', () => {
  test('表に載り、確認待ちから外れ、表の版が変わる。選んだ分けで、金数が数えられる。履歴に、1行', async () => {
    await lookAt(NOW, NEW_CHARACTER);
    const before = await approvedCatalog(db);
    expect(await approveFound(db, BY, CHARACTER, NOW, 'limited5', NOW + 5)).toBe(true);
    const after = await approvedCatalog(db);
    expect(after.entries).toStrictEqual([{ ...NEW_CHARACTER, cost: 'limited5' }]);
    expect(after.version).not.toBe(before.version);
    expect((await readCatalog(db)).catalog.costs.character(NEW_CHARACTER.key as never)).toBe('limited5');
    expect(await waiting()).toStrictEqual([]);
    expect(await logged()).toStrictEqual([line(NOW + 5, 'catalog-approve', 'character:10000999:limited5')]);
  });

  test('2度めは、false。同時に来ても、通るのは1つで、履歴も1行', async () => {
    await lookAt(NOW, NEW_CHARACTER);
    const got = await Promise.all((['limited5', 'standard5', 'limited5'] as const).map((cost, i) => approveFound(db, BY, CHARACTER, NOW, cost, NOW + 1 + i)));
    expect(got.filter((one) => one === true)).toHaveLength(1);
    expect(await approveFound(db, BY, CHARACTER, NOW, 'other', NOW + 9)).toBe(false);
    expect(await logged()).toHaveLength(1);
    expect((await approvedCatalog(db)).entries).toHaveLength(1);
  });

  test('見たあとに、中身が変わっていたら、何も変えずに false。無いものも', async () => {
    await lookAt(NOW, NEW_WEAPON);
    await lookAt(NOW + 1, { ...NEW_WEAPON, name: { ja: '直した名前', en: 'Test Sword' } } as CatalogFacts);
    expect(await approveFound(db, BY, WEAPON, NOW, null, NOW + 2)).toBe(false);
    for (const item of [CHARACTER, { kind: 'artifactSet', key: '11999' }, FURINA] as const) expect(await approveFound(db, BY, item, NOW + 1, 'other', NOW + 2)).toBe(false);
    expect([await logged(), (await approvedCatalog(db)).entries]).toStrictEqual([[], []]);
    expect(await approveFound(db, BY, WEAPON, NOW + 1, null, NOW + 3)).toBe(true);
    expect((await approvedCatalog(db)).entries).toMatchObject([{ name: { ja: '直した名前' }, cost: 'other' }]);
  });

  test('見たあとに、★5 に変わっていたら、分けの選び方でなく、見直しを求める（false）。★5 の武器も、分けが要る', async () => {
    await lookAt(NOW, NEW_WEAPON);
    await lookAt(NOW + 1, { ...NEW_WEAPON, rarity: 5 } as CatalogFacts);
    expect(await approveFound(db, BY, WEAPON, NOW, null, NOW + 2)).toBe(false);
    expect(await approveFound(db, BY, WEAPON, NOW + 1, null, NOW + 2)).toBe('cost');
    expect(await approveFound(db, BY, WEAPON, NOW + 1, 'standard5', NOW + 2)).toBe(true);
    expect((await readCatalog(db)).catalog.costs.weapon(NEW_WEAPON.key as never)).toBe('standard5');
  });

  test('断ったものを承認したら、断ったことは、残らない', async () => {
    await lookAt(NOW, NEW_WEAPON);
    await declineFound(db, BY, WEAPON, NOW, NOW + 1);
    expect(await approveFound(db, BY, WEAPON, NOW, null, NOW + 2)).toBe(true);
    expect(await db.prepare(`SELECT found, found_at, declined_at FROM catalog_entries`).first()).toStrictEqual({ found: null, found_at: null, declined_at: null });
  });

  test('★5 の、キャラと武器は、分けを選ぶまで、承認できない。ほかは、分けを選べない。どちらも、何も変えない', async () => {
    await lookAt(NOW, NEW_CHARACTER, NEW_WEAPON, NEW_SET);
    expect(await approveFound(db, BY, CHARACTER, NOW, null, NOW + 1)).toBe('cost');
    expect(await approveFound(db, BY, WEAPON, NOW, 'limited5', NOW + 1)).toBe('cost');
    expect(await approveFound(db, BY, SET, NOW, 'other', NOW + 1)).toBe('cost');
    expect([await logged(), await waiting()]).toStrictEqual([[], ['15999', '10000999', '11999']]);
    expect([await approveFound(db, BY, WEAPON, NOW, null, NOW + 2), await approveFound(db, BY, SET, NOW, null, NOW + 2)]).toStrictEqual([true, true]);
    expect((await approvedCatalog(db)).entries).toStrictEqual([NEW_SET, { ...NEW_WEAPON, cost: 'other' }]);
    expect((await logged()).map(([, , , subject]) => subject)).toStrictEqual(['artifactSet:15999', 'weapon:11999']);
  });

  test('変わった名前を承認すると、はじめの表のものも、新しい中身になる', async () => {
    await lookAt(NOW, renamed('別の名前'));
    expect(await approveFound(db, BY, FURINA, NOW, 'limited5', NOW + 1)).toBe(true);
    expect((await characterOf(FURINA.key))?.name.ja).toBe('別の名前');
  });
});

describe('断る', () => {
  test('確認待ちから、断ったものへ。2度めは false。あとから、承認できる', async () => {
    await lookAt(NOW, NEW_WEAPON);
    expect(await declineFound(db, BY, WEAPON, NOW, NOW + 1)).toBe(true);
    expect([await waiting(), await declined()]).toStrictEqual([[], ['11999']]);
    expect(await declineFound(db, BY, WEAPON, NOW, NOW + 2)).toBe(false);
    expect((await approvedCatalog(db)).entries).toStrictEqual([]);
    expect(await approveFound(db, BY, WEAPON, NOW, null, NOW + 3)).toBe(true);
    expect([await declined(), (await approvedCatalog(db)).entries.length]).toStrictEqual([[], 1]);
    expect(await logged()).toStrictEqual([line(NOW + 3, 'catalog-approve', 'weapon:11999'), line(NOW + 1, 'catalog-decline', 'weapon:11999')]);
  });

  test('変わった名前を断ると、前の中身のまま。見たあとに変わっていたら、false', async () => {
    await lookAt(NOW, renamed('別の名前'));
    await lookAt(NOW + 1, renamed('もっと別の名前'));
    expect(await declineFound(db, BY, FURINA, NOW, NOW + 2)).toBe(false);
    expect(await declineFound(db, BY, FURINA, NOW + 1, NOW + 2)).toBe(true);
    expect((await characterOf(FURINA.key))?.name.ja).toBe('フリーナ');
    expect(await logged()).toHaveLength(1);
  });
});

describe('外す（承認の取り消し）', () => {
  test('はじめの表に無いもの：表から消えて、確認待ちに戻る。版も、もとに戻る。もう1度承認すれば、前と同じに出る', async () => {
    const before = (await approvedCatalog(db)).version;
    await lookAt(NOW, NEW_CHARACTER);
    await approveFound(db, BY, CHARACTER, NOW, 'limited5', NOW + 1);
    const approved = await approvedCatalog(db);
    expect(await withdrawEntry(db, BY, CHARACTER, NOW + 2)).toBe(true);
    expect(await characterOf(CHARACTER.key)).toBeNull();
    expect((await approvedCatalog(db)).version).toBe(before);
    expect((await reviewCatalog(db, BY, NOW)).waiting).toStrictEqual([{ foundAt: NOW + 2, found: NEW_CHARACTER, current: null }]);
    expect(await withdrawEntry(db, BY, CHARACTER, NOW + 3)).toBe(false);
    // 次に見に行っても、確認待ちのまま（勝手に、載らない）。
    await lookAt(NOW + 4, NEW_CHARACTER);
    expect(await waiting()).toStrictEqual(['10000999']);
    expect(await approveFound(db, BY, CHARACTER, NOW + 2, 'limited5', NOW + 5)).toBe(true);
    expect(await approvedCatalog(db)).toStrictEqual(approved);
    expect((await logged()).map(([, , action]) => action)).toStrictEqual(['catalog-approve', 'catalog-withdraw', 'catalog-approve']);
  });

  test('はじめの表にあるもの：はじめの表の中身に戻る。はじめの表のままのもの・無いものは、false', async () => {
    expect([await withdrawEntry(db, BY, FURINA, NOW), await withdrawEntry(db, BY, CHARACTER, NOW)]).toStrictEqual([false, false]);
    await setCost(db, BY, FURINA, 'standard5', NOW + 1);
    expect(await withdrawEntry(db, BY, FURINA, NOW + 2)).toBe(true);
    expect((await characterOf(FURINA.key))?.cost).toBe('limited5');
    expect(await waiting()).toStrictEqual([]);
    await lookAt(NOW + 3);
    expect((await db.prepare(`SELECT key FROM catalog_entries`).all()).results).toStrictEqual([]);
  });

  test('もっと新しい中身が待っていれば（断ってあっても）、それが、確認待ちに出る', async () => {
    await lookAt(NOW, NEW_WEAPON);
    await approveFound(db, BY, WEAPON, NOW, null, NOW + 1);
    const changed = { ...NEW_WEAPON, name: { ja: '直した名前', en: 'Test Sword' } } as CatalogFacts;
    await lookAt(NOW + 2, changed);
    await declineFound(db, BY, WEAPON, NOW + 2, NOW + 3);
    expect(await withdrawEntry(db, BY, WEAPON, NOW + 4)).toBe(true);
    expect((await reviewCatalog(db, BY, NOW)).waiting).toStrictEqual([{ foundAt: NOW + 2, found: changed, current: null }]);
  });
});

describe('金数の分けを直す', () => {
  test('はじめの表のものも、承認したものも。もう、その分けなら、何も変えずに true（履歴に、入らない）', async () => {
    await lookAt(NOW, NEW_CHARACTER);
    await approveFound(db, BY, CHARACTER, NOW, 'limited5', NOW);
    const before = (await approvedCatalog(db)).version;
    for (const item of [FURINA, CHARACTER]) {
      expect(await setCost(db, BY, item, 'limited5', NOW + 1)).toBe(true);
      expect((await approvedCatalog(db)).entries).toHaveLength(item === FURINA ? 1 : 2);
      expect(await setCost(db, BY, item, 'standard5', NOW + 2)).toBe(true);
      expect((await characterOf(item.key))?.cost).toBe('standard5');
    }
    expect((await approvedCatalog(db)).version).not.toBe(before);
    expect((await logged()).slice(0, 2)).toStrictEqual([line(NOW + 2, 'catalog-cost', 'character:10000999:standard5'), line(NOW + 2, 'catalog-cost', 'character:10000089:standard5')]);
    expect(await logged()).toHaveLength(3);
  });

  test('待っている中身（変わった名前）は、分けを直しても、待ったまま', async () => {
    await lookAt(NOW, renamed('別の名前'));
    expect(await setCost(db, BY, FURINA, 'standard5', NOW + 1)).toBe(true);
    expect(await waiting()).toStrictEqual([FURINA.key]);
    expect(await characterOf(FURINA.key)).toMatchObject({ name: { ja: 'フリーナ' }, cost: 'standard5' });
  });

  test('表に無いもの・確認待ちのものは、false。★4 とセットは、分けを選べない。どれも、何も変えない', async () => {
    await lookAt(NOW, NEW_CHARACTER);
    expect(await setCost(db, BY, CHARACTER, 'limited5', NOW)).toBe(false);
    expect(await setCost(db, BY, WEAPON, 'limited5', NOW)).toBe(false);
    expect(await setCost(db, BY, { kind: 'character', key: '10000006' }, 'limited5', NOW)).toBe('cost');
    expect(await setCost(db, BY, { kind: 'artifactSet', key: '15001' }, 'other', NOW)).toBe('cost');
    expect([await logged(), (await approvedCatalog(db)).entries]).toStrictEqual([[], []]);
  });

  test('直しているあいだに、ほかの操作が、先に変えたら、false（上書きしない。履歴にも、入らない）', async () => {
    const racing: SharedDb = {
      prepare: (sql) => db.prepare(sql),
      batch: async (statements) => {
        await setCost(db, BY, FURINA, 'other', NOW);
        return db.batch(statements);
      },
    };
    expect(await setCost(racing, BY, FURINA, 'standard5', NOW + 1)).toBe(false);
    expect((await characterOf(FURINA.key))?.cost).toBe('other');
    expect(await logged()).toHaveLength(1);
  });
});

test('どの操作も、履歴と、表の変更が、1つの取引：途中で落ちれば、どちらも、変わらない', async () => {
  await lookAt(NOW, NEW_CHARACTER, NEW_WEAPON);
  await approveFound(db, BY, WEAPON, NOW, null, NOW);
  const before = [await logged(), await approvedCatalog(db), await waiting()];
  const broken: SharedDb = { prepare: (sql) => db.prepare(sql), batch: (statements) => db.batch([...statements, db.prepare(`INSERT INTO no_such_table VALUES (1)`)]) };
  await expect(approveFound(broken, BY, CHARACTER, NOW, 'limited5', NOW)).rejects.toThrow();
  await expect(declineFound(broken, BY, CHARACTER, NOW, NOW)).rejects.toThrow();
  await expect(withdrawEntry(broken, BY, WEAPON, NOW)).rejects.toThrow();
  await expect(setCost(broken, BY, FURINA, 'standard5', NOW)).rejects.toThrow();
  expect([await logged(), await approvedCatalog(db), await waiting()]).toStrictEqual(before);
});

test('表の行は、どれも、形のとおりに置かれる（読み直すと、同じ）', async () => {
  await lookAt(NOW, NEW_CHARACTER, NEW_WEAPON, NEW_SET);
  await approveFound(db, BY, CHARACTER, NOW, 'limited5', NOW);
  await approveFound(db, BY, SET, NOW, null, NOW);
  const { results } = await db.prepare(`SELECT entry FROM catalog_entries WHERE entry IS NOT NULL`).all<{ entry: string }>();
  for (const { entry } of results) expect(catalogEntrySchema.parse(JSON.parse(entry))).toStrictEqual(JSON.parse(entry));
  expect(results).toHaveLength(2);
});
