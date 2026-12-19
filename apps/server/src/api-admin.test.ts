import { API_FEATURES, ENTRANCE, readReply } from '@eliterundb/api-contract';
import { createExecutionContext } from 'cloudflare:test';
import { env as workerEnv } from 'cloudflare:workers';
import { hc, type InferResponseType } from 'hono/client';
import { afterEach, beforeAll, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import type { Api, Bindings } from './api.ts';
import { API_HEADERS } from './headers.ts';
import entrypoint from './index.ts';
import { ADMIN_CHALLENGE_MS, ADMIN_CHECK_MS } from './login/admin.ts';
import { type FakeAuthenticator, fakeAuthenticator } from './login/fake-authenticator.ts';
import { fakeDiscord } from './login/fake-discord.ts';
import type { Assertion } from './login/passkey.ts';
import { SESSION_COOKIE, startSession } from './login/session.ts';
import { shared, type SharedDb } from './shared/db.ts';

// 管理の道（/api/admin/…。DK-0072・DK-0073）を、Worker の入口（index.ts）から呼ぶ。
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

/** パスキーの確かめを、最後まで通す（管理の確かめが、そのログインに付く）。 */
async function check(env: Bindings, token: string, key: FakeAuthenticator = made.one): Promise<void> {
  const { challenge, rpId } = await challengeOf(env, token);
  const res = await post('/api/admin/passkey/verify', env, token, await key.answer({ challenge, origin: HERE, rpId }));
  expect(res.status).toBe(200);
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

/** 管理の道の全部（方法・道・本文）。パスキーの確かめの3つと、管理の操作の8つ。 */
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
];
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

  test('終わらせる：設定にあるパスキーの答えが合えば、200 と、確かめが効く期限。そのログインで、管理の操作の道が通る。ほかのログインでは、通らない', async () => {
    for (const key of [made.one, made.two]) {
      await db.prepare(`DELETE FROM admin_checks`).run();
      const { env, points } = watching();
      const { challenge, rpId } = await challengeOf(env, tokens.admin);
      const before = Date.now();
      const res = await post('/api/admin/passkey/verify', env, tokens.admin, await key.answer({ challenge, origin: HERE, rpId }));
      expect(res.status, key.passkey.alg).toBe(200);
      expectApiHeaders(res, 'verify');
      const { until } = (await res.json()) as { until: number };
      expect(until).toBeGreaterThanOrEqual(before + ADMIN_CHECK_MS);
      expect(until).toBeLessThanOrEqual(Date.now() + ADMIN_CHECK_MS);
      expect(await checks()).toStrictEqual([{ challenge: null, challenge_expires_at: null, checked_until: until }]);
      expect(points.at(-1)).toMatchObject({ indexes: ['admin'], blobs: ['ok', '200'] });
      expect((await get('/api/admin/applications', env, tokens.admin)).status).toBe(200);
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
        { accountId: 'acc-admin', discordId: ADMIN_ID, discordName: 'the.owner', appliedAt: expect.any(Number), invited: false },
        { accountId: 'acc-pending', discordId: '300000000000000003', discordName: 'runner.three', appliedAt: expect.any(Number), invited: true },
      ],
      total: 2,
    });
    // 入室の前の人は、中の道に、入れない（確かめの前提）。通すと、その場で、入れる。
    expect(await (await get('/api/session', env, tokens.pending)).json()).toStrictEqual({ id: 'acc-pending', admitted: false });
    expect(await json(await post('/api/admin/applications/grant', env, tokens.admin, { accountId: 'acc-pending' }))).toStrictEqual({ granted: true });
    expect(await json(await post('/api/admin/applications/grant', env, tokens.admin, { accountId: 'acc-pending' }))).toStrictEqual({ granted: false });
    expect(await (await get('/api/session', env, tokens.pending)).json()).toStrictEqual({ id: 'acc-pending', admitted: true });
    // 管理者は、自分の申請も、同じ道で、断れる・通せる。
    expect(await json(await post('/api/admin/applications/refuse', env, tokens.admin, { accountId: 'acc-admin' }))).toStrictEqual({ refused: true });
    expect(await json(await post('/api/admin/applications/refuse', env, tokens.admin, { accountId: 'acc-admin' }))).toStrictEqual({ refused: false });
    expect(await json(await get('/api/admin/applications', env, tokens.admin))).toStrictEqual({ applications: [], total: 0 });
    expect(await json(await get('/api/admin/invitations', env, tokens.admin))).toStrictEqual({ invitations: [], total: 0 });
    expect(await json(await get('/api/admin/members', env, tokens.admin))).toStrictEqual({
      members: [
        { accountId: 'acc-member', discordId: '300000000000000002', admittedAt: expect.any(Number) },
        { accountId: 'acc-pending', discordId: '300000000000000003', admittedAt: expect.any(Number) },
      ],
      total: 2,
    });
    expect(await json(await post('/api/admin/members/revoke', env, tokens.admin, { accountId: 'acc-member' }))).toStrictEqual({ revoked: true });
    expect(await json(await post('/api/admin/members/revoke', env, tokens.admin, { accountId: 'acc-member' }))).toStrictEqual({ revoked: false });
    // 取り消された人のログインは、続く（入室の前に、戻るだけ）。
    expect(await (await get('/api/session', env, tokens.member)).json()).toStrictEqual({ id: 'acc-member', admitted: false });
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
    for (const path of ['/api/admin/applications', '/api/admin/members', '/api/admin/invitations']) {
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

describe('止める切り替え（DK-0065）と、管理の道', () => {
  test('サイトを止めていても（site）、管理の道は、全部、答える。all・機能の名前 admin では、止まる（共有のデータを、読まない）', async () => {
    await check(watching().env, tokens.admin);
    for (const route of [...CHECK_ROUTES.filter(([, path]) => path !== '/api/admin/leave'), ...OPERATION_ROUTES.filter(([method]) => method === 'GET')]) {
      const name = `${route[0]} ${route[1]}`;
      const site = await ask(watching({ HALT: 'site' }).env, route, tokens.admin);
      // 確かめを終わらせる道は、作り物の答えなので、passkey-needed（入口は、通っている）。
      expect([200, 403], name).toContain(site.status);
      if (site.status === 403) expect(await site.json(), name).toStrictEqual({ error: 'passkey-needed' });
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
    const owner = await signIn({ id: ADMIN_ID, username: 'the.owner', discriminator: '0' });
    const guest = await signIn({ id: '300000000000000007', username: 'guest.seven', discriminator: '0' });
    const me = (await (await get('/api/session', env, owner)).json()) as { id: string; admitted: boolean };
    expect(me.admitted).toBe(false);
    // ほかの人は、管理者でない。
    expect(await (await post('/api/admin/passkey/challenge', env, guest)).json()).toStrictEqual({ error: 'not-admin' });
    await check(env, owner);
    const listed = (await (await get('/api/admin/applications', env, owner)).json()) as { applications: { accountId: string; discordId: string; discordName: string }[]; total: number };
    expect(listed.total).toBe(2);
    expect(listed.applications.map((one) => [one.discordId, one.discordName])).toStrictEqual([
      [ADMIN_ID, 'the.owner'],
      ['300000000000000007', 'guest.seven'],
    ]);
    for (const one of listed.applications) expect(await (await post('/api/admin/applications/grant', env, owner, { accountId: one.accountId })).json()).toStrictEqual({ granted: true });
    expect(await (await get('/api/session', env, owner)).json()).toStrictEqual({ id: me.id, admitted: true });
    expect(await (await get('/api/session', env, guest)).json()).toMatchObject({ admitted: true });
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
    readonly applications: readonly { readonly accountId: string; readonly discordId: string; readonly discordName: string; readonly appliedAt: number; readonly invited: boolean }[];
    readonly total: number;
  }>();
  expectTypeOf<Json<typeof client.api.admin.applications.grant.$post>>().toEqualTypeOf<{ granted: boolean }>();
  expectTypeOf<Json<typeof client.api.admin.applications.refuse.$post>>().toEqualTypeOf<{ refused: boolean }>();
  expectTypeOf<Json<typeof client.api.admin.members.$get>>().toEqualTypeOf<{ readonly members: readonly { readonly accountId: string; readonly discordId: string; readonly admittedAt: number }[]; readonly total: number }>();
  expectTypeOf<Json<typeof client.api.admin.members.revoke.$post>>().toEqualTypeOf<{ revoked: boolean }>();
  expectTypeOf<Json<typeof client.api.admin.invitations.$get>>().toEqualTypeOf<{ readonly invitations: readonly { readonly discordId: string; readonly invitedAt: number }[]; readonly total: number }>();
  expectTypeOf<Json<typeof client.api.admin.invitations.add.$post>>().toEqualTypeOf<{ added: boolean }>();
  expectTypeOf<Json<typeof client.api.admin.invitations.remove.$post>>().toEqualTypeOf<{ removed: boolean }>();
});
