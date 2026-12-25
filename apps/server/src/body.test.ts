import { Hono } from 'hono';
import { hc, type InferRequestType } from 'hono/client';
import { afterEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { z } from 'zod';
import type { Bindings } from './api.ts';
import { SYNC_LIMITS } from '@eliterundb/sync';
import { body, BODY_DEPTH, parseJson, rawBody, readJson, readRaw } from './body.ts';
import { entry } from './entry.ts';
import { QUIET } from './fake-stops.ts';
import { refusal, reportFailure } from './refuse.ts';

// 要求の本文を読む（DK-0064）。

const HERE = 'https://app.example';
const JSON_TYPE = { 'content-type': 'application/json' };
const bytes = (text: string) => new TextEncoder().encode(text);

/** 塊を1つずつ渡す流れ。引かれた回数と、やめられたかを数える（先読みしない）。`failAt` 番めの塊の代わりに、失敗する。 */
function chunked(chunks: readonly Uint8Array[], options: { readonly failAt?: number } = {}) {
  const seen = { pulls: 0, cancelled: false };
  let at = 0;
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        seen.pulls++;
        if (options.failAt === at) {
          controller.error(new Error('切れた'));
          return;
        }
        const chunk = chunks[at++];
        if (chunk === undefined) controller.close();
        else controller.enqueue(chunk);
      },
      cancel() {
        seen.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { stream, seen };
}

const post = (payload: BodyInit | null, headers: Record<string, string> = JSON_TYPE) => new Request(`${HERE}/x`, { method: 'POST', body: payload, headers });

describe('本文を読む（readJson）', () => {
  test('JSON と名乗る本文だけを読む（大文字・小文字と、; charset=… は、見ない）', async () => {
    for (const type of ['application/json', 'APPLICATION/JSON', 'application/json; charset=utf-8', 'Application/Json;charset=UTF-8', 'application/json ; charset=utf-8']) {
      expect(await readJson(post('{"a":1}', { 'content-type': type }), 100), type).toStrictEqual({ ok: true, value: { a: 1 } });
    }
  });

  test('JSON と名乗らない本文は、読まずに bad-request', async () => {
    for (const type of ['text/plain', 'text/plain;charset=UTF-8', 'application/jsonx', 'application/x-www-form-urlencoded', 'multipart/form-data', 'text/json', '']) {
      const { stream, seen } = chunked([bytes('{"a":1}')]);
      expect(await readJson(post(stream, { 'content-type': type }), 100), type).toStrictEqual({ ok: false, code: 'bad-request' });
      expect(seen.pulls, type).toBe(0);
    }
    // 名乗りが無い（文字の本文には、text/plain が付くので、バイトの本文で）。
    const bare = new Request(`${HERE}/x`, { method: 'POST', body: bytes('{"a":1}') });
    expect(bare.headers.get('content-type')).toBeNull();
    expect(await readJson(bare, 100)).toStrictEqual({ ok: false, code: 'bad-request' });
  });

  test('Content-Length が上限より大きければ、本文の流れに触らずに too-large', async () => {
    for (const length of ['11', '1000', '99999999999999999999']) {
      const { stream, seen } = chunked([bytes('{}')]);
      const request = post(stream, { ...JSON_TYPE, 'content-length': length });
      expect(await readJson(request, 10), length).toStrictEqual({ ok: false, code: 'too-large' });
      expect(seen.pulls, length).toBe(0);
      expect(request.bodyUsed, length).toBe(false);
      expect(request.body?.locked, length).toBe(false);
    }
  });

  test('Content-Length が上限ちょうどなら、読む', async () => {
    const text = '{"a":"xxx"}';
    const { stream } = chunked([bytes(text)]);
    expect(await readJson(post(stream, { ...JSON_TYPE, 'content-length': String(text.length) }), text.length)).toStrictEqual({ ok: true, value: { a: 'xxx' } });
  });

  test('数でない Content-Length は、見ない（流れを読んで決める）', async () => {
    for (const length of ['abc', '-1', '1e9', '0x100', '']) {
      const { stream } = chunked([bytes('{"a":1}')]);
      expect(await readJson(post(stream, { ...JSON_TYPE, 'content-length': length }), 10), length).toStrictEqual({ ok: true, value: { a: 1 } });
    }
  });

  test('Content-Length が無く、流れが上限を越えたら、越えた所で読むのをやめて too-large（あとの塊は、引かない）', async () => {
    const { stream, seen } = chunked([bytes('[1,2'), bytes(',3,4'), bytes(',5,6'), bytes(',7]'), bytes('')]);
    expect(await readJson(post(stream), 10)).toStrictEqual({ ok: false, code: 'too-large' });
    // 4バイト・8バイト・12バイト（ここで越える）。
    expect(seen.pulls).toBe(3);
    expect(seen.cancelled).toBe(true);
  });

  test('Content-Length が小さくうそを言っても、流れが上限を越えたら too-large', async () => {
    const { stream, seen } = chunked([bytes('[1,2,3,4'), bytes(',5,6,7,8]')]);
    expect(await readJson(post(stream, { ...JSON_TYPE, 'content-length': '2' }), 10)).toStrictEqual({ ok: false, code: 'too-large' });
    expect(seen.pulls).toBe(2);
    expect(seen.cancelled).toBe(true);
  });

  test('読むのをやめる処理が失敗しても、投げずに too-large（やめる処理の失敗を、受け止める）', async () => {
    let pulls = 0;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls++;
          controller.enqueue(new Uint8Array(8));
        },
        cancel() {
          throw new Error('やめられない');
        },
      },
      { highWaterMark: 0 },
    );
    expect(await readJson(post(stream), 10)).toStrictEqual({ ok: false, code: 'too-large' });
    expect(pulls).toBe(2);
    // やめる処理の失敗が、受け止められないまま残らない（残ると、試験の実行が、受け止められない失敗として止まる）。
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  test('ちょうど上限なら通る。上限より1バイト多ければ too-large', async () => {
    const exact = '{"a":"xxxx"}';
    expect(await readJson(post(chunked([bytes(exact)]).stream), exact.length)).toStrictEqual({ ok: true, value: { a: 'xxxx' } });
    expect(await readJson(post(chunked([bytes(exact.slice(0, 6)), bytes(exact.slice(6))]).stream), exact.length)).toStrictEqual({ ok: true, value: { a: 'xxxx' } });
    expect(await readJson(post(chunked([bytes(`${exact} `)]).stream), exact.length)).toStrictEqual({ ok: false, code: 'too-large' });
    expect(await readJson(post(chunked([bytes(exact), bytes(' ')]).stream), exact.length)).toStrictEqual({ ok: false, code: 'too-large' });
    // 文字の数でなく、バイトの数で数える。
    const wide = '{"a":"あ"}';
    expect(bytes(wide).byteLength).toBe(wide.length + 2);
    expect(await readJson(post(wide), wide.length)).toStrictEqual({ ok: false, code: 'too-large' });
    expect(await readJson(post(wide), wide.length + 2)).toStrictEqual({ ok: true, value: { a: 'あ' } });
  });

  test('いくつかの塊に分かれた流れ（1文字のバイトが、塊の境目で割れていても）を、つないで読む', async () => {
    const whole = bytes('{"name":"あいう","n":[1,2,3]}');
    // 「あ」は、9〜11バイトめ。10 と 11 で、割る。
    const bounds = [0, 1, 9, 10, 11, 15, whole.byteLength - 1, whole.byteLength];
    const chunks = bounds.slice(1).map((end, i) => whole.slice(bounds[i], end));
    const { stream, seen } = chunked(chunks);
    expect(await readJson(post(stream), 100)).toStrictEqual({ ok: true, value: { name: 'あいう', n: [1, 2, 3] } });
    expect(seen.cancelled).toBe(false);
  });

  test('本文が無い・空なら、bad-request', async () => {
    expect(await readJson(post(null), 100)).toStrictEqual({ ok: false, code: 'bad-request' });
    expect(await readJson(post(new Uint8Array(0)), 100)).toStrictEqual({ ok: false, code: 'bad-request' });
    expect(await readJson(post(chunked([]).stream), 100)).toStrictEqual({ ok: false, code: 'bad-request' });
    expect(await readJson(post(chunked([new Uint8Array(0), new Uint8Array(0)]).stream), 100)).toStrictEqual({ ok: false, code: 'bad-request' });
  });

  test('壊れた JSON・壊れた UTF-8 は、bad-request', async () => {
    for (const text of ['{', '{"a":1', "{'a':1}", '{"a":1}x', 'undefined', ' ']) {
      expect(await readJson(post(text), 100), text).toStrictEqual({ ok: false, code: 'bad-request' });
    }
    // 文字の中に、UTF-8 として読めないバイト（0xff・途中で切れた3バイトの字）。読み替えずに断る。
    for (const broken of [
      [0x22, 0xff, 0x22],
      [0x22, 0xe3, 0x81, 0x22],
      [0x22, 0xc0, 0xaf, 0x22],
    ]) {
      expect(await readJson(post(new Uint8Array(broken)), 100), String(broken)).toStrictEqual({ ok: false, code: 'bad-request' });
    }
    // UTF-16 で書いた本文。
    expect(await readJson(post(new Uint8Array([0xff, 0xfe, 0x7b, 0x00, 0x7d, 0x00])), 100)).toStrictEqual({ ok: false, code: 'bad-request' });
  });

  test('頭の BOM（1つ）は、読み飛ばす', async () => {
    expect(await readJson(post(new Uint8Array([0xef, 0xbb, 0xbf, ...bytes('{"a":1}')])), 100)).toStrictEqual({ ok: true, value: { a: 1 } });
    expect(await readJson(post(new Uint8Array([0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, ...bytes('{"a":1}')])), 100)).toStrictEqual({ ok: false, code: 'bad-request' });
  });

  test('流れが途中で失敗しても、投げずに bad-request', async () => {
    const { stream } = chunked([bytes('{"a":'), bytes('1}')], { failAt: 1 });
    await expect(readJson(post(stream), 100)).resolves.toStrictEqual({ ok: false, code: 'bad-request' });
    const first = chunked([bytes('{}')], { failAt: 0 });
    await expect(readJson(post(first.stream), 100)).resolves.toStrictEqual({ ok: false, code: 'bad-request' });
  });

  test('本文が、すでに読まれていたら、投げる（道の書き方の誤りを、送った側の誤りにしない）', async () => {
    const used = post('{"a":1}');
    await used.text();
    await expect(readJson(used, 100)).rejects.toThrow('body already read');
    // JSON と名乗らない要求でも、同じ（名乗りを見る前に、確かめる）。
    const plain = post('{"a":1}', { 'content-type': 'text/plain' });
    await plain.text();
    await expect(readJson(plain, 100)).rejects.toThrow('body already read');
  });

  test('入れ子は、決めた深さまで。越えたら、bad-request（数え方は、同期の約束事と同じ）', async () => {
    const BAD = { ok: false, code: 'bad-request' };
    const arrays = (count: number) => `${'['.repeat(count)}${']'.repeat(count)}`;
    const objects = (count: number) => `${'{"a":'.repeat(count)}1${'}'.repeat(count)}`;
    // 決めた数（変えるときは、DK-0064 も）。同期が受ける深さより、小さくしない。
    expect(BODY_DEPTH).toBe(32);
    expect(BODY_DEPTH).toBeGreaterThanOrEqual(SYNC_LIMITS.depth);
    // いちばん上の値を 0 段めとして、32 段めに値があるものまで、通る。
    expect(await readJson(post(arrays(BODY_DEPTH + 1)), 10_000)).toStrictEqual({ ok: true, value: JSON.parse(arrays(BODY_DEPTH + 1)) });
    expect(await readJson(post(arrays(BODY_DEPTH + 2)), 10_000)).toStrictEqual(BAD);
    expect(await readJson(post(objects(BODY_DEPTH)), 10_000)).toStrictEqual({ ok: true, value: JSON.parse(objects(BODY_DEPTH)) });
    expect(await readJson(post(objects(BODY_DEPTH + 1)), 10_000)).toStrictEqual(BAD);
    // とても深い本文でも、落ちずに断る（閉じていない本文も）。
    const depth = 200_000;
    expect(await readJson(post(arrays(depth)), depth * 2)).toStrictEqual(BAD);
    expect(await readJson(post('['.repeat(depth)), depth)).toStrictEqual(BAD);
    expect(await readJson(post('{"a":'.repeat(depth)), depth * 5)).toStrictEqual(BAD);
  });
});

describe('本文の形を確かめる（body）', () => {
  const schema = z.object({ name: z.string().max(8), count: z.number().int().default(1) });
  const LIMIT = 64;
  const ran: unknown[] = [];
  const app = new Hono<{ Bindings: Bindings }>().post('/items/:id', entry({ feature: 'health', who: 'anyone' }), body(schema, LIMIT), (c) => {
    // 道の中の型：確かめたあとの値・Worker に渡される値・道の中の変数。
    expectTypeOf(c.req.valid('json')).toEqualTypeOf<{ name: string; count: number }>();
    expectTypeOf(c.env).toEqualTypeOf<Bindings>();
    expectTypeOf(c.req.param('id')).toEqualTypeOf<string>();
    const value = c.req.valid('json');
    ran.push(value);
    return c.json({ id: c.req.param('id'), value, commit: c.env.COMMIT ?? null });
  });
  const OWN = { ...JSON_TYPE, origin: HERE, 'sec-fetch-site': 'same-origin' };
  const send = (payload: BodyInit | null, headers: Record<string, string> = OWN) => app.request(`${HERE}/items/i1`, { method: 'POST', body: payload, headers }, { ...QUIET, COMMIT: 'c' });

  test('形に合えば、道は、確かめたあとの値を受け取る（既定値が入り、知らない欄は落ちる）', async () => {
    ran.length = 0;
    const res = await send('{"name":"a","extra":"x"}');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 'i1', value: { name: 'a', count: 1 }, commit: 'c' });
    expect(ran).toStrictEqual([{ name: 'a', count: 1 }]);
  });

  test('形に合わなければ、bad-request。本文の値も、形の確かめの訳も、答えに出さない。道は走らない', async () => {
    for (const payload of ['{"name":"秘密の名前ですよね"}', '{"name":12345}', '{"name":"a","count":1.5}', '{}', '[]', '"name"', 'null', '7']) {
      ran.length = 0;
      const res = await send(payload);
      expect(res.status, payload).toBe(400);
      expect(res.headers.get('content-type'), payload).toMatch(/^application\/json/);
      expect(await res.text(), payload).toBe('{"error":"bad-request"}');
      expect(ran, payload).toEqual([]);
    }
  });

  test('読めない本文・大きすぎる本文も、決まった形で断る。道は走らない', async () => {
    const cases: [BodyInit | null, Record<string, string>, number, string][] = [
      ['{"name":', OWN, 400, 'bad-request'],
      ['{"name":"a"}', { ...OWN, 'content-type': 'text/plain' }, 400, 'bad-request'],
      [null, OWN, 400, 'bad-request'],
      [`{"name":"a","pad":"${'x'.repeat(LIMIT)}"}`, OWN, 413, 'too-large'],
    ];
    for (const [payload, headers, status, code] of cases) {
      ran.length = 0;
      const res = await send(payload, headers);
      expect(res.status, code).toBe(status);
      expect(await res.json(), code).toStrictEqual({ error: code });
      expect(ran, code).toEqual([]);
    }
  });

  test('送り元の確かめが先。ほかの出どころからの要求は、本文を読まずに断る', async () => {
    ran.length = 0;
    const { stream, seen } = chunked([bytes('{"name":"a"}')]);
    const res = await send(stream, { ...JSON_TYPE, origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' });
    expect(res.status).toBe(403);
    expect(await res.json()).toStrictEqual({ error: 'cross-origin' });
    expect(seen.pulls).toBe(0);
    expect(ran).toEqual([]);
  });

  test('画面の窓口には、送る形の型（形の入力の型）が渡る', async () => {
    const client = hc<typeof app>(HERE, { fetch: (input: RequestInfo | URL, init?: RequestInit) => app.request(input, init, { ...QUIET, COMMIT: 'c' }) });
    const post = client.items[':id'].$post;
    expectTypeOf<InferRequestType<typeof post>['json']>().toEqualTypeOf<z.input<typeof schema>>();
    expectTypeOf<InferRequestType<typeof post>['param']>().toEqualTypeOf<{ id: string }>();
    // 既定値のある欄は、送らなくてよい。
    const res = await post({ param: { id: 'i2' }, json: { name: 'b' } }, { headers: { origin: HERE } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 'i2', value: { name: 'b', count: 1 }, commit: 'c' });
    // 形に合わない本文は、型の確かめで止まる（送らない）。
    const typeOnly = () => {
      // @ts-expect-error name は文字
      void post({ param: { id: 'i3' }, json: { name: 1 } });
      // @ts-expect-error name が無い
      void post({ param: { id: 'i3' }, json: { count: 1 } });
      // @ts-expect-error 道の中の変数が無い
      void post({ json: { name: 'c' } });
    };
    expect(typeof typeOnly).toBe('function');
  });
});

describe('形の確かめが投げたとき（body）', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** 形を1つ通す道。落ちたときの受け止めは、api.ts と同じ。 */
  function appOf(schema: z.ZodType<object>) {
    const ran: unknown[] = [];
    const app = new Hono()
      .post('/x', entry({ feature: 'health', who: 'anyone' }), body(schema, 4_000_000), (c) => {
        ran.push(c.req.valid('json'));
        return c.json({ ran: true });
      })
      .onError((error) => {
        reportFailure(error);
        return refusal('failed');
      });
    const send = (payload: string) => app.request(`${HERE}/x`, { method: 'POST', body: payload, headers: { ...JSON_TYPE, origin: HERE } }, QUIET);
    return { ran, send };
  }
  const nested = (depth: number) => `{"a":${'['.repeat(depth)}${']'.repeat(depth)}}`;

  test('入れ子を辿る形でも、深すぎる本文は、形の確かめの前に bad-request（落ちない・記録に出ない）', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { ran, send } = appOf(z.object({ a: z.json() }));
    // 決めた深さまでは、通る（形そのものは、使える）。
    for (const depth of [10, BODY_DEPTH]) expect((await send(nested(depth))).status, String(depth)).toBe(200);
    expect(ran.length).toBe(2);
    ran.length = 0;
    for (const depth of [BODY_DEPTH + 1, 100_000, 1_000_000]) {
      const res = await send(nested(depth));
      expect(res.status, String(depth)).toBe(400);
      expect(await res.text(), String(depth)).toBe('{"error":"bad-request"}');
    }
    expect(ran).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });

  test('形の確かめが、例外を投げたら（形の書き方の誤り。RangeError でも）、failed。記録に出る（メッセージは出ない）', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const thrown of [new Error('refine の中 user-value-7c1e'), new TypeError('refine の中 user-value-7c1e'), new RangeError('refine の中 user-value-7c1e')]) {
      error.mockClear();
      const { ran, send } = appOf(
        z.object({ a: z.string() }).refine(() => {
          throw thrown;
        }),
      );
      const res = await send('{"a":"x"}');
      expect(res.status, thrown.name).toBe(500);
      expect(await res.json(), thrown.name).toStrictEqual({ error: 'failed' });
      expect(ran, thrown.name).toEqual([]);
      expect(error, thrown.name).toHaveBeenCalledTimes(1);
      expect(error.mock.calls[0]?.slice(0, 2), thrown.name).toStrictEqual(['api failed', thrown.name]);
      expect(JSON.stringify(error.mock.calls), thrown.name).not.toContain('user-value-7c1e');
    }
  });

  test('前の部品が、本文を読んでしまっていたら（道の書き方の誤り）、failed。記録に出る。道は走らない', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let ran = false;
    const app = new Hono()
      .post(
        '/x',
        entry({ feature: 'health', who: 'anyone' }),
        async (c, next) => {
          await c.req.raw.text();
          await next();
        },
        body(z.object({ a: z.string() }), 100),
        (c) => {
          ran = true;
          return c.json({ ran });
        },
      )
      .onError((thrown) => {
        reportFailure(thrown);
        return refusal('failed');
      });
    const res = await app.request(`${HERE}/x`, { method: 'POST', body: '{"a":"x"}', headers: { ...JSON_TYPE, origin: HERE } }, QUIET);
    expect(res.status).toBe(500);
    expect(await res.json()).toStrictEqual({ error: 'failed' });
    expect(ran).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]?.slice(0, 2)).toStrictEqual(['api failed', 'Error']);
  });
});

describe('本文を、バイトのまま読む（readRaw）', () => {
  test('読んだバイトを、そのまま返す（値にしない。JSON として読めない本文・壊れた UTF-8・頭の BOM・深い入れ子も、そのまま）', async () => {
    const payloads: Uint8Array[] = [
      bytes('{"a":1}'),
      bytes('{"a":'),
      new Uint8Array([0x22, 0xff, 0x22]),
      new Uint8Array([0xef, 0xbb, 0xbf, ...bytes('{}')]),
      bytes(`${'['.repeat(100)}${']'.repeat(100)}`),
      new Uint8Array(0),
    ];
    for (const payload of payloads) {
      const read = await readRaw(post(payload), 1_000);
      expect(read, String(payload)).toStrictEqual({ ok: true, bytes: payload });
    }
  });

  test('いくつかの塊に分かれた流れを、つないで返す。本文が無ければ、空のバイト', async () => {
    const whole = bytes('{"name":"あいう","n":[1,2,3]}');
    const { stream } = chunked([whole.slice(0, 10), whole.slice(10, 11), whole.slice(11)]);
    expect(await readRaw(post(stream), 100)).toStrictEqual({ ok: true, bytes: whole });
    expect(await readRaw(post(null), 100)).toStrictEqual({ ok: true, bytes: new Uint8Array(0) });
  });

  test('JSON と名乗らない本文は、読まずに bad-request。上限を越えたら、too-large（Content-Length でも、流れでも）。ちょうど上限なら、通る', async () => {
    const plain = chunked([bytes('{}')]);
    expect(await readRaw(post(plain.stream, { 'content-type': 'text/plain' }), 100)).toStrictEqual({ ok: false, code: 'bad-request' });
    expect(plain.seen.pulls).toBe(0);
    const declared = chunked([bytes('{}')]);
    expect(await readRaw(post(declared.stream, { ...JSON_TYPE, 'content-length': '11' }), 10)).toStrictEqual({ ok: false, code: 'too-large' });
    expect(declared.seen.pulls).toBe(0);
    const flowing = chunked([new Uint8Array(6), new Uint8Array(6), new Uint8Array(6)]);
    expect(await readRaw(post(flowing.stream), 10)).toStrictEqual({ ok: false, code: 'too-large' });
    expect(flowing.seen.pulls).toBe(2);
    expect(flowing.seen.cancelled).toBe(true);
    expect(await readRaw(post(chunked([new Uint8Array(6), new Uint8Array(4)]).stream), 10)).toStrictEqual({ ok: true, bytes: new Uint8Array(10) });
  });

  test('流れが途中で失敗しても、投げずに bad-request。本文が、すでに読まれていたら、投げる', async () => {
    const { stream } = chunked([bytes('{"a":'), bytes('1}')], { failAt: 1 });
    await expect(readRaw(post(stream), 100)).resolves.toStrictEqual({ ok: false, code: 'bad-request' });
    const used = post('{"a":1}');
    await used.text();
    await expect(readRaw(used, 100)).rejects.toThrow('body already read');
  });
});

describe('バイトを、値にする（parseJson）', () => {
  test('JSON の値を、包んで返す（null・文字・数も）。頭の BOM（1つ）は、読み飛ばす', () => {
    expect(parseJson(bytes('{"a":[1,"あ"]}'))).toStrictEqual({ value: { a: [1, 'あ'] } });
    expect(parseJson(bytes('null'))).toStrictEqual({ value: null });
    expect(parseJson(bytes('"x"'))).toStrictEqual({ value: 'x' });
    expect(parseJson(bytes('7'))).toStrictEqual({ value: 7 });
    expect(parseJson(new Uint8Array([0xef, 0xbb, 0xbf, ...bytes('{"a":1}')]))).toStrictEqual({ value: { a: 1 } });
  });

  test('読めなければ（壊れた JSON・壊れた UTF-8・空・BOM が2つ）、null。投げない', () => {
    for (const text of ['{', '{"a":1}x', "{'a':1}", 'undefined', ' ', '']) expect(parseJson(bytes(text)), text).toBeNull();
    for (const broken of [
      [0x22, 0xff, 0x22],
      [0x22, 0xe3, 0x81, 0x22],
      [0xff, 0xfe, 0x7b, 0x00, 0x7d, 0x00],
      [0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf, 0x7b, 0x7d],
    ]) {
      expect(parseJson(new Uint8Array(broken)), String(broken)).toBeNull();
    }
  });

  test('入れ子の深さは、見ない（決めた深さを越えた値も、とても深い値も、そのまま返す。落ちない。深さは、呼ぶ側が見る）', () => {
    const arrays = (count: number) => `${'['.repeat(count)}${']'.repeat(count)}`;
    expect(parseJson(bytes(arrays(BODY_DEPTH + 10)))).toStrictEqual({ value: JSON.parse(arrays(BODY_DEPTH + 10)) });
    // とても深い値は、見比べない（見比べる道具が、入れ子を辿って、積み重ねを使い切る）。返ったことだけを見る。
    const deep = parseJson(bytes(arrays(200_000)));
    expect(deep === null).toBe(false);
    expect(Array.isArray(deep?.value)).toBe(true);
    // 閉じていない、深い本文は、読めない。
    expect(parseJson(bytes('['.repeat(200_000))) === null).toBe(true);
  });

  test('バイトでない値を渡されても、投げずに、null', () => {
    for (const value of [undefined, null, 'text', { a: 1 }, 7]) expect(parseJson(value as never), typeof value).toBeNull();
  });
});

describe('本文を、バイトのまま、道に渡す（rawBody）', () => {
  type Sent = { name: string; count?: number };
  const LIMIT = 64;
  const ran: Uint8Array[] = [];
  const app = new Hono<{ Bindings: Bindings }>().post('/items', entry({ feature: 'health', who: 'anyone' }), rawBody<Sent>(LIMIT), (c) => {
    expectTypeOf(c.var.body).toEqualTypeOf<Uint8Array>();
    expectTypeOf(c.env).toEqualTypeOf<Bindings>();
    ran.push(c.var.body);
    return c.json({ bytes: c.var.body.byteLength });
  });
  const OWN = { ...JSON_TYPE, origin: HERE, 'sec-fetch-site': 'same-origin' };
  const send = (payload: BodyInit | null, headers: Record<string, string> = OWN) => app.request(`${HERE}/items`, { method: 'POST', body: payload, headers }, QUIET);

  test('道は、送られたままのバイトを受け取る（形に合わない・JSON として読めない本文でも。確かめるのは、道の先）', async () => {
    for (const payload of ['{"name":"a"}', '{"nope":true}', '{"name":', '']) {
      ran.length = 0;
      const res = await send(payload);
      expect(res.status, payload).toBe(200);
      expect(await res.json(), payload).toStrictEqual({ bytes: bytes(payload).byteLength });
      expect(ran, payload).toStrictEqual([bytes(payload)]);
    }
  });

  test('JSON と名乗らない本文・大きすぎる本文は、決まった形で断る。道は走らない。ちょうど上限なら、通る', async () => {
    const cases: [BodyInit | null, Record<string, string>, number, string][] = [
      ['{"name":"a"}', { ...OWN, 'content-type': 'text/plain' }, 400, 'bad-request'],
      ['x'.repeat(LIMIT + 1), OWN, 413, 'too-large'],
    ];
    for (const [payload, headers, status, code] of cases) {
      ran.length = 0;
      const res = await send(payload, headers);
      expect(res.status, code).toBe(status);
      expect(await res.text(), code).toBe(JSON.stringify({ error: code }));
      expect(ran, code).toEqual([]);
    }
    ran.length = 0;
    expect((await send('x'.repeat(LIMIT))).status).toBe(200);
    expect(ran).toHaveLength(1);
  });

  test('送り元の確かめが先。ほかの出どころからの要求は、本文を読まずに断る', async () => {
    ran.length = 0;
    const { stream, seen } = chunked([bytes('{"name":"a"}')]);
    const res = await send(stream, { ...JSON_TYPE, origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' });
    expect(res.status).toBe(403);
    expect(await res.json()).toStrictEqual({ error: 'cross-origin' });
    expect(seen.pulls).toBe(0);
    expect(ran).toEqual([]);
  });

  test('画面の窓口には、名乗った、送る形の型が渡る（型だけ。ここでは、確かめない）', async () => {
    const client = hc<typeof app>(HERE, { fetch: (input: RequestInfo | URL, init?: RequestInit) => app.request(input, init, QUIET) });
    const post = client.items.$post;
    expectTypeOf<InferRequestType<typeof post>['json']>().toEqualTypeOf<Sent>();
    ran.length = 0;
    const res = await post({ json: { name: 'b' } }, { headers: { origin: HERE } });
    expect(res.status).toBe(200);
    expect(ran).toStrictEqual([bytes('{"name":"b"}')]);
    const typeOnly = () => {
      // @ts-expect-error name は文字
      void post({ json: { name: 1 } });
      // @ts-expect-error name が無い
      void post({ json: { count: 1 } });
    };
    expect(typeof typeOnly).toBe('function');
  });

  test('前の部品が、本文を読んでしまっていたら（道の書き方の誤り）、failed。道は走らない', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let reached = false;
    const broken = new Hono()
      .post(
        '/x',
        entry({ feature: 'health', who: 'anyone' }),
        async (c, next) => {
          await c.req.raw.text();
          await next();
        },
        rawBody<Sent>(100),
        (c) => {
          reached = true;
          return c.json({ reached });
        },
      )
      .onError((thrown) => {
        reportFailure(thrown);
        return refusal('failed');
      });
    const res = await broken.request(`${HERE}/x`, { method: 'POST', body: '{"a":"x"}', headers: { ...JSON_TYPE, origin: HERE } }, QUIET);
    expect(res.status).toBe(500);
    expect(await res.json()).toStrictEqual({ error: 'failed' });
    expect(reached).toBe(false);
    expect(error).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });
});
