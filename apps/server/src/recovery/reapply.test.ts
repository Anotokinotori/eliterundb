import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { WITHDRAW_WAIT_MS } from '../account/withdrawal.ts';
import { stopsBy } from '../fake-stops.ts';
import type { Admin } from '../login/admin.ts';
import { startSession } from '../login/session.ts';
import { migrate, MIGRATIONS, type SharedDb } from '../shared/db.ts';
import { BACKUP_USABLE_MS, type BackupStoreStub, takeBackup, visitBackups } from './backups.ts';
import { type Cut, CUT_KINDS, type CutKind, listCuts, mustNote, seenOf } from './cuts.ts';
import { forgetBackups, watchedBackups } from './fake-backups.ts';
import { forgetCuts, restore, snapshot, watchedCuts } from './fake-cuts.ts';
import { beat, readPulse } from './pulse.ts';
import { type Applied, reapplyCuts, reapplyOnto } from './reapply.ts';

// 切ったもの・消したものの記録を、当て直す（DK-0083）。共有のデータの様子（前の時点に戻したあとの姿）は、じかに作る。
// 印（DK-0090）が、まだ無い所では、戻っていないものとして、記録だけを当てる。戻っているとき（足し直す・断る）は、終わりの組。
// 操作 → 戻す → 当て直す、の通しは、restore.test.ts。

const db: SharedDb = env.DB;
const BY = { account: 'acc-admin' } as Admin;
const NOW = 1_800_000_000_000;
const EPOCH = '2026-01-01';
const HALTED = { DB: env.DB, CUTS: env.CUTS, BACKUPS: env.BACKUPS, HALT: 'site' };
/** 当て直す（断られたら、落とす）。 */
async function apply(bindings: Parameters<typeof reapplyCuts>[0], now: number): Promise<Applied | null> {
  const answer = await reapplyCuts(bindings, BY, false, now);
  if (answer !== null && 'refused' in answer) throw new Error(`refused: ${answer.refused}`);
  return answer;
}
const LATER = NOW + WITHDRAW_WAIT_MS;
const cut = (kind: CutKind, id: string, at: number, until: number | null = null): Cut => ({ kind, id, at, until });
const account = (id: string, admittedAt: number | null = null) => db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?1, 'discord-' || ?1, 1, ?2)`).bind(id, admittedAt).run();
const admitted = async () => Object.fromEntries((await db.prepare(`SELECT id, admitted_at FROM accounts ORDER BY id`).all<{ id: string; admitted_at: number | null }>()).results.map((row) => [row.id, row.admitted_at]));
const stopped = async () => (await db.prepare(`SELECT discord_id, suspended_at, ends_at FROM suspensions ORDER BY discord_id`).all<{ discord_id: string; suspended_at: number; ends_at: number | null }>()).results.map((row) => [row.discord_id, row.suspended_at, row.ends_at]);
const stop = (id: string, at: number, until: number | null) => db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES (?, ?, ?)`).bind(id, at, until).run();
const leaving = async () => (await db.prepare(`SELECT account_id, requested_at, due_at, erasing_at FROM withdrawals ORDER BY account_id`).all<{ account_id: string; requested_at: number; due_at: number; erasing_at: number | null }>()).results.map((row) => [row.account_id, row.requested_at, row.due_at, row.erasing_at]);
const leave = (id: string, at: number, due: number, erasing: number | null = null) => db.prepare(`INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) VALUES (?, ?, ?, ?)`).bind(id, at, due, erasing).run();
const count = async (table: string) => (await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())?.n;
const changed = (some: Partial<Applied['changed']>): Applied['changed'] => ({ ...(Object.fromEntries(CUT_KINDS.map((kind) => [kind, 0])) as Applied['changed']), ...some });

beforeAll(async () => {
  await migrate(db);
});

beforeEach(async () => {
  for (const table of ['accounts', 'suspensions', 'admin_log', 'pulse']) await db.prepare(`DELETE FROM ${table}`).run();
  await forgetCuts();
  await forgetBackups();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('種類ごとの、当て直し', () => {
  test('入室の取り消し：許可の時刻が、取り消した時刻まで（ちょうども）なら、取り消す。あとで通し直した人・記録の無い人は、そのまま。居ない人の記録は、何も起こさない', async () => {
    await account('before', NOW - 9);
    await account('same', NOW - 5);
    await account('after', NOW - 4);
    await account('none', NOW - 9);
    await account('out', null);
    await mustNote(env, ['before', 'same', 'after', 'out', 'gone'].map((id) => cut('revoke', id, NOW - 5)));
    expect(await apply(HALTED, NOW)).toStrictEqual({ records: 5, changed: changed({ revoke: 2 }), returned: null, requests: null });
    expect(await admitted()).toStrictEqual({ before: null, same: null, after: NOW - 4, none: NOW - 9, out: null });
  });

  test('利用の停止：止めが無い番号・前の止めだけがある番号は、記録のとおりに止める。記録より新しい止め・期限の過ぎた記録は、そのまま。アカウントの無い番号も、止める', async () => {
    await stop('older', NOW - 9, NOW + 1);
    await stop('newer', NOW - 4, null);
    await stop('ended', NOW - 9, null);
    await stop('other', NOW - 9, null);
    await mustNote(env, [cut('suspend', 'none', NOW - 5), cut('suspend', 'older', NOW - 5, NOW + 7), cut('suspend', 'newer', NOW - 5, NOW + 7), cut('suspend', 'ended', NOW - 5, NOW), cut('suspend', 'going', NOW - 5, NOW + 1)]);
    expect((await apply(HALTED, NOW))?.changed).toStrictEqual(changed({ suspend: 3 }));
    expect(await stopped()).toStrictEqual([
      ['ended', NOW - 9, null],
      ['going', NOW - 5, NOW + 1],
      ['newer', NOW - 4, null],
      ['none', NOW - 5, null],
      ['older', NOW - 5, NOW + 7],
      ['other', NOW - 9, null],
    ]);
  });

  test('退会の予約：予約の無い人に、置く。消す時刻は、過ぎていても・近くても、今から7日あとより前にしない（戻って来た予約も）。居ない人には、置かない', async () => {
    for (const id of ['none', 'has', 'far', 'other']) await account(id);
    await leave('has', NOW - 9, NOW - 1);
    await leave('other', NOW - 9, NOW + 1);
    await mustNote(env, [cut('withdraw', 'none', NOW - 5, NOW - 2), cut('withdraw', 'has', NOW - 5, NOW - 2), cut('withdraw', 'far', NOW - 5, LATER + 1), cut('withdraw', 'gone', NOW - 5, NOW)]);
    expect((await apply(HALTED, NOW))?.changed).toStrictEqual(changed({ withdraw: 2 }));
    expect(await leaving()).toStrictEqual([
      ['far', NOW - 5, LATER + 1, null],
      ['has', NOW - 9, LATER, null],
      ['none', NOW - 5, LATER, null],
      ['other', NOW - 9, LATER, null],
    ]);
  });

  test('退会の取り消し：取り消した時刻まで（ちょうども）の予約を消す。取り消したあとの予約・消し始めた予約は、そのまま', async () => {
    for (const id of ['before', 'same', 'after', 'erasing']) await account(id);
    await leave('before', NOW - 9, NOW + 1);
    await leave('same', NOW - 5, NOW + 1);
    await leave('after', NOW - 4, NOW + 1);
    await leave('erasing', NOW - 9, NOW - 6, NOW - 6);
    await mustNote(env, ['before', 'same', 'after', 'erasing', 'gone'].map((id) => cut('stay', id, NOW - 5)));
    expect((await apply(HALTED, NOW))?.changed).toStrictEqual(changed({ stay: 2 }));
    expect(await leaving()).toStrictEqual([
      ['after', NOW - 4, LATER, null],
      ['erasing', NOW - 9, NOW - 6, NOW - 6],
    ]);
  });

  test('消し始めた人：予約が無くても・あっても、消し始めた印の付いた、期限の来た予約にする。もう印のある予約は、そのまま。ここでは、アカウントを消さない。記録に無い人の印は、付けない', async () => {
    for (const id of ['none', 'has', 'due', 'erasing', 'other']) await account(id, 1);
    await leave('has', NOW - 9, NOW + 5);
    await leave('due', NOW - 9, NOW - 7);
    await leave('erasing', NOW - 9, NOW - 8, NOW - 8);
    await mustNote(env, ['none', 'has', 'due', 'erasing', 'gone'].map((id) => cut('erase', id, NOW - 5)));
    expect((await apply(HALTED, NOW))?.changed).toStrictEqual(changed({ erase: 3 }));
    expect(await leaving()).toStrictEqual([
      ['due', NOW - 9, NOW - 7, NOW],
      ['erasing', NOW - 9, NOW - 8, NOW - 8],
      ['has', NOW - 9, NOW - 5, NOW],
      ['none', NOW - 5, NOW - 5, NOW],
    ]);
    expect(Object.keys(await admitted())).toStrictEqual(['due', 'erasing', 'has', 'none', 'other']);
  });

  test('番号を外した記録：番号を替えた時刻が、無い・記録より前の人は、外れて、記録の時刻になる。ちょうど・あとに替えた人は、そのまま。居ない人の記録は、何も起こさない', async () => {
    for (const id of ['none', 'before', 'same', 'after', 'other']) await account(id, 1);
    for (const [id, at] of [['before', NOW - 6], ['same', NOW - 5], ['after', NOW - 4]] as const) await db.prepare(`UPDATE accounts SET renumbered_at = ? WHERE id = ?`).bind(at, id).run();
    await mustNote(env, ['none', 'before', 'same', 'after', 'gone'].map((id) => cut('number-detach', id, NOW - 5)));
    expect((await apply(HALTED, NOW))?.changed).toStrictEqual(changed({ 'number-detach': 2 }));
    expect((await db.prepare(`SELECT id, discord_id, renumbered_at FROM accounts ORDER BY id`).all<Record<string, unknown>>()).results.map((row) => Object.values(row))).toStrictEqual([
      ['after', 'discord-after', NOW - 4],
      ['before', 'moved:before', NOW - 5],
      ['none', 'moved:none', NOW - 5],
      ['other', 'discord-other', null],
      ['same', 'discord-same', NOW - 5],
    ]);
    expect(await stopped()).toStrictEqual([]);
  });

  test('写しを消す予約の記録は、共有のデータに、何も起こさない（数には、入る）', async () => {
    await account('a', 1);
    await mustNote(env, [cut('copy-erase', 'a', NOW - 5)]);
    expect(await apply(HALTED, NOW)).toStrictEqual({ records: 1, changed: changed({}), returned: null, requests: null });
    expect([await admitted(), await leaving()]).toStrictEqual([{ a: 1 }, []]);
  });
});

test('全員のログインを切り（当て直した管理者も）、操作の履歴に、1行入れる（記録が、空でも）', async () => {
  await account('a', 1);
  await account('acc-admin', 1);
  for (const id of ['a', 'a', 'acc-admin']) await startSession(db, id, EPOCH, NOW);
  expect(await apply(HALTED, NOW)).toStrictEqual({ records: 0, changed: changed({}), returned: null, requests: null });
  expect(await count('sessions')).toBe(0);
  expect((await db.prepare(`SELECT at, actor, action, account_id, discord_id, ends_at FROM admin_log`).all()).results).toStrictEqual([{ at: NOW, actor: 'acc-admin', action: 'recovery-apply', account_id: null, discord_id: null, ends_at: null }]);
});

/** どの種類も、1つずつある様子。 */
async function everyKind(): Promise<void> {
  for (const id of ['revoked', 'leaving', 'stays', 'erased', 'moved']) await account(id, 1);
  await leave('stays', NOW - 9, NOW + 1);
  await mustNote(env, [cut('revoke', 'revoked', NOW - 5), cut('suspend', 'stopped', NOW - 5), cut('withdraw', 'leaving', NOW - 5, NOW + 2), cut('stay', 'stays', NOW - 5), cut('erase', 'erased', NOW - 5), cut('copy-erase', 'revoked', NOW - 5), cut('number-detach', 'moved', NOW - 5)]);
}
const numbers = async () => Object.fromEntries((await db.prepare(`SELECT id, discord_id FROM accounts ORDER BY id`).all<{ id: string; discord_id: string }>()).results.map((row) => [row.id, row.discord_id]));
const shape = async () => [await admitted(), await stopped(), await leaving(), await numbers()];

test('2回当てても、同じ（2回めは、変わった行が、無い。予約の消す時刻だけは、今から数え直す）。重なって呼んでも、同じ', async () => {
  await everyKind();
  expect((await apply(HALTED, NOW))?.changed).toStrictEqual(changed({ revoke: 1, suspend: 1, withdraw: 1, stay: 1, erase: 1, 'number-detach': 1 }));
  const first = await shape();
  expect(first).toStrictEqual([
    { revoked: null, leaving: 1, stays: 1, erased: 1, moved: 1 },
    [['stopped', NOW - 5, null]],
    [['erased', NOW - 5, NOW - 5, NOW], ['leaving', NOW - 5, LATER, null]],
    { revoked: 'discord-revoked', leaving: 'discord-leaving', stays: 'discord-stays', erased: 'seat:erased', moved: 'moved:moved' },
  ]);
  expect((await apply(HALTED, NOW))?.changed).toStrictEqual(changed({}));
  expect(await shape()).toStrictEqual(first);
  await Promise.all([apply(HALTED, NOW), apply(HALTED, NOW)]);
  expect(await shape()).toStrictEqual(first);
  await apply(HALTED, NOW + 3);
  expect((await leaving())[1]).toStrictEqual(['leaving', NOW - 5, LATER + 3, null]);
});

describe('当てないとき・落ちたとき', () => {
  test('サイトを止めていなければ（機能だけ・later だけを止めていても）、記録も、共有のデータも、読まずに、null', async () => {
    await everyKind();
    const before = await shape();
    for (const HALT of [undefined, '', 'off', 'later', 'login', 'session sync', 'all']) {
      const seen = watchedCuts(env.CUTS);
      const untouched: SharedDb = { prepare: () => { throw new Error('touched'); }, batch: () => Promise.reject(new Error('touched')) };
      expect(await apply({ ...seen, DB: untouched, ...(HALT === undefined ? {} : { HALT }) }, NOW), String(HALT)).toBeNull();
      expect(seen.happened).toStrictEqual([]);
    }
    expect(await apply(undefined, NOW)).toBeNull();
    expect(await shape()).toStrictEqual(before);
    expect(await count('admin_log')).toBe(0);
    for (const HALT of ['site', 'SITE', 'site later', 'site sync']) expect(await apply({ ...HALTED, HALT }, NOW), HALT).not.toBeNull();
  });

  test('記録が読めない・この版の知らない種類がある・取引が落ちるときは、投げて、何も変えない。やり直せる', async () => {
    await everyKind();
    await startSession(db, 'leaving', EPOCH, NOW);
    const before = await shape();
    await expect(apply({ ...HALTED, ...watchedCuts(env.CUTS, { list: 'fails' }) }, NOW)).rejects.toThrow();
    await expect(apply({ DB: env.DB, HALT: 'site' }, NOW)).rejects.toThrow('cut log is not bound');
    const unknown = { ...watchedCuts(env.CUTS).CUTS.get(undefined as never), list: async () => [...(await listCuts(env)), cut('from-the-future' as CutKind, 'x', NOW)] };
    await expect(apply({ ...HALTED, CUTS: { idFromName: () => null, get: () => unknown } }, NOW)).rejects.toThrow('unknown cut');
    // 取引の、どの文が落ちても、全部が戻る（文を1つずつ、読めない文に替える）。
    let size = 0;
    await reapplyCutsWith((statements) => (size = statements.length));
    // 走者の結び付き（`runner-link`・`runner-part`）は、文が、4つと2つ。
    expect(size).toBe(CUT_KINDS.length - 1 + 9 + 4);
    await db.prepare(`DELETE FROM admin_log`).run();
    for (let broken = 0; broken < size; broken++) {
      await expect(reapplyCutsWith((statements) => (statements[broken] = db.prepare(`INSERT INTO accounts (id) VALUES (NULL)`))), String(broken)).rejects.toThrow();
      expect(await shape(), String(broken)).toStrictEqual(before);
      expect([await count('sessions'), await count('admin_log')], String(broken)).toStrictEqual([1, 0]);
    }
    expect(await apply(HALTED, NOW)).not.toBeNull();

    /** 取引に渡す文の並びを、差し替えてから、送る。並びを見るだけのとき（`size` が、まだ 0）は、送らない。 */
    async function reapplyCutsWith(swap: (statements: Parameters<SharedDb['batch']>[0]) => unknown): Promise<unknown> {
      const DB: SharedDb = {
        prepare: (sql) => db.prepare(sql),
        batch: async (statements) => {
          const looking = size === 0;
          swap(statements);
          return looking ? statements.map(() => ({ results: [] })) : db.batch(statements);
        },
      };
      return apply({ ...HALTED, DB }, NOW);
    }
  });

  test('表の版が古い写しから戻していたら、足りない直しを当ててから、当て直す', async () => {
    const sent: string[] = [];
    const DB: SharedDb = {
      prepare: (sql) => {
        sent.push(sql);
        return db.prepare(sql);
      },
      batch: (statements) => db.batch(statements),
    };
    await account('a', 1);
    await mustNote(env, [cut('withdraw', 'a', NOW - 5, NOW)]);
    // 退会の予約の表（版 5）が、まだ無い版に戻す。
    expect(MIGRATIONS.length).toBe(18);
    const records = ['public_route_versions', 'public_routes', 'public_route_ids', 'record_requests', 'record_runners', 'records', 'runners'];
    await db.batch([...records.map((name) => db.prepare(`DROP TABLE ${name}`)), db.prepare(`DROP TABLE daily_limit`), db.prepare(`DROP TABLE site_stops`), db.prepare(`DROP TABLE site_notices`), db.prepare(`DROP TABLE src_state`), db.prepare(`DROP TABLE shown_mark`), db.prepare(`DROP TABLE withdrawals`), db.prepare(`DROP TABLE pulse`), db.prepare(`DROP TABLE catalog_entries`), db.prepare(`DROP TABLE catalog_state`), db.prepare(`DROP TABLE enemy_kind_sets`), db.prepare(`DROP INDEX admin_log_records`), db.prepare(`ALTER TABLE admin_log DROP COLUMN subject`), db.prepare(`ALTER TABLE accounts DROP COLUMN reserved_at`), db.prepare(`DROP INDEX accounts_renumbered`), db.prepare(`ALTER TABLE accounts DROP COLUMN renumbered_at`), db.prepare(`DELETE FROM schema_versions WHERE version >= 5`)]);
    expect((await apply({ ...HALTED, DB }, NOW))?.changed).toStrictEqual(changed({ withdraw: 1 }));
    expect(sent.findIndex((sql) => sql.startsWith('CREATE TABLE withdrawals'))).toBeLessThan(sent.findIndex((sql) => sql.startsWith('INSERT INTO withdrawals')));
    expect(await leaving()).toStrictEqual([['a', NOW - 5, LATER, null]]);
  });

  test('多くても、当たる（人数が、文の数に、影響しない）', async () => {
    const many = Array.from({ length: 500 }, (_, i) => cut('suspend', `7000000000000${String(i).padStart(5, '0')}`, NOW - 5));
    await mustNote(env, many);
    expect((await apply(HALTED, NOW))?.changed.suspend).toBe(500);
    expect(await count('suspensions')).toBe(500);
  });
});

describe('前の時点に戻っているとき（DK-0090・DK-0092）', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const HOUR = 60 * 60 * 1000;
  const OPEN = { DB: env.DB, CUTS: env.CUTS, BACKUPS: env.BACKUPS };
  const T = NOW + 9 * HOUR;
  const applications = async () => (await db.prepare(`SELECT account_id, discord_name, applied_at FROM applications ORDER BY account_id`).all<{ account_id: string; discord_name: string; applied_at: number }>()).results.map((row) => [row.account_id, row.discord_name, row.applied_at]);
  const ask = (id: string, name: string, at: number) => db.prepare(`INSERT INTO applications (account_id, discord_name, applied_at) VALUES (?, ?, ?)`).bind(id, name, at).run();
  const join = (id: string, at: number, admittedAt: number | null = null) => db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?1, 'discord-' || ?1, ?2, ?3)`).bind(id, at, admittedAt).run();

  /** NOW の時点へ戻った様子：そのあとに、人が増えて・通って、写し（`copyAt`）を取ってある。 */
  async function rolledBack(copyAt: number | null = NOW + 5 * HOUR): Promise<void> {
    for (const id of ['before', 'let-in', 'refused']) await account(id);
    await ask('let-in', 'named', NOW - 1);
    expect(await beat(OPEN, db, NOW, true)).toBe('level');
    const then = await snapshot(db);
    await db.prepare(`UPDATE accounts SET admitted_at = ?1 WHERE id = 'let-in'`).bind(NOW + HOUR).run();
    await db.prepare(`DELETE FROM applications`).run();
    await join('new-in', NOW + HOUR, NOW + 2 * HOUR);
    await join('new-asked', NOW + HOUR);
    await ask('new-asked', 'asked', NOW + HOUR);
    await join('new-out', NOW + HOUR);
    await join('new-revoked', NOW + HOUR, NOW + 2 * HOUR);
    await beat(OPEN, db, NOW + 5 * HOUR, true);
    if (copyAt !== null) expect(await takeBackup(OPEN, BY, copyAt)).toStrictEqual({ takenAt: copyAt });
    await beat(OPEN, db, NOW + 6 * HOUR, true);
    await restore(db, then);
  }

  test('戻した先より後に出来た人を、同じ番号で、入室の許可なしで、足し直す。入室していた人・申請していた人には、申請を置く。切った・止めた・退会した人には、その記録も、当たる', async () => {
    await rolledBack();
    await mustNote(env, [cut('revoke', 'new-revoked', NOW + 7 * HOUR), cut('suspend', 'discord-new-out', NOW + 7 * HOUR), cut('withdraw', 'new-asked', NOW + 7 * HOUR, NOW + 8 * HOUR), cut('erase', 'new-in', NOW + 7 * HOUR)]);
    expect(await apply(HALTED, T)).toStrictEqual({ records: 4, changed: changed({ suspend: 1, withdraw: 1, erase: 1 }), returned: 4, requests: 0 });
    expect(await admitted()).toStrictEqual({ before: null, 'let-in': null, refused: null, 'new-asked': null, 'new-in': null, 'new-out': null, 'new-revoked': null });
    // 取り消した人には、置かない。戻した先に、前からある申請は、そのまま。
    expect(await applications()).toStrictEqual([['let-in', 'named', NOW - 1], ['new-asked', 'asked', NOW + HOUR], ['new-in', '', NOW + 2 * HOUR]]);
    expect(await stopped()).toStrictEqual([['discord-new-out', NOW + 7 * HOUR, null]]);
    expect(await leaving()).toStrictEqual([['new-asked', NOW + 7 * HOUR, T + WITHDRAW_WAIT_MS, null], ['new-in', NOW + 7 * HOUR, NOW + 7 * HOUR, T]]);
    // 印は、当て直しと同じ取引で、今になる。戻した先は、戻った印の値。
    expect(await readPulse(db)).toStrictEqual({ at: T, to: NOW, restoredAt: T });
    expect(await seenOf(env)).toStrictEqual({ at: T, openAt: NOW + 6 * HOUR, restores: [{ to: NOW, at: T, opened: false }] });
    // もう1度呼んでも、足し直さず、復元の並びも、変わらない。
    await db.prepare(`DELETE FROM accounts WHERE id = 'new-out'`).run();
    expect(await apply(HALTED, T + 1)).toMatchObject({ returned: null, requests: null });
    expect([(await admitted())['new-out'], (await readPulse(db))?.restoredAt]).toStrictEqual([undefined, T]);
  });

  test('申請は、戻した先で、入室している人・もう申請のある人には、置かない。番号か、Discord の番号が、もうある人は、変えない', async () => {
    await account('in', NOW - 9);
    await account('stays', NOW - 9);
    await beat(OPEN, db, NOW, true);
    const then = await snapshot(db);
    // 戻した先の「in」が、退会して、同じ Discord の番号で、入り直していた。
    await db.prepare(`DELETE FROM accounts WHERE id = 'in'`).run();
    await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('again', 'discord-in', ?1, ?1)`).bind(NOW + HOUR).run();
    await beat(OPEN, db, NOW + 2 * HOUR, true);
    await takeBackup(OPEN, BY, NOW + 2 * HOUR);
    await restore(db, then);
    expect(await apply(HALTED, T)).toMatchObject({ returned: 0 });
    expect([await admitted(), await applications()]).toStrictEqual([{ in: NOW - 9, stays: NOW - 9 }, []]);
  });

  test('外す前に取った写しから、足し直した人も、外れる', async () => {
    await beat(OPEN, db, NOW, true);
    const then = await snapshot(db);
    await join('first', NOW + HOUR);
    await beat(OPEN, db, NOW + 2 * HOUR, true);
    expect(await takeBackup(OPEN, BY, NOW + 2 * HOUR)).toStrictEqual({ takenAt: NOW + 2 * HOUR });
    await restore(db, then);
    await mustNote(env, [cut('number-detach', 'first', NOW + 3 * HOUR)]);
    expect(await apply(HALTED, T)).toMatchObject({ returned: 1, changed: { 'number-detach': 1 } });
    expect(await numbers()).toStrictEqual({ first: 'moved:first' });
  });

  test('戻した先の人の番号を、あとから来た人が使っていても、前の人の番号を外した記録があれば、あとの人を、その番号で足し直す', async () => {
    for (const id of ['moved', 'erased']) await account(id, NOW - 9);
    await beat(OPEN, db, NOW, true);
    const then = await snapshot(db);
    await db.prepare(`DELETE FROM accounts`).run();
    for (const id of ['moved', 'erased']) await db.prepare(`INSERT INTO accounts (id, discord_id, created_at) VALUES ('next-' || ?1, 'discord-' || ?1, ?2)`).bind(id, NOW + HOUR).run();
    await beat(OPEN, db, NOW + 2 * HOUR, true);
    await takeBackup(OPEN, BY, NOW + 2 * HOUR);
    await restore(db, then);
    await mustNote(env, [cut('number-detach', 'moved', NOW + HOUR), cut('erase', 'erased', NOW + HOUR)]);
    expect(await apply(HALTED, T)).toMatchObject({ returned: 2 });
    expect(await numbers()).toStrictEqual({ moved: 'moved:moved', erased: 'seat:erased', 'next-moved': 'discord-moved', 'next-erased': 'discord-erased' });
  });

  test('戻す前の写しが無い・読めないときは、何も変えずに、断る（no-copy）。それでも、と言えば、足し直さずに、当てる', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // 写しは、戻した先より前のものだけ。
    await account('first');
    await visitBackups(OPEN, stopsBy(), NOW - DAY);
    await rolledBack(null);
    await mustNote(env, [cut('suspend', 'x', NOW + 1)]);
    const before = JSON.stringify(await snapshot(db));
    for (const bindings of [HALTED, { ...HALTED, BACKUPS: watchedBackups(env.BACKUPS, { newest: 'fails' }) }]) expect(await reapplyCuts(bindings, BY, false, T)).toStrictEqual({ refused: 'no-copy' });
    expect(JSON.stringify(await snapshot(db))).toBe(before);
    expect(await reapplyCuts(HALTED, BY, true, T)).toMatchObject({ returned: null, changed: { suspend: 1 } });
    expect(await readPulse(db)).toStrictEqual({ at: T, to: NOW, restoredAt: T });
  });

  test('中身を失っているときは、断る（lost。それでも、と言っても）。何も変えない', async () => {
    await account('a', 1);
    await beat(OPEN, db, NOW, true);
    await db.prepare(`DELETE FROM pulse`).run();
    const before = JSON.stringify(await snapshot(db));
    for (const anyway of [false, true]) expect(await reapplyCuts(HALTED, BY, anyway, T)).toStrictEqual({ refused: 'lost' });
    expect(JSON.stringify(await snapshot(db))).toBe(before);
  });

  test('前の復元で捨てた期間の時点へ、戻っていれば、断る（discarded）。開ける前なら、選び直せる', async () => {
    await rolledBack();
    // NOW + 5時間・6時間の時点（捨てる期間の、中）の姿も、取っておく。
    const inside = async () => {
      await db.prepare(`UPDATE pulse SET at = ?, back_to = NULL, back_at = NULL`).bind(NOW + 5 * HOUR).run();
    };
    await apply(HALTED, T);
    await inside();
    expect(await reapplyCuts(HALTED, BY, true, T + HOUR)).toMatchObject({ records: 0 });
    expect((await seenOf(env)).restores).toStrictEqual([{ to: NOW + 5 * HOUR, at: T + HOUR, opened: false }]);
    expect(await beat(OPEN, db, T + 2 * HOUR, true)).toBe('level');
    await db.prepare(`UPDATE pulse SET at = ?, back_to = NULL, back_at = NULL`).bind(NOW + 7 * HOUR).run();
    const before = JSON.stringify(await snapshot(db));
    expect(await reapplyCuts(HALTED, BY, true, T + 3 * HOUR)).toStrictEqual({ refused: 'discarded' });
    expect(JSON.stringify(await snapshot(db))).toBe(before);
  });

  test('古すぎない写しだけを見る必要は、無い：足し直す人は、使える長さを過ぎた写しからでも、選ぶ', async () => {
    await rolledBack();
    expect(await apply(HALTED, NOW + 5 * HOUR + BACKUP_USABLE_MS + 1)).toMatchObject({ returned: 4 });
  });

  test('当て直しの取引が落ちたら、印も、進まない（まだ、戻ったまま、と分かる）。入れ物に覚えさせるのだけが落ちても、当て直しは済み、次の回の印が、伝える', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await rolledBack();
    const failing: SharedDb = { prepare: (sql) => db.prepare(sql), batch: (statements) => db.batch([...statements, db.prepare(`INSERT INTO accounts (id) VALUES (NULL)`)]) };
    const before = JSON.stringify(await snapshot(db));
    // 写しからの分（入れ物の中で送る文）と、写しが無いまま進めた分（ここで送る文）の、どちらも。
    await expect(reapplyOnto(failing, { cuts: [], by: BY.account, at: T, pulseAt: NOW, openAt: null }, { people: [], settled: [], records: { runners: [], routeIds: [], requests: [] } }, T)).rejects.toThrow();
    await expect(reapplyCuts({ ...HALTED, DB: failing, BACKUPS: watchedBackups(env.BACKUPS, { newest: 'fails' }) }, BY, true, T)).rejects.toThrow();
    await expect(apply({ ...HALTED, BACKUPS: watchedBackups(env.BACKUPS, { reapplyFrom: 'fails' }) }, T)).rejects.toThrow();
    expect(JSON.stringify(await snapshot(db))).toBe(before);
    expect(await readPulse(db)).toStrictEqual({ at: NOW, to: null, restoredAt: null });
    expect(await apply({ ...HALTED, ...watchedCuts(env.CUTS, { saw: 'fails' }) }, T)).toMatchObject({ returned: 4 });
    expect(error.mock.calls.map((call) => call[0] as string)).toStrictEqual(['cut log failed']);
    expect((await seenOf(env)).restores).toStrictEqual([]);
    expect(await beat(OPEN, db, T + HOUR, false)).toBe('level');
    expect((await seenOf(env)).restores).toStrictEqual([{ to: NOW, at: T, opened: false }]);
  });

  test('印を読んだあと、書く前に、ほかの呼び出しが先に済ませていたら（印が進んでいたら）、落ちて、何も変えない', async () => {
    await rolledBack();
    let before = '';
    const real = watchedBackups(env.BACKUPS).get(undefined as never);
    const reapplyFrom: BackupStoreStub['reapplyFrom'] = async (...order) => {
      await db.prepare(`UPDATE pulse SET at = at + 1`).run();
      before = JSON.stringify(await snapshot(db));
      return real.reapplyFrom(...order);
    };
    await expect(apply({ ...HALTED, BACKUPS: { idFromName: () => null, get: () => ({ ...real, reapplyFrom }) } }, T)).rejects.toThrow();
    expect(before).not.toBe('');
    expect(JSON.stringify(await snapshot(db))).toBe(before);
  });

  test('写しを取ったのと同じミリ秒に・時計が少し戻って、当て直しても、その写しから足し直し、戻した時刻は、覚えた印より、あとになる', async () => {
    await rolledBack(NOW + 6 * HOUR);
    expect(await apply(HALTED, NOW + 6 * HOUR - 1)).toMatchObject({ returned: 4 });
    expect((await seenOf(env)).restores).toStrictEqual([{ to: NOW, at: NOW + 6 * HOUR + 1, opened: false }]);
  });

  test('重なって呼んでも、足し直すのも、復元の並びも、1回分（あとのほうは、落ちるか、戻っていないものとして、当てる）', async () => {
    await rolledBack();
    const both = await Promise.allSettled([apply(HALTED, T), apply(HALTED, T + 1)]);
    expect(both.some((one) => one.status === 'fulfilled' && one.value?.returned === 4)).toBe(true);
    expect(Object.keys(await admitted())).toHaveLength(7);
    await beat(OPEN, db, T + HOUR, false);
    expect((await seenOf(env)).restores).toHaveLength(1);
  });
});
