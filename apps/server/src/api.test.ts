import { API_FEATURES, type ApiFeature } from '@eliterundb/api-contract';
import { createExecutionContext } from 'cloudflare:test';
import { exports } from 'cloudflare:workers';
import { Hono } from 'hono';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, type Bindings } from './api.ts';
import { entry, entryOf } from './entry.ts';
import { API_HEADERS, withApiHeaders } from './headers.ts';
import entrypoint from './index.ts';

// Worker の入口（wrangler.jsonc の main）を、Workers の実行環境の中で呼ぶ。
const worker = exports.default;

/** 止める切り替えが、無いときの `halt`。 */
const NO_HALT = { all: false, site: false, features: [], readable: true };

afterEach(() => {
  vi.restoreAllMocks();
});

test('動いていることが分かる口は、決まった値を JSON で返す', async () => {
  const res = await worker.fetch('http://localhost/api/health');
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toMatch(/^application\/json/);
  // 手元と試験では、載せた版の番号と、止める切り替えは渡されない。
  expect(await res.json()).toStrictEqual({ status: 'ok', commit: null, halt: NO_HALT });
});

test('載せた版の番号は、渡された 40桁の番号のときだけ返す', async () => {
  const sha = '0123456789abcdef0123456789abcdef01234567';
  const ask = async (env: { COMMIT?: string }) => (await api.fetch(new Request('http://localhost/api/health'), env)).json();
  expect(await ask({ COMMIT: sha })).toStrictEqual({ status: 'ok', commit: sha, halt: NO_HALT });
  for (const bad of ['', 'main', sha.slice(1), `${sha}0`, sha.toUpperCase(), '<script>']) {
    expect(await ask({ COMMIT: bad }), bad).toStrictEqual({ status: 'ok', commit: null, halt: NO_HALT });
  }
  expect(await ask({})).toStrictEqual({ status: 'ok', commit: null, halt: NO_HALT });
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
      .get('/ok', entry({ feature: 'health' }), (c) => c.json({}))
      .get('/plain', (c) => c.json({}))
      .post('/late', pass, entry({ feature: 'health' }), (c) => c.json({}))
      .get('/unlisted', entry({ feature: 'nope' as ApiFeature }), (c) => c.json({}))
      .use('/admin/*', pass)
      .all('/any', entry({ feature: 'health' }), (c) => c.json({}))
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
      expect(await res.json()).toStrictEqual({ status: 'ok', commit: null, halt: NO_HALT });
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
  const READ: readonly [string | undefined, unknown][] = [
    [undefined, NO_HALT],
    ['', NO_HALT],
    ['off', NO_HALT],
    ['all', { all: true, site: false, features: [], readable: true }],
    ['site', { all: false, site: true, features: [], readable: true }],
    ['health', { all: false, site: false, features: ['health'], readable: true }],
    ['ALL, site\nhealth', { all: true, site: true, features: ['health'], readable: true }],
    ['nope', { all: true, site: false, features: [], readable: false }],
    ['off all', { all: true, site: false, features: [], readable: false }],
  ];
  const envOf = (halt: string | undefined, rest: Bindings = {}): Bindings => (halt === undefined ? rest : { ...rest, HALT: halt });

  test('/api/health は、切り替えが何でも、200 と status: ok。halt に、読んだ切り替え（値そのものは出さない）', async () => {
    for (const [halt, read] of READ) {
      const res = await api.fetch(new Request('http://localhost/api/health'), envOf(halt));
      const name = JSON.stringify(halt);
      expect(res.status, name).toBe(200);
      expect(res.headers.get('content-type'), name).toMatch(/^application\/json/);
      expect(await res.json(), name).toStrictEqual({ status: 'ok', commit: null, halt: read });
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
      expect(JSON.parse(text).halt, halt).toStrictEqual({ all: true, site: false, features: [], readable: false });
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
      .get('/plain', entry({ feature: 'health' }), (c) => c.json({ ran: true }))
      .get('/maintenance', entry({ feature: 'health', open: 'maintenance' }), (c) => c.json({ ran: true }));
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
    expect(await (await call('/api/plain', {})).json()).toStrictEqual({ ran: true });
  });

  test('止めても答える道（open を名乗る道）は、GET /api/health の always だけ（足したら、ここで見える）', () => {
    const declared = api.routes.flatMap((route) => {
      const found = entryOf(route.handler);
      return found === undefined ? [] : [{ route: `${route.method} ${route.path}`, open: found.open }];
    });
    // 見る道が、ある（見方が、空振りしていない）。
    expect(declared.map((d) => d.route)).toContain('GET /api/health');
    expect(declared.filter((d) => d.open !== undefined).map((d) => `${d.route} ${String(d.open)}`)).toStrictEqual(['GET /api/health always']);
  });
});
