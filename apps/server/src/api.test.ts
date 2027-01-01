import { API_FEATURES, type ApiFeature, readReply } from '@eliterundb/api-contract';
import { createExecutionContext } from 'cloudflare:test';
import { env as workerEnv, exports } from 'cloudflare:workers';
import { Hono } from 'hono';
import { hc, type InferResponseType } from 'hono/client';
import { afterEach, beforeAll, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { api, type Bindings } from './api.ts';
import { entry, entryOf, passedEntry } from './entry.ts';
import { QUIET, stoppedDb } from './fake-stops.ts';
import type { Halt } from './halt.ts';
import { API_HEADERS, withApiHeaders } from './headers.ts';
import entrypoint from './index.ts';
import { CLEARED_COOKIE, SESSION_COOKIE, startSession } from './login/session.ts';
import { MIGRATIONS, shared, type SharedDb } from './shared/db.ts';
import { STOPS_WAIT_MS } from './stops.ts';
import { NO_ROUTE, USAGE_RESULTS } from './usage.ts';

// 試験の実行環境が動かしている Worker（wrangler.jsonc の main）。受け取る縛りは、wrangler.jsonc のものと、手元の秘密の
// ファイル（wrangler.jsonc の隣の `.dev.vars`。無ければ `.env`）のもの。手元の値で、試験の結果が変わらないように、
// ここから呼ぶ試験は、手元の値で変わらない所だけを見る（DK-0016）。
const running = exports.default;

/** wrangler.jsonc に書いた縛りだけ（共有のデータと、数える先）。手元の秘密のファイルの値は、入れない。 */
const BOUND: Bindings = { DB: workerEnv.DB, USAGE: workerEnv.USAGE };

/** Worker の入口（index.ts）を、Workers の実行環境の中で、wrangler.jsonc に書いた縛りだけを渡して呼ぶ。 */
const worker = {
  fetch: (url: string, init?: RequestInit) => entrypoint.fetch(new Request(url, init) as Parameters<typeof entrypoint.fetch>[0], BOUND, createExecutionContext()),
};

/** 止める切り替えが、無いときの `halt`。 */
const NO_HALT = { all: false, site: false, later: false, features: [], readable: true };

/** 止めている物も、知らせも、無いときの、`/api/health` の2つの欄（DK-0159・DK-0160）。 */
const QUIET_SITE = { stopped: { all: false, site: false, features: [] }, notices: [] };

/** 共有のデータが読めない（縛りが無い）ときの、2つの欄。`stopped` は、`HALT` が全部を止めていれば、それだけで決まる。 */
const UNKNOWN_SITE = { stopped: null, notices: null };

/** Discord のアプリの番号・秘密が、無いときの `login.discord`。 */
const NO_DISCORD = { id: 'missing', secret: 'missing' };

/** 管理者の設定（Discord の番号・パスキー）が、無いときの `login.admin`。 */
const NO_ADMIN = { id: 'missing', passkeys: 'missing' };

/** ログインの秘密（ログインの代・入口の鍵・Discord のアプリ・管理者の設定）が、無いときの `login`。 */
const NO_LOGIN = { epoch: { state: 'missing', value: null }, gate: { state: 'missing' }, discord: NO_DISCORD, admin: NO_ADMIN };

// この試験から、外へ、要求を出さない（Discord でのログインの道も、歩く。Discord の答えを作って当てる試験は、api-login.test.ts）。
beforeEach(() => {
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.reject(new Error('the tests do not reach the network')));
});

afterEach(() => {
  vi.restoreAllMocks();
});

test('動いていることが分かる口は、決まった値を JSON で返す', async () => {
  const res = await worker.fetch('http://localhost/api/health');
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toMatch(/^application\/json/);
  // 載せた版の番号と、止める切り替えと、ログインの秘密を、渡していないとき。
  expect(await res.json()).toStrictEqual({ status: 'ok', commit: null, halt: NO_HALT, ...QUIET_SITE, login: NO_LOGIN });
});

test('試験の実行環境が動かしている Worker（wrangler.jsonc の main）も、同じ入口に届く（手元の値で変わらない所だけを、見る）', async () => {
  // 動いていることが分かる口は、止める切り替えが何でも、答える。答えの欄の名前と、無い道の断りは、渡された値によらない。
  const res = await running.fetch('http://localhost/api/health');
  expect(res.status).toBe(200);
  expectApiHeaders(res, 'health');
  const body: unknown = await res.json();
  expect(body).toMatchObject({ status: 'ok' });
  expect(Object.keys(body as object).sort()).toStrictEqual(['commit', 'halt', 'login', 'notices', 'status', 'stopped']);
  const none = await running.fetch('http://localhost/api/nope');
  expect(none.status).toBe(404);
  expect(await none.json()).toStrictEqual({ error: 'not-found' });
  expectApiHeaders(none, 'nope');
});

test('載せた版の番号は、渡された 40桁の番号のときだけ返す', async () => {
  const sha = '0123456789abcdef0123456789abcdef01234567';
  const ask = async (env: { COMMIT?: string }) => (await api.fetch(new Request('http://localhost/api/health'), { ...QUIET, ...env })).json();
  expect(await ask({ COMMIT: sha })).toStrictEqual({ status: 'ok', commit: sha, halt: NO_HALT, ...QUIET_SITE, login: NO_LOGIN });
  for (const bad of ['', 'main', sha.slice(1), `${sha}0`, sha.toUpperCase(), '<script>']) {
    expect(await ask({ COMMIT: bad }), bad).toStrictEqual({ status: 'ok', commit: null, halt: NO_HALT, ...QUIET_SITE, login: NO_LOGIN });
  }
  expect(await ask({})).toStrictEqual({ status: 'ok', commit: null, halt: NO_HALT, ...QUIET_SITE, login: NO_LOGIN });
});

test('API の下の無い道は、Worker が 404 を返す（画面の HTML を返さない）', async () => {
  for (const path of ['/api/nope', '/api/health/extra', '/api']) {
    const res = await worker.fetch(`http://localhost${path}`);
    expect(res.status, path).toBe(404);
    expect(res.headers.get('content-type') ?? '', path).not.toMatch(/text\/html/);
  }
});

test('動いていることが分かる口は、POST を受けない。HEAD には、GET と同じに答える', async () => {
  const post = await worker.fetch('http://localhost/api/health', { method: 'POST' });
  expect(post.status).toBe(404);
  // Hono は、GET の道に HEAD も答える（中身は返さない）。
  const head = await worker.fetch('http://localhost/api/health', { method: 'HEAD' });
  expect(head.status).toBe(200);
  expect(await head.text()).toBe('');
});

test('Worker が返す応答の全部に、決めたヘッダーが付く（答えた道・無い道・受けない方法）', async () => {
  // 決めた中身（変えるときは、DK-0034 と一緒に）。
  expect(API_HEADERS).toEqual({
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Strict-Transport-Security': 'max-age=31536000',
  });
  const asks: [string, RequestInit?][] = [['/api/health'], ['/api/health', { method: 'HEAD' }], ['/api/health', { method: 'POST' }], ['/api/nope'], ['/api'], ['/api/health/extra']];
  for (const [path, init] of asks) {
    const res = await worker.fetch(`http://localhost${path}`, init);
    for (const [name, value] of Object.entries(API_HEADERS)) expect(res.headers.get(name), `${init?.method ?? 'GET'} ${path} ${name}`).toBe(value);
    // API の答えは、途中で覚えさせない。
    expect(res.headers.get('cache-control'), path).toBe('no-store');
  }
});

test('ヘッダーの付け方：道が決めた覚えさせ方は残す。決めたヘッダーは、道が別の値を付けていても、決めた値にする。元の応答は書き換えない', async () => {
  const original = new Response('x', { status: 418, headers: { 'cache-control': 'private, max-age=60', 'x-frame-options': 'SAMEORIGIN', 'content-type': 'text/plain' } });
  const out = withApiHeaders(original);
  expect(out.status).toBe(418);
  expect(await out.text()).toBe('x');
  expect(out.headers.get('cache-control')).toBe('private, max-age=60');
  expect(out.headers.get('x-frame-options')).toBe('DENY');
  expect(out.headers.get('content-type')).toBe('text/plain');
  expect(original.headers.get('x-frame-options')).toBe('SAMEORIGIN');
  expect(original.headers.get('x-robots-tag')).toBeNull();
});

// --- 共通の作り（DK-0064） ---

type RouteList = { readonly routes: readonly { readonly method: string; readonly path: string; readonly handler: unknown }[] };

/**
 * 道を、方法と道でまとめ、最初の関数が入口（`entry`）でないもの・名乗った機能が一覧に無いものを返す。
 * 方法を問わない道（`use`・`all`。方法は ALL）も、同じに見る。
 */
function routesWithoutEntry(app: RouteList): string[] {
  const first = new Map<string, unknown>();
  for (const route of app.routes) {
    const key = `${route.method} ${route.path}`;
    if (!first.has(key)) first.set(key, route.handler);
  }
  const features: readonly string[] = API_FEATURES;
  return [...first].filter(([, handler]) => !features.includes(entryOf(handler)?.feature ?? '')).map(([key]) => key);
}

describe('全部の道が、最初に入口を通る', () => {
  test('API の道は、どれも、最初の関数が入口で、名乗った機能が一覧にある', () => {
    const keys = api.routes.map((route) => `${route.method} ${route.path}`);
    // 見る道が、ある（見方が、空振りしていない）。
    expect(keys).toContain('GET /api/health');
    expect(routesWithoutEntry(api)).toEqual([]);
  });

  test('同じ見方が、入口の無い道・入口が最初でない道・一覧に無い機能・方法を問わない道を見つける', () => {
    const pass = async (_c: unknown, next: () => Promise<void>) => next();
    const fake = new Hono()
      .basePath('/api')
      .get('/ok', entry({ feature: 'health', who: 'anyone' }), (c) => c.json({}))
      .get('/plain', (c) => c.json({}))
      .post('/late', pass, entry({ feature: 'health', who: 'anyone' }), (c) => c.json({}))
      .get('/unlisted', entry({ feature: 'nope' as ApiFeature, who: 'anyone' }), (c) => c.json({}))
      .use('/admin/*', pass)
      .all('/any', entry({ feature: 'health', who: 'anyone' }), (c) => c.json({}))
      .all('/bare', (c) => c.json({}));
    expect(routesWithoutEntry(fake)).toEqual(['GET /api/plain', 'POST /api/late', 'GET /api/unlisted', 'ALL /api/admin/*', 'ALL /api/bare']);
  });
});

/** 決めたヘッダーが、全部付いているか。 */
function expectApiHeaders(res: Response, name: string) {
  for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), `${name} ${header}`).toBe(value);
  expect(res.headers.get('cache-control'), name).toBe('no-store');
}

test('無い道・受けない方法は、404 と not-found（JSON）', async () => {
  const asks: [string, string][] = [
    ['GET', '/api/nope'],
    ['GET', '/api'],
    ['GET', '/api/'],
    ['GET', '/api/health/extra'],
    ['GET', '/api/Health'],
    ['POST', '/api/health'],
    ['PUT', '/api/health'],
    ['PATCH', '/api/health'],
    ['DELETE', '/api/health'],
    ['OPTIONS', '/api/health'],
  ];
  for (const [method, path] of asks) {
    const res = await worker.fetch(`http://localhost${path}`, { method });
    const name = `${method} ${path}`;
    expect(res.status, name).toBe(404);
    expect(res.headers.get('content-type'), name).toMatch(/^application\/json/);
    expect(await res.json(), name).toStrictEqual({ error: 'not-found' });
    expectApiHeaders(res, name);
  }
});

describe('/api/health の送り元', () => {
  test('ほかの出どころからの GET は、cross-origin で断る', async () => {
    for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { origin: 'https://evil.example' }, { origin: 'null' }] as Record<string, string>[]) {
      const res = await worker.fetch('http://localhost/api/health', { headers });
      const name = JSON.stringify(headers);
      expect(res.status, name).toBe(403);
      expect(await res.json(), name).toStrictEqual({ error: 'cross-origin' });
      expectApiHeaders(res, name);
    }
  });

  test('本人がアドレスを開いた GET（none）と、送り元を言わない GET（載せたあとの確かめ）は、通す', async () => {
    for (const headers of [{ 'sec-fetch-site': 'none' }, {}, { 'sec-fetch-site': 'same-origin' }, { origin: 'http://localhost', 'sec-fetch-site': 'same-origin' }] as Record<string, string>[]) {
      const res = await worker.fetch('http://localhost/api/health', { headers });
      expect(res.status, JSON.stringify(headers)).toBe(200);
      expect(await res.json()).toStrictEqual({ status: 'ok', commit: null, halt: NO_HALT, ...QUIET_SITE, login: NO_LOGIN });
    }
  });
});

describe('落ちたとき', () => {
  /** 載せた版の番号を読むと、投げる値（道の中で落ちるようにする。道は足さない）。 */
  const failingEnv = (thrown: unknown): Bindings =>
    Object.defineProperty({}, 'COMMIT', {
      get() {
        throw thrown;
      },
    });
  const FRAME = /^[^\s()]+:\d+:\d+$/;
  const MESSAGE = 'user-value-9f3c';
  const call = (env: Bindings) => entrypoint.fetch(new Request('http://localhost/api/health') as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());

  test('道の中で落ちたら、500 と failed。メッセージは、答えにも記録にも出さない。記録には、種類の名前と位置', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await api.fetch(new Request('http://localhost/api/health'), failingEnv(new TypeError(MESSAGE)));
    expect(res.status).toBe(500);
    expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    expect(await res.text()).toBe('{"error":"failed"}');
    expect(error).toHaveBeenCalledTimes(1);
    const [head, name, ...frames] = error.mock.calls[0] ?? [];
    expect([head, name]).toStrictEqual(['api failed', 'TypeError']);
    expect(frames.length).toBeGreaterThan(0);
    for (const frame of frames) expect(frame).toMatch(FRAME);
    expect(JSON.stringify(error.mock.calls)).not.toContain(MESSAGE);
  });

  test('Worker の入口からも、道の中で落ちたら、500 と failed と、決めたヘッダー', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await call(failingEnv(new Error(MESSAGE)));
    expect(res.status).toBe(500);
    expect(await res.json()).toStrictEqual({ error: 'failed' });
    expectApiHeaders(res, '500');
  });

  test('振り分けの外へ投げられたら（Error でない値は、振り分けの受け止めを通らない）、入口が、500 と failed と、決めたヘッダー', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // 確かめの前提：振り分けは、Error でない値を、受け止めずに投げ返す。
    await expect(api.fetch(new Request('http://localhost/api/health'), failingEnv(MESSAGE))).rejects.toBe(MESSAGE);
    error.mockClear();
    const res = await call(failingEnv(MESSAGE));
    expect(res.status).toBe(500);
    expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    expect(await res.text()).toBe('{"error":"failed"}');
    expectApiHeaders(res, '500');
    expect(error.mock.calls).toStrictEqual([['api failed', 'string']]);
  });

  test('振り分けそのものが投げても、入口が、500 と failed と、決めたヘッダー', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const fail of [
      () => {
        throw new Error(MESSAGE);
      },
      () => Promise.reject(new Error(MESSAGE)),
    ]) {
      error.mockClear();
      vi.spyOn(api, 'fetch').mockImplementation(fail);
      const res = await call({});
      expect(res.status).toBe(500);
      expect(await res.json()).toStrictEqual({ error: 'failed' });
      expectApiHeaders(res, '500');
      expect(error).toHaveBeenCalledTimes(1);
      expect(error.mock.calls[0]?.slice(0, 2)).toStrictEqual(['api failed', 'Error']);
      expect(JSON.stringify(error.mock.calls)).not.toContain(MESSAGE);
    }
  });
});

describe('止める切り替え（DK-0065）', () => {
  const SHA = '0123456789abcdef0123456789abcdef01234567';
  /** Worker の入口（index.ts）を、渡す値を決めて呼ぶ。 */
  const call = (path: string, env: Bindings, init: RequestInit = {}) => entrypoint.fetch(new Request(`http://localhost${path}`, init) as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
  // 切り替えの値 → /api/health の答えの halt（決めたことから、ここで書き起こす）。
  const READ: readonly [string | undefined, Halt][] = [
    [undefined, NO_HALT],
    ['', NO_HALT],
    ['off', NO_HALT],
    ['all', { all: true, site: false, later: false, features: [], readable: true }],
    ['site', { all: false, site: true, later: false, features: [], readable: true }],
    ['later', { all: false, site: false, later: true, features: [], readable: true }],
    ['Later、health', { all: false, site: false, later: true, features: ['health'], readable: true }],
    ['health', { all: false, site: false, later: false, features: ['health'], readable: true }],
    ['ALL, site\nhealth', { all: true, site: true, later: false, features: ['health'], readable: true }],
    ['nope', { all: true, site: false, later: false, features: [], readable: false }],
    ['off all', { all: true, site: false, later: false, features: [], readable: false }],
  ];
  const envOf = (halt: string | undefined, rest: Bindings = {}): Bindings => (halt === undefined ? rest : { ...rest, HALT: halt });

  test('/api/health は、切り替えが何でも、200 と status: ok。halt に、読んだ切り替え（値そのものは出さない）。stopped にも、同じ止めが入る', async () => {
    for (const [halt, read] of READ) {
      const res = await api.fetch(new Request('http://localhost/api/health'), envOf(halt, { ...QUIET }));
      const name = JSON.stringify(halt);
      expect(res.status, name).toBe(200);
      expect(res.headers.get('content-type'), name).toMatch(/^application\/json/);
      expect(await res.json(), name).toStrictEqual({ status: 'ok', commit: null, halt: read, stopped: { all: read.all, site: read.site, features: read.features }, notices: [], login: NO_LOGIN });
    }
  });

  test('読めない値の、もとの文字は、答えに出ない', async () => {
    const MARK = 'secret-7c1f';
    for (const halt of [MARK, `all ${MARK}`, `off,${MARK}`, `site\n${MARK}\n`]) {
      const res = await call('/api/health', { HALT: halt });
      expect(res.status, halt).toBe(200);
      const text = await res.text();
      expect(text, halt).not.toContain(MARK);
      expect(text, halt).not.toContain('7c1f');
      expect(JSON.parse(text).halt, halt).toStrictEqual({ all: true, site: false, later: false, features: [], readable: false });
    }
  });

  test('載せたあとの確かめ（tools/deploy/smoke.mjs）が見る所は、止めていても、そのまま（200・status・commit・検索に載せない印）', async () => {
    for (const [halt] of READ) {
      for (const headers of [{}, { 'sec-fetch-site': 'none' }] as Record<string, string>[]) {
        const res = await call('/api/health', envOf(halt, { COMMIT: SHA }), { headers });
        const name = `${JSON.stringify(halt)} ${JSON.stringify(headers)}`;
        expect(res.status, name).toBe(200);
        const body: { status?: unknown; commit?: unknown } = await res.json();
        expect(body.status, name).toBe('ok');
        expect(body.commit, name).toBe(SHA);
        expect((res.headers.get('x-robots-tag') ?? '').split(',').map((v) => v.trim().toLowerCase()), name).toContain('noindex');
        expectApiHeaders(res, name);
      }
    }
  });

  test('/api/health は、止めていても、ほかの出どころからは cross-origin', async () => {
    for (const [halt] of READ) {
      for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { origin: 'https://evil.example' }] as Record<string, string>[]) {
        const res = await call('/api/health', envOf(halt), { headers });
        const name = `${JSON.stringify(halt)} ${JSON.stringify(headers)}`;
        expect(res.status, name).toBe(403);
        expect(await res.json(), name).toStrictEqual({ error: 'cross-origin' });
        expectApiHeaders(res, name);
      }
    }
  });

  test('無い道は、止めていても、not-found', async () => {
    for (const halt of ['all', 'site', 'health', 'nope']) {
      for (const [method, path] of [
        ['GET', '/api/nope'],
        ['GET', '/api'],
        ['POST', '/api/health'],
      ] as const) {
        const res = await call(path, { HALT: halt }, { method });
        const name = `${halt} ${method} ${path}`;
        expect(res.status, name).toBe(404);
        expect(await res.json(), name).toStrictEqual({ error: 'not-found' });
        expectApiHeaders(res, name);
      }
    }
  });

  test('Worker の入口を通した、止めたときの断りにも、決めたヘッダーが付く', async () => {
    // 今の API には、止まる道が無い（/api/health は、止めても答える）。振り分けを、止まる道のある振り分けに差し替える。
    const halting = new Hono<{ Bindings: Bindings }>()
      .basePath('/api')
      .get('/plain', entry({ feature: 'health', who: 'anyone' }), (c) => c.json({ ran: true }))
      .get('/maintenance', entry({ feature: 'health', who: 'anyone', open: 'maintenance' }), (c) => c.json({ ran: true }));
    vi.spyOn(api, 'fetch').mockImplementation((request, env) => halting.fetch(request, env));
    const cases: [string, string, Record<string, string>, string][] = [
      ['/api/plain', 'all', {}, 'maintenance'],
      ['/api/plain', 'site', {}, 'maintenance'],
      ['/api/plain', 'nope', {}, 'maintenance'],
      ['/api/plain', 'health', {}, 'feature-stopped'],
      ['/api/maintenance', 'health', {}, 'feature-stopped'],
      ['/api/plain', 'all', { 'sec-fetch-site': 'cross-site' }, 'maintenance'],
    ];
    for (const [path, halt, headers, code] of cases) {
      const res = await call(path, { HALT: halt }, { headers });
      const name = `${halt} ${path} ${JSON.stringify(headers)}`;
      expect(res.status, name).toBe(503);
      expect(res.headers.get('content-type'), name).toMatch(/^application\/json/);
      expect(await res.json(), name).toStrictEqual({ error: code });
      expectApiHeaders(res, name);
    }
    // 差し替えが、空振りしていない（止めなければ、道が答える）。
    expect(await (await call('/api/plain', { ...QUIET })).json()).toStrictEqual({ ran: true });
  });

  test('止めても答える道（open を名乗る道）は、GET /api/health・GET /api/pictures の always と、maintenance の74（共有のデータの口・ログインの今・ログアウト・Discord でのログインを始める道と、戻りの道・管理の道の全部）だけ（足したら、ここで見える）', () => {
    const declared = api.routes.flatMap((route) => {
      const found = entryOf(route.handler);
      return found === undefined ? [] : [{ route: `${route.method} ${route.path}`, open: found.open }];
    });
    // 見る道が、ある（見方が、空振りしていない）。
    expect(declared.map((d) => d.route)).toContain('GET /api/health');
    expect(declared.filter((d) => d.open !== undefined).map((d) => `${d.route} ${String(d.open)}`)).toStrictEqual([
      'GET /api/health always',
      'GET /api/health/data maintenance',
      'GET /api/session maintenance',
      'POST /api/session/sign-out maintenance',
      // 画像と地図を出してよいかを聞く道（DK-0106・DK-0115）。止めたことを、画面に伝えるための道なので、止まらない。
      'GET /api/pictures always',
      'POST /api/login/discord maintenance',
      'GET /api/login/discord/callback maintenance',
      // 管理の道（DK-0072・DK-0073）は、どれも、サイトを止めていても、答える（MOD-DEC-0014）。
      'POST /api/admin/passkey/challenge maintenance',
      'POST /api/admin/passkey/verify maintenance',
      'POST /api/admin/leave maintenance',
      'GET /api/admin/applications maintenance',
      'POST /api/admin/applications/grant maintenance',
      'POST /api/admin/applications/refuse maintenance',
      'GET /api/admin/members maintenance',
      'POST /api/admin/members/revoke maintenance',
      'GET /api/admin/invitations maintenance',
      'POST /api/admin/invitations/add maintenance',
      'POST /api/admin/invitations/remove maintenance',
      'GET /api/admin/suspensions maintenance',
      'POST /api/admin/suspensions/add maintenance',
      'POST /api/admin/suspensions/remove maintenance',
      'POST /api/admin/accounts/sign-out maintenance',
      // 退会の予約の一覧と、取り消し（DK-0082）も、同じ。本人の、退会の道は、名乗らない（止めているあいだは、消さずに、ずらす）。
      'GET /api/admin/withdrawals maintenance',
      'POST /api/admin/withdrawals/cancel maintenance',
      'GET /api/admin/catalog maintenance',
      'POST /api/admin/catalog/approve maintenance',
      'POST /api/admin/catalog/decline maintenance',
      'POST /api/admin/catalog/withdraw maintenance',
      'POST /api/admin/catalog/cost maintenance',
      'GET /api/admin/catalog/picture maintenance',
      'POST /api/admin/catalog/check maintenance',
      // 地図の敵の種類の分類を決める道（DK-0116）も、同じ。
      'GET /api/admin/map/kinds maintenance',
      'POST /api/admin/map/kinds maintenance',
      // 公開する記録と申請の、管理の道（DK-0135）も、同じ。
      'GET /api/admin/records/waiting maintenance',
      'GET /api/admin/records/one maintenance',
      'POST /api/admin/records/approve maintenance',
      'POST /api/admin/records/decline maintenance',
      'POST /api/admin/records/amend maintenance',
      'POST /api/admin/records/fix maintenance',
      'POST /api/admin/records/hide maintenance',
      'POST /api/admin/records/show maintenance',
      'POST /api/admin/records/erase maintenance',
      'POST /api/admin/records/place maintenance',
      // speedrun.com の走りを見て、載せる道（DK-0163）も、同じ。
      'POST /api/admin/src/next maintenance',
      'POST /api/admin/src/take maintenance',
      'POST /api/admin/src/look maintenance',
      'POST /api/admin/src/place maintenance',
      // speedrun.com の走者を、アカウントに結び付ける・外す道（DK-0166）も、同じ。
      'GET /api/admin/src/runners maintenance',
      'POST /api/admin/src/runners/link maintenance',
      'POST /api/admin/src/runners/part maintenance',
      'GET /api/admin/seats maintenance',
      'POST /api/admin/seats/erase maintenance',
      // アカウントの Discord の番号を付け替える道（DK-0155）も、同じ。
      'GET /api/admin/numbers/detached maintenance',
      'POST /api/admin/numbers/detach maintenance',
      'POST /api/admin/numbers/attach maintenance',
      'GET /api/admin/records/daily maintenance',
      'POST /api/admin/records/daily maintenance',
      'GET /api/admin/runners/hidden maintenance',
      'GET /api/admin/runners/records maintenance',
      'POST /api/admin/runners/hide maintenance',
      'POST /api/admin/runners/name maintenance',
      // サイトと機能を止める・戻す道と、知らせの道（DK-0159・DK-0160）も、同じ。
      'GET /api/admin/site maintenance',
      'POST /api/admin/site/stop maintenance',
      'POST /api/admin/site/resume maintenance',
      'POST /api/admin/site/notice maintenance',
      'GET /api/admin/log maintenance',
      // 共有のデータを、前の時点に戻す道（DK-0083・DK-0091・DK-0092）。支度・当て直す・写しから戻すのは、サイトを止めているあいだだけ、使える。
      'POST /api/admin/recovery/look maintenance',
      'POST /api/admin/recovery/prepare maintenance',
      'POST /api/admin/recovery/apply maintenance',
      'POST /api/admin/recovery/restore maintenance',
      'POST /api/admin/recovery/take maintenance',
      // 相手の、つないだ端末と、写しを消す予約を扱う道（DK-0080）も、同じ。
      'POST /api/admin/sync/devices maintenance',
      'POST /api/admin/sync/devices/unlink maintenance',
      'POST /api/admin/sync/copy/erase maintenance',
      'POST /api/admin/sync/copy/keep maintenance',
      // 相手の同期を、止める・戻す道（DK-0081）も、同じ。
      'POST /api/admin/sync/hold maintenance',
      'POST /api/admin/sync/release maintenance',
      // 相手の写しの様子を見る・前の時点に戻す道（DK-0094）も、同じ。
      'POST /api/admin/sync/copy/look maintenance',
      'POST /api/admin/sync/copy/restore maintenance',
    ]);
    // あとでよい、と名乗る道（later。DK-0067）は、ゲームの表だけ（画面は、覚えている表で動く。DK-0099。足したら、ここで見える。残す機能の道が、誤って名乗らないように）。
    expect(api.routes.filter((route) => entryOf(route.handler)?.later === true).map((route) => `${route.method} ${route.path}`)).toStrictEqual(['GET /api/catalog']);
  });

  test('道ごとの、通す相手（who。DK-0070・DK-0072）は、決めたとおり（足したら・変えたら、ここで見える）', () => {
    const declared = api.routes.flatMap((route) => {
      const found = entryOf(route.handler);
      return found === undefined ? [] : [`${route.method} ${route.path} ${found.who}`];
    });
    expect(declared).toStrictEqual([
      'GET /api/health anyone',
      'GET /api/health/data anyone',
      'GET /api/session signed-in',
      'POST /api/session/sign-out anyone',
      // 退会の予約を、置く・取り消す（DK-0082）のは、ログインしている人（入室の前でも・止められていても・予約があっても）。
      'POST /api/withdrawal/request signed-in',
      'POST /api/withdrawal/cancel signed-in',
      // 覚えている表の、足りない分（DK-0099）。関所の形が open なら、ログインの前の人にも。
      'GET /api/catalog reader',
      // 画像と地図を出してよいか・承認した分の絵の名前（DK-0105・DK-0106・DK-0115）。どちらも、入室の前でも、置き場所を見れば、分かること。
      'GET /api/pictures anyone',
      'GET /api/pictures/icons anyone',
      // 敵の種類の、追加の分類（DK-0112）。結果は、だれでも読める地図のデータに出る。
      'GET /api/map/kinds anyone',
      'POST /api/login/key anyone',
      'POST /api/login/discord anyone',
      'GET /api/login/discord/callback anyone',
      // パスキーの確かめを、始める・終わらせる・やめる道は、管理者として、ログインしている人（確かめの前でも）。
      'POST /api/admin/passkey/challenge admin-login',
      'POST /api/admin/passkey/verify admin-login',
      'POST /api/admin/leave admin-login',
      // 管理の操作の道は、パスキーの確かめが効いている管理者だけ。
      'GET /api/admin/applications admin',
      'POST /api/admin/applications/grant admin',
      'POST /api/admin/applications/refuse admin',
      'GET /api/admin/members admin',
      'POST /api/admin/members/revoke admin',
      'GET /api/admin/invitations admin',
      'POST /api/admin/invitations/add admin',
      'POST /api/admin/invitations/remove admin',
      'GET /api/admin/suspensions admin',
      'POST /api/admin/suspensions/add admin',
      'POST /api/admin/suspensions/remove admin',
      'POST /api/admin/accounts/sign-out admin',
      // 退会の予約の一覧と、取り消し（DK-0082）。
      'GET /api/admin/withdrawals admin',
      'POST /api/admin/withdrawals/cancel admin',
      'GET /api/admin/catalog admin',
      'POST /api/admin/catalog/approve admin',
      'POST /api/admin/catalog/decline admin',
      'POST /api/admin/catalog/withdraw admin',
      'POST /api/admin/catalog/cost admin',
      'GET /api/admin/catalog/picture admin',
      'POST /api/admin/catalog/check admin',
      // 地図の敵の種類の分類を決める道（DK-0116）も、同じ。
      'GET /api/admin/map/kinds admin',
      'POST /api/admin/map/kinds admin',
      // 公開する記録と申請の、管理の道（DK-0135）。
      'GET /api/admin/records/waiting admin',
      'GET /api/admin/records/one admin',
      'POST /api/admin/records/approve admin',
      'POST /api/admin/records/decline admin',
      'POST /api/admin/records/amend admin',
      'POST /api/admin/records/fix admin',
      'POST /api/admin/records/hide admin',
      'POST /api/admin/records/show admin',
      'POST /api/admin/records/erase admin',
      'POST /api/admin/records/place admin',
      // speedrun.com の走りを見て、載せる道（DK-0163）。
      'POST /api/admin/src/next admin',
      'POST /api/admin/src/take admin',
      'POST /api/admin/src/look admin',
      'POST /api/admin/src/place admin',
      // speedrun.com の走者を、アカウントに結び付ける・外す道（DK-0166）。
      'GET /api/admin/src/runners admin',
      'POST /api/admin/src/runners/link admin',
      'POST /api/admin/src/runners/part admin',
      'GET /api/admin/seats admin',
      'POST /api/admin/seats/erase admin',
      'GET /api/admin/numbers/detached admin',
      'POST /api/admin/numbers/detach admin',
      'POST /api/admin/numbers/attach admin',
      'GET /api/admin/records/daily admin',
      'POST /api/admin/records/daily admin',
      'GET /api/admin/runners/hidden admin',
      'GET /api/admin/runners/records admin',
      'POST /api/admin/runners/hide admin',
      'POST /api/admin/runners/name admin',
      'GET /api/admin/site admin',
      'POST /api/admin/site/stop admin',
      'POST /api/admin/site/resume admin',
      'POST /api/admin/site/notice admin',
      'GET /api/admin/log admin',
      // 共有のデータを、前の時点に戻す道（DK-0083・DK-0091・DK-0092）。写しの中身は、返さない。
      'POST /api/admin/recovery/look admin',
      'POST /api/admin/recovery/prepare admin',
      'POST /api/admin/recovery/apply admin',
      'POST /api/admin/recovery/restore admin',
      'POST /api/admin/recovery/take admin',
      // 相手の、つないだ端末と、写しを消す予約を扱う道（DK-0080）。相手の入れ物に届くのは、管理者として通した道だけ。
      'POST /api/admin/sync/devices admin',
      'POST /api/admin/sync/devices/unlink admin',
      'POST /api/admin/sync/copy/erase admin',
      'POST /api/admin/sync/copy/keep admin',
      // 相手の同期を、止める・戻す道（DK-0081）。本人の道には、無い。
      'POST /api/admin/sync/hold admin',
      'POST /api/admin/sync/release admin',
      'POST /api/admin/sync/copy/look admin',
      'POST /api/admin/sync/copy/restore admin',
      // 同期の受け口（DK-0076）は、関所の中に入った人だけ（その人の入れ物に、届く道）。
      'POST /api/sync member',
      // つないだ端末の一覧・つなぐ・外す（DK-0077）も、同じ（その人の入れ物に、届く道）。
      'GET /api/sync/devices member',
      'POST /api/sync/devices/link member',
      'POST /api/sync/devices/unlink member',
      // サーバーの写しを消す予約を、置く・取り消す（DK-0079）も、同じ。
      'POST /api/sync/copy/erase member',
      'POST /api/sync/copy/keep member',
      // 公開する記録（DK-0126）：出す側は、関所の中に入った人だけ。自分の分を見る・引っ込める側は、ログインした人（入室の前でも・止められていても・予約があっても）。
      'POST /api/records/name member',
      'POST /api/records/send member',
      'POST /api/records/resend member',
      'POST /api/records/fix member',
      'POST /api/records/add member',
      'GET /api/records/own signed-in',
      'GET /api/records/own/one signed-in',
      'POST /api/records/cancel signed-in',
      'POST /api/records/narrow signed-in',
      'POST /api/records/drop signed-in',
      'POST /api/records/return signed-in',
      'GET /api/records/shown reader',
      'GET /api/records/shown/parts reader',
      'GET /api/records/shown/one reader',
    ]);
  });

  test('管理の道（/api/admin/ の下）は、どれも、機能が admin で、相手が、管理の道の相手。ほかの道は、そのどちらでもない', () => {
    let seen = 0;
    for (const route of api.routes) {
      const found = entryOf(route.handler);
      if (found === undefined) continue;
      const name = `${route.method} ${route.path}`;
      const under = route.path.startsWith('/api/admin/');
      expect(found.feature === 'admin', name).toBe(under);
      expect(found.who === 'admin' || found.who === 'admin-login', name).toBe(under);
      if (under) seen++;
    }
    expect(seen).toBe(72);
  });

  test('ほかのサイトから移ってくる、と名乗る道（from。DK-0071）は、Discord からの戻りの道だけ（足したら、ここで見える）', () => {
    const declared = api.routes.flatMap((route) => {
      const found = entryOf(route.handler);
      return found?.from === undefined ? [] : [`${route.method} ${route.path} ${found.from}`];
    });
    expect(declared).toStrictEqual(['GET /api/login/discord/callback navigation']);
  });
});

describe('数える（DK-0066）', () => {
  /** 書かれた1点。 */
  type Point = { indexes: string[]; blobs: string[]; doubles: number[] };
  /** 要求に入れる目印（点に出ないことを見る）。 */
  const MARK = 'mark-71e4';
  /** 決まった時刻を返す時計（待った時間を、0 に決める）。 */
  const stopClock = () => vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
  /** 渡す値に、点をためる数える先を足す（渡す値は、そのまま使う。読むと投げる値を、読まずに済ませる）。 */
  function recording(base: Bindings = {}) {
    const points: Point[] = [];
    base.DB ??= QUIET.DB;
    base.USAGE = {
      writeDataPoint(point) {
        points.push(structuredClone(point));
      },
    };
    return { points, env: base };
  }
  /** 載せた版の番号を読むと、投げる値（道の中で落ちるようにする。道は足さない）。 */
  const failingEnv = (thrown: unknown): Bindings =>
    Object.defineProperty({}, 'COMMIT', {
      get() {
        throw thrown;
      },
    });
  /** Worker の入口（index.ts）を、渡す値を決めて呼ぶ。 */
  const call = (path: string, env: Bindings, init: RequestInit = {}) => entrypoint.fetch(new Request(`http://localhost${path}`, init) as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
  const point = (feature: string, result: string, status: number): Point => ({ indexes: [feature], blobs: [result, String(status)], doubles: [0] });
  const NOT_FOUND = point('_none', 'refused', 404);
  const OWN = { origin: 'http://localhost', 'sec-fetch-site': 'same-origin' };
  const FOREIGN = { 'sec-fetch-site': 'cross-site' };
  // 結果と、状態の番号の組み合わせ（決めたことから、ここで書き起こす）。
  const FITS: Readonly<Record<string, (status: number) => boolean>> = {
    ok: (status) => status >= 100 && status < 400,
    refused: (status) => status >= 400 && status < 500,
    failed: (status) => status >= 500 && status < 600,
    halted: (status) => status === 503,
  };

  test('無い道・受けない方法（POST /api/health など）は、_none・refused・404 で、1点（待った時間は 0）', async () => {
    const asks: [string, string][] = [
      ['GET', '/api/nope'],
      ['HEAD', '/api/nope'],
      ['GET', '/api'],
      ['GET', '/api/'],
      ['GET', '/api/health/extra'],
      ['GET', '/api/Health'],
      ['POST', '/api/health'],
      ['PUT', '/api/health'],
      ['PATCH', '/api/health'],
      ['DELETE', '/api/health'],
      ['OPTIONS', '/api/health'],
    ];
    for (const [method, path] of asks) {
      const { points, env } = recording();
      const request = new Request(`http://localhost${path}`, { method });
      const res = await api.fetch(request, env);
      const name = `${method} ${path}`;
      expect(res.status, name).toBe(404);
      expect(points, name).toStrictEqual([NOT_FOUND]);
      expect(passedEntry(request), name).toBe(false);
    }
  });

  test('無い道は、止めていても・ほかの出どころからでも、_none・refused・404（halted・403 にしない）', async () => {
    for (const halt of ['all', 'site', 'health', 'nope']) {
      for (const headers of [{}, FOREIGN, { origin: 'https://evil.example' }, OWN] as Record<string, string>[]) {
        for (const [method, path] of [
          ['GET', '/api/nope'],
          ['POST', '/api/health'],
        ] as const) {
          const { points, env } = recording({ HALT: halt });
          const res = await api.fetch(new Request(`http://localhost${path}`, { method, headers }), env);
          const name = `${halt} ${method} ${path} ${JSON.stringify(headers)}`;
          expect(res.status, name).toBe(404);
          expect(points, name).toStrictEqual([NOT_FOUND]);
        }
      }
    }
  });

  test('API の道を、全部歩いて、どの道も、要求1つで1点。名前は、その道の入口の名乗り。状態の番号は、答えの番号', async () => {
    // 歩き方は、「全部の道が、最初に入口を通る」と同じ（方法と道でまとめ、最初の関数の名乗りを見る）。
    const first = new Map<string, unknown>();
    for (const route of api.routes) {
      const key = `${route.method} ${route.path}`;
      if (!first.has(key)) first.set(key, route.handler);
    }
    // 見る道が、ある（見方が、空振りしていない）。
    expect([...first.keys()]).toContain('GET /api/health');
    const results = new Set<string>();
    for (const [key, handler] of first) {
      const [method = '', path = ''] = key.split(' ');
      const feature = entryOf(handler)?.feature;
      expect(feature, key).toBeDefined();
      const url = `http://localhost${path.replace(/:[^/]+/g, 'x').replace(/\*/g, 'x')}`;
      const methods = method === 'ALL' ? ['GET', 'POST'] : method === 'GET' ? ['GET', 'HEAD'] : [method];
      for (const m of methods) {
        for (const halt of [undefined, 'all', 'site', 'nope', ...API_FEATURES]) {
          for (const headers of [OWN, {}, FOREIGN] as Record<string, string>[]) {
            const { points, env } = recording(halt === undefined ? {} : { HALT: halt });
            const request = new Request(url, { method: m, headers });
            const res = await api.fetch(request, env);
            const name = `${m} ${path} HALT=${String(halt)} ${JSON.stringify(headers)}`;
            expect(passedEntry(request), name).toBe(true);
            expect(points, name).toHaveLength(1);
            const [only] = points;
            expect(only?.indexes, name).toStrictEqual([feature]);
            expect(only?.blobs[1], name).toBe(String(res.status));
            const result = only?.blobs[0] ?? '';
            expect(FITS[result]?.(res.status), `${name} ${result}`).toBe(true);
            results.add(result);
          }
        }
      }
    }
    // 歩いた中に、答えたものと、断ったものがある。
    expect(results).toContain('ok');
    expect(results).toContain('refused');
  });

  test('Worker の入口（index.ts）を通しても、要求1つで1点（無い道は、無い道の受け止めの1点だけ。道の中で落ちたら、Error でない値でも、入口の1点だけ）', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    stopClock();
    const cases: [string, string, RequestInit, () => Bindings, Point][] = [
      ['答えた', '/api/health', {}, () => ({}), point('health', 'ok', 200)],
      ['HEAD', '/api/health', { method: 'HEAD' }, () => ({}), point('health', 'ok', 200)],
      ['止めても答える道', '/api/health', {}, () => ({ HALT: 'all' }), point('health', 'ok', 200)],
      ['ほかの出どころ', '/api/health', { headers: FOREIGN }, () => ({}), point('health', 'refused', 403)],
      ['無い道', '/api/nope', {}, () => ({}), NOT_FOUND],
      ['受けない方法', '/api/health', { method: 'POST', headers: OWN }, () => ({}), NOT_FOUND],
      ['道の中で、Error が投げられた', '/api/health', {}, () => failingEnv(new Error(MARK)), point('health', 'failed', 500)],
      ['道の中で、Error でない値が投げられた（入口が受ける）', '/api/health', {}, () => failingEnv(MARK), point('health', 'failed', 500)],
    ];
    for (const [name, path, init, base, expected] of cases) {
      const { points, env } = recording(base());
      const res = await call(path, env, init);
      expect(res.status, name).toBe(Number(expected.blobs[1]));
      expect(points, name).toStrictEqual([expected]);
    }
  });

  test('試験の実行環境の Worker にも、数える先（wrangler.jsonc の縛り USAGE）が渡る。Worker の入口からの要求1つで、1点', async () => {
    expect(typeof workerEnv.USAGE.writeDataPoint).toBe('function');
    const write = vi.spyOn(workerEnv.USAGE, 'writeDataPoint');
    stopClock();
    // 試験の実行環境が動かしている Worker を呼ぶ。見る所（状態の番号と、数えた点）は、手元の値で変わらない
    // （動いていることが分かる口は、止める切り替えが何でも、答える。ログインを、読まない）。
    const cases: [string, RequestInit, Point][] = [
      ['/api/health', {}, point('health', 'ok', 200)],
      ['/api/health', { headers: FOREIGN }, point('health', 'refused', 403)],
      ['/api/nope', {}, NOT_FOUND],
      ['/api/health', { method: 'POST' }, NOT_FOUND],
    ];
    for (const [path, init, expected] of cases) {
      write.mockClear();
      const res = await running.fetch(`http://localhost${path}`, init);
      expect(res.status, path).toBe(Number(expected.blobs[1]));
      expect(write.mock.calls, path).toStrictEqual([[expected]]);
    }
  });

  test('振り分けが、道に入る前に投げたら（Error・Error でない値・拒否）、Worker の入口が、_none・failed・500 の1点（待った時間は、時計によらず 0）', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // 読むたびに進む時計。
    let now = 1_800_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 1000));
    const fails: [string, () => never | Promise<never>][] = [
      ['Error を投げた', () => {
        throw new Error(MARK);
      }],
      ['Error でない値を投げた', () => {
        const thrown: unknown = MARK;
        throw thrown;
      }],
      ['Error で拒んだ', () => Promise.reject(new Error(MARK))],
      ['Error でない値で拒んだ', () => Promise.reject(MARK as unknown)],
    ];
    for (const [name, fail] of fails) {
      vi.spyOn(api, 'fetch').mockImplementation(fail);
      for (const path of ['/api/health', '/api/nope']) {
        error.mockClear();
        const { points, env } = recording();
        const request = new Request(`http://localhost${path}`);
        const res = await entrypoint.fetch(request as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
        expect(res.status, name).toBe(500);
        expect(await res.json(), name).toStrictEqual({ error: 'failed' });
        expectApiHeaders(res, name);
        expect(error, name).toHaveBeenCalledTimes(1);
        expect(passedEntry(request), name).toBe(false);
        expect(points, `${name} ${path}`).toStrictEqual([point('_none', 'failed', 500)]);
      }
    }
  });

  test('数える先（USAGE）を読むと投げる値でも、Worker の入口の答えは、数える先が無いときと同じ（投げない）', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    /** 数える先を読むと投げる（Error・Error でない値）。ほかの値は、そのまま。 */
    const unreadable = (thrown: unknown, base: Bindings): Bindings =>
      Object.defineProperty(base, 'USAGE', {
        get() {
          throw thrown;
        },
      });
    const asks: [string, string, RequestInit, () => Bindings][] = [
      ['答えた', '/api/health', {}, () => ({})],
      ['止めても答える道', '/api/health', {}, () => ({ HALT: 'all', COMMIT: '0123456789abcdef0123456789abcdef01234567' })],
      ['ほかの出どころ', '/api/health', { headers: FOREIGN }, () => ({})],
      ['無い道', '/api/nope', {}, () => ({})],
      ['受けない方法', '/api/health', { method: 'POST', headers: OWN }, () => ({ HALT: 'all' })],
      ['道の中で、Error が投げられた', '/api/health', {}, () => failingEnv(new Error(MARK))],
      ['道の中で、Error でない値が投げられた', '/api/health', {}, () => failingEnv(MARK)],
    ];
    const answer = async (res: Response) => JSON.stringify([res.status, [...res.headers], await res.text()]);
    for (const [name, path, init, base] of asks) {
      error.mockClear();
      const expected = await answer(await call(path, base(), init));
      const logged = error.mock.calls.length;
      for (const thrown of [new Error(MARK), MARK]) {
        error.mockClear();
        expect(await answer(await call(path, unreadable(thrown, base()), init)), name).toBe(expected);
        expect(error.mock.calls.length, name).toBe(logged);
      }
    }
    // 振り分けが、道に入る前に投げたときも（Worker の入口が数えるとき）。
    vi.spyOn(api, 'fetch').mockImplementation(() => Promise.reject(new Error(MARK)));
    const res = await call('/api/health', unreadable(new Error(MARK), {}));
    expect(res.status).toBe(500);
    expect(await res.json()).toStrictEqual({ error: 'failed' });
  });

  test('点には、要求の中の字（アドレス・問い合わせの文字・ヘッダー・本文・方法・投げた値）が入らない。点の値は、決めた集まりの中だけ', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const MARKED: Record<string, string> = { 'user-agent': MARK, cookie: `${MARK}=${MARK}`, authorization: `Bearer ${MARK}`, 'cf-connecting-ip': MARK, referer: `http://localhost/${MARK}`, 'x-mark': MARK };
    const asks: [string, RequestInit, () => Bindings][] = [
      [`/api/health?q=${MARK}&${MARK}=1`, { headers: MARKED }, () => ({})],
      [`/api/health?q=${MARK}`, { headers: { ...MARKED, 'sec-fetch-site': 'cross-site' } }, () => ({})],
      [`/api/health`, { headers: { ...MARKED, origin: `https://${MARK}.example` } }, () => ({})],
      [`/api/${MARK}?q=${MARK}`, { headers: MARKED }, () => ({})],
      [`/api/health/${MARK}`, { headers: { ...MARKED, ...OWN } }, () => ({ HALT: 'all' })],
      [`/api/health?q=${MARK}`, { method: 'POST', headers: { ...MARKED, ...OWN, 'content-type': 'application/json' }, body: JSON.stringify({ [MARK]: MARK }) }, () => ({})],
      [`/api/health?q=${MARK}`, { method: 'PROPFIND', headers: MARKED }, () => ({})],
      [`/api/health?q=${MARK}`, { headers: MARKED }, () => ({ HALT: `all ${MARK}` })],
      [`/api/health?q=${MARK}`, { headers: MARKED }, () => failingEnv(new TypeError(MARK))],
      [`/api/health?q=${MARK}`, { headers: MARKED }, () => failingEnv(MARK)],
    ];
    const all: Point[] = [];
    for (const [path, init, base] of asks) {
      const { points, env } = recording(base());
      await call(path, env, init);
      expect(points, path).toHaveLength(1);
      all.push(...points);
    }
    const text = JSON.stringify(all);
    for (const word of [MARK, '71e4', 'localhost', 'example', 'Bearer', 'PROPFIND', 'POST', 'GET']) expect(text, word).not.toContain(word);
    const names: readonly string[] = [...API_FEATURES, NO_ROUTE];
    for (const one of all) {
      const name = JSON.stringify(one);
      expect(Object.keys(one).sort(), name).toStrictEqual(['blobs', 'doubles', 'indexes']);
      expect(one.indexes, name).toHaveLength(1);
      expect(names, name).toContain(one.indexes[0]);
      expect(one.blobs, name).toHaveLength(2);
      expect(USAGE_RESULTS, name).toContain(one.blobs[0]);
      expect(one.blobs[1], name).toMatch(/^[1-5]\d\d$/);
      expect(one.doubles, name).toHaveLength(1);
      expect(Number.isInteger(one.doubles[0]), name).toBe(true);
      expect(one.doubles[0], name).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('共有のデータが読めることが分かる口（/api/health/data。DK-0068）', () => {
  const PATH = '/api/health/data';
  const call = (env: Bindings, init: RequestInit = {}, path = PATH) => entrypoint.fetch(new Request(`http://localhost${path}`, init) as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
  /** 数える先と、D1 に送った文を、書き留める。 */
  const watching = (rest: Bindings = {}) => {
    const points: { indexes: string[]; blobs: string[]; doubles: number[] }[] = [];
    const sent: string[] = [];
    const real: SharedDb = workerEnv.DB;
    const DB: SharedDb = {
      prepare: (sql) => {
        sent.push(sql);
        return real.prepare(sql);
      },
      batch: (statements) => real.batch(statements),
    };
    return { points, sent, env: { USAGE: { writeDataPoint: (point) => void points.push(point) }, DB, ...rest } satisfies Bindings };
  };

  test('Worker の入口から：200 と、表の版。返すのは、status と schema だけ。決めたヘッダーが付く', async () => {
    const res = await worker.fetch(`http://localhost${PATH}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    expect(res.headers.get('x-robots-tag')).toBe(API_HEADERS['X-Robots-Tag']);
    expect(await res.json()).toStrictEqual({ status: 'ok', schema: MIGRATIONS.length });
    // HEAD には、GET と同じに答える（中身は返さない）。POST は、受けない。
    const head = await worker.fetch(`http://localhost${PATH}`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    expect((await worker.fetch(`http://localhost${PATH}`, { method: 'POST' })).status).toBe(404);
  });

  test('呼ぶたびに、D1 へ、版を読みに行く。数えるのは、health・ok・200 の1点', async () => {
    for (let i = 0; i < 2; i++) {
      const { points, sent, env } = watching();
      const res = await call(env);
      expect(res.status).toBe(200);
      expect(sent.filter((sql) => sql.startsWith('SELECT MAX(version)')).length).toBeGreaterThan(0);
      expect(points).toHaveLength(1);
      expect(points[0]?.indexes).toStrictEqual(['health']);
      expect(points[0]?.blobs).toStrictEqual(['ok', '200']);
    }
  });

  test('止める切り替え：サイトを止めていても、答える。all・機能の名前・読めない値では、断る。断るときは、D1 に、何も送らない', async () => {
    const cases: readonly [string, number, unknown][] = [
      ['site', 200, { status: 'ok', schema: MIGRATIONS.length }],
      ['later', 200, { status: 'ok', schema: MIGRATIONS.length }],
      ['all', 503, { error: 'maintenance' }],
      ['site all', 503, { error: 'maintenance' }],
      ['health', 503, { error: 'feature-stopped' }],
      ['site health', 503, { error: 'feature-stopped' }],
      ['nope', 503, { error: 'maintenance' }],
    ];
    for (const [halt, status, body] of cases) {
      const { points, sent, env } = watching({ HALT: halt });
      const res = await call(env);
      expect(res.status, halt).toBe(status);
      expect(await res.json(), halt).toStrictEqual(body);
      if (status !== 200) expect(sent, halt).toStrictEqual([]);
      expect(points.map((p) => p.blobs), halt).toStrictEqual([[status === 200 ? 'ok' : 'halted', String(status)]]);
    }
  });

  test('ほかの出どころからの要求は、cross-origin で断る。D1 に、何も送らない', async () => {
    const { points, sent, env } = watching();
    const res = await call(env, { headers: { origin: 'https://other.example', 'sec-fetch-site': 'cross-site' } });
    expect(res.status).toBe(403);
    expect(await res.json()).toStrictEqual({ error: 'cross-origin' });
    expect(sent).toStrictEqual([]);
    expect(points.map((p) => p.blobs)).toStrictEqual([['refused', '403']]);
  });

  test('共有のデータの縛りが無い・読めないときは、500 と failed（確かめられないときは、通さない）。中身は、答えに出さない', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken: SharedDb = {
      prepare: () => {
        throw new Error('secret detail: D1 is down');
      },
      batch: async () => [],
    };
    const points: { blobs: string[] }[] = [];
    const USAGE = { writeDataPoint: (point: { blobs: string[] }) => void points.push(point) };
    for (const env of [{ USAGE }, { USAGE, DB: broken }] as Bindings[]) {
      points.length = 0;
      const res = await call(env);
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(JSON.parse(text)).toStrictEqual({ error: 'failed' });
      expect(text).not.toMatch(/secret|D1|bound/);
      expect(points.map((p) => p.blobs)).toStrictEqual([['failed', '500']]);
    }
  });

  test('/api/health は、共有のデータの縛りが無くても・読めなくても、200 と status: ok。止めている物と、知らせは、分からない（null）', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const DB: SharedDb = {
      prepare: () => {
        throw new Error('secret detail: D1 is down');
      },
      batch: () => Promise.reject(new Error('secret detail: D1 is down')),
    };
    for (const env of [{}, { DB }] as Bindings[]) {
      const res = await call(env, {}, '/api/health');
      expect(res.status).toBe(200);
      expect(await res.json()).toStrictEqual({ status: 'ok', commit: null, halt: NO_HALT, ...UNKNOWN_SITE, login: NO_LOGIN });
      // HALT が全部を止めていれば、共有のデータが読めなくても、止めている物は、分かる。
      expect(await (await call({ ...env, HALT: 'all' }, {}, '/api/health')).json()).toMatchObject({ stopped: { all: true, site: false, features: [] }, notices: null });
      // site・機能の名前だけでは、ボタンの分が残るので、分からない。
      expect(await (await call({ ...env, HALT: 'site records' }, {}, '/api/health')).json()).toMatchObject({ halt: { site: true, features: ['records'] }, stopped: null });
    }
  });

  test('/api/health は、共有のデータが返らなくても、決めた長さで答える', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const hung: SharedDb = stoppedDb(workerEnv.DB, { answer: 'hangs' }).DB;
    const started = Date.now();
    const res = await call({ DB: hung }, {}, '/api/health');
    expect(await res.json()).toStrictEqual({ status: 'ok', commit: null, halt: NO_HALT, stopped: null, notices: [], login: NO_LOGIN });
    expect(Date.now() - started).toBeLessThan(STOPS_WAIT_MS + 1_500);
  });
});

describe('ログインの秘密の今（/api/health の login。DK-0069・DK-0070・DK-0071・DK-0072）', () => {
  const KEY = 'entrance-key-for-the-tests';
  const ask = async (env: Bindings) => ((await (await api.fetch(new Request('http://localhost/api/health'), { ...QUIET, ...env })).json()) as { login?: unknown }).login;

  test('ログインの代：読めれば、ready と、その値。無ければ、missing。読めなければ、unreadable（値は、出さない）', async () => {
    const cases: readonly [unknown, unknown][] = [
      ['2026-12-19', { state: 'ready', value: '2026-12-19' }],
      [' 2026-12-19-2 ', { state: 'ready', value: '2026-12-19-2' }],
      ['２０２６－１２－１９', { state: 'ready', value: '2026-12-19' }],
      [undefined, { state: 'missing', value: null }],
      ['', { state: 'unreadable', value: null }],
      ['mark-71e4', { state: 'unreadable', value: null }],
      [KEY, { state: 'unreadable', value: null }],
    ];
    for (const [epoch, expected] of cases) {
      expect(await ask({ SESSION_EPOCH: epoch } as Bindings), String(epoch)).toStrictEqual({ epoch: expected, gate: { state: 'missing' }, discord: NO_DISCORD, admin: NO_ADMIN });
    }
  });

  test('入口の鍵：様子だけ（ready・missing・unreadable）。値は、読めても・読めなくても、答えのどこにも、出さない', async () => {
    for (const [key, state] of [
      [KEY, 'ready'],
      [undefined, 'missing'],
      ['short-mark-71e4', 'unreadable'],
      [`${KEY}!`, 'unreadable'],
    ] as const) {
      const res = await api.fetch(new Request('http://localhost/api/health'), { ...QUIET, GATE_KEY: key, SESSION_EPOCH: '2026-12-19' } as Bindings);
      const text = await res.text();
      expect(JSON.parse(text).login, String(key)).toStrictEqual({ epoch: { state: 'ready', value: '2026-12-19' }, gate: { state }, discord: NO_DISCORD, admin: NO_ADMIN });
      if (key !== undefined) expect(text, key).not.toContain(key);
      expect(text).not.toMatch(/entrance-key|71e4/);
    }
  });

  test('Discord のアプリの番号と秘密：様子だけ（ready・missing・unreadable）。値は、読めても・読めなくても、答えのどこにも、出さない', async () => {
    const ID = '100000000000071004';
    const SECRET = 'sample-app-secret-for-tests-71e4';
    const cases: readonly [unknown, unknown, unknown][] = [
      [ID, SECRET, { id: 'ready', secret: 'ready' }],
      [` ${ID}\n`, `\t${SECRET} `, { id: 'ready', secret: 'ready' }],
      [undefined, SECRET, { id: 'missing', secret: 'ready' }],
      [ID, undefined, { id: 'ready', secret: 'missing' }],
      // 入れる所を、取り違えた（番号の所に、秘密）。
      [SECRET, ID, { id: 'unreadable', secret: 'ready' }],
      ['mark-71e4', 'short-71e4', { id: 'unreadable', secret: 'unreadable' }],
      [71004, null, { id: 'unreadable', secret: 'unreadable' }],
    ];
    for (const [id, secret, discord] of cases) {
      const res = await api.fetch(new Request('http://localhost/api/health'), { ...QUIET, DISCORD_CLIENT_ID: id, DISCORD_CLIENT_SECRET: secret } as Bindings);
      const text = await res.text();
      expect(JSON.parse(text).login, `${String(id)} ${String(secret)}`).toStrictEqual({ epoch: { state: 'missing', value: null }, gate: { state: 'missing' }, discord, admin: NO_ADMIN });
      expect(text).not.toMatch(/71004|71e4|app-secret/);
    }
  });

  test('管理者の設定（Discord の番号・パスキー）：様子だけ（ready・missing・unreadable）。値は、読めても・読めなくても、答えのどこにも、出さない', async () => {
    const ID = '100000000000072001';
    const ONE = `es256.${'c'.repeat(22)}71e4.${'k'.repeat(122)}`;
    const TWO = `rs256.${'d'.repeat(43)}.${'q'.repeat(392)}`;
    const cases: readonly [unknown, unknown, unknown][] = [
      [ID, ONE, { id: 'ready', passkeys: 'ready' }],
      [` ${ID}\n`, `${ONE}\n${TWO}\n`, { id: 'ready', passkeys: 'ready' }],
      [ID, `${ONE}, ${TWO}`, { id: 'ready', passkeys: 'ready' }],
      [undefined, ONE, { id: 'missing', passkeys: 'ready' }],
      [ID, undefined, { id: 'ready', passkeys: 'missing' }],
      // 入れる所を、取り違えた。
      [ONE, ID, { id: 'unreadable', passkeys: 'unreadable' }],
      ['mark-71e4', '', { id: 'unreadable', passkeys: 'unreadable' }],
      // 1つでも、決めた書き方でなければ、全部が、読めない。同じ番号が、2つあっても。
      [ID, `${ONE} es512.${'c'.repeat(22)}.${'k'.repeat(122)}`, { id: 'ready', passkeys: 'unreadable' }],
      [ID, `${ONE} ${ONE}`, { id: 'ready', passkeys: 'unreadable' }],
      [72001, null, { id: 'unreadable', passkeys: 'unreadable' }],
    ];
    for (const [id, passkeys, admin] of cases) {
      const res = await api.fetch(new Request('http://localhost/api/health'), { ...QUIET, ADMIN_DISCORD_ID: id, ADMIN_PASSKEYS: passkeys } as Bindings);
      const text = await res.text();
      expect(JSON.parse(text).login, `${String(id)} ${String(passkeys)}`).toStrictEqual({ epoch: { state: 'missing', value: null }, gate: { state: 'missing' }, discord: NO_DISCORD, admin });
      expect(text).not.toMatch(/72001|71e4|cccc|kkkk|qqqq/);
    }
  });

  test('止めていても・共有のデータが無くても、答える', async () => {
    expect(await ask({ HALT: 'all', SESSION_EPOCH: '2026-12-19', GATE_KEY: KEY })).toStrictEqual({ epoch: { state: 'ready', value: '2026-12-19' }, gate: { state: 'ready' }, discord: NO_DISCORD, admin: NO_ADMIN });
  });
});

describe('ログインの今と、ログアウト（/api/session。DK-0069）', () => {
  const EPOCH = '2026-01-01';
  const db: SharedDb = workerEnv.DB;
  const OWN = { origin: 'http://localhost', 'sec-fetch-site': 'same-origin' };
  const cookieOf = (token: string) => ({ cookie: `${SESSION_COOKIE}=${token}` });
  type Point = { indexes: string[]; blobs: string[]; doubles: number[] };

  /** 共有のデータに送った文と、数えた点を、書き留める。 */
  const watching = (rest: Bindings = {}) => {
    const sent: string[] = [];
    const points: Point[] = [];
    const DB: SharedDb = {
      prepare: (sql) => {
        sent.push(sql);
        return db.prepare(sql);
      },
      batch: (statements) => db.batch(statements),
    };
    return { sent, points, env: { DB, SESSION_EPOCH: EPOCH, USAGE: { writeDataPoint: (point) => void points.push(structuredClone(point)) }, ...rest } satisfies Bindings as Bindings };
  };
  /** Worker の入口（index.ts）を呼ぶ。 */
  const call = (path: string, env: Bindings, init: RequestInit = {}) => entrypoint.fetch(new Request(`http://localhost${path}`, init) as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
  const sessions = async () => (await db.prepare(`SELECT account_id FROM sessions ORDER BY created_at`).all<{ account_id: string }>()).results.map((row) => row.account_id);
  const tokens = { pending: '', admitted: '', second: '' };

  beforeAll(async () => {
    await shared.check({ DB: db });
  });

  beforeEach(async () => {
    const now = Date.now();
    await db.prepare(`DELETE FROM accounts`).run();
    await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-pending', 'd-1', ?, NULL), ('acc-admitted', 'd-2', ?, ?)`).bind(now, now, now).run();
    tokens.pending = await startSession(db, 'acc-pending', EPOCH, now);
    tokens.admitted = await startSession(db, 'acc-admitted', EPOCH, now + 1);
    tokens.second = await startSession(db, 'acc-admitted', EPOCH, now + 2);
  });

  describe('GET /api/session', () => {
    test('ログインしていれば、自分のアカウントの番号・入室を許可されているか・止められているか・退会の予約・走者の名前・管理者か、だけ。決めたヘッダーが付く', async () => {
      for (const [token, body] of [
        [tokens.pending, { id: 'acc-pending', admitted: false, suspended: false, withdrawing: null, name: null, admin: false }],
        [tokens.admitted, { id: 'acc-admitted', admitted: true, suspended: false, withdrawing: null, name: null, admin: false }],
      ] as const) {
        const { points, env } = watching();
        const res = await call('/api/session', env, { headers: cookieOf(token) });
        expect(res.status).toBe(200);
        expect(await res.json()).toStrictEqual(body);
        expect(res.headers.get('set-cookie')).toBeNull();
        expectApiHeaders(res, 'session');
        expect(points.map((p) => [p.indexes, p.blobs])).toStrictEqual([[['session'], ['ok', '200']]]);
      }
    });

    test('ログインしていなければ、401 と signed-out（共有のデータを、読まない）。HEAD には、GET と同じ番号。POST は、受けない', async () => {
      const { sent, points, env } = watching();
      const res = await call('/api/session', env);
      expect(res.status).toBe(401);
      expect(await res.text()).toBe('{"error":"signed-out"}');
      expectApiHeaders(res, 'signed-out');
      expect(sent).toStrictEqual([]);
      expect(points).toStrictEqual([{ indexes: ['session'], blobs: ['refused', '401'], doubles: [0] }]);
      expect((await call('/api/session', watching().env, { method: 'HEAD' })).status).toBe(401);
      expect((await call('/api/session', watching().env, { method: 'HEAD', headers: cookieOf(tokens.admitted) })).status).toBe(200);
      expect((await call('/api/session', watching().env, { method: 'POST', headers: { ...OWN, ...cookieOf(tokens.admitted) } })).status).toBe(404);
    });

    test('名前の前か後ろに、ほかの空白の字が付いたクッキーは、読まない（共有のデータも、読まない）。ログインのクッキーと並んでいれば、そのログインとして答える', async () => {
      for (const letter of ['\u2000', '\u00a0', '\u3000', '\ufeff']) {
        const code = letter.charCodeAt(0).toString(16);
        for (const name of [`${letter}${SESSION_COOKIE}`, `${SESSION_COOKIE}${letter}`]) {
          const { sent, env } = watching();
          expect((await call('/api/session', env, { headers: { cookie: `${name}=${tokens.pending}` } })).status, code).toBe(401);
          expect(sent, code).toStrictEqual([]);
          for (const cookie of [`${name}=${tokens.pending}; ${SESSION_COOKIE}=${tokens.admitted}`, `${SESSION_COOKIE}=${tokens.admitted}; ${name}=${tokens.pending}`]) {
            expect(await (await call('/api/session', watching().env, { headers: { cookie } })).json(), code).toMatchObject({ id: 'acc-admitted' });
          }
        }
      }
    });

    test('wrangler.jsonc に書いた縛りだけ（ログインの代を、渡さない）では、だれでも signed-out', async () => {
      const res = await worker.fetch('http://localhost/api/session', { headers: cookieOf(tokens.admitted) });
      expect(res.status).toBe(401);
      expect(await res.json()).toStrictEqual({ error: 'signed-out' });
    });

    test('止める切り替え：サイトを止めていても、答える。all・機能の名前（session）・読めない値では、断る。health を止めても、止まらない', async () => {
      const cases: readonly [string, number, unknown][] = [
        ['site', 200, { id: 'acc-admitted', admitted: true, suspended: false, withdrawing: null, name: null, admin: false }],
        ['later', 200, { id: 'acc-admitted', admitted: true, suspended: false, withdrawing: null, name: null, admin: false }],
        ['health', 200, { id: 'acc-admitted', admitted: true, suspended: false, withdrawing: null, name: null, admin: false }],
        ['all', 503, { error: 'maintenance' }],
        ['session', 503, { error: 'feature-stopped' }],
        ['site session', 503, { error: 'feature-stopped' }],
        ['nope', 503, { error: 'maintenance' }],
      ];
      for (const [halt, status, body] of cases) {
        const { sent, env } = watching({ HALT: halt });
        const res = await call('/api/session', env, { headers: cookieOf(tokens.admitted) });
        expect(res.status, halt).toBe(status);
        expect(await res.json(), halt).toStrictEqual(body);
        if (status !== 200) expect(sent, halt).toStrictEqual([]);
      }
    });

    test('ほかの出どころからは、ログインしていても、cross-origin（共有のデータを、読まない）', async () => {
      const { sent, env } = watching();
      const res = await call('/api/session', env, { headers: { 'sec-fetch-site': 'cross-site', ...cookieOf(tokens.admitted) } });
      expect(res.status).toBe(403);
      expect(await res.json()).toStrictEqual({ error: 'cross-origin' });
      expect(sent).toStrictEqual([]);
    });

    test('全員分の一括の取り消し：ログインの代を変えると、だれのログインも、通らない。共有のデータは、書き換わらない', async () => {
      for (const token of [tokens.pending, tokens.admitted, tokens.second]) {
        expect((await call('/api/session', watching().env, { headers: cookieOf(token) })).status).toBe(200);
        const { sent, env } = watching({ SESSION_EPOCH: '2026-01-02' });
        expect((await call('/api/session', env, { headers: cookieOf(token) })).status).toBe(401);
        expect(sent.every((sql) => sql.startsWith('SELECT'))).toBe(true);
      }
      expect(await sessions()).toStrictEqual(['acc-pending', 'acc-admitted', 'acc-admitted']);
    });
  });

  describe('POST /api/session/sign-out', () => {
    const signOut = (env: Bindings, headers: Record<string, string> = {}) => call('/api/session/sign-out', env, { method: 'POST', headers: { ...OWN, ...headers } });

    test('そのログインを消し、クッキーを消す。答えは、空の入れ物。ほかの端末のログインは、残る', async () => {
      const { points, env } = watching();
      const res = await signOut(env, cookieOf(tokens.admitted));
      expect(res.status).toBe(200);
      expect(await res.json()).toStrictEqual({});
      expect(res.headers.getSetCookie()).toStrictEqual([CLEARED_COOKIE]);
      expectApiHeaders(res, 'sign-out');
      expect(points.map((p) => [p.indexes, p.blobs])).toStrictEqual([[['session'], ['ok', '200']]]);
      expect(await sessions()).toStrictEqual(['acc-pending', 'acc-admitted']);
      // 消したログインは、もう通らない。同じアカウントの、もう1つのログインと、ほかの人のログインは、通る。
      expect((await call('/api/session', watching().env, { headers: cookieOf(tokens.admitted) })).status).toBe(401);
      expect((await call('/api/session', watching().env, { headers: cookieOf(tokens.second) })).status).toBe(200);
      expect((await call('/api/session', watching().env, { headers: cookieOf(tokens.pending) })).status).toBe(200);
    });

    test('クッキーが無い・形が違う・2つあるときも、200 で、クッキーを消す（共有のデータには、何も送らない）', async () => {
      const good = `${SESSION_COOKIE}=${tokens.admitted}`;
      for (const headers of [{}, { cookie: 'other=1' }, cookieOf('short'), { cookie: `${good}; ${good}` }] as Record<string, string>[]) {
        const { sent, env } = watching();
        const res = await signOut(env, headers);
        expect(res.status, JSON.stringify(headers)).toBe(200);
        expect(await res.json()).toStrictEqual({});
        expect(res.headers.getSetCookie()).toStrictEqual([CLEARED_COOKIE]);
        expect(sent, JSON.stringify(headers)).toStrictEqual([]);
      }
      expect(await sessions()).toHaveLength(3);
    });

    test('知らない合言葉・切れたログイン・代が違うときも、200 で、クッキーを消す（消す文を、1つ送る。ほかのログインは、消えない）', async () => {
      const { sent, env } = watching();
      const res = await signOut(env, cookieOf('z'.repeat(43)));
      expect(res.status).toBe(200);
      expect(res.headers.getSetCookie()).toStrictEqual([CLEARED_COOKIE]);
      expect(sent).toStrictEqual(['DELETE FROM sessions WHERE (account_id, created_at) = (SELECT account_id, created_at FROM sessions WHERE token_hash = ?)']);
      expect(await sessions()).toHaveLength(3);
      // 代が、変わったあと・無いときでも、自分のログインは、消せる。
      for (const [token, rest] of [
        [tokens.pending, { SESSION_EPOCH: '2026-01-02' }],
        [tokens.second, { SESSION_EPOCH: undefined }],
      ] as const) {
        const res = await signOut(watching(rest as Bindings).env, cookieOf(token));
        expect(res.status).toBe(200);
      }
      expect(await sessions()).toStrictEqual(['acc-admitted']);
    });

    test('ほかの出どころから・送り元を言わない POST は、cross-origin。ログインは、消えない。クッキーも、消さない', async () => {
      for (const headers of [{ origin: 'https://evil.example' }, { 'sec-fetch-site': 'cross-site', origin: 'http://localhost' }, { 'sec-fetch-site': 'same-site', origin: 'http://localhost' }, {}] as Record<string, string>[]) {
        const { sent, env } = watching();
        const res = await call('/api/session/sign-out', env, { method: 'POST', headers: { ...headers, ...cookieOf(tokens.admitted) } });
        expect(res.status, JSON.stringify(headers)).toBe(403);
        expect(await res.json()).toStrictEqual({ error: 'cross-origin' });
        expect(res.headers.get('set-cookie')).toBeNull();
        expect(sent).toStrictEqual([]);
      }
      expect(await sessions()).toHaveLength(3);
      // 読むだけの方法では、受けない。
      const get = await call('/api/session/sign-out', watching().env, { headers: cookieOf(tokens.admitted) });
      expect(get.status).toBe(404);
      expect(get.headers.get('set-cookie')).toBeNull();
      expect(await sessions()).toHaveLength(3);
    });

    test('止める切り替え：サイトを止めていても、受ける。all・機能の名前では、断る（ログインは、消えない）', async () => {
      for (const [halt, code] of [
        ['all', 'maintenance'],
        ['session', 'feature-stopped'],
      ] as const) {
        const res = await signOut(watching({ HALT: halt }).env, cookieOf(tokens.admitted));
        expect(res.status, halt).toBe(503);
        expect(await res.json(), halt).toStrictEqual({ error: code });
        expect(res.headers.get('set-cookie'), halt).toBeNull();
      }
      expect(await sessions()).toHaveLength(3);
      expect((await signOut(watching({ HALT: 'site' }).env, cookieOf(tokens.admitted))).status).toBe(200);
      expect(await sessions()).toStrictEqual(['acc-pending', 'acc-admitted']);
    });

    test('共有のデータから消せなかったときも、クッキーは消す。答えは、落ちたときの断り（failed・500。その日の枠が尽きていれば busy・429 と、待ち時間）。数えるのは、failed', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const LIMIT = "D1_ERROR: Your account has exceeded D1's free tier daily row write limit.";
      for (const [message, status, code] of [
        ['secret detail 9f3c', 500, 'failed'],
        [LIMIT, 429, 'busy'],
      ] as const) {
        error.mockClear();
        const { points, env } = watching();
        env.DB = {
          prepare: () => {
            throw new Error(message);
          },
          batch: async () => [],
        };
        const res = await signOut(env, cookieOf(tokens.admitted));
        expect(res.status, code).toBe(status);
        expect(res.headers.getSetCookie(), code).toStrictEqual([CLEARED_COOKIE]);
        expect(res.headers.get('retry-after') === null, code).toBe(code === 'failed');
        expect(await res.text(), code).toBe(`{"error":"${code}"}`);
        expectApiHeaders(res, code);
        expect(points, code).toStrictEqual([{ indexes: ['session'], blobs: ['failed', String(status)], doubles: [expect.any(Number)] }]);
        expect(error, code).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(error.mock.calls), code).not.toMatch(/secret|9f3c|exceeded/);
      }
      // 縛りが無いときも、同じ。
      const { env } = watching();
      delete env.DB;
      const res = await signOut(env, cookieOf(tokens.admitted));
      expect(res.status).toBe(500);
      expect(res.headers.getSetCookie()).toStrictEqual([CLEARED_COOKIE]);
      expect(await sessions()).toHaveLength(3);
    });
  });

  test('画面の窓口に見える型：ログインの今は、番号と、入室の欄と、止めの欄と、退会の予約と、走者の名前と、管理者か。ログアウトは、空の入れ物（落ちたときの断りは、型に出ない）', () => {
    const client = hc<typeof api>('http://localhost');
    expectTypeOf<InferResponseType<typeof client.api.session.$get>>().toEqualTypeOf<{ id: string; admitted: boolean; suspended: boolean; withdrawing: { readonly requestedAt: number; readonly dueAt: number } | null; name: { ja: string; romaji: string } | null; admin: boolean }>();
    // oxlint-disable-next-line typescript/no-empty-object-type -- 空の入れ物の型を、そのまま比べる。
    expectTypeOf<InferResponseType<(typeof client.api.session)['sign-out']['$post']>>().toEqualTypeOf<{}>();
  });
});

describe('その日の枠が尽きたとき（DK-0068）', () => {
  const LIMIT = "D1_ERROR: Your account has exceeded D1's free tier daily row read limit.";
  type Point = { indexes: string[]; blobs: string[]; doubles: number[] };

  test('道の中で、共有のデータが、枠が尽きた誤りを投げたら、429 と busy と、待ち時間。画面の読み方では、busy。数えるのは、failed・429', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 19, 23));
    const points: Point[] = [];
    const env: Bindings = {
      USAGE: { writeDataPoint: (point) => void points.push(structuredClone(point)) },
      DB: {
        prepare: () => {
          throw new Error(LIMIT);
        },
        batch: async () => [],
      },
    };
    const res = await entrypoint.fetch(new Request('http://localhost/api/health/data') as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('3660');
    expect(await res.clone().text()).toBe('{"error":"busy"}');
    expectApiHeaders(res, 'busy');
    expect(await readReply(res)).toStrictEqual({ type: 'busy', retryAfterMs: 3_660_000 });
    expect(points).toStrictEqual([{ indexes: ['health'], blobs: ['failed', '429'], doubles: [0] }]);
    expect(error.mock.calls[0]?.slice(0, 3)).toStrictEqual(['api failed', 'Error', 'daily-limit']);
    expect(JSON.stringify(error.mock.calls)).not.toMatch(/exceeded|account/);
  });

  test('振り分けの外へ、同じ誤りが投げられても、Worker の入口が、429 と busy。数えるのは、_none・failed・429', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 19, 23));
    vi.spyOn(api, 'fetch').mockImplementation(() => Promise.reject(new Error(LIMIT)));
    const points: Point[] = [];
    const res = await entrypoint.fetch(new Request('http://localhost/api/health') as Parameters<typeof entrypoint.fetch>[0], { USAGE: { writeDataPoint: (point) => void points.push(structuredClone(point)) } }, createExecutionContext());
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('3660');
    expect(await res.json()).toStrictEqual({ error: 'busy' });
    expectApiHeaders(res, 'busy');
    expect(points).toStrictEqual([{ indexes: ['_none'], blobs: ['failed', '429'], doubles: [0] }]);
  });
});
