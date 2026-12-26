import { readReply } from '@eliterundb/api-contract';
import { newDeviceMeta, requestOf } from '@eliterundb/sync';
import { createExecutionContext } from 'cloudflare:test';
import { env as workerEnv } from 'cloudflare:workers';
import { Hono } from 'hono';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { api, type Bindings } from './api.ts';
import { entry, type EntryBindings, entryFor, entryOf } from './entry.ts';
import entrypoint from './index.ts';
import { LIMIT_ANSWER_MS, LIMIT_RETRY_SECONDS, overLimit, overLimitRefusal, type RequestLimit } from './limit.ts';
import { fakeAuthenticator } from './login/fake-authenticator.ts';
import { SESSION_COOKIE, startSession } from './login/session.ts';
import { shared, type SharedDb } from './shared/db.ts';
import type { UserStores } from './user/stores.ts';

// 続けて送られる要求の上限（DK-0096）。縛りは、試験が作る（決めた回数まで通すもの・いつも断るもの・壊れたもの）。
// 共有のデータと、利用者ごとの入れ物は、試験の実行環境の、本物の D1 と Durable Object。
// 本物の縛り（手元の作り物）が、決めた数で断って、時間がたつと戻ることは、手元で動かして確かめる（DK-0096 の「確かめ」）。

const db: SharedDb = workerEnv.DB;
const EPOCH = '2026-01-01';
const HERE = 'http://localhost';
const ADMIN_ID = '410000000000000009';
const OWN = { origin: HERE, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };

type Point = { indexes: string[]; blobs: string[]; doubles: number[] };

/** 鍵ごとに、`room` 回まで通す縛り。聞かれた引数を、書き留める。 */
function counting(room: number) {
  const asked: unknown[] = [];
  const counts = new Map<string, number>();
  const LIMIT: RequestLimit = {
    limit: async (options) => {
      asked.push(options);
      const before = counts.get(options.key) ?? 0;
      if (before >= room) return { success: false };
      counts.set(options.key, before + 1);
      return { success: true };
    },
  };
  return { asked, counts, LIMIT };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('縛りに聞く（overLimit）', () => {
  /** 落ちた記録に出た行。 */
  const logged = () => vi.spyOn(console, 'error').mockImplementation(() => {});

  test('縛りが断れば、true。通せば、false。渡すのは、アカウントの番号と、読むだけかどうかから作った鍵だけ', async () => {
    const lines = logged();
    const { asked, LIMIT } = counting(1);
    expect(await overLimit({ LIMIT }, 'acc-1', false)).toBe(false);
    expect(await overLimit({ LIMIT }, 'acc-1', false)).toBe(true);
    // 読むだけの要求と、ほかの要求は、別に数える。ほかの人の分も、別。
    expect(await overLimit({ LIMIT }, 'acc-1', true)).toBe(false);
    expect(await overLimit({ LIMIT }, 'acc-2', false)).toBe(false);
    expect(await overLimit({ LIMIT }, 'acc-1', true)).toBe(true);
    expect(asked).toStrictEqual([{ key: 'acc-1 write' }, { key: 'acc-1 write' }, { key: 'acc-1 read' }, { key: 'acc-2 write' }, { key: 'acc-1 read' }]);
    expect(lines).not.toHaveBeenCalled();
  });

  test('縛りは、縛りの口として呼ぶ（外して呼ばない）', async () => {
    class Strict {
      #room = 0;
      async limit(): Promise<{ success: boolean }> {
        return { success: this.#room > 0 };
      }
    }
    expect(await overLimit({ LIMIT: new Strict() }, 'acc-1', false)).toBe(true);
  });

  test('縛りが無ければ、通す（何も、記録に出さない）', async () => {
    const lines = logged();
    for (const env of [undefined, {}]) expect(await overLimit(env, 'acc-1', false)).toBe(false);
    expect(lines).not.toHaveBeenCalled();
  });

  test('縛りが投げる・読むと投げる・断りの形でない答えを返す：通す。落ちた記録には、決まった語だけ（番号も、文も、出さない）', async () => {
    const broken: [string, () => { LIMIT?: RequestLimit }, boolean][] = [
      ['すぐに投げる', () => ({ LIMIT: { limit: () => { throw new Error('secret acc-1'); } } }), true],
      ['あとで投げる', () => ({ LIMIT: { limit: () => Promise.reject(new Error('secret acc-1')) } }), true],
      ['読むと投げる', () => Object.defineProperty({}, 'LIMIT', { get: () => { throw new Error('secret acc-1'); } }), true],
      ['答えが、無い', () => ({ LIMIT: { limit: async () => undefined as never } }), true],
      ['口が、無い', () => ({ LIMIT: {} as never }), true],
      ['空の答え', () => ({ LIMIT: { limit: async () => ({}) as never } }), false],
      ['真偽でない答え', () => ({ LIMIT: { limit: async () => ({ success: 0 }) as never } }), false],
    ];
    for (const [name, make, noted] of broken) {
      const lines = logged();
      expect(await overLimit(make(), 'acc-1', false), name).toBe(false);
      expect(lines.mock.calls.length, name).toBe(noted ? 1 : 0);
      if (noted) expect(lines.mock.calls[0]?.[0], name).toBe('limit failed');
      expect(JSON.stringify(lines.mock.calls), name).not.toMatch(/secret|acc-1/);
      vi.restoreAllMocks();
    }
  });

  test('縛りが、答えないとき：決めた時間だけ待って、通す。それまでに答えれば、その答え。待つ予定は、残さない', async () => {
    const lines = logged();
    vi.useFakeTimers();
    const slow = (ms: number, success: boolean): RequestLimit => ({ limit: () => new Promise((resolve) => setTimeout(() => resolve({ success }), ms)) });
    const run = async (LIMIT: RequestLimit, ms: number) => {
      let over: boolean | null = null;
      void overLimit({ LIMIT }, 'acc-1', false).then((value) => {
        over = value;
      });
      await vi.advanceTimersByTimeAsync(ms);
      return over;
    };
    const hung: RequestLimit = { limit: () => new Promise(() => {}) };
    expect(await run(hung, LIMIT_ANSWER_MS - 1)).toBe(null);
    await vi.advanceTimersByTimeAsync(1);
    expect(await run(hung, LIMIT_ANSWER_MS)).toBe(false);
    expect(lines.mock.calls.map((call) => call[0])).toStrictEqual(['limit failed', 'limit failed']);
    // 間に合った答えは、そのまま。遅れた答えは、使わない（遅れて投げても、どこにも、こぼれない）。
    expect(await run(slow(LIMIT_ANSWER_MS - 1, false), LIMIT_ANSWER_MS - 1)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(await run(slow(LIMIT_ANSWER_MS + 1, false), LIMIT_ANSWER_MS + 1)).toBe(false);
    expect(await run({ limit: () => new Promise((_, reject) => setTimeout(() => reject(new Error('late')), LIMIT_ANSWER_MS + 1)) }, LIMIT_ANSWER_MS + 1)).toBe(false);
    expect(await run({ limit: async () => ({ success: true }) }, 0)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    // 長すぎると、縛りの不調のあいだ、全員が待つ。短すぎると、いつも間に合わずに、1度も断らない。
    expect(LIMIT_ANSWER_MS).toBeLessThanOrEqual(1_000);
    expect(LIMIT_ANSWER_MS).toBeGreaterThanOrEqual(200);
  });

  test('断りの答え：429・busy・待つ秒数。呼んだ側は、その秒数だけ待つ busy と読む', async () => {
    const res = overLimitRefusal();
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('60');
    expect(res.headers.get('content-type')).toMatch(/^application\/json/);
    expect(await res.clone().json()).toStrictEqual({ error: 'busy' });
    expect(await readReply(res)).toStrictEqual({ type: 'busy', retryAfterMs: LIMIT_RETRY_SECONDS * 1000 });
  });
});

/** 来る人のログイン。 */
const tokens = { one: '', two: '', pending: '', suspended: '', withdrawing: '', admin: '' };
/** アカウントの番号は、試験ごとに変える（入れ物が、前の試験の中身を、引き継がない）。 */
let run = 0;
const passkeys = { setting: '' };
const idOf = (who: keyof typeof tokens) => `acc-limit-${run}-${who}`;

beforeAll(async () => {
  await shared.check({ DB: db });
  passkeys.setting = (await fakeAuthenticator('es256')).setting;
});

beforeEach(async () => {
  run += 1;
  const now = Date.now();
  for (const table of ['accounts', 'suspensions']) await db.prepare(`DELETE FROM ${table}`).run();
  const people: [keyof typeof tokens, string, number | null][] = [
    ['one', '410000000000000001', now],
    ['two', '410000000000000002', now],
    ['pending', '410000000000000003', null],
    ['suspended', '410000000000000004', now],
    ['withdrawing', '410000000000000005', now],
    ['admin', ADMIN_ID, null],
  ];
  for (const [who, discord, admitted] of people) {
    await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, ?, ?, ?)`).bind(idOf(who), discord, now, admitted).run();
    tokens[who] = await startSession(db, idOf(who), EPOCH, now);
  }
  await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES ('410000000000000004', ?, NULL)`).bind(now).run();
});

/** 呼ばれた入れ物の名前と、数えた点を、書き留める縛り。 */
function watching(rest: Bindings) {
  const points: Point[] = [];
  const stores: string[] = [];
  const USER: UserStores = {
    idFromName: (name) => {
      stores.push(name);
      return workerEnv.USER.idFromName(name);
    },
    get: (id) => workerEnv.USER.get(id as DurableObjectId) as unknown as ReturnType<UserStores['get']>,
  };
  const env: Bindings = { DB: db, SESSION_EPOCH: EPOCH, ADMIN_DISCORD_ID: ADMIN_ID, ADMIN_PASSKEYS: passkeys.setting, USER, CUTS: workerEnv.CUTS, USAGE: { writeDataPoint: (point) => void points.push(structuredClone(point)) }, ...rest };
  return { points, stores, env };
}

type Ask = readonly [method: 'GET' | 'POST', path: string, body?: unknown];
const call = (env: Bindings, token: string | null, [method, path, body]: Ask, headers: Record<string, string> = OWN) =>
  entrypoint.fetch(
    new Request(`${HERE}${path}`, {
      method,
      headers: token === null ? headers : { ...headers, cookie: `${SESSION_COOKIE}=${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }) as Parameters<typeof entrypoint.fetch>[0],
    env,
    createExecutionContext(),
  );

const SYNC: Ask = ['POST', '/api/sync', requestOf(newDeviceMeta('device-1'))];
const LIST: Ask = ['GET', '/api/sync/devices'];
const LINK: Ask = ['POST', '/api/sync/devices/link', { device: 'device-1' }];
const UNLINK: Ask = ['POST', '/api/sync/devices/unlink', { device: 'device-1' }];
const ERASE: Ask = ['POST', '/api/sync/copy/erase'];
const KEEP: Ask = ['POST', '/api/sync/copy/keep'];
const LEAVE: Ask = ['POST', '/api/withdrawal/request'];
const STAY: Ask = ['POST', '/api/withdrawal/cancel'];

describe('道の入口で、続きすぎた人の分だけを断る（Worker の入口から）', () => {
  test('数える道と、断らないと名乗る道（外す・写しを消す予約と、その取り消し・退会と、その取り消し・記録の申請の取り消し・狭める・取り下げる）は、ここに並ぶものだけ（足したら、ここで見える）', () => {
    const all = api.routes.flatMap((route) => {
      const found = entryOf(route.handler);
      return found === undefined ? [] : [{ route: `${route.method} ${route.path}`, ...found }];
    });
    expect(all.filter((d) => d.unlimited === true).map((d) => d.route)).toStrictEqual([
      'POST /api/withdrawal/request',
      'POST /api/withdrawal/cancel',
      'POST /api/sync/devices/unlink',
      'POST /api/sync/copy/erase',
      'POST /api/sync/copy/keep',
      'POST /api/records/cancel',
      'POST /api/records/narrow',
      'POST /api/records/drop',
    ]);
    // ログインを読まない道と、止めていても答える道（管理の道の全部を含む）は、数えない。
    expect(all.filter((d) => d.unlimited !== true && d.who !== 'anyone' && d.open === undefined).map((d) => d.route)).toStrictEqual([
      'GET /api/catalog',
      'POST /api/sync',
      'GET /api/sync/devices',
      'POST /api/sync/devices/link',
      ...['name', 'send', 'resend', 'fix', 'add'].map((path) => `POST /api/records/${path}`),
      'GET /api/records/own',
      'GET /api/records/own/one',
      'POST /api/records/return',
      'GET /api/records/shown',
      'GET /api/records/shown/parts',
      'GET /api/records/shown/one',
    ]);
  });

  test('いつも断る縛りでも、断られるのは、数える道だけ。断ったら、入れ物を呼ばず、refused・429 を1点。ほかの道は、縛りに聞かない', async () => {
    const cases: [string | null, Ask, number][] = [
      [tokens.one, SYNC, 429],
      [tokens.one, LIST, 429],
      [tokens.one, LINK, 429],
      [tokens.one, UNLINK, 200],
      [tokens.one, ERASE, 200],
      [tokens.one, KEEP, 200],
      [tokens.one, ['GET', '/api/session'], 200],
      [tokens.admin, ['POST', '/api/admin/leave'], 200],
      [null, ['GET', '/api/health'], 200],
      [null, ['GET', '/api/health/data'], 200],
      [null, ['POST', '/api/login/key', { key: 'x' }], 200],
      [tokens.one, ['GET', '/api/none'], 404],
      // 退会すると、その人のログインが切れるので、さいごに。取り消すのは、予約が無くても、受ける（ほかの人で、見る）。
      [tokens.two, STAY, 200],
      [tokens.one, LEAVE, 200],
      [tokens.two, ['POST', '/api/session/sign-out'], 200],
    ];
    for (const [token, ask, status] of cases) {
      const limit = counting(0);
      const { points, stores, env } = watching({ LIMIT: limit.LIMIT });
      const res = await call(env, token, ask);
      const name = `${ask[0]} ${ask[1]}`;
      expect(res.status, name).toBe(status);
      expect(limit.asked.length, name).toBe(status === 429 ? 1 : 0);
      if (status !== 429) continue;
      expect(await res.clone().json(), name).toStrictEqual({ error: 'busy' });
      expect(res.headers.get('cache-control'), name).toBe('no-store');
      expect(await readReply(res), name).toStrictEqual({ type: 'busy', retryAfterMs: 60_000 });
      expect(stores, name).toStrictEqual([]);
      expect(points, name).toStrictEqual([{ indexes: ['sync'], blobs: ['refused', '429'], doubles: [0] }]);
    }
  });

  test('1人の分がいっぱいでも、ほかの人は通る。同じ人の、一覧と、外す・消す予約・取り消しも、通る。待って、数が戻れば、同じ端末が、そのまま通る', async () => {
    const limit = counting(3);
    const { env, points } = watching({ LIMIT: limit.LIMIT });
    // 送る所の IP アドレスは、毎回、違う。それでも、同じ人なら、同じ数に入る。
    let sent = 0;
    const status = async (token: string, ask: Ask) => {
      sent += 1;
      return (await call(env, token, ask, { ...OWN, 'cf-connecting-ip': `198.51.100.${sent}` })).status;
    };
    expect(await status(tokens.one, LINK)).toBe(200);
    expect(await status(tokens.one, SYNC)).toBe(200);
    // 断られた要求も、受けた要求も、同じ数に入る（中身は、見ない）。
    expect(await status(tokens.one, ['POST', '/api/sync', { broken: true }])).toBe(400);
    expect(await status(tokens.one, SYNC)).toBe(429);
    expect(await status(tokens.one, LINK)).toBe(429);
    expect(await status(tokens.two, LINK)).toBe(200);
    expect(await status(tokens.two, SYNC)).toBe(200);
    // 一覧を読んで、外す（別の端末から、送り続けている端末を、外せる）。
    const list = await call(env, tokens.one, LIST);
    expect(((await list.json()) as { devices: { device: string }[] }).devices.map((d) => d.device)).toStrictEqual(['device-1']);
    expect(await (await call(env, tokens.one, ERASE)).json()).toMatchObject({ erasing: { dueAt: expect.any(Number) } });
    expect(await (await call(env, tokens.one, KEEP)).json()).toStrictEqual({ kept: true });
    expect(await status(tokens.one, SYNC)).toBe(429);
    expect(await (await call(env, tokens.one, UNLINK)).json()).toStrictEqual({ unlinked: true });
    // 数が戻った。外した端末は、つないでいない（断りの訳が、もとのとおりに戻る）。つなぎ直せば、通る。
    limit.counts.clear();
    expect(await (await call(env, tokens.one, SYNC)).json()).toStrictEqual({ error: 'unlinked' });
    expect(await status(tokens.one, LINK)).toBe(200);
    expect(await status(tokens.one, SYNC)).toBe(200);
    expect(points.filter((point) => point.blobs[1] === '429')).toHaveLength(3);
    expect([...limit.counts.keys()]).toStrictEqual([`${idOf('one')} write`]);
  });

  test('通らない人（送り元・ログイン・入室・利用の停止・退会の予約）と、止めているあいだは、もとの訳で断り、数えない', async () => {
    await db.prepare(`INSERT INTO withdrawals (account_id, requested_at, due_at) VALUES (?, ?, ?)`).bind(idOf('withdrawing'), Date.now(), Date.now() + 1_000_000).run();
    const cases: [string | null, string, Record<string, string>, Bindings][] = [
      [null, 'signed-out', OWN, {}],
      [tokens.pending, 'not-admitted', OWN, {}],
      [tokens.suspended, 'suspended', OWN, {}],
      [tokens.withdrawing, 'withdrawing', OWN, {}],
      [tokens.one, 'cross-origin', { ...OWN, origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }, {}],
      [tokens.one, 'maintenance', OWN, { HALT: 'site' }],
      [tokens.one, 'feature-stopped', OWN, { HALT: 'sync' }],
    ];
    for (const [token, code, headers, rest] of cases) {
      const limit = counting(0);
      const res = await call(watching({ LIMIT: limit.LIMIT, ...rest }).env, token, SYNC, headers);
      expect(await res.json(), code).toStrictEqual({ error: code });
      expect(limit.asked, code).toStrictEqual([]);
    }
  });

  test('ログインを確かめられないとき（共有のデータの、その日の枠が尽きた）は、上限の断りと、待つ秒数でも、数えた点でも、見分けられる', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const limit = counting(0);
    const DB: SharedDb = { prepare: () => { throw new Error("D1_ERROR: exceeded D1's free tier daily row read limit"); }, batch: () => Promise.reject(new Error('unused')) };
    const { points, env } = watching({ LIMIT: limit.LIMIT, DB });
    const res = await call(env, tokens.one, SYNC);
    expect(res.status).toBe(429);
    // 枠が戻るまで（1日の変わり目を、60 秒過ぎるまで）なので、いつも、60 秒より長い。
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(LIMIT_RETRY_SECONDS);
    expect(points).toStrictEqual([{ indexes: ['sync'], blobs: ['failed', '429'], doubles: [0] }]);
    expect(limit.asked).toStrictEqual([]);
  });

  test('縛りが無い・投げる・答えないとき、同期は、ふつうに通る（答えも、数えた点の結果も、同じ）', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const limits: [string, Bindings][] = [
      ['無い', {}],
      ['投げる', { LIMIT: { limit: () => Promise.reject(new Error('down')) } }],
      ['答えない', { LIMIT: { limit: () => new Promise(() => {}) } }],
      ['載せる設定の縛り（手元の作り物）', { LIMIT: workerEnv.LIMIT }],
    ];
    for (const [name, rest] of limits) {
      const { points, env } = watching(rest);
      expect(await (await call(env, tokens.one, LINK)).json(), name).toStrictEqual({ linked: true, erasing: false });
      const res = await call(env, tokens.one, SYNC);
      expect(res.status, name).toBe(200);
      expect(await res.json(), name).toMatchObject({ status: 'ok' });
      expect(points.map((point) => point.blobs), name).toStrictEqual([['ok', '200'], ['ok', '200']]);
    }
  });

  test('載せる設定の縛りは、この口で呼べる（手元の作り物に聞いて、落ちた記録が、出ない）', async () => {
    const lines = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await overLimit({ LIMIT: workerEnv.LIMIT }, idOf('one'), false)).toBe(false);
    expect(lines).not.toHaveBeenCalled();
  });
});

describe('入口の名乗りと、上限（entry。DK-0096）', () => {
  /** 名乗りの違う道を持つ、試しの振り分け。関所の無い形（だれでも読める）で作る。 */
  const app = new Hono<{ Bindings: EntryBindings }>()
    .get('/signed-in', entry({ feature: 'health', who: 'signed-in' }), (c) => c.json({}))
    .get('/reader', entryFor('open')({ feature: 'health', who: 'reader' }), (c) => c.json({}))
    .get('/open', entry({ feature: 'health', who: 'signed-in', open: 'maintenance' }), (c) => c.json({}))
    .get('/always', entry({ feature: 'health', who: 'signed-in', open: 'always' }), (c) => c.json({}))
    .get('/later', entry({ feature: 'health', who: 'signed-in', later: true }), (c) => c.json({}))
    .get('/unlimited', entry({ feature: 'health', who: 'signed-in', unlimited: true }), (c) => c.json({}))
    .get('/anyone', entry({ feature: 'health', who: 'anyone' }), (c) => c.json({}))
    .post('/signed-in', entry({ feature: 'health', who: 'signed-in' }), (c) => c.json({}));

  test('名乗りが無ければ、数える（あとから足した道が、黙って外れない）。ログインしていない人の読みと、ログインを読まない道は、数えない', async () => {
    const cases: [string, string, string | null, number, string[]][] = [
      ['GET', '/signed-in', 'one', 429, ['read']],
      ['HEAD', '/signed-in', 'one', 429, ['read']],
      ['POST', '/signed-in', 'one', 429, ['write']],
      ['GET', '/reader', 'one', 429, ['read']],
      ['GET', '/reader', null, 200, []],
      ['GET', '/later', 'one', 429, ['read']],
      ['GET', '/open', 'one', 200, []],
      ['GET', '/always', 'one', 200, []],
      ['GET', '/unlimited', 'one', 200, []],
      ['GET', '/anyone', 'one', 200, []],
    ];
    for (const [method, path, who, status, keys] of cases) {
      const limit = counting(0);
      const headers = who === null ? OWN : { ...OWN, cookie: `${SESSION_COOKIE}=${tokens.one}` };
      const res = await app.request(`${HERE}${path}`, { method, headers }, { DB: db, SESSION_EPOCH: EPOCH, LIMIT: limit.LIMIT });
      const name = `${method} ${path} ${who}`;
      expect(res.status, name).toBe(status);
      expect(limit.asked, name).toStrictEqual(keys.map((key) => ({ key: `${idOf('one')} ${key}` })));
    }
  });
});
