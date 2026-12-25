import { ACCOUNT_HEADER, REFUSALS, refusalBody, type ApiReply, type RefusalCode } from '@eliterundb/api-contract';
import { api } from '@eliterundb/server/api';
import { newDeviceMeta, newMemoryServer, readRequest, requestOf, serve, type MemoryServer, type SyncRequest } from '@eliterundb/sync';
import { ROOMY, TEST_KINDS, type Note } from '@eliterundb/sync/testing';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createApiClient } from '../api/client.ts';
import { LocalDb } from '../store/db.ts';
import { DeviceStore } from '../store/sync-store.ts';
import { RUNNER_TIMING, SyncRunner, systemClock, type Clock, type Reply, type SyncStatus } from './runner.ts';
import { httpTransport, replyOf, SYNC_TIMEOUT_MS } from './transport.ts';

// 同期の通信の実物（DK-0076）。答えの読み方の細かい所は、約束事の試験（packages/api-contract の reply.test.ts）が見る。
// サーバーの受け口そのもの（入口の確かめ・入れ物）は、サーバーの試験（apps/server の api-sync.test.ts）が見る。
// ここでは、受け口の代わりに、にせの fetch を渡す（模型のサーバーか、決めた答えを返す）。

const REQUEST: SyncRequest = requestOf(newDeviceMeta('device-1'));
const never = new AbortController().signal;
/** この保存は、account-1 の写しにつないである。 */
const account = () => Promise.resolve('account-1');
/** つなぎ先を読んで、通信を出すまで、待つ。 */
const sending = () => new Promise((resolve) => setTimeout(resolve, 0));
const JSON_TYPE = { 'content-type': 'application/json' };

/** 取り消していない予定を、数えられる時計（時刻は、進めない。予定は、`fire` で走らせる）。 */
function manualClock() {
  const planned: { ms: number; run: () => void; live: boolean }[] = [];
  const clock: Clock = {
    now: () => 0,
    after: (ms, run) => {
      const task = { ms, run, live: true };
      planned.push(task);
      return () => {
        task.live = false;
      };
    },
  };
  return {
    clock,
    planned,
    live: () => planned.filter((task) => task.live),
    fire: () => {
      for (const task of planned.filter((t) => t.live)) {
        task.live = false;
        task.run();
      }
    },
  };
}

/** 送り先（窓口は、文字で渡す。ほかの形でも、読めるようにしておく）。 */
const urlOf = (input: RequestInfo | URL): string => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);

type Seen = { url: string; method: string | undefined; headers: Headers; body: unknown; signal: AbortSignal | null | undefined };

/** 決めた答えを返す fetch。呼ばれた要求を、書き留める。 */
function answering(answer: () => Response | Promise<Response>) {
  const seen: Seen[] = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    seen.push({ url: urlOf(input), method: init?.method, headers: new Headers(init?.headers), body: init?.body, signal: init?.signal });
    return answer();
  };
  return { seen, fetch };
}

const refusedWith = (code: RefusalCode, headers: Record<string, string> = {}) => Response.json(refusalBody(code), { status: REFUSALS[code], headers });

describe('答えの当て方（replyOf）', () => {
  test('ok は answer（本文は、そのまま）。busy は busy（待ち時間も）。offline は offline', () => {
    const body = { status: 'ok', anything: [1, 2, 3] };
    expect(replyOf({ type: 'ok', body })).toStrictEqual({ type: 'answer', body });
    expect(replyOf({ type: 'busy', retryAfterMs: 90_000 })).toStrictEqual({ type: 'busy', retryAfterMs: 90_000 });
    expect(replyOf({ type: 'busy', retryAfterMs: null })).toStrictEqual({ type: 'busy', retryAfterMs: null });
    expect(replyOf({ type: 'offline' })).toStrictEqual({ type: 'offline' });
  });

  test('断りは、名前ごとに、決めたとおり（約束事の名前の全部を、挙げる）', () => {
    const WAIT: Reply = { type: 'busy', retryAfterMs: null };
    const REJECTED: Reply = { type: 'rejected' };
    // 約束事の断りの名前（`failed` と `busy` は、断りとしては、届かない。reply.ts）。
    const expected: Record<Exclude<RefusalCode, 'failed' | 'busy'> | 'unknown', Reply> = {
      'bad-request': REJECTED,
      'signed-out': { type: 'signed-out' },
      'cross-origin': REJECTED,
      'not-admitted': { type: 'not-admitted' },
      suspended: { type: 'suspended' },
      withdrawing: { type: 'withdrawing' },
      'other-account': { type: 'unlinked' },
      unlinked: { type: 'unlinked' },
      'sync-held': { type: 'sync-held' },
      'not-admin': REJECTED,
      'passkey-needed': REJECTED,
      'not-found': REJECTED,
      'too-large': REJECTED,
      maintenance: WAIT,
      'feature-stopped': WAIT,
      'feature-resting': WAIT,
      unknown: REJECTED,
    };
    // 表は、約束事の名前を、全部、挙げている（名前が増えたら、ここも、決め直す）。
    expect(Object.keys(expected).sort()).toStrictEqual([...Object.keys(REFUSALS).filter((name) => name !== 'failed' && name !== 'busy'), 'unknown'].sort());
    for (const [code, reply] of Object.entries(expected)) {
      expect(replyOf({ type: 'refused', code } as ApiReply<unknown>), code).toStrictEqual(reply);
    }
  });

  test('型の外の名前（表に無い・Object の持ち物の名前）は、受け取らずに断られたものとして扱う（undefined を返さない）', () => {
    for (const code of ['later-name', 'toString', 'constructor', '__proto__', 'failed', 'busy']) {
      expect(replyOf({ type: 'refused', code } as never), code).toStrictEqual({ type: 'rejected' });
    }
  });
});

describe('同期の受け口へ送る（httpTransport）', () => {
  test('POST /api/sync に、要求を JSON で送る。答えの本文を、形の確かめの前の値のまま、answer で返す', async () => {
    const body = { status: 'ok', epoch: 'e0', purged: 0, cursor: 0, more: false, results: [], rows: [], extra: '知らない欄も、そのまま' };
    const { seen, fetch } = answering(() => Response.json(body));
    const transport = httpTransport({ client: createApiClient({ fetch }), account, clock: manualClock().clock });
    expect(await transport(REQUEST, never)).toStrictEqual({ type: 'answer', body });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe('/api/sync');
    expect(seen[0]?.method).toBe('POST');
    expect(seen[0]?.headers.get('content-type')).toBe('application/json');
    expect(JSON.parse(seen[0]?.body as string)).toStrictEqual(REQUEST);
  });

  test('この保存が、どのアカウントの写しにつないであるかを、送るたびに読んで、要求に書く', async () => {
    const { seen, fetch } = answering(() => Response.json({}));
    let now = 'account-1';
    const transport = httpTransport({ client: createApiClient({ fetch }), account: () => Promise.resolve(now), clock: manualClock().clock });
    await transport(REQUEST, never);
    now = 'account-2';
    await transport(REQUEST, never);
    expect(seen.map(({ headers }) => headers.get(ACCOUNT_HEADER))).toStrictEqual(['account-1', 'account-2']);
  });

  test('つないでいない・読めないときは、送らずに、offline（読めなかった訳は、記録に出す）。読んでいるあいだに、やめたときも、送らない', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { seen, fetch } = answering(() => Response.json({}));
    const timer = manualClock();
    const using = (account: () => Promise<string | null>) => httpTransport({ client: createApiClient({ fetch }), account, clock: timer.clock });
    expect(await using(() => Promise.resolve(null))(REQUEST, never)).toStrictEqual({ type: 'offline' });
    expect(error).not.toHaveBeenCalled();
    const boom = new Error('読めない');
    expect(await using(() => Promise.reject(boom))(REQUEST, never)).toStrictEqual({ type: 'offline' });
    expect(error.mock.calls).toStrictEqual([[boom]]);
    error.mockRestore();
    const stop = new AbortController();
    let read = (_account: string): void => {};
    const reading = new Promise<string>((resolve) => {
      read = resolve;
    });
    const sent = using(() => reading)(REQUEST, stop.signal);
    stop.abort();
    read('account-1');
    expect(await sent).toStrictEqual({ type: 'offline' });
    expect([seen.length, timer.planned.length]).toStrictEqual([0, 0]);
  });

  test('答えの状態と本文ごとの、通信の結果', async () => {
    const cases: readonly [string, () => Response, Reply][] = [
      ['429 と待ち時間', () => refusedWith('busy', { 'retry-after': '120' }), { type: 'busy', retryAfterMs: 120_000 }],
      ['429（載せた先の答え。本文は、JSON でない）', () => new Response('rate limited', { status: 429 }), { type: 'busy', retryAfterMs: null }],
      ['サイトを止めている', () => refusedWith('maintenance'), { type: 'busy', retryAfterMs: null }],
      ['同期を止めている', () => refusedWith('feature-stopped'), { type: 'busy', retryAfterMs: null }],
      ['ログインが切れた', () => refusedWith('signed-out'), { type: 'signed-out' }],
      ['入室を許可されていない', () => refusedWith('not-admitted'), { type: 'not-admitted' }],
      ['止められている', () => refusedWith('suspended'), { type: 'suspended' }],
      ['退会の予約がある', () => refusedWith('withdrawing'), { type: 'withdrawing' }],
      ['つないだ端末の一覧に無い', () => refusedWith('unlinked'), { type: 'unlinked' }],
      ['今のログインが、つないだ人ではない', () => refusedWith('other-account'), { type: 'unlinked' }],
      ['管理者が、この人の同期を止めている', () => refusedWith('sync-held'), { type: 'sync-held' }],
      ['読めない要求', () => refusedWith('bad-request'), { type: 'rejected' }],
      ['大きすぎる要求', () => refusedWith('too-large'), { type: 'rejected' }],
      ['道が無い（前の版のサーバー）', () => refusedWith('not-found'), { type: 'rejected' }],
      ['知らない断り', () => Response.json({ error: 'later-name' }, { status: 403 }), { type: 'rejected' }],
      ['サーバーの中の失敗', () => refusedWith('failed'), { type: 'offline' }],
      ['載せた先の不調（502）', () => new Response('<html>bad gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } }), { type: 'offline' }],
      ['画面のファイルが返った（200 の HTML）', () => new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } }), { type: 'offline' }],
      ['壊れた JSON', () => new Response('{"status":', { status: 200, headers: JSON_TYPE }), { type: 'offline' }],
    ];
    for (const [name, answer, reply] of cases) {
      const transport = httpTransport({ client: createApiClient({ fetch: answering(answer).fetch }), account, clock: manualClock().clock });
      expect(await transport(REQUEST, never), name).toStrictEqual(reply);
    }
  });

  test('届かない（fetch が投げた・すぐに投げた）は、投げずに offline。時間切れの予定は、取り消す', async () => {
    const failures: ((input: RequestInfo | URL, init?: RequestInit) => Promise<Response>)[] = [
      () => Promise.reject(new TypeError('Failed to fetch')),
      () => {
        throw new TypeError('すぐに投げる');
      },
    ];
    for (const fetch of failures) {
      const timer = manualClock();
      const transport = httpTransport({ client: createApiClient({ fetch }), account, clock: timer.clock });
      expect(await transport(REQUEST, never)).toStrictEqual({ type: 'offline' });
      expect(timer.planned).toHaveLength(1);
      expect(timer.live()).toHaveLength(0);
    }
  });

  test('時間の上限は、決めた長さ（SYNC_TIMEOUT_MS）で計る。渡せば、渡した長さ。済んだら、予定を取り消す', async () => {
    for (const [given, expected] of [
      [undefined, SYNC_TIMEOUT_MS],
      [5_000, 5_000],
    ] as const) {
      const timer = manualClock();
      const transport = httpTransport({ client: createApiClient({ fetch: answering(() => Response.json({})).fetch }), account, clock: timer.clock, ...(given === undefined ? {} : { timeoutMs: given }) });
      await transport(REQUEST, never);
      expect(timer.planned.map((task) => task.ms)).toStrictEqual([expected]);
      expect(timer.live()).toHaveLength(0);
    }
    expect(SYNC_TIMEOUT_MS).toBe(120_000);
  });

  /** 合図（signal）が切られるまで、答えない fetch。切られたら、ブラウザと同じに、AbortError で失敗する。 */
  function hanging() {
    const seen: { signal: AbortSignal | null | undefined }[] = [];
    const fetch = (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
      new Promise((_resolve, reject) => {
        seen.push({ signal: init?.signal });
        init?.signal?.addEventListener('abort', () => reject(new DOMException('The operation was aborted.', 'AbortError')));
      });
    return { seen, fetch };
  }

  test('時間の上限を過ぎたら、通信をやめて、offline', async () => {
    const timer = manualClock();
    const net = hanging();
    const transport = httpTransport({ client: createApiClient({ fetch: net.fetch }), account, clock: timer.clock });
    const sent = transport(REQUEST, never);
    await sending();
    expect(net.seen).toHaveLength(1);
    expect(net.seen[0]?.signal?.aborted).toBe(false);
    timer.fire();
    expect(net.seen[0]?.signal?.aborted).toBe(true);
    expect(await sent).toStrictEqual({ type: 'offline' });
  });

  test('回す仕掛けが、合図を切ったら、通信をやめて、offline。時間切れの予定は、取り消す。合図に付けた聞き手は、外す', async () => {
    const timer = manualClock();
    const net = hanging();
    const stop = new AbortController();
    const added = vi.spyOn(stop.signal, 'addEventListener');
    const removed = vi.spyOn(stop.signal, 'removeEventListener');
    const transport = httpTransport({ client: createApiClient({ fetch: net.fetch }), account, clock: timer.clock });
    const sent = transport(REQUEST, stop.signal);
    await sending();
    expect(net.seen[0]?.signal?.aborted).toBe(false);
    stop.abort();
    expect(net.seen[0]?.signal?.aborted).toBe(true);
    expect(await sent).toStrictEqual({ type: 'offline' });
    expect(timer.live()).toHaveLength(0);
    expect(added).toHaveBeenCalledTimes(1);
    expect(removed).toHaveBeenCalledTimes(1);
    expect(removed.mock.calls[0]?.[1]).toBe(added.mock.calls[0]?.[1]);
  });

  test('済んだあとで、合図が切られても、何も起きない（聞き手は、外してある）', async () => {
    const stop = new AbortController();
    const { seen, fetch } = answering(() => Response.json({}));
    const transport = httpTransport({ client: createApiClient({ fetch }), account, clock: manualClock().clock });
    await transport(REQUEST, stop.signal);
    stop.abort();
    expect(seen[0]?.signal?.aborted).toBe(false);
  });

  test('はじめから切られた合図では、送らない（offline。時間切れの予定も、作らない）', async () => {
    const timer = manualClock();
    const { seen, fetch } = answering(() => Response.json({}));
    const stop = new AbortController();
    stop.abort();
    const transport = httpTransport({ client: createApiClient({ fetch }), account, clock: timer.clock });
    expect(await transport(REQUEST, stop.signal)).toStrictEqual({ type: 'offline' });
    expect(seen).toHaveLength(0);
    expect(timer.planned).toHaveLength(0);
  });

  test('答えの本文を読んでいる途中で、時間の上限を過ぎても、offline（本文の読みかけを、答えにしない）', async () => {
    const timer = manualClock();
    // 頭（状態とヘッダー）は、すぐに返る。本文は、合図が切られるまで、終わらない。
    const fetch = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"status":"ok",'));
          init?.signal?.addEventListener('abort', () => controller.error(new DOMException('The operation was aborted.', 'AbortError')));
        },
      });
      return new Response(stream, { status: 200, headers: JSON_TYPE });
    };
    const transport = httpTransport({ client: createApiClient({ fetch }), account, clock: timer.clock });
    const sent = transport(REQUEST, never);
    // 頭が返って、本文を読み始めるまで、待つ。
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(timer.live()).toHaveLength(1);
    timer.fire();
    expect(await sent).toStrictEqual({ type: 'offline' });
  });
});

describe('サーバーの API の振り分けに、直に渡す（共有のデータの要らない断り）', () => {
  // 入口は、`HALT` → 送り元の確かめ → 管理の画面のボタンの分 → ログイン、の順に見る。前の2つには、共有のデータが無くても、答える。
  const through = (env: Record<string, string>, headers: Record<string, string> = {}) =>
    httpTransport({
      client: createApiClient({ fetch: (input, init) => api.request(input, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), ...headers } }, env) }),
      account,
      clock: manualClock().clock,
    });

  test('サイトを止めている・同期を止めているあいだは、busy（待ち時間は、言われない）', async () => {
    for (const halt of ['site', 'all', 'sync']) {
      expect(await through({ HALT: halt })(REQUEST, never), halt).toStrictEqual({ type: 'busy', retryAfterMs: null });
    }
  });

  test('送り元を言わない要求は、受け取らずに断られる（rejected）', async () => {
    expect(await through({})(REQUEST, never)).toStrictEqual({ type: 'rejected' });
  });

  test('共有のデータが読めなければ、止まっているかが分からないので、落ちたときの断り（offline。signed-out とは、読まない）', async () => {
    const own = { origin: 'http://localhost', 'sec-fetch-site': 'same-origin' };
    expect(await through({}, own)(REQUEST, never)).toStrictEqual({ type: 'offline' });
  });
});

describe('回す仕掛け・端末の入れ物と、つなぐ', () => {
  const N = (id: string, over: Partial<Note> = {}): Note => ({ id, title: 't', body: 'b', tags: [], ...over });
  const opened: LocalDb[] = [];

  afterEach(async () => {
    for (const db of opened.splice(0)) db.close();
    vi.restoreAllMocks();
  });

  /** 模型のサーバー（1人分）を、受け口の代わりに置く。本文は、通信に載ったとおり、文字から読む。 */
  function modelServer() {
    const world: { server: MemoryServer; calls: number; refuse: (() => Response)[] } = { server: newMemoryServer('e0'), calls: 0, refuse: [] };
    const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      world.calls += 1;
      const refusal = world.refuse.shift();
      if (refusal !== undefined) return refusal();
      if (urlOf(input) !== '/api/sync' || init?.method !== 'POST') return refusedWith('not-found');
      const read = readRequest(JSON.parse(init.body as string));
      if (read === null) return refusedWith('bad-request');
      const served = serve(TEST_KINDS, world.server, read, Date.now(), ROOMY);
      world.server = served.server;
      return new Response(JSON.stringify(served.response), { headers: JSON_TYPE });
    };
    return { world, fetch };
  }

  /** 端末1台（保存・入れ物・回す仕掛け）。通信は、実物。 */
  function device(name: string, fetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) {
    const db = new LocalDb(`transport-${name}`, { indexedDB: new IDBFactory(), IDBKeyRange });
    opened.push(db);
    const store = new DeviceStore(db, { kinds: TEST_KINDS, newName: () => name, changed: () => {} });
    const statuses: SyncStatus[] = [];
    const runner = new SyncRunner({
      store,
      transport: httpTransport({ client: createApiClient({ fetch }), account }),
      hold: (work) => work(),
      bell: { ring: () => {}, listen: () => () => {} },
      clock: systemClock,
      visible: () => true,
    });
    runner.subscribe((status) => statuses.push(status));
    let seen = 0;
    /** 次の1回りが、始まって（syncing）、終わる（syncing でない様子が出る）まで、待つ。終わったときの様子を返す。 */
    const settled = async (): Promise<SyncStatus> => {
      for (let turn = 0; turn < 2_000; turn++) {
        const began = statuses.findIndex((status, index) => index >= seen && status.state === 'syncing');
        const ended = began < 0 ? -1 : statuses.findIndex((status, index) => index > began && status.state !== 'syncing');
        if (ended >= 0) {
          seen = ended + 1;
          return statuses[ended] as SyncStatus;
        }
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      throw new Error('1回りが、終わらない');
    };
    /** 生きている1件の中身。 */
    const alive = async (): Promise<unknown[]> => (await db.items.toArray()).filter((row) => row.value !== null).map((row) => row.value);
    return { store, runner, statuses, settled, alive };
  }

  test('1台が書いたものが、受け口を通って、もう1台に届く', async () => {
    const net = modelServer();
    const first = device('device-a', net.fetch);
    await first.store.edit('note', 'a', N('a', { title: '書いた' }));
    first.runner.start();
    expect(await first.settled()).toMatchObject({ state: 'ready' });
    expect(await first.store.unsent()).toBe(0);
    expect(net.world.server.items.get('note/a')?.value).toStrictEqual(N('a', { title: '書いた' }));

    const second = device('device-b', net.fetch);
    second.runner.start();
    expect(await second.settled()).toMatchObject({ state: 'ready' });
    expect(await second.alive()).toStrictEqual([N('a', { title: '書いた' })]);
    await first.runner.stop();
    await second.runner.stop();
  });

  test.each([
    ['signed-out', 'signed-out'],
    ['not-admitted', 'not-admitted'],
    ['suspended', 'suspended'],
    ['withdrawing', 'withdrawing'],
    ['sync-held', 'sync-held'],
  ] as const)('%s と断られたら、止まる（blocked）。手元の変更は、残る。start し直して、通れば、届く', async (code, why) => {
    const net = modelServer();
    const tab = device('device-a', net.fetch);
    await tab.store.edit('note', 'a', N('a'));
    net.world.refuse.push(() => refusedWith(code));
    tab.runner.start();
    expect(await tab.settled()).toStrictEqual({ state: 'blocked', why });
    expect(net.world.calls).toBe(1);
    expect(await tab.store.unsent()).toBe(1);
    expect(net.world.server.items.size).toBe(0);
    tab.runner.start();
    expect(await tab.settled()).toMatchObject({ state: 'ready' });
    expect(await tab.store.unsent()).toBe(0);
    await tab.runner.stop();
  });

  test('受け取らずに断られたら（bad-request）、長く待つ（retrying・stalled）。待ちは、入れ物に覚える。手元の変更は、残る', async () => {
    const net = modelServer();
    const tab = device('device-a', net.fetch);
    await tab.store.edit('note', 'a', N('a'));
    net.world.refuse.push(() => refusedWith('bad-request'));
    const before = Date.now();
    tab.runner.start();
    const status = await tab.settled();
    expect(status).toMatchObject({ state: 'retrying', why: 'stalled' });
    const at = (status as { at: number }).at;
    expect(at).toBeGreaterThanOrEqual(before + RUNNER_TIMING.stuckWaitMs);
    expect((await tab.store.state()).held).toStrictEqual({ why: 'stalled', until: at });
    expect(await tab.store.unsent()).toBe(1);
    expect(net.world.calls).toBe(1);
    await tab.runner.stop();
  });

  test('サイトを止めているあいだは、待つ（retrying・busy）。待ちは、入れ物に覚える', async () => {
    const net = modelServer();
    const tab = device('device-a', net.fetch);
    net.world.refuse.push(() => refusedWith('maintenance'));
    const before = Date.now();
    tab.runner.start();
    const status = await tab.settled();
    expect(status).toMatchObject({ state: 'retrying', why: 'busy' });
    expect((status as { at: number }).at).toBeGreaterThanOrEqual(before + RUNNER_TIMING.busyWaitMs);
    expect((await tab.store.state()).held).toMatchObject({ why: 'busy' });
    await tab.runner.stop();
  });
});
