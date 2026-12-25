import { API_FEATURES, ENTRANCE, isLoginResult, LOGIN_RESULTS } from '@eliterundb/api-contract';
import { createExecutionContext } from 'cloudflare:test';
import { env as workerEnv } from 'cloudflare:workers';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Bindings } from './api.ts';
import { type FakeStops, stoppedDb } from './fake-stops.ts';
import { API_HEADERS } from './headers.ts';
import entrypoint from './index.ts';
import { FAKE_PASSKEYS } from './login/fake-admin.ts';
import { type FakeDiscord, fakeDiscord } from './login/fake-discord.ts';
import { CLEARED_FLOW_COOKIE, FLOW_COOKIE, flowOf } from './login/flow.ts';
import { SESSION_COOKIE, startSession } from './login/session.ts';
import { shared, type SharedDb } from './shared/db.ts';

// Discord でログインする道（/api/login/…。DK-0071）を、Worker の入口（index.ts）から呼ぶ。
// Discord には、つながない（答えは、作り物。login/fake-discord.ts）。共有のデータは、試験の実行環境の D1（手元の入れ物）。
// 秘密の値は、どれも、試験のための作り物（手元の秘密のファイルの値は、使わない）。

const db: SharedDb = workerEnv.DB;
const EPOCH = '2026-01-01';
const KEY = 'entrance-key-for-the-tests';
const APP = { clientId: '100000000000071004', clientSecret: 'sample-app-secret-for-tests-71e4' };
const HERE = 'http://localhost';
const OWN = { origin: HERE, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
const NAVIGATION = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
const ONE = { id: '200000000000000001', username: 'runner.one', discriminator: '0', global_name: 'Runner One' };
const TWO = { id: '200000000000000002', username: 'Nelly', discriminator: '1337' };

type Point = { indexes: string[]; blobs: string[]; doubles: number[] };

let discord: FakeDiscord;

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
  const env = { DB, SESSION_EPOCH: EPOCH, GATE_KEY: KEY, DISCORD_CLIENT_ID: APP.clientId, DISCORD_CLIENT_SECRET: APP.clientSecret, USAGE: { writeDataPoint: (point) => void points.push(structuredClone(point)) }, ...rest } satisfies Bindings as Bindings;
  return { sent, points, env };
}

/** Worker の入口（index.ts）を呼ぶ。 */
const call = (path: string, env: Bindings, init: RequestInit = {}) => entrypoint.fetch(new Request(`${HERE}${path}`, init) as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
const post = (path: string, env: Bindings, body: unknown, headers: Record<string, string> = OWN) => call(path, env, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });

/** `Set-Cookie` の値の、頭の「名前=値」。 */
const pairOf = (cookie: string) => cookie.split(';')[0] ?? '';

/** 決めたヘッダーが、全部付いているか。 */
function expectApiHeaders(res: Response, name: string) {
  for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), `${name} ${header}`).toBe(value);
  expect(res.headers.get('cache-control'), name).toBe('no-store');
}

const accounts = async () => (await db.prepare(`SELECT id, discord_id, admitted_at FROM accounts ORDER BY created_at, discord_id`).all<{ id: string; discord_id: string; admitted_at: number | null }>()).results;
const applications = async () => (await db.prepare(`SELECT account_id, discord_name FROM applications ORDER BY applied_at`).all<{ account_id: string; discord_name: string }>()).results;
const sessions = async () => (await db.prepare(`SELECT account_id FROM sessions ORDER BY created_at`).all<{ account_id: string }>()).results;
/** 送った文のうち、共有のデータを、変える文。 */
const writes = (sent: readonly string[]) => sent.filter((sql) => /^\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER)\b/i.test(sql));

/** 始める道を呼んで、Discord で、その人が許可した、戻りの要求（アドレスと、クッキー）を作る。 */
async function returned(user: unknown, key: string | undefined, env: Bindings = watching().env) {
  const res = await post('/api/login/discord', env, key === undefined ? {} : { key });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { url: string; keyed: boolean };
  const back = new URL(discord.approve(body.url, user));
  return { path: `${back.pathname}${back.search}`, cookie: pairOf(res.headers.get('set-cookie') ?? ''), keyed: body.keyed, authorize: body.url };
}

/** 戻りの道を、ページの移動として、呼ぶ。 */
const comeBack = (env: Bindings, at: { path: string; cookie: string | null }, headers: Record<string, string> = NAVIGATION) => call(at.path, env, { headers: at.cookie === null ? headers : { ...headers, cookie: at.cookie }, redirect: 'manual' });

beforeAll(async () => {
  await shared.check({ DB: db });
});

beforeEach(async () => {
  await db.prepare(`DELETE FROM accounts`).run();
  discord = fakeDiscord(APP);
  // この試験から出る要求は、どれも、作り物の Discord に届く（ほかのアドレスへの要求は、作り物が、投げる）。
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => discord.fetch(input as RequestInfo | URL, init));
});

afterEach(() => {
  vi.restoreAllMocks();
});

test('機能の名前に、login がある。login を止めても、ログインの今と、ログアウトは、止まらない（前からのログインは、続く）', async () => {
  expect(API_FEATURES).toContain('login');
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-old', ?, 1, 2)`).bind(TWO.id).run();
  const token = await startSession(db, 'acc-old', EPOCH, Date.now());
  const { env } = watching({ HALT: 'login' });
  const session = await call('/api/session', env, { headers: { cookie: `${SESSION_COOKIE}=${token}` } });
  expect(session.status).toBe(200);
  expect(await session.json()).toStrictEqual({ id: 'acc-old', admitted: true, suspended: false, withdrawing: null, name: null, admin: false });
  expect((await call('/api/session/sign-out', env, { method: 'POST', headers: { ...OWN, cookie: `${SESSION_COOKIE}=${token}` } })).status).toBe(200);
  expect((await call('/api/health', env)).status).toBe(200);
});

describe('POST /api/login/key（入口の鍵を見る）', () => {
  test('合えば opens: true、合わなければ false（どちらも 200）。答えは、それだけ。共有のデータから読むのは、止めている物だけ。Discord は、使わない', async () => {
    for (const [key, opens] of [
      [KEY, true],
      [`${KEY}x`, false],
      [KEY.slice(1), false],
      [KEY.toUpperCase(), false],
      [` ${KEY}`, false],
      ['', false],
      ['x'.repeat(256), false],
    ] as const) {
      const { sent, points, env } = watching();
      const res = await post('/api/login/key', env, { key });
      expect(res.status, key).toBe(200);
      const text = await res.text();
      expect(text, key).toBe(JSON.stringify({ opens }));
      expect(res.headers.get('set-cookie'), key).toBeNull();
      expectApiHeaders(res, 'login/key');
      expect(sent, key).toStrictEqual(['SELECT name FROM site_stops']);
      expect(points, key).toStrictEqual([{ indexes: ['login'], blobs: ['ok', '200'], doubles: [expect.any(Number)] }]);
    }
    expect(discord.calls).toStrictEqual([]);
  });

  test('サーバーに、鍵が、無い・読めないときは、何を出しても、false', async () => {
    for (const GATE_KEY of [undefined, '', 'short', `${KEY}!`]) {
      for (const key of [KEY, '', 'short', GATE_KEY ?? 'undefined']) {
        const res = await post('/api/login/key', watching({ GATE_KEY }).env, { key });
        expect(await res.json(), `${String(GATE_KEY)} ${key}`).toStrictEqual({ opens: false });
      }
    }
  });

  test('本文が、読めない・形に合わない・大きすぎる、ときは、断る', async () => {
    const { env } = watching();
    const cases: readonly [unknown, number, string][] = [
      [{}, 400, 'bad-request'],
      [{ key: 5 }, 400, 'bad-request'],
      [{ key: null }, 400, 'bad-request'],
      [{ key: [KEY] }, 400, 'bad-request'],
      [{ key: 'x'.repeat(257) }, 400, 'bad-request'],
      [[KEY], 400, 'bad-request'],
      [JSON.stringify(KEY), 400, 'bad-request'],
      ['{', 400, 'bad-request'],
      ['', 400, 'bad-request'],
      [{ key: KEY, pad: 'x'.repeat(1024) }, 413, 'too-large'],
    ];
    for (const [body, status, error] of cases) {
      const res = await post('/api/login/key', env, body);
      expect(res.status, JSON.stringify(body).slice(0, 40)).toBe(status);
      expect(await res.json()).toStrictEqual({ error });
    }
    // JSON と名乗らない本文は、受けない。
    const plain = await post('/api/login/key', env, { key: KEY }, { ...OWN, 'content-type': 'text/plain' });
    expect(plain.status).toBe(400);
  });

  test('自分の画面からの POST だけ。ほかの出どころ・送り元を言わない POST は、cross-origin。GET は、無い', async () => {
    const { env } = watching();
    for (const headers of [{ 'content-type': 'application/json' }, { ...OWN, origin: 'https://evil.example' }, { ...OWN, 'sec-fetch-site': 'cross-site' }, { ...OWN, 'sec-fetch-site': 'same-site' }]) {
      const res = await post('/api/login/key', env, { key: KEY }, headers);
      expect(res.status, JSON.stringify(headers)).toBe(403);
      expect(await res.json()).toStrictEqual({ error: 'cross-origin' });
    }
    expect((await call('/api/login/key', env)).status).toBe(404);
    expect((await call(`/api/login/key?key=${KEY}`, env)).status).toBe(404);
  });

  test('止める切り替え：サイトを止めているあいだは、答えない（maintenance）。login を止めると、feature-stopped。ほかの機能を止めても、答える', async () => {
    const cases: readonly [string, number, unknown][] = [
      ['site', 503, { error: 'maintenance' }],
      ['all', 503, { error: 'maintenance' }],
      ['nope', 503, { error: 'maintenance' }],
      ['login', 503, { error: 'feature-stopped' }],
      ['later', 200, { opens: true }],
      ['health session', 200, { opens: true }],
    ];
    for (const [HALT, status, body] of cases) {
      const res = await post('/api/login/key', watching({ HALT }).env, { key: KEY });
      expect(res.status, HALT).toBe(status);
      expect(await res.json(), HALT).toStrictEqual(body);
    }
  });
});

describe('POST /api/login/discord（Discord でのログインを、始める）', () => {
  test('返すのは、Discord の、許可を求める画面のアドレスと、鍵が合ったか。途中の覚えのクッキーを付ける。共有のデータも、Discord も、使わない', async () => {
    const { sent, points, env } = watching();
    const res = await post('/api/login/discord', env, {});
    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string; keyed: boolean };
    expect(Object.keys(body).sort()).toStrictEqual(['keyed', 'url']);
    expect(body.keyed).toBe(false);
    const url = new URL(body.url);
    expect(`${url.origin}${url.pathname}`).toBe('https://discord.com/oauth2/authorize');
    expect(url.searchParams.get('client_id')).toBe(APP.clientId);
    expect(url.searchParams.get('scope')).toBe('identify');
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost/api/login/discord/callback');
    const cookies = res.headers.getSetCookie();
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatch(/^__Host-login=[A-Za-z0-9_.-]+; Max-Age=600; Path=\/; Secure; HttpOnly; SameSite=Lax$/);
    expect(url.searchParams.get('state')).toBe(flowOf(pairOf(cookies[0] ?? ''))?.state);
    expectApiHeaders(res, 'login/discord');
    expect(sent).toStrictEqual([]);
    expect(discord.calls).toStrictEqual([]);
    expect(points).toStrictEqual([{ indexes: ['login'], blobs: ['ok', '200'], doubles: [expect.any(Number)] }]);
  });

  test('入口の鍵を、一緒に送る：合えば keyed: true（クッキーに、印が入る）。合わなくても、始める（keyed: false）。鍵は、答えにも、クッキーにも、出さない', async () => {
    for (const [key, keyed] of [
      [KEY, true],
      [`${KEY}x`, false],
      ['', false],
    ] as const) {
      const res = await post('/api/login/discord', watching().env, { key });
      expect(res.status, key).toBe(200);
      const text = await res.text();
      expect((JSON.parse(text) as { keyed: boolean }).keyed, key).toBe(keyed);
      const cookie = res.headers.get('set-cookie') ?? '';
      expect(flowOf(pairOf(cookie))?.proof === null, key).toBe(!keyed);
      expect(text, key).not.toContain(KEY);
      expect(cookie, key).not.toContain(KEY);
    }
  });

  test('アプリの秘密・ログインの代・入口の鍵は、答えのどこにも、出さない', async () => {
    const res = await post('/api/login/discord', watching().env, { key: KEY });
    const all = `${await res.text()}\n${JSON.stringify([...res.headers.entries()])}`;
    for (const secret of [APP.clientSecret, KEY, EPOCH]) expect(all).not.toContain(secret);
  });

  test('本文が、読めない・形に合わない・大きすぎる、ときは、断る（クッキーを、付けない）', async () => {
    const { env } = watching();
    const cases: readonly [unknown, number, string][] = [
      [{ key: 5 }, 400, 'bad-request'],
      [{ key: null }, 400, 'bad-request'],
      [{ key: 'x'.repeat(257) }, 400, 'bad-request'],
      [[], 400, 'bad-request'],
      ['', 400, 'bad-request'],
      ['{', 400, 'bad-request'],
      [{ pad: 'x'.repeat(1024) }, 413, 'too-large'],
    ];
    for (const [body, status, error] of cases) {
      const res = await post('/api/login/discord', env, body);
      expect(res.status, JSON.stringify(body).slice(0, 40)).toBe(status);
      expect(await res.json()).toStrictEqual({ error });
      expect(res.headers.get('set-cookie')).toBeNull();
    }
  });

  test('自分の画面からの POST だけ。ほかの出どころからは、cross-origin（クッキーを、付けない）。GET は、無い', async () => {
    const { env } = watching();
    for (const headers of [{ 'content-type': 'application/json' }, { ...OWN, origin: 'https://evil.example' }, { ...OWN, 'sec-fetch-site': 'cross-site' }, { ...OWN, 'sec-fetch-site': 'same-site' }]) {
      const res = await post('/api/login/discord', env, { key: KEY }, headers);
      expect(res.status, JSON.stringify(headers)).toBe(403);
      expect(await res.json()).toStrictEqual({ error: 'cross-origin' });
      expect(res.headers.get('set-cookie')).toBeNull();
    }
    expect((await call('/api/login/discord', env, { headers: NAVIGATION })).status).toBe(404);
  });

  test('止める切り替え：サイトを止めていても、始められる。all・login・読めない値では、断る（クッキーを、付けない）', async () => {
    const cases: readonly [string, number, string | null][] = [
      ['site', 200, null],
      ['later', 200, null],
      ['site later health session', 200, null],
      ['all', 503, 'maintenance'],
      ['nope', 503, 'maintenance'],
      ['login', 503, 'feature-stopped'],
      ['site login', 503, 'feature-stopped'],
    ];
    for (const [HALT, status, error] of cases) {
      const res = await post('/api/login/discord', watching({ HALT }).env, { key: KEY });
      expect(res.status, HALT).toBe(status);
      if (error === null) expect(res.headers.get('set-cookie'), HALT).toMatch(/^__Host-login=/);
      else {
        expect(await res.json(), HALT).toStrictEqual({ error });
        expect(res.headers.get('set-cookie'), HALT).toBeNull();
      }
    }
  });

  test('Discord のアプリの番号・秘密か、ログインの代が、無い・読めないときは、500 と failed（クッキーを、付けない）。数えるのは、failed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const lack of [{ DISCORD_CLIENT_ID: undefined }, { DISCORD_CLIENT_SECRET: undefined }, { DISCORD_CLIENT_SECRET: 'short' }, { SESSION_EPOCH: undefined }]) {
      const { points, env } = watching(lack);
      const res = await post('/api/login/discord', env, { key: KEY });
      expect(res.status, JSON.stringify(lack)).toBe(500);
      expect(await res.json()).toStrictEqual({ error: 'failed' });
      expect(res.headers.get('set-cookie')).toBeNull();
      expect(points).toStrictEqual([{ indexes: ['login'], blobs: ['failed', '500'], doubles: [expect.any(Number)] }]);
    }
    expect(error).toHaveBeenCalledTimes(4);
    expect(JSON.stringify(error.mock.calls)).not.toMatch(/71e4|entrance-key|not configured/);
    expect(discord.calls).toStrictEqual([]);
  });
});

describe('GET /api/login/discord/callback（Discord からの戻り）', () => {
  test('関所の形は、今は、approval（この節の期待は、その形のもの）', () => {
    expect(ENTRANCE).toBe('approval');
  });

  test('鍵を出した、初めての人：アカウントと、申請と、ログインを作って、画面へ移す（302。?login=signed-in）。付けたクッキーで、ログインの今が読める', async () => {
    const { points, env } = watching();
    const back = await returned(ONE, KEY, env);
    expect(back.keyed).toBe(true);
    points.length = 0;
    const res = await comeBack(env, back);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('http://localhost/?login=signed-in');
    expect(await res.text()).toBe('');
    expectApiHeaders(res, 'callback');
    const cookies = res.headers.getSetCookie();
    expect(cookies).toHaveLength(2);
    expect(cookies[0]).toBe(CLEARED_FLOW_COOKIE);
    expect(cookies[1]).toMatch(/^__Host-session=[A-Za-z0-9_-]{43}; Max-Age=\d+; Path=\/; Secure; HttpOnly; SameSite=Strict$/);
    expect(points).toStrictEqual([{ indexes: ['login'], blobs: ['ok', '302'], doubles: [expect.any(Number)] }]);

    const [account] = await accounts();
    expect(await accounts()).toStrictEqual([{ id: account?.id, discord_id: ONE.id, admitted_at: null }]);
    expect(await applications()).toStrictEqual([{ account_id: account?.id, discord_name: 'runner.one' }]);
    expect(await sessions()).toStrictEqual([{ account_id: account?.id }]);

    // 確認中を読む道は、ログインの今（入室は、まだ）。
    const session = await call('/api/session', env, { headers: { cookie: pairOf(cookies[1] ?? '') } });
    expect(session.status).toBe(200);
    expect(await session.json()).toStrictEqual({ id: account?.id, admitted: false, suspended: false, withdrawing: null, name: null, admin: false });
  });

  test('鍵を出していない、初めての人：?login=key-needed。Discord で確かめたあとでも、共有のデータを、変えない。ログインのクッキーは、付けない', async () => {
    for (const key of [undefined, `${KEY}x`]) {
      const { sent, env } = watching();
      const back = await returned(ONE, key, env);
      expect(back.keyed).toBe(false);
      const res = await comeBack(env, back);
      expect(res.status).toBe(302);
      expect(res.headers.get('location')).toBe('http://localhost/?login=key-needed');
      expect(res.headers.getSetCookie()).toStrictEqual([CLEARED_FLOW_COOKIE]);
      expect(writes(sent)).toStrictEqual([]);
    }
    expect(await accounts()).toStrictEqual([]);
    expect(discord.calls).toHaveLength(4);
  });

  test('前からアカウントのある人は、鍵が無くても、ログインできる。入室を許可されていれば、そのまま、中へ', async () => {
    await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-admitted', ?, 1, 2)`).bind(TWO.id).run();
    const { sent, env } = watching();
    const res = await comeBack(env, await returned(TWO, undefined, env));
    expect(res.headers.get('location')).toBe('http://localhost/?login=signed-in');
    const session = await call('/api/session', env, { headers: { cookie: pairOf(res.headers.getSetCookie()[1] ?? '') } });
    expect(await session.json()).toStrictEqual({ id: 'acc-admitted', admitted: true, suspended: false, withdrawing: null, name: null, admin: false });
    // 変えるのは、ログインの表だけ（切れたログインを消して、1行を足す。login/session.ts）。
    expect(writes(sent).map((sql) => sql.trim().split(/\s+/).slice(0, 3).join(' '))).toStrictEqual(['DELETE FROM sessions', 'INSERT INTO sessions']);
    expect(await applications()).toStrictEqual([]);
  });

  test('途中の覚えが無い・state が合わない、ときは、?login=expired。クッキーには、触らない。共有のデータも、Discord も、使わない', async () => {
    const { sent, points, env } = watching();
    const back = await returned(ONE, KEY, env);
    const other = await returned(TWO, KEY, env);
    const before = discord.calls.length;
    points.length = 0;
    const cases: readonly { path: string; cookie: string | null }[] = [
      { path: back.path, cookie: null },
      { path: back.path, cookie: other.cookie },
      { path: back.path, cookie: `${FLOW_COOKIE}=broken` },
      { path: back.path, cookie: `${SESSION_COOKIE}=${'t'.repeat(43)}` },
      { path: '/api/login/discord/callback', cookie: back.cookie },
      { path: '/api/login/discord/callback?code=x&state=y', cookie: back.cookie },
      { path: '/api/login/discord/callback?error=access_denied&state=y', cookie: back.cookie },
    ];
    for (const [index, one] of cases.entries()) {
      const res = await comeBack(env, one);
      expect(res.status, String(index)).toBe(302);
      expect(res.headers.get('location'), String(index)).toBe('http://localhost/?login=expired');
      expect(res.headers.getSetCookie(), String(index)).toStrictEqual([]);
    }
    expect(sent).toStrictEqual([]);
    expect(discord.calls).toHaveLength(before);
    expect(points.map((point) => point.blobs)).toStrictEqual(cases.map(() => ['ok', '302']));
    // 断られたあとでも、そのやりとりは、続けられる。
    expect((await comeBack(env, back)).headers.get('location')).toBe('http://localhost/?login=signed-in');
  });

  test('その人が、Discord で、やめたときは、?login=cancelled（途中の覚えを消す。Discord にも、共有のデータにも、つながない）', async () => {
    const { sent, env } = watching();
    const begun = await returned(ONE, KEY, env);
    const denied = new URL(discord.deny(begun.authorize));
    const res = await comeBack(env, { path: `${denied.pathname}${denied.search}`, cookie: begun.cookie });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('http://localhost/?login=cancelled');
    expect(res.headers.getSetCookie()).toStrictEqual([CLEARED_FLOW_COOKIE]);
    expect(sent).toStrictEqual([]);
    expect(discord.calls).toStrictEqual([]);
  });

  test('同じ戻りを、もう1回開いても、ログインは、増えない（?login=expired）', async () => {
    const { env } = watching();
    const back = await returned(ONE, KEY, env);
    expect((await comeBack(env, back)).headers.get('location')).toBe('http://localhost/?login=signed-in');
    const again = await comeBack(env, back);
    expect(again.headers.get('location')).toBe('http://localhost/?login=expired');
    expect(again.headers.getSetCookie()).toStrictEqual([CLEARED_FLOW_COOKIE]);
    expect(await sessions()).toHaveLength(1);
  });

  test('Discord の不調：?login=failed で、画面へ移す（302）。数えるのは、failed。記録には、種類の名前と、位置だけ（引換券・秘密・Discord の答えは、出さない）', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { sent, points, env } = watching();
    const back = await returned(ONE, KEY, env);
    points.length = 0;
    discord.tokenReply = () => Response.json({ error: 'server_error', error_description: 'mark-71e4' }, { status: 500 });
    const res = await comeBack(env, back);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('http://localhost/?login=failed');
    expect(res.headers.getSetCookie()).toStrictEqual([CLEARED_FLOW_COOKIE]);
    expectApiHeaders(res, 'callback failed');
    expect(points).toStrictEqual([{ indexes: ['login'], blobs: ['failed', '302'], doubles: [expect.any(Number)] }]);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]?.slice(0, 2)).toStrictEqual(['api failed', 'Error']);
    const logged = JSON.stringify(error.mock.calls);
    const query = new URLSearchParams(back.path.split('?')[1]);
    for (const secret of ['71e4', 'entrance-key', query.get('code') ?? 'x', query.get('state') ?? 'x']) expect(logged).not.toContain(secret);
    expect(sent).toStrictEqual([]);
    expect(await accounts()).toStrictEqual([]);
  });

  test('共有のデータの、その日の枠が尽きていたら、?login=busy（302）。数えるのは、failed。記録に、daily-limit', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { points, env } = watching();
    const back = await returned(ONE, KEY, env);
    points.length = 0;
    const DB: SharedDb = {
      prepare: () => {
        throw new Error("D1_ERROR: Your account has exceeded D1's free tier daily row read limit.");
      },
      batch: () => Promise.reject(new Error('unused')),
    };
    const res = await comeBack({ ...env, DB }, back);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('http://localhost/?login=busy');
    expect(res.headers.get('retry-after')).toBeNull();
    expect(points).toStrictEqual([{ indexes: ['login'], blobs: ['failed', '302'], doubles: [expect.any(Number)] }]);
    // 止めている物が読めなかったことと、道が落ちたことの、2つ。
    expect(error.mock.calls.map((line) => line.slice(0, 3))).toStrictEqual([['stops failed', 'Error', 'daily-limit'], ['api failed', 'Error', 'daily-limit']]);
  });

  test('移す先は、いつも、自分の出どころの、決めた道と、決めた名前だけ（戻りのアドレスの中身を、写さない）', async () => {
    const { env } = watching();
    const back = await returned(ONE, KEY, env);
    const paths = [
      `${back.path}&login=signed-in&next=https://evil.example/`,
      '/api/login/discord/callback?state=%0d%0aLocation:%20https://evil.example/',
      '/api/login/discord/callback?error=https://evil.example/&state=x',
      '/api/login/discord/callback?redirect_uri=https://evil.example/&return=//evil.example',
    ];
    for (const path of paths) {
      const res = await comeBack(env, { path, cookie: back.cookie });
      const location = new URL(res.headers.get('location') ?? '');
      expect(location.origin, path).toBe(HERE);
      expect(location.pathname, path).toBe('/');
      expect([...location.searchParams.keys()], path).toStrictEqual(['login']);
      expect(isLoginResult(location.searchParams.get('login')), path).toBe(true);
      expect(location.hash, path).toBe('');
    }
    expect(LOGIN_RESULTS).toContain('signed-in');
  });

  test('ページの移動として来た GET だけを、通す。ほかのページが、裏で送った要求・枠の中・HEAD は、cross-origin（JSON の断り。途中の覚えも、Discord も、共有のデータも、使わない）。POST は、無い', async () => {
    const { sent, env } = watching();
    const back = await returned(ONE, KEY, env);
    const refused: readonly [string, Record<string, string>][] = [
      ['GET', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty', origin: 'https://evil.example' }],
      ['GET', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' }],
      ['GET', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' }],
      ['GET', { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }],
      ['GET', { origin: 'https://evil.example' }],
      ['HEAD', NAVIGATION],
    ];
    for (const [method, headers] of refused) {
      const res = await call(back.path, env, { method, headers: { ...headers, cookie: back.cookie }, redirect: 'manual' });
      expect(res.status, JSON.stringify(headers)).toBe(403);
      expect(await res.text(), JSON.stringify(headers)).toBe(method === 'HEAD' ? '' : '{"error":"cross-origin"}');
      expect(res.headers.get('set-cookie')).toBeNull();
      expect(res.headers.get('location')).toBeNull();
    }
    expect((await call(back.path, env, { method: 'POST', headers: { ...OWN, cookie: back.cookie } })).status).toBe(404);
    expect(sent).toStrictEqual([]);
    expect(discord.calls).toStrictEqual([]);
    // 断られた要求は、やりとりを、使わない（そのあとで、ページの移動として来れば、終わらせられる）。
    expect((await comeBack(env, back)).headers.get('location')).toBe('http://localhost/?login=signed-in');
  });

  test('送り元を言わない GET（前のブラウザ）・本人が開き直した GET も、通す', async () => {
    for (const headers of [{}, { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }, { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }] as Record<string, string>[]) {
      const { env } = watching();
      await db.prepare(`DELETE FROM accounts`).run();
      const res = await comeBack(env, await returned(ONE, KEY, env), headers);
      expect(res.headers.get('location'), JSON.stringify(headers)).toBe('http://localhost/?login=signed-in');
    }
  });

  test('止める切り替え：全部を止めている・login を止めている・読めない値、のときは、断りの JSON（503。画面へ、移さない。やりとりを、使わない）', async () => {
    const { env } = watching();
    const back = await returned(ONE, KEY, env);
    for (const [HALT, error] of [
      ['all', 'maintenance'],
      ['nope', 'maintenance'],
      ['login', 'feature-stopped'],
      ['site login', 'feature-stopped'],
    ] as const) {
      const { sent, points, env: halted } = watching({ HALT });
      const res = await comeBack(halted, back);
      expect(res.status, HALT).toBe(503);
      expect(await res.json(), HALT).toStrictEqual({ error });
      expect(res.headers.get('location'), HALT).toBeNull();
      expect(res.headers.get('set-cookie'), HALT).toBeNull();
      expect(sent, HALT).toStrictEqual([]);
      expect(points, HALT).toStrictEqual([{ indexes: ['login'], blobs: ['halted', '503'], doubles: [0] }]);
    }
    expect(discord.calls).toStrictEqual([]);
    expect((await comeBack(env, back)).headers.get('location')).toBe('http://localhost/?login=signed-in');
  });

  test('サイトを止めているあいだ（site）：前からアカウントのある人は、ログインできる。初めての人は、鍵を出していても、?login=maintenance（アカウントを、作らない）', async () => {
    await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-old', ?, 1, 2)`).bind(TWO.id).run();
    const { sent, env } = watching({ HALT: 'site' });
    const old = await comeBack(env, await returned(TWO, undefined, env));
    expect(old.headers.get('location')).toBe('http://localhost/?login=signed-in');
    // 止めたまま、ログインの今も、読める。
    const session = await call('/api/session', env, { headers: { cookie: pairOf(old.headers.getSetCookie()[1] ?? '') } });
    expect(await session.json()).toStrictEqual({ id: 'acc-old', admitted: true, suspended: false, withdrawing: null, name: null, admin: false });
    sent.length = 0;
    const fresh = await comeBack(env, await returned(ONE, KEY, env));
    expect(fresh.status).toBe(302);
    expect(fresh.headers.get('location')).toBe('http://localhost/?login=maintenance');
    expect(fresh.headers.getSetCookie()).toStrictEqual([CLEARED_FLOW_COOKIE]);
    expect(writes(sent)).toStrictEqual([]);
    expect((await accounts()).map((row) => row.id)).toStrictEqual(['acc-old']);
  });

  test('ボタンでサイトを止めているあいだ・止めているかが分からないとき（落ちる・返らない）も、同じ：前からの人は、入れる。初めての人のアカウントは、作らない（設定の番号の管理者のほかは）。機能だけを止めているなら、作る', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-old', ?, 1, 2)`).bind(TWO.id).run();
    const at = async (who: Parameters<typeof returned>[0], key: string | undefined, answer: FakeStops['answer'], rest: Bindings = {}) => {
      const env = { ...watching().env, ...rest };
      const back = await returned(who, key, env);
      return (await comeBack({ ...env, DB: stoppedDb(db, { answer }).DB }, back)).headers.get('location');
    };
    for (const answer of [['site'], ['nope'], 'fails', 'hangs'] as const) {
      expect(await at(TWO, undefined, answer), String(answer)).toBe('http://localhost/?login=signed-in');
      expect(await at(ONE, KEY, answer), String(answer)).toBe('http://localhost/?login=maintenance');
      expect((await accounts()).map((row) => row.id), String(answer)).toStrictEqual(['acc-old']);
      expect(await at(ONE, KEY, answer, { ADMIN_DISCORD_ID: ONE.id, ADMIN_PASSKEYS: FAKE_PASSKEYS }), String(answer)).toBe('http://localhost/?login=signed-in');
      await db.prepare(`DELETE FROM accounts WHERE id <> 'acc-old'`).run();
    }
    expect(await at(ONE, KEY, ['records', 'sync'])).toBe('http://localhost/?login=signed-in');
    expect(await accounts()).toHaveLength(2);
  }, 20_000);

  test('ログインの秘密を、渡していないとき（wrangler.jsonc に書いた縛りだけ）：始める道は、failed。鍵を見る道は、false。戻りの道は、?login=expired（Discord に、つながない）', async () => {
    const bound: Bindings = { DB: workerEnv.DB, USAGE: workerEnv.USAGE };
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await post('/api/login/discord', bound, {})).status).toBe(500);
    expect(await (await post('/api/login/key', bound, { key: KEY })).json()).toStrictEqual({ opens: false });
    const res = await comeBack(bound, { path: '/api/login/discord/callback?code=x&state=y', cookie: null });
    expect(res.headers.get('location')).toBe('http://localhost/?login=expired');
    expect(discord.calls).toStrictEqual([]);
  });

  test('ログインしている人が、ほかの人として、ログインし直すと、新しいログインのクッキーが付く（前のログインは、共有のデータに残る）', async () => {
    const { env } = watching();
    await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-old', ?, 1, 2)`).bind(TWO.id).run();
    const old = await startSession(db, 'acc-old', EPOCH, Date.now());
    const back = await returned(ONE, KEY, env);
    const res = await comeBack(env, { path: back.path, cookie: `${back.cookie}; ${SESSION_COOKIE}=${old}` });
    expect(res.headers.get('location')).toBe('http://localhost/?login=signed-in');
    const session = await call('/api/session', env, { headers: { cookie: pairOf(res.headers.getSetCookie()[1] ?? '') } });
    expect(((await session.json()) as { id: string }).id).not.toBe('acc-old');
    expect(await sessions()).toHaveLength(2);
  });
});
