import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { revoke } from '../admin/admission.ts';
import { lift, suspend } from '../admin/measures.ts';
import { QUIET_WATCH } from '../catalog/fake-source.ts';
import type { Admin } from '../login/admin.ts';
import { startSession } from '../login/session.ts';
import { runScheduled } from '../scheduled.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { BACKUP_USABLE_MS, BACKUPS_BY_HAND, takeBackup } from './backups.ts';
import { seenOf } from './cuts.ts';
import { emptyShared, forgetBackups, watchedBackups } from './fake-backups.ts';
import { forgetCuts, restore, snapshot, watchedCuts } from './fake-cuts.ts';
import { beat, readPulse } from './pulse.ts';
import { reapplyCuts } from './reapply.ts';
import { lookAt, prepareRollback, restoreBackup, takeNow } from './restore.ts';

// 復元の口（DK-0091・DK-0092）を、順を違えて・途中で落として・続けて、呼ぶ。ふつうの順の通しは、restore.test.ts と
// ../api-recovery-drill.test.ts。共有のデータ・記録・写しは、試験の実行環境の、本物。

const db: SharedDb = env.DB;
const BY = { account: 'acc-admin' } as Admin;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = 1_800_000_000_000;
const OPEN = { DB: env.DB, USER: env.USER, CUTS: env.CUTS, BACKUPS: env.BACKUPS, ...QUIET_WATCH };
const HALTED = { ...OPEN, HALT: 'site' };
const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => undefined);
const join = (id: string, at: number, admittedAt: number | null = at) => db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?1, 'discord-' || ?1, ?2, ?3)`).bind(id, at, admittedAt).run();
/** 番号と、入室しているか。 */
const people = async () => Object.fromEntries((await db.prepare(`SELECT id, admitted_at FROM accounts ORDER BY id`).all<{ id: string; admitted_at: number | null }>()).results.map((row) => [row.id, row.admitted_at !== null]));
const everything = async () => JSON.stringify(await snapshot(db));
const times = async (now: number) => (await lookAt(HALTED, BY, undefined, now)).backups.map(({ takenAt }) => takenAt);
const from = (takenAt: number, now: number, rest: object = {}, anyway = false) => restoreBackup({ ...HALTED, ...rest }, BY, { takenAt, anyway }, now);

beforeAll(async () => {
  await migrate(db);
});

beforeEach(async () => {
  for (const table of ['accounts', 'suspensions', 'admin_log', 'invitations', 'pulse']) await db.prepare(`DELETE FROM ${table}`).run();
  await forgetCuts();
  await forgetBackups();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await migrate(db);
});

/** NOW に、写し。1日あとに、人が増え、1人を取り消し、もう1つの写し（手で取ったもの）。 */
async function twoCopies(): Promise<void> {
  await join('a', NOW - DAY);
  await join('b', NOW - DAY);
  await runScheduled(OPEN, NOW);
  await join('c', NOW + HOUR);
  await revoke(OPEN, db, BY, 'b', NOW + 2 * HOUR);
  expect(await takeNow(OPEN, BY, NOW + DAY)).toStrictEqual({ takenAt: NOW + DAY });
  await join('d', NOW + DAY + HOUR);
}

describe('止めていないとき・断るとき', () => {
  test('サイトを止めていなければ（ほかの切り替えだけでも）、支度・当て直し・写しから戻すのは、何も読まずに、null', async () => {
    const untouched: SharedDb = { prepare: () => { throw new Error('touched'); }, batch: () => Promise.reject(new Error('touched')) };
    for (const HALT of ['', 'off', 'later', 'login', 'all']) {
      const bindings = { ...OPEN, DB: untouched, HALT };
      expect(await prepareRollback(bindings, BY, NOW - 1, NOW), HALT).toBeNull();
      expect(await reapplyCuts(bindings, BY, true, NOW), HALT).toBeNull();
      expect(await restoreBackup(bindings, BY, { takenAt: NOW, anyway: true }, NOW), HALT).toBeNull();
    }
  });

  test('支度：戻す先が、今か先・古すぎるなら、time。もう戻っていれば back、中身を失っていれば lost。どれも、写しを取らない', async () => {
    await twoCopies();
    const now = NOW + 2 * DAY;
    for (const to of [now, now + 1, now - BACKUP_USABLE_MS]) expect(await prepareRollback(HALTED, BY, to, now)).toStrictEqual({ refused: 'time' });
    await db.prepare(`UPDATE pulse SET at = ?`).bind(NOW).run();
    expect(await prepareRollback(HALTED, BY, NOW + 1, now)).toStrictEqual({ refused: 'back' });
    await db.prepare(`DELETE FROM pulse`).run();
    expect(await prepareRollback(HALTED, BY, NOW + 1, now)).toStrictEqual({ refused: 'lost' });
    expect(await times(now)).toStrictEqual([NOW + DAY, NOW]);
  });

  test('写しから：無い・使えない写しでは、何も変えない', async () => {
    await twoCopies();
    const before = await people();
    expect(await from(NOW + 5, NOW + 2 * DAY)).toStrictEqual({ refused: 'gone' });
    expect(await from(NOW, NOW + BACKUP_USABLE_MS)).toStrictEqual({ refused: 'unusable' });
    expect(await people()).toStrictEqual(before);
  });
});

describe('支度が、そろわないとき', () => {
  test('記録に足せない・今の姿を写せない（いっぱい・落ちた）なら、支度は、足りないことを答える。写しから戻すのは、断る（unready）。それでも、と言えば、進む', async () => {
    quiet();
    await twoCopies();
    const now = NOW + 2 * DAY;
    const before = await people();
    const noNote = watchedCuts(env.CUTS, { note: 'fails' });
    expect(await prepareRollback({ ...HALTED, ...noNote }, BY, NOW + 1, now)).toStrictEqual({ noted: false, before: now });
    expect(await from(NOW, now + 1, noNote)).toStrictEqual({ refused: 'unready' });
    const noCopy = { BACKUPS: watchedBackups(env.BACKUPS, { take: 'fails' }) };
    expect(await prepareRollback({ ...HALTED, ...noCopy }, BY, NOW + 1, now + 2)).toStrictEqual({ noted: true, before: null });
    expect(await from(NOW, now + 3, noCopy)).toStrictEqual({ refused: 'unready' });
    for (let i = 4; (await times(now + i)).length < BACKUPS_BY_HAND + 1; i++) await takeBackup(HALTED, BY, now + i);
    expect(await from(NOW, now + 50)).toStrictEqual({ refused: 'unready' });
    expect(await people()).toStrictEqual(before);
    // いちばん新しい写しの人は、足し直される。
    expect(await from(NOW, now + 51, {}, true)).toMatchObject({ prepared: { noted: true, before: null }, applied: { returned: 2 } });
    expect(await people()).toStrictEqual({ a: true, b: false, c: false, d: false });
  });
});

describe('落ちた・答えが返らなかったとき', () => {
  test('記録が読めない・写しの入れ物が落ちる・共有のデータに書けないときは、投げて、共有のデータは、（印と、ログインのほかは）変わらない。もう1度呼べば、戻る', async () => {
    quiet();
    await twoCopies();
    const now = NOW + 2 * DAY;
    const before = await people();
    for (const [i, broken] of [watchedCuts(env.CUTS, { list: 'fails' }), watchedCuts(env.CUTS, { seen: 'fails' }), { BACKUPS: watchedBackups(env.BACKUPS, { restoreFrom: 'fails' }) }].entries()) {
      await expect(from(NOW, now + i, broken)).rejects.toThrow();
      expect(await people(), String(i)).toStrictEqual(before);
      expect((await readPulse(db))?.to, String(i)).toBeNull();
    }
    expect(await from(NOW, now + 9)).toMatchObject({ takenAt: NOW, applied: { returned: 2 } });
  });

  test('戻ったのに、答えが返らなかった：投げる。見る口の、復元の並びで、済んだと分かる。もう1度呼んでも、同じ姿になる', async () => {
    quiet();
    await twoCopies();
    const now = NOW + 2 * DAY;
    await expect(from(NOW, now, { BACKUPS: watchedBackups(env.BACKUPS, { restoreFrom: 'late' }) })).rejects.toThrow('lost');
    // 見る口は、変えないので、復元の並びに出るのは、次に印を進めたとき（時刻で動く処理か、どれかの口）。
    await runScheduled(HALTED, now + HOUR);
    const look = await lookAt(HALTED, BY, undefined, now + HOUR);
    expect(look).toMatchObject({ halted: true, standing: 'level', restores: [{ to: NOW, at: now + 1, opened: false }] });
    const first = await people();
    expect(await from(NOW, now + 2 * HOUR)).toMatchObject({ takenAt: NOW });
    expect(await people()).toStrictEqual(first);
    expect((await seenOf(env)).restores).toStrictEqual([{ to: NOW, at: now + 2 * HOUR + 1, opened: false }]);
  });

  test('写しの入れ物が、ここから見えるものと違う共有のデータへ書いたら（縛りを付け替えたすぐあと）、投げる', async () => {
    await twoCopies();
    const real = watchedBackups(env.BACKUPS).get(undefined as never);
    const BACKUPS: NonNullable<Parameters<typeof takeBackup>[0]>['BACKUPS'] = {
      idFromName: (name) => name,
      get: () => ({ ...real, restoreFrom: async (takenAt, order) => ({ restored: { takenAt, at: order.at, applied: { records: 0, changed: { revoke: 0, suspend: 0, withdraw: 0, stay: 0, erase: 0, 'copy-erase': 0 }, returned: 0 }, leftOut: [], peopleFrom: null } }) }),
    };
    await expect(from(NOW, NOW + 2 * DAY, { BACKUPS })).rejects.toThrow('another database');
  });

  test('支度のあいだに、時刻で動く処理が、印を先へ進めても、戻したあとは、戻ったままに見えない', async () => {
    await twoCopies();
    const now = NOW + 2 * DAY;
    const real = watchedBackups(env.BACKUPS).get('' as never);
    const take = async (time: number) => {
      const taken = await real.take(time);
      await runScheduled(HALTED, now + 3000);
      return taken;
    };
    expect(await from(NOW, now, { BACKUPS: { idFromName: (name: string) => name, get: () => ({ ...real, take }) } })).toMatchObject({ takenAt: NOW });
    expect(await lookAt(HALTED, BY, undefined, now + HOUR)).toMatchObject({ standing: 'level', pulseAt: now + 3001 });
    await runScheduled(OPEN, now + HOUR);
  });

  test('外の印が、今の時計より先へ進んでいても（時計が、戻ったとき）、戻したあとは、戻ったままに見えない', async () => {
    await twoCopies();
    const then = await snapshot(db);
    await runScheduled(OPEN, NOW + 5 * DAY);
    await restore(db, then);
    expect(await from(NOW, NOW + 3 * DAY)).toMatchObject({ takenAt: NOW, prepared: null });
    expect(await lookAt(HALTED, BY, undefined, NOW + 3 * DAY + 1)).toMatchObject({ standing: 'level', pulseAt: NOW + 5 * DAY + 1 });
  });

  test('重なって呼んでも、戻るのは、写しのとおりの姿（あとのほうは、落ちるか、続けて戻す）', async () => {
    quiet();
    await twoCopies();
    const now = NOW + 2 * DAY;
    const both = await Promise.allSettled([from(NOW, now), from(NOW, now + 7)]);
    expect(both.some((one) => one.status === 'fulfilled')).toBe(true);
    expect(await people()).toStrictEqual({ a: true, b: false, c: false, d: false });
  });
});

describe('続けて戻す・捨てた期間（DK-0090）', () => {
  test('開ける前なら、別の写しを、選び直せる（新しいほうへも）。どちらでも、取り消した人は、戻らず、増えた人は、同じ番号で残る', async () => {
    await twoCopies();
    const now = NOW + 2 * DAY;
    expect(await from(NOW, now)).toMatchObject({ applied: { returned: 2 }, peopleFrom: now });
    expect(await people()).toStrictEqual({ a: true, b: false, c: false, d: false });
    expect(await from(NOW + DAY, now + HOUR)).toMatchObject({ applied: { returned: 1 } });
    // 2つめの写しでは、c は、入室している。
    expect(await people()).toStrictEqual({ a: true, b: false, c: true, d: false });
    expect((await seenOf(env)).restores).toStrictEqual([{ to: NOW + DAY, at: now + HOUR + 1, opened: false }]);
    expect(await from(NOW, now + 2 * HOUR)).toMatchObject({ applied: { returned: 2 } });
    expect(await people()).toStrictEqual({ a: true, b: false, c: false, d: false });
  });

  test('開けたのを見たあとは、捨てた期間の写しへ・時点へは、戻せない。その前の写し・そのあとの写しへは、戻せる。そのたびに、切った人は、戻らない', async () => {
    await twoCopies();
    const now = NOW + 2 * DAY;
    await from(NOW, now);
    await runScheduled(OPEN, now + HOUR);
    expect((await lookAt(OPEN, BY, undefined, now + HOUR)).backups.map(({ takenAt, discarded }) => [takenAt, discarded])).toStrictEqual([[now, true], [NOW + DAY, true], [NOW, false]]);
    for (const takenAt of [NOW + DAY, now]) expect(await from(takenAt, now + 2 * HOUR, {}, true)).toStrictEqual({ refused: 'discarded' });
    expect(await prepareRollback(HALTED, BY, NOW + DAY, now + 2 * HOUR)).toStrictEqual({ refused: 'discarded' });
    // 開けたあとに、a を止めて、写しを取り、e が増えて、もう1度、戻す（そのあとの写しへ）。
    await suspend(OPEN, db, BY, 'discord-a', null, now + 3 * HOUR);
    await takeNow(OPEN, BY, now + 4 * HOUR);
    await join('e', now + 5 * HOUR);
    await revoke(OPEN, db, BY, 'a', now + 5 * HOUR);
    expect(await from(now + 4 * HOUR, now + 6 * HOUR)).toMatchObject({ applied: { returned: 1, changed: { revoke: 1 } } });
    expect(await people()).toStrictEqual({ a: false, b: false, c: false, d: false, e: false });
    expect((await seenOf(env)).restores.map(({ to, at }) => [to, at])).toStrictEqual([[now + 4 * HOUR, now + 6 * HOUR + 1], [NOW, now + 1]]);
    // 3度め：はじめの写しへ。
    expect(await from(NOW, now + 7 * HOUR)).toMatchObject({ applied: { returned: 3 } });
    expect(await people()).toStrictEqual({ a: false, b: false, c: false, d: false, e: false });
    expect((await db.prepare(`SELECT discord_id FROM suspensions`).all()).results).toStrictEqual([{ discord_id: 'discord-a' }]);
  });

  test('今すぐ写しを取ると、開けたのを見たことになる。サイトを止めたまま取っても、ならない（選び直せる）', async () => {
    await twoCopies();
    const now = NOW + 2 * DAY;
    await from(NOW, now);
    expect(await takeNow(HALTED, BY, now + HOUR)).toStrictEqual({ takenAt: now + HOUR });
    expect((await seenOf(env)).restores).toMatchObject([{ to: NOW, opened: false }]);
    await takeNow(OPEN, BY, now + 2 * HOUR);
    expect((await seenOf(env)).restores).toMatchObject([{ to: NOW, opened: true }]);
    expect(await from(NOW + DAY, now + 3 * HOUR)).toStrictEqual({ refused: 'discarded' });
  });

  test('開けた復元のあとに、もう1度戻して、開ける前に選び直すときも、開けた復元で捨てた期間の写しは、選べない（そのあいだに切れた人が、戻らない）', async () => {
    // a は、写し1より前に、取り消されていて、写し2の前に、また通っている（取り消した記録は、通したときに、消えた）。
    await join('a', NOW - DAY, null);
    await runScheduled(OPEN, NOW);
    await db.prepare(`UPDATE accounts SET admitted_at = ? WHERE id = 'a'`).bind(NOW + HOUR).run();
    await takeNow(OPEN, BY, NOW + 2 * HOUR);
    await from(NOW, NOW + 3 * HOUR);
    await runScheduled(OPEN, NOW + 4 * HOUR);
    await takeNow(OPEN, BY, NOW + 5 * HOUR);
    expect(await from(NOW, NOW + 6 * HOUR)).toMatchObject({ takenAt: NOW });
    expect(await from(NOW + 2 * HOUR, NOW + 7 * HOUR, {}, true)).toStrictEqual({ refused: 'discarded' });
    expect(await from(NOW + 5 * HOUR, NOW + 7 * HOUR)).toMatchObject({ takenAt: NOW + 5 * HOUR });
    expect(await people()).toStrictEqual({ a: false });
  });

  test('巻き戻したあとに、当て直さずに、写しから戻すこともできる（戻す前の姿は、支度の写しにある）。中身を失っていても、残る、いちばん新しい写しから、足し直す', async () => {
    await twoCopies();
    const now = NOW + 2 * DAY;
    const then = await snapshot(db);
    await join('e', now - HOUR);
    await prepareRollback(HALTED, BY, NOW + DAY + 2 * HOUR, now);
    await restore(db, then);
    expect(await from(NOW, now + HOUR)).toMatchObject({ prepared: null, peopleFrom: now, applied: { returned: 3 } });
    expect(await people()).toStrictEqual({ a: true, b: false, c: false, d: false, e: false });
    await emptyShared(db);
    expect(await from(NOW + DAY, now + 2 * HOUR)).toMatchObject({ prepared: null, applied: { returned: 2 } });
    expect(await people()).toStrictEqual({ a: true, b: false, c: true, d: false, e: false });
  });
});

describe('巻き戻す前に、戻す（控えた印で）', () => {
  test.each([['当て直す前', false], ['当て直したあと', true]])('%s：戻して、当て直せば、時刻を選び直せる。だれも、無くならない', async (_name, applied) => {
    await twoCopies();
    const [early, late, now] = [NOW + DAY + 2 * HOUR, NOW + DAY + 4 * HOUR, NOW + 2 * DAY];
    await runScheduled(OPEN, early);
    const atEarly = await snapshot(db);
    await join('e', NOW + DAY + 3 * HOUR);
    await runScheduled(OPEN, late);
    const atLate = await snapshot(db);
    await join('f', NOW + DAY + 5 * HOUR);
    expect(await prepareRollback(HALTED, BY, early, now)).toStrictEqual({ noted: true, before: now });
    const [before, all] = [await snapshot(db), await people()];
    await restore(db, atEarly);
    if (applied) expect(await reapplyCuts(HALTED, BY, false, now + HOUR)).toMatchObject({ returned: 2 });
    await restore(db, before);
    if (applied) {
      // 当て直したことは、外の印が覚えている。当て直すまで、支度はできない。戻した先より後の写しは、無い（足し直す人も、いない）。
      expect(await prepareRollback(HALTED, BY, late, now + 2 * HOUR)).toStrictEqual({ refused: 'back' });
      expect(await reapplyCuts(HALTED, BY, false, now + 2 * HOUR)).toStrictEqual({ refused: 'no-copy' });
    }
    expect(await reapplyCuts(HALTED, BY, true, now + 2 * HOUR)).toMatchObject({ returned: null });
    expect((await lookAt(HALTED, BY, undefined, now + 2 * HOUR)).standing).toBe('level');
    expect(await people()).toStrictEqual(all);
    expect(await prepareRollback(HALTED, BY, late, now + 3 * HOUR)).toStrictEqual({ noted: true, before: now + 3 * HOUR });
    await restore(db, atLate);
    expect(await reapplyCuts(HALTED, BY, false, now + 4 * HOUR)).toMatchObject({ returned: 1 });
    expect(await people()).toStrictEqual({ ...all, f: false });
    expect((await lookAt(HALTED, BY, undefined, now + 4 * HOUR)).differences).toMatchObject({ takenAt: now + 3 * HOUR, members: { gone: [{ accountId: 'f', discordId: 'discord-f' }], backTotal: 0 } });
  });
});

describe('当て直さずに、開けたとき', () => {
  test('時刻で動く処理が、失敗し続け、だれも消さず、写しも取らない（予約は、後ろへずらす）。もう1度止めて、当て直せば、済む', async () => {
    const error = quiet();
    await twoCopies();
    await db.prepare(`INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) VALUES ('a', 1, ?, NULL)`).bind(NOW + 3 * DAY).run();
    await beat(OPEN, db, NOW + 2 * DAY, true);
    const then = await snapshot(db);
    await beat(OPEN, db, NOW + 2 * DAY + HOUR, true);
    await restore(db, then);
    for (const now of [NOW + 8 * DAY, NOW + 8 * DAY + HOUR]) {
      await expect(runScheduled(OPEN, now)).rejects.toThrow('failed');
      expect((await people())['a']).toBe(true);
      expect(await times(now)).toStrictEqual([NOW + DAY, NOW]);
    }
    expect(new Set(error.mock.calls.map((call) => call[0] as string))).toStrictEqual(new Set(['scheduled failed', 'backup failed']));
    expect(await lookAt(OPEN, BY, undefined, NOW + 8 * DAY)).toMatchObject({ halted: false, standing: 'back', pulseAt: NOW + 2 * DAY });
    expect(await takeNow(OPEN, BY, NOW + 8 * DAY)).toStrictEqual({ refused: 'back' });
    expect(await reapplyCuts(HALTED, BY, true, NOW + 8 * DAY + 2 * HOUR)).toMatchObject({ records: 1, returned: null });
    await runScheduled(OPEN, NOW + 8 * DAY + 3 * HOUR);
    expect(await times(NOW + 8 * DAY + 3 * HOUR)).toStrictEqual([NOW + 8 * DAY + 3 * HOUR, NOW + DAY, NOW]);
  });
});

describe('見る（lookAt）', () => {
  test('戻したことが無ければ、今の行の数と、写しの一覧だけ（違いは、null）。比べる写しを言えば、それとの違い', async () => {
    await twoCopies();
    const look = await lookAt(OPEN, BY, undefined, NOW + 2 * DAY);
    expect(look).toMatchObject({ halted: false, standing: 'level', pulseAt: NOW + DAY, restores: [], late: false, differences: null });
    expect(look.tables).toContainEqual({ name: 'accounts', rows: 4 });
    expect(look.backups).toMatchObject([{ takenAt: NOW + DAY, byHand: true, usable: true, discarded: false }, { takenAt: NOW, byHand: false, usable: true, discarded: false }]);
    // 写しより後に入った人・取り消した人は、違いに数えない（compare.ts）。
    await db.prepare(`DELETE FROM accounts WHERE id = 'a'`).run();
    const against = await lookAt(OPEN, BY, NOW, NOW + 2 * DAY);
    expect(against.differences).toMatchObject({ takenAt: NOW, accounts: { gone: [{ accountId: 'a', discordId: 'discord-a' }], backTotal: 0 }, members: { goneTotal: 1, backTotal: 0 } });
    expect((await lookAt(OPEN, BY, NOW + 1, NOW + 2 * DAY)).differences).toBeNull();
  });

  test('戻ったまま・戻したあとは、戻す前の写しとの違い。開けたあとも、見られる', async () => {
    await twoCopies();
    const now = NOW + 2 * DAY;
    await from(NOW, now);
    const gone = { takenAt: now, accounts: { goneTotal: 0 }, members: { gone: [{ accountId: 'c', discordId: 'discord-c' }, { accountId: 'd', discordId: 'discord-d' }] }, applications: { backTotal: 2 }, logGone: 1 };
    expect((await lookAt(HALTED, BY, undefined, now + 1)).differences).toMatchObject(gone);
    await runScheduled(OPEN, now + HOUR);
    expect((await lookAt(OPEN, BY, undefined, now + HOUR)).differences).toMatchObject(gone);
    const then = await snapshot(db);
    await prepareRollback(HALTED, BY, now + HOUR + 1, now + 2 * HOUR);
    await restore(db, then);
    expect(await lookAt(HALTED, BY, undefined, now + 3 * HOUR)).toMatchObject({ standing: 'back', differences: { takenAt: now + 2 * HOUR, accounts: { goneTotal: 0 } } });
  });

  test('開けたあとに取った写しは、相手にしない（戻す前の写しのまま）。そのあとに切った人・入った人は、違いに出ない', async () => {
    await twoCopies();
    const now = NOW + 2 * DAY;
    await from(NOW, now);
    const { differences } = await lookAt(HALTED, BY, undefined, now + 1);
    await suspend(OPEN, db, BY, 'discord-a', null, now + HOUR);
    await join('e', now + HOUR);
    expect(await takeNow(OPEN, BY, now + 2 * HOUR)).toStrictEqual({ takenAt: now + 2 * HOUR });
    expect((await lookAt(OPEN, BY, undefined, now + 3 * HOUR)).differences).toStrictEqual(differences);
  });

  test('支度を飛ばして巻き戻したとき、戻した先より前の写しは、相手にしない（違いは、null）', async () => {
    await twoCopies();
    const then = await snapshot(db);
    await runScheduled(OPEN, NOW + 2 * DAY);
    await restore(db, then);
    expect(await lookAt(HALTED, BY, undefined, NOW + 2 * DAY + 1)).toMatchObject({ standing: 'back', differences: null });
    expect(await reapplyCuts(HALTED, BY, false, NOW + 2 * DAY + HOUR)).toStrictEqual({ refused: 'no-copy' });
    await reapplyCuts(HALTED, BY, true, NOW + 2 * DAY + HOUR);
    expect(await lookAt(HALTED, BY, undefined, NOW + 2 * DAY + 2 * HOUR)).toMatchObject({ standing: 'level', restores: [{ to: NOW + DAY }], differences: null });
  });

  test('戻ってきた利用の停止は、期限が過ぎたら、違いに出ない', async () => {
    await twoCopies();
    await suspend(OPEN, db, BY, 'discord-a', NOW + 3 * DAY, NOW + DAY + 2 * HOUR);
    expect(await takeNow(OPEN, BY, NOW + DAY + 3 * HOUR)).toStrictEqual({ takenAt: NOW + DAY + 3 * HOUR });
    await lift(OPEN, db, BY, 'discord-a', NOW + DAY + 4 * HOUR);
    await from(NOW + DAY + 3 * HOUR, NOW + 2 * DAY);
    const backAt = async (at: number) => (await lookAt(HALTED, BY, undefined, at)).differences?.suspensions.backTotal;
    expect([await backAt(NOW + 2 * DAY + HOUR), await backAt(NOW + 3 * DAY + 1)]).toStrictEqual([1, 0]);
  });

  test('中身を失っていても、答える。記録の入れ物・写しの入れ物が読めなければ、投げる', async () => {
    quiet();
    await twoCopies();
    await emptyShared(db);
    expect(await lookAt(HALTED, BY, undefined, NOW + 2 * DAY)).toMatchObject({ standing: 'lost', pulseAt: null, differences: null });
    await expect(lookAt({ ...HALTED, ...watchedCuts(env.CUTS, { seen: 'fails' }) }, BY, undefined, NOW)).rejects.toThrow();
    for (const method of ['list', 'compare'] as const) await expect(lookAt({ ...HALTED, BACKUPS: watchedBackups(env.BACKUPS, { [method]: 'fails' }) }, BY, undefined, NOW)).rejects.toThrow();
  });
});

test('戻したあとの、全員のログインは、切れている（写しからでも）', async () => {
  await twoCopies();
  await startSession(db, 'a', '2026-01-01', NOW + 2 * DAY);
  await from(NOW, NOW + 2 * DAY);
  expect((await db.prepare(`SELECT account_id FROM sessions`).all()).results).toStrictEqual([]);
  expect((await db.prepare(`SELECT actor, action FROM admin_log`).all()).results).toStrictEqual([{ actor: 'acc-admin', action: 'recovery-restore' }]);
  expect(await everything()).not.toContain('recovery-apply');
});
