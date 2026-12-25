import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { WITHDRAW_WAIT_MS } from '../account/withdrawal.ts';
import { migrate, MIGRATIONS, shared, SHARED_COLUMNS, SHARED_TABLES, type SharedDb } from '../shared/db.ts';
import { pack, PART_CHARS, readShared, type SharedCopy } from './backup-format.ts';
import { BACKUP_USABLE_MS, type RestoreOrder } from './backups.ts';
import { backupOf, emptyShared, forgetBackups, placeBackup } from './fake-backups.ts';
import { forgetCuts, snapshot } from './fake-cuts.ts';
import { rebuildFrom } from './rebuild.ts';

// 週ごとの写し（DK-0084）の通し：共有のデータに行を入れる → 入れ物が写す → 共有のデータの表を、全部消す → 入れ物に残ったものだけから、
// 組み直す（rebuild.ts。DK-0091）→ 前と、入れる表の全部の行と列・表の作りが同じ。共有のデータも、入れ物も、試験の実行環境の、本物。
// 前の版の写しだけは、入れ物が取らない（いつも、今の版に直してから取る）ので、その版の共有のデータを読んだものを、入れ物の表へ、じかに置く。
// 同じ取引で当て直す記録は、ここでは、空（当て直しの中身は、reapply.test.ts と restore.test.ts）。

const db: SharedDb = env.DB;
const NOW = 1_800_000_000_000;
/** 表を、何度も作り直す・大きい写しを扱う試験の、待ち時間の上限。 */
const HEAVY_MS = 30_000;
const store = () => env.BACKUPS.get(env.BACKUPS.idFromName('weekly'));
/** 戻した時刻。 */
const AT = NOW + 5;
const ORDER: RestoreOrder = { cuts: [], restores: [], openAt: null, by: 'acc-admin', at: AT, pulseAt: null };

type Row = Record<string, string | number | null>;
async function fill(rows: Readonly<Record<string, readonly Row[]>>): Promise<void> {
  const statements = [db.prepare(`PRAGMA defer_foreign_keys = on`)];
  for (const [name, list] of Object.entries(rows)) {
    for (const row of list) statements.push(db.prepare(`INSERT INTO ${name} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).bind(...Object.values(row)));
  }
  await db.batch(statements);
}
/** 一覧の印の値（でたらめな 32 字）は、いつも違うので、形だけを見る。 */
const MARK = 'でたらめな値';
const shapeOnly = (name: string, row: Record<string, unknown>) => (name === 'shown_mark' && /^[0-9A-F]{32}$/.test(String(row['mark'])) ? { ...row, mark: MARK } : row);
/** 表ごとの行。写しに入れない表は、空になるので、別に見る。行の順は、問わない。 */
async function contents() {
  const all = (await snapshot(db)).map(([name, rows]) => [name, rows.map((row) => JSON.stringify(shapeOnly(name, row))).sort()] as const);
  return { taken: Object.fromEntries(all.filter(([name]) => SHARED_TABLES[name] !== 'skip')), skipped: Object.fromEntries(all.filter(([name]) => SHARED_TABLES[name] === 'skip')) };
}
/** あとの版で、表の終わりに足した列。前の版の写しには無く、直したあとは、NULL。 */
const grown = (row: Row, column: string): Row => Object.fromEntries([...Object.entries(row).filter(([name]) => name !== column), [column, row[column] ?? null]]);
/** 組み直すと、中身のほかに、変わるもの：消し始めていない予約の、消す時刻（今から7日あとまで、ずれる）と、操作の履歴の1行と、記録の申請（戻す前の写しが無ければ、空）。 */
function settled(taken: Readonly<Record<string, readonly string[]>>, log = true): Record<string, string[]> {
  const rows = (name: string) => (taken[name] ?? []).map((row) => JSON.parse(row) as Row);
  const next = Math.max(0, ...rows('admin_log').map((row) => Number(row['id']))) + 1;
  const restored = { id: next, at: AT, actor: 'acc-admin', action: 'recovery-restore', account_id: null, discord_id: null, ends_at: null, subject: null };
  // 版 18 が、読んで載せた記録の、載せたときの走者を、出した人（席 0）から埋める。
  const placedAs = (row: Row): Row => ('placed_as' in row || (row['source'] ?? null) === null ? row : { ...row, placed_as: rows('record_runners').find((one) => one['record_id'] === row['id'] && one['seat'] === 0)?.['runner_id'] ?? null });
  const changed: Record<string, Row[]> = {
    accounts: rows('accounts').map((row) => grown(grown(row, 'reserved_at'), 'renumbered_at')),
    record_requests: [],
    withdrawals: rows('withdrawals').map((row) => (row['erasing_at'] === null ? { ...row, due_at: Math.max(Number(row['due_at']), AT + WITHDRAW_WAIT_MS) } : row)),
    admin_log: [...rows('admin_log').map((row) => grown(row, 'subject')), ...(log ? [restored] : [])],
    records: rows('records').map(placedAs).map((row) => ['returned_at', 'shown_at', 'source', 'placed_as'].reduce(grown, row)),
    runners: rows('runners').map((row) => ['sent_on', 'renamed_at', 'named_on', 'named', 'linked_to', 'linked_at'].reduce(grown, row)),
  };
  return { ...Object.fromEntries(Object.entries(taken).map(([name, all]) => [name, [...all]])), ...Object.fromEntries(Object.entries(changed).map(([name, all]) => [name, all.map((row) => JSON.stringify(row)).sort()])) };
}
/** 表の作り（列・型・縛り・索引）。 */
const shape = async () => (await db.prepare(`SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE '\\_cf%' ESCAPE '\\' ORDER BY type, name`).all()).results;

/** 入れ物に残った写しを、一覧で、使えると見てから、共有のデータを全部消して、その写しだけから組み直す。 */
async function rebuilt(): Promise<void> {
  expect((await store().list(NOW)).map(({ takenAt, whole, usable }) => [takenAt, whole, usable])).toStrictEqual([[NOW, true, true]]);
  await emptyShared(db);
  expect((await snapshot(db)).length).toBe(0);
  await shared.check(env);
  expect(await store().restoreFrom(NOW, ORDER, NOW)).toMatchObject({ restored: { takenAt: NOW, at: AT, leftOut: [], peopleFrom: null, applied: { records: 0, returned: null, requests: null } } });
  expect(await shared.check(env)).toBe(MIGRATIONS.length);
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
  await forgetCuts();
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
    { id: 'a1', discord_id: '1', created_at: 1, admitted_at: 2, reserved_at: null, renumbered_at: 4 },
    { id: 'a2', discord_id: '2', created_at: MAX, admitted_at: null, reserved_at: 3, renumbered_at: null },
    ...TEXTS.map((text, i) => ({ id: `t${i}${text}`, discord_id: `t${i}`, created_at: 0, admitted_at: null, reserved_at: null, renumbered_at: null })),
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
    { id: 3, at: 7, actor: 'a1', action: 'suspend', account_id: null, discord_id: '8', ends_at: 6, subject: null },
    { id: 10, at: 7, actor: 'a1', action: 'grant', account_id: 'a1', discord_id: null, ends_at: null, subject: 'weapon:1' },
  ],
  withdrawals: [
    { account_id: 'a1', requested_at: 1, due_at: 2, erasing_at: null },
    { account_id: 'a2', requested_at: 1, due_at: 2, erasing_at: 3 },
  ],
  pulse: [{ id: 1, at: 1, back_to: null, back_at: null }],
  catalog_entries: [
    { kind: 'character', key: '1', entry: '{"name":"名前"}', found: null, found_at: null, declined_at: null },
    { kind: 'weapon', key: '1', entry: null, found: '{}', found_at: 1, declined_at: 2 },
  ],
  catalog_state: [{ id: 1, checked_at: 1, failure: null, failed_at: null, missing: '[]', unreadable: null }],
  enemy_kind_sets: [
    { id: 1, decided_at: 1, kinds: '{}' },
    { id: 2, decided_at: 2, kinds: '{"493":{"name":"名前","class":null,"proposed":"normal"}}' },
  ],
  runners: [
    { id: 'r1', account_id: 'a1', ja: '名前', romaji: 'Name', made_at: 1, added_on: '2026-12-24', added: 3, sent_on: '2026-12-25', renamed_at: 4, named_on: '2026-12-26', named: 2, linked_to: null, linked_at: null },
    { id: 'r2', account_id: null, ja: 'x', romaji: 'x', made_at: 1, added_on: null, added: 0, sent_on: null, renamed_at: null, named_on: null, named: null, linked_to: 'a1', linked_at: 5 },
  ],
  records: [
    { id: 'c1', core: '{"a":"\\n"}', extras: '{}', description: 'a\nb', link: 'https://example.com', board: 'solo', total_ms: 1, video: 'v', route_version: 'rv', hidden_at: 1, dropped_at: 2, due_at: 3, erasing_at: 4, narrowed_at: 5, revision: 6, published_at: 7, changed_at: 8, returned_at: 9, shown_at: 10, source: '{"site":"src"}', placed_as: 'r1' },
    { id: 'c2', core: '{}', extras: '{}', description: null, link: null, board: null, total_ms: 1, video: null, route_version: null, hidden_at: null, dropped_at: null, due_at: null, erasing_at: null, narrowed_at: null, revision: 1, published_at: 7, changed_at: 8, returned_at: null, shown_at: null, source: null, placed_as: null },
  ],
  daily_limit: [{ one: 1, since: 5 }],
  record_runners: [{ record_id: 'c1', seat: 0, runner_id: 'r1' }, { record_id: 'c2', seat: 0, runner_id: 'r2' }],
  record_requests: [
    { id: 'c1', fixes: 'c1', account_id: 'a1', sent_key: 'k1', core: '{}', extras: '{}', description: 'x', link: 'y', board: 'b', total_ms: 1, video: 'v', route_version: 'rv', route: '{}', bytes: 9, revision: 1, asked_at: 1, declined_at: 2, declined_for: 'video' },
    { id: 'c3', fixes: null, account_id: 'a1', sent_key: 'k2', core: '{}', extras: '{}', description: null, link: null, board: null, total_ms: 1, video: null, route_version: null, route: null, bytes: 9, revision: 1, asked_at: 1, declined_at: null, declined_for: null },
  ],
  public_route_ids: [
    { id: 'rt', runner_id: 'r1' },
    { id: 'gone', runner_id: null },
  ],
  public_routes: [{ id: 'rt', runner_id: 'r1', name: '名前', reuse: 1 }],
  public_route_versions: [{ id: 'rv', route_id: 'rt', stops: '[]', published_at: 1 }],
  site_stops: [{ name: 'site', stopped_at: 1 }, { name: 'old-name', stopped_at: 2 }],
  site_notices: [{ kind: 'accident', text: '名前', set_at: 1 }],
  src_state: [{ one: 1, seen_until: 5, position: 3 }],
};
/** 組み直したあとの、写しに入れない表。 */
const SKIPPED = { sessions: [], admin_checks: [], pulse: [JSON.stringify({ id: 1, at: AT, back_to: NOW, back_at: AT })], catalog_state: [], shown_mark: [JSON.stringify({ one: 1, mark: MARK })], site_notices: [] };

describe('写しだけから、もとのとおりに組み直せる', () => {
  test('全部の表に、行がある（NULL・空の文字・区切りに使う字・大きい整数も）。写しに入れない表は、空（印は、戻したことを持つ）', async () => {
    await migrate(db);
    // 表を足したら、ここにも行を足す（版の表と、一覧の印の表には、表の直しが、行を入れている）。
    expect(['schema_versions', 'shown_mark', ...Object.keys(FULL)].sort()).toStrictEqual(Object.keys(SHARED_TABLES).sort());
    await fill(FULL);
    const before = await contents();
    for (const [name, rows] of Object.entries({ ...before.taken, ...before.skipped })) expect(rows.length, name).toBeGreaterThan(0);
    await lost();
    const after = await contents();
    expect(after.taken).toStrictEqual(settled(before.taken));
    expect(after.skipped).toStrictEqual(SKIPPED);
    // 次に入る履歴の番号も、続きから（組み直したことの1行が、11）。
    await db.prepare(`INSERT INTO admin_log (at, actor, action) VALUES (8, 'a1', 'grant')`).run();
    expect(await db.prepare(`SELECT MAX(id) AS id FROM admin_log`).first()).toStrictEqual({ id: 12 });
  });

  test('空の共有のデータ（版だけがある）', async () => {
    await migrate(db);
    const before = await contents();
    await lost();
    expect(await contents()).toStrictEqual({ taken: settled(before.taken), skipped: SKIPPED });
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
        await db.prepare(`WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 6000) INSERT INTO accounts (id, discord_id, created_at, admitted_at) SELECT printf('acc-%06d-%s', i, hex(zeroblob(64))), printf('%d', i), i, CASE WHEN i % 2 THEN i END FROM n`).run();
        await db.prepare(`INSERT INTO applications VALUES ('acc-000001-' || hex(zeroblob(64)), ?, 1)`).bind(long).run();
        const before = await contents();
        await lost();
        const parts = await runInDurableObject(store(), (_instance, state) => state.storage.sql.exec<{ n: number; most: number }>(`SELECT count(*) AS n, max(length(body)) AS most FROM parts`).one());
        expect(parts.n).toBeGreaterThan(Object.keys(before.taken).length + 1);
        expect(parts.most).toBeLessThanOrEqual(PART_CHARS);
        // 大きいので、違いを書き出さずに、比べる。
        expect(JSON.stringify(await contents()) === JSON.stringify({ taken: settled(before.taken), skipped: SKIPPED })).toBe(true);
      }
    },
    HEAVY_MS,
  );

  test('前の版の写しも、いまの版まで直せる（どの版でも）。取ったときにあった行は、残る。表の作りは、はじめから今の版で作ったものと、同じ', async () => {
    await migrate(db);
    const made = await shape();
    const RECORDS = { runners: 9, records: 9, record_runners: 9, record_requests: 9, public_route_ids: 9, public_routes: 9, public_route_versions: 9 };
    const LATER = { ...RECORDS, applications: 2, admin_checks: 3, invitations: 3, suspensions: 4, admin_log: 4, withdrawals: 5, pulse: 6, catalog_entries: 7, catalog_state: 7, enemy_kind_sets: 8, daily_limit: 13, site_stops: 16, site_notices: 16, src_state: 17 } as Readonly<Record<string, number>>;
    for (let version = 1; version <= MIGRATIONS.length; version++) {
      await emptyShared(db);
      await migrate(db, MIGRATIONS.slice(0, version));
      // その版に、まだ無い表と、列は、入れない。
      const columns = (name: string, row: Row): Row => Object.fromEntries(Object.entries(row).filter(([column]) => (SHARED_COLUMNS[name]?.[column] ?? 1) <= version));
      await fill(Object.fromEntries(Object.entries(FULL).flatMap(([name, rows]) => ((LATER[name] ?? 1) <= version ? [[name, rows.map((row) => columns(name, row))]] : []))));
      const before = await contents();
      await forgetBackups();
      await placeBackup(NOW, await pack(await readShared(db)));
      expect((await backupOf(NOW)).version).toBe(version);
      await rebuilt();
      expect(await shape(), `版 ${version}`).toStrictEqual(made);
      const after = await contents();
      for (const [name, rows] of Object.entries(settled(before.taken))) {
        if (name !== 'schema_versions') expect(after.taken[name], `版 ${version} ${name}`).toStrictEqual(rows);
      }
      expect(after.skipped).toStrictEqual(SKIPPED);
      expect(after.taken['schema_versions']).toHaveLength(MIGRATIONS.length);
    }
  }, HEAVY_MS);
});

/** 今の共有のデータの、全部（中身と、表の作り）。 */
const everything = async () => JSON.stringify([await snapshot(db), await shape()]);
/** `FULL` を入れて、写しを取り、そのあとの変わりを、入れる。 */
async function taken(): Promise<Awaited<ReturnType<typeof contents>>> {
  await migrate(db);
  await fill(FULL);
  const before = await contents();
  await store().visit(NOW, false);
  return before;
}

describe('戻す先の、今の姿に、頼らない（DK-0091）', () => {
  test.each([
    ['行が増えた・減った・変わった', [`DELETE FROM accounts WHERE id = 'a1'`, `INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('later', 'later', 9, 9)`, `UPDATE suspensions SET ends_at = 7`]],
    ['表が足りない', [`DROP TABLE withdrawals`, `DROP TABLE invitations`]],
    ['知らない表が余る（ほかの表を指すものも・名前に、括る字があるものも）', [`CREATE TABLE extra (id TEXT PRIMARY KEY REFERENCES accounts (id)) STRICT`, `INSERT INTO extra VALUES ('a1')`, `CREATE TABLE "odd ""name" (id INTEGER)`]],
    ['列が足された・名前が替わった・消えた', [`ALTER TABLE invitations ADD COLUMN note TEXT NOT NULL DEFAULT 'x'`, `ALTER TABLE accounts RENAME COLUMN admitted_at TO let_in`, `ALTER TABLE admin_log DROP COLUMN ends_at`]],
    ['索引が無い', [`DROP INDEX sessions_account`]],
    ['表の版が、先へ進んでいる', [`INSERT INTO schema_versions VALUES (99)`]],
  ])('%s：写しのとおりになり、表の作りも、はじめから作ったものと同じ', async (_name, changes) => {
    const before = await taken();
    const made = await shape();
    for (const change of changes) await db.prepare(change).run();
    expect(await store().restoreFrom(NOW, { ...ORDER, pulseAt: 1 }, NOW)).toMatchObject({ restored: { leftOut: [] } });
    expect(await contents()).toStrictEqual({ taken: settled(before.taken), skipped: SKIPPED });
    expect(await shape()).toStrictEqual(made);
  });

  test('ほかの表を指す表が、指される表より、先に作ってあっても、戻る（消す順に、頼らない）', async () => {
    const before = await taken();
    await emptyShared(db);
    await db.prepare(`CREATE TABLE early (id TEXT PRIMARY KEY REFERENCES accounts (id)) STRICT`).run();
    await migrate(db);
    await fill({ ...FULL, early: [{ id: 'a1' }] });
    expect(await store().restoreFrom(NOW, { ...ORDER, pulseAt: 1 }, NOW)).toMatchObject({ restored: { leftOut: [] } });
    expect(await contents()).toStrictEqual({ taken: settled(before.taken), skipped: SKIPPED });
  });
});

describe('戻さないとき・落ちたとき', () => {
  test('写しが無い・壊れている・古い・形が違う・この版より新しい版：何も変えずに、訳を答える', async () => {
    await taken();
    await db.prepare(`DELETE FROM invitations`).run();
    const now = await everything();
    const whole = await backupOf(NOW);
    expect(await store().restoreFrom(NOW + 1, ORDER, NOW)).toStrictEqual({ refused: 'gone' });
    expect(await store().restoreFrom(NOW, ORDER, NOW + BACKUP_USABLE_MS)).toStrictEqual({ refused: 'unusable' });
    const swap = (name: string, rows: (row: Row) => Row): SharedCopy => ({ ...whole, tables: whole.tables.map((table) => (table.name === name ? { name, rows: table.rows.map((row) => rows(row as Row)) } : table)) });
    const bad: Readonly<Record<string, SharedCopy>> = {
      // 目次の1件と、その小分けを、そろえて消した形：SHA-256 は、どれも合う。
      '表が、まるごと無い': { ...whole, tables: whole.tables.filter(({ name }) => name !== 'suspensions') },
      '列が足りない': swap('suspensions', ({ ends_at: _gone, ...rest }) => rest),
      '列が余る': swap('invitations', (row) => ({ ...row, note: 'x' })),
      '列の名前が違う': swap('accounts', ({ admitted_at: at, ...rest }) => ({ ...rest, let_in: at ?? null })),
      '新しい版': { ...whole, version: MIGRATIONS.length + 1 },
    };
    for (const [name, copy] of Object.entries(bad)) {
      await forgetBackups();
      await placeBackup(NOW, await pack(copy));
      expect((await store().list(NOW)).map(({ whole: sound, usable }) => [sound, usable]), name).toStrictEqual([[true, false]]);
      expect(await store().restoreFrom(NOW, ORDER, NOW), name).toStrictEqual({ refused: 'unusable' });
    }
    await runInDurableObject(store(), (_instance, state) => void state.storage.sql.exec(`UPDATE parts SET body = body || ' ' WHERE seq = 0`));
    expect(await store().restoreFrom(NOW, ORDER, NOW)).toStrictEqual({ refused: 'unusable' });
    expect(await everything()).toBe(now);
  });

  test('写しに入れない表が、写しにあっても（前の版のコードが取った写し）、入れずに、戻る', async () => {
    const before = await taken();
    const whole = await backupOf(NOW);
    await forgetBackups();
    await placeBackup(NOW, await pack({ ...whole, tables: [...whole.tables, { name: 'shown_mark', rows: [{ one: 1, mark: 'old' }] }, { name: 'sessions', rows: [] }] }));
    expect((await store().list(NOW))[0]?.usable).toBe(true);
    expect(await store().restoreFrom(NOW, { ...ORDER, pulseAt: 1 }, NOW)).toMatchObject({ restored: { leftOut: [] } });
    expect(await contents()).toStrictEqual({ taken: settled(before.taken), skipped: SKIPPED });
  });

  test('このコードの知らない表が、写しにあれば、戻さずに、名前を答える。ほかの表は、戻る', async () => {
    const before = await taken();
    const whole = await backupOf(NOW);
    await forgetBackups();
    await placeBackup(NOW, await pack({ ...whole, tables: [...whole.tables, { name: 'unknown_to_code', rows: [{ id: 1 }] }] }));
    expect((await store().list(NOW))[0]?.usable).toBe(true);
    expect(await store().restoreFrom(NOW, { ...ORDER, pulseAt: 1 }, NOW)).toMatchObject({ restored: { leftOut: ['unknown_to_code'] } });
    expect((await contents()).taken).toStrictEqual(settled(before.taken));
  });

  test(
    'どの文が落ちても、何も変わらない（文を1つずつ、落ちる文に替える）。印が、始める前に読んだものと違うときも（ほかの復元が、先に済んだ）',
    async () => {
      await taken();
      const copy = await backupOf(NOW);
      await db.prepare(`DELETE FROM invitations`).run();
      const now = await everything();
      const using = { takenAt: NOW, cuts: [], before: null, by: 'acc-admin', at: AT, pulseAt: 1 };
      await expect(rebuildFrom(db, copy, { ...using, pulseAt: 2 })).rejects.toThrow();
      await expect(rebuildFrom(db, copy, { ...using, pulseAt: null })).rejects.toThrow();
      let size = 0;
      const swapped = (broken: number): SharedDb => ({
        prepare: (sql) => db.prepare(sql),
        batch: (statements) => {
          size = statements.length;
          return db.batch(statements.map((statement, i) => (i === broken ? db.prepare(`INSERT INTO no_such_table VALUES (1)`) : statement)));
        },
      });
      for (let broken = 0; broken === 0 || broken < size; broken++) await expect(rebuildFrom(swapped(broken), copy, using), String(broken)).rejects.toThrow();
      expect(size).toBeGreaterThan(40);
      expect(await everything()).toBe(now);
      await rebuildFrom(db, copy, using);
      expect(await everything()).not.toBe(now);
    },
    HEAVY_MS,
  );

  test('入った行の数が、写しと違えば、何も変わらない（行を入れる文が、1つ抜けた）', async () => {
    await taken();
    const copy = await backupOf(NOW);
    const now = await everything();
    for (const name of Object.keys(FULL).filter((table) => SHARED_TABLES[table] === 'take')) {
      const dropping: SharedDb = { prepare: (sql) => db.prepare(sql.startsWith(`INSERT INTO ${name} (`) && sql.includes('json_each') && sql.includes('->> 0') ? `SELECT ?1` : sql), batch: (statements) => db.batch(statements) };
      await expect(rebuildFrom(dropping, copy, { takenAt: NOW, cuts: [], before: null, by: 'acc-admin', at: AT, pulseAt: 1 }), name).rejects.toThrow();
    }
    expect(await everything()).toBe(now);
  });
});

test('まとめて入れる大きさの、境目（1行ずつ・上限ちょうど・1行で越える）でも、同じ中身になる。1つの文に渡す並びは、決めた大きさまで（両端の括りの、1字のほか）', async () => {
  const before = await taken();
  const copy = await backupOf(NOW);
  const longest = Math.max(...copy.tables.flatMap(({ rows }) => rows.map((row) => new TextEncoder().encode(JSON.stringify(Object.values(row))).length + 1)));
  for (const chunk of [1, 30, longest - 1, longest, longest + 1, 10_000]) {
    const pulseAt = (await db.prepare(`SELECT at FROM pulse`).first<{ at: number }>())?.at ?? null;
    const sizes: number[] = [];
    const watching: SharedDb = {
      batch: (statements) => db.batch(statements),
      prepare: (sql) => {
        const made = db.prepare(sql);
        if (!sql.includes('j.value ->> 0')) return made;
        const bind = made.bind.bind(made);
        return Object.assign(made, { bind: (...values: unknown[]) => (sizes.push(new TextEncoder().encode(String(values[0])).length), bind(...values)) });
      },
    };
    await rebuildFrom(watching, copy, { takenAt: NOW, cuts: [], before: null, by: 'acc-admin', at: AT, pulseAt }, chunk);
    expect(sizes.filter((size) => size > chunk + 1), String(chunk)).toStrictEqual([]);
    expect(sizes.length > 0, String(chunk)).toBe(chunk > 1);
    expect((await contents()).taken, String(chunk)).toStrictEqual(settled(before.taken));
  }
});
