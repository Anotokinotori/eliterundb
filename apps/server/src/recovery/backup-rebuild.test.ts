import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { migrate, MIGRATIONS, SHARED_TABLES, type SharedDb } from '../shared/db.ts';
import { pack, PART_CHARS, readShared } from './backup-format.ts';
import { backupOf, emptyShared, forgetBackups, placeBackup, rebuild } from './fake-backups.ts';
import { snapshot } from './fake-cuts.ts';

// 週ごとの写し（DK-0084）の通し：共有のデータに行を入れる → 入れ物が写す → 共有のデータの表を、全部消す → 入れ物に残ったものだけから、
// 組み直す → 前と、入れる表の全部の行と列・表の作りが同じ。共有のデータも、入れ物も、試験の実行環境の、本物。
// 前の版の写しだけは、入れ物が取らない（いつも、今の版に直してから取る）ので、その版の共有のデータを読んだものを、入れ物の表へ、じかに置く。
// 組み直し方（fake-backups.ts の `rebuild`）は、試験のためのもの（本番で戻す道は、まだ無い）。

const db: SharedDb = env.DB;
const NOW = 1_800_000_000_000;
/** 表を、何度も作り直す・大きい写しを扱う試験の、待ち時間の上限。 */
const HEAVY_MS = 30_000;
const store = () => env.BACKUPS.get(env.BACKUPS.idFromName('weekly'));

type Row = Record<string, string | number | null>;
async function fill(rows: Readonly<Record<string, readonly Row[]>>): Promise<void> {
  const statements = [db.prepare(`PRAGMA defer_foreign_keys = on`)];
  for (const [name, list] of Object.entries(rows)) {
    for (const row of list) statements.push(db.prepare(`INSERT INTO ${name} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).bind(...Object.values(row)));
  }
  await db.batch(statements);
}
/** 表ごとの行。写しに入れない表は、空になるので、別に見る。行の順は、問わない。 */
async function contents() {
  const all = (await snapshot(db)).map(([name, rows]) => [name, rows.map((row) => JSON.stringify(row)).sort()] as const);
  return { taken: Object.fromEntries(all.filter(([name]) => SHARED_TABLES[name] !== 'skip')), skipped: Object.fromEntries(all.filter(([name]) => SHARED_TABLES[name] === 'skip')) };
}
/** 表の作り（列・型・縛り・索引）。 */
const shape = async () => (await db.prepare(`SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE '\\_cf%' ESCAPE '\\' ORDER BY type, name`).all()).results;

/** 入れ物に残った写しを、一覧で、そろっていると見てから、共有のデータを全部消して、その写しだけから組み直す。 */
async function rebuilt(): Promise<void> {
  expect((await store().list(NOW)).map(({ takenAt, whole, usable }) => [takenAt, whole, usable])).toStrictEqual([[NOW, true, true]]);
  await emptyShared(db);
  expect((await snapshot(db)).length).toBe(0);
  expect(await rebuild(db, await backupOf(NOW))).toBe(MIGRATIONS.length);
}
/** 写して、全部消して、組み直す。表の作りは、前と同じ。 */
async function lost(): Promise<void> {
  const made = await shape();
  await store().visit(NOW, false);
  await rebuilt();
  expect(await shape()).toStrictEqual(made);
}

beforeEach(async () => {
  await forgetBackups();
  await emptyShared(db);
});

afterEach(async () => {
  vi.restoreAllMocks();
  // ほかの試験のために、表を作り直しておく（同じ実行環境の中では、表は、もう当たっていることになっている）。
  await emptyShared(db);
  await migrate(db);
});

const MAX = Number.MAX_SAFE_INTEGER;
/** 字の、危ない所：空・改行・引用符・逆斜線・NUL・UTF-16 の2つ組・行の区切りに使われる字・日本語。 */
const TEXTS = ['', 'a\nb\r\n', `'"\\`, 'x\u0000y', '🚀', '\u2028\u2029', '名前', 'null', '1'];

/** 全部の表に、行がある。NULL も、NULL でない値も、どの列にもある（NULL にできる列は）。 */
const FULL: Readonly<Record<string, readonly Row[]>> = {
  accounts: [
    { id: 'a1', discord_id: '1', created_at: 1, admitted_at: 2 },
    { id: 'a2', discord_id: '2', created_at: MAX, admitted_at: null },
    ...TEXTS.map((text, i) => ({ id: `t${i}${text}`, discord_id: `t${i}`, created_at: 0, admitted_at: null })),
  ],
  sessions: [{ token_hash: 'h1', account_id: 'a1', epoch: 'e', created_at: 1, expires_at: 2 }],
  applications: [{ account_id: 'a2', discord_name: '', applied_at: 3 }, ...TEXTS.map((text, i) => ({ account_id: `t${i}${text}`, discord_name: text, applied_at: i }))],
  admin_checks: [{ session: 'h1', challenge: null, challenge_expires_at: 1, checked_until: null }],
  invitations: [{ discord_id: '9', invited_at: 4 }],
  suspensions: [
    { discord_id: '1', suspended_at: 5, ends_at: null },
    { discord_id: '8', suspended_at: 5, ends_at: 6 },
  ],
  admin_log: [
    { id: 3, at: 7, actor: 'a1', action: 'suspend', account_id: null, discord_id: '8', ends_at: 6 },
    { id: 10, at: 7, actor: 'a1', action: 'grant', account_id: 'a1', discord_id: null, ends_at: null },
  ],
  withdrawals: [
    { account_id: 'a1', requested_at: 1, due_at: 2, erasing_at: null },
    { account_id: 'a2', requested_at: 1, due_at: 2, erasing_at: 3 },
  ],
};

describe('写しだけから、もとのとおりに組み直せる', () => {
  test('全部の表に、行がある（NULL・空の文字・区切りに使う字・大きい整数も）。写しに入れない表だけが、空になる', async () => {
    await migrate(db);
    // 表を足したら、ここにも行を足す。
    expect(['schema_versions', ...Object.keys(FULL)].sort()).toStrictEqual(Object.keys(SHARED_TABLES).sort());
    await fill(FULL);
    const before = await contents();
    for (const [name, rows] of Object.entries({ ...before.taken, ...before.skipped })) expect(rows.length, name).toBeGreaterThan(0);
    await lost();
    const after = await contents();
    expect(after.taken).toStrictEqual(before.taken);
    expect(after.skipped).toStrictEqual({ sessions: [], admin_checks: [] });
    // 次に入る履歴の番号も、続きから。
    await db.prepare(`INSERT INTO admin_log (at, actor, action) VALUES (8, 'a1', 'grant')`).run();
    expect(await db.prepare(`SELECT MAX(id) AS id FROM admin_log`).first()).toStrictEqual({ id: 11 });
  });

  test('空の共有のデータ（版だけがある）', async () => {
    await migrate(db);
    const before = await contents();
    await lost();
    expect(await contents()).toStrictEqual(before);
    expect(before.taken['schema_versions']).toHaveLength(MIGRATIONS.length);
  });

  test(
    '小分けの境目をまたぐ：行がたくさん・1つの行が、小分け1つより長い（UTF-16 の2つ組が、境目に来ても）',
    async () => {
      await migrate(db);
      for (const long of [`${'🚀'.repeat(PART_CHARS / 2)}x`, `y${'🚀'.repeat(PART_CHARS / 2)}`, 'z'.repeat(1_900_000)]) {
        await db.prepare(`DELETE FROM accounts`).run();
        await forgetBackups();
        // 1つの文に、行をまとめる（6,000 行）。
        await db.prepare(`WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 6000) INSERT INTO accounts SELECT printf('acc-%06d-%s', i, hex(zeroblob(64))), printf('%d', i), i, CASE WHEN i % 2 THEN i END FROM n`).run();
        await db.prepare(`INSERT INTO applications VALUES ('acc-000001-' || hex(zeroblob(64)), ?, 1)`).bind(long).run();
        const before = await contents();
        await lost();
        const parts = await runInDurableObject(store(), (_instance, state) => state.storage.sql.exec<{ n: number; most: number }>(`SELECT count(*) AS n, max(length(body)) AS most FROM parts`).one());
        expect(parts.n).toBeGreaterThan(Object.keys(before.taken).length + 1);
        expect(parts.most).toBeLessThanOrEqual(PART_CHARS);
        // 大きいので、違いを書き出さずに、比べる。
        expect(JSON.stringify(await contents()) === JSON.stringify(before)).toBe(true);
      }
    },
    HEAVY_MS,
  );

  test('前の版の写しも、いまの版まで直せる（どの版でも）。取ったときにあった行は、残る。表の作りは、はじめから今の版で作ったものと、同じ', async () => {
    await migrate(db);
    const made = await shape();
    const LATER = { applications: 2, admin_checks: 3, invitations: 3, suspensions: 4, admin_log: 4, withdrawals: 5 } as Readonly<Record<string, number>>;
    for (let version = 1; version <= MIGRATIONS.length; version++) {
      await emptyShared(db);
      await migrate(db, MIGRATIONS.slice(0, version));
      await fill(Object.fromEntries(Object.entries(FULL).filter(([name]) => (LATER[name] ?? 1) <= version)));
      const before = await contents();
      await forgetBackups();
      await placeBackup(NOW, await pack(await readShared(db)));
      expect((await backupOf(NOW)).version).toBe(version);
      await rebuilt();
      expect(await shape(), `版 ${version}`).toStrictEqual(made);
      const after = await contents();
      for (const [name, rows] of Object.entries(before.taken)) {
        if (name !== 'schema_versions') expect(after.taken[name], `版 ${version} ${name}`).toStrictEqual(rows);
      }
      expect(after.taken['schema_versions']).toHaveLength(MIGRATIONS.length);
    }
  }, HEAVY_MS);
});
