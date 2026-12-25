import { API_FEATURES, type ApiFeature } from '@eliterundb/api-contract';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { afterEach, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { z } from 'zod';
import { body } from './body.ts';
import { entry, entryOf, fromOwnPage, passedEntry } from './entry.ts';
import { QUIET } from './fake-stops.ts';
import type { HaltBindings } from './halt.ts';
import { refusal, reportFailure } from './refuse.ts';
import type { StopBindings } from './stops.ts';
import { USAGE_RESULTS, type UsageBindings, type UsageResult } from './usage.ts';

// 道の入口（DK-0064）。送り元の確かめ（SEC-DEC-0018 の2）と、道の名乗りと、止める切り替え（DK-0065）と、数える（DK-0066）。

const HERE = 'https://app.example';
const URL_HERE = `${HERE}/api/health`;

describe('自分の画面から送られた要求か（fromOwnPage）', () => {
  // 期待は、entry.ts の注釈の3行から、ここで別に書き起こす（本体の式を写さない）。
  // それぞれの行が「通す（pass）」「読むだけの方法なら通す（reads）」「通さない（refuse）」のどれを言うかを表にし、
  // 全部の行が通すときだけ、通る。
  type Verdict = 'pass' | 'reads' | 'refuse';
  const METHODS: readonly [string, boolean][] = [
    ['GET', true],
    ['HEAD', true],
    ['POST', false],
    ['PUT', false],
    ['PATCH', false],
    ['DELETE', false],
    ['OPTIONS', false],
  ];
  // 1行め：Sec-Fetch-Site があれば、same-origin だけを通す。読むだけの方法は、none も通す。
  const SITES: readonly [string | null, Verdict][] = [
    [null, 'pass'],
    ['same-origin', 'pass'],
    ['none', 'reads'],
    ['same-site', 'refuse'],
    ['cross-site', 'refuse'],
    ['Same-Origin', 'refuse'],
    ['same-origin ', 'refuse'],
    ['unknown', 'refuse'],
    ['', 'refuse'],
  ];
  // 2行め：Origin があれば、要求の届いたアドレスの出どころと同じときだけ通す。3行め：無ければ、読むだけの方法だけ。
  // ブラウザは、出どころを、小文字・既定のポート無し・末尾の / 無しで送る。ほかの書き方は、同じと見ない（通さない側）。
  const ORIGINS: readonly [string | null, Verdict][] = [
    [null, 'reads'],
    [HERE, 'pass'],
    ['https://evil.example', 'refuse'],
    ['https://sub.app.example', 'refuse'],
    ['null', 'refuse'],
    ['', 'refuse'],
    ['https://APP.EXAMPLE', 'refuse'],
    ['https://app.example:443', 'refuse'],
    ['https://app.example:8443', 'refuse'],
    ['http://app.example', 'refuse'],
    [`${HERE}/`, 'refuse'],
  ];
  const allows = (verdict: Verdict, reads: boolean) => verdict === 'pass' || (verdict === 'reads' && reads);

  test('方法 × Origin × Sec-Fetch-Site の、全部の組み合わせ', () => {
    let passed = 0;
    let all = 0;
    for (const [method, reads] of METHODS) {
      for (const [origin, byOrigin] of ORIGINS) {
        for (const [site, bySite] of SITES) {
          const expected = allows(bySite, reads) && allows(byOrigin, reads);
          all++;
          if (expected) passed++;
          expect(fromOwnPage(method, URL_HERE, { origin, site }), `${method} origin=${origin} site=${site}`).toBe(expected);
        }
      }
    }
    // 通るものも、通らないものもある（表が、片方に偏っていない）。
    expect(passed).toBeGreaterThan(0);
    expect(passed).toBeLessThan(all);
  });

  test('ブラウザが実際に付ける組み合わせ', () => {
    const cases: [string, string, string | null, string | null, boolean][] = [
      ['自分の画面の fetch の GET（同じ出どころの GET には、Origin が付かない）', 'GET', null, 'same-origin', true],
      ['自分の画面の fetch の POST', 'POST', HERE, 'same-origin', true],
      ['本人が、アドレスを開いた', 'GET', null, 'none', true],
      ['送り元を言わない道具（載せたあとの確かめ）', 'GET', null, null, true],
      ['同じアカウントの、別の Worker のページからの fetch の GET', 'GET', null, 'same-site', false],
      ['同じアカウントの、別の Worker のページからの POST', 'POST', 'https://other.app.example', 'same-site', false],
      ['ほかのサイトのページからの POST', 'POST', 'https://evil.example', 'cross-site', false],
      ['ほかのサイトの img・script の GET', 'GET', null, 'cross-site', false],
      ['ほかのサイトのページから、リンクで開いた', 'GET', null, 'cross-site', false],
      ['前のブラウザ（Sec-Fetch-Site 無し）で、ほかのサイトからの POST', 'POST', 'https://evil.example', null, false],
      ['前のブラウザで、Referrer-Policy: no-referrer のほかのサイトからの POST', 'POST', 'null', null, false],
      ['前のブラウザで、ほかのサイトの img の GET（読むだけなので通す）', 'GET', null, null, true],
      ['送り元を言わない POST', 'POST', null, null, false],
      ['本人がアドレスを開いた、という POST', 'POST', null, 'none', false],
    ];
    for (const [name, method, origin, site, expected] of cases) expect(fromOwnPage(method, URL_HERE, { origin, site }), name).toBe(expected);
  });

  test('要求の届いたアドレスの出どころと比べる（アドレスの書き方は、出どころに直してから）', () => {
    const send = (url: string, origin: string) => fromOwnPage('POST', url, { origin, site: 'same-origin' });
    expect(send('http://localhost:8280/api/health', 'http://localhost:8280')).toBe(true);
    expect(send('http://localhost:8280/api/health', 'http://localhost')).toBe(false);
    expect(send('http://localhost:8280/api/health', 'http://localhost:5280')).toBe(false);
    expect(send('https://APP.example/api/health', HERE)).toBe(true);
    expect(send('https://app.example:443/api/health', HERE)).toBe(true);
    expect(send('https://app.example/api/health?x=1#y', HERE)).toBe(true);
    expect(send('https://evil.example/api/health', HERE)).toBe(false);
  });
});

describe('道の入口を通した道（entry）', () => {
  const ran: string[] = [];
  const app = new Hono()
    .get('/r', entry({ feature: 'health', who: 'anyone' }), (c) => {
      ran.push('GET');
      return c.json({ ran: true });
    })
    .post('/r', entry({ feature: 'health', who: 'anyone' }), (c) => {
      ran.push('POST');
      return c.json({ ran: true });
    });
  const ask = (method: string, headers: Record<string, string>) => app.request(`${HERE}/r`, { method, headers }, QUIET);

  test('断るときは、道の中身が走らない。断りは、cross-origin の形', async () => {
    const refused: [string, Record<string, string>][] = [
      ['GET', { 'sec-fetch-site': 'cross-site' }],
      ['GET', { 'sec-fetch-site': 'same-site' }],
      ['GET', { origin: 'https://evil.example' }],
      ['HEAD', { 'sec-fetch-site': 'cross-site' }],
      ['POST', {}],
      ['POST', { origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' }],
      ['POST', { origin: HERE, 'sec-fetch-site': 'cross-site' }],
      ['POST', { origin: 'null', 'sec-fetch-site': 'same-origin' }],
    ];
    for (const [method, headers] of refused) {
      ran.length = 0;
      const res = await ask(method, headers);
      const name = `${method} ${JSON.stringify(headers)}`;
      expect(res.status, name).toBe(403);
      expect(res.headers.get('content-type'), name).toMatch(/^application\/json/);
      expect(await res.text(), name).toBe(method === 'HEAD' ? '' : '{"error":"cross-origin"}');
      expect(ran, name).toEqual([]);
    }
  });

  test('通すときは、道の中身が走る', async () => {
    const passed: [string, Record<string, string>][] = [
      ['GET', {}],
      ['GET', { 'sec-fetch-site': 'same-origin' }],
      ['GET', { 'sec-fetch-site': 'none' }],
      ['POST', { origin: HERE, 'sec-fetch-site': 'same-origin' }],
      ['POST', { origin: HERE }],
    ];
    for (const [method, headers] of passed) {
      ran.length = 0;
      const res = await ask(method, headers);
      const name = `${method} ${JSON.stringify(headers)}`;
      expect(res.status, name).toBe(200);
      expect(await res.json(), name).toEqual({ ran: true });
      expect(ran, name).toEqual([method]);
    }
  });
});

describe('入口の名乗り（entryOf）', () => {
  test('entry が返したものには、名乗ったもの', () => {
    for (const feature of API_FEATURES) {
      const declared = { feature, who: 'anyone' } as const;
      const gate = entry(declared);
      expect(entryOf(gate)).toEqual({ feature, who: 'anyone' });
      // 同じ名乗りでも、別々に作った入口は、別のもの。
      expect(entry({ feature, who: 'anyone' })).not.toBe(gate);
    }
  });

  test('ほかの関数と、関数でない値には、undefined', () => {
    const gate = entry({ feature: 'health', who: 'anyone' });
    const others: unknown[] = [
      () => undefined,
      createMiddleware(async (_c, next) => next()),
      gate.bind(null),
      (...args: Parameters<typeof gate>) => gate(...args),
      undefined,
      null,
      'health',
      { feature: 'health' },
      { handler: gate },
      [gate],
      42,
    ];
    for (const value of others) expect(entryOf(value), String(value)).toBeUndefined();
  });
});

describe('止める切り替え（entry。DK-0065）', () => {
  // 一覧に無い機能（機能の名前で止めたとき、ほかの機能の道が止まらないことを見る）。
  const OTHER = 'other-feature' as ApiFeature;
  const ran: string[] = [];
  // open 無し・maintenance・always の3つの道と、ほかの機能の道。無い道と、落ちたときは、api.ts と同じに答える。
  const app = new Hono()
    .get('/plain', entry({ feature: 'health', who: 'anyone' }), (c) => {
      ran.push('plain');
      return c.json({ ran: 'plain' });
    })
    .get('/maintenance', entry({ feature: 'health', who: 'anyone', open: 'maintenance' }), (c) => {
      ran.push('maintenance');
      return c.json({ ran: 'maintenance' });
    })
    .get('/always', entry({ feature: 'health', who: 'anyone', open: 'always' }), (c) => {
      ran.push('always');
      return c.json({ ran: 'always' });
    })
    .get('/other', entry({ feature: OTHER, who: 'anyone' }), (c) => {
      ran.push('other');
      return c.json({ ran: 'other' });
    })
    .post('/plain', entry({ feature: 'health', who: 'anyone' }), (c) => {
      ran.push('POST plain');
      return c.json({ ran: 'POST plain' });
    })
    .notFound(() => refusal('not-found'))
    .onError((error) => {
      reportFailure(error);
      return refusal('failed');
    });
  const ask = (path: string, init: RequestInit = {}, halt?: string) => app.request(`${HERE}${path}`, init, { ...QUIET, ...(halt === undefined ? {} : { HALT: halt }) });

  const ROUTES = ['plain', 'maintenance', 'always', 'other'] as const;
  type Outcome = 'ran' | 'maintenance' | 'feature-stopped';
  const R = 'ran';
  const M = 'maintenance';
  const F = 'feature-stopped';
  // 切り替えの値 → [open 無し, maintenance, always, ほかの機能] の道の答え。決めたことから、ここで書き起こす。
  const TABLE: readonly [string | undefined, readonly [Outcome, Outcome, Outcome, Outcome]][] = [
    [undefined, [R, R, R, R]],
    ['', [R, R, R, R]],
    ['off', [R, R, R, R]],
    [' , 、', [R, R, R, R]],
    ['all', [M, M, R, M]],
    ['site', [M, R, R, M]],
    ['health', [F, F, R, R]],
    ['site health', [M, F, R, M]],
    ['all health', [M, M, R, M]],
    ['all site', [M, M, R, M]],
    // 読めない値は、all と同じ。
    ['nope', [M, M, R, M]],
    ['off all', [M, M, R, M]],
    ['"all"', [M, M, R, M]],
  ];

  /** 断りの形：状態 503・JSON・名前だけの本文。 */
  async function expectHalted(res: Response, code: 'maintenance' | 'feature-stopped', name: string) {
    expect(res.status, name).toBe(503);
    expect(res.headers.get('content-type'), name).toMatch(/^application\/json/);
    expect(await res.text(), name).toBe(`{"error":"${code}"}`);
  }

  test('切り替えごとに、どの道が、どの断りで止まるか。止まるときは、道の中身が走らない', async () => {
    const outcomes = new Set<Outcome>();
    for (const [halt, row] of TABLE) {
      for (const [i, route] of ROUTES.entries()) {
        const expected = row[i] ?? 'ran';
        outcomes.add(expected);
        ran.length = 0;
        const res = await ask(`/${route}`, {}, halt);
        const name = `HALT=${JSON.stringify(halt)} /${route}`;
        if (expected === 'ran') {
          expect(res.status, name).toBe(200);
          expect(await res.json(), name).toStrictEqual({ ran: route });
          expect(ran, name).toEqual([route]);
        } else {
          await expectHalted(res, expected, name);
          expect(ran, name).toEqual([]);
        }
      }
    }
    // 表は、3つの答えの全部を含む。
    expect(outcomes).toStrictEqual(new Set([R, M, F]));
  });

  test('HEAD も、同じに止まる（本文は、返らない）', async () => {
    ran.length = 0;
    const head = await ask('/plain', { method: 'HEAD' }, 'all');
    expect(head.status).toBe(503);
    expect(await head.text()).toBe('');
    expect(ran).toEqual([]);
  });

  test('変える方法（POST）も、同じに止まる', async () => {
    for (const [halt, code] of [
      ['all', M],
      ['site', M],
      ['health', F],
    ] as const) {
      ran.length = 0;
      const res = await ask('/plain', { method: 'POST', headers: { origin: HERE, 'sec-fetch-site': 'same-origin' } }, halt);
      await expectHalted(res, code, `POST ${halt}`);
      expect(ran).toEqual([]);
    }
    ran.length = 0;
    const open = await ask('/plain', { method: 'POST', headers: { origin: HERE, 'sec-fetch-site': 'same-origin' } }, 'off');
    expect(open.status).toBe(200);
    expect(ran).toEqual(['POST plain']);
  });

  test('止めるかは、送り元の確かめより先に見る（ほかの出どころからも、止めている、と答える）。always の道は、送り元を確かめる', async () => {
    const foreign: Record<string, string>[] = [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { origin: 'https://evil.example' }, { origin: 'null', 'sec-fetch-site': 'cross-site' }];
    for (const [halt, row] of TABLE) {
      for (const headers of foreign) {
        for (const [i, route] of ROUTES.entries()) {
          const expected = row[i] ?? 'ran';
          ran.length = 0;
          const res = await ask(`/${route}`, { headers }, halt);
          const name = `HALT=${JSON.stringify(halt)} /${route} ${JSON.stringify(headers)}`;
          if (expected === 'ran') {
            expect(res.status, name).toBe(403);
            expect(await res.text(), name).toBe('{"error":"cross-origin"}');
          } else {
            await expectHalted(res, expected, name);
          }
          expect(ran, name).toEqual([]);
        }
      }
    }
    // 送り元を言わない POST も、止めているときは、止めている、と答える。
    const post = await ask('/plain', { method: 'POST' }, 'all');
    await expectHalted(post, M, 'POST 送り元なし');
  });

  test('Worker に渡される値が無いときは（c.env が無い）、止めても答える道だけが、答える。ほかの道は、止まっているかが分からないので、落ちたときの断り', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const route of ROUTES) {
      ran.length = 0;
      const open = route === 'maintenance' || route === 'always';
      const res = await app.request(`${HERE}/${route}`);
      expect(res.status, route).toBe(open ? 200 : 500);
      if (!open) expect(await res.json(), route).toStrictEqual({ error: 'failed' });
      expect(ran, route).toEqual(open ? [route] : []);
    }
    expect(error.mock.calls.map((call) => call[0])).toStrictEqual(['api failed', 'api failed']);
    error.mockRestore();
    expect((await app.request(`${HERE}/plain`, { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    expect((await app.request(`${HERE}/plain`, {}, { ...QUIET, OTHER: 'x' })).status).toBe(200);
  });

  test('無い道は、止めていても、not-found', async () => {
    for (const halt of ['all', 'site', 'health', 'nope']) {
      for (const [method, path] of [
        ['GET', '/nope'],
        ['GET', '/plain/extra'],
        ['POST', '/always'],
        ['DELETE', '/plain'],
      ] as const) {
        const res = await ask(path, { method }, halt);
        const name = `${halt} ${method} ${path}`;
        expect(res.status, name).toBe(404);
        expect(await res.text(), name).toBe('{"error":"not-found"}');
      }
    }
  });

  test('入口は、Bindings の違う Hono・Bindings の無い Hono でも使える（切り替えは、どちらでも読む）', async () => {
    const other = new Hono<{ Bindings: { OTHER: string } }>().get('/x', entry({ feature: 'health', who: 'anyone' }), (c) => {
      expectTypeOf(c.env.OTHER).toEqualTypeOf<string>();
      return c.json({ other: c.env.OTHER });
    });
    expect(await (await other.request(`${HERE}/x`, {}, { ...QUIET, OTHER: 'o' })).json()).toStrictEqual({ other: 'o' });
    const withHalt: { OTHER: string } = Object.assign({ OTHER: 'o' }, { HALT: 'all' });
    expect((await other.request(`${HERE}/x`, {}, withHalt)).status).toBe(503);
    const bare = new Hono().get('/x', entry({ feature: 'health', who: 'anyone' }), (c) => c.json({ ran: true }));
    expect((await bare.request(`${HERE}/x`, {}, QUIET)).status).toBe(200);
    expect((await bare.request(`${HERE}/x`, {}, { HALT: 'site' })).status).toBe(503);
  });

  test('名乗りの open は、entryOf で読める', () => {
    expect(entryOf(entry({ feature: 'health', who: 'anyone', open: 'always' }))).toStrictEqual({ feature: 'health', who: 'anyone', open: 'always' });
    expect(entryOf(entry({ feature: 'health', who: 'anyone', open: 'maintenance' }))).toStrictEqual({ feature: 'health', who: 'anyone', open: 'maintenance' });
    expect(entryOf(entry({ feature: 'health', who: 'anyone' }))).toStrictEqual({ feature: 'health', who: 'anyone' });
  });

  test('数える先があっても、表のとおり（DK-0066）。どの要求も、ちょうど1点で、止めたら halted・503、通したら ok・200、ほかの出どころは refused・403', async () => {
    const FOREIGN = { 'sec-fetch-site': 'cross-site' };
    for (const [halt, row] of TABLE) {
      for (const [i, route] of ROUTES.entries()) {
        const expected = row[i] ?? 'ran';
        for (const headers of [{}, FOREIGN]) {
          const points: unknown[] = [];
          const env = { ...QUIET, ...(halt === undefined ? {} : { HALT: halt }), USAGE: { writeDataPoint: (point: unknown) => void points.push(structuredClone(point)) } };
          ran.length = 0;
          const res = await app.request(`${HERE}/${route}`, { headers }, env);
          const name = `HALT=${JSON.stringify(halt)} /${route} ${JSON.stringify(headers)}`;
          const [result, status] = expected !== 'ran' ? ['halted', 503] : headers === FOREIGN ? ['refused', 403] : ['ok', 200];
          expect(res.status, name).toBe(status);
          expect(ran, name).toEqual(result === 'ok' ? [route] : []);
          expect(points, name).toStrictEqual([{ indexes: [route === 'other' ? OTHER : 'health'], blobs: [result, String(status)], doubles: [expect.any(Number)] }]);
        }
      }
    }
  });
});

describe('数える（entry。DK-0066）', () => {
  /** 書かれた1点。 */
  type Point = { indexes: string[]; blobs: string[]; doubles: number[] };
  /** 一覧に無い機能（名乗った名前が、そのまま点に入ることを見る）。 */
  const OTHER = 'other-feature' as ApiFeature;
  /** 要求に入れる目印（点に出ないことを見る）。 */
  const MARK = 'mark-3b9d';
  const SAME: Record<string, string> = { origin: HERE, 'sec-fetch-site': 'same-origin' };
  const LIMIT = 32;
  /** 本文のある、自分の画面からの POST。 */
  const post = (payload: string, headers: Record<string, string> = {}): RequestInit => ({ method: 'POST', body: payload, headers: { ...SAME, 'content-type': 'application/json', ...headers } });

  // 時計（Date.now の差し替え）。道の中で、進める・戻す。`step` は、読むたびに進める量
  // （入口が断ったときは、時計がどう進んでも、待った時間が 0 であることを見る）。
  let now = 0;
  let step = 0;
  beforeEach(() => {
    now = 1_800_000_000_000;
    step = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => {
      const at = now;
      now += step;
      return at;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const app = new Hono<{ Bindings: HaltBindings & UsageBindings }>()
    .get('/ok', entry({ feature: 'health', who: 'anyone' }), (c) => c.json({ ran: 'ok' }))
    .post('/created', entry({ feature: 'health', who: 'anyone' }), (c) => c.json({ ran: 'created' }, 201))
    .delete('/empty', entry({ feature: 'health', who: 'anyone' }), (c) => c.body(null, 204))
    .get('/moved', entry({ feature: 'health', who: 'anyone' }), (c) => c.redirect('/ok', 302))
    .get('/other', entry({ feature: OTHER, who: 'anyone' }), (c) => c.json({ ran: 'other' }))
    .get('/maintenance', entry({ feature: 'health', who: 'anyone', open: 'maintenance' }), (c) => c.json({ ran: 'maintenance' }))
    .get('/always', entry({ feature: 'health', who: 'anyone', open: 'always' }), (c) => c.json({ ran: 'always' }))
    .get('/refuse', entry({ feature: 'health', who: 'anyone' }), () => refusal('bad-request'))
    .get('/missing', entry({ feature: 'health', who: 'anyone' }), () => refusal('not-found'))
    .get('/gave-up', entry({ feature: 'health', who: 'anyone' }), () => refusal('failed'))
    .post('/body', entry({ feature: 'health', who: 'anyone' }), body(z.object({ name: z.string() }), LIMIT), (c) => c.json({ ran: c.req.valid('json').name.length }))
    .get('/throw', entry({ feature: 'health', who: 'anyone' }), () => {
      throw new TypeError(MARK);
    })
    .get('/throw-value', entry({ feature: 'health', who: 'anyone' }), async () => {
      now += 30;
      await Promise.resolve();
      const thrown: unknown = MARK;
      throw thrown;
    })
    .get('/wait', entry({ feature: 'health', who: 'anyone' }), async (c) => {
      now += 250;
      await Promise.resolve();
      return c.json({ ran: 'wait' });
    })
    .get('/wait-refuse', entry({ feature: 'health', who: 'anyone' }), async () => {
      now += 15;
      await Promise.resolve();
      return refusal('bad-request');
    })
    .get('/wait-throw', entry({ feature: 'health', who: 'anyone' }), async () => {
      now += 40;
      await Promise.resolve();
      throw new Error(MARK);
    })
    .get('/back', entry({ feature: 'health', who: 'anyone' }), (c) => {
      now -= 60_000;
      return c.json({ ran: 'back' });
    })
    .get('/sleep', entry({ feature: 'health', who: 'anyone' }), async (c) => {
      await scheduler.wait(5);
      return c.json({ ran: 'sleep' });
    })
    .get('/forgot', entry({ feature: 'health', who: 'anyone' }), async () => {
      // 答えを返さず、次へも渡さない（道の作り間違い。振り分けが、落ちたときの受け止めへ回す）。
      await Promise.resolve();
    })
    .notFound(() => refusal('not-found'))
    .onError((error) => {
      reportFailure(error);
      return refusal('failed');
    });

  /**
   * 数える先の種類。`record`：ためる。`throw`・`throw-value`：書くと投げる。`throw-read`：縛りを読むと投げる。`none`：無い。
   */
  type Sink = 'record' | 'throw' | 'throw-value' | 'throw-read' | 'none';
  const SINKS: readonly Sink[] = ['record', 'throw', 'throw-value', 'throw-read', 'none'];
  function envOf(halt: string | undefined, sink: Sink, points: Point[]): StopBindings & UsageBindings {
    const base: StopBindings = { ...QUIET, ...(halt === undefined ? {} : { HALT: halt }) };
    if (sink === 'none') return base;
    if (sink === 'throw-read') {
      return Object.defineProperty(base, 'USAGE', {
        get() {
          throw new Error(MARK);
        },
      });
    }
    return {
      ...base,
      USAGE: {
        writeDataPoint(point) {
          if (sink === 'throw') throw new Error(MARK);
          if (sink === 'throw-value') throw MARK as unknown;
          points.push(structuredClone(point));
        },
      },
    };
  }
  async function ask(path: string, init: RequestInit = {}, halt?: string, sink: Sink = 'record') {
    const points: Point[] = [];
    const res = await app.request(`${HERE}${path}`, init, envOf(halt, sink, points));
    return { res, points };
  }

  type Case = { readonly name: string; readonly path: string; readonly init?: RequestInit; readonly halt?: string; readonly feature?: ApiFeature; readonly result: UsageResult; readonly status: number; readonly waited?: number };
  const FOREIGN = { headers: { 'sec-fetch-site': 'cross-site' } };
  // 道筋 → 書く1点（期待は、決めたことから、ここで書き起こす）。待った時間は、書かなければ 0。
  const CASES: readonly Case[] = [
    // 道が答えた。
    { name: '道が答えた（200）', path: '/ok', result: 'ok', status: 200 },
    { name: 'HEAD に、GET の道が答えた', path: '/ok', init: { method: 'HEAD' }, result: 'ok', status: 200 },
    { name: '道が答えた（201）', path: '/created', init: { method: 'POST', headers: SAME }, result: 'ok', status: 201 },
    { name: '道が答えた（204）', path: '/empty', init: { method: 'DELETE', headers: SAME }, result: 'ok', status: 204 },
    { name: '道が答えた（302）', path: '/moved', result: 'ok', status: 302 },
    { name: 'ほかの機能の道が答えた', path: '/other', feature: OTHER, result: 'ok', status: 200 },
    { name: 'ほかの機能を止めている', path: '/other', halt: 'health', feature: OTHER, result: 'ok', status: 200 },
    { name: '止めても答える道（always）', path: '/always', halt: 'all', result: 'ok', status: 200 },
    { name: 'site では止めない道（maintenance）', path: '/maintenance', halt: 'site', result: 'ok', status: 200 },
    { name: '本文が、形に合った', path: '/body', init: post('{"name":"x"}'), result: 'ok', status: 200 },
    // 道が断った。
    { name: '道が断った（bad-request）', path: '/refuse', result: 'refused', status: 400 },
    { name: '道が断った（not-found。無い道ではない）', path: '/missing', result: 'refused', status: 404 },
    // 入口の次の body が断った。
    { name: 'body：JSON と名乗らない', path: '/body', init: post('{"name":"x"}', { 'content-type': 'text/plain' }), result: 'refused', status: 400 },
    { name: 'body：読めない', path: '/body', init: post('{'), result: 'refused', status: 400 },
    { name: 'body：形に合わない', path: '/body', init: post('{"name":1}'), result: 'refused', status: 400 },
    { name: 'body：上限より大きい', path: '/body', init: post(`{"name":"${'x'.repeat(LIMIT)}"}`), result: 'refused', status: 413 },
    // 入口が、止める切り替えで断った。
    { name: '止めた（all）', path: '/ok', halt: 'all', result: 'halted', status: 503 },
    { name: '止めた（site）', path: '/ok', halt: 'site', result: 'halted', status: 503 },
    { name: '止めた（機能の名前）', path: '/ok', halt: 'health', result: 'halted', status: 503 },
    { name: '止めた（読めない値）', path: '/ok', halt: 'nope', result: 'halted', status: 503 },
    { name: '止めた（maintenance の道を、all で）', path: '/maintenance', halt: 'all', result: 'halted', status: 503 },
    { name: '止めた（ほかの機能の道を、all で）', path: '/other', halt: 'all', feature: OTHER, result: 'halted', status: 503 },
    { name: '止めた（HEAD）', path: '/ok', init: { method: 'HEAD' }, halt: 'all', result: 'halted', status: 503 },
    { name: '止めた（送り元を言わない POST にも、止めている、が先）', path: '/created', init: { method: 'POST' }, halt: 'all', result: 'halted', status: 503 },
    { name: '止めた（本文のある道。本文は読まない）', path: '/body', init: post('{"name":"x"}'), halt: 'health', result: 'halted', status: 503 },
    // 入口が、送り元で断った。
    { name: '送り元で断った（ほかのサイトの GET）', path: '/ok', init: FOREIGN, result: 'refused', status: 403 },
    { name: '送り元で断った（送り元を言わない POST）', path: '/created', init: { method: 'POST' }, result: 'refused', status: 403 },
    { name: '送り元で断った（ほかの出どころの、本文のある POST）', path: '/body', init: post('{"name":"x"}', { origin: 'https://evil.example' }), result: 'refused', status: 403 },
    { name: '送り元で断った（止めても答える道でも、送り元は確かめる）', path: '/always', init: FOREIGN, halt: 'all', result: 'refused', status: 403 },
    // 落ちた。
    { name: '道が Error を投げた', path: '/throw', result: 'failed', status: 500 },
    { name: '道が、自分で failed を返した', path: '/gave-up', result: 'failed', status: 500 },
    { name: '道が、答えを返さなかった（次へも、渡さない）', path: '/forgot', result: 'failed', status: 500 },
    // 待った時間。
    { name: '道が待った', path: '/wait', result: 'ok', status: 200, waited: 250 },
    { name: '道が待ってから断った', path: '/wait-refuse', result: 'refused', status: 400, waited: 15 },
    { name: '道が待ってから Error を投げた', path: '/wait-throw', result: 'failed', status: 500, waited: 40 },
    { name: '道のあいだに、時計が戻った（負にしない）', path: '/back', result: 'ok', status: 200, waited: 0 },
  ];
  /** 入口が断った道筋（止めた・送り元）。 */
  const atEntry = (c: Case) => c.result === 'halted' || c.status === 403;

  test('どの道筋でも、ちょうど1点。機能の名前・結果・状態の番号・待った時間', async () => {
    const results = new Set<string>();
    for (const c of CASES) {
      const { res, points } = await ask(c.path, c.init, c.halt);
      expect(res.status, c.name).toBe(c.status);
      expect(points, c.name).toStrictEqual([{ indexes: [c.feature ?? 'health'], blobs: [c.result, String(c.status)], doubles: [c.waited ?? 0] }]);
      results.add(c.result);
    }
    // 表は、結果の4つの種類の、全部を含む。
    expect(results).toStrictEqual(new Set(USAGE_RESULTS));
  });

  test('道が、Error でない値を投げた：failed・500 で、1点。投げた値は、そのまま外へ（数える先が投げても・縛りを読むと投げても・無くても、変わらない）', async () => {
    for (const sink of SINKS) {
      const points: Point[] = [];
      now = 1_800_000_000_000;
      await expect(app.request(`${HERE}/throw-value`, {}, envOf(undefined, sink, points)), sink).rejects.toBe(MARK);
      expect(points, sink).toStrictEqual(sink === 'record' ? [{ indexes: ['health'], blobs: ['failed', '500'], doubles: [30] }] : []);
    }
  });

  test('止める切り替えを読む所で落ちても、1点（failed・500。待った時間は、時計がどう進んでも 0）。入口は、通った、と覚える', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    step = 1000;
    // 載せた先の値は、読んでも投げない。作り物の値で、入口の、どこから出ても1点であることを見る。
    const values: readonly unknown[] = [new Error(MARK), MARK];
    for (const thrown of values) {
      const points: Point[] = [];
      const env = Object.defineProperty(envOf(undefined, 'record', points), 'HALT', {
        get() {
          throw thrown;
        },
      });
      const request = new Request(`${HERE}/ok`);
      if (thrown instanceof Error) expect((await app.request(request, undefined, env)).status).toBe(500);
      else await expect(app.request(request, undefined, env)).rejects.toBe(MARK);
      expect(points).toStrictEqual([{ indexes: ['health'], blobs: ['failed', '500'], doubles: [0] }]);
      expect(passedEntry(request)).toBe(true);
    }
  });

  test('結果と状態の番号は、道の終わり方で決める：Error を投げたら、受け止めの答えによらず failed。Error でない値を投げたら、置いた答えによらず failed・500', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // 落ちたときの受け止めが、500 番台でない答えを返す振り分け（Error を投げたかは、状態の番号でなく、c.error で見る）。
    const lenient = new Hono<{ Bindings: UsageBindings }>()
      .get('/throw', entry({ feature: 'health', who: 'anyone' }), () => {
        throw new Error(MARK);
      })
      .get('/set-then-throw', entry({ feature: 'health', who: 'anyone' }), (c) => {
        // 答えを置いてから、Error でない値を投げる（置いた答えは、返らない。Worker の入口が 500 を作る）。
        c.res = c.json({ ran: true }, 200);
        const thrown: unknown = MARK;
        throw thrown;
      })
      .onError(() => refusal('bad-request'));
    const thrown: Point[] = [];
    const res = await lenient.request(`${HERE}/throw`, {}, envOf(undefined, 'record', thrown));
    expect(res.status).toBe(400);
    expect(thrown).toStrictEqual([{ indexes: ['health'], blobs: ['failed', '400'], doubles: [0] }]);
    const set: Point[] = [];
    await expect(lenient.request(`${HERE}/set-then-throw`, {}, envOf(undefined, 'record', set))).rejects.toBe(MARK);
    expect(set).toStrictEqual([{ indexes: ['health'], blobs: ['failed', '500'], doubles: [0] }]);
  });

  test('入口が断ったときの待った時間は、時計がどう進んでも 0。道のあとは、入口に入ってから、道を出るまで（0 より大きい）', async () => {
    step = 1000;
    for (const c of CASES) {
      const { points } = await ask(c.path, c.init, c.halt);
      const waited = points[0]?.doubles[0];
      if (atEntry(c) || c.path === '/back') expect(waited, c.name).toBe(0);
      else expect(waited, c.name).toBeGreaterThan(0);
    }
  });

  test('本当の時計でも、待った時間は、0 以上の整数。入口が断ったときは 0', async () => {
    vi.restoreAllMocks();
    const cases: readonly Case[] = [...CASES, { name: '道が、本当に待った', path: '/sleep', result: 'ok', status: 200 }];
    for (const c of cases) {
      const { points } = await ask(c.path, c.init, c.halt);
      const waited = points[0]?.doubles[0];
      expect(Number.isInteger(waited), c.name).toBe(true);
      expect(waited, c.name).toBeGreaterThanOrEqual(0);
      if (atEntry(c)) expect(waited, c.name).toBe(0);
    }
  });

  test('数える先が投げても・縛りを読むと投げても・無くても、答え（状態・種類・本文）と、落ちたときの記録は、同じ', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const c of CASES) {
      const seen = new Set<string>();
      for (const sink of SINKS) {
        error.mockClear();
        const { res } = await ask(c.path, c.init, c.halt, sink);
        expect(res.status, `${c.name} ${sink}`).toBe(c.status);
        seen.add(JSON.stringify([res.status, res.headers.get('content-type'), await res.text(), error.mock.calls.length]));
      }
      expect(seen.size, c.name).toBe(1);
    }
  });

  test('点には、要求の中の字（アドレス・問い合わせの文字・ヘッダー・本文・投げた値）が入らない。点の値は、決めた集まりの中だけ', async () => {
    const MARKED: Record<string, string> = { 'user-agent': MARK, cookie: `${MARK}=${MARK}`, authorization: `Bearer ${MARK}`, 'cf-connecting-ip': MARK, 'x-mark': MARK };
    const names: readonly string[] = [...API_FEATURES, OTHER];
    const all: Point[] = [];
    const cases: readonly Case[] = [...CASES, { name: 'ほかの出どころ（目印入り）からの POST', path: '/created', init: { method: 'POST', headers: { origin: `https://${MARK}.example` } }, result: 'refused', status: 403 }];
    for (const c of cases) {
      const headers = { ...Object.fromEntries(new Headers(c.init?.headers).entries()), ...MARKED };
      const payload = typeof c.init?.body === 'string' ? c.init.body.replace('"x"', `"${MARK}"`) : c.init?.body;
      const { res, points } = await ask(`${c.path}?q=${MARK}&${MARK}=1`, { ...c.init, headers, body: payload }, c.halt);
      expect(res.status, c.name).toBe(c.status);
      expect(points, c.name).toHaveLength(1);
      all.push(...points);
    }
    // 道が Error でない値（目印）を投げた。
    const thrown: Point[] = [];
    await expect(app.request(`${HERE}/throw-value?q=${MARK}`, { headers: MARKED }, envOf(undefined, 'record', thrown))).rejects.toBe(MARK);
    all.push(...thrown);
    expect(all).toHaveLength(cases.length + 1);
    expect(JSON.stringify(all)).not.toContain(MARK);
    expect(JSON.stringify(all)).not.toContain('3b9d');
    for (const point of all) {
      const name = JSON.stringify(point);
      expect(Object.keys(point).sort(), name).toStrictEqual(['blobs', 'doubles', 'indexes']);
      expect(point.indexes, name).toHaveLength(1);
      expect(names, name).toContain(point.indexes[0]);
      expect(point.blobs, name).toHaveLength(2);
      expect(USAGE_RESULTS, name).toContain(point.blobs[0]);
      expect(point.blobs[1], name).toMatch(/^[1-5]\d\d$/);
      expect(point.doubles, name).toHaveLength(1);
      expect(Number.isInteger(point.doubles[0]), name).toBe(true);
      expect(point.doubles[0], name).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('入口を通った要求か（passedEntry。DK-0066）', () => {
  const app = new Hono()
    .get('/ok', entry({ feature: 'health', who: 'anyone' }), (c) => c.json({ ran: 'ok' }))
    .post('/ok', entry({ feature: 'health', who: 'anyone' }), (c) => c.json({ ran: 'POST ok' }))
    .get('/throw', entry({ feature: 'health', who: 'anyone' }), () => {
      throw new Error('x');
    })
    .get('/throw-value', entry({ feature: 'health', who: 'anyone' }), () => {
      const thrown: unknown = 'x';
      throw thrown;
    })
    .get('/plain', (c) => c.json({ ran: 'plain' }))
    .notFound(() => refusal('not-found'))
    .onError(() => refusal('failed'));
  const ask = (path: string, init: RequestInit = {}) => new Request(`${HERE}${path}`, init);

  test('入口を通った要求は true（答えた・HEAD・道が落ちた）。送る前は false', async () => {
    const cases: [Request, number][] = [
      [ask('/ok'), 200],
      [ask('/ok', { method: 'HEAD' }), 200],
      [ask('/ok', { method: 'POST', headers: { origin: HERE } }), 200],
      [ask('/throw'), 500],
    ];
    for (const [request, status] of cases) {
      const name = `${request.method} ${request.url}`;
      expect(passedEntry(request), name).toBe(false);
      expect((await app.fetch(request, QUIET)).status, name).toBe(status);
      expect(passedEntry(request), name).toBe(true);
    }
    const thrown = ask('/throw-value');
    await expect(app.fetch(thrown, QUIET)).rejects.toBe('x');
    expect(passedEntry(thrown)).toBe(true);
  });

  test('入口が断った要求（止める切り替え・送り元）も true', async () => {
    const cases: [Request, Record<string, string>, number][] = [
      [ask('/ok'), { HALT: 'all' }, 503],
      [ask('/ok'), { HALT: 'health' }, 503],
      [ask('/ok', { method: 'POST' }), { HALT: 'all' }, 503],
      [ask('/ok', { headers: { 'sec-fetch-site': 'cross-site' } }), {}, 403],
      [ask('/ok', { method: 'POST' }), {}, 403],
      [ask('/ok', { method: 'POST', headers: { origin: 'https://evil.example' } }), {}, 403],
    ];
    for (const [request, env, status] of cases) {
      const name = `${request.method} ${JSON.stringify(env)}`;
      expect((await app.fetch(request, env)).status, name).toBe(status);
      expect(passedEntry(request), name).toBe(true);
    }
  });

  test('入口を通っていない要求（無い道・受けない方法・入口の無い道）は false', async () => {
    const cases: [Request, number][] = [
      [ask('/nope'), 404],
      [ask('/ok/extra'), 404],
      [ask('/ok', { method: 'DELETE' }), 404],
      [ask('/plain'), 200],
    ];
    for (const [request, status] of cases) {
      const name = `${request.method} ${request.url}`;
      expect((await app.fetch(request)).status, name).toBe(status);
      expect(passedEntry(request), name).toBe(false);
    }
  });

  test('別の要求は、同じアドレス・同じ中身でも、写し（clone・new Request）でも false', async () => {
    const init = { method: 'POST', headers: { origin: HERE, 'x-a': '1' }, body: '{}' };
    const request = ask('/ok', init);
    const copy = request.clone();
    const wrapped = new Request(request);
    const twin = ask('/ok', init);
    expect((await app.fetch(request, QUIET)).status).toBe(200);
    expect(passedEntry(request)).toBe(true);
    expect(passedEntry(copy)).toBe(false);
    expect(passedEntry(wrapped)).toBe(false);
    expect(passedEntry(twin)).toBe(false);
    // 別の要求は、送れば、それで true になる（前の要求とは、かかわりなく）。
    expect((await app.fetch(twin, QUIET)).status).toBe(200);
    expect(passedEntry(twin)).toBe(true);
    expect(passedEntry(copy)).toBe(false);
  });
});

describe('あとでよい道（entry の later。DK-0067）', () => {
  type Point = { indexes: string[]; blobs: string[]; doubles: number[] };
  const SAME = { origin: HERE, 'sec-fetch-site': 'same-origin' };
  const ran: string[] = [];
  const app = new Hono<{ Bindings: HaltBindings & UsageBindings }>()
    .get('/plain', entry({ feature: 'health', who: 'anyone' }), (c) => {
      ran.push('plain');
      return c.json({ ran: 'plain' });
    })
    .get('/later', entry({ feature: 'health', who: 'anyone', later: true }), (c) => {
      ran.push('later');
      return c.json({ ran: 'later' });
    })
    .post('/later', entry({ feature: 'health', who: 'anyone', later: true }), (c) => {
      ran.push('later-post');
      return c.json({ ran: 'later-post' });
    })
    .get('/admin', entry({ feature: 'health', who: 'anyone', open: 'maintenance' }), (c) => c.json({ ran: 'admin' }))
    .get('/always', entry({ feature: 'health', who: 'anyone', open: 'always' }), (c) => c.json({ ran: 'always' }));
  beforeEach(() => {
    ran.length = 0;
  });
  const INITS: readonly RequestInit[] = [{}, { method: 'HEAD' }, { method: 'POST', headers: SAME }];

  test('later が入っていれば、あとでよい道だけが休む（503・feature-resting。道の中身は、走らない）。ほかの道は、答える', async () => {
    for (const halt of ['later', 'LATER', 'ｌａｔｅｒ', 'later\n']) {
      for (const init of INITS) {
        const res = await app.request(`${HERE}/later`, init, { HALT: halt });
        expect(res.status, halt).toBe(503);
        if (init.method !== 'HEAD') expect(await res.json(), halt).toStrictEqual({ error: 'feature-resting' });
      }
      for (const path of ['/plain', '/admin', '/always']) expect((await app.request(`${HERE}${path}`, {}, { ...QUIET, HALT: halt })).status, path).toBe(200);
    }
    expect(ran).toStrictEqual(Array.from({ length: 4 }, () => 'plain'));
  });

  test('later が無いあいだ、あとでよい道は、ふつうの道と同じ（答える・site と all では maintenance・機能の名前では feature-stopped）', async () => {
    const rows: readonly [string | undefined, number, string | null][] = [
      [undefined, 200, null],
      ['off', 200, null],
      ['site', 503, 'maintenance'],
      ['all', 503, 'maintenance'],
      ['health', 503, 'feature-stopped'],
      // 機能の名前で止めていれば、later と一緒でも、止めた、と答える（休んだ、とは、別の名前）。
      ['later health', 503, 'feature-stopped'],
      // site が、先（later と一緒でも、maintenance）。
      ['later site', 503, 'maintenance'],
      // 読めない値は、全部を止める。
      ['later nope', 503, 'maintenance'],
    ];
    for (const [halt, status, error] of rows) {
      const res = await app.request(`${HERE}/later`, {}, { ...QUIET, ...(halt === undefined ? {} : { HALT: halt }) });
      expect(res.status, String(halt)).toBe(status);
      expect(await res.json(), String(halt)).toStrictEqual(error === null ? { ran: 'later' } : { error });
    }
    expect(ran).toStrictEqual(['later', 'later']);
  });

  test('休んだ要求も、1点を数える（halted・503・待った時間 0）。休むかは、送り元の確かめより、先', async () => {
    const points: Point[] = [];
    const env = {
      ...QUIET,
      HALT: 'later',
      USAGE: {
        writeDataPoint(point: Point) {
          points.push(structuredClone(point));
        },
      },
    };
    expect((await app.request(`${HERE}/later`, {}, env)).status).toBe(503);
    // ほかのサイトからの要求にも、休んでいる、と答える（切り替えは、送り元より先に見る）。
    expect((await app.request(`${HERE}/later`, { headers: { 'sec-fetch-site': 'cross-site' } }, env)).status).toBe(503);
    expect((await app.request(`${HERE}/later`, { method: 'POST' }, env)).status).toBe(503);
    expect((await app.request(`${HERE}/plain`, {}, env)).status).toBe(200);
    expect(points).toStrictEqual([
      { indexes: ['health'], blobs: ['halted', '503'], doubles: [0] },
      { indexes: ['health'], blobs: ['halted', '503'], doubles: [0] },
      { indexes: ['health'], blobs: ['halted', '503'], doubles: [0] },
      { indexes: ['health'], blobs: ['ok', '200'], doubles: [expect.any(Number)] },
    ]);
    expect(ran).toStrictEqual(['plain']);
  });

  test('名乗りは、entryOf で読める。open と later は、一緒に名乗れない（型が止める）。later は、true だけ', () => {
    expect(entryOf(entry({ feature: 'health', who: 'anyone', later: true }))).toStrictEqual({ feature: 'health', who: 'anyone', later: true });
    entry({ feature: 'health', who: 'anyone', open: 'maintenance' });
    // @ts-expect-error open と later は、一緒に名乗れない。
    entry({ feature: 'health', who: 'anyone', open: 'always', later: true });
    // @ts-expect-error open と later は、一緒に名乗れない。
    entry({ feature: 'health', who: 'anyone', open: 'maintenance', later: true });
    // @ts-expect-error later は、true だけ（あとでよくない道は、書かない）。
    entry({ feature: 'health', who: 'anyone', later: false });
    // 変数で渡しても、一緒には名乗れない（その場で書いた値だけを止める型に、なっていない）。
    const always = { feature: 'health', who: 'anyone', open: 'always', later: true } as const;
    const maintenance = { feature: 'health', who: 'anyone', open: 'maintenance', later: true } as const;
    // @ts-expect-error open と later は、一緒に名乗れない。
    entry(always);
    // @ts-expect-error open と later は、一緒に名乗れない。
    entry(maintenance);
  });
});
