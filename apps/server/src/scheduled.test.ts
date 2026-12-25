import { edit, FIRST_TIMES_ID, newMemoryDevice, outgoing, SYNC_KINDS } from '@eliterundb/sync';
import { createExecutionContext, createScheduledController, env as workerEnv, runDurableObjectAlarm, runInDurableObject, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { cancelWithdrawal, WITHDRAW_WAIT_MS, WITHDRAWALS_PER_RUN } from './account/withdrawal.ts';
import { QUIET_WATCH } from './catalog/fake-source.ts';
import type { CatalogBindings, CatalogFailure } from './catalog/watch.ts';
import { type FakeStops, RUNNING, stoppedDb } from './fake-stops.ts';
import entrypoint from './index.ts';
import type { Admin } from './login/admin.ts';
import { readSession, startSession } from './login/session.ts';
import { forgetRecords, published, runnerPerson } from './records/fake-records.ts';
import { listBackups } from './recovery/backups.ts';
import { CUT_KEEP_MS, listCuts, mustNote, seenOf } from './recovery/cuts.ts';
import { forgetBackups, watchedBackups } from './recovery/fake-backups.ts';
import { type Broken, forgetCuts, restore, snapshot, watchedCuts } from './recovery/fake-cuts.ts';
import { readPulse } from './recovery/pulse.ts';
import { DAILY_HOUR, PULSE_WAIT_MS, runScheduled, type ScheduledBindings } from './scheduled.ts';
import { shared, type SharedDb } from './shared/db.ts';
import type { UserStores, UserStoreStub } from './user/stores.ts';

// 時刻で動く処理（DK-0082）。共有のデータも、利用者ごとの入れ物も、試験の実行環境の、本物（手元の入れ物）。
// 予約を置く所からの、道を通した確かめは、api-withdrawal.test.ts。

const db: SharedDb = workerEnv.DB;
const EPOCH = '2026-01-01';
const DAY = 24 * 60 * 60 * 1000;
const SECRET = 'secret-9f3c';
/** D1 を、何度も読み書きする試験の、待ち時間の上限。 */
const D1_HEAVY_MS = 30_000;
let run = 0;
let NOW = 0;

type Row = { account_id: string; due_at: number; erasing_at: number | null };
const rows = async () => (await db.prepare(`SELECT account_id, due_at, erasing_at FROM withdrawals ORDER BY account_id`).all<Row>()).results;
const accounts = async () => (await db.prepare(`SELECT id FROM accounts ORDER BY id`).all<{ id: string }>()).results.map((row) => row.id);
const storeOf = (id: string) => workerEnv.USER.get(workerEnv.USER.idFromName(id));
/** 入れ物の中に、表が、いくつあるか（口を通さない）。 */
const tablesIn = (id: string) => runInDurableObject(storeOf(id), (_instance, state) => state.storage.sql.exec<{ n: number }>(`SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name LIKE 'sync\\_%' ESCAPE '\\'`).one().n);

/** 退会の予約があり、入れ物に中身のある人。`dueIn` は、期限までの時間。 */
async function leaver(name: string, dueIn: number, erasingAt: number | null = null): Promise<string> {
  const id = `acc-scheduled-${run}-${name}`;
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, ?, ?, ?)`).bind(id, `discord-${id}`, NOW, NOW).run();
  await db.prepare(`INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) VALUES (?, ?, ?, ?)`).bind(id, NOW - 7 * DAY, NOW + dueIn, erasingAt).run();
  const stub = storeOf(id);
  await stub.linkDevice('device-1', RUNNING);
  const { request } = outgoing(SYNC_KINDS, edit(SYNC_KINDS, newMemoryDevice('device-1'), 'firstTimes', FIRST_TIMES_ID, { marks: ['a'] }));
  expect(await stub.sync(new TextEncoder().encode(JSON.stringify(request)), RUNNING)).toMatchObject({ ok: true });
  return id;
}

/** 起きたこと（共有のデータの、変える文・入れ物の口）を、順に書き留める縛り。`failing` の人の入れ物は、消せない。 */
function watching(rest: Partial<ScheduledBindings> = {}, failing: readonly string[] = []) {
  const happened: string[] = [];
  const DB: SharedDb = {
    prepare: (sql) => {
      if (/^\s*(INSERT|UPDATE|DELETE)\b/.test(sql)) happened.push(sql.replace(/^\s*(\w+)(?: FROM| INTO)? (\w+).*$/s, '$1 $2'));
      return db.prepare(sql);
    },
    batch: (statements) => db.batch(statements),
  };
  const USER: UserStores = {
    idFromName: (name) => name,
    get: (id: unknown) => {
      const name = String(id);
      const no = () => Promise.reject(new Error('unexpected'));
      const stub: UserStoreStub = {
        sync: no,
        linkDevice: no,
        unlinkDevice: no,
        listDevices: no,
        eraseCopy: no,
        keepCopy: no,
        holdSync: no,
        releaseSync: no,
        copyState: no,
        rewindCopy: no,
        wipe: async () => {
          happened.push(`wipe ${name}`);
          if (failing.includes(name)) throw new Error(SECRET);
          await storeOf(name).wipe();
        },
      };
      return stub;
    },
  };
  return { happened, env: { DB, USER, CUTS: workerEnv.CUTS, BACKUPS: workerEnv.BACKUPS, ...QUIET_WATCH, ...rest } satisfies ScheduledBindings as ScheduledBindings };
}

beforeAll(async () => {
  await shared.check({ DB: db });
});

beforeEach(async () => {
  run += 1;
  // 1日に1回の段が動く時は、避ける（その段は、記録の組で、時刻を決めて見る）。
  NOW = Date.now() - (new Date().getUTCHours() === DAILY_HOUR ? 2 * 60 * 60 * 1000 : 0);
  for (const table of ['accounts', 'invitations', 'suspensions', 'admin_log', 'pulse']) await db.prepare(`DELETE FROM ${table}`).run();
  await forgetCuts();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('退会の期限が来た人を、消す', () => {
  test('入れ物を消してから、共有のデータの行を消す。期限の前の人・予約の無い人は、変わらない', async () => {
    const gone = await leaver('gone', 0);
    const later = await leaver('later', 1);
    const none = await leaver('none', -1);
    await db.prepare(`DELETE FROM withdrawals WHERE account_id = ?`).bind(none).run();
    const { env, happened } = watching();
    await runScheduled(env, NOW);
    expect(await accounts()).toStrictEqual([later, none]);
    expect(await rows()).toStrictEqual([{ account_id: later, due_at: NOW + 1, erasing_at: null }]);
    expect([await tablesIn(gone), await tablesIn(later), await tablesIn(none)].map((n) => n > 0)).toStrictEqual([false, true, true]);
    // 順：取る → 入れ物 → 共有のデータ（予約の行が消えるのは、いちばん後ろ）。
    const at = (what: string) => happened.indexOf(what);
    expect(at('UPDATE withdrawals')).toBeLessThan(at(`wipe ${gone}`));
    expect(at(`wipe ${gone}`)).toBeLessThan(at('DELETE accounts'));
    expect(happened.filter((what) => what.startsWith('wipe'))).toStrictEqual([`wipe ${gone}`]);
  });

  test('することが無ければ、何も消さない。何回動いても・重なって動いても、同じ結果', async () => {
    await runScheduled(watching().env, NOW);
    const gone = await leaver('gone', -1);
    const stays = await leaver('stays', DAY);
    await Promise.all([runScheduled(watching().env, NOW), runScheduled(watching().env, NOW), runScheduled(watching().env, NOW + 1)]);
    await runScheduled(watching().env, NOW + 2);
    expect(await accounts()).toStrictEqual([stays]);
    expect([await tablesIn(gone), (await tablesIn(stays)) > 0]).toStrictEqual([0, true]);
  });

  test('入れ物を消せなければ、その人の行は、消し始めた印の付いたまま残る。ほかの人は、消える。終えてから、決まった文の例外を投げる。次の回が、やり直す', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const stuck = await leaver('a-stuck', -2);
    const gone = await leaver('b-gone', -1);
    const caught = await runScheduled(watching({}, [stuck]).env, NOW).then(
      () => null,
      (thrown: unknown) => thrown,
    );
    expect(caught).toBeInstanceOf(Error);
    expect(String((caught as Error).stack)).not.toContain(SECRET);
    expect(error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(error.mock.calls)).toContain('scheduled failed');
    expect(JSON.stringify(error.mock.calls)).not.toContain(SECRET);
    expect(await accounts()).toStrictEqual([stuck]);
    expect(await tablesIn(gone)).toBe(0);
    expect(await rows()).toStrictEqual([{ account_id: stuck, due_at: NOW - 2, erasing_at: NOW }]);
    // このあいだ、本人は、取り消せない。
    const account = await readSession(db, await startSession(db, stuck, EPOCH, NOW), EPOCH, NOW);
    if (account === null) throw new Error('not signed in');
    expect(await cancelWithdrawal({ CUTS: workerEnv.CUTS }, db, account, NOW)).toBe(false);
    await runScheduled(watching().env, NOW + 1);
    expect(await accounts()).toStrictEqual([]);
    expect(await tablesIn(stuck)).toBe(0);
  });

  test('入れ物を消したあと、共有のデータの行を消せなければ、行が、印の付いたまま残り、次の回が、やり直す', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const gone = await leaver('gone', -1);
    const { env } = watching();
    const failing: SharedDb = { prepare: (sql) => (env.DB as SharedDb).prepare(sql), batch: () => Promise.reject(new Error(SECRET)) };
    await expect(runScheduled({ ...env, DB: failing }, NOW)).rejects.toThrow();
    expect(await accounts()).toStrictEqual([gone]);
    expect(await tablesIn(gone)).toBe(0);
    expect((await rows())[0]?.erasing_at).toBe(NOW);
    await runScheduled(env, NOW + 1);
    expect(await accounts()).toStrictEqual([]);
  });

  test(
    `1回に消すのは、${WITHDRAWALS_PER_RUN} 人まで。残りは、次の回`,
    async () => {
      for (let i = 0; i < WITHDRAWALS_PER_RUN + 2; i++) await leaver(`many-${String(i).padStart(2, '0')}`, -1);
      await runScheduled(watching().env, NOW);
      expect(await accounts()).toHaveLength(2);
      await runScheduled(watching().env, NOW + 1);
      expect(await accounts()).toHaveLength(0);
    },
    D1_HEAVY_MS,
  );
});

describe('止める切り替え（DK-0065）', () => {
  test('取り消す道が止まる値なら、期限が来ていても、だれも消さず、消す時刻を、今から7日あとへずらす。入れ物にも、期限の過ぎた止めの行にも、触らない。解けたら、ずらした期限で、消す', async () => {
    const id = await leaver('one', -1);
    await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES ('1', ?, ?)`).bind(NOW - 2, NOW - 1).run();
    for (const [i, HALT] of ['all', 'site', 'withdrawal', 'login', 'session', 'later, withdrawal', 'nope'].entries()) {
      const { env, happened } = watching({ HALT });
      await runScheduled(env, NOW + i);
      expect(happened, HALT).toStrictEqual([...(HALT.includes('withdrawal') ? [] : ['UPDATE records']), 'UPDATE withdrawals', 'INSERT pulse']);
      expect(await rows(), HALT).toStrictEqual([{ account_id: id, due_at: NOW + i + WITHDRAW_WAIT_MS, erasing_at: null }]);
    }
    expect((await db.prepare(`SELECT discord_id FROM suspensions`).all()).results).toHaveLength(1);
    const due = NOW + 6 + WITHDRAW_WAIT_MS;
    await runScheduled(watching().env, due - 1);
    expect(await accounts()).toStrictEqual([id]);
    await runScheduled(watching().env, due);
    expect(await accounts()).toStrictEqual([]);
  });

  test('ほかの機能・あとでよい機能だけを止める値（later・admin・sync）では、消す', async () => {
    for (const HALT of ['later', 'admin', 'sync', 'off', '']) {
      const id = await leaver(`halt-${HALT}`, -1);
      await runScheduled(watching({ HALT }).env, NOW);
      expect(await accounts(), HALT).not.toContain(id);
    }
  });

  test('写しを消す予約（DK-0079）と重なっていて、どちらも期限を過ぎていても、本人が取り消すのに通る道の、どれかが止まっているあいだは、どちらの期限でも、写しは、消えない。解けたあと、両方を取り消すと、写しは、そのまま', async () => {
    for (const HALT of ['login', 'withdrawal', 'session', 'site']) {
      const id = await leaver(`both-${HALT}`, -1);
      const stub = storeOf(id);
      await stub.eraseCopy(RUNNING);
      /** 入れ物に渡された値の、止める切り替えを、差し替える。 */
      const halting = (value: unknown) =>
        runInDurableObject(stub, (instance) => {
          const held = instance as unknown as { env: Record<string, unknown> };
          held.env = { ...held.env, HALT: value };
        });
      // 写しの予約も、期限を過ぎた（表を、じかに書き換える）。
      await runInDurableObject(stub, (_instance, state) => void state.storage.sql.exec(`UPDATE copy_erasure SET due_at = requested_at`));
      await halting(HALT);
      expect(await runDurableObjectAlarm(stub), HALT).toBe(true);
      await runScheduled(watching({ HALT }).env, NOW);
      expect(await runInDurableObject(stub, (_instance, state) => state.storage.sql.exec<{ n: number }>(`SELECT count(*) AS n FROM sync_groups`).one().n), HALT).toBe(1);
      await halting(undefined);
      const account = await readSession(db, await startSession(db, id, EPOCH, NOW), EPOCH, NOW);
      if (account === null) throw new Error('not signed in');
      expect(await cancelWithdrawal({ CUTS: workerEnv.CUTS }, db, account, NOW), HALT).toBe(true);
      expect(await stub.keepCopy(RUNNING), HALT).toBe(true);
      expect((await stub.listDevices(RUNNING)).devices, HALT).toHaveLength(1);
    }
  });

  test('消し始めたあとで落ちた分は、止まっているあいだは、そのまま残り、解けたら、片付く', async () => {
    const id = await leaver('begun', -2, NOW - 1);
    await runScheduled(watching({ HALT: 'site' }).env, NOW);
    expect(await rows()).toStrictEqual([{ account_id: id, due_at: NOW - 2, erasing_at: NOW - 1 }]);
    await runScheduled(watching().env, NOW + 1);
    expect(await accounts()).toStrictEqual([]);
  });
});

test('断られてから 30 日を過ぎた、記録の申請を消す。待っている申請は、残る', async () => {
  const day = 24 * 60 * 60 * 1000;
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-asking', '1', 1, 1)`).run();
  for (const [id, declinedAt] of [['old', NOW - 30 * day], ['new', NOW - 30 * day + 1], ['waiting', null]] as const) {
    await db.prepare(`INSERT INTO record_requests (id, account_id, sent_key, core, extras, total_ms, bytes, revision, asked_at, declined_at) VALUES (?1, 'acc-asking', ?1, '{}', '{}', 1, 4, 1, 1, ?2)`).bind(id, declinedAt).run();
  }
  await runScheduled(watching().env, NOW);
  expect((await db.prepare(`SELECT id FROM record_requests ORDER BY id`).all()).results).toStrictEqual([{ id: 'new' }, { id: 'waiting' }]);
});

test('期限の過ぎた、利用を止める行を消す（効いている止めは、残る）。操作の履歴の番号の欄は、残す長さが null のあいだ、空にしない', async () => {
  await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES ('1', 1, ?), ('2', 1, ?), ('3', 1, NULL)`).bind(NOW, NOW + 1).run();
  await db.prepare(`INSERT INTO admin_log (at, actor, action, account_id, discord_id, ends_at) VALUES (1, 'acc-admin', 'suspend', NULL, '1', 2)`).run();
  await runScheduled(watching().env, NOW);
  expect((await db.prepare(`SELECT discord_id FROM suspensions ORDER BY discord_id`).all()).results).toStrictEqual([{ discord_id: '2' }, { discord_id: '3' }]);
  expect((await db.prepare(`SELECT discord_id FROM admin_log`).all()).results).toStrictEqual([{ discord_id: '1' }]);
});

test('共有のデータの縛りが無い・読めないときは、投げる（何も消さない）。渡された値が無くても、投げる', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const { env, happened } = watching();
  delete (env as { DB?: SharedDb }).DB;
  await expect(runScheduled(env, NOW)).rejects.toThrow();
  await expect(runScheduled(undefined, NOW)).rejects.toThrow();
  expect(happened).toStrictEqual([]);
});

describe('切ったもの・消したものの記録（DK-0083）', () => {
  const cuts = async () => [...(await listCuts(workerEnv))];
  /** 記録の入れ物の、返らない口がある回を始めて、その口（`at`）を呼ぶ所まで待つ。その回は、そこから進まない。 */
  const stuck = async (at: 'note' | 'sweep', rest: Partial<ScheduledBindings> = {}): Promise<string[]> => {
    const { env, happened } = watching(rest);
    const broken: Broken = { [at]: 'hangs' };
    let ended = false;
    void runScheduled({ ...env, CUTS: watchedCuts(workerEnv.CUTS, broken, happened).CUTS }, NOW).finally(() => (ended = true));
    await vi.waitFor(() => expect(happened).toContain(`cuts ${at}`), { timeout: 10_000 });
    expect(ended).toBe(false);
    return happened;
  };

  test('消す前に、消し始めたことを、記録に入れる（その回の人を、1回で）。順：取る → 記録 → 入れ物 → 共有のデータ', async () => {
    const ids = [await leaver('a', -2), await leaver('b', -1)];
    const { env, happened } = watching();
    const seen = watchedCuts(workerEnv.CUTS, {}, happened);
    await runScheduled({ ...env, CUTS: seen.CUTS }, NOW);
    expect(await cuts()).toStrictEqual(ids.map((id) => ({ kind: 'erase', id, at: NOW, until: null })));
    // 足すものは、もう無い（予約の行ごと、消えた）。
    const ERASED = ['DELETE invitations', 'DELETE records', 'UPDATE public_route_ids', 'DELETE accounts'];
    expect(happened).toStrictEqual(['cuts seen', 'INSERT pulse', 'cuts saw', 'UPDATE withdrawals', 'cuts note', `wipe ${ids[0]}`, ...ERASED, `wipe ${ids[1]}`, ...ERASED, 'DELETE suspensions', 'DELETE record_requests', 'UPDATE records', 'cuts sweep']);
  });

  test('記録に書けなければ、だれも消さない（入れ物も、共有のデータも）。ほかは続けて、終えてから投げる。書けるようになった次の回が、消す', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const id = await leaver('one', -1);
    await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES ('1', 1, 2)`).run();
    const { env, happened } = watching({ CUTS: watchedCuts(workerEnv.CUTS, { note: 'fails' }).CUTS });
    await expect(runScheduled(env, NOW)).rejects.toThrow();
    expect(happened.some((what) => what.startsWith('wipe'))).toBe(false);
    expect(await accounts()).toStrictEqual([id]);
    expect(await tablesIn(id)).toBeGreaterThan(0);
    expect((await db.prepare(`SELECT discord_id FROM suspensions`).all()).results).toStrictEqual([]);
    expect(new Set(error.mock.calls.map((call) => call[0] as string))).toStrictEqual(new Set(['scheduled failed']));
    await runScheduled(watching().env, NOW + 1);
    expect([await accounts(), await tablesIn(id)]).toStrictEqual([[], 0]);
  });

  test('止まっているあいだも、消す時刻をずらしたあとに、書けなかった分を入れ直す。掃除は、しない。解けたら、掃除する', async () => {
    const id = await leaver('one', DAY);
    const old = { kind: 'revoke', id: 'old', at: NOW - CUT_KEEP_MS, until: null } as const;
    await mustNote(workerEnv, [old]);
    const waiting = { kind: 'withdraw', id, at: NOW - 7 * DAY, until: NOW + WITHDRAW_WAIT_MS };
    await runScheduled(watching({ HALT: 'site' }).env, NOW);
    expect(await cuts()).toStrictEqual([old, waiting]);
    await runScheduled(watching().env, NOW + 1);
    expect(await cuts()).toStrictEqual([waiting]);
  });

  test('入れ直しが落ちても、記録の掃除まで、続ける。最後に投げる', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await mustNote(workerEnv, [{ kind: 'revoke', id: 'old', at: NOW - CUT_KEEP_MS, until: null }]);
    await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES ('1', ?1, 2), ('2', ?1, NULL)`).bind(NOW).run();
    await expect(runScheduled(watching({ CUTS: watchedCuts(workerEnv.CUTS, { note: 'fails' }).CUTS }).env, NOW)).rejects.toThrow();
    expect((await db.prepare(`SELECT discord_id FROM suspensions`).all()).results).toStrictEqual([{ discord_id: '2' }]);
    expect(await cuts()).toStrictEqual([]);
  });

  test('止まっているあいだに、記録の入れ物が返らなくても、消す時刻は、ずれている。開けたあとの回で、消えない。ずらした時刻が来たら、消える', async () => {
    const id = await leaver('one', -1);
    expect(await stuck('note', { HALT: 'site' })).toStrictEqual(['UPDATE records', 'UPDATE withdrawals', 'cuts seen', 'INSERT pulse', 'cuts saw', 'cuts note']);
    expect(await rows()).toStrictEqual([{ account_id: id, due_at: NOW + WITHDRAW_WAIT_MS, erasing_at: null }]);
    for (const now of [NOW + 1, NOW + WITHDRAW_WAIT_MS - 1]) {
      await runScheduled(watching().env, now);
      expect(await accounts()).toStrictEqual([id]);
      expect(await tablesIn(id)).toBeGreaterThan(0);
    }
    await runScheduled(watching().env, NOW + WITHDRAW_WAIT_MS);
    expect([await accounts(), await tablesIn(id)]).toStrictEqual([[], 0]);
  });

  test('止まっているあいだに、ずらすのが落ちても、書けなかった分は、入れ直す。最後に投げる', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const id = await leaver('one', DAY);
    const { env } = watching({ HALT: 'site' });
    const DB: SharedDb = { prepare: (sql) => (sql.startsWith('UPDATE withdrawals') ? db.prepare('SELECT nothing FROM nowhere') : db.prepare(sql)), batch: (statements) => db.batch(statements) };
    await expect(runScheduled({ ...env, DB }, NOW)).rejects.toThrow();
    expect(await cuts()).toStrictEqual([{ kind: 'withdraw', id, at: NOW - 7 * DAY, until: NOW + DAY }]);
  });

  test('止まっていない回で、記録の入れ物が返らないとき：消す人がいれば、だれも消さずに、そこで止まる（次の回が消す）。いなければ、共有のデータの片付けは、済んでいる', async () => {
    const stopped = async () => (await db.prepare(`SELECT discord_id FROM suspensions`).all()).results.length;
    await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES ('1', 1, 2)`).run();
    const due = await leaver('due', -1);
    const PULSE = ['cuts seen', 'INSERT pulse', 'cuts saw'];
    expect(await stuck('note')).toStrictEqual([...PULSE, 'UPDATE withdrawals', 'cuts note']);
    expect([await accounts(), (await tablesIn(due)) > 0, await stopped()]).toStrictEqual([[due], true, 1]);
    await runScheduled(watching().env, NOW + 1);
    expect([await accounts(), await tablesIn(due), await stopped()]).toStrictEqual([[], 0, 0]);
    await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES ('1', 1, 2)`).run();
    const later = await leaver('later', DAY);
    expect(await stuck('note')).toStrictEqual([...PULSE, 'UPDATE withdrawals', 'DELETE suspensions', 'DELETE record_requests', 'UPDATE records', 'cuts note']);
    expect(await stuck('sweep')).toStrictEqual([...PULSE, 'UPDATE withdrawals', 'DELETE suspensions', 'DELETE record_requests', 'UPDATE records', 'cuts note', 'cuts sweep']);
    expect([await accounts(), await stopped()]).toStrictEqual([[later], 0]);
  });
});

describe('共有のデータの印（DK-0090）', () => {
  const at = async () => (await readPulse(db))?.at;
  const over = async () => (await db.prepare(`SELECT discord_id FROM suspensions`).all()).results.length === 0;
  beforeEach(async () => {
    await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES ('1', 1, 2)`).run();
  });

  test('毎回、進む（止まっている回でも）', async () => {
    for (const [i, HALT] of ['', 'site', 'all', 'withdrawal'].entries()) {
      await runScheduled(watching({ HALT }).env, NOW + i);
      expect(await at(), HALT).toBe(NOW + i);
    }
  });

  test('前の時点に戻っていたら・中身を失っていたら：だれも消さず、ほかの行にも触らず、予約をずらして、記録に足し、投げる。止めていれば、投げない（戻している途中）。機能だけを止めていても、投げる', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { env } = watching();
    await runScheduled(env, NOW - DAY);
    const then = await snapshot(db);
    await runScheduled(env, NOW - DAY + 1);
    const id = await leaver('one', -1);
    await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES ('1', 1, 2)`).run();
    const [pulse] = then.filter(([name]) => name === 'pulse');
    for (const back of [pulse?.[1] ?? [], []]) {
      await restore(db, [['pulse', back]]);
      const seen = watching();
      await expect(runScheduled(seen.env, NOW)).rejects.toThrow('failed');
      expect(seen.happened).toStrictEqual(['INSERT pulse', 'UPDATE withdrawals', 'UPDATE records']);
      expect(await rows()).toStrictEqual([{ account_id: id, due_at: NOW + WITHDRAW_WAIT_MS, erasing_at: null }]);
      expect([(await listCuts(workerEnv)).map(({ kind }) => kind), await tablesIn(id) > 0, await over()]).toStrictEqual([['withdraw'], true, false]);
      await expect(runScheduled(watching({ HALT: 'withdrawal' }).env, NOW)).rejects.toThrow('failed');
      error.mockClear();
      await runScheduled(watching({ HALT: 'site' }).env, NOW);
      expect(error).not.toHaveBeenCalled();
      await db.prepare(`UPDATE withdrawals SET due_at = ?`).bind(NOW - 1).run();
    }
  });

  test('印を確かめられない（記録の入れ物が落ちる・返らない・縛りが無い）回は、だれも消さず、消し始めた印も付けない。ほかの片付けは、済む。最後に投げる。確かめられた次の回が、消す', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const id = await leaver('one', -1);
    for (const [name, broken] of Object.entries({ fails: watchedCuts(workerEnv.CUTS, { seen: 'fails' }), saw: watchedCuts(workerEnv.CUTS, { saw: 'fails' }) })) {
      await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES ('1', 1, 2) ON CONFLICT DO NOTHING`).run();
      await expect(runScheduled(watching({ CUTS: broken.CUTS }).env, NOW), name).rejects.toThrow('failed');
      expect([await rows(), await over()], name).toStrictEqual([[{ account_id: id, due_at: NOW - 1, erasing_at: null }], true]);
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES ('1', 1, 2)`).run();
      const seen = watchedCuts(workerEnv.CUTS, { seen: 'hangs' });
      let ended: unknown = null;
      const running = runScheduled(watching({ CUTS: seen.CUTS }).env, NOW).catch((thrown: unknown) => (ended = thrown));
      while (!seen.happened.includes('cuts seen')) await scheduler.wait(1);
      await vi.advanceTimersByTimeAsync(PULSE_WAIT_MS - 1);
      expect(await over()).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await running;
      expect(ended).toBeInstanceOf(Error);
    } finally {
      vi.useRealTimers();
    }
    expect([await rows(), await over()]).toStrictEqual([[{ account_id: id, due_at: NOW - 1, erasing_at: null }], true]);
    await runScheduled(watching().env, NOW + 1);
    expect(await accounts()).toStrictEqual([]);
  });
});

describe('週ごとの写し（DK-0084）', () => {
  const taken = async () => (await listBackups(workerEnv, { account: 'acc-admin' } as Admin, NOW)).backups.map(({ takenAt }) => takenAt);
  beforeEach(async () => {
    await forgetBackups();
  });

  test('1回めで取る。取るのは、ほかの段より先に始める。次の回は、1週間たつまで、取らない', async () => {
    const happened: string[] = [];
    const { env } = watching({ BACKUPS: watchedBackups(workerEnv.BACKUPS, {}, happened), CUTS: watchedCuts(workerEnv.CUTS, {}, happened).CUTS });
    await runScheduled(env, NOW);
    expect(happened).toStrictEqual(['backups visit', 'cuts seen', 'cuts saw', 'cuts sweep']);
    await runScheduled(env, NOW + DAY);
    expect(await taken()).toStrictEqual([NOW]);
    await runScheduled(env, NOW + 7 * DAY);
    expect(await taken()).toStrictEqual([NOW + 7 * DAY, NOW]);
  });

  test('サイトを止めているあいだは、取らない。退会だけを止めているあいだは、取る', async () => {
    await runScheduled(watching({ HALT: 'site' }).env, NOW);
    expect(await taken()).toStrictEqual([]);
    await runScheduled(watching({ HALT: 'withdrawal' }).env, NOW);
    expect(await taken()).toStrictEqual([NOW]);
  });

  test('写しが落ちても・縛りが無くても、ほかの段は、終わりまで行う（止まっている回でも）。最後に投げる', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const [i, BACKUPS] of [watchedBackups(workerEnv.BACKUPS, { visit: 'fails' }), undefined].entries()) {
      const gone = await leaver(`gone-${i}`, -1);
      const { env } = watching();
      const { BACKUPS: _real, ...rest } = env;
      const broken = BACKUPS === undefined ? rest : { ...rest, BACKUPS };
      await expect(runScheduled({ ...broken, HALT: 'site' }, NOW - 8 * DAY)).rejects.toThrow('failed');
      await expect(runScheduled(broken, NOW)).rejects.toThrow('failed');
      expect([await accounts(), await tablesIn(gone)]).toStrictEqual([[], 0]);
    }
    expect(error.mock.calls.map((call) => call[0] as string)).toStrictEqual(Array(4).fill('scheduled failed'));
  });

  test('写しの入れ物が返らなくても、ほかの段は、済んでいる', async () => {
    const gone = await leaver('gone', -1);
    await mustNote(workerEnv, [{ kind: 'revoke', id: 'old', at: NOW - CUT_KEEP_MS, until: null }]);
    const happened: string[] = [];
    const { env } = watching({ BACKUPS: watchedBackups(workerEnv.BACKUPS, { visit: 'hangs' }), CUTS: watchedCuts(workerEnv.CUTS, {}, happened).CUTS });
    let ended = false;
    void runScheduled(env, NOW).finally(() => (ended = true));
    // 記録の掃除は、ほかの段の、いちばん後ろ。
    await vi.waitFor(async () => expect((await listCuts(workerEnv)).some((cut) => cut.id === 'old')).toBe(false), { timeout: 10_000 });
    expect(happened).toContain('cuts sweep');
    expect([await accounts(), await tablesIn(gone), ended]).toStrictEqual([[], 0, false]);
  });

  test('ほかの段が返らなくても、写しは、取れる（消す前の記録で止まった回・サイトのほかを止めている回）', async () => {
    for (const [i, HALT] of [undefined, 'withdrawal'].entries()) {
      await leaver(`due-${i}`, i === 0 ? -1 : DAY);
      const at = NOW + i * 7 * DAY;
      void runScheduled(watching({ CUTS: watchedCuts(workerEnv.CUTS, { note: 'hangs' }).CUTS, ...(HALT === undefined ? {} : { HALT }) }).env, at);
      await vi.waitFor(async () => expect((await taken())[0]).toBe(at), { timeout: 10_000 });
    }
  });
});

describe('ゲームの表の取得元を、見に行く（DK-0101）', () => {
  /** 声をかけられた時刻と、強いて見に行けと言われたかを、書き留める入れ物。 */
  function called(answer: () => Promise<CatalogFailure | null> = () => Promise.resolve(null)) {
    const visits: [number, boolean][] = [];
    const visit = (now: number, force: boolean) => {
      visits.push([now, force]);
      return answer();
    };
    const CATALOG: CatalogBindings['CATALOG'] = { idFromName: (name) => name, get: () => ({ visit }) };
    return { visits, CATALOG };
  }

  test('毎回、声をかける（見に行く時かは、入れ物が決める）。同期や管理を止めていても、かける', async () => {
    for (const HALT of [undefined, 'sync,admin']) {
      const { visits, CATALOG } = called();
      await runScheduled(watching({ CATALOG, ...(HALT === undefined ? {} : { HALT }) }).env, NOW);
      expect(visits).toStrictEqual([[NOW, false]]);
    }
  });

  test('表を止めている・あとでよいものを休んでいる・退会を止めている・サイトを止めている・読めない値のあいだは、かけない', async () => {
    for (const HALT of ['catalog', 'later', 'withdrawal', 'site', 'all', '???']) {
      const { visits, CATALOG } = called();
      await runScheduled(watching({ CATALOG, HALT }).env, NOW);
      expect(visits, HALT).toStrictEqual([]);
    }
  });

  test('取得元が落ちていても、この回は、失敗にしない（様子に残っている）', async () => {
    for (const failure of ['unreachable', 'broken', 'jump'] as const) {
      const { visits, CATALOG } = called(() => Promise.resolve(failure));
      await runScheduled(watching({ CATALOG }).env, NOW);
      expect(visits).toHaveLength(1);
    }
  });

  test('入れ物が落ちる・縛りが無いときは、ほかの段を済ませて、写しも取ってから、投げる', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const [i, CATALOG] of [called(() => Promise.reject(new Error(SECRET))).CATALOG, undefined].entries()) {
      await forgetBackups();
      const gone = await leaver(`gone-${i}`, -1);
      const { CATALOG: _quiet, ...rest } = watching().env;
      await expect(runScheduled(CATALOG === undefined ? rest : { ...rest, CATALOG }, NOW)).rejects.toThrow('failed');
      expect([await accounts(), await tablesIn(gone), (await listBackups(workerEnv, { account: 'acc-admin' } as Admin, NOW)).backups.length]).toStrictEqual([[], 0, 1]);
    }
    expect(error.mock.calls.map((call) => call[0] as string)).toStrictEqual(Array(2).fill('scheduled failed'));
    expect(JSON.stringify(error.mock.calls)).not.toContain(SECRET);
  });
});

describe('ボタンの分（DK-0159）', () => {
  const visits = async () => (await listBackups(workerEnv, { account: 'acc-admin' } as Admin, NOW)).backups.length;
  const openAt = async () => (await seenOf(workerEnv)).openAt;
  const at = async () => (await readPulse(db))?.at;
  /** 取り下げて、消す時刻が過ぎた記録を、1つ置く。 */
  const dropped = async () => {
    await forgetRecords(db);
    const id = await published(db, await runnerPerson(db, 'acc-dropper', 'discord-dropper', 'Aki'));
    await db.prepare(`UPDATE records SET dropped_at = ?1, due_at = ?2 WHERE id = ?3`).bind(NOW - 8 * DAY, NOW - 1, id).run();
  };
  const dues = async () => (await db.prepare(`SELECT due_at FROM records`).all<{ due_at: number }>()).results.map((row) => row.due_at);
  beforeEach(async () => {
    await forgetBackups();
  });
  afterEach(async () => {
    await forgetRecords(db);
  });
  /** 止める物を読む文だけを、差し替えた縛り。 */
  const buttons = (answer: FakeStops['answer'], rest: Partial<ScheduledBindings> = {}) => {
    const happened: string[] = [];
    const watched = watching({ BACKUPS: watchedBackups(workerEnv.BACKUPS, {}, happened), CUTS: watchedCuts(workerEnv.CUTS, {}, happened).CUTS, ...rest });
    const fake = stoppedDb(watched.env.DB ?? db, { answer });
    return { reads: fake.reads, happened, changed: watched.happened, env: { ...watched.env, DB: fake.DB } };
  };

  test('ボタンで止めていれば、HALT と同じに、消さずに、消す時刻をずらす。退会に関わらない機能なら、いつもどおり。読むのは、1回だけ', async () => {
    for (const [name, erases, postponed] of [['site', false, true], ['withdrawal', false, true], ['nope', false, true], ['records', true, false], ['sync', true, false]] as const) {
      const id = await leaver(`button-${name}`, -1);
      const { env, reads } = buttons([name]);
      await runScheduled(env, NOW);
      expect(reads(), name).toBe(1);
      expect((await accounts()).includes(id), name).toBe(!erases);
      if (postponed) expect(await rows(), name).toStrictEqual([{ account_id: id, due_at: NOW + WITHDRAW_WAIT_MS, erasing_at: null }]);
      await db.prepare(`DELETE FROM accounts`).run();
      await db.prepare(`DELETE FROM withdrawals`).run();
    }
    // 本物の表でも。
    const id = await leaver('real', -1);
    await db.prepare(`INSERT INTO site_stops (name, stopped_at) VALUES ('site', ?)`).bind(NOW).run();
    await runScheduled(watching().env, NOW);
    expect([await accounts(), await rows(), await visits()]).toStrictEqual([[id], [{ account_id: id, due_at: NOW + WITHDRAW_WAIT_MS, erasing_at: null }], 1]);
    expect((await listCuts(workerEnv)).map(({ kind, id: name }) => [kind, name])).toContainEqual(['site-stop', 'site']);
    await db.prepare(`DELETE FROM site_stops`).run();
  });

  test('取り下げた記録だけを戻せないあいだは、その記録だけを残して、消す時刻をずらす', async () => {
    await dropped();
    const id = await leaver('one', -1);
    await runScheduled(buttons(['own-records']).env, NOW);
    expect(await accounts()).not.toContain(id);
    expect((await dues()).every((due) => due > NOW)).toBe(true);
    expect(await dues()).toHaveLength(1);
  });

  test('分からない回（落ちる・返らない）は、印と、入れ直しだけ。だれも消さず、消す時刻も動かさず、写しにも、取得元にも声をかけず、開けているとも覚えない。失敗として投げる。読めた次の回が、消す', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await dropped();
    const id = await leaver('one', -1);
    await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES ('1', 1, 2)`).run();
    const asked: unknown[] = [];
    const CATALOG: CatalogBindings['CATALOG'] = { idFromName: (name) => name, get: () => ({ visit: (...args: unknown[]) => (asked.push(args), Promise.resolve(null)) }) };
    for (const [i, answer] of (['fails', 'hangs'] as const).entries()) {
      error.mockClear();
      const { env, reads, happened, changed } = buttons(answer, { CATALOG });
      await expect(runScheduled(env, NOW + i), answer).rejects.toThrow('failed');
      expect(reads(), answer).toBe(1);
      expect(happened, answer).toStrictEqual(['cuts seen', 'cuts saw', 'cuts note']);
      expect(changed, answer).toStrictEqual(['INSERT pulse']);
      expect([(await accounts()).includes(id), await rows(), (await tablesIn(id)) > 0], answer).toStrictEqual([true, [{ account_id: id, due_at: NOW - 1, erasing_at: null }], true]);
      expect([await dues(), await at(), await openAt(), await visits(), asked], answer).toStrictEqual([[NOW - 1], NOW + i, null, 0, []]);
      expect((await db.prepare(`SELECT discord_id FROM suspensions`).all()).results, answer).toHaveLength(1);
      expect(error.mock.calls.map((call) => call[0] as string), answer).toStrictEqual(['stops failed']);
    }
    await runScheduled(buttons([]).env, NOW + 2);
    expect(await accounts()).not.toContain(id);
    expect([await dues(), await openAt(), await visits()]).toStrictEqual([[], NOW + 2, 1]);
  });

  test('ボタンの分が分からなくても、HALT だけで止まると分かる分は、ずらす（退会・取り下げた記録）', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await dropped();
    const id = await leaver('one', -1);
    await expect(runScheduled(buttons('fails', { HALT: 'own-records' }).env, NOW)).rejects.toThrow('failed');
    expect((await dues())[0]).toBeGreaterThan(NOW);
    expect(await rows()).toStrictEqual([{ account_id: id, due_at: NOW - 1, erasing_at: null }]);
    await expect(runScheduled(buttons('fails', { HALT: 'withdrawal' }).env, NOW)).rejects.toThrow('failed');
    expect(await rows()).toStrictEqual([{ account_id: id, due_at: NOW + WITHDRAW_WAIT_MS, erasing_at: null }]);
    // HALT が全部を止めていれば、分からないことは無い（失敗にも、ならない）。
    await runScheduled(buttons('fails', { HALT: 'all' }).env, NOW);
    expect(await accounts()).toContain(id);
  });

  test('前の時点に戻っていても、分からない回は、「当て直さずに開けた」とは決めない（失敗は、読めなかったことの1つだけ）', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await runScheduled(buttons([]).env, NOW - DAY);
    const then = await snapshot(db);
    await runScheduled(buttons([]).env, NOW - DAY + 1);
    await restore(db, then.filter(([name]) => name === 'pulse'));
    await expect(runScheduled(buttons('fails').env, NOW)).rejects.toThrow('failed');
    expect(error.mock.calls.map((call) => call[0] as string)).toStrictEqual(['stops failed']);
  });
});

describe('Worker の入口（index.ts の scheduled）', () => {
  const ring = (env: ScheduledBindings, scheduledTime: number, ctx: ExecutionContext = createExecutionContext()) =>
    entrypoint.scheduled(createScheduledController({ scheduledTime: new Date(scheduledTime), cron: '23 * * * *' }) as Parameters<typeof entrypoint.scheduled>[0], env, ctx);

  test('動いた時刻（予定の時刻でなく）で、期限を見る', async () => {
    const gone = await leaver('gone', -1000);
    const stays = await leaver('stays', DAY);
    await ring(watching().env, NOW + 9 * DAY);
    expect(await accounts()).toStrictEqual([stays]);
    expect(await tablesIn(gone)).toBe(0);
  });

  test('落ちたら、投げる。`waitUntil` に渡した約束も、落ちる（載せた先の履歴に、失敗と記録されるように）', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const stuck = await leaver('stuck', -1000);
    const ctx = createExecutionContext();
    const given = vi.spyOn(ctx, 'waitUntil');
    await expect(ring(watching({}, [stuck]).env, NOW, ctx)).rejects.toThrow();
    expect(given).toHaveBeenCalledTimes(1);
    await expect(given.mock.calls[0]?.[0]).rejects.toThrow();
    await expect(waitOnExecutionContext(ctx)).rejects.toThrow();
  });
});
