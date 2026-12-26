import { expect, test, vi } from 'vitest';
import { createApiClient } from '../api/client.ts';
import { News } from './news.ts';
import type { Session, Status } from './status.ts';

const MINUTE = 60_000;
const IN = (id = 'a1', more: object = {}): Session => ({ state: 'in', id, admitted: true, suspended: false, withdrawing: null, name: null, named: true, admin: false, ...more });
const ENTRY = { to: '/hunt/calendar', label: '申請の状況' };

function setUp({ entry = ENTRY as typeof ENTRY | null, session = IN(), kept = {} as Record<string, string>, told = [100] as number[] | null, get = null as (() => string | null) | null } = {}) {
  let status = { session, halted: null, features: [], stops: 'known', busy: null, storage: null } as unknown as Status;
  const heard = new Set<() => void>();
  let now = 1_000_000_000;
  let asked = 0;
  const meant: (string | null)[] = [];
  const server = { told };
  const send = async (_input: unknown, init?: RequestInit) => {
    asked++;
    meant.push(new Headers(init?.headers).get('x-account'));
    if (asked > 20) return new Promise<Response>(() => {}); // 聞き続ける誤りがあっても、試験が終わるように
    if (server.told === null) throw new TypeError('届かない');
    return new Response(JSON.stringify({ runner: null, records: [], requests: [], notices: server.told.map((at) => ({ id: 'r1', what: 'approved', at })) }), { headers: { 'content-type': 'application/json' } });
  };
  const memory = { get: get ?? ((name: string) => kept[name] ?? null), set: (name: string, value: string | null) => {
    if (value === null) delete kept[name];
    else kept[name] = value;
  } };
  const news = new News({ entry, status: { shown: () => status, subscribe: (one) => (heard.add(one), () => void heard.delete(one)) }, client: createApiClient({ baseUrl: 'https://site.test', fetch: send }), memory, now: () => now });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return {
    news,
    server,
    kept,
    count: () => asked,
    meant,
    pass: (ms: number) => (now += ms),
    look: async () => (news.look(), await settle(), news.fresh()),
    set: async (next: Partial<Status>) => {
      status = { ...status, ...next };
      for (const one of heard) one();
      await settle();
    },
  };
}

test('見ていない知らせがあれば、付く。見せたら、外れる。あとから来た分で、また付く', async () => {
  const { news, look, server, pass } = setUp({ told: [100, 90] });
  const heard = vi.fn();
  news.subscribe(heard);
  expect(await look()).toBe(true);
  expect(heard).toHaveBeenCalledOnce();
  news.read([{ at: 100 }, { at: 90 }]);
  expect(news.fresh()).toBe(false);
  server.told = [100];
  pass(31 * MINUTE);
  expect(await look()).toBe(false);
  server.told = [120, 100];
  pass(31 * MINUTE);
  expect(await look()).toBe(true);
});

test('知らせが無ければ、付かない。前に見た分より古い並びを見せても、戻らない', async () => {
  const { news, look, server, pass } = setUp({ told: [] });
  expect(await look()).toBe(false);
  news.read([{ at: 100 }]);
  news.read([{ at: 50 }]);
  news.read([]);
  expect(news.fresh()).toBe(false);
  server.told = [100];
  pass(31 * MINUTE);
  expect(await look()).toBe(false);
});

test('聞くのは、間を空けて。開き直しても、ほかのタブでも、重ねて聞かない', async () => {
  const kept = {};
  const first = setUp({ kept });
  expect(await first.look()).toBe(true);
  await first.look();
  first.pass(29 * MINUTE);
  await first.look();
  expect(first.count()).toBe(1);
  const other = setUp({ kept });
  expect(await other.look()).toBe(true); // 前の答えで、付く
  expect(other.count()).toBe(0);
  other.news.read([{ at: 100 }]);
  expect(await first.look()).toBe(false); // ほかのタブで見た
  first.pass(30 * MINUTE);
  await first.look();
  expect(first.count()).toBe(2);
});

test.each([
  ['使わせない', () => null],
  ['いっぱいで、前の覚えのまま', () => JSON.stringify({ id: 'a1', newest: 5, seen: 5, asked: 0 })],
])('端末に覚えられなくても、間を空けて聞く。見せたら、外れる（%s）', async (_, get) => {
  const { news, look, count, pass } = setUp({ get });
  expect(await look()).toBe(true);
  await look();
  expect(count()).toBe(1);
  news.read([{ at: 100 }]);
  expect(news.fresh()).toBe(false);
  pass(31 * MINUTE);
  expect([await look(), count()]).toEqual([false, 2]);
});

test('端末の時計が戻って、聞いた時刻が先になっていても、聞く', async () => {
  const kept = { 'erd:news': JSON.stringify({ id: 'a1', newest: 5, seen: 5, asked: 1_000_000_000 + 31 * MINUTE }) };
  const { look, count } = setUp({ kept });
  expect([await look(), count()]).toEqual([true, 1]);
});

test('答えが来ないまま止まっても、10秒で待つのをやめ、1分あとから、また聞ける', async () => {
  vi.useFakeTimers();
  try {
    let sent = 0;
    let signal: RequestInit['signal'];
    const client = createApiClient({ baseUrl: 'https://site.test', fetch: (_input, init) => (sent++, (signal = init?.signal), new Promise<Response>(() => {})) });
    const status = { session: IN(), halted: null, features: [], stops: 'known', busy: null, storage: null } as unknown as Status;
    const kept: Record<string, string> = {};
    const memory = { get: (name: string) => kept[name] ?? null, set: (name: string, value: string | null) => void (kept[name] = value ?? '') };
    const news = new News({ entry: ENTRY, status: { shown: () => status, subscribe: () => () => {} }, client, memory, now: () => Date.now() });
    news.look();
    await vi.advanceTimersByTimeAsync(10_000);
    news.look();
    expect([sent, signal?.aborted]).toEqual([1, true]);
    await vi.advanceTimersByTimeAsync(51_000);
    news.look();
    expect(sent).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

test('届かなかったら、1分あとから、また聞ける', async () => {
  const { look, server, count, pass } = setUp({ told: null });
  expect(await look()).toBe(false);
  await look();
  expect(count()).toBe(1);
  server.told = [100];
  pass(MINUTE);
  expect(await look()).toBe(true);
});

test.each([
  ['見せる画面が無い', { entry: null }, {}],
  ['入っていない', { session: { state: 'out' } as Session }, {}],
  ['まだ許可されていない', { session: IN('a1', { admitted: false }) }, {}],
  ['止められている', { session: IN('a1', { suspended: true }) }, {}],
  ['止めているかが、まだ分からない', {}, { stops: 'asking' }],
  ['その機能を止めている', {}, { features: ['own-records'] }],
  ['サイトを止めている', {}, { halted: 'site' }],
  ['混んでいる', {}, { busy: { at: 0, back: 1, parts: ['login'] } }],
] as const)('聞かない：%s', async (_, options, status) => {
  const { set, look, count } = setUp(options as object);
  await set(status as Partial<Status>);
  expect([await look(), count()]).toEqual([false, 0]);
});

test('ほかのアカウントの覚えは、使わない。ログアウトしたら、外れる', async () => {
  const { news, look, set, count } = setUp();
  await look();
  news.read([{ at: 100 }]);
  await set({ session: IN('b2') });
  expect([news.fresh(), count()]).toEqual([true, 2]);
  await set({ session: { state: 'out' } });
  expect(news.fresh()).toBe(false);
});

test('だれのつもりで聞いているかを、要求に書く', async () => {
  const { look, set, meant } = setUp();
  await look();
  await set({ session: IN('b2') });
  expect(meant).toEqual(['a1', 'b2']);
});

test('この端末のデータを消したら、覚えも消す', async () => {
  const { news, look, set, kept } = setUp();
  await look();
  expect(Object.keys(kept)).toHaveLength(1);
  await set({ storage: 'deleted' });
  expect([news.fresh(), Object.keys(kept)]).toEqual([false, []]);
});

test.each(['{', 'null', '{"id":"a1","newest":"x"}'])('壊れた覚えは、使わない（%s）', async (broken) => {
  const { look } = setUp({ kept: { 'erd:news': broken } });
  expect(await look()).toBe(true);
});
