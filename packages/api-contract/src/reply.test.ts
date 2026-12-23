import { describe, expect, expectTypeOf, test } from 'vitest';
import { REFUSALS, isRefusalCode, refusalBody, type RefusalCode } from './refusals.ts';
import { readReply, type ApiReply, type RefusedCode, type ReplySource } from './reply.ts';

// 答えの読み分け（DK-0064）。だれが返した答えでも（サーバーのプログラム・載せた先・画面のファイル）、4つのどれかに読む。
// にせの答え（`ReplySource` の形だけのもの）と、本物の `Response` の両方で見る。

/** にせの答え。本文を読んだ回数を数える。`body` が Error なら、本文を読むと、それを投げる。 */
class Fake implements ReplySource {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  reads = 0;
  readonly #body: string | Error;
  readonly #sync: boolean;

  constructor(status: number, headers: Readonly<Record<string, string>> = {}, body: string | Error = '', options: { readonly sync?: boolean } = {}) {
    this.status = status;
    // 本物のヘッダーと同じく、名前の大文字・小文字を見ない（値の前後の空白は、本物と違い、そのまま返す）。
    const byName = new Map(Object.entries(headers).map(([name, value]) => [name.toLowerCase(), value]));
    this.headers = { get: (name) => byName.get(name.toLowerCase()) ?? null };
    this.#body = body;
    this.#sync = options.sync ?? false;
  }

  text(): Promise<string> {
    this.reads++;
    const body = this.#body;
    if (body instanceof Error) {
      if (this.#sync) throw body;
      return Promise.reject(body);
    }
    return Promise.resolve(body);
  }
}

const JSON_TYPE = { 'content-type': 'application/json' };
const HTML_TYPE = { 'content-type': 'text/html; charset=utf-8' };
const HTML = '<!doctype html><html><body>EliteRunDB</body></html>';
/** 読まれたら落ちる本文。 */
const MUST_NOT_READ = new Error('本文を読んではいけない');

/** 本物の答え（本文を読んだかは、`bodyUsed` で分かる）。 */
const realOf = (body: string | null, init: ResponseInit) => new Response(body, init);

describe('429', () => {
  test('本文が何でも（断りの形でも・HTML でも）、busy。本文は読まない', async () => {
    for (const [headers, body] of [
      [JSON_TYPE, '{"error":"bad-request"}'],
      [JSON_TYPE, '{"error":"maintenance"}'],
      [JSON_TYPE, '{"error":"feature-stopped"}'],
      [JSON_TYPE, '{"status":"ok"}'],
      [HTML_TYPE, HTML],
      [{}, ''],
    ] as const) {
      const fake = new Fake(429, headers, MUST_NOT_READ);
      expect(await readReply(fake), body).toStrictEqual({ type: 'busy', retryAfterMs: null });
      expect(fake.reads, body).toBe(0);
      const real = realOf(body, { status: 429, headers });
      expect(await readReply(real), body).toStrictEqual({ type: 'busy', retryAfterMs: null });
      expect(real.bodyUsed, body).toBe(false);
    }
  });

  test('Retry-After の、秒で書いた値（7桁まで）だけを、ミリ秒にして読む', async () => {
    const cases: [string | undefined, number | null][] = [
      ['120', 120_000],
      ['0', 0],
      ['1', 1000],
      ['9999999', 9_999_999_000],
      ['0000001', 1000],
      // 8桁は、読まない。
      ['10000000', null],
      ['00000001', null],
      ['1.5', null],
      ['-1', null],
      ['+1', null],
      ['1e3', null],
      ['0x10', null],
      ['1 2', null],
      ['Wed, 21 Oct 2015 07:28:00 GMT', null],
      ['', null],
      [undefined, null],
    ];
    for (const [value, expected] of cases) {
      const headers = value === undefined ? JSON_TYPE : { ...JSON_TYPE, 'Retry-After': value };
      expect(await readReply(new Fake(429, headers, '{}')), String(value)).toStrictEqual({ type: 'busy', retryAfterMs: expected });
      expect(await readReply(realOf('{}', { status: 429, headers })), String(value)).toStrictEqual({ type: 'busy', retryAfterMs: expected });
    }
    // 本物のヘッダーには入らない字（全角の数字）は、にせの答えで。
    expect(await readReply(new Fake(429, { 'retry-after': '１２' }))).toStrictEqual({ type: 'busy', retryAfterMs: null });
  });

  test('Retry-After の前後の空白は、読み飛ばす（本物のヘッダーは、空白を落としてから返す）', async () => {
    for (const value of [' 7', '7 ', ' 7 ', '\t7\t']) {
      expect(await readReply(new Fake(429, { 'retry-after': value })), JSON.stringify(value)).toStrictEqual({ type: 'busy', retryAfterMs: 7000 });
    }
  });
});

describe('500 番台', () => {
  test('503 のほかは、本文が何でも（止めている、の断りの形でも）、offline。本文は読まない', async () => {
    for (const status of [500, 501, 502, 504, 520, 530, 599]) {
      for (const [headers, body] of [
        [JSON_TYPE, '{"error":"bad-request"}'],
        [JSON_TYPE, '{"error":"failed"}'],
        [JSON_TYPE, '{"error":"maintenance"}'],
        [JSON_TYPE, '{"error":"feature-stopped"}'],
        [JSON_TYPE, '{"status":"ok"}'],
        [HTML_TYPE, HTML],
      ] as const) {
        const fake = new Fake(status, headers, MUST_NOT_READ);
        expect(await readReply(fake), `${status} ${body}`).toStrictEqual({ type: 'offline' });
        expect(fake.reads, `${status} ${body}`).toBe(0);
        const real = realOf(body, { status, headers });
        expect(await readReply(real), `${status} ${body}`).toStrictEqual({ type: 'offline' });
        expect(real.bodyUsed, `${status} ${body}`).toBe(false);
      }
    }
  });
});

describe('503（止めている）', () => {
  test('断りの形で、maintenance・feature-stopped・feature-resting なら、その名前の refused（本文を読む）', async () => {
    for (const code of ['maintenance', 'feature-stopped', 'feature-resting'] as const) {
      const body = JSON.stringify({ error: code });
      const fake = new Fake(503, JSON_TYPE, body);
      expect(await readReply(fake), code).toStrictEqual({ type: 'refused', code });
      expect(fake.reads, code).toBe(1);
      expect(await readReply(realOf(body, { status: 503, headers: { 'content-type': 'application/json; charset=utf-8' } })), code).toStrictEqual({ type: 'refused', code });
      // ほかの欄があっても、名前だけを読む。待ち時間を言われても、断りのまま。
      expect(await readReply(realOf(`{"error":"${code}","until":"x"}`, { status: 503, headers: { ...JSON_TYPE, 'retry-after': '60' } })), code).toStrictEqual({ type: 'refused', code });
    }
  });

  test('503 で、ほかの名前（failed・400 番台の名前・知らない名前）なら、offline', async () => {
    for (const name of ['failed', 'bad-request', 'cross-origin', 'not-found', 'too-large', 'rate-limited', 'unknown', '', 'MAINTENANCE', ' maintenance', 'maintenance ', 'feature_stopped', 'toString', '__proto__']) {
      const body = JSON.stringify({ error: name });
      expect(await readReply(realOf(body, { status: 503, headers: JSON_TYPE })), body).toStrictEqual({ type: 'offline' });
    }
  });

  test('503 で、JSON と名乗らなければ（載せた先の HTML など）、offline', async () => {
    // 本文は、読めば断りの形。名乗りだけで決める。
    const body = '{"error":"maintenance"}';
    for (const type of ['text/html; charset=utf-8', 'text/plain', 'application/problem+json', '']) {
      expect(await readReply(realOf(body, { status: 503, headers: { 'content-type': type } })), type).toStrictEqual({ type: 'offline' });
    }
    expect(await readReply(new Fake(503, {}, body))).toStrictEqual({ type: 'offline' });
    expect(await readReply(realOf(HTML, { status: 503, headers: HTML_TYPE }))).toStrictEqual({ type: 'offline' });
  });

  test('503 で、JSON と名乗るが、読めなければ、offline', async () => {
    for (const text of [HTML, '', '{', '{"error":"maintenance"', '{"error":"maintenance"}x']) {
      expect(await readReply(realOf(text, { status: 503, headers: JSON_TYPE })), text).toStrictEqual({ type: 'offline' });
    }
  });

  test('503 で、断りの形でなければ、offline', async () => {
    for (const text of ['{}', '{"status":"ok"}', '{"error":1}', '{"error":null}', '{"error":["maintenance"]}', '{"Error":"maintenance"}', '[{"error":"maintenance"}]', 'null', '"maintenance"']) {
      expect(await readReply(realOf(text, { status: 503, headers: JSON_TYPE })), text).toStrictEqual({ type: 'offline' });
    }
  });

  test('503 で、本文を読めなければ、投げずに offline', async () => {
    for (const sync of [false, true]) {
      const fake = new Fake(503, JSON_TYPE, new Error('届かない'), { sync });
      await expect(readReply(fake), String(sync)).resolves.toStrictEqual({ type: 'offline' });
      expect(fake.reads).toBe(1);
    }
  });
});

describe('200 番台', () => {
  test('JSON なら ok。値が null・数・文字・配列でも', async () => {
    for (const value of [{ status: 'ok', commit: null }, {}, null, 0, 42, 'ok', true, [], [1, 'a']]) {
      expect(await readReply(Response.json(value)), JSON.stringify(value)).toStrictEqual({ type: 'ok', body: value });
      expect(await readReply(new Fake(200, JSON_TYPE, JSON.stringify(value))), JSON.stringify(value)).toStrictEqual({ type: 'ok', body: value });
    }
  });

  test('200 から 299 までは、ok', async () => {
    for (const status of [200, 201, 202, 203, 206, 299]) {
      expect(await readReply(Response.json({ a: 1 }, { status })), String(status)).toStrictEqual({ type: 'ok', body: { a: 1 } });
    }
  });

  test('content-type の大文字・小文字と、; charset=… は、見ない', async () => {
    for (const type of ['application/json', 'Application/JSON', 'APPLICATION/JSON', 'application/json; charset=utf-8', 'application/json;charset=UTF-8', 'application/json ; charset=utf-8', 'Application/Json ; charset="utf-8"']) {
      expect(await readReply(realOf('{"a":1}', { headers: { 'content-type': type } })), type).toStrictEqual({ type: 'ok', body: { a: 1 } });
    }
    // 本物のヘッダーは前後の空白を落とすので、にせの答えで。
    expect(await readReply(new Fake(200, { 'content-type': ' application/json ' }, '{"a":1}'))).toStrictEqual({ type: 'ok', body: { a: 1 } });
  });

  test('JSON と名乗らない答え（画面の HTML ファイルが返ったとき、など）は、offline', async () => {
    for (const type of ['text/html; charset=utf-8', 'text/plain', 'text/json', 'application/jsonx', 'application/json5', 'application/problem+json', 'application/x-json', 'json', 'application', '']) {
      // 本文は、読めば JSON に読める。名乗りだけで決める。
      expect(await readReply(realOf('{"a":1}', { headers: { 'content-type': type } })), type).toStrictEqual({ type: 'offline' });
    }
    expect(await readReply(realOf(HTML, { headers: HTML_TYPE }))).toStrictEqual({ type: 'offline' });
  });

  test('content-type が無ければ、offline', async () => {
    expect(await readReply(new Fake(200, {}, '{"a":1}'))).toStrictEqual({ type: 'offline' });
    const real = realOf('{"a":1}', {});
    real.headers.delete('content-type');
    expect(real.headers.get('content-type')).toBeNull();
    expect(await readReply(real)).toStrictEqual({ type: 'offline' });
  });

  test('JSON と名乗るが、読めなければ、offline', async () => {
    for (const body of [HTML, '', ' ', '{', '{"a":1', "{'a':1}", 'undefined', 'NaN', '{"a":1}x']) {
      expect(await readReply(realOf(body, { headers: JSON_TYPE })), body).toStrictEqual({ type: 'offline' });
    }
  });

  test('うまくいった答えも、本文が無ければ（204 など）、offline（うまくいった答えは、いつも JSON）', async () => {
    expect(await readReply(realOf(null, { status: 204, headers: JSON_TYPE }))).toStrictEqual({ type: 'offline' });
  });
});

describe('400 番台', () => {
  test('断りの形で、知っている名前なら、その名前の refused（busy のほか。busy は、状態 429 で、先に busy と読む）', async () => {
    const seen: string[] = [];
    for (const [code, status] of Object.entries(REFUSALS)) {
      if (status >= 500 || code === 'busy') continue;
      seen.push(code);
      expect(await readReply(realOf(JSON.stringify({ error: code }), { status, headers: JSON_TYPE })), code).toStrictEqual({ type: 'refused', code });
    }
    expect(seen).toStrictEqual(['bad-request', 'signed-out', 'cross-origin', 'not-admitted', 'suspended', 'withdrawing', 'other-account', 'not-admin', 'passkey-needed', 'unlinked', 'sync-held', 'not-found', 'too-large']);
  });

  test('ログインと入室の断り：signed-out（401）と not-admitted（403）は、その名前の refused。番号が入れ替わっていたら、unknown', async () => {
    const ask = (code: string, status: number) => readReply(realOf(JSON.stringify({ error: code }), { status, headers: JSON_TYPE }));
    expect(await ask('signed-out', 401)).toStrictEqual({ type: 'refused', code: 'signed-out' });
    expect(await ask('not-admitted', 403)).toStrictEqual({ type: 'refused', code: 'not-admitted' });
    expect(await ask('signed-out', 403)).toStrictEqual({ type: 'refused', code: 'unknown' });
    expect(await ask('not-admitted', 401)).toStrictEqual({ type: 'refused', code: 'unknown' });
    // 本文の無い 401（ほかのだれかが返した）は、offline。
    expect(await readReply(realOf(null, { status: 401 }))).toStrictEqual({ type: 'offline' });
  });

  test('busy という名前は、断りとしては、届かない：状態 429 なら busy（本文を読まない）。ほかの 400 番台なら unknown。500 番台なら offline', async () => {
    const fake = new Fake(429, JSON_TYPE, MUST_NOT_READ);
    expect(await readReply(fake)).toStrictEqual({ type: 'busy', retryAfterMs: null });
    expect(fake.reads).toBe(0);
    expect(await readReply(realOf('{"error":"busy"}', { status: 429, headers: { ...JSON_TYPE, 'retry-after': '3660' } }))).toStrictEqual({ type: 'busy', retryAfterMs: 3_660_000 });
    for (const status of [400, 401, 403, 404, 413, 499]) {
      expect(await readReply(realOf('{"error":"busy"}', { status, headers: JSON_TYPE })), String(status)).toStrictEqual({ type: 'refused', code: 'unknown' });
    }
    for (const status of [500, 503]) {
      expect(await readReply(realOf('{"error":"busy"}', { status, headers: JSON_TYPE })), String(status)).toStrictEqual({ type: 'offline' });
    }
  });

  test('400 から 499 まで（429 のほか）は、断りとして読む。名前と状態の番号が、表のとおりのときだけ、その名前。ほかは unknown', async () => {
    // 表のとおりの組み合わせ（ここで書き起こす）。failed（500）・maintenance と feature-stopped（503）は、400 番台では、どれとも合わない。
    const MATCHING = new Set(['bad-request 400', 'signed-out 401', 'cross-origin 403', 'not-admitted 403', 'suspended 403', 'withdrawing 403', 'other-account 403', 'not-admin 403', 'passkey-needed 403', 'unlinked 403', 'sync-held 403', 'not-found 404', 'too-large 413']);
    let named = 0;
    for (const code of [...Object.keys(REFUSALS), 'rate-limited']) {
      for (let status = 400; status <= 499; status++) {
        if (status === 429) continue;
        const expected = MATCHING.has(`${code} ${status}`) ? code : 'unknown';
        if (expected !== 'unknown') named++;
        const body = JSON.stringify({ error: code });
        expect(await readReply(realOf(body, { status, headers: JSON_TYPE })), `${status} ${code}`).toStrictEqual({ type: 'refused', code: expected });
      }
    }
    expect(named).toBe(MATCHING.size);
  });

  test('500 番台の名前（failed・maintenance・feature-stopped・feature-resting）は、400 番台の状態では、unknown', async () => {
    for (const code of ['failed', 'maintenance', 'feature-stopped', 'feature-resting']) {
      for (const status of [400, 403, 404, 413, 418, 499]) {
        const body = JSON.stringify({ error: code });
        expect(await readReply(realOf(body, { status, headers: JSON_TYPE })), `${status} ${code}`).toStrictEqual({ type: 'refused', code: 'unknown' });
      }
    }
  });

  test('断りとして届く名前の型（RefusedCode）は、failed と busy のほかの、全部の名前', () => {
    expectTypeOf<RefusedCode>().toEqualTypeOf<'bad-request' | 'signed-out' | 'cross-origin' | 'not-admitted' | 'suspended' | 'withdrawing' | 'other-account' | 'not-admin' | 'passkey-needed' | 'unlinked' | 'sync-held' | 'not-found' | 'too-large' | 'maintenance' | 'feature-stopped' | 'feature-resting'>();
    expectTypeOf<Exclude<RefusalCode, RefusedCode>>().toEqualTypeOf<'failed' | 'busy'>();
    expectTypeOf<Extract<ApiReply<unknown>, { type: 'refused' }>['code']>().toEqualTypeOf<RefusedCode | 'unknown'>();
  });

  test('ほかの欄があっても、名前だけを読む', async () => {
    expect(await readReply(realOf('{"error":"too-large","detail":"x","limit":10}', { status: 413, headers: JSON_TYPE }))).toStrictEqual({ type: 'refused', code: 'too-large' });
  });

  test('断りの形で、知らない名前なら、unknown（サーバーのほうが新しい）', async () => {
    for (const name of ['rate-limited', '', 'BAD-REQUEST', ' bad-request', 'toString', '__proto__', 'constructor']) {
      const body = JSON.stringify({ error: name });
      expect(await readReply(realOf(body, { status: 400, headers: JSON_TYPE })), body).toStrictEqual({ type: 'refused', code: 'unknown' });
    }
  });

  test('断りの形でなければ（error が文字でない・無い・配列・null）、offline', async () => {
    const bodies = [
      '{"error":1}',
      '{"error":null}',
      '{"error":true}',
      '{"error":["bad-request"]}',
      '{"error":{"code":"bad-request"}}',
      '{}',
      '{"message":"bad-request"}',
      '{"Error":"bad-request"}',
      '[]',
      '["bad-request"]',
      '[{"error":"bad-request"}]',
      'null',
      '"bad-request"',
      '0',
    ];
    for (const body of bodies) {
      expect(await readReply(realOf(body, { status: 400, headers: JSON_TYPE })), body).toStrictEqual({ type: 'offline' });
    }
  });

  test('error を、もとの型から受け継いでいるだけなら、断りの形でない', async () => {
    // 本文の値そのものには、error が無い。Object.prototype に、試験の間だけ置く。
    Object.defineProperty(Object.prototype, 'error', { value: 'bad-request', configurable: true, writable: true, enumerable: false });
    let reply: unknown;
    try {
      expect(({} as { error?: unknown }).error).toBe('bad-request');
      reply = await readReply(new Fake(400, JSON_TYPE, '{"message":"x"}'));
    } finally {
      delete (Object.prototype as { error?: unknown }).error;
    }
    expect(reply).toStrictEqual({ type: 'offline' });
  });

  test('JSON でない断り（載せた先が返す HTML の 403 など）は、offline', async () => {
    expect(await readReply(realOf(HTML, { status: 403, headers: HTML_TYPE }))).toStrictEqual({ type: 'offline' });
    expect(await readReply(realOf('404 Not Found', { status: 404, headers: { 'content-type': 'text/plain; charset=UTF-8' } }))).toStrictEqual({ type: 'offline' });
    // 名乗っていても、読めなければ。
    expect(await readReply(realOf(HTML, { status: 403, headers: JSON_TYPE }))).toStrictEqual({ type: 'offline' });
  });
});

describe('ほかの状態', () => {
  test('100 番台・300 番台・600 から上などは、本文が何でも、offline', async () => {
    for (const status of [0, 100, 101, 103, 199, 300, 301, 302, 304, 399, 600, 999, -1]) {
      for (const body of ['{"status":"ok"}', '{"error":"bad-request"}']) {
        expect(await readReply(new Fake(status, JSON_TYPE, body)), `${status} ${body}`).toStrictEqual({ type: 'offline' });
      }
    }
    for (const status of [300, 302, 399]) {
      expect(await readReply(Response.json({ status: 'ok' }, { status })), String(status)).toStrictEqual({ type: 'offline' });
    }
  });
});

describe('本文を読めない', () => {
  test('text() が投げても、投げずに offline', async () => {
    for (const status of [200, 400, 404]) {
      for (const sync of [false, true]) {
        const fake = new Fake(status, JSON_TYPE, new Error('届かない'), { sync });
        await expect(readReply(fake), `${status} ${sync}`).resolves.toStrictEqual({ type: 'offline' });
        expect(fake.reads).toBe(1);
      }
    }
  });

  test('本文の流れが、途中で失敗しても、offline', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"a":'));
        controller.error(new Error('切れた'));
      },
    });
    await expect(readReply(new Response(stream, { headers: JSON_TYPE }))).resolves.toStrictEqual({ type: 'offline' });
  });
});

test('サーバーの断りと同じ形の答えは、failed なら offline、busy なら busy、ほかは、その名前の refused', async () => {
  for (const [code, status] of Object.entries(REFUSALS)) {
    if (!isRefusalCode(code)) throw new Error(code);
    // サーバー（apps/server の refuse.ts）と同じ作り方。
    const response = Response.json(refusalBody(code), { status });
    const expected = code === 'failed' ? { type: 'offline' } : code === 'busy' ? { type: 'busy', retryAfterMs: null } : { type: 'refused', code };
    expect(await readReply(response), code).toStrictEqual(expected);
  }
});
