import { REFUSALS, refusalBody, type ApiReply } from '@eliterundb/api-contract';
import { api } from '@eliterundb/server/api';
import { Hono } from 'hono';
import { hc } from 'hono/client';
import { describe, expect, expectTypeOf, test, vi } from 'vitest';
import { ask, type OkBody } from './ask.ts';
import { createApiClient } from './client.ts';

// 窓口を呼んで、答えを読み分ける（DK-0064）。読み方の細かい所は、約束事の試験（packages/api-contract の reply.test.ts）が見る。

describe('届かない', () => {
  test('呼び出しが投げても（届かない・やめた）、投げずに offline', async () => {
    const failures: (() => Promise<Response>)[] = [
      () => Promise.reject(new TypeError('Failed to fetch')),
      () => Promise.reject(new DOMException('The operation was aborted.', 'AbortError')),
      () => Promise.reject('文字'),
      () => {
        throw new TypeError('すぐに投げる');
      },
    ];
    for (const call of failures) await expect(ask(call)).resolves.toStrictEqual({ type: 'offline' });
  });

  test('窓口の呼び出しが、届かずに投げても、offline', async () => {
    const client = createApiClient({ fetch: () => Promise.reject(new TypeError('Failed to fetch')) });
    await expect(ask(() => client.api.health.$get())).resolves.toStrictEqual({ type: 'offline' });
    const aborted = createApiClient({ fetch: () => Promise.reject(new DOMException('aborted', 'AbortError')) });
    await expect(ask(() => aborted.api.health.$get())).resolves.toStrictEqual({ type: 'offline' });
  });

  test('待つ限りを付けたら、答えが来ないまま止まっても、offline。付けなければ、待つ', async () => {
    vi.useFakeTimers();
    try {
      const said: string[] = [];
      const signals: RequestInit['signal'][] = [];
      let answer: (response: Response) => void = () => {};
      const call = ({ signal }: RequestInit) => new Promise<Response>((done) => (signals.push(signal), (answer = done)));
      void ask(call, 10_000).then(({ type }) => said.push(type));
      await vi.advanceTimersByTimeAsync(9_999);
      expect([said, signals[0]?.aborted]).toEqual([[], false]);
      await vi.advanceTimersByTimeAsync(1);
      expect([said, signals[0]?.aborted], '要求も、やめる').toEqual([['offline'], true]);
      void ask(call, 10_000).then(({ type }) => said.push(type));
      answer(Response.json({}));
      await vi.advanceTimersByTimeAsync(20_000);
      expect([said, signals[1]?.aborted]).toEqual([['offline', 'ok'], false]);
      void ask(call).then(({ type }) => said.push(type));
      await vi.advanceTimersByTimeAsync(600_000);
      expect(said).toHaveLength(2);
      answer(Response.json({}));
      await vi.advanceTimersByTimeAsync(0);
      expect(said).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  test('やめる合図でも、offline。要求も、やめる', async () => {
    const stop = new AbortController();
    let signal: RequestInit['signal'];
    const reply = ask((init) => new Promise<Response>(() => (signal = init.signal)), undefined, stop.signal);
    expect(signal?.aborted).toBe(false);
    stop.abort();
    await expect(reply).resolves.toStrictEqual({ type: 'offline' });
    expect(signal?.aborted).toBe(true);
  });
});

test('サーバーの API の振り分けに直に渡すと、ok と、サーバーの道が返す型の本文', async () => {
  const client = createApiClient({ fetch: api.request });
  const reply = await ask(() => client.api.health.$get());
  expectTypeOf(reply).toEqualTypeOf<
    ApiReply<{
      readonly status: 'ok';
      readonly commit: string | null;
      readonly halt: { readonly all: boolean; readonly site: boolean; readonly later: boolean; readonly features: readonly ('health' | 'session' | 'login' | 'admin' | 'sync' | 'withdrawal' | 'catalog' | 'pictures' | 'map' | 'records' | 'own-records' | 'shown-records')[]; readonly readable: boolean };
      readonly stopped: { readonly all: boolean; readonly site: boolean; readonly features: readonly ('health' | 'session' | 'login' | 'admin' | 'sync' | 'withdrawal' | 'catalog' | 'pictures' | 'map' | 'records' | 'own-records' | 'shown-records')[] } | null;
      readonly notices: readonly { readonly kind: 'accident' | 'closing'; readonly text: string; readonly at: number }[] | null;
      readonly login: { readonly epoch: { readonly state: 'ready' | 'missing' | 'unreadable'; readonly value: string | null }; readonly gate: { readonly state: 'ready' | 'missing' | 'unreadable' }; readonly discord: { readonly id: 'ready' | 'missing' | 'unreadable'; readonly secret: 'ready' | 'missing' | 'unreadable' };
      readonly admin: { readonly id: 'ready' | 'missing' | 'unreadable'; readonly passkeys: 'ready' | 'missing' | 'unreadable' };
    };
    }>
  >();
  expect(reply).toStrictEqual({
    type: 'ok',
    body: { status: 'ok', commit: null, halt: { all: false, site: false, later: false, features: [], readable: true }, stopped: null, notices: null, login: { epoch: { state: 'missing', value: null }, gate: { state: 'missing' }, discord: { id: 'missing', secret: 'missing' }, admin: { id: 'missing', passkeys: 'missing' } } },
  });
});

describe('サーバーや載せた先の答え', () => {
  const answering = (response: () => Response) => createApiClient({ fetch: () => response() });

  test('断りの形の答え（無い道）は、refused', async () => {
    const client = answering(() => Response.json(refusalBody('not-found'), { status: REFUSALS['not-found'] }));
    expect(await ask(() => client.api.health.$get())).toStrictEqual({ type: 'refused', code: 'not-found' });
  });

  test('429 は、busy', async () => {
    const client = answering(() => new Response('<html>busy</html>', { status: 429, headers: { 'content-type': 'text/html', 'retry-after': '30' } }));
    expect(await ask(() => client.api.health.$get())).toStrictEqual({ type: 'busy', retryAfterMs: 30_000 });
  });

  test('HTML の 200（画面のファイルが返った）は、offline', async () => {
    const client = answering(() => new Response('<!doctype html><html></html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }));
    expect(await ask(() => client.api.health.$get())).toStrictEqual({ type: 'offline' });
  });

  test('500 は、offline', async () => {
    const client = answering(() => Response.json(refusalBody('failed'), { status: REFUSALS.failed }));
    expect(await ask(() => client.api.health.$get())).toStrictEqual({ type: 'offline' });
  });

  test('止めている、の 503（maintenance・feature-stopped・feature-resting）は、その名前の refused', async () => {
    for (const code of ['maintenance', 'feature-stopped', 'feature-resting'] as const) {
      const client = answering(() => Response.json(refusalBody(code), { status: REFUSALS[code] }));
      expect(await ask(() => client.api.health.$get()), code).toStrictEqual({ type: 'refused', code });
    }
  });

  test('載せた先の 503（HTML）は、offline', async () => {
    const client = answering(() => new Response('<html>unavailable</html>', { status: 503, headers: { 'content-type': 'text/html' } }));
    expect(await ask(() => client.api.health.$get())).toStrictEqual({ type: 'offline' });
  });
});

test('OkBody：うまくいった答えと断りの答えの両方を返す道から、うまくいった本文の型だけが残る', () => {
  // 型だけ見る（呼ばない）。
  const app = new Hono()
    .get('/both', (c) => (c.req.query('x') === undefined ? c.json({ a: 1 }, 200) : c.json({ error: 'bad-request' } as const, 400)))
    .get('/created', (c) => c.json({ id: 'x' } as const, 201))
    .get('/refuse', (c) => c.json({ error: 'not-found' } as const, 404))
    .get('/text', (c) => c.text('x', 200));
  const client = hc<typeof app>('http://localhost');
  expectTypeOf<OkBody<Awaited<ReturnType<typeof client.both.$get>>>>().toEqualTypeOf<{ a: number }>();
  expectTypeOf<OkBody<Awaited<ReturnType<typeof client.created.$get>>>>().toEqualTypeOf<{ readonly id: 'x' }>();
  expectTypeOf<OkBody<Awaited<ReturnType<typeof client.refuse.$get>>>>().toEqualTypeOf<never>();
  // JSON でない答えは、ok にならない（JSON でなければ、offline に読む）。
  expectTypeOf<OkBody<Awaited<ReturnType<typeof client.text.$get>>>>().toEqualTypeOf<never>();
});
