import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { requestWithdrawal, WITHDRAW_WAIT_MS } from '../account/withdrawal.ts';
import { grant, revoke } from '../admin/admission.ts';
import { lift, suspend } from '../admin/measures.ts';
import { cancelWithdrawalOf } from '../admin/withdrawals.ts';
import { QUIET_WATCH } from '../catalog/fake-source.ts';
import { RUNNING, stopsBy } from '../fake-stops.ts';
import type { Admin } from '../login/admin.ts';
import { readSession, startSession } from '../login/session.ts';
import { runScheduled, type ScheduledBindings } from '../scheduled.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import type { UserStores } from '../user/stores.ts';
import { visitBackups } from './backups.ts';
import { listCuts } from './cuts.ts';
import { emptyShared, forgetBackups } from './fake-backups.ts';
import { forgetCuts, restore, type Snapshot, snapshot, watchedCuts } from './fake-cuts.ts';
import { beat } from './pulse.ts';
import { reapplyCuts } from './reapply.ts';
import { prepareRollback, restoreBackup } from './restore.ts';

// 復元の通し（SEC-DEC-0013・SEC-DEC-0014 の5。DK-0083・DK-0091）：操作 → 共有のデータを、前の時点に戻す → 記録を当て直す → サイトを
// 開けて、時刻で動く処理が回る。共有のデータ・記録・写し・利用者ごとの入れ物は、試験の実行環境の、本物。
// 事業者の巻き戻しの所だけは、中身を、取っておいたものに入れ替える作り物（巻き戻しそのものは、ここでは、試せない）。
// 道から、手順のとおりに通すのは、../api-recovery-drill.test.ts。

const db: SharedDb = env.DB;
const BY = { account: 'acc-admin' } as Admin;
const EPOCH = '2026-01-01';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** 時刻で動く処理を、何度も回す試験の、待ち時間の上限。 */
const LONG_MS = 30_000;
const OPEN: ScheduledBindings = { DB: env.DB, USER: env.USER, CUTS: env.CUTS, BACKUPS: env.BACKUPS, ...QUIET_WATCH };
const HALTED = { ...OPEN, HALT: 'site' };
let run = 0;
let SUNDAY = 0;
const idOf = (name: string) => `restore-${run}-${name}`;
const discordOf = (name: string) => `discord-${idOf(name)}`;
const storeOf = (name: string) => env.USER.get(env.USER.idFromName(idOf(name)));

/** 入室を許可された人。入れ物にも、中身がある。 */
async function member(name: string): Promise<void> {
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, ?, ?, ?)`).bind(idOf(name), discordOf(name), SUNDAY - DAY, SUNDAY - DAY).run();
  await storeOf(name).linkDevice('device-1', RUNNING);
}
async function withdraw(name: string, now: number, bindings: ScheduledBindings = OPEN): Promise<void> {
  const seen = await readSession(db, await startSession(db, idOf(name), EPOCH, now), EPOCH, now);
  if (seen === null) throw new Error('not signed in');
  await requestWithdrawal(bindings, db, seen, now);
}
const linkedIn = (name: string) => runInDurableObject(storeOf(name), (_instance, state) => state.storage.sql.exec<{ n: number }>(`SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'sync_devices'`).one().n);
/** その人の、今の様子。 */
async function stateOf(name: string): Promise<string> {
  const row = await db
    .prepare(`SELECT a.admitted_at AS admitted, w.due_at AS due, w.erasing_at AS erasing, EXISTS (SELECT 1 FROM suspensions AS s WHERE s.discord_id = ?2) AS stopped FROM accounts AS a LEFT JOIN withdrawals AS w ON w.account_id = a.id WHERE a.id = ?1`)
    .bind(idOf(name), discordOf(name))
    .first<{ admitted: number | null; due: number | null; erasing: number | null; stopped: number }>();
  if (row === null) return 'gone';
  return [row.admitted === null ? 'out' : 'in', ...(row.stopped === 1 ? ['stopped'] : []), ...(row.erasing !== null ? ['erasing'] : row.due !== null ? ['leaving'] : [])].join(' ');
}
/** 時刻で動く処理が回っていて、印のある、共有のデータの写し（巻き戻しで、戻る先）。 */
async function standing(now: number): Promise<Snapshot> {
  expect(await beat(OPEN, db, now, true)).toBe('level');
  return snapshot(db);
}
const states = async (names: readonly string[]) => Object.fromEntries(await Promise.all(names.map(async (name) => [name, await stateOf(name)] as const)));

beforeAll(async () => {
  await migrate(db);
});

beforeEach(async () => {
  run += 1;
  SUNDAY = Date.now();
  for (const table of ['accounts', 'suspensions', 'admin_log', 'invitations', 'pulse']) await db.prepare(`DELETE FROM ${table}`).run();
  await forgetCuts();
  await forgetBackups();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const NAMES = ['revoked', 'readmitted', 'stopped', 'lifted', 'leaving', 'stays', 'erased', 'plain'] as const;

/** 写しを取った日の様子を作り、写しを取ってから、次の日の操作をする。返すのは、その写し。 */
async function week() {
  for (const name of NAMES) await member(name);
  await withdraw('erased', SUNDAY - WITHDRAW_WAIT_MS + HOUR);
  await withdraw('stays', SUNDAY - DAY);
  await suspend(OPEN, db, BY, discordOf('lifted'), null, SUNDAY - DAY);
  await startSession(db, idOf('plain'), EPOCH, SUNDAY);
  const taken = await standing(SUNDAY);
  await visitBackups(OPEN, stopsBy(), SUNDAY);
  const monday = SUNDAY + DAY;
  await revoke(OPEN, db, BY, idOf('revoked'), monday);
  await revoke(OPEN, db, BY, idOf('readmitted'), monday);
  await db.prepare(`INSERT INTO applications (account_id, discord_name, applied_at) VALUES (?, '', ?)`).bind(idOf('readmitted'), monday + 1).run();
  await grant(OPEN, db, BY, idOf('readmitted'), monday + 2);
  await suspend(OPEN, db, BY, discordOf('stopped'), null, monday);
  await lift(OPEN, db, BY, discordOf('lifted'), monday);
  await withdraw('leaving', monday);
  await cancelWithdrawalOf(OPEN, db, BY, idOf('stays'), monday);
  await runScheduled(OPEN, monday + HOUR);
  return taken;
}
/** 操作のあとの、あるべき様子。 */
const AFTER = { revoked: 'out', readmitted: 'in', stopped: 'in stopped', lifted: 'in', leaving: 'in leaving', stays: 'in', erased: 'gone', plain: 'in' };

describe.each([
  ['次の日に、前の日の時点へ、巻き', 2 * DAY, 'rollback'],
  ['35日前の時点へ、巻き', 35 * DAY, 'rollback'],
  ['いちばん古い、週ごとの写し（35日前。DK-0084）から', 35 * DAY, 'backup'],
  ['データベースの表を失って、いちばん古い、週ごとの写しだけから', 35 * DAY, 'lost'],
] as const)('%s戻す', (_name, after, how) => {
  test(
    '当て直すと、切った人・止めた人・退会した人は、戻らない。退会を取り消した人は、消えない。開けたあとの、時刻で動く処理まで',
    async () => {
      const taken = await week();
      expect(await states(NAMES)).toStrictEqual(AFTER);
      const now = SUNDAY + after;
      // 戻すまでのあいだも、記録の入れ直しと掃除が、回っている（退会の期限が来た人は、消える）。
      await runScheduled(OPEN, now - HOUR);
      if (how === 'rollback') {
        expect(await prepareRollback(HALTED, BY, SUNDAY + 1, now - 1)).toStrictEqual({ noted: true, before: now - 1 });
        await restore(db, taken);
        // 戻しただけでは、戻ってしまう。
        expect(await states(NAMES)).toStrictEqual({ revoked: 'in', readmitted: 'in', stopped: 'in', lifted: 'in stopped', leaving: 'in', stays: 'in leaving', erased: 'in leaving', plain: 'in' });
        // 止めているあいだに、時刻で動く処理が回っても、だれも消えず、記録も弱まらない。
        const before = await listCuts(OPEN);
        await runScheduled(HALTED, now);
        expect((await listCuts(OPEN)).filter((cut) => before.some((one) => one.id === cut.id && one.kind === cut.kind))).toHaveLength(before.length);
        expect(await stateOf('erased')).toBe('in leaving');
        expect(await reapplyCuts(HALTED, BY, false, now + 1)).toMatchObject({ returned: 0 });
      } else {
        if (how === 'lost') await emptyShared(db);
        expect(await restoreBackup(HALTED, BY, { takenAt: SUNDAY, anyway: false }, now)).toMatchObject({ takenAt: SUNDAY, leftOut: [], applied: { returned: 0 }, prepared: how === 'lost' ? null : { noted: true, before: now } });
      }
      const gone = after > WITHDRAW_WAIT_MS;
      // 外した止めだけは、戻る（管理者が、もう1度、外す）。
      expect(await states(NAMES)).toStrictEqual({ ...AFTER, lifted: 'in stopped', erased: 'in erasing', leaving: gone ? 'in erasing' : 'in leaving' });
      expect((await db.prepare(`SELECT account_id FROM sessions`).all()).results).toStrictEqual([]);
      await runScheduled(OPEN, now + HOUR);
      expect(await states(NAMES)).toStrictEqual({ ...AFTER, lifted: 'in stopped', leaving: gone ? 'gone' : 'in leaving' });
      expect([await linkedIn('erased'), await linkedIn('stays'), await linkedIn('plain')]).toStrictEqual([0, 1, 1]);
      // 予約だけの人は、当て直しから7日、取り消せる。取り消さなければ、消える。
      await runScheduled(OPEN, now + WITHDRAW_WAIT_MS);
      expect(await stateOf('leaving')).toBe(gone ? 'gone' : 'in leaving');
      await runScheduled(OPEN, now + 1 + WITHDRAW_WAIT_MS);
      expect(await stateOf('leaving')).toBe('gone');
      expect(await stateOf('stays')).toBe('in');
    },
    LONG_MS,
  );
});

describe('退会の期限が来て消すときの、どこで落ちても、前の時点に戻して、当て直すと、消す向きになる', () => {
  /** `wipe` が落ちる、入れ物の束。 */
  const stuck: UserStores = { idFromName: (name) => name, get: () => ({ wipe: () => Promise.reject(new Error('wipe failed')) }) as unknown as ReturnType<UserStores['get']> };
  const failingDb: SharedDb = { prepare: (sql) => db.prepare(sql), batch: () => Promise.reject(new Error('data failed')) };
  test.each<[string, () => Partial<ScheduledBindings>, string]>([
    ['記録に書けない（だれも、消えていない）', () => watchedCuts(env.CUTS, { note: 'fails' }), 'in leaving'],
    ['記録に書いたあと、入れ物を消せない', () => ({ USER: stuck }), 'in erasing'],
    ['入れ物を消したあと、共有のデータの行を消せない', () => ({ DB: failingDb }), 'in erasing'],
    ['終わりまで行った', () => ({}), 'in erasing'],
  ])('%s', async (_name, broken, expected) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await member('one');
    const taken = await standing(SUNDAY);
    await withdraw('one', SUNDAY);
    const due = SUNDAY + WITHDRAW_WAIT_MS;
    await runScheduled({ ...OPEN, ...broken() }, due).catch(() => undefined);
    await restore(db, taken);
    expect(await reapplyCuts(HALTED, BY, true, due + 1)).toMatchObject({ changed: {} });
    expect(await stateOf('one')).toBe(expected);
    await runScheduled(OPEN, due + 1 + WITHDRAW_WAIT_MS);
    expect([await stateOf('one'), await linkedIn('one')]).toStrictEqual(['gone', 0]);
  });
});

test('退会したあとに、入り直した人（番号の違う、新しいアカウント）は、前の人の記録では、消えない', async () => {
  await member('old');
  await withdraw('old', SUNDAY - WITHDRAW_WAIT_MS);
  await runScheduled(OPEN, SUNDAY);
  expect(await stateOf('old')).toBe('gone');
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, ?, ?, ?)`).bind(idOf('new'), discordOf('old'), SUNDAY + 1, SUNDAY + 1).run();
  const taken = await snapshot(db);
  await restore(db, taken);
  expect(await reapplyCuts(HALTED, BY, false, SUNDAY + DAY)).toMatchObject({ returned: null });
  await runScheduled(OPEN, SUNDAY + DAY + HOUR);
  expect(await stateOf('new')).toBe('in');
});

test('記録に書けなかった分も、そのあとに、時刻で動く処理が1回でも回っていれば、当て直せる（サイトを止めていても）', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  for (const name of ['a', 'b', 'c']) await member(name);
  const taken = await standing(SUNDAY);
  const broken = { ...OPEN, ...watchedCuts(env.CUTS, { note: 'fails' }) };
  await revoke(broken, db, BY, idOf('a'), SUNDAY + 1);
  await suspend(broken, db, BY, discordOf('b'), null, SUNDAY + 1);
  await withdraw('c', SUNDAY + 1, broken);
  expect(await listCuts(OPEN)).toStrictEqual([]);
  await runScheduled(HALTED, SUNDAY + HOUR);
  await restore(db, taken);
  expect(await reapplyCuts(HALTED, BY, true, SUNDAY + 2 * HOUR)).toMatchObject({ records: 3 });
  expect(await states(['a', 'b', 'c'])).toStrictEqual({ a: 'out', b: 'in stopped', c: 'in leaving' });
});
