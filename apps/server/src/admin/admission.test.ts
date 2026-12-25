import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { arrive, createAccount } from '../login/accounts.ts';
import type { Admin, AdminLogin } from '../login/admin.ts';
import { readSession, startSession } from '../login/session.ts';
import type { CutBindings } from '../recovery/cuts.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { grant, invite, LIST_MAX, listApplications, listInvitations, listMembers, refuse, revoke, uninvite } from './admission.ts';

// 入室を許可する、管理の操作（DK-0073）。共有のデータは、試験の実行環境の D1（手元の入れ物）。
// 管理者の印（`Admin`）は、型だけなので、ここでは、名乗らせて渡す（入口が渡す所は、entry-admin.test.ts と api-admin.test.ts）。

const db: SharedDb = env.DB;
/** 切ったもの・消したものの記録（DK-0083。中身は、recovery/ の試験が見る）。 */
const CUTS: CutBindings = { CUTS: env.CUTS };
const BY = { account: 'acc-admin' } as Admin;
const NOW = 1_800_000_000_000;
const EPOCH = '2026-01-01';
const ONE = { discordId: '400000000000000001', name: 'runner.one' };
const TWO = { discordId: '400000000000000002', name: 'Nelly#1337' };
const THREE = { discordId: '400000000000000003', name: '' };
/** D1 を、何度も読み書きする試験の、待ち時間の上限。 */
const D1_HEAVY_MS = 30_000;

type AccountRow = { id: string; discord_id: string; admitted_at: number | null };
const accounts = async () => (await db.prepare(`SELECT id, discord_id, admitted_at FROM accounts ORDER BY created_at, discord_id`).all<AccountRow>()).results;
const applied = async () => (await db.prepare(`SELECT account_id FROM applications ORDER BY applied_at, account_id`).all<{ account_id: string }>()).results.map((row) => row.account_id);
const invited = async () => (await db.prepare(`SELECT discord_id FROM invitations ORDER BY invited_at, discord_id`).all<{ discord_id: string }>()).results.map((row) => row.discord_id);

beforeAll(async () => {
  await migrate(db);
});

beforeEach(async () => {
  await db.prepare(`DELETE FROM accounts`).run();
  await db.prepare(`DELETE FROM invitations`).run();
});

describe('申請の一覧（listApplications）', () => {
  test('古い順に、アカウントの番号・Discord の番号・申請したときのユーザー名・申請した時刻・声をかけた人か。全部の数', async () => {
    expect(await listApplications(db, BY)).toStrictEqual({ applications: [], total: 0 });
    const two = await createAccount(db, 'approval', TWO, true, NOW + 2);
    const one = await createAccount(db, 'approval', ONE, true, NOW + 1);
    const three = await createAccount(db, 'approval', THREE, true, NOW + 3);
    await invite(db, BY, TWO.discordId, NOW);
    // 申請していない人の控えは、一覧に、出ない。
    await invite(db, BY, '400000000000000009', NOW);
    expect(await listApplications(db, BY)).toStrictEqual({
      applications: [
        { accountId: one, discordId: ONE.discordId, detached: false, discordName: 'runner.one', appliedAt: NOW + 1, invited: false },
        { accountId: two, discordId: TWO.discordId, detached: false, discordName: 'Nelly#1337', appliedAt: NOW + 2, invited: true },
        { accountId: three, discordId: THREE.discordId, detached: false, discordName: '', appliedAt: NOW + 3, invited: false },
      ],
      total: 3,
    });
  });

  test('申請の無い人（`token`・`open` で入った人・許可の済んだ人）は、出ない', async () => {
    await createAccount(db, 'token', ONE, true, NOW);
    await createAccount(db, 'open', TWO, false, NOW);
    const three = await createAccount(db, 'approval', THREE, true, NOW);
    expect(await grant(CUTS, db, BY, three, NOW + 1)).toBe(true);
    expect(await listApplications(db, BY)).toStrictEqual({ applications: [], total: 0 });
  });

  test(`返すのは、${LIST_MAX} 件まで（古いほうから）。全部の数は、そのまま`, async () => {
    const rows = Array.from({ length: LIST_MAX + 3 }, (_, i) => i);
    await db.batch(rows.map((i) => db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, ?, ?, NULL)`).bind(`acc-${i}`, `5000000000000${String(i).padStart(5, '0')}`, NOW)));
    await db.batch(rows.map((i) => db.prepare(`INSERT INTO applications (account_id, discord_name, applied_at) VALUES (?, '', ?)`).bind(`acc-${i}`, NOW + LIST_MAX + 3 - i)));
    const listed = await listApplications(db, BY);
    expect(listed.total).toBe(LIST_MAX + 3);
    expect(listed.applications).toHaveLength(LIST_MAX);
    // いちばん古いのは、最後に入れた番号。
    expect(listed.applications[0]?.accountId).toBe(`acc-${LIST_MAX + 2}`);
    expect(listed.applications.at(-1)?.accountId).toBe('acc-3');
  }, D1_HEAVY_MS);
});

describe('申請を、通す（grant）', () => {
  test('入室の欄が付き、申請の行と、その人の控えが、消える。ほかの人の申請・控えは、そのまま', async () => {
    const one = await createAccount(db, 'approval', ONE, true, NOW);
    const two = await createAccount(db, 'approval', TWO, true, NOW + 1);
    await invite(db, BY, ONE.discordId, NOW);
    await invite(db, BY, TWO.discordId, NOW + 1);
    expect(await grant(CUTS, db, BY, one, NOW + 5000)).toBe(true);
    expect(await accounts()).toStrictEqual([
      { id: one, discord_id: ONE.discordId, admitted_at: NOW + 5000 },
      { id: two, discord_id: TWO.discordId, admitted_at: null },
    ]);
    expect(await applied()).toStrictEqual([two]);
    expect(await invited()).toStrictEqual([TWO.discordId]);
    // Discord のユーザー名は、どこにも、残らない。
    expect(JSON.stringify((await db.prepare(`SELECT * FROM applications`).all()).results)).not.toContain('runner.one');
  });

  test('通した人は、その場で、入室を許可された人として、確かめられる（ログインは、そのまま）', async () => {
    const one = await createAccount(db, 'approval', ONE, true, NOW);
    const token = await startSession(db, one, EPOCH, NOW);
    expect(await readSession(db, token, EPOCH, NOW + 1)).toEqual({ id: one, admitted: false, suspended: false, withdrawing: null });
    await grant(CUTS, db, BY, one, NOW + 2);
    expect(await readSession(db, token, EPOCH, NOW + 3)).toEqual({ id: one, admitted: true, suspended: false, withdrawing: null });
  });

  test('申請の無い人には、入室の欄を、付けない（アカウントがあっても・控えがあっても・無い番号でも）。何も、変えない', async () => {
    const one = await createAccount(db, 'open', ONE, false, NOW);
    await invite(db, BY, ONE.discordId, NOW);
    const before = await accounts();
    for (const id of [one, 'acc-none', '', `${one} `]) expect(await grant(CUTS, db, BY, id, NOW + 1), id).toBe(false);
    expect(await accounts()).toStrictEqual(before);
    expect(await invited()).toStrictEqual([ONE.discordId]);
  });

  test('2回めは、false（申請が、もう無い）。入室の時刻は、変わらない', async () => {
    const one = await createAccount(db, 'approval', ONE, true, NOW);
    expect(await grant(CUTS, db, BY, one, NOW + 1)).toBe(true);
    expect(await grant(CUTS, db, BY, one, NOW + 2)).toBe(false);
    expect((await accounts())[0]?.admitted_at).toBe(NOW + 1);
  });

  test('前から、入室の欄が付いている人に、申請の行があっても（表に、直に入れた行）、入室の時刻は、変えない。申請の行は、消える', async () => {
    const one = await createAccount(db, 'token', ONE, true, NOW);
    await db.prepare(`INSERT INTO applications (account_id, discord_name, applied_at) VALUES (?, 'runner.one', ?)`).bind(one, NOW + 1).run();
    expect(await grant(CUTS, db, BY, one, NOW + 9000)).toBe(true);
    expect(await accounts()).toStrictEqual([{ id: one, discord_id: ONE.discordId, admitted_at: NOW }]);
    expect(await applied()).toStrictEqual([]);
  });

  test('同時に、いくつ来ても、通るのは、1つ', async () => {
    const one = await createAccount(db, 'approval', ONE, true, NOW);
    const got = await Promise.all(Array.from({ length: 5 }, (_, i) => grant(CUTS, db, BY, one, NOW + 1 + i)));
    expect(got.filter(Boolean)).toHaveLength(1);
    expect(await applied()).toStrictEqual([]);
  });
});

describe('申請を、断る（refuse）', () => {
  test('申請の行だけが、消える。アカウントも、ログインも、控えも、残る。入室の欄は、付かない', async () => {
    const one = await createAccount(db, 'approval', ONE, true, NOW);
    const two = await createAccount(db, 'approval', TWO, true, NOW + 1);
    const token = await startSession(db, one, EPOCH, NOW);
    await invite(db, BY, ONE.discordId, NOW);
    expect(await refuse(db, BY, one, NOW)).toBe(true);
    expect(await applied()).toStrictEqual([two]);
    expect((await accounts()).map((row) => [row.id, row.admitted_at])).toStrictEqual([
      [one, null],
      [two, null],
    ]);
    // 本人には、確認中のまま見える（ログインは、続いていて、入室は、まだ）。
    expect(await readSession(db, token, EPOCH, NOW + 1)).toEqual({ id: one, admitted: false, suspended: false, withdrawing: null });
    expect(await invited()).toStrictEqual([ONE.discordId]);
    // 2回め・無い番号は、false。
    expect(await refuse(db, BY, one, NOW)).toBe(false);
    expect(await refuse(db, BY, 'acc-none', NOW)).toBe(false);
  });

  test('断った人には、あとから、入室の欄を、付けられない（申請が無い）。もう1度、鍵を出して来れば、申請が入り直り、通せる', async () => {
    const one = await createAccount(db, 'approval', ONE, true, NOW);
    await refuse(db, BY, one, NOW);
    expect(await grant(CUTS, db, BY, one, NOW + 1)).toBe(false);
    // 鍵を出さずに来ても、入り直らない。
    await arrive(db, 'approval', ONE, { keyed: false, halted: false }, NOW + 2);
    expect(await listApplications(db, BY)).toStrictEqual({ applications: [], total: 0 });
    await arrive(db, 'approval', { ...ONE, name: 'renamed.one' }, { keyed: true, halted: false }, NOW + 3);
    expect(await listApplications(db, BY)).toStrictEqual({ applications: [{ accountId: one, discordId: ONE.discordId, detached: false, discordName: 'renamed.one', appliedAt: NOW + 3, invited: false }], total: 1 });
    expect(await grant(CUTS, db, BY, one, NOW + 4)).toBe(true);
    expect((await accounts())[0]?.admitted_at).toBe(NOW + 4);
  });
});

describe('入室を許可された人と、取り消し（listMembers・revoke）', () => {
  test('一覧は、許可の古い順。入室の前の人は、出ない', async () => {
    expect(await listMembers(db, BY)).toStrictEqual({ members: [], total: 0 });
    const one = await createAccount(db, 'approval', ONE, true, NOW);
    const two = await createAccount(db, 'approval', TWO, true, NOW + 1);
    await createAccount(db, 'approval', THREE, true, NOW + 2);
    await grant(CUTS, db, BY, two, NOW + 10);
    await grant(CUTS, db, BY, one, NOW + 20);
    expect(await listMembers(db, BY)).toStrictEqual({
      members: [
        { accountId: two, discordId: TWO.discordId, detached: false, admittedAt: NOW + 10 },
        { accountId: one, discordId: ONE.discordId, detached: false, admittedAt: NOW + 20 },
      ],
      total: 2,
    });
  });

  test(`入室を許可された人の一覧も、声をかけた人の控えの一覧も、返すのは、${LIST_MAX} 件まで（古いほうから）。全部の数は、そのまま`, async () => {
    const rows = Array.from({ length: LIST_MAX + 2 }, (_, i) => i);
    const idOf = (i: number) => `5000000000000${String(i).padStart(5, '0')}`;
    await db.batch(rows.map((i) => db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, ?, ?, ?)`).bind(`acc-${i}`, idOf(i), NOW, NOW + LIST_MAX + 2 - i)));
    await db.batch(rows.map((i) => db.prepare(`INSERT INTO invitations (discord_id, invited_at) VALUES (?, ?)`).bind(idOf(i), NOW + LIST_MAX + 2 - i)));
    const members = await listMembers(db, BY);
    expect(members.total).toBe(LIST_MAX + 2);
    expect(members.members).toHaveLength(LIST_MAX);
    expect([members.members[0]?.accountId, members.members.at(-1)?.accountId]).toStrictEqual([`acc-${LIST_MAX + 1}`, 'acc-2']);
    const invitations = await listInvitations(db, BY);
    expect(invitations.total).toBe(LIST_MAX + 2);
    expect(invitations.invitations).toHaveLength(LIST_MAX);
    expect([invitations.invitations[0]?.discordId, invitations.invitations.at(-1)?.discordId]).toStrictEqual([idOf(LIST_MAX + 1), idOf(2)]);
  }, D1_HEAVY_MS);

  test('取り消すと、入室の欄だけが、消える（アカウントも、ログインも、残る）。その場で、入室の前の人として、確かめられる', async () => {
    const one = await createAccount(db, 'token', ONE, true, NOW);
    const two = await createAccount(db, 'token', TWO, true, NOW + 1);
    const token = await startSession(db, one, EPOCH, NOW);
    expect(await revoke(CUTS, db, BY, one, NOW)).toBe(true);
    expect(await accounts()).toStrictEqual([
      { id: one, discord_id: ONE.discordId, admitted_at: null },
      { id: two, discord_id: TWO.discordId, admitted_at: NOW + 1 },
    ]);
    expect(await readSession(db, token, EPOCH, NOW + 1)).toEqual({ id: one, admitted: false, suspended: false, withdrawing: null });
    expect(await listMembers(db, BY)).toMatchObject({ total: 1 });
    // 2回め・入室の前の人・無い番号は、false。
    expect(await revoke(CUTS, db, BY, one, NOW)).toBe(false);
    expect(await revoke(CUTS, db, BY, 'acc-none', NOW)).toBe(false);
  });

  test('取り消した人は、鍵を出して来ても、入室の欄は、付かない。申請が入り直るだけ（`token` の形でも）', async () => {
    const one = await createAccount(db, 'token', ONE, true, NOW);
    await revoke(CUTS, db, BY, one, NOW);
    for (const mode of ['token', 'approval'] as const) {
      await arrive(db, mode, ONE, { keyed: true, halted: false }, NOW + 5);
      expect((await accounts())[0]?.admitted_at, mode).toBeNull();
      expect(await applied(), mode).toStrictEqual([one]);
    }
    expect(await grant(CUTS, db, BY, one, NOW + 6)).toBe(true);
  });
});

describe('声をかけた人の控え（invite・uninvite・listInvitations）', () => {
  test('入れた順の一覧。同じ番号は、1つ（2回めは、false で、時刻も、変えない）。消すと、無くなる', async () => {
    expect(await listInvitations(db, BY)).toStrictEqual({ invitations: [], total: 0 });
    expect(await invite(db, BY, TWO.discordId, NOW + 1)).toBe(true);
    expect(await invite(db, BY, ONE.discordId, NOW + 2)).toBe(true);
    expect(await invite(db, BY, TWO.discordId, NOW + 3)).toBe(false);
    expect(await listInvitations(db, BY)).toStrictEqual({
      invitations: [
        { discordId: TWO.discordId, invitedAt: NOW + 1 },
        { discordId: ONE.discordId, invitedAt: NOW + 2 },
      ],
      total: 2,
    });
    expect(await uninvite(db, BY, TWO.discordId, NOW)).toBe(true);
    expect(await uninvite(db, BY, TWO.discordId, NOW)).toBe(false);
    expect(await listInvitations(db, BY)).toStrictEqual({ invitations: [{ discordId: ONE.discordId, invitedAt: NOW + 2 }], total: 1 });
  });

  test('控えは、アカウントを作らない・入室の欄を付けない（番号を、先に入れておくだけ）', async () => {
    await invite(db, BY, ONE.discordId, NOW);
    expect(await accounts()).toStrictEqual([]);
    const one = await createAccount(db, 'approval', ONE, true, NOW + 1);
    expect(await accounts()).toStrictEqual([{ id: one, discord_id: ONE.discordId, admitted_at: null }]);
  });

  test('アカウントを消しても、控えは、残る（アカウントを、指していない）', async () => {
    const one = await createAccount(db, 'approval', ONE, true, NOW);
    await invite(db, BY, ONE.discordId, NOW);
    await db.prepare(`DELETE FROM accounts WHERE id = ?`).bind(one).run();
    expect(await invited()).toStrictEqual([ONE.discordId]);
  });
});

test('型：管理の操作は、パスキーの確かめが効いている管理者（Admin）として、だけ、呼べる', () => {
  const login = {} as AdminLogin;
  const calls = [
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    () => listApplications(db, login),
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    () => grant(CUTS, db, login, 'acc', NOW),
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    () => refuse(db, login, 'acc'),
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    () => listMembers(db, login),
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    () => revoke(CUTS, db, login, 'acc'),
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    () => listInvitations(db, login),
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    () => invite(db, login, '400000000000000001', NOW),
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    () => uninvite(db, login, '400000000000000001'),
    // @ts-expect-error 印の無い値も、渡せない。
    () => grant(CUTS, db, {}, 'acc', NOW),
  ];
  expect(calls).toHaveLength(9);
});
