import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Admin, AdminLogin } from '../login/admin.ts';
import type { CutBindings } from '../recovery/cuts.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { LIST_MAX } from './log.ts';
import { cancelWithdrawalOf, listWithdrawals } from './withdrawals.ts';

// 退会の予約の、管理の操作（DK-0082）。共有のデータは、試験の実行環境の D1（手元の入れ物）。
// 管理者の印（`Admin`）は、型だけなので、ここでは、名乗らせて渡す（入口が渡す所は、api-withdrawal.test.ts）。

const db: SharedDb = env.DB;
/** 切ったもの・消したものの記録（DK-0083。中身は、recovery/ の試験が見る）。 */
const CUTS: CutBindings = { CUTS: env.CUTS };
const BY = { account: 'acc-admin' } as Admin;
const NOW = 1_800_000_000_000;
/** D1 を、何度も読み書きする試験の、待ち時間の上限。 */
const D1_HEAVY_MS = 30_000;

const place = async (id: string, dueAt: number, erasingAt: number | null = null) => {
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, ?, ?, NULL)`).bind(id, `d-${id}`, NOW).run();
  await db.prepare(`INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) VALUES (?, ?, ?, ?)`).bind(id, NOW - 5, dueAt, erasingAt).run();
};
const logged = async () => (await db.prepare(`SELECT at, actor, action, account_id, discord_id, ends_at FROM admin_log ORDER BY id`).all()).results;

beforeAll(async () => {
  await migrate(db);
});

beforeEach(async () => {
  await db.prepare(`DELETE FROM accounts`).run();
  await db.prepare(`DELETE FROM admin_log`).run();
});

describe('退会の予約の一覧（listWithdrawals）', () => {
  test('消す時刻の、早い順に、番号・Discord の番号・選んだ時刻・消す時刻・消し始めたか。全部の数。読むだけ（履歴には、入らない）', async () => {
    expect(await listWithdrawals(db, BY)).toStrictEqual({ withdrawals: [], total: 0 });
    await place('acc-b', NOW + 2);
    await place('acc-a', NOW + 9);
    await place('acc-c', NOW - 1, NOW);
    expect(await listWithdrawals(db, BY)).toStrictEqual({
      withdrawals: [
        { accountId: 'acc-c', discordId: 'd-acc-c', detached: false, requestedAt: NOW - 5, dueAt: NOW - 1, erasing: true },
        { accountId: 'acc-b', discordId: 'd-acc-b', detached: false, requestedAt: NOW - 5, dueAt: NOW + 2, erasing: false },
        { accountId: 'acc-a', discordId: 'd-acc-a', detached: false, requestedAt: NOW - 5, dueAt: NOW + 9, erasing: false },
      ],
      total: 3,
    });
    expect(await logged()).toStrictEqual([]);
  });

  test(
    `返すのは、${LIST_MAX} 件まで（消す時刻の、早いほうから）。全部の数は、そのまま`,
    async () => {
      const ids = Array.from({ length: LIST_MAX + 2 }, (_, i) => `acc-${String(i).padStart(4, '0')}`);
      await db.batch(ids.map((id) => db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, ?, 1, NULL)`).bind(id, `d-${id}`)));
      await db.batch(ids.map((id, i) => db.prepare(`INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) VALUES (?, 1, ?, NULL)`).bind(id, NOW + i)));
      const { withdrawals, total } = await listWithdrawals(db, BY);
      expect([withdrawals.length, withdrawals[0]?.accountId, total]).toStrictEqual([LIST_MAX, ids[0], ids.length]);
    },
    D1_HEAVY_MS,
  );
});

describe('退会の予約を取り消す（cancelWithdrawalOf）', () => {
  test('取り消したら、true。同じ取引で、履歴に、1行。アカウントと、ほかの人の予約は、そのまま。期限を過ぎていても、まだ消し始めていなければ、取り消せる', async () => {
    await place('acc-1', NOW - 1);
    await place('acc-2', NOW + 1);
    expect(await cancelWithdrawalOf(CUTS, db, BY, 'acc-1', NOW)).toBe(true);
    expect((await listWithdrawals(db, BY)).withdrawals.map((one) => one.accountId)).toStrictEqual(['acc-2']);
    expect((await db.prepare(`SELECT id FROM accounts ORDER BY id`).all()).results).toStrictEqual([{ id: 'acc-1' }, { id: 'acc-2' }]);
    expect(await logged()).toStrictEqual([{ at: NOW, actor: 'acc-admin', action: 'withdrawal-cancel', account_id: 'acc-1', discord_id: null, ends_at: null }]);
  });

  test('予約が無い（2回め・無い番号）・もう消し始めているときは、何も変えずに、false。履歴にも、入らない', async () => {
    await place('acc-1', NOW + 1);
    await place('acc-2', NOW - 1, NOW - 1);
    expect(await cancelWithdrawalOf(CUTS, db, BY, 'acc-1', NOW)).toBe(true);
    for (const id of ['acc-1', 'acc-2', 'acc-none', '']) expect(await cancelWithdrawalOf(CUTS, db, BY, id, NOW + 1), id).toBe(false);
    expect((await listWithdrawals(db, BY)).withdrawals.map((one) => one.accountId)).toStrictEqual(['acc-2']);
    expect(await logged()).toHaveLength(1);
  });

  test('同時に、いくつ来ても、true は1つで、履歴も、1行', async () => {
    await place('acc-1', NOW + 1);
    const got = await Promise.all([0, 1, 2, 3].map((i) => cancelWithdrawalOf(CUTS, db, BY, 'acc-1', NOW + i)));
    expect(got.filter(Boolean)).toHaveLength(1);
    expect(await logged()).toHaveLength(1);
  });
});

test('型：退会の予約の操作は、パスキーの確かめが効いている管理者（Admin）として、だけ、呼べる', () => {
  const login = {} as AdminLogin;
  const calls = [
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    () => listWithdrawals(db, login),
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    () => cancelWithdrawalOf(CUTS, db, login, 'acc', NOW),
    // @ts-expect-error 印の無い値も、渡せない。
    () => cancelWithdrawalOf(CUTS, db, { account: 'acc-admin' }, 'acc', NOW),
  ];
  expect(calls).toHaveLength(3);
});
