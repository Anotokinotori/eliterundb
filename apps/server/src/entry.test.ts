import { API_FEATURES } from '@eliterundb/api-contract';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { describe, expect, test } from 'vitest';
import { entry, entryOf, fromOwnPage } from './entry.ts';

// 道の入口（DK-0064）。送り元の確かめ（SEC-DEC-0018 の2）と、道の名乗り。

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
