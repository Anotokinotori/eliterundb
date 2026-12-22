import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createAccount } from '../login/accounts.ts';
import type { Admin, AdminLogin } from '../login/admin.ts';
import { checkedAdmin } from '../login/fake-admin.ts';
import { startSession } from '../login/session.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { grant, invite, refuse, revoke, uninvite } from './admission.ts';
import { eraseCopyOf, holdSyncOf, keepCopyOf, releaseSyncOf, unlinkDeviceOf } from './copies.ts';
import { ADMIN_ACTIONS, LIST_MAX, listLog } from './log.ts';
import { lift, signOut, suspend } from './measures.ts';

// 管理者の操作の履歴（DK-0075）。共有のデータは、試験の実行環境の D1（手元の入れ物）。
// 措置の操作（止める・外す・ログインを切る）が入れる行は、measures.test.ts でも見る。
// 利用者ごとの入れ物を相手にした操作（DK-0080）が入れる行は、copies.test.ts でも見る（入れ物は、試験の実行環境の、本物の Durable Object）。

const db: SharedDb = env.DB;
const BY = { account: 'acc-admin' } as Admin;
const NOW = 1_800_000_000_000;
const EPOCH = '2026-01-01';
const ONE = { discordId: '800000000000000001', name: 'runner.one' };
const TWO = { discordId: '800000000000000002', name: 'Nelly#1337' };
/** D1 を、何度も読み書きする試験の、待ち時間の上限。 */
const D1_HEAVY_MS = 30_000;

type LogRow = { at: number; actor: string; action: string; account_id: string | null; discord_id: string | null; ends_at: number | null };
const logged = async () => (await db.prepare(`SELECT at, actor, action, account_id, discord_id, ends_at FROM admin_log ORDER BY id`).all<LogRow>()).results;
const row = (at: number, action: string, target: { account?: string; discord?: string }): LogRow => ({ at, actor: 'acc-admin', action, account_id: target.account ?? null, discord_id: target.discord ?? null, ends_at: null });

beforeAll(async () => {
  await migrate(db);
});

beforeEach(async () => {
  await db.prepare(`DELETE FROM accounts`).run();
  await db.prepare(`DELETE FROM invitations`).run();
  await db.prepare(`DELETE FROM suspensions`).run();
  await db.prepare(`DELETE FROM admin_log`).run();
});

test('履歴に残す操作の名前は、13（足したら、ここで見える。前からある名前は、変えない）', () => {
  expect(ADMIN_ACTIONS).toStrictEqual(['grant', 'refuse', 'revoke', 'invite', 'uninvite', 'suspend', 'lift', 'sign-out', 'device-unlink', 'copy-erase', 'copy-keep', 'sync-hold', 'sync-release']);
});

describe('入室の操作（DK-0073）が、履歴に入れる行', () => {
  test('通す：申請のある人を通したときに、1行（相手は、アカウントの番号）。申請の無い人・2回め・無い番号では、入らない', async () => {
    const one = await createAccount(db, 'approval', ONE, true, NOW);
    const open = await createAccount(db, 'open', TWO, false, NOW);
    for (const id of [open, 'acc-none']) expect(await grant(db, BY, id, NOW + 1), id).toBe(false);
    expect(await logged()).toStrictEqual([]);
    expect(await grant(db, BY, one, NOW + 2)).toBe(true);
    expect(await grant(db, BY, one, NOW + 3)).toBe(false);
    expect(await logged()).toStrictEqual([row(NOW + 2, 'grant', { account: one })]);
  });

  test('通す：同時に、いくつ来ても、履歴は、1行', async () => {
    const one = await createAccount(db, 'approval', ONE, true, NOW);
    const got = await Promise.all(Array.from({ length: 5 }, (_, i) => grant(db, BY, one, NOW + 1 + i)));
    expect(got.filter(Boolean)).toHaveLength(1);
    expect(await logged()).toHaveLength(1);
  });

  test('断る：申請を消したときに、1行。申請の無い人・2回めでは、入らない', async () => {
    const one = await createAccount(db, 'approval', ONE, true, NOW);
    expect(await refuse(db, BY, 'acc-none', NOW + 1)).toBe(false);
    expect(await refuse(db, BY, one, NOW + 2)).toBe(true);
    expect(await refuse(db, BY, one, NOW + 3)).toBe(false);
    expect(await logged()).toStrictEqual([row(NOW + 2, 'refuse', { account: one })]);
  });

  test('取り消す：入室の欄を消したときに、1行。入室の前の人・2回め・無い番号では、入らない', async () => {
    const one = await createAccount(db, 'token', ONE, true, NOW);
    const pending = await createAccount(db, 'approval', TWO, true, NOW);
    for (const id of [pending, 'acc-none']) expect(await revoke(db, BY, id, NOW + 1), id).toBe(false);
    expect(await revoke(db, BY, one, NOW + 2)).toBe(true);
    expect(await revoke(db, BY, one, NOW + 3)).toBe(false);
    expect(await logged()).toStrictEqual([row(NOW + 2, 'revoke', { account: one })]);
  });

  test('控えを入れる・消す：変わったときに、1行ずつ（相手は、Discord の番号）。前からある番号を入れる・無い番号を消す、では、入らない', async () => {
    expect(await uninvite(db, BY, ONE.discordId, NOW)).toBe(false);
    expect(await invite(db, BY, ONE.discordId, NOW + 1)).toBe(true);
    expect(await invite(db, BY, ONE.discordId, NOW + 2)).toBe(false);
    expect(await invite(db, BY, TWO.discordId, NOW + 3)).toBe(true);
    expect(await uninvite(db, BY, ONE.discordId, NOW + 4)).toBe(true);
    expect(await uninvite(db, BY, ONE.discordId, NOW + 5)).toBe(false);
    expect(await logged()).toStrictEqual([row(NOW + 1, 'invite', { discord: ONE.discordId }), row(NOW + 3, 'invite', { discord: TWO.discordId }), row(NOW + 4, 'uninvite', { discord: ONE.discordId })]);
  });

  test('だれが、は、渡された管理者の、アカウントの番号', async () => {
    await invite(db, { account: 'acc-another' } as Admin, ONE.discordId, NOW);
    expect((await logged()).map((one) => one.actor)).toStrictEqual(['acc-another']);
  });

  test('履歴に、名前は、入らない（申請のときのユーザー名を、写さない）。相手のアカウントを消しても、行は、残る', async () => {
    const one = await createAccount(db, 'approval', ONE, true, NOW);
    await grant(db, BY, one, NOW + 1);
    await revoke(db, BY, one, NOW + 2);
    await db.prepare(`DELETE FROM accounts`).run();
    const all = (await db.prepare(`SELECT * FROM admin_log ORDER BY id`).all()).results;
    expect(all).toHaveLength(2);
    expect(JSON.stringify(all)).not.toContain('runner');
    expect(Object.keys(all[0] ?? {}).sort()).toStrictEqual(['account_id', 'action', 'actor', 'at', 'discord_id', 'ends_at', 'id']);
  });
});

describe('履歴を読む（listLog）', () => {
  test('新しい順に、行の番号・時刻・だれが・何を・相手・期限。全部の数。変える操作の、どれもが、決めた名前で入る', async () => {
    expect(await listLog(db, BY)).toStrictEqual({ entries: [], total: 0 });
    const one = await createAccount(db, 'approval', ONE, true, NOW);
    const two = await createAccount(db, 'approval', TWO, true, NOW);
    await startSession(db, one, EPOCH, NOW);
    await invite(db, BY, ONE.discordId, NOW + 1);
    await uninvite(db, BY, ONE.discordId, NOW + 2);
    await refuse(db, BY, two, NOW + 3);
    await grant(db, BY, one, NOW + 4);
    await revoke(db, BY, one, NOW + 5);
    await suspend(db, BY, TWO.discordId, NOW + 9000, NOW + 6);
    await lift(db, BY, TWO.discordId, NOW + 7);
    await signOut(db, BY, one, NOW + 8);
    // 利用者ごとの入れ物を相手にした操作は、入口が作った管理者の値そのものだけを受ける（名乗らせた値は、入れ物への道が、止める）。
    await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-admin', '800000000000000009', ?, NULL)`).bind(NOW).run();
    const checked = await checkedAdmin(db, { account: 'acc-admin', discordId: '800000000000000009', epoch: EPOCH, now: NOW });
    await unlinkDeviceOf(env, db, checked, one, 'device-1', NOW + 9);
    await eraseCopyOf(env, db, checked, one, NOW + 10);
    await keepCopyOf(env, db, checked, one, NOW + 11);
    await holdSyncOf(env, db, checked, one, NOW + 12);
    await releaseSyncOf(env, db, checked, one, NOW + 13);
    const listed = await listLog(db, BY);
    expect(listed.total).toBe(13);
    expect(listed.entries.map((entry) => entry.id)).toStrictEqual(listed.entries.map((entry) => entry.id).sort((a, b) => b - a));
    expect(listed.entries.map(({ id: _id, ...rest }) => rest)).toStrictEqual([
      { at: NOW + 13, actor: 'acc-admin', action: 'sync-release', accountId: one, discordId: null, endsAt: null },
      { at: NOW + 12, actor: 'acc-admin', action: 'sync-hold', accountId: one, discordId: null, endsAt: null },
      { at: NOW + 11, actor: 'acc-admin', action: 'copy-keep', accountId: one, discordId: null, endsAt: null },
      { at: NOW + 10, actor: 'acc-admin', action: 'copy-erase', accountId: one, discordId: null, endsAt: null },
      { at: NOW + 9, actor: 'acc-admin', action: 'device-unlink', accountId: one, discordId: null, endsAt: null },
      { at: NOW + 8, actor: 'acc-admin', action: 'sign-out', accountId: one, discordId: null, endsAt: null },
      { at: NOW + 7, actor: 'acc-admin', action: 'lift', accountId: null, discordId: TWO.discordId, endsAt: null },
      { at: NOW + 6, actor: 'acc-admin', action: 'suspend', accountId: null, discordId: TWO.discordId, endsAt: NOW + 9000 },
      { at: NOW + 5, actor: 'acc-admin', action: 'revoke', accountId: one, discordId: null, endsAt: null },
      { at: NOW + 4, actor: 'acc-admin', action: 'grant', accountId: one, discordId: null, endsAt: null },
      { at: NOW + 3, actor: 'acc-admin', action: 'refuse', accountId: two, discordId: null, endsAt: null },
      { at: NOW + 2, actor: 'acc-admin', action: 'uninvite', accountId: null, discordId: ONE.discordId, endsAt: null },
      { at: NOW + 1, actor: 'acc-admin', action: 'invite', accountId: null, discordId: ONE.discordId, endsAt: null },
    ]);
    // 入った名前は、決めた一覧の、全部（どの操作も、入れている・一覧に無い名前を、入れていない）。
    expect([...new Set(listed.entries.map((entry) => entry.action))].sort()).toStrictEqual([...ADMIN_ACTIONS].sort());
  });

  test('新しい順は、入れた順（行の番号）で決める。時刻が、戻っていても・同じでも、あとに入れた行が、先に出る', async () => {
    await invite(db, BY, ONE.discordId, NOW + 5);
    await invite(db, BY, TWO.discordId, NOW);
    await uninvite(db, BY, ONE.discordId, NOW);
    expect((await listLog(db, BY)).entries.map(({ at, action, discordId }) => ({ at, action, discordId }))).toStrictEqual([
      { at: NOW, action: 'uninvite', discordId: ONE.discordId },
      { at: NOW, action: 'invite', discordId: TWO.discordId },
      { at: NOW + 5, action: 'invite', discordId: ONE.discordId },
    ]);
  });

  test('読んでも、何も変わらない（行を足さない・消さない）', async () => {
    await invite(db, BY, ONE.discordId, NOW);
    const before = await logged();
    await listLog(db, BY);
    await listLog(db, BY);
    expect(await logged()).toStrictEqual(before);
  });

  test(
    `返すのは、${LIST_MAX} 件まで（新しいほうから）。全部の数は、そのまま`,
    async () => {
      const count = LIST_MAX + 3;
      await db.batch(Array.from({ length: count }, (_, i) => db.prepare(`INSERT INTO admin_log (at, actor, action, account_id, discord_id, ends_at) VALUES (?, 'acc-admin', 'invite', NULL, ?, NULL)`).bind(NOW + i, `8100000000000${String(i).padStart(5, '0')}`)));
      const listed = await listLog(db, BY);
      expect(listed.total).toBe(count);
      expect(listed.entries).toHaveLength(LIST_MAX);
      expect([listed.entries[0]?.at, listed.entries.at(-1)?.at]).toStrictEqual([NOW + count - 1, NOW + 3]);
    },
    D1_HEAVY_MS,
  );
});

test('型：履歴は、パスキーの確かめが効いている管理者（Admin）として、だけ、読める', () => {
  const login = {} as AdminLogin;
  const calls = [
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    () => listLog(db, login),
    // @ts-expect-error 印の無い値も、渡せない。
    () => listLog(db, { account: 'acc-admin' }),
  ];
  expect(calls).toHaveLength(2);
});
