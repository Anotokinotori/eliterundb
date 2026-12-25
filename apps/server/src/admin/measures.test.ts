import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Admin, AdminLogin } from '../login/admin.ts';
import { readSession, SESSION_MS, startSession } from '../login/session.ts';
import { type CutBindings, listCuts, refillCuts } from '../recovery/cuts.ts';
import { forgetCuts } from '../recovery/fake-cuts.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { LIST_MAX } from './log.ts';
import { lift, listSuspensions, signOut, suspend, sweepSuspensions } from './measures.ts';

// 措置の、管理の操作（DK-0074）。共有のデータは、試験の実行環境の D1（手元の入れ物）。
// 管理者の印（`Admin`）は、型だけなので、ここでは、名乗らせて渡す（入口が渡す所は、api-admin.test.ts）。

const db: SharedDb = env.DB;
/** 切ったもの・消したものの記録（DK-0083。中身は、recovery/ の試験が見る）。 */
const CUTS: CutBindings = { CUTS: env.CUTS };
const BY = { account: 'acc-admin' } as Admin;
const NOW = 1_800_000_000_000;
const EPOCH = '2026-01-01';
const ONE = '700000000000000001';
const TWO = '700000000000000002';
const THREE = '700000000000000003';
/** D1 を、何度も読み書きする試験の、待ち時間の上限。 */
const D1_HEAVY_MS = 30_000;

type Row = { discord_id: string; suspended_at: number; ends_at: number | null };
type LogRow = { at: number; actor: string; action: string; account_id: string | null; discord_id: string | null; ends_at: number | null };
const rows = async () => (await db.prepare(`SELECT discord_id, suspended_at, ends_at FROM suspensions ORDER BY discord_id`).all<Row>()).results;
const logged = async () => (await db.prepare(`SELECT at, actor, action, account_id, discord_id, ends_at FROM admin_log ORDER BY id`).all<LogRow>()).results;
const sessions = async () => (await db.prepare(`SELECT account_id FROM sessions ORDER BY account_id, created_at`).all<{ account_id: string }>()).results.map((row) => row.account_id);
const account = (id: string, discordId: string, admittedAt: number | null = NOW) => db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, ?, ?, ?)`).bind(id, discordId, NOW, admittedAt).run();

beforeAll(async () => {
  await migrate(db);
});

beforeEach(async () => {
  await db.prepare(`DELETE FROM accounts`).run();
  await db.prepare(`DELETE FROM suspensions`).run();
  await db.prepare(`DELETE FROM admin_log`).run();
});

describe('利用を止める（suspend）', () => {
  test('期限の無い止め（BAN）と、期限のある止め（一時停止）。番号に、1行。同じ取引で、履歴に、1行（だれが・いつ・相手の番号・期限）', async () => {
    expect(await suspend(CUTS, db, BY, ONE, null, NOW)).toBe(true);
    expect(await suspend(CUTS, db, BY, TWO, NOW + 86_400_000, NOW + 1)).toBe(true);
    expect(await rows()).toStrictEqual([
      { discord_id: ONE, suspended_at: NOW, ends_at: null },
      { discord_id: TWO, suspended_at: NOW + 1, ends_at: NOW + 86_400_000 },
    ]);
    expect(await logged()).toStrictEqual([
      { at: NOW, actor: 'acc-admin', action: 'suspend', account_id: null, discord_id: ONE, ends_at: null },
      { at: NOW + 1, actor: 'acc-admin', action: 'suspend', account_id: null, discord_id: TWO, ends_at: NOW + 86_400_000 },
    ]);
  });

  test('前から止めている番号を、もう1度止めると、期限と、止めた時刻を、書き換える（行は、1つ。履歴は、足す）。期限を、付ける・外す、のどちらも', async () => {
    await suspend(CUTS, db, BY, ONE, NOW + 1000, NOW);
    expect(await suspend(CUTS, db, BY, ONE, null, NOW + 1)).toBe(true);
    expect(await rows()).toStrictEqual([{ discord_id: ONE, suspended_at: NOW + 1, ends_at: null }]);
    expect(await suspend(CUTS, db, BY, ONE, NOW + 5000, NOW + 2)).toBe(true);
    expect(await rows()).toStrictEqual([{ discord_id: ONE, suspended_at: NOW + 2, ends_at: NOW + 5000 }]);
    expect((await logged()).map((row) => [row.action, row.ends_at])).toStrictEqual([
      ['suspend', NOW + 1000],
      ['suspend', null],
      ['suspend', NOW + 5000],
    ]);
  });

  test.each([
    ['小さい時刻', NOW - 3],
    ['同じ時刻', NOW],
  ])('前の止めより%sで、もう1度止めても（時計が戻った・止めるのが重なった）：期限は、あとから書いたほう。止めた時刻は、前の止めより、あと。切ったものの記録も、足し込みで、そろう', async (_name, at) => {
    await forgetCuts();
    await suspend(CUTS, db, BY, ONE, NOW + 1000, NOW);
    expect(await suspend(CUTS, db, BY, ONE, null, at)).toBe(true);
    expect(await rows()).toStrictEqual([{ discord_id: ONE, suspended_at: NOW + 1, ends_at: null }]);
    await refillCuts(CUTS, db, NOW + 2);
    expect(await listCuts(CUTS)).toStrictEqual([{ kind: 'suspend', id: ONE, at: NOW + 1, until: null }]);
  });

  test('期限が、今より先でなければ（今ちょうど・過ぎた時刻）、何も変えずに、false。履歴にも、入らない。前からの止めも、そのまま', async () => {
    await suspend(CUTS, db, BY, ONE, null, NOW);
    const before = { rows: await rows(), logged: await logged() };
    for (const endsAt of [NOW + 5, NOW + 4, 1]) expect(await suspend(CUTS, db, BY, ONE, endsAt, NOW + 5), String(endsAt)).toBe(false);
    expect(await suspend(CUTS, db, BY, TWO, NOW, NOW)).toBe(false);
    expect(await rows()).toStrictEqual(before.rows);
    expect(await logged()).toStrictEqual(before.logged);
    // 1 ミリ秒でも先なら、止める。
    expect(await suspend(CUTS, db, BY, TWO, NOW + 1, NOW)).toBe(true);
  });

  test('止めた人は、その場で、止められている人として、確かめられる。ログインは、切れない。入室の欄も、アカウントも、そのまま', async () => {
    await account('acc-1', ONE);
    const token = await startSession(db, 'acc-1', EPOCH, NOW);
    expect(await readSession(db, token, EPOCH, NOW + 1)).toEqual({ id: 'acc-1', admitted: true, suspended: false, withdrawing: null });
    await suspend(CUTS, db, BY, ONE, NOW + 1000, NOW + 2);
    expect(await readSession(db, token, EPOCH, NOW + 3)).toEqual({ id: 'acc-1', admitted: true, suspended: true, withdrawing: null });
    expect(await sessions()).toStrictEqual(['acc-1']);
    // 期限が過ぎると、何もしなくても、効かなくなる（行は、次の、止める・外す操作まで、残る）。
    expect(await readSession(db, token, EPOCH, NOW + 1000)).toEqual({ id: 'acc-1', admitted: true, suspended: false, withdrawing: null });
    expect(await rows()).toHaveLength(1);
  });

  test('アカウントの無い番号も、止められる。アカウントを消しても、止めは、残る（アカウントを、指していない）', async () => {
    expect(await suspend(CUTS, db, BY, THREE, null, NOW)).toBe(true);
    await account('acc-1', ONE);
    await suspend(CUTS, db, BY, ONE, null, NOW + 1);
    await db.prepare(`DELETE FROM accounts`).run();
    expect((await rows()).map((row) => row.discord_id)).toStrictEqual([ONE, THREE]);
  });

  test('ついでに、期限の過ぎた行を消す（期限の無い行・期限が先の行・今、置いた行は、残る）', async () => {
    await suspend(CUTS, db, BY, ONE, NOW + 10, NOW);
    await suspend(CUTS, db, BY, TWO, NOW + 1000, NOW);
    await suspend(CUTS, db, BY, THREE, null, NOW);
    // 期限ちょうどの行も、過ぎている。
    await suspend(CUTS, db, BY, '700000000000000004', NOW + 2000, NOW + 10);
    expect((await rows()).map((row) => row.discord_id)).toStrictEqual([TWO, THREE, '700000000000000004']);
  });
});

describe('止めを外す（lift）', () => {
  test('効いている止めを消す（期限の無い止めも・期限が先の止めも）。同じ取引で、履歴に、1行。2回め・無い番号は、false で、履歴にも、入らない', async () => {
    await suspend(CUTS, db, BY, ONE, null, NOW);
    await suspend(CUTS, db, BY, TWO, NOW + 1000, NOW);
    await db.prepare(`DELETE FROM admin_log`).run();
    expect(await lift(CUTS, db, BY, ONE, NOW + 1)).toBe(true);
    expect(await lift(CUTS, db, BY, TWO, NOW + 2)).toBe(true);
    expect(await rows()).toStrictEqual([]);
    expect(await lift(CUTS, db, BY, ONE, NOW + 3)).toBe(false);
    expect(await lift(CUTS, db, BY, THREE, NOW + 3)).toBe(false);
    expect(await logged()).toStrictEqual([
      { at: NOW + 1, actor: 'acc-admin', action: 'lift', account_id: null, discord_id: ONE, ends_at: null },
      { at: NOW + 2, actor: 'acc-admin', action: 'lift', account_id: null, discord_id: TWO, ends_at: null },
    ]);
  });

  test('外すのは、その番号の止めだけ。外した人は、その場で、止められていない人として、確かめられる', async () => {
    await account('acc-1', ONE);
    const token = await startSession(db, 'acc-1', EPOCH, NOW);
    await suspend(CUTS, db, BY, ONE, null, NOW);
    await suspend(CUTS, db, BY, TWO, null, NOW);
    expect((await readSession(db, token, EPOCH, NOW + 1))?.suspended).toBe(true);
    expect(await lift(CUTS, db, BY, ONE, NOW + 1)).toBe(true);
    expect((await readSession(db, token, EPOCH, NOW + 2))?.suspended).toBe(false);
    expect((await rows()).map((row) => row.discord_id)).toStrictEqual([TWO]);
  });

  test('期限の過ぎた止めは、外すものが無い（false。履歴にも、入らない）。行は、ついでに、消える（ほかの番号の、過ぎた行も）', async () => {
    await suspend(CUTS, db, BY, ONE, NOW + 10, NOW);
    await suspend(CUTS, db, BY, TWO, NOW + 5, NOW);
    await suspend(CUTS, db, BY, THREE, null, NOW);
    await db.prepare(`DELETE FROM admin_log`).run();
    // 期限ちょうどは、過ぎている。
    expect(await lift(CUTS, db, BY, ONE, NOW + 10)).toBe(false);
    expect(await logged()).toStrictEqual([]);
    expect((await rows()).map((row) => row.discord_id)).toStrictEqual([THREE]);
  });

  test('同時に、いくつ来ても、外れるのは、1回（履歴も、1行）', async () => {
    await suspend(CUTS, db, BY, ONE, null, NOW);
    await db.prepare(`DELETE FROM admin_log`).run();
    const got = await Promise.all(Array.from({ length: 5 }, (_, i) => lift(CUTS, db, BY, ONE, NOW + 1 + i)));
    expect(got.filter(Boolean)).toHaveLength(1);
    expect(await logged()).toHaveLength(1);
  });
});

describe('効いている止めの一覧（listSuspensions）', () => {
  test('止めた順に、番号・止めた時刻・期限・その番号のアカウント（無ければ、null）。期限の過ぎた行は、出ない・数えない', async () => {
    expect(await listSuspensions(db, BY, NOW)).toStrictEqual({ suspensions: [], total: 0 });
    await account('acc-2', TWO, null);
    await account('acc-9', '700000000000000009');
    await db
      .prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES (?, ?, NULL), (?, ?, ?), (?, ?, ?), (?, ?, ?)`)
      .bind(THREE, NOW + 3, TWO, NOW + 1, NOW + 500, ONE, NOW + 2, NOW + 100, '700000000000000004', NOW, NOW + 99)
      .run();
    expect(await listSuspensions(db, BY, NOW + 99)).toStrictEqual({
      suspensions: [
        { discordId: TWO, suspendedAt: NOW + 1, endsAt: NOW + 500, accountId: 'acc-2' },
        { discordId: ONE, suspendedAt: NOW + 2, endsAt: NOW + 100, accountId: null },
        { discordId: THREE, suspendedAt: NOW + 3, endsAt: null, accountId: null },
      ],
      total: 3,
    });
    // 時刻が進むと、過ぎたものが、出なくなる（期限ちょうども）。読むだけで、行は、消さない。
    expect((await listSuspensions(db, BY, NOW + 500)).suspensions.map((one) => one.discordId)).toStrictEqual([THREE]);
    expect(await listSuspensions(db, BY, NOW + 500)).toMatchObject({ total: 1 });
    expect(await rows()).toHaveLength(4);
  });

  test(
    `返すのは、${LIST_MAX} 件まで（古いほうから）。全部の数は、そのまま`,
    async () => {
      const ids = Array.from({ length: LIST_MAX + 2 }, (_, i) => `7100000000000${String(i).padStart(5, '0')}`);
      await db.batch(ids.map((id, i) => db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES (?, ?, NULL)`).bind(id, NOW + LIST_MAX + 2 - i)));
      const listed = await listSuspensions(db, BY, NOW);
      expect(listed.total).toBe(LIST_MAX + 2);
      expect(listed.suspensions).toHaveLength(LIST_MAX);
      expect([listed.suspensions[0]?.discordId, listed.suspensions.at(-1)?.discordId]).toStrictEqual([ids.at(-1), ids[2]]);
    },
    D1_HEAVY_MS,
  );
});

describe('アカウントごとに、ログインを切る（signOut）', () => {
  test('そのアカウントの、ログインの行を、全部消す（期限の切れた行も。管理の確かめの行も、一緒に消える）。ほかの人のログインは、残る。同じ取引で、履歴に、1行', async () => {
    await account('acc-1', ONE);
    await account('acc-2', TWO);
    const first = await startSession(db, 'acc-1', EPOCH, NOW);
    const second = await startSession(db, 'acc-1', EPOCH, NOW + 1);
    await startSession(db, 'acc-1', EPOCH, NOW - SESSION_MS);
    const other = await startSession(db, 'acc-2', EPOCH, NOW);
    await db.prepare(`INSERT INTO admin_checks (session, challenge, challenge_expires_at, checked_until) SELECT token_hash, NULL, NULL, ? FROM sessions WHERE account_id = 'acc-1'`).bind(NOW + 1000).run();
    expect(await sessions()).toStrictEqual(['acc-1', 'acc-1', 'acc-1', 'acc-2']);
    expect(await signOut(db, BY, 'acc-1', NOW + 2)).toBe(true);
    expect(await sessions()).toStrictEqual(['acc-2']);
    expect((await db.prepare(`SELECT session FROM admin_checks`).all()).results).toStrictEqual([]);
    for (const token of [first, second]) expect(await readSession(db, token, EPOCH, NOW + 3)).toBeNull();
    expect(await readSession(db, other, EPOCH, NOW + 3)).toEqual({ id: 'acc-2', admitted: true, suspended: false, withdrawing: null });
    expect(await logged()).toStrictEqual([{ at: NOW + 2, actor: 'acc-admin', action: 'sign-out', account_id: 'acc-1', discord_id: null, ends_at: null }]);
  });

  test('アカウントも、入室の欄も、そのまま。本人は、ログインし直せる', async () => {
    await account('acc-1', ONE);
    await startSession(db, 'acc-1', EPOCH, NOW);
    await signOut(db, BY, 'acc-1', NOW + 1);
    expect((await db.prepare(`SELECT id, admitted_at FROM accounts`).all()).results).toStrictEqual([{ id: 'acc-1', admitted_at: NOW }]);
    const again = await startSession(db, 'acc-1', EPOCH, NOW + 2);
    expect(await readSession(db, again, EPOCH, NOW + 3)).toEqual({ id: 'acc-1', admitted: true, suspended: false, withdrawing: null });
  });

  test('ログインの行が無ければ（2回め・ログインしていない人・無い番号）、false。履歴にも、入らない', async () => {
    await account('acc-1', ONE);
    await account('acc-2', TWO);
    await startSession(db, 'acc-2', EPOCH, NOW);
    for (const id of ['acc-1', 'acc-none', '']) expect(await signOut(db, BY, id, NOW + 1), id).toBe(false);
    expect(await signOut(db, BY, 'acc-2', NOW + 1)).toBe(true);
    expect(await signOut(db, BY, 'acc-2', NOW + 2)).toBe(false);
    expect((await logged()).map((row) => [row.action, row.account_id])).toStrictEqual([['sign-out', 'acc-2']]);
  });
});

test('期限の過ぎた止めの行を消す（sweepSuspensions。時刻で動く処理が呼ぶ）：期限が、今ちょうど・過ぎた行だけ。効いている止めは、残る。履歴には、入らない', async () => {
  await suspend(CUTS, db, BY, ONE, NOW + 1, NOW);
  await suspend(CUTS, db, BY, TWO, NOW + 2, NOW);
  await suspend(CUTS, db, BY, THREE, null, NOW);
  const before = await logged();
  await sweepSuspensions(db, NOW + 1);
  expect((await rows()).map((row) => row.discord_id)).toStrictEqual([TWO, THREE]);
  expect(await logged()).toStrictEqual(before);
});

test('型：措置の操作は、パスキーの確かめが効いている管理者（Admin）として、だけ、呼べる', () => {
  const login = {} as AdminLogin;
  const calls = [
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    () => listSuspensions(db, login, NOW),
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    () => suspend(CUTS, db, login, ONE, null, NOW),
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    () => lift(CUTS, db, login, ONE, NOW),
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    () => signOut(db, login, 'acc', NOW),
    // @ts-expect-error 印の無い値も、渡せない。
    () => suspend(CUTS, db, { account: 'acc-admin' }, ONE, null, NOW),
  ];
  expect(calls).toHaveLength(5);
});
