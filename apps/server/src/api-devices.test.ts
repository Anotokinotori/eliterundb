import { ACCOUNT_HEADER, API_FEATURES, type DeviceTraits, readReply, REFUSALS } from '@eliterundb/api-contract';
import { edit, FIRST_TIMES_ID, incoming, type MemoryDevice, newDeviceMeta, newMemoryDevice, outgoing, requestOf, SYNC_KINDS, type SyncRequest, type SyncResponse, syncResponseSchema } from '@eliterundb/sync';
import { createExecutionContext, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { env as workerEnv } from 'cloudflare:workers';
import { hc, type InferRequestType, type InferResponseType } from 'hono/client';
import { afterEach, beforeAll, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { type Api, api, type Bindings } from './api.ts';
import { entryOf } from './entry.ts';
import { stopsBy } from './fake-stops.ts';
import { haltedAs } from './halt.ts';
import { API_HEADERS } from './headers.ts';
import entrypoint from './index.ts';
import { SESSION_COOKIE, startSession } from './login/session.ts';
import { shared, type SharedDb } from './shared/db.ts';
import { DEVICE_LIMIT } from './user/devices.ts';
import { ERASE_WAIT_MS } from './user/erasure.ts';
import { type DeviceListing, erasureHalted, type HaltSeen, type UserStores, type UserStoreStub } from './user/stores.ts';
import type { UserStore } from './user/user-store.ts';

// つないだ端末の道（GET /api/sync/devices・POST /api/sync/devices/link・POST /api/sync/devices/unlink。DK-0077）と、
// 同期の受け口（POST /api/sync）の、つないだ端末かの確かめと、サーバーの写しを消す予約の道
// （POST /api/sync/copy/erase・POST /api/sync/copy/keep。DK-0079）を、Worker の入口（index.ts）から呼ぶ。
// 利用者ごとの入れ物は、試験の実行環境の、本物の Durable Object。共有のデータは、試験の実行環境の D1（手元の入れ物）。
// 止める切り替え（DK-0065）は、道には、試験が作った縛り（`watching({ HALT })`）で渡す（道は、それを読んで、入れ物の口にも渡す）。
// 入れ物に渡された値は、試験が差し替える（`halting`。載せた先では、どちらも、同じ秘密を読む）。

const db: SharedDb = workerEnv.DB;
const EPOCH = '2026-01-01';
const HERE = 'http://localhost';
const OWN = { origin: HERE, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
const FOREIGN = { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' };
const LIST = '/api/sync/devices';
const LINK = '/api/sync/devices/link';
const UNLINK = '/api/sync/devices/unlink';
const SYNC = '/api/sync';
const ERASE = '/api/sync/copy/erase';
const KEEP = '/api/sync/copy/keep';

type Point = { indexes: string[]; blobs: string[]; doubles: number[] };

/** 入れ物の束を包んで、引かれた名前と、呼ばれた口を、書き留める。 */
function watching(rest: Bindings = {}) {
  const points: Point[] = [];
  const asked: string[] = [];
  const called: string[] = [];
  const sent: string[] = [];
  const DB: SharedDb = {
    prepare: (sql) => {
      sent.push(sql);
      return db.prepare(sql);
    },
    batch: (statements) => db.batch(statements),
  };
  /** 呼ばれた口。止まっている、と渡されたときだけ、`halted` を付ける。 */
  const note = (name: string, seen: HaltSeen) => void called.push(seen.halted ? `${name} halted` : name);
  const USER: UserStores = {
    idFromName: (name) => {
      asked.push(name);
      return workerEnv.USER.idFromName(name);
    },
    get: (id) => {
      const stub = workerEnv.USER.get(id);
      return {
        sync: (body, seen) => {
          note('sync', seen);
          return stub.sync(body, seen);
        },
        linkDevice: (device, seen, traits) => {
          note(`link ${device}`, seen);
          return stub.linkDevice(device, seen, traits);
        },
        unlinkDevice: (device, seen) => {
          note(`unlink ${device}`, seen);
          return stub.unlinkDevice(device, seen);
        },
        listDevices: (seen) => {
          note('list', seen);
          return stub.listDevices(seen);
        },
        eraseCopy: (seen) => {
          note('erase', seen);
          return stub.eraseCopy(seen);
        },
        keepCopy: (seen) => {
          note('keep', seen);
          return stub.keepCopy(seen);
        },
        holdSync: (seen) => {
          note('hold', seen);
          return stub.holdSync(seen);
        },
        releaseSync: (seen) => {
          note('release', seen);
          return stub.releaseSync(seen);
        },
        copyState: (seen) => {
          note('state', seen);
          return stub.copyState(seen);
        },
        rewindCopy: (target, floor, seen) => {
          note('rewind', seen);
          return stub.rewindCopy(target, floor, seen);
        },
        wipe: () => {
          called.push('wipe');
          return stub.wipe();
        },
      };
    },
  };
  const env = { DB, SESSION_EPOCH: EPOCH, USER, CUTS: workerEnv.CUTS, USAGE: { writeDataPoint: (point) => void points.push(structuredClone(point)) }, ...rest } satisfies Bindings as Bindings;
  return { points, asked, called, sent, env };
}

const cookieOf = (token: string) => ({ cookie: `${SESSION_COOKIE}=${token}` });
/** Worker の入口（index.ts）を呼ぶ。 */
const call = (env: Bindings, path: string, init: RequestInit = {}) => entrypoint.fetch(new Request(`${HERE}${path}`, init) as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
/** 読む道を呼ぶ。 */
const get = (env: Bindings, token: string | null, path: string, headers: Record<string, string> = {}) => call(env, path, { headers: token === null ? headers : { ...headers, ...cookieOf(token) } });
/** 本文を送る。`body` が文字でなければ、JSON にする。 */
const post = (env: Bindings, token: string | null, path: string, body: unknown, headers: Record<string, string> = OWN) =>
  call(env, path, { method: 'POST', headers: token === null ? headers : { ...headers, ...cookieOf(token) }, body: typeof body === 'string' ? body : JSON.stringify(body) });

/** 何も送らない、同期の要求（受け取りに行くだけ）。 */
const pull = (device: string): SyncRequest => requestOf(newDeviceMeta(device));

/** うまくいった答えの、本文。 */
async function okOf<T>(res: Response): Promise<T> {
  expect(res.status).toBe(200);
  return (await res.json()) as T;
}
/** その人の、つないだ端末の名前（つないだ順）。 */
const namesOf = async (env: Bindings, token: string) => (await okOf<DeviceListing>(await get(env, token, LIST))).devices.map((d) => d.device);
/** 断りの名前と、状態の番号を見る。 */
async function expectRefused(res: Response, code: keyof typeof REFUSALS, name = '') {
  expect(res.status, name).toBe(REFUSALS[code]);
  expect(await res.text(), name).toBe(`{"error":"${code}"}`);
}

/** 模型の端末で、1往復する（要求を作る → 受け口 → 答えを当てる）。 */
async function exchange(env: Bindings, token: string, device: MemoryDevice): Promise<{ device: MemoryDevice; response: SyncResponse }> {
  const out = outgoing(SYNC_KINDS, device);
  const response = syncResponseSchema.parse(await okOf(await post(env, token, SYNC, out.request)));
  return { device: incoming(SYNC_KINDS, out.device, out.request, response), response };
}
const marksOf = (device: MemoryDevice) => device.items.get(`firstTimes/${FIRST_TIMES_ID}`)?.value;

/** 来る人のログイン。入室を許可された人が2人・入室の前の人・利用を止められている人。 */
const tokens = { one: '', two: '', pending: '', suspended: '' };
/** アカウントの番号は、試験ごとに変える（入れ物は、番号ごとに残るので、前の試験の中身を、引き継がない）。 */
let run = 0;
const ids = { one: '', two: '', pending: '', suspended: '' };

beforeAll(async () => {
  await shared.check({ DB: db });
});

beforeEach(async () => {
  run += 1;
  const now = Date.now();
  ids.one = `acc-devices-${run}-one`;
  ids.two = `acc-devices-${run}-two`;
  ids.pending = `acc-devices-${run}-pending`;
  ids.suspended = `acc-devices-${run}-suspended`;
  await db.prepare(`DELETE FROM accounts`).run();
  await db.prepare(`DELETE FROM suspensions`).run();
  await db
    .prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, '400000000000000001', ?, ?), (?, '400000000000000002', ?, ?), (?, '400000000000000003', ?, NULL), (?, '400000000000000004', ?, ?)`)
    .bind(ids.one, now, now, ids.two, now, now, ids.pending, now, ids.suspended, now, now)
    .run();
  await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES ('400000000000000004', ?, NULL)`).bind(now).run();
  tokens.one = await startSession(db, ids.one, EPOCH, now);
  tokens.two = await startSession(db, ids.two, EPOCH, now);
  tokens.pending = await startSession(db, ids.pending, EPOCH, now);
  tokens.suspended = await startSession(db, ids.suspended, EPOCH, now);
  // この試験から、外へ、要求を出さない。
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.reject(new Error('the tests do not reach the network')));
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** 5つの道（つないだ端末の3つと、写しを消す予約の2つ）。 */
const ROUTES: readonly (readonly [method: 'GET' | 'POST', path: string])[] = [
  ['GET', LIST],
  ['POST', LINK],
  ['POST', UNLINK],
  ['POST', ERASE],
  ['POST', KEEP],
];
/** 道を、決まった本文で呼ぶ。 */
const ask = (env: Bindings, token: string | null, [method, path]: (typeof ROUTES)[number], headers?: Record<string, string>) =>
  method === 'GET' ? get(env, token, path, headers) : post(env, token, path, { device: 'device-1' }, headers);

describe('名乗り', () => {
  test('どの道も、機能は sync、相手は member。止めていても答える・あとでよい・ほかのサイトから移ってくる、とは名乗らない。続けて送られても断らない（DK-0096）、と名乗るのは、外す・写しを消す・取り消す、だけ', () => {
    const unlimited = [UNLINK, ERASE, KEEP];
    for (const [method, path] of ROUTES) {
      const route = api.routes.find((r) => r.method === method && r.path === path);
      expect(entryOf(route?.handler), `${method} ${path}`).toStrictEqual({ feature: 'sync', who: 'member', ...(unlimited.includes(path) ? { unlimited: true } : {}) });
    }
  });
});

describe('つなぐ・一覧・外す', () => {
  test('始めは、空の一覧と、つないでおける数。決めたヘッダーが付く。数えるのは、sync・ok・200 の1点', async () => {
    const { env, points, asked, called } = watching();
    const res = await get(env, tokens.one, LIST);
    expect(res.headers.get('content-type')).toBe('application/json');
    for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), header).toBe(value);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await okOf(res)).toStrictEqual({ devices: [], limit: DEVICE_LIMIT, erasing: null, heldSince: null });
    expect(asked).toStrictEqual([ids.one]);
    expect(called).toStrictEqual(['list']);
    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({ indexes: ['sync'], blobs: ['ok', '200'] });
  });

  test('つなぐと、一覧に入る（名前と、つないだ時刻）。もう一度つないでも、同じ。外すと、一覧から消える。無い端末を外すと、unlinked が false', async () => {
    const { env, asked, called, points } = watching();
    const before = Date.now();
    expect(await okOf(await post(env, tokens.one, LINK, { device: 'device-1' }))).toStrictEqual({ linked: true, erasing: false });
    const after = Date.now();
    const first = await okOf<DeviceListing>(await get(env, tokens.one, LIST));
    expect(first.devices.map((d) => d.device)).toStrictEqual(['device-1']);
    expect(first.devices[0]?.linkedAt).toBeGreaterThanOrEqual(before);
    expect(first.devices[0]?.linkedAt).toBeLessThanOrEqual(after);
    expect(first.limit).toBe(DEVICE_LIMIT);
    expect(await okOf(await post(env, tokens.one, LINK, { device: 'device-1' }))).toStrictEqual({ linked: true, erasing: false });
    expect(await okOf(await get(env, tokens.one, LIST))).toStrictEqual(first);
    expect(await okOf(await post(env, tokens.one, LINK, { device: 'device-2' }))).toStrictEqual({ linked: true, erasing: false });
    expect(await namesOf(env, tokens.one)).toStrictEqual(['device-1', 'device-2']);
    expect(await okOf(await post(env, tokens.one, UNLINK, { device: 'device-1' }))).toStrictEqual({ unlinked: true });
    expect(await okOf(await post(env, tokens.one, UNLINK, { device: 'device-1' }))).toStrictEqual({ unlinked: false });
    expect(await okOf(await post(env, tokens.one, UNLINK, { device: 'never' }))).toStrictEqual({ unlinked: false });
    expect(await namesOf(env, tokens.one)).toStrictEqual(['device-2']);
    // 入れ物は、いつも、ログインしたアカウントの番号で引く。道ごとに、入れ物の口を、1回だけ呼ぶ。
    expect(new Set(asked)).toStrictEqual(new Set([ids.one]));
    expect(called).toStrictEqual(['link device-1', 'list', 'link device-1', 'list', 'link device-2', 'list', 'unlink device-1', 'unlink device-1', 'unlink never', 'list']);
    expect(points.map((p) => p.blobs.join(' '))).toStrictEqual(called.map(() => 'ok 200'));
    expect(new Set(points.map((p) => p.indexes.join()))).toStrictEqual(new Set(['sync']));
  });

  test('つなぐときに言った手がかりが、一覧に付く。知らない言葉・自由な文字は残らず、つなぐことも断られない。言わなければ、付かない', async () => {
    const { env } = watching();
    const said = [
      ['device-1', { kind: 'phone', system: 'android', browser: 'chrome' }],
      ['device-2', { kind: 'tablet', system: 'ipados', browser: 'わたしのブラウザ', name: '居間の端末' }],
      ['device-3', 'phone'],
      ['device-4', null],
      ['device-5', undefined],
    ] as const;
    for (const [device, traits] of said) expect(await okOf(await post(env, tokens.one, LINK, { device, traits })), device).toStrictEqual({ linked: true, erasing: false });
    const { devices } = await okOf<DeviceListing>(await get(env, tokens.one, LIST));
    expect(Object.fromEntries(devices.map(({ device, traits }) => [device, traits]))).toStrictEqual({
      'device-1': { kind: 'phone', system: 'android', browser: 'chrome' },
      'device-2': { kind: 'tablet', system: 'ipados', browser: null },
      'device-3': undefined,
      'device-4': undefined,
      'device-5': undefined,
    });
    // 入れ物の表にも、決めた言葉だけが入る。
    const kept = await runInDurableObject(workerEnv.USER.get(workerEnv.USER.idFromName(ids.one)), (_instance, state) => state.storage.sql.exec(`SELECT * FROM sync_device_traits ORDER BY name`).toArray());
    expect(kept).toStrictEqual([
      { name: 'device-1', kind: 'phone', system: 'android', browser: 'chrome' },
      { name: 'device-2', kind: 'tablet', system: 'ipados', browser: null },
    ]);
    // 外す道は、手がかりを受けない（欄は、読まない）。
    expect(await okOf(await post(env, tokens.one, UNLINK, { device: 'device-1', traits: { kind: 'pc' } }))).toStrictEqual({ unlinked: true });
    expect(JSON.stringify(await okOf(await get(env, tokens.one, LIST)))).not.toMatch(/わたしの|居間|android/);
  });

  test('一覧は、人ごと。同じ名前の端末を、ほかの人が送ってきても、その人の一覧に無ければ、同期は unlinked', async () => {
    const { env } = watching();
    expect(await okOf(await post(env, tokens.one, LINK, { device: 'device-1' }))).toStrictEqual({ linked: true, erasing: false });
    expect(await namesOf(env, tokens.two)).toStrictEqual([]);
    await expectRefused(await post(env, tokens.two, SYNC, pull('device-1')), 'unlinked');
    expect((await post(env, tokens.one, SYNC, pull('device-1'))).status).toBe(200);
    // ほかの人が、外そうとしても、こちらの一覧は、変わらない。
    expect(await okOf(await post(env, tokens.two, UNLINK, { device: 'device-1' }))).toStrictEqual({ unlinked: false });
    expect(await namesOf(env, tokens.one)).toStrictEqual(['device-1']);
  });

  test('本文に、ほかの人の番号らしい値があっても、入るのは、ログインしたアカウントの一覧（知らない欄は、読まない）', async () => {
    const { env, asked } = watching();
    expect(await okOf(await post(env, tokens.one, LINK, { device: 'device-1', account: ids.two, accountId: ids.two, user: ids.two }))).toStrictEqual({ linked: true, erasing: false });
    expect(asked).toStrictEqual([ids.one]);
    expect(await namesOf(env, tokens.two)).toStrictEqual([]);
    expect(await namesOf(env, tokens.one)).toStrictEqual(['device-1']);
  });

  test('決めた数（32）まで、つなげる。いっぱいなら、linked が false（一覧は、変わらない）。1つ外せば、つなげる', async () => {
    const { env } = watching();
    for (let i = 0; i < DEVICE_LIMIT; i++) expect(await okOf(await post(env, tokens.one, LINK, { device: `device-${i}` })), String(i)).toStrictEqual({ linked: true, erasing: false });
    expect(await okOf(await post(env, tokens.one, LINK, { device: 'one-more' }))).toStrictEqual({ linked: false, erasing: false });
    const full = await okOf<DeviceListing>(await get(env, tokens.one, LIST));
    expect(full.devices).toHaveLength(DEVICE_LIMIT);
    expect(full.devices.map((d) => d.device)).not.toContain('one-more');
    await expectRefused(await post(env, tokens.one, SYNC, pull('one-more')), 'unlinked');
    // もう一覧にある端末は、いっぱいでも、true。
    expect(await okOf(await post(env, tokens.one, LINK, { device: 'device-7' }))).toStrictEqual({ linked: true, erasing: false });
    expect(await okOf(await post(env, tokens.one, UNLINK, { device: 'device-7' }))).toStrictEqual({ unlinked: true });
    expect(await okOf(await post(env, tokens.one, LINK, { device: 'one-more' }))).toStrictEqual({ linked: true, erasing: false });
    expect((await post(env, tokens.one, SYNC, pull('one-more'))).status).toBe(200);
    // ほかの人の一覧は、いっぱいに、なっていない。
    expect(await okOf(await post(env, tokens.two, LINK, { device: 'device-1' }))).toStrictEqual({ linked: true, erasing: false });
  });
});

describe('同期の受け口は、つないだ端末の要求だけを受ける', () => {
  test('つないでいない端末の要求は、403 と unlinked。数えるのは、sync・refused・403。画面の読み方（readReply）では、refused の unlinked', async () => {
    const { env, points, asked, called } = watching();
    const res = await post(env, tokens.one, SYNC, pull('device-1'));
    for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), header).toBe(value);
    await expectRefused(res, 'unlinked');
    expect(REFUSALS.unlinked).toBe(403);
    expect(asked).toStrictEqual([ids.one]);
    expect(called).toStrictEqual(['sync']);
    expect(points).toStrictEqual([{ indexes: ['sync'], blobs: ['refused', '403'], doubles: [expect.any(Number)] }]);
    expect(await readReply(await post(env, tokens.one, SYNC, pull('device-1')))).toStrictEqual({ type: 'refused', code: 'unlinked' });
  });

  test('ログインしただけ・一覧を見ただけ・同期の要求を送っただけでは、つながらない。つなぐ道を呼ぶと、つながる', async () => {
    const { env } = watching();
    // ログインの今を読む・一覧を見る・同期の要求を送る（変更を載せても）。
    expect((await get(env, tokens.one, '/api/session')).status).toBe(200);
    expect(await namesOf(env, tokens.one)).toStrictEqual([]);
    await expectRefused(await post(env, tokens.one, SYNC, pull('device-1')), 'unlinked');
    const push = outgoing(SYNC_KINDS, edit(SYNC_KINDS, newMemoryDevice('device-1'), 'firstTimes', FIRST_TIMES_ID, { marks: ['tour.done'] })).request;
    await expectRefused(await post(env, tokens.one, SYNC, push), 'unlinked');
    expect(await namesOf(env, tokens.one)).toStrictEqual([]);
    // つなぐと、受ける。断られていた変更は、入っていない（送り直すと、入る）。
    expect(await okOf(await post(env, tokens.one, LINK, { device: 'device-1' }))).toStrictEqual({ linked: true, erasing: false });
    expect(syncResponseSchema.parse(await okOf(await post(env, tokens.one, SYNC, pull('device-1'))))).toMatchObject({ status: 'ok', cursor: 0, rows: [] });
    expect(syncResponseSchema.parse(await okOf(await post(env, tokens.one, SYNC, push)))).toMatchObject({ status: 'ok', cursor: 1, results: [{ outcome: 'applied' }] });
  });

  test('つなぐ道のほかの道を、全部歩いても、つながらない（自分の画面からでも、ほかのサイトからの、ページの移動でも）', async () => {
    const { env, called } = watching();
    const NAVIGATION = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
    const walked: string[] = [];
    for (const route of api.routes) {
      const key = `${route.method} ${route.path}`;
      if (entryOf(route.handler) === undefined || walked.includes(key)) continue;
      walked.push(key);
      if (key === `POST ${LINK}`) continue;
      // 道ごとに、新しいログイン（ログアウトの道が、ログインを消しても、次の道は、ログインしている）。
      const token = await startSession(db, ids.one, EPOCH, Date.now());
      const path = `${route.path}?device=device-9`;
      if (route.method === 'GET') {
        await get(env, token, path);
        await get(env, token, path, NAVIGATION);
      } else {
        const body = route.path === SYNC ? pull('device-9') : { device: 'device-9', key: 'k', accountId: ids.one, discordId: '400000000000000001', until: null };
        await post(env, token, path, body);
      }
      // 退会の予約を置く道（DK-0082）を歩いたら、予約を、外しておく（残っていると、あとの道が、入口で止まる）。
      await db.prepare(`DELETE FROM withdrawals`).run();
    }
    // 予約を置く道が、前からのログインを、全部切っている。
    const token = await startSession(db, ids.one, EPOCH, Date.now());
    // 歩き方が、空振りしていない（つなぐ道も、Discord からの戻りの道も、同期の受け口も、一覧にある）。
    for (const key of [`POST ${LINK}`, `POST ${UNLINK}`, `GET ${LIST}`, `POST ${SYNC}`, 'GET /api/login/discord/callback', 'GET /api/session', 'POST /api/withdrawal/request']) expect(walked).toContain(key);
    expect(called).toContain('sync');
    expect(called).toContain('unlink device-9');
    expect(called.filter((name) => name.startsWith('link'))).toStrictEqual([]);
    expect(await namesOf(env, token)).toStrictEqual([]);
    // 歩いた道には、写しを消す予約を置く道も、取り消す道も、ある。予約が残っていれば、取り消しておく（残っていると、つなげない）。
    expect(called).toContain('erase');
    expect(called).toContain('keep');
    await okOf(await post(env, token, KEEP, {}));
    // つなぐ道を呼べば、つながる。
    expect(await okOf(await post(env, token, `${LINK}?device=device-8`, { device: 'device-9' }))).toStrictEqual({ linked: true, erasing: false });
    expect(await namesOf(env, token)).toStrictEqual(['device-9']);
  });

  test('つなぐ・外す道と、写しを消す予約の道は、POST だけ（開いただけ〔GET・HEAD〕では、つながらない・外れない・予約されない）。一覧の道は、POST を受けない', async () => {
    const { env, called } = watching();
    expect(await okOf(await post(env, tokens.one, LINK, { device: 'device-1' }))).toStrictEqual({ linked: true, erasing: false });
    called.length = 0;
    for (const method of ['GET', 'HEAD']) {
      for (const path of [`${LINK}?device=device-2`, `${UNLINK}?device=device-1`, `${LINK}/device-2`, `${UNLINK}/device-1`]) {
        const res = await call(env, path, { method, headers: cookieOf(tokens.one) });
        expect(res.status, `${method} ${path}`).toBe(404);
      }
    }
    expect((await post(env, tokens.one, LIST, { device: 'device-2' })).status).toBe(404);
    for (const method of ['GET', 'HEAD', 'PUT', 'DELETE', 'PATCH']) {
      for (const path of [ERASE, KEEP]) {
        const res = await call(env, path, { method, headers: { ...OWN, ...cookieOf(tokens.one) }, ...(method === 'GET' || method === 'HEAD' ? {} : { body: '{}' }) });
        expect(res.status, `${method} ${path}`).toBe(404);
      }
    }
    for (const method of ['PUT', 'DELETE', 'PATCH']) {
      for (const path of [LIST, LINK, UNLINK]) {
        const res = await call(env, path, { method, headers: { ...OWN, ...cookieOf(tokens.one) }, body: JSON.stringify({ device: 'device-1' }) });
        expect(res.status, `${method} ${path}`).toBe(404);
      }
    }
    expect(called).toStrictEqual([]);
    expect(await namesOf(env, tokens.one)).toStrictEqual(['device-1']);
    expect((await okOf<DeviceListing>(await get(env, tokens.one, LIST))).erasing).toBeNull();
  });

  test('外した端末の、次の要求は、unlinked。サーバーの写しは、残り、つないだままの端末・あとからつないだ端末は、受け取れる', async () => {
    const { env } = watching();
    for (const device of ['device-a', 'device-b']) expect(await okOf(await post(env, tokens.one, LINK, { device }))).toStrictEqual({ linked: true, erasing: false });
    const a = (await exchange(env, tokens.one, edit(SYNC_KINDS, newMemoryDevice('device-a'), 'firstTimes', FIRST_TIMES_ID, { marks: ['tour.done'] }))).device;
    // もう1台（別のログイン）から、外す。
    const again = await startSession(db, ids.one, EPOCH, Date.now());
    expect(await okOf(await post(env, again, UNLINK, { device: 'device-a' }))).toStrictEqual({ unlinked: true });
    await expectRefused(await post(env, tokens.one, SYNC, outgoing(SYNC_KINDS, a).request), 'unlinked');
    const b = (await exchange(env, again, newMemoryDevice('device-b'))).device;
    expect(marksOf(b)).toStrictEqual({ marks: ['tour.done'] });
    // 全部を外しても、写しは、残る（ログインし直して、新しい端末を、つなげば、受け取れる）。
    expect(await okOf(await post(env, again, UNLINK, { device: 'device-b' }))).toStrictEqual({ unlinked: true });
    expect(await namesOf(env, again)).toStrictEqual([]);
    const later = await startSession(db, ids.one, EPOCH, Date.now());
    expect(await okOf(await post(env, later, LINK, { device: 'device-c' }))).toStrictEqual({ linked: true, erasing: false });
    expect(marksOf((await exchange(env, later, newMemoryDevice('device-c'))).device)).toStrictEqual({ marks: ['tour.done'] });
    // 外した端末を、その端末のログインで、つなぎ直すと、また、受ける。
    expect(await okOf(await post(env, tokens.one, LINK, { device: 'device-a' }))).toStrictEqual({ linked: true, erasing: false });
    expect((await exchange(env, tokens.one, a)).response).toMatchObject({ status: 'ok' });
  });

  test('読めない・形に合わない要求は、つないでいなくても、bad-request。形に合えば、版の違う要求でも、unlinked（つなぐと、reload）', async () => {
    const { env } = watching();
    await expectRefused(await post(env, tokens.one, SYNC, { nope: true }), 'bad-request');
    await expectRefused(await post(env, tokens.one, SYNC, { ...pull('device-1'), device: '-bad name' }), 'bad-request');
    await expectRefused(await post(env, tokens.one, SYNC, { ...pull('device-1'), format: 0 }), 'unlinked');
    expect(await okOf(await post(env, tokens.one, LINK, { device: 'device-1' }))).toStrictEqual({ linked: true, erasing: false });
    expect(await okOf(await post(env, tokens.one, SYNC, { ...pull('device-1'), format: 0 }))).toStrictEqual({ status: 'reload' });
  });
});

describe('サーバーの写しを消す予約（置く・取り消す）', () => {
  type Reserved = { erasing: { requestedAt: number; dueAt: number } };

  test('置くと、選んだ時刻と、7日あとの、消す時刻。決めたヘッダーが付く。数えるのは、sync・ok・200 の1点。一覧の答えに載る。もう一度置いても、同じ', async () => {
    const { env, points, asked, called } = watching();
    const before = Date.now();
    const res = await post(env, tokens.one, ERASE, {});
    const after = Date.now();
    expect(res.headers.get('content-type')).toBe('application/json');
    for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), header).toBe(value);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const { erasing } = await okOf<Reserved>(res);
    expect(Object.keys(erasing).sort()).toStrictEqual(['dueAt', 'requestedAt']);
    expect(erasing.requestedAt).toBeGreaterThanOrEqual(before);
    expect(erasing.requestedAt).toBeLessThanOrEqual(after);
    expect(erasing.dueAt - erasing.requestedAt).toBe(ERASE_WAIT_MS);
    expect(asked).toStrictEqual([ids.one]);
    expect(called).toStrictEqual(['list', 'erase']);
    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({ indexes: ['sync'], blobs: ['ok', '200'] });
    expect(await okOf(await get(env, tokens.one, LIST))).toStrictEqual({ devices: [], limit: DEVICE_LIMIT, erasing, heldSince: null });
    expect(await okOf(await post(env, tokens.one, ERASE, {}))).toStrictEqual({ erasing });
  });

  test('予約があるあいだ：同期の要求は、つないである端末でも、403 と unlinked。つなぐ道は、linked が false で、erasing が true（足さない）。外すのは、できる。写しは、残っている', async () => {
    const { env, points } = watching();
    expect(await okOf(await post(env, tokens.one, LINK, { device: 'device-1' }))).toStrictEqual({ linked: true, erasing: false });
    const sent = await exchange(env, tokens.one, edit(SYNC_KINDS, newMemoryDevice('device-1'), 'firstTimes', FIRST_TIMES_ID, { marks: ['tour.done'] }));
    expect(sent.response).toMatchObject({ status: 'ok', cursor: 1 });
    await okOf(await post(env, tokens.one, ERASE, {}));
    points.length = 0;
    await expectRefused(await post(env, tokens.one, SYNC, outgoing(SYNC_KINDS, sent.device).request), 'unlinked');
    expect(points).toStrictEqual([{ indexes: ['sync'], blobs: ['refused', '403'], doubles: [expect.any(Number)] }]);
    expect(await readReply(await post(env, tokens.one, SYNC, pull('device-1')))).toStrictEqual({ type: 'refused', code: 'unlinked' });
    expect(await okOf(await post(env, tokens.one, LINK, { device: 'device-2' }))).toStrictEqual({ linked: false, erasing: true });
    expect(await okOf(await post(env, tokens.one, LINK, { device: 'device-1' }))).toStrictEqual({ linked: false, erasing: true });
    expect(await namesOf(env, tokens.one)).toStrictEqual(['device-1']);
    // 取り消すと、同じ端末が、続きから、同期できる（写しは、消えていない）。ほかの端末も、つなげて、受け取れる。
    expect(await okOf(await post(env, tokens.one, KEEP, {}))).toStrictEqual({ kept: true });
    expect((await exchange(env, tokens.one, sent.device)).response).toMatchObject({ status: 'ok', cursor: 1 });
    expect(await okOf(await post(env, tokens.one, LINK, { device: 'device-2' }))).toStrictEqual({ linked: true, erasing: false });
    expect(marksOf((await exchange(env, tokens.one, newMemoryDevice('device-2'))).device)).toStrictEqual({ marks: ['tour.done'] });
    expect(await okOf(await post(env, tokens.one, UNLINK, { device: 'device-2' }))).toStrictEqual({ unlinked: true });
  });

  test('取り消すと、kept が true で、一覧の答えから、予約が消える。予約が無ければ、false。数えるのは、sync・ok・200', async () => {
    const { env, points, called } = watching();
    expect(await okOf(await post(env, tokens.one, KEEP, {}))).toStrictEqual({ kept: false });
    await okOf(await post(env, tokens.one, ERASE, {}));
    called.length = 0;
    points.length = 0;
    const res = await post(env, tokens.one, KEEP, {});
    for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), header).toBe(value);
    expect(await okOf(res)).toStrictEqual({ kept: true });
    // 取り消す前に、置いてある予約の時刻を、一覧で読む（消す記録の範囲を、決めるため。DK-0083）。
    expect(called).toStrictEqual(['list', 'keep']);
    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({ indexes: ['sync'], blobs: ['ok', '200'] });
    expect((await okOf<DeviceListing>(await get(env, tokens.one, LIST))).erasing).toBeNull();
    expect(await okOf(await post(env, tokens.one, KEEP, {}))).toStrictEqual({ kept: false });
  });

  test('予約は、人ごと。本文に、ほかの人の番号らしい値があっても、置かれるのは、ログインしたアカウントの予約（本文は、読まない）', async () => {
    const { env, asked } = watching();
    expect(await okOf(await post(env, tokens.two, LINK, { device: 'device-1' }))).toStrictEqual({ linked: true, erasing: false });
    asked.length = 0;
    const request = new Request(`${HERE}${ERASE}`, { method: 'POST', headers: { ...OWN, ...cookieOf(tokens.one) }, body: JSON.stringify({ account: ids.two, accountId: ids.two, user: ids.two }) });
    const res = await entrypoint.fetch(request as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
    expect(res.status).toBe(200);
    expect(request.bodyUsed).toBe(false);
    expect(asked).toStrictEqual([ids.one]);
    expect((await okOf<DeviceListing>(await get(env, tokens.one, LIST))).erasing).not.toBeNull();
    // もう1人には、効かない（予約は、無い。同期も、つなぐのも、通る）。
    expect((await okOf<DeviceListing>(await get(env, tokens.two, LIST))).erasing).toBeNull();
    expect((await exchange(env, tokens.two, newMemoryDevice('device-1'))).response).toMatchObject({ status: 'ok' });
    expect(await okOf(await post(env, tokens.two, LINK, { device: 'device-2' }))).toStrictEqual({ linked: true, erasing: false });
    // もう1人が、取り消す道を呼んでも、こちらの予約は、残る。
    expect(await okOf(await post(env, tokens.two, KEEP, {}))).toStrictEqual({ kept: false });
    expect((await okOf<DeviceListing>(await get(env, tokens.one, LIST))).erasing).not.toBeNull();
  });

  test('期限（7日）が過ぎたあとの、最初の呼び出しで、写しも、つないだ端末も、予約も、消えている。つなぎ直すと、見比べ直しになる', async () => {
    const { env } = watching();
    expect(await okOf(await post(env, tokens.one, LINK, { device: 'device-1' }))).toStrictEqual({ linked: true, erasing: false });
    const sent = await exchange(env, tokens.one, edit(SYNC_KINDS, newMemoryDevice('device-1'), 'firstTimes', FIRST_TIMES_ID, { marks: ['tour.done'] }));
    const { erasing } = await okOf<Reserved>(await post(env, tokens.one, ERASE, {}));
    // 期限の1ミリ秒前：まだ、ある。
    const clock = vi.spyOn(Date, 'now').mockReturnValue(erasing.dueAt - 1);
    expect(await okOf(await get(env, tokens.one, LIST))).toMatchObject({ devices: [{ device: 'device-1' }], erasing });
    // 期限：消えている（取り消しても、戻らない）。
    clock.mockReturnValue(erasing.dueAt);
    expect(await okOf(await get(env, tokens.one, LIST))).toStrictEqual({ devices: [], limit: DEVICE_LIMIT, erasing: null, heldSince: null });
    expect(await okOf(await post(env, tokens.one, KEEP, {}))).toStrictEqual({ kept: false });
    await expectRefused(await post(env, tokens.one, SYNC, outgoing(SYNC_KINDS, sent.device).request), 'unlinked');
    expect(await okOf(await post(env, tokens.one, LINK, { device: 'device-1' }))).toStrictEqual({ linked: true, erasing: false });
    expect((await exchange(env, tokens.one, sent.device)).response).toMatchObject({ status: 'resync', why: 'epoch' });
    // あとからつないだ端末は、何も受け取らない（消す前の写しは、無い）。
    expect(await okOf(await post(env, tokens.one, LINK, { device: 'device-2' }))).toStrictEqual({ linked: true, erasing: false });
    expect(marksOf((await exchange(env, tokens.one, newMemoryDevice('device-2'))).device)).toBeUndefined();
  });

  /** その人の入れ物（道を通さずに、中を見る・目覚ましを鳴らす）。 */
  const storeOf = (account: string) => workerEnv.USER.get(workerEnv.USER.idFromName(account));
  type Store = ReturnType<typeof storeOf>;
  /** 入れ物の表の、行の数と、予約の行。 */
  const insideOf = (store: Store) =>
    runInDurableObject(store, (_instance, state) => {
      const sql = state.storage.sql;
      const count = (table: string) => sql.exec<{ n: number }>(`SELECT count(*) AS n FROM ${table}`).one().n;
      return { ledger: count('sync_ledger'), groups: count('sync_groups'), devices: count('sync_devices'), erasure: sql.exec('SELECT id, requested_at, due_at FROM copy_erasure').toArray() };
    });
  /** 入れ物に渡された値の、止める切り替えを、差し替える（undefined は、値が無い）。 */
  const halting = (store: Store, value: unknown) =>
    runInDurableObject<UserStore, void>(store, (instance) => {
      const held = instance as unknown as { env: Record<string, unknown> };
      held.env = { ...held.env, HALT: value };
    });

  test.each(['site', 'all', 'sync', 'nope'])('止める切り替え（%s）：期限が過ぎていても、止めているあいだに呼ばれた道は、入口で断られて、入れ物に届かない。目覚ましも、消さない。解けたあと、本人が、取り消せる', async (halt) => {
    const open = watching().env;
    const stopped = watching({ HALT: halt });
    expect(await okOf(await post(open, tokens.one, LINK, { device: 'device-1' }))).toStrictEqual({ linked: true, erasing: false });
    const sent = await exchange(open, tokens.one, edit(SYNC_KINDS, newMemoryDevice('device-1'), 'firstTimes', FIRST_TIMES_ID, { marks: ['tour.done'] }));
    const { erasing } = await okOf<Reserved>(await post(open, tokens.one, ERASE, {}));
    const store = storeOf(ids.one);
    const before = await insideOf(store);
    expect(before).toStrictEqual({ ledger: 1, groups: 1, devices: 1, erasure: [{ id: 1, requested_at: erasing.requestedAt, due_at: erasing.dueAt }] });
    // 期限を、過ぎた。道は、どれも、入口で断られる（入れ物を、引かない）。
    const clock = vi.spyOn(Date, 'now').mockReturnValue(erasing.dueAt + 1);
    for (const route of ROUTES) expect((await ask(stopped.env, tokens.one, route)).status, route.join(' ')).toBe(503);
    expect((await post(stopped.env, tokens.one, SYNC, pull('device-1'))).status).toBe(503);
    expect(stopped.asked).toStrictEqual([]);
    expect(stopped.called).toStrictEqual([]);
    expect(await insideOf(store)).toStrictEqual(before);
    // 目覚ましが鳴っても、消さない（入れ物に渡された値でも、止まっている）。消す時刻を、そこから7日あとへ、ずらす。
    await halting(store, halt);
    expect(await runDurableObjectAlarm(store)).toBe(true);
    const postponed = { requestedAt: erasing.requestedAt, dueAt: erasing.dueAt + 1 + ERASE_WAIT_MS };
    expect(await insideOf(store)).toStrictEqual({ ...before, erasure: [{ id: 1, requested_at: postponed.requestedAt, due_at: postponed.dueAt }] });
    // 解けた（道にも、入れ物にも）。予約は、ずらした時刻で、残っている。本人が、取り消せる。写しは、そのまま。
    await halting(store, undefined);
    clock.mockReturnValue(erasing.dueAt + 2);
    expect(await okOf(await get(open, tokens.one, LIST))).toMatchObject({ devices: [{ device: 'device-1' }], erasing: postponed });
    expect(await okOf(await post(open, tokens.one, KEEP, {}))).toStrictEqual({ kept: true });
    expect((await exchange(open, tokens.one, sent.device)).response).toMatchObject({ status: 'ok', cursor: 1 });
    expect(await insideOf(store)).toStrictEqual({ ...before, erasure: [] });
  });

  test.each(['login', 'withdrawal', 'session'])('止める切り替え（%s）：本人の道は、通る。期限が過ぎていても、そこから、写しは、消えない（ログインが切れたら、取り消せないので）。道が、読んだ切り替えを、入れ物に渡す（入れ物に渡された値が、止まる値でなくても）', async (halt) => {
    const open = watching().env;
    const half = watching({ HALT: halt });
    expect(await okOf(await post(open, tokens.one, LINK, { device: 'device-1' }))).toStrictEqual({ linked: true, erasing: false });
    const sent = await exchange(open, tokens.one, edit(SYNC_KINDS, newMemoryDevice('device-1'), 'firstTimes', FIRST_TIMES_ID, { marks: ['tour.done'] }));
    const { erasing } = await okOf<Reserved>(await post(open, tokens.one, ERASE, {}));
    const store = storeOf(ids.one);
    await halting(store, undefined);
    const clock = vi.spyOn(Date, 'now');
    let due = erasing.dueAt;
    /** 期限を、1ミリ秒過ぎた時刻へ進める。次に見た所で、消す時刻は、そこから7日あとになる。 */
    const past = () => {
      clock.mockReturnValue(due + 1);
      due += 1 + ERASE_WAIT_MS;
    };
    const postponed = () => ({ requestedAt: erasing.requestedAt, dueAt: due });
    /** 道が呼ぶ、入れ物の口（置く口は、先に、一覧を読む）と、答え。 */
    const calls: readonly [names: string, ask: () => Promise<Response>, answer: () => unknown][] = [
      ['list', () => get(half.env, tokens.one, LIST), () => ({ devices: [{ device: 'device-1', linkedAt: expect.any(Number) }], limit: DEVICE_LIMIT, erasing: postponed(), heldSince: null })],
      ['link device-2', () => post(half.env, tokens.one, LINK, { device: 'device-2' }), () => ({ linked: false, erasing: true })],
      ['unlink device-9', () => post(half.env, tokens.one, UNLINK, { device: 'device-9' }), () => ({ unlinked: false })],
      ['list,erase', () => post(half.env, tokens.one, ERASE, {}), () => ({ erasing: postponed() })],
    ];
    for (const [names, call, answer] of calls) {
      past();
      half.called.length = 0;
      expect(await okOf(await call()), names).toStrictEqual(answer());
      expect(half.called, names).toStrictEqual(names.split(',').map((name) => `${name} halted`));
      expect(await insideOf(store), names).toStrictEqual({ ledger: 1, groups: 1, devices: 1, erasure: [{ id: 1, requested_at: erasing.requestedAt, due_at: due }] });
    }
    past();
    half.called.length = 0;
    await expectRefused(await post(half.env, tokens.one, SYNC, pull('device-1')), 'unlinked');
    expect(half.called).toStrictEqual(['sync halted']);
    expect(await insideOf(store)).toMatchObject({ ledger: 1, groups: 1, devices: 1, erasure: [{ due_at: due }] });
    // ログインのある本人は、そのあいだも、取り消せる。写しも、つないだ端末も、そのまま。
    past();
    expect(await okOf(await post(half.env, tokens.one, KEEP, {}))).toStrictEqual({ kept: true });
    expect(await insideOf(store)).toStrictEqual({ ledger: 1, groups: 1, devices: 1, erasure: [] });
    expect((await exchange(half.env, tokens.one, sent.device)).response).toMatchObject({ status: 'ok', cursor: 1 });
  });

  test('止める切り替え：入れ物が、消さずにずらす値（erasureHalted）は、本人が、写しを消す予約を取り消すのに通る道の、どれかが断る値と、同じ', () => {
    // 取り消す道と、そこへ来るまでに要りうる道（ログインし直す・退会の予約を取り消す）。
    const needed = ['POST /api/sync/copy/keep', 'POST /api/login/discord', 'GET /api/login/discord/callback', 'GET /api/session', 'POST /api/withdrawal/cancel'];
    const entries = needed.map((name) => {
      const found = api.routes.flatMap((route) => (`${route.method} ${route.path}` === name ? [entryOf(route.handler)] : [])).find((one) => one !== undefined);
      if (found === undefined) throw new Error(name);
      return found;
    });
    const seen: string[] = [];
    // ボタンで止めた名前（知らない名前・止められない名前も）を足しても、同じ。
    for (const name of [null, 'site', 'nope', ...API_FEATURES]) {
      for (const HALT of [undefined, 'off', 'all', 'site', 'later', 'nope', ...API_FEATURES, ...API_FEATURES.map((name) => `later, ${name}`)]) {
        const stops = stopsBy(HALT, name === null ? [] : [name]);
        const halted = entries.some((one) => haltedAs(stops, one) !== null) ? 'halted' : 'running';
        expect(erasureHalted(stops), `${String(HALT)} + ${String(name)}`).toBe(halted);
        seen.push(halted);
      }
    }
    expect(new Set(seen).size).toBe(2);
  });

  test('止める切り替え：目覚ましは、本人が取り消すのに通る道の、どれかが止まる値のあいだ、期限に消さない（取り消す道そのものが通る値でも）。どれも通る値では、期限に、消す', async () => {
    const cases: readonly [halt: string, keep: 503 | 200, stops: boolean][] = [
      ['site', 503, true],
      ['all', 503, true],
      ['sync', 503, true],
      ['nope', 503, true],
      ['off sync', 503, true],
      ['later sync', 503, true],
      ['admin sync', 503, true],
      ['login', 200, true],
      ['withdrawal', 200, true],
      ['session', 200, true],
      ['admin login session health', 200, true],
      ['later', 200, false],
      ['off', 200, false],
      ['', 200, false],
      ['admin health', 200, false],
    ];
    const open = watching().env;
    const store = storeOf(ids.one);
    for (const [halt, keep, stops] of cases) {
      // 道：予約が無いときに呼ぶ（通っても、何も変えない）。
      const res = await post(watching({ HALT: halt }).env, tokens.one, KEEP, {});
      expect(res.status, halt).toBe(keep);
      // 入れ物：同じ値を渡して、期限に、目覚ましを鳴らす。
      expect(await okOf(await post(open, tokens.one, LINK, { device: 'device-1' })), halt).toStrictEqual({ linked: true, erasing: false });
      const { erasing } = await okOf<Reserved>(await post(open, tokens.one, ERASE, {}));
      await halting(store, halt);
      const clock = vi.spyOn(Date, 'now').mockReturnValue(erasing.dueAt);
      expect(await runDurableObjectAlarm(store), halt).toBe(true);
      const inside = await insideOf(store);
      expect({ devices: inside.devices, reserved: inside.erasure.length }, halt).toStrictEqual(stops ? { devices: 1, reserved: 1 } : { devices: 0, reserved: 0 });
      // 片付けて、次の値へ。
      await halting(store, undefined);
      clock.mockRestore();
      expect(await okOf(await post(open, tokens.one, KEEP, {})), halt).toStrictEqual({ kept: stops });
    }
  });
});

describe('本文の確かめ（つなぐ・外す）', () => {
  test('端末の名前が、決めた形でない本文・読めない本文は、400 と bad-request。入れ物を、引かない', async () => {
    const bodies: unknown[] = [
      {},
      { device: '' },
      { device: '-x' },
      { device: '_x' },
      { device: 'a b' },
      { device: 'a/b' },
      { device: '../x' },
      { device: 'あ' },
      { device: 'a'.repeat(65) },
      { device: 1 },
      { device: null },
      { device: ['device-1'] },
      { device: { name: 'device-1' } },
      { name: 'device-1' },
      ['device-1'],
      '"device-1"',
      'null',
      '',
      '{"device":',
    ];
    for (const path of [LINK, UNLINK]) {
      const { env, asked, points } = watching();
      for (const [index, body] of bodies.entries()) await expectRefused(await post(env, tokens.one, path, body), 'bad-request', `${path} 本文 ${index}`);
      expect(asked, path).toStrictEqual([]);
      expect(points.map((p) => p.blobs.join(' ')), path).toStrictEqual(bodies.map(() => 'refused 400'));
      expect(await namesOf(env, tokens.one), path).toStrictEqual([]);
    }
  });

  test('形に合う、いちばん長い名前（64 文字）は、つなげる。JSON と名乗らない本文は、bad-request。上限（1,024 バイト）より大きい本文は、413 と too-large', async () => {
    const { env, asked } = watching();
    const longest = 'a'.repeat(64);
    expect(await okOf(await post(env, tokens.one, LINK, { device: longest }))).toStrictEqual({ linked: true, erasing: false });
    expect(await namesOf(env, tokens.one)).toStrictEqual([longest]);
    asked.length = 0;
    for (const path of [LINK, UNLINK]) {
      for (const type of ['text/plain', 'application/x-www-form-urlencoded']) {
        await expectRefused(await post(env, tokens.one, path, { device: longest }, { ...OWN, 'content-type': type }), 'bad-request', `${path} ${type}`);
      }
      const pad = (size: number) => JSON.stringify({ device: 'device-1', pad: 'x'.repeat(size - JSON.stringify({ device: 'device-1', pad: '' }).length) });
      expect(pad(1024)).toHaveLength(1024);
      await expectRefused(await post(env, tokens.one, path, pad(1025)), 'too-large', path);
    }
    expect(asked).toStrictEqual([]);
    // 上限ちょうどの本文は、通る（知らない欄は、読まない）。
    const fits = JSON.stringify({ device: 'device-1', pad: 'x'.repeat(1024 - JSON.stringify({ device: 'device-1', pad: '' }).length) });
    expect(await okOf(await post(env, tokens.one, LINK, fits))).toStrictEqual({ linked: true, erasing: false });
    expect(await namesOf(env, tokens.one)).toStrictEqual([longest, 'device-1']);
  });
});

describe('入口の確かめ（通すのは、関所の中に入った人だけ）', () => {
  test('ログインしていない：401 と signed-out。入室の前：403 と not-admitted。止められている：403 と suspended。どの道も、入れ物を引かない・本文を読まない', async () => {
    const cases: readonly [string, string | null, number, string][] = [
      ['ログインしていない', null, 401, 'signed-out'],
      ['知らない合言葉', 'x'.repeat(43), 401, 'signed-out'],
      ['入室の前', tokens.pending, 403, 'not-admitted'],
      ['止められている', tokens.suspended, 403, 'suspended'],
    ];
    for (const [method, path] of ROUTES) {
      for (const [label, token, status, code] of cases) {
        const { env, asked, points } = watching();
        const headers = token === null ? OWN : { ...OWN, ...cookieOf(token) };
        const request = new Request(`${HERE}${path}`, method === 'GET' ? { headers } : { method, headers, body: JSON.stringify({ device: 'device-1' }) });
        const res = await entrypoint.fetch(request as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
        const name = `${method} ${path} ${label}`;
        expect(res.status, name).toBe(status);
        expect(await res.json(), name).toStrictEqual({ error: code });
        expect(asked, name).toStrictEqual([]);
        expect(request.bodyUsed, name).toBe(false);
        expect(points, name).toStrictEqual([{ indexes: ['sync'], blobs: ['refused', String(status)], doubles: [0] }]);
      }
    }
  });

  test('ほかのアカウントのつもりで送った要求：どの道も、403 と other-account（入れ物を、引かない）。一覧も、予約も、変わらない。そのアカウントのつもりなら、通る', async () => {
    const { env, asked } = watching();
    expect(await okOf(await post(env, tokens.two, LINK, { device: 'device-1' }))).toStrictEqual({ linked: true, erasing: false });
    const before = await okOf(await get(env, tokens.two, LIST));
    asked.length = 0;
    for (const route of ROUTES) await expectRefused(await ask(env, tokens.two, route, { ...OWN, [ACCOUNT_HEADER]: ids.one }), 'other-account', route.join(' '));
    expect(asked).toStrictEqual([]);
    expect(await okOf(await get(env, tokens.two, LIST))).toStrictEqual(before);
    for (const route of ROUTES) expect((await ask(env, tokens.two, route, { ...OWN, [ACCOUNT_HEADER]: ids.two })).status, route.join(' ')).toBe(200);
  });

  test('つなぐ・外す・写しを消す予約を置く・取り消す：ほかの出どころから・送り元を言わない POST は、cross-origin（共有のデータを、読まない。入れ物を、引かない）。一覧も、予約も、変わらない', async () => {
    const setup = watching();
    expect(await okOf(await post(setup.env, tokens.one, LINK, { device: 'device-1' }))).toStrictEqual({ linked: true, erasing: false });
    for (const path of [LINK, UNLINK, ERASE, KEEP]) {
      for (const headers of [FOREIGN, { 'content-type': 'application/json' }, { origin: HERE, 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' }]) {
        const { env, asked, sent } = watching();
        const res = await post(env, tokens.one, path, { device: path === LINK ? 'device-2' : 'device-1' }, headers);
        const name = `${path} ${JSON.stringify(headers)}`;
        await expectRefused(res, 'cross-origin', name);
        expect(sent, name).toStrictEqual([]);
        expect(asked, name).toStrictEqual([]);
      }
    }
    expect(await namesOf(setup.env, tokens.one)).toStrictEqual(['device-1']);
    expect((await okOf<DeviceListing>(await get(setup.env, tokens.one, LIST))).erasing).toBeNull();
    // 予約があるときの、取り消す道も、同じ（予約は、残る）。
    const reserved = await okOf<{ erasing: unknown }>(await post(setup.env, tokens.one, ERASE, {}));
    await expectRefused(await post(setup.env, tokens.one, KEEP, {}, FOREIGN), 'cross-origin');
    expect((await okOf<DeviceListing>(await get(setup.env, tokens.one, LIST))).erasing).toStrictEqual(reserved.erasing);
  });

  test('止める切り替え：サイトを止めているあいだ・全部を止めているあいだ・sync を止めているあいだは、どの道も、断る（共有のデータも、入れ物も、使わない）。ほかの機能を止めても、止まらない', async () => {
    const cases: readonly [string, number, string | null][] = [
      ['site', 503, 'maintenance'],
      ['all', 503, 'maintenance'],
      ['sync', 503, 'feature-stopped'],
      ['nope', 503, 'maintenance'],
      // あとでよい道では、ない。
      ['later', 200, null],
      ['admin login session health', 200, null],
    ];
    for (const route of ROUTES) {
      for (const [halt, status, code] of cases) {
        const { env, asked, sent, points } = watching({ HALT: halt });
        const res = await ask(env, tokens.one, route);
        const name = `${route.join(' ')} ${halt}`;
        expect(res.status, name).toBe(status);
        if (code === null) {
          expect(asked, name).toStrictEqual([ids.one]);
          continue;
        }
        expect(await res.json(), name).toStrictEqual({ error: code });
        expect(sent, name).toStrictEqual([]);
        expect(asked, name).toStrictEqual([]);
        expect(points, name).toStrictEqual([{ indexes: ['sync'], blobs: ['halted', '503'], doubles: [0] }]);
      }
    }
  });
});

describe('落ちたとき', () => {
  /** どの口も、決まった値で投げる、入れ物の束。 */
  const failing = (error: Error): UserStores => {
    const stub: UserStoreStub = {
      sync: () => Promise.reject(error),
      linkDevice: () => Promise.reject(error),
      unlinkDevice: () => Promise.reject(error),
      listDevices: () => Promise.reject(error),
      eraseCopy: () => Promise.reject(error),
      keepCopy: () => Promise.reject(error),
      holdSync: () => Promise.reject(error),
      releaseSync: () => Promise.reject(error),
      copyState: () => Promise.reject(error),
      rewindCopy: () => Promise.reject(error),
      wipe: () => Promise.reject(error),
    };
    return { idFromName: (name) => name, get: () => stub };
  };

  test('入れ物の束が無い・入れ物が投げた：どの道も、500 と failed（メッセージは、答えに出さない）。数えるのは、failed', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const SECRET = 'ここの文字は、どこにも出ない';
    for (const USER of [undefined, failing(new Error(SECRET))]) {
      for (const route of ROUTES) {
        const { env, points } = watching({ USER });
        const res = await ask(env, tokens.one, route);
        const name = `${route.join(' ')} ${USER === undefined ? '束が無い' : '投げた'}`;
        expect(res.status, name).toBe(500);
        expect(await res.text(), name).toBe('{"error":"failed"}');
        for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), `${name} ${header}`).toBe(value);
        expect(points, name).toHaveLength(1);
        expect(points[0], name).toMatchObject({ indexes: ['sync'], blobs: ['failed', '500'] });
      }
    }
    expect(JSON.stringify(logged.mock.calls)).not.toContain(SECRET);
    expect(logged.mock.calls.every((call) => call[0] === 'api failed')).toBe(true);
  });

  test('入れ物の呼び出しが、共有のデータの枠の誤りと同じ語を持つ文で投げたら、どの道も、429 と busy と、待ち時間', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const route of ROUTES) {
      const { env, points } = watching({ USER: failing(new Error('Exceeded the daily limit of the free tier.')) });
      const res = await ask(env, tokens.one, route);
      const name = route.join(' ');
      expect(res.status, name).toBe(429);
      expect(await res.json(), name).toStrictEqual({ error: 'busy' });
      expect(Number(res.headers.get('retry-after')), name).toBeGreaterThan(0);
      expect(points.at(-1), name).toMatchObject({ indexes: ['sync'], blobs: ['failed', '429'] });
    }
  });
});

test('画面の窓口に見える型：一覧・つなぐ・外す・写しを消す予約を置く・取り消す（断りは、型に出ない）', () => {
  const client = hc<Api>(HERE);
  const devices = client.api.sync.devices;
  expectTypeOf<InferResponseType<typeof devices.$get>>().toEqualTypeOf<{
    readonly devices: readonly { readonly device: string; readonly linkedAt: number; readonly traits?: DeviceTraits }[];
    readonly limit: number;
    readonly erasing: { readonly requestedAt: number; readonly dueAt: number } | null;
    readonly heldSince: number | null;
  }>();
  expectTypeOf<InferRequestType<typeof devices.link.$post>>().toEqualTypeOf<{ json: { device: string; traits?: DeviceTraits | undefined } }>();
  expectTypeOf<InferResponseType<typeof devices.link.$post>>().toEqualTypeOf<{ linked: boolean; erasing: boolean }>();
  expectTypeOf<InferRequestType<typeof devices.unlink.$post>>().toEqualTypeOf<{ json: { device: string } }>();
  expectTypeOf<InferResponseType<typeof devices.unlink.$post>>().toEqualTypeOf<{ unlinked: boolean }>();
  expect(typeof devices.$get).toBe('function');
  expect(typeof devices.link.$post).toBe('function');
  expect(typeof devices.unlink.$post).toBe('function');
  const copy = client.api.sync.copy;
  expectTypeOf<InferResponseType<typeof copy.erase.$post>>().toEqualTypeOf<{ erasing: { readonly requestedAt: number; readonly dueAt: number } }>();
  expectTypeOf<InferResponseType<typeof copy.keep.$post>>().toEqualTypeOf<{ kept: boolean }>();
  expect(typeof copy.erase.$post).toBe('function');
  expect(typeof copy.keep.$post).toBe('function');
  // 同期の受け口の窓口は、そのまま、ある。
  expect(typeof client.api.sync.$post).toBe('function');
});
