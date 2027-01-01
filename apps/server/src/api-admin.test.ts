import { API_FEATURES, ENTRANCE, readReply } from '@eliterundb/api-contract';
import { createExecutionContext } from 'cloudflare:test';
import { env as workerEnv } from 'cloudflare:workers';
import { hc, type InferResponseType } from 'hono/client';
import { afterEach, beforeAll, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import type { Api, Bindings } from './api.ts';
import { API_HEADERS } from './headers.ts';
import entrypoint from './index.ts';
import { ADMIN_CHALLENGE_MS, ADMIN_CHECK_MS, PASSED_LOGIN_MS } from './login/admin.ts';
import { handedToken } from './login/fake-admin.ts';
import { type FakeAuthenticator, fakeAuthenticator } from './login/fake-authenticator.ts';
import { fakeDiscord } from './login/fake-discord.ts';
import type { Assertion } from './login/passkey.ts';
import { SESSION_COOKIE, SESSION_MS, startSession } from './login/session.ts';
import { shared, type SharedDb } from './shared/db.ts';

// 管理の道（/api/admin/…。DK-0072・DK-0073・DK-0074・DK-0075）を、Worker の入口（index.ts）から呼ぶ。
// 認証器は、作り物（login/fake-authenticator.ts）。共有のデータは、試験の実行環境の D1（手元の入れ物）。
// 秘密の値は、どれも、試験のための作り物（手元の秘密のファイルの値は、使わない）。

const db: SharedDb = workerEnv.DB;
const EPOCH = '2026-01-01';
const KEY = 'entrance-key-for-the-tests';
const APP = { clientId: '100000000000071004', clientSecret: 'sample-app-secret-for-tests-71e4' };
const ADMIN_ID = '300000000000000001';
const HERE = 'http://localhost';
const OWN = { origin: HERE, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
const NAVIGATION = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
/** D1 を、何度も読み書きする試験の、待ち時間の上限。 */
const D1_HEAVY_MS = 30_000;

type Point = { indexes: string[]; blobs: string[]; doubles: number[] };
const made: { one: FakeAuthenticator; two: FakeAuthenticator; stranger: FakeAuthenticator } = {} as never;

/** 共有のデータに送った文と、数えた点を、書き留める。秘密は、試験のための作り物を渡す。 */
function watching(rest: Bindings = {}) {
  const sent: string[] = [];
  const points: Point[] = [];
  const DB: SharedDb = {
    prepare: (sql) => {
      sent.push(sql);
      return db.prepare(sql);
    },
    batch: (statements) => db.batch(statements),
  };
  const env = {
    DB,
    SESSION_EPOCH: EPOCH,
    GATE_KEY: KEY,
    DISCORD_CLIENT_ID: APP.clientId,
    DISCORD_CLIENT_SECRET: APP.clientSecret,
    ADMIN_DISCORD_ID: ADMIN_ID,
    ADMIN_PASSKEYS: `${made.one.setting}\n${made.two.setting}`,
    CUTS: workerEnv.CUTS,
    USAGE: { writeDataPoint: (point) => void points.push(structuredClone(point)) },
    ...rest,
  } satisfies Bindings as Bindings;
  return { sent, points, env };
}

/** Worker の入口（index.ts）を呼ぶ。 */
const call = (path: string, env: Bindings, init: RequestInit = {}) => entrypoint.fetch(new Request(`${HERE}${path}`, init) as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
const cookieOf = (token: string) => ({ cookie: `${SESSION_COOKIE}=${token}` });
const get = (path: string, env: Bindings, token: string) => call(path, env, { headers: cookieOf(token) });
const post = (path: string, env: Bindings, token: string | null, body?: unknown, headers: Record<string, string> = OWN) =>
  call(path, env, { method: 'POST', headers: token === null ? headers : { ...headers, ...cookieOf(token) }, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) });

/** 決めたヘッダーが、全部付いているか。 */
function expectApiHeaders(res: Response, name: string) {
  for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), `${name} ${header}`).toBe(value);
  expect(res.headers.get('cache-control'), name).toBe('no-store');
}

/** 送った文のうち、共有のデータを、変える文。 */
const writes = (sent: readonly string[]) => sent.filter((sql) => /^\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER)\b/i.test(sql));
type CheckRow = { challenge: string | null; challenge_expires_at: number | null; checked_until: number | null };
const checks = async () => (await db.prepare(`SELECT challenge, challenge_expires_at, checked_until FROM admin_checks`).all<CheckRow>()).results;
const accounts = async () => (await db.prepare(`SELECT id, discord_id, admitted_at FROM accounts ORDER BY created_at, discord_id`).all<{ id: string; discord_id: string; admitted_at: number | null }>()).results;

type Challenge = { challenge: string; rpId: string; credentialIds: string[]; userVerification: string; timeoutMs: number };

/** パスキーの確かめを、始める。 */
async function challengeOf(env: Bindings, token: string): Promise<Challenge> {
  const res = await post('/api/admin/passkey/challenge', env, token);
  expect(res.status).toBe(200);
  return (await res.json()) as Challenge;
}

/**
 * パスキーの確かめを、最後まで通す。返すのは、確かめの付いた、新しい合言葉（答えのクッキー）。管理者のログイン
 * （`tokens.admin`）を通したときは、`tokens.admin` も、その合言葉に替える。
 */
async function check(env: Bindings, token: string, key: FakeAuthenticator = made.one): Promise<string> {
  const { challenge, rpId } = await challengeOf(env, token);
  const res = await post('/api/admin/passkey/verify', env, token, await key.answer({ challenge, origin: HERE, rpId }));
  expect(res.status).toBe(200);
  const fresh = handedToken(res);
  if (token === tokens.admin) tokens.admin = fresh;
  return fresh;
}

/** 来る人のログイン。管理者（入室の前）・入室を許可された人・入室の前の人。 */
const tokens = { admin: '', member: '', pending: '' };

beforeAll(async () => {
  await shared.check({ DB: db });
  made.one = await fakeAuthenticator('es256');
  made.two = await fakeAuthenticator('rs256');
  made.stranger = await fakeAuthenticator('es256');
});

beforeEach(async () => {
  const now = Date.now();
  await db.prepare(`DELETE FROM accounts`).run();
  await db.prepare(`DELETE FROM invitations`).run();
  await db.prepare(`DELETE FROM suspensions`).run();
  await db.prepare(`DELETE FROM admin_log`).run();
  await db
    .prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-admin', ?, ?, NULL), ('acc-member', '300000000000000002', ?, ?), ('acc-pending', '300000000000000003', ?, NULL)`)
    .bind(ADMIN_ID, now, now + 1, now, now + 2)
    .run();
  await db.prepare(`INSERT INTO applications (account_id, discord_name, applied_at) VALUES ('acc-admin', 'the.owner', ?), ('acc-pending', 'runner.three', ?)`).bind(now, now + 2).run();
  tokens.admin = await startSession(db, 'acc-admin', EPOCH, now);
  tokens.member = await startSession(db, 'acc-member', EPOCH, now);
  tokens.pending = await startSession(db, 'acc-pending', EPOCH, now);
  // この試験から、外へ、要求を出さない。
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.reject(new Error('the tests do not reach the network')));
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** 管理の道の全部（方法・道・本文）。パスキーの確かめの3つと、管理の操作の38（相手の入れ物に届く6つの、通ったあとは、api-admin-copies.test.ts）。 */
const CHECK_ROUTES: readonly (readonly [string, string, unknown])[] = [
  ['POST', '/api/admin/passkey/challenge', undefined],
  ['POST', '/api/admin/passkey/verify', { id: 'x', clientDataJSON: 'x', authenticatorData: 'x', signature: 'x' }],
  ['POST', '/api/admin/leave', undefined],
];
const OPERATION_ROUTES: readonly (readonly [string, string, unknown])[] = [
  ['GET', '/api/admin/applications', undefined],
  ['POST', '/api/admin/applications/grant', { accountId: 'acc-pending' }],
  ['POST', '/api/admin/applications/refuse', { accountId: 'acc-pending' }],
  ['GET', '/api/admin/members', undefined],
  ['POST', '/api/admin/members/revoke', { accountId: 'acc-member' }],
  ['GET', '/api/admin/invitations', undefined],
  ['POST', '/api/admin/invitations/add', { discordId: '300000000000000009' }],
  ['POST', '/api/admin/invitations/remove', { discordId: '300000000000000009' }],
  ['GET', '/api/admin/suspensions', undefined],
  ['POST', '/api/admin/suspensions/add', { discordId: '300000000000000002', until: null }],
  ['POST', '/api/admin/suspensions/remove', { discordId: '300000000000000002' }],
  ['POST', '/api/admin/accounts/sign-out', { accountId: 'acc-member' }],
  ['GET', '/api/admin/withdrawals', undefined],
  ['POST', '/api/admin/withdrawals/cancel', { accountId: 'acc-member' }],
  ['GET', '/api/admin/catalog', undefined],
  ['POST', '/api/admin/catalog/approve', { kind: 'weapon', key: '11999', foundAt: 1, cost: null }],
  ['POST', '/api/admin/catalog/decline', { kind: 'weapon', key: '11999', foundAt: 1 }],
  ['POST', '/api/admin/catalog/withdraw', { kind: 'weapon', key: '11999' }],
  ['POST', '/api/admin/catalog/cost', { kind: 'character', key: '10000089', cost: 'standard5' }],
  ['GET', '/api/admin/catalog/picture?kind=weapon&key=11999', undefined],
  ['POST', '/api/admin/catalog/check', undefined],
  ['GET', '/api/admin/map/kinds', undefined],
  ['POST', '/api/admin/map/kinds', { stamp: '0'.repeat(16), classes: {} }],
  ['GET', '/api/admin/numbers/detached', undefined],
  ['POST', '/api/admin/numbers/detach', { accountId: 'acc-member', discordId: '300000000000000002' }],
  ['POST', '/api/admin/numbers/attach', { accountId: 'acc-member', discordId: '300000000000000009' }],
  ['GET', '/api/admin/log', undefined],
  ['POST', '/api/admin/recovery/look', {}],
  ['POST', '/api/admin/recovery/prepare', { to: 1 }],
  ['POST', '/api/admin/recovery/apply', {}],
  ['POST', '/api/admin/recovery/restore', { takenAt: 1 }],
  ['POST', '/api/admin/recovery/take', undefined],
  ['POST', '/api/admin/sync/devices', { accountId: 'acc-member' }],
  ['POST', '/api/admin/sync/devices/unlink', { accountId: 'acc-member', device: 'device-1' }],
  ['POST', '/api/admin/sync/copy/erase', { accountId: 'acc-member' }],
  ['POST', '/api/admin/sync/copy/keep', { accountId: 'acc-member' }],
  ['POST', '/api/admin/sync/hold', { accountId: 'acc-member' }],
  ['POST', '/api/admin/sync/release', { accountId: 'acc-member' }],
];
const suspensions = async () => (await db.prepare(`SELECT discord_id, ends_at FROM suspensions ORDER BY discord_id`).all<{ discord_id: string; ends_at: number | null }>()).results;
const logged = async () => (await db.prepare(`SELECT actor, action, account_id, discord_id, ends_at FROM admin_log ORDER BY id`).all<{ actor: string; action: string; account_id: string | null; discord_id: string | null; ends_at: number | null }>()).results;
const sessionsOf = async (accountId: string) => (await db.prepare(`SELECT COUNT(*) AS n FROM sessions WHERE account_id = ?`).bind(accountId).first<{ n: number }>())?.n;
/** 履歴の行の時刻と、止めた時刻（どれも、道が渡した、今の時刻のはず）。 */
const stamps = async () => (await db.prepare(`SELECT at AS stamp FROM admin_log UNION ALL SELECT suspended_at FROM suspensions`).all<{ stamp: number }>()).results.map((row) => row.stamp);
const recent = (times: readonly number[]) => times.every((time) => Math.abs(time - Date.now()) < 60_000);
const ask = (env: Bindings, [method, path, body]: readonly [string, string, unknown], token: string | null) => (method === 'GET' ? call(path, env, token === null ? {} : { headers: cookieOf(token) }) : post(path, env, token, body));

test('機能の名前に、admin がある', () => {
  expect(API_FEATURES).toContain('admin');
});

describe('管理の道は、管理者だけ', () => {
  test('ログインしていなければ signed-out（401）。管理者でなければ not-admin（403）。共有のデータを、変えない', async () => {
    const before = { accounts: await accounts(), applications: (await db.prepare(`SELECT account_id FROM applications`).all()).results.length };
    for (const route of [...CHECK_ROUTES, ...OPERATION_ROUTES]) {
      const name = `${route[0]} ${route[1]}`;
      const nobody = watching();
      const out = await ask(nobody.env, route, null);
      expect(out.status, name).toBe(401);
      expect(await out.json(), name).toStrictEqual({ error: 'signed-out' });
      expectApiHeaders(out, name);
      expect(nobody.sent, name).toStrictEqual([]);
      expect(nobody.points, name).toStrictEqual([{ indexes: ['admin'], blobs: ['refused', '401'], doubles: [0] }]);
      for (const visitor of ['member', 'pending'] as const) {
        const seen = watching();
        const res = await ask(seen.env, route, tokens[visitor]);
        expect(res.status, `${name} ${visitor}`).toBe(403);
        expect(await res.text(), `${name} ${visitor}`).toBe('{"error":"not-admin"}');
        expect(writes(seen.sent), `${name} ${visitor}`).toStrictEqual([]);
        expect(seen.points, `${name} ${visitor}`).toStrictEqual([{ indexes: ['admin'], blobs: ['refused', '403'], doubles: [0] }]);
      }
    }
    expect(await accounts()).toStrictEqual(before.accounts);
    expect((await db.prepare(`SELECT account_id FROM applications`).all()).results).toHaveLength(before.applications);
    expect(await checks()).toStrictEqual([]);
    // 止めも、履歴も、入らない。ログインも、切れない。
    expect(await suspensions()).toStrictEqual([]);
    expect(await logged()).toStrictEqual([]);
    expect(await sessionsOf('acc-member')).toBe(1);
  }, D1_HEAVY_MS);

  test('管理者でも、パスキーの確かめの前は、管理の操作の道が passkey-needed（403）。共有のデータを、変えない', async () => {
    for (const route of OPERATION_ROUTES) {
      const seen = watching();
      const res = await ask(seen.env, route, tokens.admin);
      const name = `${route[0]} ${route[1]}`;
      expect(res.status, name).toBe(403);
      expect(await res.json(), name).toStrictEqual({ error: 'passkey-needed' });
      expect(writes(seen.sent), name).toStrictEqual([]);
      // 画面の読み方では、その名前の断り。
      expect(await readReply(await ask(seen.env, route, tokens.admin)), name).toStrictEqual({ type: 'refused', code: 'passkey-needed' });
    }
    expect((await accounts()).map((row) => row.admitted_at === null)).toStrictEqual([true, false, true]);
    expect(await suspensions()).toStrictEqual([]);
    expect(await logged()).toStrictEqual([]);
    expect(await sessionsOf('acc-member')).toBe(1);
  });

  test('管理者の設定が、無い・読めないときは、管理者のログインでも、どの道も not-admin', async () => {
    await check(watching().env, tokens.admin);
    for (const rest of [{ ADMIN_DISCORD_ID: undefined }, { ADMIN_PASSKEYS: undefined }, { ADMIN_PASSKEYS: 'nope' }, { ADMIN_DISCORD_ID: 'nope' }] as Bindings[]) {
      for (const route of [...CHECK_ROUTES, ...OPERATION_ROUTES]) {
        const res = await ask(watching(rest).env, route, tokens.admin);
        expect(await res.json(), `${JSON.stringify(rest)} ${route[1]}`).toStrictEqual({ error: 'not-admin' });
      }
    }
    // 確かめの前提：設定がそろえば、通る。
    expect((await get('/api/admin/applications', watching().env, tokens.admin)).status).toBe(200);
  }, D1_HEAVY_MS);

  test('ほかの出どころからの要求・送り元を言わない POST は、cross-origin（ログインを、読まない）', async () => {
    await check(watching().env, tokens.admin);
    for (const route of [...CHECK_ROUTES, ...OPERATION_ROUTES]) {
      const [method, path, body] = route;
      const foreign = watching();
      const res = await call(path, foreign.env, { method, headers: { ...cookieOf(tokens.admin), origin: 'https://evil.example', 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      expect(res.status, path).toBe(403);
      expect(await res.json(), path).toStrictEqual({ error: 'cross-origin' });
      expect(foreign.sent, path).toStrictEqual([]);
      if (method === 'POST') {
        const bare = await call(path, watching().env, { method, headers: cookieOf(tokens.admin), ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        expect(await bare.json(), path).toStrictEqual({ error: 'cross-origin' });
      }
    }
    expect((await accounts()).map((row) => row.admitted_at === null)).toStrictEqual([true, false, true]);
  }, D1_HEAVY_MS);
});

describe('パスキーの確かめ（/api/admin/passkey/…・/api/admin/leave）', () => {
  test('始める：挑戦の値（43 字）・対象（要求の届いたホストの名前）・設定のパスキーの番号・本人の確かめを求めること・待つ時間。決めたヘッダーが付く', async () => {
    const { env, sent, points } = watching();
    const res = await post('/api/admin/passkey/challenge', env, tokens.admin);
    expect(res.status).toBe(200);
    expectApiHeaders(res, 'challenge');
    const body = (await res.json()) as Challenge;
    expect(body).toStrictEqual({ challenge: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), rpId: 'localhost', credentialIds: [made.one.passkey.id, made.two.passkey.id], userVerification: 'required', timeoutMs: ADMIN_CHALLENGE_MS });
    // 公開鍵・管理者の Discord の番号は、答えに、出さない。
    const text = JSON.stringify(body);
    expect(text).not.toContain(made.one.passkey.publicKey);
    expect(text).not.toContain(ADMIN_ID);
    // 共有のデータへは、読みが1つと、書きが1つ。
    expect(sent).toHaveLength(2);
    expect(writes(sent)).toHaveLength(1);
    expect(await checks()).toStrictEqual([{ challenge: body.challenge, challenge_expires_at: expect.any(Number), checked_until: null }]);
    expect(points.map((p) => [p.indexes, p.blobs])).toStrictEqual([[['admin'], ['ok', '200']]]);
    // 呼ぶたびに、値が替わる（前の値は、消える）。
    const again = await challengeOf(env, tokens.admin);
    expect(again.challenge).not.toBe(body.challenge);
    expect(await checks()).toHaveLength(1);
  });

  test('対象は、要求の届いたホストの名前、そのもの（ポートは、入らない）', async () => {
    const res = await entrypoint.fetch(
      new Request('https://app.example:8443/api/admin/passkey/challenge', { method: 'POST', headers: { origin: 'https://app.example:8443', ...cookieOf(tokens.admin) } }) as Parameters<typeof entrypoint.fetch>[0],
      watching().env,
      createExecutionContext(),
    );
    expect(((await res.json()) as Challenge).rpId).toBe('app.example');
  });

  test('終わらせる：設定にあるパスキーの答えが合えば、200 と、確かめが効く期限。クッキーで渡された、新しい合言葉で、管理の操作の道が通る。前の合言葉・ほかのログインでは、通らない', async () => {
    for (const key of [made.one, made.two]) {
      await db.prepare(`DELETE FROM admin_checks`).run();
      const { env, points } = watching();
      const started = Date.now();
      const old = await startSession(db, 'acc-admin', EPOCH, started);
      const { challenge, rpId } = await challengeOf(env, old);
      const before = Date.now();
      const res = await post('/api/admin/passkey/verify', env, old, await key.answer({ challenge, origin: HERE, rpId }));
      expect(res.status, key.passkey.alg).toBe(200);
      expectApiHeaders(res, 'verify');
      // クッキーは、1つ。合言葉は、前と違う。切れる時刻は、前のログインのまま（残りの長さを、秒で渡す）。
      const [cookie, ...others] = res.headers.getSetCookie();
      expect(others).toStrictEqual([]);
      const fresh = handedToken(res);
      expect(fresh).not.toBe(old);
      const lasts = Number(/; Max-Age=(\d+); /.exec(cookie ?? '')?.[1]);
      expect(cookie).toBe(`${SESSION_COOKIE}=${fresh}; Max-Age=${lasts}; Path=/; Secure; HttpOnly; SameSite=Strict`);
      expect(lasts).toBeLessThanOrEqual((SESSION_MS - (before - started)) / 1000);
      expect(lasts).toBeGreaterThan(SESSION_MS / 1000 - 60);
      // 本文は、期限だけ（合言葉は、入らない）。
      const text = await res.text();
      const { until } = JSON.parse(text) as { until: number };
      expect(text).toBe(`{"until":${until}}`);
      expect(until).toBeGreaterThanOrEqual(before + ADMIN_CHECK_MS);
      expect(until).toBeLessThanOrEqual(Date.now() + ADMIN_CHECK_MS);
      expect(await checks()).toStrictEqual([{ challenge: null, challenge_expires_at: null, checked_until: until }]);
      expect(points.at(-1)).toMatchObject({ indexes: ['admin'], blobs: ['ok', '200'] });
      expect((await get('/api/admin/applications', env, fresh)).status).toBe(200);
      // 前の合言葉には、付かない。もう飛んでいる要求のために、ログインとしては、少しのあいだ、通る。
      expect(await (await get('/api/admin/applications', env, old)).json()).toStrictEqual({ error: 'passkey-needed' });
      expect((await get('/api/session', env, old)).status).toBe(200);
      vi.useFakeTimers({ now: Date.now() + PASSED_LOGIN_MS, toFake: ['Date'] });
      try {
        expect(await (await get('/api/session', env, old)).json()).toStrictEqual({ error: 'signed-out' });
        expect(await (await get('/api/admin/applications', env, old)).json()).toStrictEqual({ error: 'signed-out' });
        expect((await get('/api/admin/applications', env, fresh)).status).toBe(200);
      } finally {
        vi.useRealTimers();
      }
      // 同じ管理者の、別のログインには、付かない。
      const second = await startSession(db, 'acc-admin', EPOCH, Date.now());
      expect(await (await get('/api/admin/applications', env, second)).json()).toStrictEqual({ error: 'passkey-needed' });
    }
  }, D1_HEAVY_MS);

  test('終わらせる：求める出どころと対象は、要求の届いたアドレスから作る（ポートは、出どころには入り、対象には入らない）', async () => {
    const { env } = watching();
    for (const origin of ['https://app.example:8443', 'https://admin.app.example', 'http://localhost:8787']) {
      const { protocol, hostname, host } = new URL(origin);
      const at = (path: string, body?: unknown) =>
        entrypoint.fetch(new Request(`${origin}${path}`, { method: 'POST', headers: { ...OWN, origin, ...cookieOf(tokens.admin) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }) as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
      const begin = async () => {
        const res = await at('/api/admin/passkey/challenge');
        expect(res.status, origin).toBe(200);
        return (await res.json()) as Challenge;
      };
      // ほかの所のための答え（どれも、新しい挑戦の値に、正しく署名している）。
      const elsewhere = [
        { origin: HERE, rpId: hostname },
        { origin: HERE, rpId: 'localhost' },
        { origin, rpId: 'localhost' },
        { origin, rpId: host },
        { origin, rpId: `sub.${hostname}` },
        { origin: `${protocol}//${hostname}`, rpId: hostname },
        { origin: `${protocol}//${hostname}:9443`, rpId: hostname },
      ].filter((to) => to.origin !== origin || to.rpId !== hostname);
      expect(elsewhere.length, origin).toBeGreaterThanOrEqual(5);
      for (const to of elsewhere) {
        const { challenge } = await begin();
        const res = await at('/api/admin/passkey/verify', await made.one.answer({ challenge, ...to }));
        expect(res.status, `${origin} ${JSON.stringify(to)}`).toBe(403);
        expect(await res.json(), `${origin} ${JSON.stringify(to)}`).toStrictEqual({ error: 'passkey-needed' });
      }
      // そのアドレスのための答えは、通る。
      const { challenge, rpId } = await begin();
      expect(rpId, origin).toBe(hostname);
      expect((await at('/api/admin/passkey/verify', await made.one.answer({ challenge, origin, rpId: hostname }))).status, origin).toBe(200);
    }
  }, D1_HEAVY_MS);

  test('合わない答えは、どれも、passkey-needed（403）。訳は、返さない。挑戦の値は、消える。確かめは、付かない', async () => {
    const twisted: readonly [string, (to: { challenge: string; rpId: string }) => Promise<Assertion>][] = [
      ['ほかの出どころで作った答え', (to) => made.one.answer({ ...to, origin: 'https://evil.example' })],
      ['ほかの対象', (to) => made.one.answer({ ...to, origin: HERE, rpId: 'eliterundb.example' })],
      ['ほかの挑戦の値', (to) => made.one.answer({ ...to, origin: HERE, challenge: 'c'.repeat(43) })],
      ['設定に無いパスキー', (to) => made.stranger.answer({ ...to, origin: HERE })],
      ['本人を確かめた印が無い', (to) => made.one.answer({ ...to, origin: HERE }, { flags: 0x01 })],
      ['登録の答え', (to) => made.one.answer({ ...to, origin: HERE }, { told: { type: 'webauthn.create' } })],
      ['署名が違う', async (to) => ({ ...(await made.one.answer({ ...to, origin: HERE })), signature: (await made.one.answer({ ...to, origin: HERE }, { counter: 1 })).signature })],
      ['読めない字', async (to) => ({ ...(await made.one.answer({ ...to, origin: HERE })), authenticatorData: '***' })],
    ];
    for (const [name, answer] of twisted) {
      const { env, points } = watching();
      const { challenge, rpId } = await challengeOf(env, tokens.admin);
      const res = await post('/api/admin/passkey/verify', env, tokens.admin, await answer({ challenge, rpId }));
      expect(res.status, name).toBe(403);
      expectApiHeaders(res, name);
      expect(await res.text(), name).toBe('{"error":"passkey-needed"}');
      // クッキーは、替えない。ログインは、そのまま。
      expect(res.headers.getSetCookie(), name).toStrictEqual([]);
      expect((await get('/api/session', watching().env, tokens.admin)).status, name).toBe(200);
      expect(await checks(), name).toStrictEqual([{ challenge: null, challenge_expires_at: null, checked_until: null }]);
      expect(points.at(-1), name).toMatchObject({ indexes: ['admin'], blobs: ['refused', '403'] });
      // そのあとの、正しい答えも、通らない（挑戦の値を、使い切った）。
      const late = await post('/api/admin/passkey/verify', env, tokens.admin, await made.one.answer({ challenge, origin: HERE, rpId }));
      expect(await late.json(), name).toStrictEqual({ error: 'passkey-needed' });
      expect(await (await get('/api/admin/applications', env, tokens.admin)).json(), name).toStrictEqual({ error: 'passkey-needed' });
    }
  }, D1_HEAVY_MS);

  test('同じ答えを、もう1度送っても、通らない。始めていないログインでも、通らない（共有のデータを、変えない）', async () => {
    const { env } = watching();
    const { challenge, rpId } = await challengeOf(env, tokens.admin);
    const answer = await made.one.answer({ challenge, origin: HERE, rpId });
    expect((await post('/api/admin/passkey/verify', env, tokens.admin, answer)).status).toBe(200);
    const [first] = await checks();
    const again = watching();
    const replayed = await post('/api/admin/passkey/verify', again.env, tokens.admin, answer);
    expect(await replayed.json()).toStrictEqual({ error: 'passkey-needed' });
    expect(writes(again.sent)).toStrictEqual([]);
    expect(await checks()).toStrictEqual([first]);
    // 別のログイン（同じ管理者）で、その答えを使う。
    const second = await startSession(db, 'acc-admin', EPOCH, Date.now());
    expect(await (await post('/api/admin/passkey/verify', env, second, answer)).json()).toStrictEqual({ error: 'passkey-needed' });
  });

  test('本文が、決めた形でなければ、bad-request（400）。大きすぎれば、too-large（413）。挑戦の値は、消えない', async () => {
    const { env } = watching();
    const { challenge, rpId } = await challengeOf(env, tokens.admin);
    const good = await made.one.answer({ challenge, origin: HERE, rpId });
    const bad: readonly unknown[] = [{}, { ...good, id: undefined }, { ...good, signature: 7 }, { ...good, clientDataJSON: 'a'.repeat(4097) }, { ...good, id: 'a'.repeat(1365) }, [good], 'nope', null];
    for (const [at, body] of bad.entries()) {
      const res = await post('/api/admin/passkey/verify', env, tokens.admin, body);
      expect(res.status, String(at)).toBe(400);
      expect(await res.json(), String(at)).toStrictEqual({ error: 'bad-request' });
    }
    expect((await post('/api/admin/passkey/verify', env, tokens.admin, { ...good, pad: 'a'.repeat(9000) })).status).toBe(413);
    expect((await checks())[0]?.challenge).toBe(challenge);
    expect((await post('/api/admin/passkey/verify', env, tokens.admin, good)).status).toBe(200);
  });

  test('やめる：このログインの、管理の確かめが消え、管理の操作の道が、passkey-needed に戻る（ログインは、そのまま）', async () => {
    const { env } = watching();
    await check(env, tokens.admin);
    expect((await get('/api/admin/members', env, tokens.admin)).status).toBe(200);
    const res = await post('/api/admin/leave', env, tokens.admin);
    expect(res.status).toBe(200);
    expect(await res.json()).toStrictEqual({});
    expect(await checks()).toStrictEqual([]);
    expect(await (await get('/api/admin/members', env, tokens.admin)).json()).toStrictEqual({ error: 'passkey-needed' });
    expect((await get('/api/session', env, tokens.admin)).status).toBe(200);
    // 確かめの前でも、受ける。
    expect((await post('/api/admin/leave', env, tokens.admin)).status).toBe(200);
  });

  test('本文の無い POST が、本文の種類（content-type）を付けずに来ても、始める道・やめる道は、答える（ブラウザが、本文なしで送る形。確かめる道具〔tools/admin/passkey-check-console.js〕が、こう送る）', async () => {
    const { env } = watching();
    const bare = { origin: HERE, 'sec-fetch-site': 'same-origin' };
    const begun = await post('/api/admin/passkey/challenge', env, tokens.admin, undefined, bare);
    expect(begun.status).toBe(200);
    const { challenge, rpId } = (await begun.json()) as Challenge;
    const passed = await post('/api/admin/passkey/verify', env, tokens.admin, await made.one.answer({ challenge, origin: HERE, rpId }));
    expect(passed.status).toBe(200);
    const fresh = handedToken(passed);
    expect((await get('/api/admin/members', env, fresh)).status).toBe(200);
    expect((await post('/api/admin/leave', env, fresh, undefined, bare)).status).toBe(200);
    expect(await checks()).toStrictEqual([]);
    // Discord でのログインを始める道は、本文が要る（道具は、鍵を出さないときも、空の入れ物を、本文の種類を付けて送る）。
    expect((await post('/api/login/discord', env, null, undefined, bare)).status).toBe(400);
    expect((await post('/api/login/discord', env, null, {})).status).toBe(200);
  });

  test('ログアウトすると、管理の確かめも、消える', async () => {
    const { env } = watching();
    await check(env, tokens.admin);
    expect((await post('/api/session/sign-out', env, tokens.admin)).status).toBe(200);
    expect(await checks()).toStrictEqual([]);
    expect(await (await get('/api/admin/members', env, tokens.admin)).json()).toStrictEqual({ error: 'signed-out' });
  });

  test('全員分の取り消し（ログインの代を変える）で、管理の確かめが効いていたログインも、通らなくなる', async () => {
    await check(watching().env, tokens.admin);
    expect(await (await get('/api/admin/members', watching({ SESSION_EPOCH: '2026-01-02' }).env, tokens.admin)).json()).toStrictEqual({ error: 'signed-out' });
  });
});

describe('入室を許可する道（/api/admin/applications・members・invitations）', () => {
  test('申請の一覧 → 声をかけた人の控え → 通す → 断る → 入室を許可された人の一覧 → 取り消す（決めたヘッダーが付く）', async () => {
    const { env, points } = watching();
    await check(env, tokens.admin);
    const json = async (res: Response) => {
      expect(res.status).toBe(200);
      expectApiHeaders(res, 'admin');
      return res.json();
    };
    expect(await json(await post('/api/admin/invitations/add', env, tokens.admin, { discordId: '300000000000000003' }))).toStrictEqual({ added: true });
    expect(await json(await post('/api/admin/invitations/add', env, tokens.admin, { discordId: '300000000000000003' }))).toStrictEqual({ added: false });
    expect(await json(await post('/api/admin/invitations/add', env, tokens.admin, { discordId: '300000000000000009' }))).toStrictEqual({ added: true });
    expect(await json(await get('/api/admin/invitations', env, tokens.admin))).toStrictEqual({
      invitations: [
        { discordId: '300000000000000003', invitedAt: expect.any(Number) },
        { discordId: '300000000000000009', invitedAt: expect.any(Number) },
      ],
      total: 2,
    });
    expect(await json(await post('/api/admin/invitations/remove', env, tokens.admin, { discordId: '300000000000000009' }))).toStrictEqual({ removed: true });
    expect(await json(await post('/api/admin/invitations/remove', env, tokens.admin, { discordId: '300000000000000009' }))).toStrictEqual({ removed: false });
    expect(await json(await get('/api/admin/applications', env, tokens.admin))).toStrictEqual({
      applications: [
        { accountId: 'acc-admin', discordId: ADMIN_ID, detached: false, discordName: 'the.owner', appliedAt: expect.any(Number), invited: false },
        { accountId: 'acc-pending', discordId: '300000000000000003', detached: false, discordName: 'runner.three', appliedAt: expect.any(Number), invited: true },
      ],
      total: 2,
    });
    // 入室の前の人は、中の道に、入れない（確かめの前提）。通すと、その場で、入れる。
    expect(await (await get('/api/session', env, tokens.pending)).json()).toStrictEqual({ id: 'acc-pending', admitted: false, suspended: false, withdrawing: null, name: null, admin: false });
    expect(await json(await post('/api/admin/applications/grant', env, tokens.admin, { accountId: 'acc-pending' }))).toStrictEqual({ granted: true });
    expect(await json(await post('/api/admin/applications/grant', env, tokens.admin, { accountId: 'acc-pending' }))).toStrictEqual({ granted: false });
    expect(await (await get('/api/session', env, tokens.pending)).json()).toStrictEqual({ id: 'acc-pending', admitted: true, suspended: false, withdrawing: null, name: null, admin: false });
    // 管理者は、自分の申請も、同じ道で、断れる・通せる。
    expect(await json(await post('/api/admin/applications/refuse', env, tokens.admin, { accountId: 'acc-admin' }))).toStrictEqual({ refused: true });
    expect(await json(await post('/api/admin/applications/refuse', env, tokens.admin, { accountId: 'acc-admin' }))).toStrictEqual({ refused: false });
    expect(await json(await get('/api/admin/applications', env, tokens.admin))).toStrictEqual({ applications: [], total: 0 });
    expect(await json(await get('/api/admin/invitations', env, tokens.admin))).toStrictEqual({ invitations: [], total: 0 });
    expect(await json(await get('/api/admin/members', env, tokens.admin))).toStrictEqual({
      members: [
        { accountId: 'acc-member', discordId: '300000000000000002', detached: false, admittedAt: expect.any(Number) },
        { accountId: 'acc-pending', discordId: '300000000000000003', detached: false, admittedAt: expect.any(Number) },
      ],
      total: 2,
    });
    expect(await json(await post('/api/admin/members/revoke', env, tokens.admin, { accountId: 'acc-member' }))).toStrictEqual({ revoked: true });
    expect(await json(await post('/api/admin/members/revoke', env, tokens.admin, { accountId: 'acc-member' }))).toStrictEqual({ revoked: false });
    // 取り消された人のログインは、続く（入室の前に、戻るだけ）。
    expect(await (await get('/api/session', env, tokens.member)).json()).toStrictEqual({ id: 'acc-member', admitted: false, suspended: false, withdrawing: null, name: null, admin: false });
    // どの要求も、admin で、1点ずつ（ログインの今の道のほか）。
    expect(points.filter((p) => p.indexes[0] === 'admin').every((p) => p.blobs[0] === 'ok' && p.blobs[1] === '200')).toBe(true);
  }, D1_HEAVY_MS);

  test('本文が、決めた形でなければ、bad-request（400）。共有のデータを、変えない', async () => {
    const { env } = watching();
    await check(env, tokens.admin);
    const cases: readonly [string, readonly unknown[]][] = [
      ['/api/admin/applications/grant', [{}, { accountId: '' }, { accountId: 'a'.repeat(65) }, { accountId: 7 }, { accountId: ['acc-pending'] }, 'acc-pending']],
      ['/api/admin/applications/refuse', [{}, { accountId: '' }, { accountId: null }]],
      ['/api/admin/members/revoke', [{}, { accountId: '' }, { id: 'acc-member' }]],
      ['/api/admin/invitations/add', [{}, { discordId: '' }, { discordId: '30000000000000' }, { discordId: '300000000000000000001' }, { discordId: 300000000000000 }, { discordId: '30000000000000a' }, { discordId: ' 300000000000000009' }, { discordId: '300000000000000009\n' }]],
      ['/api/admin/invitations/remove', [{}, { discordId: 'nope' }]],
    ];
    for (const [path, bodies] of cases) {
      for (const [at, body] of bodies.entries()) {
        const seen = watching();
        const res = await post(path, seen.env, tokens.admin, body);
        expect(res.status, `${path} ${at}`).toBe(400);
        expect(await res.json(), `${path} ${at}`).toStrictEqual({ error: 'bad-request' });
        expect(writes(seen.sent), `${path} ${at}`).toStrictEqual([]);
      }
    }
    // 本文の無い POST・JSON でない本文も。
    expect((await post('/api/admin/applications/grant', env, tokens.admin)).status).toBe(400);
    expect((await post('/api/admin/applications/grant', env, tokens.admin, '{')).status).toBe(400);
    expect((await accounts()).map((row) => row.admitted_at === null)).toStrictEqual([true, false, true]);
  }, D1_HEAVY_MS);

  test('一覧は、読むだけ（共有のデータを、変えない）。HEAD にも、GET と同じに答える。POST は、受けない', async () => {
    const { env } = watching();
    await check(env, tokens.admin);
    for (const path of ['/api/admin/applications', '/api/admin/members', '/api/admin/invitations', '/api/admin/suspensions', '/api/admin/log']) {
      const seen = watching();
      expect((await get(path, seen.env, tokens.admin)).status, path).toBe(200);
      expect(writes(seen.sent), path).toStrictEqual([]);
      expect((await call(path, env, { method: 'HEAD', headers: cookieOf(tokens.admin) })).status, path).toBe(200);
      const wrong = await post(path, env, tokens.admin, {});
      expect(wrong.status, path).toBe(404);
      expect(await wrong.json(), path).toStrictEqual({ error: 'not-found' });
    }
  });

  test('確かめが切れたあとは、passkey-needed（期限を、過ぎた行）', async () => {
    const { env } = watching();
    await check(env, tokens.admin);
    await db.prepare(`UPDATE admin_checks SET checked_until = ?`).bind(Date.now() - 1).run();
    expect(await (await post('/api/admin/applications/grant', env, tokens.admin, { accountId: 'acc-pending' })).json()).toStrictEqual({ error: 'passkey-needed' });
    expect((await accounts()).find((row) => row.id === 'acc-pending')?.admitted_at).toBeNull();
    // パスキーの確かめを、始める道は、受ける（確かめ直せる）。
    await check(env, tokens.admin, made.two);
    expect((await get('/api/admin/applications', env, tokens.admin)).status).toBe(200);
  });
});

describe('措置の道と、履歴の道（/api/admin/suspensions・accounts/sign-out・log。DK-0074・DK-0075）', () => {
  const MEMBER_ID = '300000000000000002';
  const json = async (res: Response) => {
    expect(res.status).toBe(200);
    expectApiHeaders(res, 'admin');
    return res.json();
  };

  test('止める → 一覧 → 本人のログインの今に、止めが出る → 外す。アカウントの無い番号も、止められる。履歴に、だれが・何を・だれに、が残る', async () => {
    const { env, points } = watching();
    await check(env, tokens.admin);
    // 期限の過ぎた行は、一覧に、出ない（道が、今の時刻で見る）。
    await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES ('300000000000000005', 1, 2)`).run();
    expect(await json(await get('/api/admin/suspensions', env, tokens.admin))).toStrictEqual({ suspensions: [], total: 0 });
    expect(await json(await get('/api/session', env, tokens.member))).toStrictEqual({ id: 'acc-member', admitted: true, suspended: false, withdrawing: null, name: null, admin: false });
    const until = Date.now() + 3_600_000;
    expect(await json(await post('/api/admin/suspensions/add', env, tokens.admin, { discordId: MEMBER_ID, until }))).toStrictEqual({ suspended: true });
    expect(await json(await post('/api/admin/suspensions/add', env, tokens.admin, { discordId: '300000000000000008', until: null }))).toStrictEqual({ suspended: true });
    // 止められた人のログインは、続く（ログインの今は、読める）。入室の欄も、そのまま。
    expect(await json(await get('/api/session', env, tokens.member))).toStrictEqual({ id: 'acc-member', admitted: true, suspended: true, withdrawing: null, name: null, admin: false });
    expect(await json(await get('/api/session', env, tokens.pending))).toStrictEqual({ id: 'acc-pending', admitted: false, suspended: false, withdrawing: null, name: null, admin: false });
    expect(await json(await get('/api/admin/suspensions', env, tokens.admin))).toStrictEqual({
      suspensions: [
        { discordId: MEMBER_ID, suspendedAt: expect.any(Number), endsAt: until, accountId: 'acc-member' },
        { discordId: '300000000000000008', suspendedAt: expect.any(Number), endsAt: null, accountId: null },
      ],
      total: 2,
    });
    // 期限が、今より先でなければ、止めない（前からの止めも、変えない）。
    expect(await json(await post('/api/admin/suspensions/add', env, tokens.admin, { discordId: MEMBER_ID, until: Date.now() - 1 }))).toStrictEqual({ suspended: false });
    expect((await suspensions()).find((row) => row.discord_id === MEMBER_ID)?.ends_at).toBe(until);
    expect(await json(await post('/api/admin/suspensions/remove', env, tokens.admin, { discordId: MEMBER_ID }))).toStrictEqual({ lifted: true });
    expect(await json(await post('/api/admin/suspensions/remove', env, tokens.admin, { discordId: MEMBER_ID }))).toStrictEqual({ lifted: false });
    expect(await json(await get('/api/session', env, tokens.member))).toStrictEqual({ id: 'acc-member', admitted: true, suspended: false, withdrawing: null, name: null, admin: false });
    expect(await json(await get('/api/admin/log', env, tokens.admin))).toStrictEqual({
      entries: [
        { id: expect.any(Number), at: expect.any(Number), actor: 'acc-admin', action: 'lift', accountId: null, discordId: MEMBER_ID, endsAt: null, subject: null },
        { id: expect.any(Number), at: expect.any(Number), actor: 'acc-admin', action: 'suspend', accountId: null, discordId: '300000000000000008', endsAt: null, subject: null },
        { id: expect.any(Number), at: expect.any(Number), actor: 'acc-admin', action: 'suspend', accountId: null, discordId: MEMBER_ID, endsAt: until, subject: null },
      ],
      more: false,
    });
    // 履歴の3行と、残っている止めの1行の時刻は、どれも、今（期限の過ぎた行は、止める操作のついでに、消えた）。
    const times = await stamps();
    expect(times).toHaveLength(4);
    expect(recent(times)).toBe(true);
    expect(points.filter((p) => p.indexes[0] === 'admin').every((p) => p.blobs[0] === 'ok' && p.blobs[1] === '200')).toBe(true);
  }, D1_HEAVY_MS);

  test('履歴の続き：before の番号より古い分を返す。番号でない値・知らない値は、断る', async () => {
    const { env } = watching();
    await check(env, tokens.admin);
    for (const on of [true, false, true]) await post('/api/admin/records/daily', env, tokens.admin, { on });
    const first = (await json(await get('/api/admin/log', env, tokens.admin))) as { entries: { id: number; action: string }[] };
    expect(first.entries.map(({ action }) => action)).toStrictEqual(['post-limit-on', 'post-limit-off', 'post-limit-on']);
    const older = await get(`/api/admin/log?before=${first.entries[0]?.id}`, env, tokens.admin);
    expect(await json(older)).toStrictEqual({ entries: first.entries.slice(1), more: false });
    for (const query of ['before=', 'before=-1', 'before=1.5', 'before=x', `before=${'9'.repeat(16)}`, 'before=1&before=2&page=1', 'page=1']) {
      const refused = await get(`/api/admin/log?${query}`, env, tokens.admin);
      expect([refused.status, await refused.json()], query).toStrictEqual([400, { error: 'bad-request' }]);
    }
  }, D1_HEAVY_MS);

  test('入室の操作も、履歴に残る（通す・断る・取り消す・控えを入れる・消す。変わらなかった操作は、残らない）', async () => {
    const { env } = watching();
    await check(env, tokens.admin);
    await post('/api/admin/invitations/add', env, tokens.admin, { discordId: '300000000000000009' });
    await post('/api/admin/invitations/add', env, tokens.admin, { discordId: '300000000000000009' });
    await post('/api/admin/invitations/remove', env, tokens.admin, { discordId: '300000000000000009' });
    await post('/api/admin/applications/grant', env, tokens.admin, { accountId: 'acc-pending' });
    await post('/api/admin/applications/grant', env, tokens.admin, { accountId: 'acc-pending' });
    await post('/api/admin/applications/refuse', env, tokens.admin, { accountId: 'acc-admin' });
    await post('/api/admin/members/revoke', env, tokens.admin, { accountId: 'acc-member' });
    await post('/api/admin/members/revoke', env, tokens.admin, { accountId: 'acc-none' });
    expect(await logged()).toStrictEqual([
      { actor: 'acc-admin', action: 'invite', account_id: null, discord_id: '300000000000000009', ends_at: null },
      { actor: 'acc-admin', action: 'uninvite', account_id: null, discord_id: '300000000000000009', ends_at: null },
      { actor: 'acc-admin', action: 'grant', account_id: 'acc-pending', discord_id: null, ends_at: null },
      { actor: 'acc-admin', action: 'refuse', account_id: 'acc-admin', discord_id: null, ends_at: null },
      { actor: 'acc-admin', action: 'revoke', account_id: 'acc-member', discord_id: null, ends_at: null },
    ]);
    const times = await stamps();
    expect(times).toHaveLength(5);
    expect(recent(times)).toBe(true);
  }, D1_HEAVY_MS);

  test('アカウントごとに、ログインを切る：その人の、どのログインも、通らなくなる（signed-out）。ほかの人のログインは、続く。アカウントは、残る', async () => {
    const { env } = watching();
    await check(env, tokens.admin);
    const second = await startSession(db, 'acc-member', EPOCH, Date.now());
    expect(await json(await post('/api/admin/accounts/sign-out', env, tokens.admin, { accountId: 'acc-member' }))).toStrictEqual({ signedOut: true });
    for (const token of [tokens.member, second]) expect(await (await get('/api/session', env, token)).json()).toStrictEqual({ error: 'signed-out' });
    expect((await get('/api/session', env, tokens.pending)).status).toBe(200);
    expect(await json(await post('/api/admin/accounts/sign-out', env, tokens.admin, { accountId: 'acc-member' }))).toStrictEqual({ signedOut: false });
    expect(await json(await post('/api/admin/accounts/sign-out', env, tokens.admin, { accountId: 'acc-none' }))).toStrictEqual({ signedOut: false });
    expect((await accounts()).map((row) => row.id)).toContain('acc-member');
    expect(await logged()).toStrictEqual([{ actor: 'acc-admin', action: 'sign-out', account_id: 'acc-member', discord_id: null, ends_at: null }]);
    expect(recent(await stamps())).toBe(true);
    // 本人は、ログインし直せる。
    expect((await get('/api/session', env, await startSession(db, 'acc-member', EPOCH, Date.now()))).status).toBe(200);
  });

  test('管理者が、自分のログインを切ると、管理の確かめごと、切れる（次の要求は、signed-out）', async () => {
    const { env } = watching();
    await check(env, tokens.admin);
    expect(await json(await post('/api/admin/accounts/sign-out', env, tokens.admin, { accountId: 'acc-admin' }))).toStrictEqual({ signedOut: true });
    expect(await checks()).toStrictEqual([]);
    expect(await (await get('/api/admin/log', env, tokens.admin)).json()).toStrictEqual({ error: 'signed-out' });
  });

  test('管理の道は、止めの欄を見ない：自分の番号を止めた管理者も、管理の道を使えて、外せる（ログインの今には、止めが出る）', async () => {
    const { env } = watching();
    await check(env, tokens.admin);
    expect(await json(await post('/api/admin/suspensions/add', env, tokens.admin, { discordId: ADMIN_ID, until: null }))).toStrictEqual({ suspended: true });
    expect(await json(await get('/api/session', env, tokens.admin))).toStrictEqual({ id: 'acc-admin', admitted: false, suspended: true, withdrawing: null, name: null, admin: true });
    expect((await get('/api/admin/suspensions', env, tokens.admin)).status).toBe(200);
    // 確かめ直しも、できる。
    await post('/api/admin/leave', env, tokens.admin);
    await check(env, tokens.admin, made.two);
    expect(await json(await post('/api/admin/suspensions/remove', env, tokens.admin, { discordId: ADMIN_ID }))).toStrictEqual({ lifted: true });
    expect(await json(await get('/api/session', env, tokens.admin))).toStrictEqual({ id: 'acc-admin', admitted: false, suspended: false, withdrawing: null, name: null, admin: true });
  });

  test('本文が、決めた形でなければ、bad-request（400）。共有のデータを、変えない（期限の欄を、省いた本文も、受けない）', async () => {
    const { env } = watching();
    await check(env, tokens.admin);
    const cases: readonly [string, readonly unknown[]][] = [
      [
        '/api/admin/suspensions/add',
        [
          {},
          { discordId: MEMBER_ID },
          { until: null },
          { discordId: MEMBER_ID, until: 'tomorrow' },
          { discordId: MEMBER_ID, until: '1900000000000' },
          { discordId: MEMBER_ID, until: 0 },
          { discordId: MEMBER_ID, until: -1 },
          { discordId: MEMBER_ID, until: 1_900_000_000_000.5 },
          { discordId: MEMBER_ID, until: 10_000_000_000_000 },
          { discordId: MEMBER_ID, until: true },
          { discordId: 'acc-member', until: null },
          { discordId: '30000000000000', until: null },
          { discordId: 300000000000000, until: null },
          { accountId: 'acc-member', until: null },
        ],
      ],
      ['/api/admin/suspensions/remove', [{}, { discordId: 'nope' }, { accountId: 'acc-member' }]],
      ['/api/admin/accounts/sign-out', [{}, { accountId: '' }, { accountId: 'a'.repeat(65) }, { discordId: MEMBER_ID }]],
    ];
    for (const [path, bodies] of cases) {
      for (const [at, body] of bodies.entries()) {
        const seen = watching();
        const res = await post(path, seen.env, tokens.admin, body);
        expect(res.status, `${path} ${at}`).toBe(400);
        expect(await res.json(), `${path} ${at}`).toStrictEqual({ error: 'bad-request' });
        expect(writes(seen.sent), `${path} ${at}`).toStrictEqual([]);
      }
    }
    expect(await suspensions()).toStrictEqual([]);
    expect(await logged()).toStrictEqual([]);
    expect(await sessionsOf('acc-member')).toBe(1);
    // 期限は、決めた上限まで、受ける。
    expect(await (await post('/api/admin/suspensions/add', env, tokens.admin, { discordId: MEMBER_ID, until: 9_999_999_999_999 })).json()).toStrictEqual({ suspended: true });
  }, D1_HEAVY_MS);

  test('利用を止められている人は、Discord でログインしても、アカウントが、出来ない（?login=suspended。ログインも、申請も、出来ない）。前からアカウントのある人は、ログインは、できる', async () => {
    expect(ENTRANCE).toBe('approval');
    const discord = fakeDiscord(APP);
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => discord.fetch(input as RequestInfo | URL, init));
    const { env } = watching();
    await check(env, tokens.admin);
    const signIn = async (user: { id: string; username: string; discriminator: string }) => {
      const begun = await post('/api/login/discord', env, null, { key: KEY });
      const { url } = (await begun.json()) as { url: string };
      const back = new URL(discord.approve(url, user));
      const done = await call(`${back.pathname}${back.search}`, env, { headers: { ...NAVIGATION, cookie: (begun.headers.get('set-cookie') ?? '').split(';')[0] ?? '' }, redirect: 'manual' });
      const cookie = done.headers.getSetCookie().find((one) => one.startsWith(`${SESSION_COOKIE}=`) && !one.startsWith(`${SESSION_COOKIE}=;`)) ?? null;
      return { location: done.headers.get('location'), token: cookie === null ? null : (cookie.split(';')[0] ?? '').slice(SESSION_COOKIE.length + 1) };
    };
    await post('/api/admin/suspensions/add', env, tokens.admin, { discordId: '300000000000000007', until: null });
    await post('/api/admin/suspensions/add', env, tokens.admin, { discordId: MEMBER_ID, until: null });
    const before = await accounts();
    expect(await signIn({ id: '300000000000000007', username: 'guest.seven', discriminator: '0' })).toStrictEqual({ location: `${HERE}/?login=suspended`, token: null });
    expect(await accounts()).toStrictEqual(before);
    expect((await db.prepare(`SELECT account_id FROM applications`).all()).results).toHaveLength(2);
    // 前からアカウントのある人（入室を許可された人）は、ログインできて、止めが、ログインの今に出る。
    const member = await signIn({ id: MEMBER_ID, username: 'runner.two', discriminator: '0' });
    expect(member.location).toBe(`${HERE}/?login=signed-in`);
    expect(await (await get('/api/session', env, member.token ?? '')).json()).toStrictEqual({ id: 'acc-member', admitted: true, suspended: true, withdrawing: null, name: null, admin: false });
    // 外せば、初めての人も、アカウントが出来る。
    await post('/api/admin/suspensions/remove', env, tokens.admin, { discordId: '300000000000000007' });
    expect((await signIn({ id: '300000000000000007', username: 'guest.seven', discriminator: '0' })).location).toBe(`${HERE}/?login=signed-in`);
    expect(await accounts()).toHaveLength(before.length + 1);
  }, D1_HEAVY_MS);
});

describe('止める切り替え（DK-0065）と、管理の道', () => {
  test('サイトを止めていても（site）、管理の道は、全部、答える。all・機能の名前 admin では、止まる（共有のデータを、読まない）', async () => {
    await check(watching().env, tokens.admin);
    for (const route of [...CHECK_ROUTES.filter(([, path]) => path !== '/api/admin/leave'), ...OPERATION_ROUTES.filter(([method]) => method === 'GET')]) {
      const name = `${route[0]} ${route[1]}`;
      const site = await ask(watching({ HALT: 'site' }).env, route, tokens.admin);
      // 確かめを終わらせる道は、作り物の答えなので、passkey-needed。絵を見る道は、並んでいないものを指しているので、not-found（どちらも、入口は、通っている）。
      const refused = { 403: 'passkey-needed', 404: 'not-found' }[site.status];
      if (refused === undefined) expect(site.status, name).toBe(200);
      else expect(await site.json(), name).toStrictEqual({ error: refused });
      for (const [halt, error] of [
        ['all', 'maintenance'],
        ['admin', 'feature-stopped'],
        ['nope', 'maintenance'],
      ] as const) {
        const seen = watching({ HALT: halt });
        const res = await ask(seen.env, route, tokens.admin);
        expect(res.status, `${name} ${halt}`).toBe(503);
        expect(await res.json(), `${name} ${halt}`).toStrictEqual({ error });
        expect(seen.sent, `${name} ${halt}`).toStrictEqual([]);
        expect(seen.points, `${name} ${halt}`).toStrictEqual([{ indexes: ['admin'], blobs: ['halted', '503'], doubles: [0] }]);
      }
    }
    // ほかの機能を止めても、管理の道は、止まらない。管理の道を止めても、ログインの今は、止まらない。
    expect((await get('/api/admin/applications', watching({ HALT: 'login,session' }).env, tokens.admin)).status).toBe(200);
    expect((await get('/api/session', watching({ HALT: 'admin' }).env, tokens.admin)).status).toBe(200);
  }, D1_HEAVY_MS);

  test('サイトを止めたまま、管理者が、パスキーで確かめて、申請を通せる', async () => {
    const { env } = watching({ HALT: 'site' });
    await check(env, tokens.admin);
    expect(await (await post('/api/admin/applications/grant', env, tokens.admin, { accountId: 'acc-pending' })).json()).toStrictEqual({ granted: true });
  });
});

describe('落ちたとき', () => {
  test('管理の操作の途中で、共有のデータが落ちたら、500 と failed（中身は、答えにも、記録にも、出さない）。数えるのは、failed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { env: good } = watching();
    await check(good, tokens.admin);
    const MARK = 'secret-72a1';
    const points: Point[] = [];
    // ログインの確かめ（最初の読み）は、通す。そのあとの文で、落とす。
    let prepared = 0;
    const DB: SharedDb = {
      prepare: (sql) => {
        if (prepared++ > 0) throw new Error(MARK);
        return db.prepare(sql);
      },
      batch: () => Promise.reject(new Error(MARK)),
    };
    const res = await get('/api/admin/members', { ...good, DB, USAGE: { writeDataPoint: (point) => void points.push(structuredClone(point)) } }, tokens.admin);
    expect(res.status).toBe(500);
    expectApiHeaders(res, 'failed');
    expect(await res.text()).toBe('{"error":"failed"}');
    expect(points.map((p) => p.blobs.slice(0, 2))).toStrictEqual([['failed', '500']]);
    expect(JSON.stringify(error.mock.calls)).not.toContain(MARK);
  });
});

describe('入口から、通しで（Discord でのログイン → 申請 → パスキー → 自分の申請を通す）', () => {
  test('管理者も、ほかの人と同じ、鍵と Discord でのログインで入り、申請が出来る。パスキーで確かめて、自分と、ほかの人の申請を通す', async () => {
    // 今の関所の形（`approval`）での流れ。形を替える PR は、ここを、読み直す。
    expect(ENTRANCE).toBe('approval');
    await db.prepare(`DELETE FROM accounts`).run();
    const discord = fakeDiscord(APP);
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => discord.fetch(input as RequestInfo | URL, init));
    const { env } = watching();
    const signIn = async (user: { id: string; username: string; discriminator: string }) => {
      const begun = await post('/api/login/discord', env, null, { key: KEY });
      const { url } = (await begun.json()) as { url: string };
      const back = new URL(discord.approve(url, user));
      const done = await call(`${back.pathname}${back.search}`, env, { headers: { ...NAVIGATION, cookie: (begun.headers.get('set-cookie') ?? '').split(';')[0] ?? '' }, redirect: 'manual' });
      expect(done.headers.get('location')).toBe(`${HERE}/?login=signed-in`);
      const cookie = done.headers.getSetCookie().find((one) => one.startsWith(`${SESSION_COOKIE}=`)) ?? '';
      return (cookie.split(';')[0] ?? '').slice(SESSION_COOKIE.length + 1);
    };
    const arrived = await signIn({ id: ADMIN_ID, username: 'the.owner', discriminator: '0' });
    const guest = await signIn({ id: '300000000000000007', username: 'guest.seven', discriminator: '0' });
    const me = (await (await get('/api/session', env, arrived)).json()) as { id: string; admitted: boolean };
    expect(me.admitted).toBe(false);
    // ほかの人は、管理者でない。
    expect(await (await post('/api/admin/passkey/challenge', env, guest)).json()).toStrictEqual({ error: 'not-admin' });
    const owner = await check(env, arrived);
    const listed = (await (await get('/api/admin/applications', env, owner)).json()) as { applications: { accountId: string; discordId: string; discordName: string }[]; total: number };
    expect(listed.total).toBe(2);
    expect(listed.applications.map((one) => [one.discordId, one.discordName])).toStrictEqual([
      [ADMIN_ID, 'the.owner'],
      ['300000000000000007', 'guest.seven'],
    ]);
    for (const one of listed.applications) expect(await (await post('/api/admin/applications/grant', env, owner, { accountId: one.accountId })).json()).toStrictEqual({ granted: true });
    expect(await (await get('/api/session', env, owner)).json()).toStrictEqual({ id: me.id, admitted: true, suspended: false, withdrawing: null, name: null, admin: true });
    expect(await (await get('/api/session', env, guest)).json()).toMatchObject({ admitted: true, suspended: false });
    // Discord のユーザー名は、共有のデータに、残っていない。
    expect((await db.prepare(`SELECT COUNT(*) AS n FROM applications`).first<{ n: number }>())?.n).toBe(0);
  }, D1_HEAVY_MS);
});

test('画面の窓口に見える型：管理の道の答え（断りは、型に出ない）', () => {
  const client = hc<Api>('http://localhost');
  type Json<T extends (...args: never[]) => unknown> = InferResponseType<T>;
  expectTypeOf<Json<typeof client.api.admin.passkey.challenge.$post>>().toEqualTypeOf<{ readonly challenge: string; readonly rpId: string; readonly credentialIds: string[]; readonly userVerification: 'required'; readonly timeoutMs: number }>();
  expectTypeOf<Json<typeof client.api.admin.passkey.verify.$post>>().toEqualTypeOf<{ until: number }>();
  expectTypeOf<Json<typeof client.api.admin.leave.$post>>().toEqualTypeOf<{}>();
  expectTypeOf<Json<typeof client.api.admin.applications.$get>>().toEqualTypeOf<{
    readonly applications: readonly { readonly accountId: string; readonly discordId: string | null; readonly detached: boolean; readonly discordName: string; readonly appliedAt: number; readonly invited: boolean }[];
    readonly total: number;
  }>();
  expectTypeOf<Json<typeof client.api.admin.applications.grant.$post>>().toEqualTypeOf<{ granted: boolean }>();
  expectTypeOf<Json<typeof client.api.admin.applications.refuse.$post>>().toEqualTypeOf<{ refused: boolean }>();
  expectTypeOf<Json<typeof client.api.admin.members.$get>>().toEqualTypeOf<{ readonly members: readonly { readonly accountId: string; readonly discordId: string | null; readonly detached: boolean; readonly admittedAt: number }[]; readonly total: number }>();
  expectTypeOf<Json<typeof client.api.admin.members.revoke.$post>>().toEqualTypeOf<{ revoked: boolean }>();
  expectTypeOf<Json<typeof client.api.admin.invitations.$get>>().toEqualTypeOf<{ readonly invitations: readonly { readonly discordId: string; readonly invitedAt: number }[]; readonly total: number }>();
  expectTypeOf<Json<typeof client.api.admin.invitations.add.$post>>().toEqualTypeOf<{ added: boolean }>();
  expectTypeOf<Json<typeof client.api.admin.invitations.remove.$post>>().toEqualTypeOf<{ removed: boolean }>();
  expectTypeOf<Json<typeof client.api.admin.suspensions.$get>>().toEqualTypeOf<{
    readonly suspensions: readonly { readonly discordId: string; readonly suspendedAt: number; readonly endsAt: number | null; readonly accountId: string | null }[];
    readonly total: number;
  }>();
  expectTypeOf<Json<typeof client.api.admin.suspensions.add.$post>>().toEqualTypeOf<{ suspended: boolean }>();
  expectTypeOf<Json<typeof client.api.admin.suspensions.remove.$post>>().toEqualTypeOf<{ lifted: boolean }>();
  expectTypeOf<Json<(typeof client.api.admin.accounts)['sign-out']['$post']>>().toEqualTypeOf<{ signedOut: boolean }>();
  expectTypeOf<Json<typeof client.api.admin.log.$get>>().toEqualTypeOf<{
    readonly entries: readonly { readonly id: number; readonly at: number; readonly actor: string; readonly action: string; readonly accountId: string | null; readonly discordId: string | null; readonly endsAt: number | null; readonly subject: string | null }[];
    readonly more: boolean;
  }>();
});
