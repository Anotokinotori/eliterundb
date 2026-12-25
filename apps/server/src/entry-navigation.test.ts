import { Hono } from 'hono';
import { describe, expect, expectTypeOf, test } from 'vitest';
import { entry, type EntryBindings, entryOf, navigated } from './entry.ts';
import { QUIET } from './fake-stops.ts';
import type { Who } from './login/admit.ts';

// ほかのサイトから、ブラウザが移ってくる道（入口の `from: 'navigation'`。DK-0064・DK-0071）。

const HERE = 'https://app.example';
const URL_HERE = `${HERE}/api/login/discord/callback?code=abc&state=xyz`;

describe('ページの移動として来た要求か（navigated）', () => {
  // 期待は、entry.ts の注釈の4行から、ここで別に書き起こす（本体の式を写さない）。
  // 方法・Sec-Fetch-Mode・Sec-Fetch-Dest・Origin の、それぞれが「通す」と言うときだけ、通る。
  const METHODS: readonly [string, boolean][] = [
    ['GET', true],
    ['HEAD', false],
    ['POST', false],
    ['PUT', false],
    ['PATCH', false],
    ['DELETE', false],
    ['OPTIONS', false],
    ['get', false],
  ];
  const MODES: readonly [string | null, boolean][] = [
    [null, true],
    ['navigate', true],
    ['cors', false],
    ['no-cors', false],
    ['same-origin', false],
    ['websocket', false],
    ['', false],
    ['Navigate', false],
    ['navigate, cors', false],
  ];
  const DESTS: readonly [string | null, boolean][] = [
    [null, true],
    ['document', true],
    ['empty', false],
    ['iframe', false],
    ['frame', false],
    ['embed', false],
    ['object', false],
    ['image', false],
    ['script', false],
    ['style', false],
    ['fencedframe', false],
    ['', false],
    ['Document', false],
  ];
  const ORIGINS: readonly [string | null, boolean][] = [
    [null, true],
    [HERE, true],
    ['https://discord.com', false],
    ['https://evil.example', false],
    ['https://sub.app.example', false],
    ['http://app.example', false],
    ['https://app.example:8443', false],
    ['null', false],
    ['', false],
  ];

  test('方法 × Sec-Fetch-Mode × Sec-Fetch-Dest × Origin の、全部の組み合わせ', () => {
    let seen = 0;
    let passed = 0;
    for (const [method, methodOk] of METHODS) {
      for (const [mode, modeOk] of MODES) {
        for (const [dest, destOk] of DESTS) {
          for (const [origin, originOk] of ORIGINS) {
            const expected = methodOk && modeOk && destOk && originOk;
            expect(navigated(method, URL_HERE, { origin, mode, dest }), JSON.stringify({ method, mode, dest, origin })).toBe(expected);
            seen++;
            if (expected) passed++;
          }
        }
      }
    }
    expect(seen).toBe(8 * 9 * 13 * 9);
    // 通るのは、GET で、ほかの3つが、それぞれ「無い」か「決めた値」のとき（2 × 2 × 2）。
    expect(passed).toBe(8);
  });

  test('Sec-Fetch-Site は、見ない（どこから移ってきても、同じ）', () => {
    for (const site of ['cross-site', 'same-site', 'same-origin', 'none', 'nope']) {
      const sent = { origin: null, mode: 'navigate', dest: 'document', site };
      expect(navigated('GET', URL_HERE, sent), site).toBe(true);
      expect(navigated('GET', URL_HERE, { ...sent, dest: 'iframe' }), site).toBe(false);
    }
  });

  // ブラウザが付ける値は、Fetch Metadata の決まりから書いた（ブラウザでは、見ていない。DK-0071 の未確認）。
  test('場面ごとの、ヘッダーの組み合わせ', () => {
    const cases: readonly [string, string, { origin: string | null; mode: string | null; dest: string | null }, boolean][] = [
      ['Discord から、ページが移ってきた', 'GET', { origin: null, mode: 'navigate', dest: 'document' }, true],
      ['本人が、アドレスを開いた・読み込み直した', 'GET', { origin: null, mode: 'navigate', dest: 'document' }, true],
      ['送り元を言わないブラウザ・ブラウザでない道具', 'GET', { origin: null, mode: null, dest: null }, true],
      ['ほかのサイトのページが、裏で送った（fetch）', 'GET', { origin: 'https://evil.example', mode: 'cors', dest: 'empty' }, false],
      ['ほかのサイトのページが、裏で送った（no-cors の fetch）', 'GET', { origin: null, mode: 'no-cors', dest: 'empty' }, false],
      ['ほかのサイトのページの、画像', 'GET', { origin: null, mode: 'no-cors', dest: 'image' }, false],
      ['ほかのサイトのページの、スクリプト', 'GET', { origin: null, mode: 'no-cors', dest: 'script' }, false],
      ['ほかのサイトのページの、枠の中', 'GET', { origin: null, mode: 'navigate', dest: 'iframe' }, false],
      ['自分の画面が、裏で送った（fetch）', 'GET', { origin: null, mode: 'cors', dest: 'empty' }, false],
      ['自分の画面が、裏で送った（同じ出どころだけの fetch）', 'GET', { origin: null, mode: 'same-origin', dest: 'empty' }, false],
      ['ほかのサイトのフォームの送信', 'POST', { origin: 'https://evil.example', mode: 'navigate', dest: 'document' }, false],
      ['自分の画面のフォームの送信', 'POST', { origin: HERE, mode: 'navigate', dest: 'document' }, false],
      ['HEAD', 'HEAD', { origin: null, mode: null, dest: null }, false],
    ];
    for (const [name, method, sent, expected] of cases) expect(navigated(method, URL_HERE, sent), name).toBe(expected);
  });

  test('Origin は、要求の届いたアドレスの出どころと比べる', () => {
    const sent = (origin: string) => ({ origin, mode: 'navigate', dest: 'document' });
    expect(navigated('GET', 'http://localhost:8280/api/x', sent('http://localhost:8280'))).toBe(true);
    expect(navigated('GET', 'http://localhost:8280/api/x', sent('http://localhost'))).toBe(false);
    expect(navigated('GET', 'https://APP.example:443/api/x', sent(HERE))).toBe(true);
    expect(navigated('GET', `${HERE}/api/x`, sent(`${HERE}/`))).toBe(false);
  });
});

describe('ほかのサイトから移ってくる、と名乗った道（entry の from）', () => {
  type Point = { indexes: string[]; blobs: string[]; doubles: number[] };
  const ran: string[] = [];
  const mark = (name: string) => {
    ran.push(name);
    return Response.json({ ran: name });
  };
  const app = new Hono<{ Bindings: EntryBindings }>()
    .get('/back', entry({ feature: 'health', who: 'anyone', from: 'navigation' }), () => mark('back'))
    .post('/back', entry({ feature: 'health', who: 'anyone', from: 'navigation' }), () => mark('back-post'))
    .get('/open', entry({ feature: 'health', who: 'anyone', from: 'navigation', open: 'maintenance' }), () => mark('open'))
    .get('/own', entry({ feature: 'health', who: 'anyone' }), () => mark('own'));
  const watching = (rest: EntryBindings = {}) => {
    const points: Point[] = [];
    return { points, env: { ...QUIET, USAGE: { writeDataPoint: (point: Point) => void points.push(structuredClone(point)) }, ...rest } as EntryBindings };
  };
  const ask = (path: string, init: RequestInit, env: EntryBindings = {}) => app.request(`${HERE}${path}`, init, { ...QUIET, ...env });
  const CROSS_NAVIGATION = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };

  test('ほかのサイトからの、ページの移動を、通す（名乗っていない道は、同じ要求を、cross-origin で断る）', async () => {
    ran.length = 0;
    const res = await ask('/back', { headers: CROSS_NAVIGATION });
    expect(res.status).toBe(200);
    expect(await res.json()).toStrictEqual({ ran: 'back' });
    const own = await ask('/own', { headers: CROSS_NAVIGATION });
    expect(own.status).toBe(403);
    expect(await own.json()).toStrictEqual({ error: 'cross-origin' });
    expect(ran).toStrictEqual(['back']);
  });

  test('ページの移動でない要求は、cross-origin で断る。道の中身は、走らない（裏で送った要求・画像・枠の中・HEAD・POST・ほかの出どころを名乗る要求）', async () => {
    const refused: readonly [string, Record<string, string>][] = [
      ['GET', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty', origin: 'https://evil.example' }],
      ['GET', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' }],
      ['GET', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'iframe' }],
      ['GET', { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }],
      ['GET', { 'sec-fetch-mode': 'cors' }],
      ['GET', { 'sec-fetch-dest': 'empty' }],
      ['GET', { origin: 'https://evil.example' }],
      ['GET', { origin: 'null' }],
      ['HEAD', CROSS_NAVIGATION],
      ['HEAD', {}],
      ['POST', CROSS_NAVIGATION],
      ['POST', { origin: HERE, 'sec-fetch-site': 'same-origin' }],
      ['POST', {}],
    ];
    for (const [method, headers] of refused) {
      ran.length = 0;
      const { points, env } = watching();
      const res = await ask('/back', { method, headers }, env);
      const name = `${method} ${JSON.stringify(headers)}`;
      expect(res.status, name).toBe(403);
      expect(await res.text(), name).toBe(method === 'HEAD' ? '' : '{"error":"cross-origin"}');
      expect(ran, name).toStrictEqual([]);
      expect(points, name).toStrictEqual([{ indexes: ['health'], blobs: ['refused', '403'], doubles: [0] }]);
    }
  });

  test('送り元を言わない GET・本人が開いた GET は、通す', async () => {
    for (const headers of [{}, { 'sec-fetch-site': 'none', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }, { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }, { origin: HERE }] as Record<string, string>[]) {
      expect((await ask('/back', { headers })).status, JSON.stringify(headers)).toBe(200);
    }
  });

  test('止める切り替えは、送り元より、先に見る（名乗っても、変わらない）。open を名乗らなければ、site でも、止まる', async () => {
    const cases: readonly [string, string, number, unknown][] = [
      ['all', '/back', 503, { error: 'maintenance' }],
      ['site', '/back', 503, { error: 'maintenance' }],
      ['health', '/back', 503, { error: 'feature-stopped' }],
      ['all', '/open', 503, { error: 'maintenance' }],
      ['health', '/open', 503, { error: 'feature-stopped' }],
      ['site', '/open', 200, { ran: 'open' }],
      ['later', '/back', 200, { ran: 'back' }],
    ];
    for (const [HALT, path, status, body] of cases) {
      const { points, env } = watching({ HALT });
      const res = await ask(path, { headers: CROSS_NAVIGATION }, env);
      expect(res.status, `${HALT} ${path}`).toBe(status);
      expect(await res.json(), `${HALT} ${path}`).toStrictEqual(body);
      expect(points.map((point) => point.blobs), `${HALT} ${path}`).toStrictEqual([[status === 200 ? 'ok' : 'halted', String(status)]]);
    }
    // 止めているときは、ページの移動でない要求にも、止めている、と答える。
    const res = await ask('/back', { method: 'POST', headers: { origin: 'https://evil.example' } }, { HALT: 'all' });
    expect(await res.json()).toStrictEqual({ error: 'maintenance' });
  });

  test('名乗りは、entryOf で読める。名乗れるのは、navigation だけで、who が anyone の道だけ（型が止める）', () => {
    expect(entryOf(entry({ feature: 'health', who: 'anyone', from: 'navigation' }))).toStrictEqual({ feature: 'health', who: 'anyone', from: 'navigation' });
    expect(entryOf(entry({ feature: 'health', who: 'anyone' }))?.from).toBeUndefined();
    expectTypeOf(entryOf(entry({ feature: 'health', who: 'anyone', from: 'navigation', open: 'maintenance' }))?.from).toEqualTypeOf<'navigation' | undefined>();
    // @ts-expect-error 決めた名乗りでない。
    entry({ feature: 'health', who: 'anyone', from: 'own-page' });
    // @ts-expect-error 決めた名乗りでない。
    entry({ feature: 'health', who: 'anyone', from: true });
    // @ts-expect-error ログインの要る道は、名乗れない。
    entry({ feature: 'session', who: 'signed-in', from: 'navigation' });
    // @ts-expect-error 入室の要る道は、名乗れない。
    entry({ feature: 'session', who: 'reader', from: 'navigation' });
    // @ts-expect-error 入室の要る道は、名乗れない。
    entry({ feature: 'session', who: 'member', from: 'navigation' });
    // 変数で渡しても、名乗れない。
    const signedIn = { feature: 'session', who: 'signed-in', from: 'navigation' } as const;
    // @ts-expect-error ログインの要る道は、名乗れない。
    entry(signedIn);
    // 通す相手が、型で1つに決まらないとき（どれにもなりうる）も、名乗れない。
    const some = 'anyone' as Who;
    // @ts-expect-error 通す相手が、anyone と決まっていない。
    entry({ feature: 'session', who: some, from: 'navigation' });
  });
});
