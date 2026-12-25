import { createExecutionContext } from 'cloudflare:test';
import { env as workerEnv } from 'cloudflare:workers';
import { hc, type InferResponseType } from 'hono/client';
import { afterEach, beforeAll, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { WITHDRAW_WAIT_MS } from './account/withdrawal.ts';
import type { Api, Bindings } from './api.ts';
import { stopsBy } from './fake-stops.ts';
import { API_HEADERS } from './headers.ts';
import entrypoint from './index.ts';
import { type FakeAuthenticator, fakeAuthenticator } from './login/fake-authenticator.ts';
import { handedToken } from './login/fake-admin.ts';
import { CLEARED_COOKIE, SESSION_COOKIE, startSession } from './login/session.ts';
import { type Taken, visitBackups } from './recovery/backups.ts';
import { type Cut, CUT_KINDS, listCuts } from './recovery/cuts.ts';
import { forgetBackups, watchedBackups } from './recovery/fake-backups.ts';
import { forgetCuts, restore, snapshot, watchedCuts } from './recovery/fake-cuts.ts';
import type { Applied, ApplyRefused } from './recovery/reapply.ts';
import type { Look, Prepared, PrepareRefused, RestoredShared, RestoreRefused } from './recovery/restore.ts';
import { shared, type SharedDb } from './shared/db.ts';

// 切ったもの・消したものの記録（DK-0083）と、復元の口（DK-0091・DK-0092）を、道から通す：どの道の操作が、記録に入るか・復元の道の、
// 相手と、答えの形。Worker の入口（index.ts）から呼ぶ。認証器は、作り物。中身は、recovery/ の下の試験。手順のとおりの通しは、
// api-recovery-drill.test.ts。

const db: SharedDb = workerEnv.DB;
const EPOCH = '2026-01-01';
const ADMIN_ID = '300000000000000001';
const MEMBER_ID = '300000000000000002';
const HERE = 'http://localhost';
const APPLY = '/api/admin/recovery/apply';
const LOOK = '/api/admin/recovery/look';
const PREPARE = '/api/admin/recovery/prepare';
const RESTORE = '/api/admin/recovery/restore';
const TAKE = '/api/admin/recovery/take';
const OWN = { origin: HERE, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
let key: FakeAuthenticator;
let run = 0;
let member = '';

const envOf = (rest: Bindings = {}): Bindings => ({ DB: workerEnv.DB, USER: workerEnv.USER, CUTS: workerEnv.CUTS, BACKUPS: workerEnv.BACKUPS, SESSION_EPOCH: EPOCH, ADMIN_DISCORD_ID: ADMIN_ID, ADMIN_PASSKEYS: key.setting, ...rest });
const call = (path: string, env: Bindings, init: RequestInit = {}) => entrypoint.fetch(new Request(`${HERE}${path}`, init) as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
const post = (path: string, env: Bindings, token: string | null, body?: unknown) => call(path, env, { method: 'POST', headers: token === null ? OWN : { ...OWN, cookie: `${SESSION_COOKIE}=${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const get = (path: string, env: Bindings, token: string) => call(path, env, { headers: { cookie: `${SESSION_COOKIE}=${token}` } });
async function ok<T>(answer: Promise<Response>): Promise<T> {
  const res = await answer;
  expect(res.status, res.url).toBe(200);
  return (await res.json()) as T;
}
/** その人のログインを作る（管理者なら、パスキーの確かめも通す）。 */
const signIn = (id: string) => startSession(db, id, EPOCH, Date.now());
async function admin(env: Bindings): Promise<string> {
  const token = await signIn('acc-admin');
  const { challenge, rpId } = await ok<{ challenge: string; rpId: string }>(post('/api/admin/passkey/challenge', env, token));
  const res = await post('/api/admin/passkey/verify', env, token, await key.answer({ challenge, origin: HERE, rpId }));
  expect(res.status).toBe(200);
  return handedToken(res);
}
const kinds = async () => (await listCuts(workerEnv)).map((cut: Cut) => [cut.kind, cut.id]);
const memberRow = () => db.prepare(`SELECT admitted_at FROM accounts WHERE id = ?`).bind(member).first<{ admitted_at: number | null }>();

beforeAll(async () => {
  await shared.check({ DB: db });
  key = await fakeAuthenticator('es256');
});

beforeEach(async () => {
  run += 1;
  member = `acc-recovery-${run}`;
  const now = Date.now();
  for (const table of ['accounts', 'suspensions', 'admin_log', 'invitations', 'pulse']) await db.prepare(`DELETE FROM ${table}`).run();
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-admin', ?1, ?3, ?3), (?4, ?2, ?3, ?3)`).bind(ADMIN_ID, MEMBER_ID, now - 1000, member).run();
  await forgetCuts();
  await forgetBackups();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('道の操作が、記録に入る', () => {
  test('管理の道：取り消す → 通す・止める → 外す・写しを消す予約を置く → 取り消す', async () => {
    const env = envOf();
    const token = await admin(env);
    expect(await ok(post('/api/admin/members/revoke', env, token, { accountId: member }))).toStrictEqual({ revoked: true });
    expect(await kinds()).toStrictEqual([['revoke', member]]);
    await db.prepare(`INSERT INTO applications (account_id, discord_name, applied_at) VALUES (?, '', 1)`).bind(member).run();
    expect(await ok(post('/api/admin/applications/grant', env, token, { accountId: member }))).toStrictEqual({ granted: true });
    expect(await kinds()).toStrictEqual([]);
    const until = Date.now() + 60_000;
    expect(await ok(post('/api/admin/suspensions/add', env, token, { discordId: MEMBER_ID, until }))).toStrictEqual({ suspended: true });
    const [suspended] = await listCuts(workerEnv);
    expect(suspended).toStrictEqual({ kind: 'suspend', id: MEMBER_ID, at: suspended?.at, until });
    expect(Math.abs((suspended?.at ?? 0) - Date.now())).toBeLessThan(60_000);
    expect(await ok(post('/api/admin/suspensions/remove', env, token, { discordId: MEMBER_ID }))).toStrictEqual({ lifted: true });
    expect(await kinds()).toStrictEqual([]);
    await ok(post('/api/admin/sync/copy/erase', env, token, { accountId: member }));
    expect(await kinds()).toStrictEqual([['copy-erase', member]]);
    expect(await ok(post('/api/admin/sync/copy/keep', env, token, { accountId: member }))).toStrictEqual({ kept: true });
    expect(await kinds()).toStrictEqual([]);
    // 記録に入れない操作：同期を止める・端末を外す・ログインを切る・控え。
    await ok(post('/api/admin/sync/hold', env, token, { accountId: member }));
    await ok(post('/api/admin/sync/devices/unlink', env, token, { accountId: member, device: 'device-1' }));
    await ok(post('/api/admin/invitations/add', env, token, { discordId: MEMBER_ID }));
    await ok(post('/api/admin/accounts/sign-out', env, token, { accountId: member }));
    expect(await kinds()).toStrictEqual([]);
  });

  test('本人の道：写しを消す予約と、退会。取り消しは、本人の道でも・管理の道でも', async () => {
    const env = envOf();
    const own = await signIn(member);
    await ok(post('/api/sync/copy/erase', env, own));
    expect(await kinds()).toStrictEqual([['copy-erase', member]]);
    expect(await ok(post('/api/sync/copy/keep', env, own))).toStrictEqual({ kept: true });
    expect(await kinds()).toStrictEqual([]);
    const { withdrawing } = await ok<{ withdrawing: { requestedAt: number; dueAt: number } }>(post('/api/withdrawal/request', env, own));
    expect(await listCuts(workerEnv)).toStrictEqual([{ kind: 'withdraw', id: member, at: withdrawing.requestedAt, until: withdrawing.dueAt }]);
    expect(await ok(post('/api/withdrawal/cancel', env, await signIn(member)))).toStrictEqual({ cancelled: true });
    expect(await kinds()).toStrictEqual([['stay', member]]);
    await ok(post('/api/withdrawal/request', env, await signIn(member)));
    expect(await kinds()).toStrictEqual([['withdraw', member]]);
    expect(await ok(post('/api/admin/withdrawals/cancel', env, await admin(env), { accountId: member }))).toStrictEqual({ cancelled: true });
    expect(await kinds()).toStrictEqual([['stay', member]]);
  });
});

test('記録の入れ物が使えないとき：取り消す・止める・退会は、道から、できる。写しを消す予約は、failed（500）で、置かれない', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const broken = [envOf({ ...watchedCuts(workerEnv.CUTS, { note: 'fails' }) }), (({ CUTS: _none, ...rest }) => rest)(envOf())];
  for (const env of broken) {
    for (const statement of [`UPDATE accounts SET admitted_at = 1`, `DELETE FROM suspensions`, `DELETE FROM withdrawals`]) await db.prepare(statement).run();
    const token = await admin(env);
    const own = await signIn(member);
    const res = await post('/api/sync/copy/erase', env, own);
    expect([res.status, await res.json()]).toStrictEqual([500, { error: 'failed' }]);
    expect(await ok(get('/api/sync/devices', env, own))).toMatchObject({ erasing: null });
    expect(await ok(post('/api/admin/members/revoke', env, token, { accountId: member }))).toStrictEqual({ revoked: true });
    expect(await ok(post('/api/admin/suspensions/add', env, token, { discordId: MEMBER_ID, until: null }))).toStrictEqual({ suspended: true });
    expect(await ok(post('/api/withdrawal/request', env, await signIn(member)))).toMatchObject({ withdrawing: { dueAt: expect.any(Number) } });
  }
  expect(await kinds()).toStrictEqual([]);
  expect(JSON.stringify(error.mock.calls)).toContain('cut log failed');
  expect(JSON.stringify(error.mock.calls)).not.toContain(MEMBER_ID);
});

describe('記録を、当て直す道（POST /api/admin/recovery/apply）', () => {
  test('前の時点に戻して、サイトを止めたまま、管理者が入り直して、当て直す。答えは、記録の数と、種類ごとの、変わった数。全員のログインが切れ、呼んだ管理者のクッキーも消える', async () => {
    const taken = await snapshot(db);
    const env = envOf();
    const token = await admin(env);
    await ok(post('/api/admin/members/revoke', env, token, { accountId: member }));
    await ok(post('/api/admin/suspensions/add', env, token, { discordId: MEMBER_ID, until: null }));
    await ok(post('/api/withdrawal/request', env, await signIn(member)));
    await restore(db, taken);
    expect((await memberRow())?.admitted_at).not.toBeNull();
    const halted = envOf({ HALT: 'site' });
    // 戻したあとは、前のログインは、効かない（戻す前の時点に、無かった）。
    expect((await post(APPLY, halted, token, {})).status).toBe(401);
    const again = await admin(halted);
    const res = await post(APPLY, halted, again, {});
    expect(res.status).toBe(200);
    for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), header).toBe(value);
    expect(res.headers.get('set-cookie')).toBe(CLEARED_COOKIE);
    const none = Object.fromEntries(CUT_KINDS.map((kind) => [kind, 0]));
    expect(await res.json()).toStrictEqual({ applied: { records: 3, changed: { ...none, revoke: 1, suspend: 1, withdraw: 1 }, returned: null, requests: null } });
    expect((await memberRow())?.admitted_at).toBeNull();
    expect((await post(APPLY, halted, again, {})).status).toBe(401);
    // 入り直して、もう1度呼んでも、同じ（変わった行は、無い）。サイトを開けると、本人には、止められていて、退会の予約がある、と見える。
    expect(await ok<{ applied: Applied }>(post(APPLY, halted, await admin(halted), {}))).toMatchObject({ applied: { records: 3, changed: { revoke: 0, suspend: 0, withdraw: 0 } } });
    const mine = await ok<{ withdrawing: { dueAt: number } }>(get('/api/session', env, await signIn(member)));
    expect(mine).toMatchObject({ admitted: false, suspended: true });
    expect(mine.withdrawing.dueAt).toBeGreaterThan(Date.now() + WITHDRAW_WAIT_MS - 60_000);
    expect((await db.prepare(`SELECT action FROM admin_log`).all<{ action: string }>()).results.map((row) => row.action)).toStrictEqual(['recovery-apply', 'recovery-apply']);
  });

  test('サイトを止めていなければ、何も変えずに、applied が null。ログインも、切れない。`all` と、機能 admin の停止では、道が断る', async () => {
    const env = envOf();
    const token = await admin(env);
    await ok(post('/api/admin/members/revoke', env, token, { accountId: member }));
    await db.prepare(`UPDATE accounts SET admitted_at = 1`).run();
    for (const HALT of ['', 'later', 'sync']) {
      const res = await post(APPLY, envOf({ HALT }), token, {});
      expect([res.status, res.headers.get('set-cookie'), await res.json()], HALT).toStrictEqual([200, null, { applied: null }]);
    }
    for (const HALT of ['all', 'admin', 'site admin']) expect((await post(APPLY, envOf({ HALT }), token, {})).status, HALT).toBe(503);
    expect((await memberRow())?.admitted_at).toBe(1);
    expect((await get('/api/session', env, token)).status).toBe(200);
  });

  test('管理者でない人・パスキーの確かめの前の管理者は、当て直せない。記録が読めなければ、failed（500）で、何も変わらず、ログインも、切れない', async () => {
    const halted = envOf({ HALT: 'site' });
    expect((await post(APPLY, halted, null, {})).status).toBe(401);
    for (const id of [member, 'acc-admin']) expect((await post(APPLY, halted, await signIn(id), {})).status, id).toBe(403);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const token = await admin(halted);
    const res = await post(APPLY, { ...halted, ...watchedCuts(workerEnv.CUTS, { list: 'fails' }) }, token, {});
    expect([res.status, res.headers.get('set-cookie'), await res.json()]).toStrictEqual([500, null, { error: 'failed' }]);
    expect((await post(APPLY, halted, token, {})).status).toBe(200);
  });
});

describe('見る道（POST /api/admin/recovery/look。DK-0092）', () => {
  test('管理者に、止めているか・戻っているか・復元の並び・写しの一覧・行の数・違いを見せる。サイトを止めていても、答える。違いのほかには、中身（番号など）を、返さない', async () => {
    const env = envOf();
    const token = await admin(env);
    expect(await ok(post(LOOK, env, token, {}))).toStrictEqual({ halted: false, standing: 'level', pulseAt: null, restores: [], backups: [], late: true, tables: expect.any(Array), differences: null });
    const now = Date.now();
    await visitBackups(env, stopsBy(), now);
    for (const HALT of ['', 'site', 'later']) {
      const res = await post(LOOK, envOf({ HALT }), token, {});
      const text = await res.clone().text();
      expect(res.status, HALT).toBe(200);
      for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), header).toBe(value);
      const look = await res.json<Look>();
      expect([look.halted, look.backups.length, look.late], HALT).toStrictEqual([HALT === 'site', 1, false]);
      expect(Object.keys(look.backups[0] ?? {}).sort()).toStrictEqual(['byHand', 'discarded', 'tables', 'takenAt', 'usable', 'version', 'whole']);
      expect(look.backups[0]).toMatchObject({ takenAt: now, whole: true, usable: true, byHand: false, discarded: false });
      expect(look.backups[0]?.tables).toContainEqual({ name: 'accounts', rows: 2 });
      expect(look.tables).toContainEqual({ name: 'accounts', rows: 2 });
      for (const secret of [ADMIN_ID, MEMBER_ID, member, 'acc-admin']) expect(text).not.toContain(secret);
    }
    // 比べる写しを言えば、違い（相手の番号）が出る。
    await db.prepare(`UPDATE accounts SET admitted_at = NULL WHERE id = ?`).bind(member).run();
    expect((await ok<Look>(post(LOOK, env, token, { against: now }))).differences).toMatchObject({ takenAt: now, members: { gone: [{ accountId: member, discordId: MEMBER_ID }], goneTotal: 1, backTotal: 0 } });
    for (const HALT of ['all', 'admin']) expect((await post(LOOK, envOf({ HALT }), token, {})).status, HALT).toBe(503);
  });

  test('遅れているか・使えるかは、呼んだ時刻から数える', async () => {
    const env = envOf();
    const token = await admin(env);
    const DAY = 24 * 60 * 60 * 1000;
    for (const [days, usable, late] of [[7, true, false], [9, true, true], [40, true, true], [42, false, true]] as const) {
      await forgetBackups();
      await visitBackups(env, stopsBy(), Date.now() - days * DAY);
      const seen = await ok<Look>(post(LOOK, env, token, {}));
      expect([seen.backups.map((backup) => [backup.whole, backup.usable]), seen.late], `${days} 日前`).toStrictEqual([[[true, usable]], late]);
    }
  });

  test('入れ物が読めなければ、failed（500）で、写しが無い、とは答えない', async () => {
    const env = envOf();
    const token = await admin(env);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { BACKUPS: _backups, ...noBackups } = env;
    const { CUTS: _cuts, ...noCuts } = env;
    for (const broken of [{ ...env, BACKUPS: watchedBackups(workerEnv.BACKUPS, { list: 'fails' }) }, { ...env, ...watchedCuts(workerEnv.CUTS, { seen: 'fails' }) }, noBackups, noCuts]) {
      const res = await post(LOOK, broken, token, {});
      expect([res.status, await res.json()]).toStrictEqual([500, { error: 'failed' }]);
    }
  });
});

describe('支度・写しから戻す・今すぐ写しを取る道（DK-0091）', () => {
  test('当て直すのを断ったとき・支度がそろわずに写しから戻さなかったときは、ログインも、クッキーも、残る。anyway を付ければ、進む', async () => {
    const env = envOf({ HALT: 'site' });
    const token = await admin(env);
    const { taken } = await ok<{ taken: { takenAt: number } }>(post(TAKE, env, token));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const full = { ...env, BACKUPS: watchedBackups(workerEnv.BACKUPS, { take: 'fails' }) };
    const unready = await post(RESTORE, full, token, { takenAt: taken.takenAt });
    expect([unready.status, unready.headers.get('set-cookie'), await unready.json()]).toStrictEqual([200, null, { restored: { refused: 'unready' } }]);
    await db.prepare(`DELETE FROM pulse`).run();
    const lost = await post(APPLY, env, token, {});
    expect([lost.status, lost.headers.get('set-cookie'), await lost.json()]).toStrictEqual([200, null, { applied: { refused: 'lost' } }]);
    await db.prepare(`INSERT INTO pulse (id, at) VALUES (1, ?)`).bind(Date.now()).run();
    expect(await ok(post(RESTORE, full, token, { takenAt: taken.takenAt, anyway: true }))).toMatchObject({ restored: { takenAt: taken.takenAt, prepared: { before: null } } });
  });

  test('答えの形。写しから戻すと、全員のログインが切れ、呼んだ管理者のクッキーも消える。断ったときは、切れない', async () => {
    const env = envOf({ HALT: 'site' });
    const token = await admin(env);
    const { taken } = await ok<{ taken: { takenAt: number } }>(post(TAKE, env, token));
    await db.prepare(`DELETE FROM accounts WHERE id = ?`).bind(member).run();
    expect(await ok(post(PREPARE, env, token, { to: taken.takenAt }))).toStrictEqual({ prepared: { noted: true, before: expect.any(Number) } });
    expect(await ok(post(PREPARE, env, token, { to: Date.now() + 60_000 }))).toStrictEqual({ prepared: { refused: 'time' } });
    const refused = await post(RESTORE, env, token, { takenAt: 1 });
    expect([refused.status, refused.headers.get('set-cookie'), await refused.json()]).toStrictEqual([200, null, { restored: { refused: 'gone' } }]);
    const res = await post(RESTORE, env, token, { takenAt: taken.takenAt });
    expect([res.status, res.headers.get('set-cookie')]).toStrictEqual([200, CLEARED_COOKIE]);
    expect(await res.json()).toMatchObject({ restored: { takenAt: taken.takenAt, applied: { records: 0, returned: 0 }, leftOut: [], prepared: { noted: true } } });
    expect(await memberRow()).not.toBeNull();
    expect((await post(LOOK, env, token, {})).status).toBe(401);
    expect(await ok(post(LOOK, env, await admin(env), {}))).toMatchObject({ halted: true, standing: 'level', restores: [{ to: taken.takenAt, opened: false }] });
  });

  test('サイトを止めていなければ、支度・当て直し・写しから戻すのは、null で、何も変えない。今すぐ写しを取るのは、できる', async () => {
    const env = envOf();
    const token = await admin(env);
    const { taken } = await ok<{ taken: { takenAt: number } }>(post(TAKE, env, token));
    await db.prepare(`DELETE FROM accounts WHERE id = ?`).bind(member).run();
    expect(await ok(post(PREPARE, env, token, { to: taken.takenAt }))).toStrictEqual({ prepared: null });
    expect(await ok(post(RESTORE, env, token, { takenAt: taken.takenAt, anyway: true }))).toStrictEqual({ restored: null });
    expect(await memberRow()).toBeNull();
    expect((await ok<Look>(post(LOOK, env, token, {}))).backups).toHaveLength(1);
  });

  test('本文の形が違えば、断る（bad-request）。何も、始めない', async () => {
    const env = envOf({ HALT: 'site' });
    const token = await admin(env);
    for (const [path, body] of [
      [LOOK, { against: 'x' }], [LOOK, undefined], [PREPARE, {}], [PREPARE, { to: 1.5 }], [PREPARE, { to: 0 }], [APPLY, undefined], [APPLY, { anyway: 'yes' }], [RESTORE, {}], [RESTORE, { takenAt: null }], [RESTORE, { takenAt: 1, anyway: 1 }],
    ] as const) {
      const res = await post(path, env, token, body);
      expect([res.status, await res.json()], `${path} ${JSON.stringify(body)}`).toStrictEqual([400, { error: 'bad-request' }]);
    }
    expect((await ok<Look>(post(LOOK, env, token, {}))).backups).toStrictEqual([]);
  });

  test('写しの入れ物が落ちれば、写しから戻すのは、failed（500）で、共有のデータも、ログインも、そのまま', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const env = envOf({ HALT: 'site' });
    const token = await admin(env);
    const { taken } = await ok<{ taken: { takenAt: number } }>(post(TAKE, env, token));
    await db.prepare(`DELETE FROM accounts WHERE id = ?`).bind(member).run();
    const res = await post(RESTORE, { ...env, BACKUPS: watchedBackups(workerEnv.BACKUPS, { restoreFrom: 'fails' }) }, token, { takenAt: taken.takenAt });
    expect([res.status, res.headers.get('set-cookie'), await res.json()]).toStrictEqual([500, null, { error: 'failed' }]);
    expect(await memberRow()).toBeNull();
    expect((await post(LOOK, env, token, {})).status).toBe(200);
  });
});

test('どの道も、管理者でない人・パスキーの確かめの前の管理者には、答えない（写しも、取らない）', async () => {
  const env = envOf({ HALT: 'site' });
  for (const [path, body] of [[LOOK, {}], [PREPARE, { to: 1 }], [APPLY, {}], [RESTORE, { takenAt: 1 }], [TAKE, undefined]] as const) {
    expect((await post(path, env, null, body)).status, path).toBe(401);
    for (const id of [member, 'acc-admin']) expect((await post(path, env, await signIn(id), body)).status, `${path} ${id}`).toBe(403);
  }
  expect((await ok<Look>(post(LOOK, env, await admin(env), {}))).backups).toStrictEqual([]);
});

test('画面の窓口（hc）から見える型', () => {
  const { recovery } = hc<Api>(HERE).api.admin;
  type Answer<T extends (...args: never[]) => unknown> = InferResponseType<T, 200>;
  // 型を重ねて書いたもの（`&`）は、書き方が違うと、同じと見ないので、両向きに、代われるかを見る。
  expectTypeOf<Answer<typeof recovery.look.$post>>().toExtend<Look>();
  expectTypeOf<Look>().toExtend<Answer<typeof recovery.look.$post>>();
  expectTypeOf<Answer<typeof recovery.prepare.$post>>().toEqualTypeOf<{ prepared: Prepared | PrepareRefused | null }>();
  expectTypeOf<Answer<typeof recovery.apply.$post>>().toEqualTypeOf<{ applied: Applied | ApplyRefused | null }>();
  expectTypeOf<Answer<typeof recovery.restore.$post>>().toExtend<{ restored: RestoredShared | RestoreRefused | null }>();
  expectTypeOf<{ restored: RestoredShared | RestoreRefused | null }>().toExtend<Answer<typeof recovery.restore.$post>>();
  expectTypeOf<Answer<typeof recovery.take.$post>>().toEqualTypeOf<{ taken: Taken }>();
});
