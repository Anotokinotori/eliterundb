import { createExecutionContext } from 'cloudflare:test';
import { env as workerEnv } from 'cloudflare:workers';
import { hc, type InferResponseType } from 'hono/client';
import { afterEach, beforeAll, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { WITHDRAW_WAIT_MS } from './account/withdrawal.ts';
import type { Api, Bindings } from './api.ts';
import { API_HEADERS } from './headers.ts';
import entrypoint from './index.ts';
import { type FakeAuthenticator, fakeAuthenticator } from './login/fake-authenticator.ts';
import { CLEARED_COOKIE, SESSION_COOKIE, startSession } from './login/session.ts';
import { type BackupList, visitBackups } from './recovery/backups.ts';
import { type Cut, listCuts } from './recovery/cuts.ts';
import { forgetBackups, watchedBackups } from './recovery/fake-backups.ts';
import { restore, snapshot, watchedCuts } from './recovery/fake-cuts.ts';
import type { Applied } from './recovery/reapply.ts';
import { shared, type SharedDb } from './shared/db.ts';

// 切ったもの・消したものの記録（DK-0083）を、道から通す：どの道の操作が、記録に入るか・記録を当て直す道。Worker の入口（index.ts）から
// 呼ぶ。認証器は、作り物。書く順と、落ちたときは、recovery/cuts.test.ts。当て直しの中身は、recovery/reapply.test.ts と restore.test.ts。

const db: SharedDb = workerEnv.DB;
const EPOCH = '2026-01-01';
const ADMIN_ID = '300000000000000001';
const MEMBER_ID = '300000000000000002';
const HERE = 'http://localhost';
const APPLY = '/api/admin/recovery/apply';
const BACKUPS = '/api/admin/recovery/backups';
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
  await ok(post('/api/admin/passkey/verify', env, token, await key.answer({ challenge, origin: HERE, rpId })));
  return token;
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
  for (const table of ['accounts', 'suspensions', 'admin_log', 'invitations']) await db.prepare(`DELETE FROM ${table}`).run();
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-admin', ?1, ?3, ?3), (?4, ?2, ?3, ?3)`).bind(ADMIN_ID, MEMBER_ID, now - 1000, member).run();
  await workerEnv.CUTS.get(workerEnv.CUTS.idFromName('cuts')).sweep(Number.MAX_SAFE_INTEGER, 0);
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
    expect((await post(APPLY, halted, token)).status).toBe(401);
    const again = await admin(halted);
    const res = await post(APPLY, halted, again);
    expect(res.status).toBe(200);
    for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), header).toBe(value);
    expect(res.headers.get('set-cookie')).toBe(CLEARED_COOKIE);
    expect(await res.json()).toStrictEqual({ applied: { records: 3, changed: { revoke: 1, suspend: 1, withdraw: 1, stay: 0, erase: 0, 'copy-erase': 0 } } });
    expect((await memberRow())?.admitted_at).toBeNull();
    expect((await post(APPLY, halted, again)).status).toBe(401);
    // 入り直して、もう1度呼んでも、同じ（変わった行は、無い）。サイトを開けると、本人には、止められていて、退会の予約がある、と見える。
    expect(await ok<{ applied: Applied }>(post(APPLY, halted, await admin(halted)))).toMatchObject({ applied: { records: 3, changed: { revoke: 0, suspend: 0, withdraw: 0 } } });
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
      const res = await post(APPLY, envOf({ HALT }), token);
      expect([res.status, res.headers.get('set-cookie'), await res.json()], HALT).toStrictEqual([200, null, { applied: null }]);
    }
    for (const HALT of ['all', 'admin', 'site admin']) expect((await post(APPLY, envOf({ HALT }), token)).status, HALT).toBe(503);
    expect((await memberRow())?.admitted_at).toBe(1);
    expect((await get('/api/session', env, token)).status).toBe(200);
  });

  test('管理者でない人・パスキーの確かめの前の管理者は、当て直せない。記録が読めなければ、failed（500）で、何も変わらず、ログインも、切れない', async () => {
    const halted = envOf({ HALT: 'site' });
    expect((await post(APPLY, halted, null)).status).toBe(401);
    for (const id of [member, 'acc-admin']) expect((await post(APPLY, halted, await signIn(id))).status, id).toBe(403);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const token = await admin(halted);
    const res = await post(APPLY, { ...halted, ...watchedCuts(workerEnv.CUTS, { list: 'fails' }) }, token);
    expect([res.status, res.headers.get('set-cookie'), await res.json()]).toStrictEqual([500, null, { error: 'failed' }]);
    expect((await post(APPLY, halted, token)).status).toBe(200);
  });

  test('画面の窓口（hc）から見える型', () => {
    const client = hc<Api>(HERE);
    expectTypeOf<InferResponseType<typeof client.api.admin.recovery.apply.$post>>().toEqualTypeOf<{ applied: Applied | null }>();
  });
});

describe('週ごとの写しの一覧（POST /api/admin/recovery/backups。DK-0084）', () => {
  beforeEach(async () => {
    await forgetBackups();
  });

  test('管理者に、時刻・表の版・表ごとの行の数・そろっているか・使えるかを見せる。サイトを止めていても、答える。中身（番号など）は、返さない', async () => {
    const env = envOf();
    const token = await admin(env);
    expect(await ok(post(BACKUPS, env, token))).toStrictEqual({ backups: [], late: true });
    const now = Date.now();
    await visitBackups(env, now);
    for (const HALT of ['', 'site', 'later']) {
      const res = await post(BACKUPS, envOf({ HALT }), token);
      const text = await res.clone().text();
      expect(res.status, HALT).toBe(200);
      for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), header).toBe(value);
      const { backups, late } = await res.json<BackupList>();
      expect([backups.length, late], HALT).toStrictEqual([1, false]);
      expect(Object.keys(backups[0] ?? {}).sort()).toStrictEqual(['tables', 'takenAt', 'usable', 'version', 'whole']);
      expect(backups[0]).toMatchObject({ takenAt: now, whole: true, usable: true });
      expect(backups[0]?.tables).toContainEqual({ name: 'accounts', rows: 2 });
      for (const secret of [ADMIN_ID, MEMBER_ID, member, 'acc-admin']) expect(text).not.toContain(secret);
    }
    for (const HALT of ['all', 'admin']) expect((await post(BACKUPS, envOf({ HALT }), token)).status, HALT).toBe(503);
  });

  test('遅れているか・使えるかは、呼んだ時刻から数える', async () => {
    const env = envOf();
    const token = await admin(env);
    const DAY = 24 * 60 * 60 * 1000;
    for (const [days, usable, late] of [[7, true, false], [9, true, true], [40, true, true], [42, false, true]] as const) {
      await forgetBackups();
      await visitBackups(env, Date.now() - days * DAY);
      const seen = await ok<BackupList>(post(BACKUPS, env, token));
      expect([seen.backups.map((backup) => [backup.whole, backup.usable]), seen.late], `${days} 日前`).toStrictEqual([[[true, usable]], late]);
    }
  });

  test('管理者でない人・パスキーの確かめの前の管理者には、見せない。入れ物が読めなければ、failed（500）で、写しが無い、とは答えない', async () => {
    const env = envOf();
    expect((await post(BACKUPS, env, null)).status).toBe(401);
    for (const id of [member, 'acc-admin']) expect((await post(BACKUPS, env, await signIn(id))).status, id).toBe(403);
    const token = await admin(env);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { BACKUPS: _real, ...unbound } = env;
    for (const broken of [{ ...env, BACKUPS: watchedBackups(workerEnv.BACKUPS, { list: 'fails' }) }, unbound]) {
      const res = await post(BACKUPS, broken, token);
      expect([res.status, await res.json()]).toStrictEqual([500, { error: 'failed' }]);
    }
  });

  test('画面の窓口（hc）から見える型', () => {
    const client = hc<Api>(HERE);
    expectTypeOf<InferResponseType<typeof client.api.admin.recovery.backups.$post>>().toEqualTypeOf<BackupList>();
  });
});
