import { describe, expect, test, vi } from 'vitest';
import { createApiClient } from '../api/client.ts';
import type { TabMemory } from '../navigation/fresh.ts';
import { arriveFromLogin, returnTo, signIn } from './login.ts';

const RECORD = '/records/r00000000001';
const memoryOf = (kept?: string) => {
  const map = new Map(kept === undefined ? [] : [['erd:return', kept]]);
  const memory: TabMemory = { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => void map.set(key, value), removeItem: (key) => void map.delete(key) };
  return { map, memory };
};

test.each([
  [RECORD, RECORD],
  [`${RECORD}#k=secret`, RECORD],
  ['/oauth/authorize?client_id=a,b&x=%2F', '/oauth/authorize?client_id=a,b&x=%2F'],
  ['/nothing', '/'],
  ['//evil.example/', '/'],
  ['https://evil.example/', '/'],
  ['/\\evil.example', '/'],
  ['javascript:alert(1)', '/'],
  ['', '/'],
  [null, '/'],
])('戻る先：%s → %s', (kept, to) => {
  expect(returnTo(kept)).toBe(to);
});

describe('ログインから戻った住所', () => {
  test('結果を取り出し、覚えた画面を開く。覚えは、1度で消える', () => {
    const { map, memory } = memoryOf(RECORD);
    expect(arriveFromLogin('/?login=signed-in', memory)).toEqual({ href: RECORD, result: 'signed-in' });
    expect(map.size).toBe(0);
    expect(arriveFromLogin('/?login=signed-in', memory)).toEqual({ href: '/', result: 'signed-in' });
  });

  test('出かける前に見ていた、履歴の1件の鍵も、返す', () => {
    const { memory } = memoryOf(`${RECORD} k1`);
    expect(arriveFromLogin('/?login=cancelled', memory)).toEqual({ href: RECORD, result: 'cancelled', at: 'k1' });
    expect(arriveFromLogin('/?login=signed-in', memoryOf('/nothing k1').memory)).toEqual({ href: '/', result: 'signed-in' });
  });

  test('ふつうの住所には、触らない。覚えも、残す', () => {
    const { map, memory } = memoryOf(RECORD);
    for (const href of ['/', RECORD, '/?x=1', '/hunt?loginx=signed-in#login=signed-in']) expect(arriveFromLogin(href, memory)).toEqual({ href, result: null });
    expect(map.size).toBe(1);
  });

  test('知らない結果・ほかの画面に付いた結果は、消すだけ', () => {
    const { memory } = memoryOf(RECORD);
    expect(arriveFromLogin('/?login=nonsense', memory)).toEqual({ href: '/', result: null });
    expect(arriveFromLogin('/bag?a=1&login=signed-in&b=2#x', memory)).toEqual({ href: '/bag?a=1&b=2#x', result: null });
  });

  test('手続きの道の `?` は、相手の物', () => {
    const href = '/oauth/authorize?login=signed-in&state=1';
    expect(arriveFromLogin(href, null)).toEqual({ href, result: null });
  });
});

describe('ログインを始める', () => {
  const start = async (answer: () => Response, memory: TabMemory = memoryOf().memory, { goes = true, wanted = (): boolean => true } = {}) => {
    const left: string[] = [];
    const client = createApiClient({ baseUrl: 'https://site.test', fetch: async () => answer() });
    const leave = (url: string) => (left.push(url), goes);
    return { began: await signIn({ client, memory, here: `${RECORD}#k=secret`, leave, wanted }), left };
  };
  const say = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  test('いまの画面を覚えて、出かける', async () => {
    const { map, memory } = memoryOf();
    expect(await start(say(200, { url: 'https://discord.com/oauth2/authorize?x=1', keyed: false }), memory)).toEqual({ began: 'leaving', left: ['https://discord.com/oauth2/authorize?x=1'] });
    expect(map.get('erd:return')).toBe(RECORD);
  });

  test('入口の鍵を渡して、もう合わなければ、出かけない', async () => {
    for (const [keyed, key, want] of [[true, 'k', 'leaving'], [false, 'k', 'wrong-key'], [false, undefined, 'leaving']] as const) {
      const { map, memory } = memoryOf();
      const sent: unknown[] = [];
      const client = createApiClient({ baseUrl: 'https://site.test', fetch: async (_, init) => (sent.push(JSON.parse(init?.body as string)), say(200, { url: 'https://discord.com/x', keyed })()) });
      const left: string[] = [];
      expect(await signIn({ client, memory, here: '/enter', leave: (url) => (left.push(url), true), wanted: () => true, ...(key !== undefined && { key }) })).toBe(want);
      expect([sent, left.length, map.size], '鍵は、この覚えに書かない').toEqual([[key === undefined ? {} : { key }], want === 'leaving' ? 1 : 0, want === 'leaving' ? 1 : 0]);
      expect([...map.values()].join()).toBe(want === 'leaving' ? '/enter' : '');
    }
  });

  test('履歴の1件の鍵も、覚える', async () => {
    const { map, memory } = memoryOf();
    const client = createApiClient({ baseUrl: 'https://site.test', fetch: async () => say(200, { url: 'https://discord.com/x', keyed: false })() });
    await signIn({ client, memory, here: '/bag?x=1', at: 'k1', leave: () => true, wanted: () => true });
    expect(map.get('erd:return')).toBe('/bag?x=1 k1');
  });

  test('覚えられなくても、出かける', async () => {
    const full: TabMemory = { getItem: () => null, setItem: () => { throw new Error('いっぱい'); }, removeItem: () => {} };
    for (const memory of [null, full]) expect((await start(say(200, { url: 'https://discord.com/x', keyed: false }), memory)).began).toBe('leaving');
  });

  test('書きかけを消してよいかを尋ねているあいだは、まだ出かけていない', async () => {
    expect((await start(say(200, { url: 'https://discord.com/x', keyed: false }), null, { goes: false })).began).toBe('asking');
  });

  test('答えを待つあいだにやめたら、出かけず、覚えず、うまくいかなかったことも言わない', async () => {
    for (const answer of [say(200, { url: 'https://discord.com/x', keyed: false }), say(503, { error: 'feature-stopped' }), say(429, {}), say(500, { error: 'failed' })]) {
      const { map, memory } = memoryOf();
      let wanted = true;
      const quits = () => ((wanted = false), answer()); // 尋ねたあと、答えの前に
      expect(await start(quits, memory, { wanted: () => wanted })).toEqual({ began: 'dropped', left: [] });
      expect(map.size).toBe(0);
    }
  });

  test('やめる合図が来たら、要求もやめて、うまくいかなかったとは言わない', async () => {
    let signal: RequestInit['signal'];
    const client = createApiClient({ baseUrl: 'https://site.test', fetch: (_input, init) => new Promise(() => (signal = init?.signal)) });
    const stop = new AbortController();
    const began = signIn({ client, memory: null, here: '/', leave: () => true, wanted: () => true, stop: stop.signal });
    await vi.waitFor(() => expect(signal?.aborted).toBe(false));
    stop.abort();
    expect([await began, signal?.aborted]).toEqual(['dropped', true]);
  });

  test('答えが来ないまま止まったら、10秒で、始められなかったと言う。あとから来ても、出かけない', async () => {
    vi.useFakeTimers();
    try {
      let answer: (response: Response) => void = () => {};
      let signal: RequestInit['signal'];
      const left: string[] = [];
      const said: string[] = [];
      const client = createApiClient({ baseUrl: 'https://site.test', fetch: (_input, init) => new Promise((done) => ((answer = done), (signal = init?.signal))) });
      void signIn({ client, memory: null, here: '/', leave: (url) => (left.push(url), true), wanted: () => true }).then((began) => said.push(began));
      await vi.advanceTimersByTimeAsync(9_999);
      expect([said, signal?.aborted]).toEqual([[], false]);
      await vi.advanceTimersByTimeAsync(1);
      expect(signal?.aborted, '前の答えのクッキーが、次に始めた分を、上書きしない').toBe(true);
      answer(say(200, { url: 'https://discord.com/x', keyed: false })());
      await vi.advanceTimersByTimeAsync(0);
      expect([said, left]).toEqual([['failed'], []]);
    } finally {
      vi.useRealTimers();
    }
  });

  test.each([
    [say(503, { error: 'feature-stopped' }), 'stopped'],
    [say(503, { error: 'maintenance' }), 'stopped'],
    [say(429, {}), 'busy'],
    [say(500, { error: 'failed' }), 'failed'],
    [say(200, { url: 'javascript:alert(1)' }), 'failed'],
  ])('始められないとき（%#）', async (answer, began) => {
    expect(await start(answer)).toEqual({ began, left: [] });
  });
});
