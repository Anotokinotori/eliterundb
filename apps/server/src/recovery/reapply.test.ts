import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { WITHDRAW_WAIT_MS } from '../account/withdrawal.ts';
import type { Admin } from '../login/admin.ts';
import { startSession } from '../login/session.ts';
import { migrate, MIGRATIONS, type SharedDb } from '../shared/db.ts';
import { type Cut, CUT_KINDS, type CutKind, listCuts, mustNote } from './cuts.ts';
import { watchedCuts } from './fake-cuts.ts';
import { type Applied, reapplyCuts } from './reapply.ts';

// 切ったもの・消したものの記録を、当て直す（DK-0083）。共有のデータの様子（前の時点に戻したあとの姿）は、じかに作る。
// 操作 → 戻す → 当て直す、の通しは、restore.test.ts。

const db: SharedDb = env.DB;
const BY = { account: 'acc-admin' } as Admin;
const NOW = 1_800_000_000_000;
const EPOCH = '2026-01-01';
const HALTED = { DB: env.DB, CUTS: env.CUTS, HALT: 'site' };
const LATER = NOW + WITHDRAW_WAIT_MS;
const cut = (kind: CutKind, id: string, at: number, until: number | null = null): Cut => ({ kind, id, at, until });
const account = (id: string, admittedAt: number | null = null) => db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?1, 'discord-' || ?1, 1, ?2)`).bind(id, admittedAt).run();
const admitted = async () => Object.fromEntries((await db.prepare(`SELECT id, admitted_at FROM accounts ORDER BY id`).all<{ id: string; admitted_at: number | null }>()).results.map((row) => [row.id, row.admitted_at]));
const stopped = async () => (await db.prepare(`SELECT discord_id, suspended_at, ends_at FROM suspensions ORDER BY discord_id`).all<{ discord_id: string; suspended_at: number; ends_at: number | null }>()).results.map((row) => [row.discord_id, row.suspended_at, row.ends_at]);
const stop = (id: string, at: number, until: number | null) => db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES (?, ?, ?)`).bind(id, at, until).run();
const leaving = async () => (await db.prepare(`SELECT account_id, requested_at, due_at, erasing_at FROM withdrawals ORDER BY account_id`).all<{ account_id: string; requested_at: number; due_at: number; erasing_at: number | null }>()).results.map((row) => [row.account_id, row.requested_at, row.due_at, row.erasing_at]);
const leave = (id: string, at: number, due: number, erasing: number | null = null) => db.prepare(`INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) VALUES (?, ?, ?, ?)`).bind(id, at, due, erasing).run();
const count = async (table: string) => (await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())?.n;
const changed = (some: Partial<Applied['changed']>): Applied['changed'] => ({ revoke: 0, suspend: 0, withdraw: 0, stay: 0, erase: 0, 'copy-erase': 0, ...some });

beforeAll(async () => {
  await migrate(db);
});

beforeEach(async () => {
  for (const table of ['accounts', 'suspensions', 'admin_log']) await db.prepare(`DELETE FROM ${table}`).run();
  await env.CUTS.get(env.CUTS.idFromName('cuts')).sweep(Number.MAX_SAFE_INTEGER, 0);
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
    expect(await reapplyCuts(HALTED, BY, NOW)).toStrictEqual({ records: 5, changed: changed({ revoke: 2 }) });
    expect(await admitted()).toStrictEqual({ before: null, same: null, after: NOW - 4, none: NOW - 9, out: null });
  });

  test('利用の停止：止めが無い番号・前の止めだけがある番号は、記録のとおりに止める。記録より新しい止め・期限の過ぎた記録は、そのまま。アカウントの無い番号も、止める', async () => {
    await stop('older', NOW - 9, NOW + 1);
    await stop('newer', NOW - 4, null);
    await stop('ended', NOW - 9, null);
    await stop('other', NOW - 9, null);
    await mustNote(env, [cut('suspend', 'none', NOW - 5), cut('suspend', 'older', NOW - 5, NOW + 7), cut('suspend', 'newer', NOW - 5, NOW + 7), cut('suspend', 'ended', NOW - 5, NOW), cut('suspend', 'going', NOW - 5, NOW + 1)]);
    expect((await reapplyCuts(HALTED, BY, NOW))?.changed).toStrictEqual(changed({ suspend: 3 }));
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
    expect((await reapplyCuts(HALTED, BY, NOW))?.changed).toStrictEqual(changed({ withdraw: 2 }));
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
    expect((await reapplyCuts(HALTED, BY, NOW))?.changed).toStrictEqual(changed({ stay: 2 }));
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
    expect((await reapplyCuts(HALTED, BY, NOW))?.changed).toStrictEqual(changed({ erase: 3 }));
    expect(await leaving()).toStrictEqual([
      ['due', NOW - 9, NOW - 7, NOW],
      ['erasing', NOW - 9, NOW - 8, NOW - 8],
      ['has', NOW - 9, NOW - 5, NOW],
      ['none', NOW - 5, NOW - 5, NOW],
    ]);
    expect(Object.keys(await admitted())).toStrictEqual(['due', 'erasing', 'has', 'none', 'other']);
  });

  test('写しを消す予約の記録は、共有のデータに、何も起こさない（数には、入る）', async () => {
    await account('a', 1);
    await mustNote(env, [cut('copy-erase', 'a', NOW - 5)]);
    expect(await reapplyCuts(HALTED, BY, NOW)).toStrictEqual({ records: 1, changed: changed({}) });
    expect([await admitted(), await leaving()]).toStrictEqual([{ a: 1 }, []]);
  });
});

test('全員のログインを切り（当て直した管理者も）、操作の履歴に、1行入れる（記録が、空でも）', async () => {
  await account('a', 1);
  await account('acc-admin', 1);
  for (const id of ['a', 'a', 'acc-admin']) await startSession(db, id, EPOCH, NOW);
  expect(await reapplyCuts(HALTED, BY, NOW)).toStrictEqual({ records: 0, changed: changed({}) });
  expect(await count('sessions')).toBe(0);
  expect((await db.prepare(`SELECT at, actor, action, account_id, discord_id, ends_at FROM admin_log`).all()).results).toStrictEqual([{ at: NOW, actor: 'acc-admin', action: 'recovery-apply', account_id: null, discord_id: null, ends_at: null }]);
});

/** どの種類も、1つずつある様子。 */
async function everyKind(): Promise<void> {
  for (const id of ['revoked', 'leaving', 'stays', 'erased']) await account(id, 1);
  await leave('stays', NOW - 9, NOW + 1);
  await mustNote(env, [cut('revoke', 'revoked', NOW - 5), cut('suspend', 'stopped', NOW - 5), cut('withdraw', 'leaving', NOW - 5, NOW + 2), cut('stay', 'stays', NOW - 5), cut('erase', 'erased', NOW - 5), cut('copy-erase', 'revoked', NOW - 5)]);
}
const shape = async () => [await admitted(), await stopped(), await leaving()];

test('2回当てても、同じ（2回めは、変わった行が、無い。予約の消す時刻だけは、今から数え直す）。重なって呼んでも、同じ', async () => {
  await everyKind();
  expect((await reapplyCuts(HALTED, BY, NOW))?.changed).toStrictEqual(changed({ revoke: 1, suspend: 1, withdraw: 1, stay: 1, erase: 1 }));
  const first = await shape();
  expect(first).toStrictEqual([{ revoked: null, leaving: 1, stays: 1, erased: 1 }, [['stopped', NOW - 5, null]], [['erased', NOW - 5, NOW - 5, NOW], ['leaving', NOW - 5, LATER, null]]]);
  expect((await reapplyCuts(HALTED, BY, NOW))?.changed).toStrictEqual(changed({}));
  expect(await shape()).toStrictEqual(first);
  await Promise.all([reapplyCuts(HALTED, BY, NOW), reapplyCuts(HALTED, BY, NOW)]);
  expect(await shape()).toStrictEqual(first);
  await reapplyCuts(HALTED, BY, NOW + 3);
  expect((await leaving())[1]).toStrictEqual(['leaving', NOW - 5, LATER + 3, null]);
});

describe('当てないとき・落ちたとき', () => {
  test('サイトを止めていなければ（機能だけ・later だけを止めていても）、記録も、共有のデータも、読まずに、null', async () => {
    await everyKind();
    const before = await shape();
    for (const HALT of [undefined, '', 'off', 'later', 'login', 'session sync', 'all']) {
      const seen = watchedCuts(env.CUTS);
      const untouched: SharedDb = { prepare: () => { throw new Error('touched'); }, batch: () => Promise.reject(new Error('touched')) };
      expect(await reapplyCuts({ ...seen, DB: untouched, ...(HALT === undefined ? {} : { HALT }) }, BY, NOW), String(HALT)).toBeNull();
      expect(seen.happened).toStrictEqual([]);
    }
    expect(await reapplyCuts(undefined, BY, NOW)).toBeNull();
    expect(await shape()).toStrictEqual(before);
    expect(await count('admin_log')).toBe(0);
    for (const HALT of ['site', 'SITE', 'site later', 'site sync']) expect(await reapplyCuts({ ...HALTED, HALT }, BY, NOW), HALT).not.toBeNull();
  });

  test('記録が読めない・この版の知らない種類がある・取引が落ちるときは、投げて、何も変えない。やり直せる', async () => {
    await everyKind();
    await startSession(db, 'leaving', EPOCH, NOW);
    const before = await shape();
    await expect(reapplyCuts({ ...HALTED, ...watchedCuts(env.CUTS, { list: 'fails' }) }, BY, NOW)).rejects.toThrow();
    await expect(reapplyCuts({ DB: env.DB, HALT: 'site' }, BY, NOW)).rejects.toThrow('cut log is not bound');
    const unknown = { ...watchedCuts(env.CUTS).CUTS.get(undefined as never), list: async () => [...(await listCuts(env)), cut('from-the-future' as CutKind, 'x', NOW)] };
    await expect(reapplyCuts({ ...HALTED, CUTS: { idFromName: () => null, get: () => unknown } }, BY, NOW)).rejects.toThrow('unknown cut');
    // 取引の、どの文が落ちても、全部が戻る（文を1つずつ、読めない文に替える）。
    let size = 0;
    await reapplyCutsWith((statements) => (size = statements.length));
    expect(size).toBe(CUT_KINDS.length - 1 + 3);
    await db.prepare(`DELETE FROM admin_log`).run();
    for (let broken = 0; broken < size; broken++) {
      await expect(reapplyCutsWith((statements) => (statements[broken] = db.prepare(`INSERT INTO accounts (id) VALUES (NULL)`))), String(broken)).rejects.toThrow();
      expect(await shape(), String(broken)).toStrictEqual(before);
      expect([await count('sessions'), await count('admin_log')], String(broken)).toStrictEqual([1, 0]);
    }
    expect(await reapplyCuts(HALTED, BY, NOW)).not.toBeNull();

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
      return reapplyCuts({ ...HALTED, DB }, BY, NOW);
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
    // 退会の予約の表が、まだ無い版に戻す。
    await db.batch([db.prepare(`DROP TABLE withdrawals`), db.prepare(`DELETE FROM schema_versions WHERE version = ?`).bind(MIGRATIONS.length)]);
    expect((await reapplyCuts({ ...HALTED, DB }, BY, NOW))?.changed).toStrictEqual(changed({ withdraw: 1 }));
    expect(sent.findIndex((sql) => sql.startsWith('CREATE TABLE withdrawals'))).toBeLessThan(sent.findIndex((sql) => sql.startsWith('INSERT INTO withdrawals')));
    expect(await leaving()).toStrictEqual([['a', NOW - 5, LATER, null]]);
  });

  test('多くても、当たる（人数が、文の数に、影響しない）', async () => {
    const many = Array.from({ length: 500 }, (_, i) => cut('suspend', `7000000000000${String(i).padStart(5, '0')}`, NOW - 5));
    await mustNote(env, many);
    expect((await reapplyCuts(HALTED, BY, NOW))?.changed.suspend).toBe(500);
    expect(await count('suspensions')).toBe(500);
  });
});
