import { API_FEATURES, type ApiFeature } from '@eliterundb/api-contract';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { describe, expect, expectTypeOf, test } from 'vitest';
import { entry, entryOf, fromOwnPage } from './entry.ts';
import { refusal, reportFailure } from './refuse.ts';

// 道の入口（DK-0064）。送り元の確かめ（SEC-DEC-0018 の2）と、道の名乗りと、止める切り替え（DK-0065）。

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
    .get('/r', entry({ feature: 'health' }), (c) => {
      ran.push('GET');
      return c.json({ ran: true });
    })
    .post('/r', entry({ feature: 'health' }), (c) => {
      ran.push('POST');
      return c.json({ ran: true });
    });
  const ask = (method: string, headers: Record<string, string>) => app.request(`${HERE}/r`, { method, headers });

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
      const declared = { feature };
      const gate = entry(declared);
      expect(entryOf(gate)).toEqual({ feature });
      // 同じ名乗りでも、別々に作った入口は、別のもの。
      expect(entry({ feature })).not.toBe(gate);
    }
  });

  test('ほかの関数と、関数でない値には、undefined', () => {
    const gate = entry({ feature: 'health' });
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
    .get('/plain', entry({ feature: 'health' }), (c) => {
      ran.push('plain');
      return c.json({ ran: 'plain' });
    })
    .get('/maintenance', entry({ feature: 'health', open: 'maintenance' }), (c) => {
      ran.push('maintenance');
      return c.json({ ran: 'maintenance' });
    })
    .get('/always', entry({ feature: 'health', open: 'always' }), (c) => {
      ran.push('always');
      return c.json({ ran: 'always' });
    })
    .get('/other', entry({ feature: OTHER }), (c) => {
      ran.push('other');
      return c.json({ ran: 'other' });
    })
    .post('/plain', entry({ feature: 'health' }), (c) => {
      ran.push('POST plain');
      return c.json({ ran: 'POST plain' });
    })
    .notFound(() => refusal('not-found'))
    .onError((error) => {
      reportFailure(error);
      return refusal('failed');
    });
  const ask = (path: string, init: RequestInit = {}, halt?: string) => app.request(`${HERE}${path}`, init, halt === undefined ? {} : { HALT: halt });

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

  test('Worker に渡される値が無いときは（c.env が無い）、今までどおり', async () => {
    for (const route of ROUTES) {
      ran.length = 0;
      const res = await app.request(`${HERE}/${route}`);
      expect(res.status, route).toBe(200);
      expect(ran, route).toEqual([route]);
    }
    expect((await app.request(`${HERE}/plain`, { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    expect((await app.request(`${HERE}/plain`, {}, { OTHER: 'x' })).status).toBe(200);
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
    const other = new Hono<{ Bindings: { OTHER: string } }>().get('/x', entry({ feature: 'health' }), (c) => {
      expectTypeOf(c.env.OTHER).toEqualTypeOf<string>();
      return c.json({ other: c.env.OTHER });
    });
    expect(await (await other.request(`${HERE}/x`, {}, { OTHER: 'o' })).json()).toStrictEqual({ other: 'o' });
    const withHalt: { OTHER: string } = Object.assign({ OTHER: 'o' }, { HALT: 'all' });
    expect((await other.request(`${HERE}/x`, {}, withHalt)).status).toBe(503);
    const bare = new Hono().get('/x', entry({ feature: 'health' }), (c) => c.json({ ran: true }));
    expect((await bare.request(`${HERE}/x`)).status).toBe(200);
    expect((await bare.request(`${HERE}/x`, {}, { HALT: 'site' })).status).toBe(503);
  });

  test('名乗りの open は、entryOf で読める', () => {
    expect(entryOf(entry({ feature: 'health', open: 'always' }))).toStrictEqual({ feature: 'health', open: 'always' });
    expect(entryOf(entry({ feature: 'health', open: 'maintenance' }))).toStrictEqual({ feature: 'health', open: 'maintenance' });
    expect(entryOf(entry({ feature: 'health' }))).toStrictEqual({ feature: 'health' });
  });
});
