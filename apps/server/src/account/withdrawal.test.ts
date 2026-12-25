import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { stopsBy, unsureBy } from '../fake-stops.ts';
import { type Account, readSession, startSession } from '../login/session.ts';
import type { CutBindings } from '../recovery/cuts.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { cancellingHalted, cancelWithdrawal, eraseAccount, isLeaving, type Leaving, postponeWithdrawals, requestWithdrawal, takeDue, WITHDRAW_WAIT_MS, WITHDRAWALS_PER_RUN } from './withdrawal.ts';

// 退会の予約（DK-0082）の、共有のデータの側。共有のデータは、試験の実行環境の D1（手元の入れ物）。
// 道を通した確かめは、api-withdrawal.test.ts。入れ物も一緒に消す所は、scheduled.test.ts。

const db: SharedDb = env.DB;
/** 切ったもの・消したものの記録（DK-0083。中身は、recovery/ の試験が見る）。 */
const CUTS: CutBindings = { CUTS: env.CUTS };
const EPOCH = '2026-01-01';
const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const ONE = '500000000000000001';
const TWO = '500000000000000002';

type Row = { account_id: string; requested_at: number; due_at: number; erasing_at: number | null };
const rows = async () => (await db.prepare(`SELECT account_id, requested_at, due_at, erasing_at FROM withdrawals ORDER BY account_id`).all<Row>()).results;
const idsOf = async (sql: string) => (await db.prepare(sql).all<{ id: string }>()).results.map((row) => row.id);
const sessionsOf = () => idsOf(`SELECT account_id AS id FROM sessions ORDER BY account_id`);
const place = (id: string, dueAt: number, erasingAt: number | null = null) => db.prepare(`INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) VALUES (?, ?, ?, ?)`).bind(id, NOW - 7 * DAY, dueAt, erasingAt).run();
const addAccount = (id: string, discordId: string) => db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, ?, ?, ?)`).bind(id, discordId, NOW, NOW).run();
/** ログインして、ログインの確かめが作った、アカウントの値を受け取る。 */
async function signedIn(id: string): Promise<Account> {
  const account = await readSession(db, await startSession(db, id, EPOCH, NOW), EPOCH, NOW);
  if (account === null) throw new Error('not signed in');
  return account;
}

beforeAll(async () => {
  await migrate(db);
});

beforeEach(async () => {
  await db.prepare(`DELETE FROM accounts`).run();
  await db.prepare(`DELETE FROM invitations`).run();
  await db.prepare(`DELETE FROM suspensions`).run();
  await db.prepare(`DELETE FROM admin_log`).run();
  await addAccount('acc-1', ONE);
  await addAccount('acc-2', TWO);
});

describe('予約を置く（requestWithdrawal）', () => {
  test('消す時刻は、7日あと。その人のログインを、全部切る（ほかの端末のものも。ほかの人のものは、残る）。アカウントは、そのまま', async () => {
    const account = await signedIn('acc-1');
    await signedIn('acc-1');
    await signedIn('acc-2');
    expect(WITHDRAW_WAIT_MS).toBe(7 * DAY);
    expect(await requestWithdrawal(CUTS, db, account, NOW)).toStrictEqual({ requestedAt: NOW, dueAt: NOW + 7 * DAY });
    expect(await rows()).toStrictEqual([{ account_id: 'acc-1', requested_at: NOW, due_at: NOW + 7 * DAY, erasing_at: null }]);
    expect(await sessionsOf()).toStrictEqual(['acc-2']);
    expect(await idsOf(`SELECT id FROM accounts ORDER BY id`)).toStrictEqual(['acc-1', 'acc-2']);
  });

  test('もう置いてあれば、時刻を変えずに、それを返す（期限を、延ばさない）。ログインは、また切る', async () => {
    await requestWithdrawal(CUTS, db, await signedIn('acc-1'), NOW);
    expect(await requestWithdrawal(CUTS, db, await signedIn('acc-1'), NOW + DAY)).toStrictEqual({ requestedAt: NOW, dueAt: NOW + 7 * DAY });
    expect(await rows()).toHaveLength(1);
    expect(await sessionsOf()).toStrictEqual([]);
  });

  test('同時に、いくつ来ても、予約は1つで、どれにも、同じものを返す', async () => {
    const account = await signedIn('acc-1');
    const got = await Promise.all([0, 1, 2, 3].map((i) => requestWithdrawal(CUTS, db, account, NOW + i)));
    expect(new Set(got.map((one) => JSON.stringify(one))).size).toBe(1);
    expect(await rows()).toHaveLength(1);
  });

  test('途中の文が落ちたら、予約も、ログインを切ることも、入らない（1つの取引）', async () => {
    const account = await signedIn('acc-1');
    const failing: SharedDb = { prepare: (sql) => db.prepare(sql), batch: (statements) => db.batch([...statements, db.prepare(`INSERT INTO withdrawals (account_id, requested_at, due_at) VALUES ('acc-none', 1, 2)`)]) };
    await expect(requestWithdrawal(CUTS, failing, account, NOW)).rejects.toThrow();
    expect(await rows()).toStrictEqual([]);
    expect(await sessionsOf()).toStrictEqual(['acc-1']);
  });

  test('アカウントが、もう無ければ、投げる（予約は、置かれない）', async () => {
    const account = await signedIn('acc-1');
    await db.prepare(`DELETE FROM accounts WHERE id = 'acc-1'`).run();
    await expect(requestWithdrawal(CUTS, db, account, NOW)).rejects.toThrow('the withdrawal was not placed');
    expect(await rows()).toStrictEqual([]);
  });

  test('ログインの確かめが作った値でなければ、投げる（置くのも、取り消すのも）。共有のデータは、変わらない', async () => {
    const account = await signedIn('acc-1');
    for (const forged of [structuredClone(account), { id: 'acc-2', admitted: true, suspended: false, withdrawing: null }] as unknown as Account[]) {
      await expect(requestWithdrawal(CUTS, db, forged, NOW)).rejects.toThrow('account is not verified');
      await expect(cancelWithdrawal(CUTS, db, forged, NOW)).rejects.toThrow('account is not verified');
    }
    expect(await rows()).toStrictEqual([]);
    expect(await sessionsOf()).toStrictEqual(['acc-1']);
  });
});

describe('予約を取り消す（cancelWithdrawal）', () => {
  test('置いてあって、取り消したら、true（予約の行だけが消える）。2回め・予約の無い人は、false。ほかの人の予約は、残る', async () => {
    await requestWithdrawal(CUTS, db, await signedIn('acc-1'), NOW);
    await requestWithdrawal(CUTS, db, await signedIn('acc-2'), NOW);
    const account = await signedIn('acc-1');
    expect(account.withdrawing).toStrictEqual({ requestedAt: NOW, dueAt: NOW + 7 * DAY });
    expect(await cancelWithdrawal(CUTS, db, account, NOW)).toBe(true);
    expect((await rows()).map((row) => row.account_id)).toStrictEqual(['acc-2']);
    expect(await sessionsOf()).toStrictEqual(['acc-1']);
    expect(await cancelWithdrawal(CUTS, db, account, NOW)).toBe(false);
  });

  test('期限を過ぎていても、まだ消し始めていなければ、取り消せる。消し始めていれば、何も変えずに、false', async () => {
    const [one, two] = [await signedIn('acc-1'), await signedIn('acc-2')];
    await place('acc-1', NOW - DAY);
    await place('acc-2', NOW - DAY, NOW - 1);
    expect(await cancelWithdrawal(CUTS, db, one, NOW)).toBe(true);
    expect(await cancelWithdrawal(CUTS, db, two, NOW)).toBe(false);
    expect((await rows()).map((row) => row.account_id)).toStrictEqual(['acc-2']);
  });
});

describe('期限の来た予約を取る（takeDue）', () => {
  test('期限が、今ちょうど・過ぎたものだけに、消し始めた時刻を付けて、返す。期限の前のものは、触らない', async () => {
    await addAccount('acc-3', '500000000000000003');
    await place('acc-1', NOW);
    await place('acc-2', NOW - 1);
    await place('acc-3', NOW + 1);
    const taken = await takeDue(db, NOW);
    expect(taken.map((one) => one.id).sort()).toStrictEqual(['acc-1', 'acc-2']);
    expect((await rows()).map((row) => row.erasing_at)).toStrictEqual([NOW, NOW, null]);
  });

  test('前に消し始めて、終わらなかったものも、もう1度、返す。上限があるときは、まだのもの、消し始めたのが古いもの、の順（落ち続ける人が、ほかの人を、止めない）', async () => {
    for (let i = 3; i <= 5; i++) await addAccount(`acc-${i}`, `50000000000000000${i}`);
    await place('acc-1', NOW - 9 * DAY, NOW - 2);
    await place('acc-2', NOW - 8 * DAY, NOW - 3);
    await place('acc-3', NOW - 2);
    await place('acc-4', NOW - 1);
    await place('acc-5', NOW + 1);
    expect((await takeDue(db, NOW, 2)).map((one) => one.id).sort()).toStrictEqual(['acc-3', 'acc-4']);
    // どれも終わらなかったとしても、次は、残りの番。
    expect((await takeDue(db, NOW + 1, 2)).map((one) => one.id).sort()).toStrictEqual(['acc-2', 'acc-5']);
    expect((await takeDue(db, NOW + 2, 2)).map((one) => one.id)).toContain('acc-1');
  });

  test(`1回に取るのは、${WITHDRAWALS_PER_RUN} 人まで`, async () => {
    for (let i = 0; i < WITHDRAWALS_PER_RUN + 3; i++) {
      await addAccount(`many-${i}`, `5100000000000000${String(i).padStart(2, '0')}`);
      await place(`many-${i}`, NOW - 1);
    }
    expect(await takeDue(db, NOW)).toHaveLength(WITHDRAWALS_PER_RUN);
    expect((await rows()).filter((row) => row.erasing_at === null)).toHaveLength(3);
  });

  test('取り消しと、取ることが重なっても、効くのは、どちらか片方だけ', async () => {
    for (let i = 0; i < 6; i++) {
      await db.prepare(`DELETE FROM withdrawals`).run();
      await place('acc-1', NOW - 1);
      const account = await signedIn('acc-1');
      const [first, second] = i % 2 === 0 ? await Promise.all([cancelWithdrawal(CUTS, db, account, NOW), takeDue(db, NOW)]) : (await Promise.all([takeDue(db, NOW), cancelWithdrawal(CUTS, db, account, NOW)])).reverse();
      expect([first, (second as readonly Leaving[]).length], String(i)).toStrictEqual(first === true ? [true, 0] : [false, 1]);
    }
  });
});

describe('共有のデータから消す（eraseAccount）', () => {
  test('アカウント・ログイン・申請・管理の確かめ・予約・その番号の、声をかけた人の控えが、消える。利用を止める行と、操作の履歴は、残る。ほかの人のものは、変わらない', async () => {
    for (const [id, discordId] of [
      ['acc-1', ONE],
      ['acc-2', TWO],
    ] as const) {
      await signedIn(id);
      await db.prepare(`INSERT INTO applications (account_id, discord_name, applied_at) VALUES (?, 'runner', ?)`).bind(id, NOW).run();
      await db.prepare(`INSERT INTO admin_checks (session, challenge, challenge_expires_at, checked_until) SELECT token_hash, NULL, NULL, ? FROM sessions WHERE account_id = ?`).bind(NOW, id).run();
      await db.prepare(`INSERT INTO invitations (discord_id, invited_at) VALUES (?, ?)`).bind(discordId, NOW).run();
      await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES (?, ?, NULL)`).bind(discordId, NOW).run();
      await db.prepare(`INSERT INTO admin_log (at, actor, action, account_id, discord_id, ends_at) VALUES (?, 'acc-admin', 'grant', ?, ?, NULL)`).bind(NOW, id, discordId).run();
      await place(id, id === 'acc-1' ? NOW : NOW + DAY);
    }
    // アカウントを指す表が増えたら、ここにも足す（アカウントを消すと、消えるか・残すかを、決める）。
    const tables = (await db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite%' AND name NOT LIKE 'd1\\_%' ESCAPE '\\' ORDER BY name`).all<{ name: string }>()).results.map((row) => row.name);
    const count = async () => Object.fromEntries(await Promise.all(tables.map(async (name) => [name, (await db.prepare(`SELECT COUNT(*) AS n FROM ${name}`).first<{ n: number }>())?.n] as const)));
    const before = await count();
    expect(before).toMatchObject({ accounts: 2, admin_checks: 2, admin_log: 2, applications: 2, invitations: 2, sessions: 2, suspensions: 2, withdrawals: 2 });
    const [leaving] = await takeDue(db, NOW);
    if (leaving === undefined) throw new Error('nothing was taken');
    await eraseAccount(db, leaving);
    expect(await count()).toStrictEqual({ ...before, accounts: 1, admin_checks: 1, applications: 1, invitations: 1, sessions: 1, withdrawals: 1 });
    expect(await idsOf(`SELECT id FROM accounts`)).toStrictEqual(['acc-2']);
    expect(await idsOf(`SELECT discord_id AS id FROM invitations`)).toStrictEqual([TWO]);
    // もう1度呼んでも、何も変わらない。
    await eraseAccount(db, leaving);
    expect(await idsOf(`SELECT id FROM accounts`)).toStrictEqual(['acc-2']);
  });

  test('消し始めた印の無い人（もとの予約が、取り消されて、置き直されたときなど）は、消さない', async () => {
    await place('acc-1', NOW);
    await db.prepare(`INSERT INTO invitations (discord_id, invited_at) VALUES (?, ?)`).bind(ONE, NOW).run();
    const [leaving] = await takeDue(db, NOW);
    if (leaving === undefined) throw new Error('nothing was taken');
    await db.prepare(`UPDATE withdrawals SET erasing_at = NULL`).run();
    await eraseAccount(db, leaving);
    expect(await idsOf(`SELECT id FROM accounts ORDER BY id`)).toStrictEqual(['acc-1', 'acc-2']);
    expect(await idsOf(`SELECT discord_id AS id FROM invitations`)).toStrictEqual([ONE]);
  });

  test('takeDue が作った値でなければ、投げる', async () => {
    await place('acc-1', NOW);
    const [leaving] = await takeDue(db, NOW);
    if (leaving === undefined) throw new Error('nothing was taken');
    expect(isLeaving(leaving)).toBe(true);
    for (const forged of [{ ...leaving }, { id: 'acc-1' }, null, 'acc-1']) {
      expect(isLeaving(forged)).toBe(false);
      await expect(eraseAccount(db, forged as Leaving)).rejects.toThrow('the withdrawal was not taken');
    }
    expect(await idsOf(`SELECT id FROM accounts ORDER BY id`)).toStrictEqual(['acc-1', 'acc-2']);
  });
});

test('消す時刻をずらす（postponeWithdrawals）：まだ消し始めていない予約を、今から7日あとより前にならないようにする。それより後ろのもの・消し始めたもの・選んだ時刻は、変えない', async () => {
  await addAccount('acc-3', '500000000000000003');
  await place('acc-1', NOW - 1);
  await place('acc-2', NOW + 8 * DAY);
  await place('acc-3', NOW - 1, NOW - 1);
  await postponeWithdrawals(db, NOW);
  expect((await rows()).map((row) => [row.requested_at, row.due_at])).toStrictEqual([
    [NOW - 7 * DAY, NOW + 7 * DAY],
    [NOW - 7 * DAY, NOW + 8 * DAY],
    [NOW - 7 * DAY, NOW - 1],
  ]);
});

test('取り消す道を止める値（cancellingHalted）：all・site・withdrawal・login・session・読めない値。ほかの機能・later・値が無いときは、止まらない', () => {
  for (const HALT of ['all', 'site', 'withdrawal', 'login', 'session', 'later, login', 'nope']) expect(cancellingHalted(stopsBy(HALT)), HALT).toBe('halted');
  for (const HALT of [undefined, '', 'off', 'later', 'admin', 'sync', 'health', 'admin, sync']) expect(cancellingHalted(stopsBy(HALT)), String(HALT)).toBe('running');
  // ボタンで止めた分も、同じ。分からなければ、`HALT` だけで止まると分かるもののほかは、分からない。
  for (const name of ['site', 'withdrawal', 'login', 'unknown']) expect(cancellingHalted(stopsBy(undefined, [name])), name).toBe('halted');
  for (const name of ['sync', 'records']) expect(cancellingHalted(stopsBy(undefined, [name])), name).toBe('running');
  expect([cancellingHalted(unsureBy()), cancellingHalted(unsureBy('sync')), cancellingHalted(unsureBy('login'))]).toStrictEqual(['unknown', 'unknown', 'halted']);
});
