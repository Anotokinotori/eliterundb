import { type DeviceTraits, readReply, REFUSALS } from '@eliterundb/api-contract';
import { edit, FIRST_TIMES_ID, incoming, type MemoryDevice, newMemoryDevice, outgoing, SYNC_KINDS, type SyncResponse, syncResponseSchema } from '@eliterundb/sync';
import { createExecutionContext, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { env as workerEnv } from 'cloudflare:workers';
import { hc, type InferResponseType } from 'hono/client';
import { afterEach, beforeAll, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { type Api, api, type Bindings } from './api.ts';
import { entryOf } from './entry.ts';
import { API_HEADERS } from './headers.ts';
import entrypoint from './index.ts';
import { type FakeAuthenticator, fakeAuthenticator } from './login/fake-authenticator.ts';
import { handedToken } from './login/fake-admin.ts';
import { SESSION_COOKIE, startSession } from './login/session.ts';
import { shared, type SharedDb } from './shared/db.ts';
import { DEVICE_LIMIT } from './user/devices.ts';
import { ERASE_WAIT_MS } from './user/erasure.ts';
import type { DeviceListing, Erasing, HaltSeen, UserStores, UserStoreStub } from './user/stores.ts';
import type { UserStore } from './user/user-store.ts';

// 管理者が、相手の、つないだ端末と、サーバーの写しを消す予約を扱う道（POST /api/admin/sync/devices・…/devices/unlink・
// …/copy/erase・…/copy/keep。DK-0080）と、相手の同期を、止める・戻す道（…/hold・…/release。DK-0081）を、Worker の入口（index.ts）から呼ぶ。
// 管理者でない人・パスキーの確かめの前の人・ほかの出どころからの要求が、断られることは、api-admin.test.ts（管理の道の全部を回す）。
// 利用者ごとの入れ物は、試験の実行環境の、本物の Durable Object。共有のデータは、試験の実行環境の D1（手元の入れ物）。認証器は、作り物。
// 止める切り替え（DK-0065）は、道には、試験が作った縛り（`watching({ HALT })`）で渡す。入れ物に渡された値は、試験が差し替える
// （`halting`。入れ物は、道の縛りを見ない。載せた先では、どちらも、同じ名前の秘密を読む）。

const db: SharedDb = workerEnv.DB;
const EPOCH = '2026-01-01';
const ADMIN_ID = '500000000000000001';
const HERE = 'http://localhost';
const OWN = { origin: HERE, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
const DEVICES = '/api/admin/sync/devices';
const UNLINK = '/api/admin/sync/devices/unlink';
const ERASE = '/api/admin/sync/copy/erase';
const KEEP = '/api/admin/sync/copy/keep';
const HOLD = '/api/admin/sync/hold';
const RELEASE = '/api/admin/sync/release';
/** 前の時点に戻すための、2つの道（ほかの試験は、api-copy-restore.test.ts）。 */
const LOOK = '/api/admin/sync/copy/look';
const RESTORE = '/api/admin/sync/copy/restore';
/** 本人の道。 */
const OWN_LIST = '/api/sync/devices';
const OWN_LINK = '/api/sync/devices/link';
const OWN_SYNC = '/api/sync';
const OWN_ERASE = '/api/sync/copy/erase';
const OWN_KEEP = '/api/sync/copy/keep';
/** D1 と、入れ物を、何度も読み書きする試験の、待ち時間の上限。 */
const HEAVY_MS = 60_000;

type Point = { indexes: string[]; blobs: string[]; doubles: number[] };
let key: FakeAuthenticator;

/** 入れ物の束と、共有のデータを包んで、引かれた名前・呼ばれた口（と、渡された、止める切り替え）・送った文を、書き留める。 */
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
  const note = (name: string, seen: HaltSeen) => void called.push(`${name} halted=${String(seen.halted)}`);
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
  const env = {
    DB,
    SESSION_EPOCH: EPOCH,
    ADMIN_DISCORD_ID: ADMIN_ID,
    ADMIN_PASSKEYS: key.setting,
    USER,
    CUTS: workerEnv.CUTS,
    USAGE: { writeDataPoint: (point) => void points.push(structuredClone(point)) },
    ...rest,
  } satisfies Bindings as Bindings;
  return { points, asked, called, sent, env };
}

const cookieOf = (token: string) => ({ cookie: `${SESSION_COOKIE}=${token}` });
/** Worker の入口（index.ts）を呼ぶ。 */
const call = (env: Bindings, path: string, init: RequestInit = {}) => entrypoint.fetch(new Request(`${HERE}${path}`, init) as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
const get = (env: Bindings, token: string, path: string) => call(env, path, { headers: cookieOf(token) });
/** 本文を送る。`body` が文字でなければ、JSON にする。 */
const post = (env: Bindings, token: string, path: string, body: unknown, headers: Record<string, string> = OWN) =>
  call(env, path, { method: 'POST', headers: { ...headers, ...cookieOf(token) }, body: typeof body === 'string' ? body : JSON.stringify(body) });

/** うまくいった答えの、本文。 */
async function okOf<T>(res: Response): Promise<T> {
  expect(res.status).toBe(200);
  return (await res.json()) as T;
}
/** 断りの名前と、状態の番号を見る。 */
async function expectRefused(res: Response, code: keyof typeof REFUSALS, name = '') {
  expect(res.status, name).toBe(REFUSALS[code]);
  expect(await res.text(), name).toBe(`{"error":"${code}"}`);
}
function expectApiHeaders(res: Response, name: string) {
  for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), `${name} ${header}`).toBe(value);
  expect(res.headers.get('cache-control'), name).toBe('no-store');
}

/** 送った文のうち、共有のデータを、変える文。 */
const writes = (sent: readonly string[]) => sent.filter((sql) => /^\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER)\b/i.test(sql));
type LogRow = { actor: string; action: string; account_id: string | null; discord_id: string | null; ends_at: number | null };
const logged = async () => (await db.prepare(`SELECT actor, action, account_id, discord_id, ends_at FROM admin_log ORDER BY id`).all<LogRow>()).results;
const stamps = async () => (await db.prepare(`SELECT at FROM admin_log ORDER BY id`).all<{ at: number }>()).results.map((row) => row.at);
const row = (action: string, account: string): LogRow => ({ actor: ids.admin, action, account_id: account, discord_id: null, ends_at: null });

/** 模型の端末で、1往復する（要求を作る → 本人の、同期の受け口 → 答えを当てる）。 */
async function exchange(env: Bindings, token: string, device: MemoryDevice): Promise<{ device: MemoryDevice; response: SyncResponse }> {
  const out = outgoing(SYNC_KINDS, device);
  const response = syncResponseSchema.parse(await okOf(await post(env, token, OWN_SYNC, out.request)));
  return { device: incoming(SYNC_KINDS, out.device, out.request, response), response };
}
const marksOf = (device: MemoryDevice) => device.items.get(`firstTimes/${FIRST_TIMES_ID}`)?.value;
const marked = (name: string) => edit(SYNC_KINDS, newMemoryDevice(name), 'firstTimes', FIRST_TIMES_ID, { marks: ['tour.done'] });

/** パスキーの確かめを、最後まで通す（管理の確かめは、答えのクッキーの、新しい合言葉に付く。効くのは、そこから 30 分）。 */
async function check(env: Bindings): Promise<void> {
  const { challenge, rpId } = await okOf<{ challenge: string; rpId: string }>(await post(env, tokens.admin, '/api/admin/passkey/challenge', ''));
  const res = await post(env, tokens.admin, '/api/admin/passkey/verify', await key.answer({ challenge, origin: HERE, rpId }));
  expect(res.status).toBe(200);
  tokens.admin = handedToken(res);
}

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

/** 来る人のログイン。管理者・入室を許可された人が2人・入室の前の人・利用を止められている人。 */
const tokens = { admin: '', one: '', two: '', suspended: '' };
/** アカウントの番号は、試験ごとに変える（入れ物は、番号ごとに残るので、前の試験の中身を、引き継がない）。 */
let run = 0;
const ids = { admin: '', one: '', two: '', pending: '', suspended: '', none: '' };

beforeAll(async () => {
  await shared.check({ DB: db });
  key = await fakeAuthenticator('es256');
});

beforeEach(async () => {
  run += 1;
  const now = Date.now();
  for (const name of ['admin', 'one', 'two', 'pending', 'suspended', 'none'] as const) ids[name] = `acc-copies-${run}-${name}`;
  await db.prepare(`DELETE FROM accounts`).run();
  await db.prepare(`DELETE FROM suspensions`).run();
  await db.prepare(`DELETE FROM admin_log`).run();
  await db
    .prepare(
      `INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, ?, ?, NULL), (?, '500000000000000002', ?, ?), (?, '500000000000000003', ?, ?), (?, '500000000000000004', ?, NULL), (?, '500000000000000005', ?, ?)`,
    )
    .bind(ids.admin, ADMIN_ID, now, ids.one, now, now, ids.two, now, now, ids.pending, now, ids.suspended, now, now)
    .run();
  await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES ('500000000000000005', ?, NULL)`).bind(now).run();
  tokens.admin = await startSession(db, ids.admin, EPOCH, now);
  tokens.one = await startSession(db, ids.one, EPOCH, now);
  tokens.two = await startSession(db, ids.two, EPOCH, now);
  tokens.suspended = await startSession(db, ids.suspended, EPOCH, now);
  // この試験から、外へ、要求を出さない。
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.reject(new Error('the tests do not reach the network')));
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** 6つの道と、その本文（相手は、`account`）。 */
const ROUTES = [DEVICES, UNLINK, ERASE, KEEP, HOLD, RELEASE] as const;
const bodyOf = (path: string, account: string) => (path === UNLINK ? { accountId: account, device: 'device-9' } : { accountId: account });
/** 管理者として、道を呼ぶ。 */
const ask = (env: Bindings, path: string, account: string) => post(env, tokens.admin, path, bodyOf(path, account));

type Listed = { listing: DeviceListing | null };

/** 端末を1つつないで、印を1つ送った人（1人め）。返すのは、その端末の模型。 */
async function synced(env: Bindings): Promise<MemoryDevice> {
  expect(await okOf(await post(env, tokens.one, OWN_LINK, { device: 'device-1' }))).toStrictEqual({ linked: true, erasing: false });
  const sent = await exchange(env, tokens.one, marked('device-1'));
  expect(sent.response).toMatchObject({ status: 'ok', cursor: 1 });
  return sent.device;
}

describe('名乗り', () => {
  test('どの道も、POST で、機能は admin、相手は admin、サイトを止めていても答える。読むだけの方法では、無い道', async () => {
    for (const path of ROUTES) {
      const route = api.routes.find((r) => r.method === 'POST' && r.path === path);
      expect(entryOf(route?.handler), path).toStrictEqual({ feature: 'admin', who: 'admin', open: 'maintenance' });
      expect(api.routes.some((r) => r.path === path && r.method !== 'POST'), path).toBe(false);
    }
    const { env, asked, sent } = watching();
    await check(env);
    sent.length = 0;
    for (const path of ROUTES) await expectRefused(await get(env, tokens.admin, path), 'not-found', path);
    expect(asked).toStrictEqual([]);
    expect(sent).toStrictEqual([]);
  });
});

describe('一覧（POST /api/admin/sync/devices）', () => {
  test('相手の、つないだ端末・つないでおける数・写しを消す予約。決めたヘッダーが付く。数えるのは、admin・ok・200 の1点。履歴には、入らない（共有のデータを、変えない）', async () => {
    const { env, points, asked, called, sent } = watching();
    await check(env);
    await synced(env);
    expect(await okOf(await post(env, tokens.one, OWN_LINK, { device: 'device-2' }))).toStrictEqual({ linked: true, erasing: false });
    const own = await okOf<DeviceListing>(await get(env, tokens.one, OWN_LIST));
    for (const list of [points, asked, called, sent]) list.length = 0;
    const res = await ask(env, DEVICES, ids.one);
    expect(res.headers.get('content-type')).toBe('application/json');
    expectApiHeaders(res, 'list');
    const { listing } = await okOf<Listed>(res);
    // 本人の道の答えと、同じ中身。
    expect(listing).toStrictEqual(own);
    expect(listing).toMatchObject({ devices: [{ device: 'device-1' }, { device: 'device-2' }], limit: DEVICE_LIMIT, erasing: null, heldSince: null });
    expect(asked).toStrictEqual([ids.one]);
    expect(called).toStrictEqual(['list halted=false']);
    expect(points).toStrictEqual([{ indexes: ['admin'], blobs: ['ok', '200'], doubles: [expect.any(Number)] }]);
    expect(writes(sent)).toStrictEqual([]);
    expect(await logged()).toStrictEqual([]);
    // 予約があれば、載る。
    const { erasing } = await okOf<{ erasing: Erasing }>(await post(env, tokens.one, OWN_ERASE, {}));
    expect((await okOf<Listed>(await ask(env, DEVICES, ids.one))).listing?.erasing).toStrictEqual(erasing);
    expect(await logged()).toStrictEqual([]);
  });

  test('アカウントが無い番号は、listing が null で、入れ物を呼ばない。入室の前の人・止められている人・同期したことが無い人は、空の一覧', async () => {
    const { env, called } = watching();
    await check(env);
    expect(await okOf(await ask(env, DEVICES, ids.none))).toStrictEqual({ listing: null });
    expect(called).toStrictEqual([]);
    for (const account of [ids.pending, ids.suspended, ids.two, ids.admin]) {
      expect(await okOf(await ask(env, DEVICES, account)), account).toStrictEqual({ listing: { devices: [], limit: DEVICE_LIMIT, erasing: null, heldSince: null } });
    }
    expect(called).toStrictEqual(['list halted=false', 'list halted=false', 'list halted=false', 'list halted=false']);
    expect(await logged()).toStrictEqual([]);
  });

  test('相手は、本文の番号の人だけ（管理者自身の入れ物・ほかの人の入れ物は、引かない）', async () => {
    const { env, asked } = watching();
    await check(env);
    await synced(env);
    asked.length = 0;
    expect((await okOf<Listed>(await ask(env, DEVICES, ids.two))).listing?.devices).toStrictEqual([]);
    expect((await okOf<Listed>(await ask(env, DEVICES, ids.one))).listing?.devices).toHaveLength(1);
    expect(asked).toStrictEqual([ids.two, ids.one]);
  });
});

describe('外す（POST /api/admin/sync/devices/unlink）', () => {
  test('相手の端末を外す：その端末の、次の同期の要求は、unlinked。写しは、残る（ほかの端末は、受け取れる）。本人は、つなぎ直せる。履歴に、1行（相手は、アカウントの番号だけ）', async () => {
    const { env, points, called } = watching();
    await check(env);
    const device = await synced(env);
    expect(await okOf(await post(env, tokens.one, OWN_LINK, { device: 'device-2' }))).toStrictEqual({ linked: true, erasing: false });
    points.length = 0;
    called.length = 0;
    const before = Date.now();
    const res = await post(env, tokens.admin, UNLINK, { accountId: ids.one, device: 'device-1' });
    expectApiHeaders(res, 'unlink');
    expect(await okOf(res)).toStrictEqual({ unlinked: true });
    expect(called).toStrictEqual(['unlink device-1 halted=false']);
    expect(points).toStrictEqual([{ indexes: ['admin'], blobs: ['ok', '200'], doubles: [expect.any(Number)] }]);
    expect(await logged()).toStrictEqual([row('device-unlink', ids.one)]);
    for (const at of await stamps()) {
      expect(at).toBeGreaterThanOrEqual(before);
      expect(at).toBeLessThanOrEqual(Date.now());
    }
    expect((await okOf<Listed>(await ask(env, DEVICES, ids.one))).listing?.devices.map((d) => d.device)).toStrictEqual(['device-2']);
    await expectRefused(await post(env, tokens.one, OWN_SYNC, outgoing(SYNC_KINDS, device).request), 'unlinked');
    expect(await readReply(await post(env, tokens.one, OWN_SYNC, outgoing(SYNC_KINDS, device).request))).toStrictEqual({ type: 'refused', code: 'unlinked' });
    // 写しは、残っている：もう1つの端末が、受け取れる。外された端末は、本人が、つなぎ直すと、続きから、同期できる。
    expect(marksOf((await exchange(env, tokens.one, newMemoryDevice('device-2'))).device)).toStrictEqual({ marks: ['tour.done'] });
    expect(await okOf(await post(env, tokens.one, OWN_LINK, { device: 'device-1' }))).toStrictEqual({ linked: true, erasing: false });
    expect((await exchange(env, tokens.one, device)).response).toMatchObject({ status: 'ok', cursor: 1 });
  });

  test('一覧に無い端末は、unlinked が false（履歴には、命じたこととして、1行入る）。アカウントが無い番号は、false で、入れ物を呼ばず、履歴にも、入らない', async () => {
    const { env, called } = watching();
    await check(env);
    await synced(env);
    called.length = 0;
    expect(await okOf(await post(env, tokens.admin, UNLINK, { accountId: ids.one, device: 'device-9' }))).toStrictEqual({ unlinked: false });
    expect(await okOf(await post(env, tokens.admin, UNLINK, { accountId: ids.none, device: 'device-1' }))).toStrictEqual({ unlinked: false });
    expect(called).toStrictEqual(['unlink device-9 halted=false']);
    expect(await logged()).toStrictEqual([row('device-unlink', ids.one)]);
    expect((await okOf<Listed>(await ask(env, DEVICES, ids.one))).listing?.devices.map((d) => d.device)).toStrictEqual(['device-1']);
    // ほかの人の、同じ名前の端末は、外れない。
    expect(await okOf(await post(env, tokens.two, OWN_LINK, { device: 'device-1' }))).toStrictEqual({ linked: true, erasing: false });
    expect(await okOf(await post(env, tokens.admin, UNLINK, { accountId: ids.one, device: 'device-1' }))).toStrictEqual({ unlinked: true });
    expect((await okOf<Listed>(await ask(env, DEVICES, ids.two))).listing?.devices.map((d) => d.device)).toStrictEqual(['device-1']);
  });
});

describe('写しを消す予約を、置く・取り消す（POST /api/admin/sync/copy/erase・keep）', () => {
  test('置く：選んだ時刻と、7日あとの、消す時刻。本人の一覧にも、載る。同期の要求は、unlinked。つなぐ道は、足さない。もう一度置いても、予約は、同じ（履歴は、命じた数だけ）', async () => {
    const { env, points, called } = watching();
    await check(env);
    const device = await synced(env);
    points.length = 0;
    called.length = 0;
    const before = Date.now();
    const res = await ask(env, ERASE, ids.one);
    const after = Date.now();
    expectApiHeaders(res, 'erase');
    const { erasing } = await okOf<{ erasing: Erasing }>(res);
    expect(Object.keys(erasing).sort()).toStrictEqual(['dueAt', 'requestedAt']);
    expect(erasing.requestedAt).toBeGreaterThanOrEqual(before);
    expect(erasing.requestedAt).toBeLessThanOrEqual(after);
    expect(erasing.dueAt - erasing.requestedAt).toBe(ERASE_WAIT_MS);
    expect(called).toStrictEqual(['list halted=false', 'erase halted=false']);
    expect(points).toStrictEqual([{ indexes: ['admin'], blobs: ['ok', '200'], doubles: [expect.any(Number)] }]);
    expect(await logged()).toStrictEqual([row('copy-erase', ids.one)]);
    // 本人には、自分で置いた予約と、同じに見える。
    expect((await okOf<DeviceListing>(await get(env, tokens.one, OWN_LIST))).erasing).toStrictEqual(erasing);
    await expectRefused(await post(env, tokens.one, OWN_SYNC, outgoing(SYNC_KINDS, device).request), 'unlinked');
    expect(await okOf(await post(env, tokens.one, OWN_LINK, { device: 'device-2' }))).toStrictEqual({ linked: false, erasing: true });
    // その場では、何も消えていない。
    expect(await insideOf(storeOf(ids.one))).toMatchObject({ ledger: 1, groups: 1, devices: 1 });
    expect(await okOf(await ask(env, ERASE, ids.one))).toStrictEqual({ erasing });
    expect(await logged()).toStrictEqual([row('copy-erase', ids.one), row('copy-erase', ids.one)]);
    // もう1人には、効かない。
    expect((await okOf<Listed>(await ask(env, DEVICES, ids.two))).listing?.erasing).toBeNull();
  });

  test('管理者が置いた予約を、本人が、取り消せる。本人が置いた予約を、管理者が、取り消せる（写しも、つないだ端末も、そのまま。同じ端末が、続きから、同期できる）', async () => {
    const { env, called } = watching();
    await check(env);
    const device = await synced(env);
    await okOf(await ask(env, ERASE, ids.one));
    expect(await okOf(await post(env, tokens.one, OWN_KEEP, {}))).toStrictEqual({ kept: true });
    expect((await exchange(env, tokens.one, device)).response).toMatchObject({ status: 'ok', cursor: 1 });
    await okOf(await post(env, tokens.one, OWN_ERASE, {}));
    called.length = 0;
    const res = await ask(env, KEEP, ids.one);
    expectApiHeaders(res, 'keep');
    expect(await okOf(res)).toStrictEqual({ kept: true });
    expect(called).toStrictEqual(['list halted=false', 'keep halted=false']);
    expect(await logged()).toStrictEqual([row('copy-erase', ids.one), row('copy-keep', ids.one)]);
    expect((await okOf<DeviceListing>(await get(env, tokens.one, OWN_LIST))).erasing).toBeNull();
    expect(await insideOf(storeOf(ids.one))).toStrictEqual({ ledger: 1, groups: 1, devices: 1, erasure: [] });
    expect((await exchange(env, tokens.one, device)).response).toMatchObject({ status: 'ok', cursor: 1 });
  });

  test('予約が無ければ、kept が false（履歴には、命じたこととして、1行入る）。アカウントが無い番号は、erasing が null・kept が false で、入れ物を呼ばず、履歴にも、入らない', async () => {
    const { env, called } = watching();
    await check(env);
    expect(await okOf(await ask(env, KEEP, ids.one))).toStrictEqual({ kept: false });
    expect(await logged()).toStrictEqual([row('copy-keep', ids.one)]);
    called.length = 0;
    expect(await okOf(await ask(env, ERASE, ids.none))).toStrictEqual({ erasing: null });
    expect(await okOf(await ask(env, KEEP, ids.none))).toStrictEqual({ kept: false });
    expect(called).toStrictEqual([]);
    expect(await logged()).toStrictEqual([row('copy-keep', ids.one)]);
  });

  test('止められていて、自分では取り消せない人の予約を、管理者が、取り消せる', async () => {
    const { env } = watching();
    await check(env);
    const device = await synced(env);
    await okOf(await post(env, tokens.one, OWN_ERASE, {}));
    // 予約を置いたあとで、止められた。本人の道は、どれも、通らない。
    await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES ('500000000000000002', ?, NULL)`).bind(Date.now()).run();
    await expectRefused(await post(env, tokens.one, OWN_KEEP, {}), 'suspended');
    await expectRefused(await get(env, tokens.one, OWN_LIST), 'suspended');
    expect((await okOf<Listed>(await ask(env, DEVICES, ids.one))).listing?.erasing).not.toBeNull();
    expect(await okOf(await ask(env, KEEP, ids.one))).toStrictEqual({ kept: true });
    expect(await insideOf(storeOf(ids.one))).toStrictEqual({ ledger: 1, groups: 1, devices: 1, erasure: [] });
    // 止めを外すと、同じ端末が、続きから、同期できる。
    await db.prepare(`DELETE FROM suspensions WHERE discord_id = '500000000000000002'`).run();
    expect((await exchange(env, tokens.one, device)).response).toMatchObject({ status: 'ok', cursor: 1 });
  });

  test('期限（7日）が過ぎたあとに、管理者が、一覧を見ると、その呼び出しで、写しも、つないだ端末も、予約も、消える（目覚ましが、そのとき鳴ったのと、同じ）。取り消しても、戻らない', async () => {
    const { env, called } = watching();
    await check(env);
    await synced(env);
    const { erasing } = await okOf<{ erasing: Erasing }>(await ask(env, ERASE, ids.one));
    const store = storeOf(ids.one);
    await halting(store, undefined);
    // 期限の1ミリ秒前：まだ、ある。
    const clock = vi.spyOn(Date, 'now').mockReturnValue(erasing.dueAt - 1);
    await check(env);
    expect((await okOf<Listed>(await ask(env, DEVICES, ids.one))).listing).toMatchObject({ devices: [{ device: 'device-1' }], erasing });
    // 期限：消えている。
    clock.mockReturnValue(erasing.dueAt);
    called.length = 0;
    expect(await okOf(await ask(env, DEVICES, ids.one))).toStrictEqual({ listing: { devices: [], limit: DEVICE_LIMIT, erasing: null, heldSince: null } });
    expect(called).toStrictEqual(['list halted=false']);
    expect(await insideOf(store)).toStrictEqual({ ledger: 0, groups: 0, devices: 0, erasure: [] });
    expect(await okOf(await ask(env, KEEP, ids.one))).toStrictEqual({ kept: false });
  });
});

describe('同期を止める・戻す（POST /api/admin/sync/hold・release。DK-0081）', () => {
  test('止める：つないだ端末の、次の同期の要求は、403 と sync-held（数えるのは、sync の refused）。写しも、一覧も、変わらない。本人の一覧に、止めた時刻が載る。戻すと、同じ端末が、続きから通る。履歴に、1行ずつ', async () => {
    const { env, points, called } = watching();
    await check(env);
    const device = await synced(env);
    points.length = 0;
    called.length = 0;
    const before = Date.now();
    const res = await ask(env, HOLD, ids.one);
    const after = Date.now();
    expectApiHeaders(res, 'hold');
    const { heldSince } = await okOf<{ heldSince: number }>(res);
    expect(heldSince).toBeGreaterThanOrEqual(before);
    expect(heldSince).toBeLessThanOrEqual(after);
    expect(called).toStrictEqual(['hold halted=false']);
    expect(points).toStrictEqual([{ indexes: ['admin'], blobs: ['ok', '200'], doubles: [expect.any(Number)] }]);
    expect(await logged()).toStrictEqual([row('sync-hold', ids.one)]);
    // 受け取りに行くだけの要求も、変更を載せた要求も、断る。
    points.length = 0;
    const more = edit(SYNC_KINDS, device, 'firstTimes', FIRST_TIMES_ID, { marks: ['tour.done', 'tour.second'] });
    await expectRefused(await post(env, tokens.one, OWN_SYNC, outgoing(SYNC_KINDS, device).request), 'sync-held');
    const refused = await post(env, tokens.one, OWN_SYNC, outgoing(SYNC_KINDS, more).request);
    expect(refused.status).toBe(403);
    expect(await readReply(refused)).toStrictEqual({ type: 'refused', code: 'sync-held' });
    expect(points.map((point) => [point.indexes[0], ...point.blobs])).toStrictEqual([
      ['sync', 'refused', '403'],
      ['sync', 'refused', '403'],
    ]);
    expect(await insideOf(storeOf(ids.one))).toStrictEqual({ ledger: 1, groups: 1, devices: 1, erasure: [] });
    expect(await okOf<DeviceListing>(await get(env, tokens.one, OWN_LIST))).toMatchObject({ devices: [{ device: 'device-1' }], erasing: null, heldSince });
    expect((await okOf<Listed>(await ask(env, DEVICES, ids.one))).listing?.heldSince).toBe(heldSince);
    // もう一度、止めても、止めた時刻は、前のまま（履歴は、命じた数だけ）。
    expect(await okOf(await ask(env, HOLD, ids.one))).toStrictEqual({ heldSince });
    // もう1人には、効かない。
    expect((await okOf<Listed>(await ask(env, DEVICES, ids.two))).listing?.heldSince).toBeNull();
    expect(await okOf(await post(env, tokens.two, OWN_LINK, { device: 'device-1' }))).toStrictEqual({ linked: true, erasing: false });
    expect((await exchange(env, tokens.two, newMemoryDevice('device-1'))).response).toMatchObject({ status: 'ok' });
    // 戻す：断られていた変更が、続きから入る（見比べ直さない）。
    called.length = 0;
    const back = await ask(env, RELEASE, ids.one);
    expectApiHeaders(back, 'release');
    expect(await okOf(back)).toStrictEqual({ released: true });
    expect(called).toStrictEqual(['release halted=false']);
    expect((await exchange(env, tokens.one, more)).response).toMatchObject({ status: 'ok', cursor: 2, results: [{ outcome: 'applied' }] });
    expect((await okOf<DeviceListing>(await get(env, tokens.one, OWN_LIST))).heldSince).toBeNull();
    expect(await okOf(await ask(env, RELEASE, ids.one))).toStrictEqual({ released: false });
    expect(await logged()).toStrictEqual([row('sync-hold', ids.one), row('sync-hold', ids.one), row('sync-release', ids.one), row('sync-release', ids.one)]);
  });

  test('アカウントが無い番号は、heldSince が null・released が false で、入れ物を呼ばず、履歴にも、入らない。同期したことが無い人・入室の前の人・止められている人も、止められる（あとから、つないでも、断る）', async () => {
    const { env, called } = watching();
    await check(env);
    expect(await okOf(await ask(env, HOLD, ids.none))).toStrictEqual({ heldSince: null });
    expect(await okOf(await ask(env, RELEASE, ids.none))).toStrictEqual({ released: false });
    expect(called).toStrictEqual([]);
    expect(await logged()).toStrictEqual([]);
    for (const account of [ids.two, ids.pending, ids.suspended]) expect((await okOf<{ heldSince: number | null }>(await ask(env, HOLD, account))).heldSince, account).toBeTypeOf('number');
    // つなぐ道は、止めているあいだも通る（断るのは、同期の要求だけ）。
    expect(await okOf(await post(env, tokens.two, OWN_LINK, { device: 'device-1' }))).toStrictEqual({ linked: true, erasing: false });
    await expectRefused(await post(env, tokens.two, OWN_SYNC, outgoing(SYNC_KINDS, newMemoryDevice('device-1')).request), 'sync-held');
  });

  test('本人の操作では、止めは、外れない：外して、つなぎ直しても・写しを消す予約を置いて、取り消しても・期限に、写しが消えて、つなぎ直しても。予約のあいだと、一覧に無い端末の断りは、unlinked', async () => {
    const { env } = watching();
    await check(env);
    const device = await synced(env);
    const { heldSince } = await okOf<{ heldSince: number }>(await ask(env, HOLD, ids.one));
    const store = storeOf(ids.one);
    await halting(store, undefined);
    const refusedAs = async (code: 'sync-held' | 'unlinked') => expectRefused(await post(env, tokens.one, OWN_SYNC, outgoing(SYNC_KINDS, device).request), code);
    await refusedAs('sync-held');
    expect(await okOf(await post(env, tokens.one, '/api/sync/devices/unlink', { device: 'device-1' }))).toStrictEqual({ unlinked: true });
    await refusedAs('unlinked');
    await okOf(await post(env, tokens.one, OWN_LINK, { device: 'device-1' }));
    await refusedAs('sync-held');
    const { erasing } = await okOf<{ erasing: Erasing }>(await post(env, tokens.one, OWN_ERASE, {}));
    await refusedAs('unlinked');
    expect(await okOf(await post(env, tokens.one, OWN_KEEP, {}))).toStrictEqual({ kept: true });
    await refusedAs('sync-held');
    // 期限に、写しが消える。止めは、残る。
    await okOf(await post(env, tokens.one, OWN_ERASE, {}));
    vi.spyOn(Date, 'now').mockReturnValue(erasing.dueAt + ERASE_WAIT_MS);
    expect(await okOf(await get(env, tokens.one, OWN_LIST))).toStrictEqual({ devices: [], limit: DEVICE_LIMIT, erasing: null, heldSince });
    expect(await insideOf(store)).toStrictEqual({ ledger: 0, groups: 0, devices: 0, erasure: [] });
    await refusedAs('unlinked');
    await okOf(await post(env, tokens.one, OWN_LINK, { device: 'device-1' }));
    await refusedAs('sync-held');
    expect(await insideOf(store)).toStrictEqual({ ledger: 0, groups: 0, devices: 1, erasure: [] });
    // 管理者が戻すと、手元の全部が、新しい写しになる。
    await check(env);
    expect(await okOf(await ask(env, RELEASE, ids.one))).toStrictEqual({ released: true });
    expect((await exchange(env, tokens.one, newMemoryDevice('device-1'))).response).toMatchObject({ status: 'ok' });
  });

  test('サイトを止めているあいだ（site）も、止める・戻すは、通る。期限が過ぎた予約があっても、そこから、写しは、消えない（消す時刻を、そこから7日あとへ）', async () => {
    const open = watching().env;
    const stopped = watching({ HALT: 'site' });
    await check(open);
    await synced(open);
    const { erasing } = await okOf<{ erasing: Erasing }>(await ask(open, ERASE, ids.one));
    const store = storeOf(ids.one);
    await halting(store, undefined);
    let due = erasing.dueAt;
    const clock = vi.spyOn(Date, 'now');
    for (const [path, name] of [
      [HOLD, 'hold'],
      [RELEASE, 'release'],
    ] as const) {
      clock.mockReturnValue(due + 1);
      due += 1 + ERASE_WAIT_MS;
      await check(open);
      stopped.called.length = 0;
      expect((await ask(stopped.env, path, ids.one)).status, path).toBe(200);
      expect(stopped.called, path).toStrictEqual([`${name} halted=true`]);
      expect(await insideOf(store), path).toStrictEqual({ ledger: 1, groups: 1, devices: 1, erasure: [{ id: 1, requested_at: erasing.requestedAt, due_at: due }] });
    }
  });
});

describe('本文の確かめ', () => {
  test('決めた形でない本文・読めない本文は、400 と bad-request。入れ物を、引かない。履歴にも、入らない', async () => {
    const account = ids.one;
    const shared_: unknown[] = [{}, { accountId: '' }, { accountId: 'a'.repeat(65) }, { accountId: 5 }, { accountId: null }, { accountId: [account] }, { account }, { discordId: '500000000000000002' }, [account], `"${account}"`, 'null', '', '{"accountId":'];
    const forUnlink: unknown[] = [
      { accountId: account },
      { device: 'device-1' },
      { accountId: account, device: '' },
      { accountId: account, device: '-x' },
      { accountId: account, device: 'a b' },
      { accountId: account, device: '../x' },
      { accountId: account, device: 'a'.repeat(65) },
      { accountId: account, device: 1 },
      { accountId: account, device: null },
      { accountId: '', device: 'device-1' },
      { accountId: 'a'.repeat(65), device: 'device-1' },
      { accountId: 5, device: 'device-1' },
      { device: 'device-1', account },
    ];
    const { env, asked, sent } = watching();
    await check(env);
    for (const path of ROUTES) {
      const bodies = path === UNLINK ? [...shared_, ...forUnlink] : shared_;
      const before = writes(sent).length;
      for (const [index, body] of bodies.entries()) await expectRefused(await post(env, tokens.admin, path, body), 'bad-request', `${path} 本文 ${index}`);
      expect(writes(sent).length, path).toBe(before);
    }
    // JSON と名乗らない本文も、bad-request。上限（8,192 バイト）より大きい本文は、413 と too-large。
    for (const path of ROUTES) {
      await expectRefused(await post(env, tokens.admin, path, JSON.stringify(bodyOf(path, account)), { origin: HERE, 'sec-fetch-site': 'same-origin', 'content-type': 'text/plain' }), 'bad-request', path);
      await expectRefused(await post(env, tokens.admin, path, { ...bodyOf(path, account), pad: 'x'.repeat(8192) }), 'too-large', path);
    }
    expect(asked).toStrictEqual([]);
    expect(await logged()).toStrictEqual([]);
  });

  test('本文の、知らない欄は、読まない（相手は、accountId の人）。形に合う、いちばん長い番号・いちばん長い名前は、通る', async () => {
    const { env, asked } = watching();
    await check(env);
    await synced(env);
    asked.length = 0;
    expect((await okOf<Listed>(await post(env, tokens.admin, DEVICES, { accountId: ids.one, account: ids.two, id: ids.two, by: ids.two }))).listing?.devices).toHaveLength(1);
    expect(asked).toStrictEqual([ids.one]);
    // アカウントが無い番号・一覧に無い端末（形は、合う）。
    expect(await okOf(await post(env, tokens.admin, DEVICES, { accountId: 'a'.repeat(64) }))).toStrictEqual({ listing: null });
    expect(await okOf(await post(env, tokens.admin, UNLINK, { accountId: ids.one, device: 'a'.repeat(64) }))).toStrictEqual({ unlinked: false });
  });
});

describe('止める切り替え（DK-0065）', () => {
  /** 本人が、予約を取り消すのに通る道の、どれかは、止まるが、管理者の道は、通る値。`keep` は、取り消す道そのものの答え（ログインがある人は、通ることがある）。 */
  const HALF = [
    ['site', 503],
    ['sync', 503],
    ['site sync', 503],
    ['later sync', 503],
    ['login', 200],
    ['withdrawal', 200],
    ['session', 200],
  ] as const;

  test.each(HALF)(
    '（%s）管理者の道は、通る。期限が過ぎていても、そこから、入れ物は、消さない（道に渡された値で、止まっているのを見て、入れ物に渡す。入れ物に渡された値が、止まる値でなくても）。消す時刻は、そこから7日あとへ',
    async (halt, keep) => {
      const open = watching().env;
      const stopped = watching({ HALT: halt });
      await check(open);
      const device = await synced(open);
      const { erasing } = await okOf<{ erasing: Erasing }>(await ask(open, ERASE, ids.one));
      const store = storeOf(ids.one);
      // 入れ物に渡された値は、止まる値でない（道に渡された値だけが、止まる値）。
      await halting(store, undefined);
      // 前提：その値での、本人の、取り消す道の答え（予約の無い、もう1人で見る）。
      expect((await post(stopped.env, tokens.two, OWN_KEEP, {})).status).toBe(keep);
      let due = erasing.dueAt;
      const clock = vi.spyOn(Date, 'now');
      /** 期限を、1ミリ秒過ぎた時刻へ進めて、管理の確かめを、付け直す（確かめは、30 分で切れる）。 */
      const past = async () => {
        clock.mockReturnValue(due + 1);
        await check(open);
        stopped.called.length = 0;
        return due + 1;
      };
      const kept = { ledger: 1, groups: 1, devices: 1 };
      const reserved = (dueAt: number) => ({ ...kept, erasure: [{ id: 1, requested_at: erasing.requestedAt, due_at: dueAt }] });

      // 一覧。
      let now = await past();
      due = now + ERASE_WAIT_MS;
      expect(await okOf(await ask(stopped.env, DEVICES, ids.one))).toMatchObject({ listing: { devices: [{ device: 'device-1' }], erasing: { requestedAt: erasing.requestedAt, dueAt: due } } });
      expect(stopped.called).toStrictEqual(['list halted=true']);
      expect(await insideOf(store)).toStrictEqual(reserved(due));
      // そのあと、目覚ましが鳴っても、消えない（ずらした時刻が、入れ物に残っている。入れ物に渡された値は、止まる値でないまま）。
      expect(await runDurableObjectAlarm(store)).toBe(true);
      expect(await insideOf(store)).toStrictEqual(reserved(due));

      // 外す（一覧に無い端末）。
      now = await past();
      due = now + ERASE_WAIT_MS;
      expect(await okOf(await ask(stopped.env, UNLINK, ids.one))).toStrictEqual({ unlinked: false });
      expect(stopped.called).toStrictEqual(['unlink device-9 halted=true']);
      expect(await insideOf(store)).toStrictEqual(reserved(due));

      // 予約を置く（前の予約を、ずらして返す）。
      now = await past();
      due = now + ERASE_WAIT_MS;
      expect(await okOf(await ask(stopped.env, ERASE, ids.one))).toStrictEqual({ erasing: { requestedAt: erasing.requestedAt, dueAt: due } });
      expect(stopped.called).toStrictEqual(['list halted=true', 'erase halted=true']);
      expect(await insideOf(store)).toStrictEqual(reserved(due));

      // 写しの様子を見る。
      now = await past();
      due = now + ERASE_WAIT_MS;
      expect(await okOf(await post(stopped.env, tokens.admin, LOOK, { accountId: ids.one }))).toMatchObject({ copy: { devices: 1, erasing: { dueAt: due } } });
      expect(stopped.called).toStrictEqual(['state halted=true']);
      expect(await insideOf(store)).toStrictEqual(reserved(due));

      // 前の時点に戻す（予約があるので、断る）。
      now = await past();
      due = now + ERASE_WAIT_MS;
      expect(await okOf(await post(stopped.env, tokens.admin, RESTORE, { accountId: ids.one, to: now - 1 }))).toStrictEqual({ restored: { refused: 'erasing' } });
      expect(stopped.called).toStrictEqual(['rewind halted=true']);
      expect(await insideOf(store)).toStrictEqual(reserved(due));

      // 取り消す（取り消せる）。写しも、つないだ端末も、そのまま。
      await past();
      expect(await okOf(await ask(stopped.env, KEEP, ids.one))).toStrictEqual({ kept: true });
      expect(stopped.called).toStrictEqual(['list halted=true', 'keep halted=true']);
      expect(await insideOf(store)).toStrictEqual({ ...kept, erasure: [] });
      // 解けたあと、同じ端末が、続きから、同期できる。
      expect((await exchange(open, tokens.one, device)).response).toMatchObject({ status: 'ok', cursor: 1 });
      expect(await logged()).toStrictEqual([row('copy-erase', ids.one), row('device-unlink', ids.one), row('copy-erase', ids.one), row('copy-restore', ids.one), row('copy-keep', ids.one)]);
    },
    HEAVY_MS,
  );

  test('止めているあいだに、管理者が置いた予約も、止まっているのを見るたびに、後ろへ動く（期限に、消えない）', async () => {
    const open = watching().env;
    const stopped = watching({ HALT: 'site' });
    await check(open);
    await synced(open);
    const store = storeOf(ids.one);
    await halting(store, undefined);
    const { erasing } = await okOf<{ erasing: Erasing }>(await ask(stopped.env, ERASE, ids.one));
    expect(erasing.dueAt - erasing.requestedAt).toBe(ERASE_WAIT_MS);
    vi.spyOn(Date, 'now').mockReturnValue(erasing.dueAt + 5);
    await check(open);
    expect((await okOf<Listed>(await ask(stopped.env, DEVICES, ids.one))).listing).toMatchObject({ devices: [{ device: 'device-1' }], erasing: { requestedAt: erasing.requestedAt, dueAt: erasing.dueAt + 5 + ERASE_WAIT_MS } });
    expect(await insideOf(store)).toMatchObject({ ledger: 1, groups: 1, devices: 1 });
  });

  test.each(['later', 'health', 'off', ''])('（%s）本人が、取り消すのに通る道が、どれも、通る値：管理者の道から呼んでも、期限が来ていれば、入れ物は、消す', async (halt) => {
    const open = watching().env;
    const passing = watching({ HALT: halt });
    await check(open);
    await synced(open);
    const { erasing } = await okOf<{ erasing: Erasing }>(await ask(open, ERASE, ids.one));
    const store = storeOf(ids.one);
    await halting(store, undefined);
    // 前提：その値で、本人の、取り消す道は、通る（予約の無い、もう1人で見る）。
    expect(await okOf(await post(passing.env, tokens.two, OWN_KEEP, {}))).toStrictEqual({ kept: false });
    vi.spyOn(Date, 'now').mockReturnValue(erasing.dueAt);
    await check(open);
    passing.called.length = 0;
    expect(await okOf(await ask(passing.env, DEVICES, ids.one))).toStrictEqual({ listing: { devices: [], limit: DEVICE_LIMIT, erasing: null, heldSince: null } });
    expect(passing.called).toStrictEqual(['list halted=false']);
    expect(await insideOf(store)).toStrictEqual({ ledger: 0, groups: 0, devices: 0, erasure: [] });
  });

  test('入れ物に渡された値だけが、止まる値のときも、管理者の道から呼んで、消えない（入れ物が、自分で見る）', async () => {
    const { env, called } = watching();
    await check(env);
    await synced(env);
    const { erasing } = await okOf<{ erasing: Erasing }>(await ask(env, ERASE, ids.one));
    const store = storeOf(ids.one);
    await halting(store, 'site');
    vi.spyOn(Date, 'now').mockReturnValue(erasing.dueAt + 1);
    await check(env);
    called.length = 0;
    for (const path of [DEVICES, UNLINK, ERASE]) expect((await ask(env, path, ids.one)).status, path).toBe(200);
    expect(called).toStrictEqual(['list halted=false', 'unlink device-9 halted=false', 'list halted=false', 'erase halted=false']);
    expect(await insideOf(store)).toStrictEqual({ ledger: 1, groups: 1, devices: 1, erasure: [{ id: 1, requested_at: erasing.requestedAt, due_at: erasing.dueAt + 1 + ERASE_WAIT_MS }] });
    expect(await okOf(await ask(env, KEEP, ids.one))).toStrictEqual({ kept: true });
    await halting(store, undefined);
  });

  test('all・機能の名前 admin・読めない値では、管理者の道も、入口で断られる（503）。共有のデータを、読まない。入れ物を、引かない。履歴にも、入らない', async () => {
    const open = watching().env;
    await check(open);
    await synced(open);
    const { erasing } = await okOf<{ erasing: Erasing }>(await post(open, tokens.one, OWN_ERASE, {}));
    const store = storeOf(ids.one);
    const before = await insideOf(store);
    vi.spyOn(Date, 'now').mockReturnValue(erasing.dueAt + 1);
    await check(open);
    for (const [halt, error] of [
      ['all', 'maintenance'],
      ['admin', 'feature-stopped'],
      ['nope', 'maintenance'],
      ['off sync', 'maintenance'],
      ['admin sync', 'feature-stopped'],
      ['site admin', 'feature-stopped'],
    ] as const) {
      for (const path of ROUTES) {
        const seen = watching({ HALT: halt });
        const name = `${halt} ${path}`;
        await expectRefused(await ask(seen.env, path, ids.one), error, name);
        expect(seen.sent, name).toStrictEqual([]);
        expect(seen.asked, name).toStrictEqual([]);
        expect(seen.points, name).toStrictEqual([{ indexes: ['admin'], blobs: ['halted', '503'], doubles: [0] }]);
      }
    }
    expect(await insideOf(store)).toStrictEqual(before);
    expect(await logged()).toStrictEqual([]);
  });

  test('サイトを止めたまま（site）、管理者が、パスキーで確かめて、相手の予約を取り消せる', async () => {
    const open = watching().env;
    await synced(open);
    await okOf(await post(open, tokens.one, OWN_ERASE, {}));
    const { env } = watching({ HALT: 'site' });
    await check(env);
    expect(await okOf(await ask(env, KEEP, ids.one))).toStrictEqual({ kept: true });
    expect(await insideOf(storeOf(ids.one))).toStrictEqual({ ledger: 1, groups: 1, devices: 1, erasure: [] });
  });
});

describe('履歴と、入れ物を書く順・落ちたとき', () => {
  const SECRET = 'ここの文字は、どこにも出ない';
  /** どの口も、呼ばれたときの、履歴の行を書き留めてから、投げる、入れ物の束。 */
  function failing() {
    const seen: LogRow[][] = [];
    const fail = async (): Promise<never> => {
      seen.push(await logged());
      throw new Error(SECRET);
    };
    const stub: UserStoreStub = { sync: fail, linkDevice: fail, unlinkDevice: fail, listDevices: fail, eraseCopy: fail, keepCopy: fail, holdSync: fail, releaseSync: fail, copyState: fail, rewindCopy: fail, wipe: fail };
    const USER: UserStores = { idFromName: (name) => name, get: () => stub };
    return { seen, USER };
  }

  test('変える5つの道は、入れ物を呼ぶ前に、履歴を入れている。入れ物の呼び出しが落ちたら、500 と failed で、行は、残る（メッセージは、答えにも、記録にも、出さない）。一覧は、落ちても、履歴に入らない', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const good = watching();
    await check(good.env);
    const { seen, USER } = failing();
    const expected: LogRow[] = [];
    for (const [path, action] of [
      [DEVICES, null],
      [UNLINK, 'device-unlink'],
      [ERASE, 'copy-erase'],
      [KEEP, 'copy-keep'],
      [HOLD, 'sync-hold'],
      [RELEASE, 'sync-release'],
    ] as const) {
      const points: Point[] = [];
      const res = await ask({ ...good.env, USER, USAGE: { writeDataPoint: (point) => void points.push(structuredClone(point)) } }, path, ids.one);
      expect(res.status, path).toBe(500);
      expectApiHeaders(res, path);
      expect(await res.text(), path).toBe('{"error":"failed"}');
      expect(points.map((p) => [p.indexes[0], ...p.blobs]), path).toStrictEqual([['admin', 'failed', '500']]);
      if (action !== null) expected.push(row(action, ids.one));
      // 入れ物が呼ばれたときには、もう、その操作の行が、入っている。
      expect(seen.at(-1), path).toStrictEqual(expected);
      expect(await logged(), path).toStrictEqual(expected);
    }
    expect(seen).toHaveLength(6);
    expect(JSON.stringify(error.mock.calls)).not.toContain(SECRET);
    expect(error.mock.calls.every((call) => call[0] === 'api failed')).toBe(true);
  });

  test('入れ物の束が無ければ、どの道も、500 と failed で、履歴にも、入らない。履歴を入れる所で、共有のデータが落ちたら、入れ物を、呼ばない', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const good = watching();
    await check(good.env);
    for (const path of ROUTES) {
      const res = await ask({ ...good.env, USER: undefined }, path, ids.one);
      expect(res.status, path).toBe(500);
      expect(await res.text(), path).toBe('{"error":"failed"}');
    }
    expect(await logged()).toStrictEqual([]);
    // ログインの確かめ（最初の読み）は、通す。そのあとの文で、落とす。
    for (const path of ROUTES) {
      const seen = watching();
      let prepared = 0;
      const DB: SharedDb = {
        prepare: (sql) => {
          if (prepared++ > 0) throw new Error(SECRET);
          return db.prepare(sql);
        },
        batch: () => Promise.reject(new Error(SECRET)),
      };
      const res = await ask({ ...seen.env, DB }, path, ids.one);
      expect(res.status, path).toBe(500);
      expect(seen.called, path).toStrictEqual([]);
    }
    expect(await logged()).toStrictEqual([]);
  });

  test('同じ操作を、同時に、いくつ送っても、入れ物の結果は、1回分（予約は、1つ。外れるのは、1回）。履歴は、送った数だけ', async () => {
    const { env } = watching();
    await check(env);
    await synced(env);
    const erased = await Promise.all(Array.from({ length: 4 }, async () => okOf<{ erasing: Erasing }>(await ask(env, ERASE, ids.one))));
    expect(new Set(erased.map((one) => JSON.stringify(one.erasing))).size).toBe(1);
    const kept = await Promise.all(Array.from({ length: 4 }, async () => okOf<{ kept: boolean }>(await ask(env, KEEP, ids.one))));
    expect(kept.filter((one) => one.kept)).toHaveLength(1);
    const unlinked = await Promise.all(Array.from({ length: 4 }, async () => okOf<{ unlinked: boolean }>(await post(env, tokens.admin, UNLINK, { accountId: ids.one, device: 'device-1' }))));
    expect(unlinked.filter((one) => one.unlinked)).toHaveLength(1);
    // 止める・戻す：止めた時刻は、1つ。戻るのは、1回。
    const held = await Promise.all(Array.from({ length: 4 }, async () => okOf<{ heldSince: number }>(await ask(env, HOLD, ids.one))));
    expect(new Set(held.map((one) => one.heldSince)).size).toBe(1);
    const released = await Promise.all(Array.from({ length: 4 }, async () => okOf<{ released: boolean }>(await ask(env, RELEASE, ids.one))));
    expect(released.filter((one) => one.released)).toHaveLength(1);
    expect((await logged()).map((one) => one.action)).toStrictEqual([...Array<string>(4).fill('copy-erase'), ...Array<string>(4).fill('copy-keep'), ...Array<string>(4).fill('device-unlink'), ...Array<string>(4).fill('sync-hold'), ...Array<string>(4).fill('sync-release')]);
    expect(await insideOf(storeOf(ids.one))).toStrictEqual({ ledger: 1, groups: 1, devices: 0, erasure: [] });
  });
});

test('画面の窓口に見える型：相手の入れ物に届く、管理の道の答え（断りは、型に出ない）', () => {
  const client = hc<Api>('http://localhost');
  type Json<T extends (...args: never[]) => unknown> = InferResponseType<T>;
  const sync = client.api.admin.sync;
  expectTypeOf<Json<typeof sync.devices.$post>>().toEqualTypeOf<{
    listing: { readonly devices: readonly { readonly device: string; readonly linkedAt: number; readonly traits?: DeviceTraits }[]; readonly limit: number; readonly erasing: { readonly requestedAt: number; readonly dueAt: number } | null; readonly heldSince: number | null } | null;
  }>();
  expectTypeOf<Json<typeof sync.devices.unlink.$post>>().toEqualTypeOf<{ unlinked: boolean }>();
  expectTypeOf<Json<typeof sync.copy.erase.$post>>().toEqualTypeOf<{ erasing: { readonly requestedAt: number; readonly dueAt: number } | null }>();
  expectTypeOf<Json<typeof sync.copy.keep.$post>>().toEqualTypeOf<{ kept: boolean }>();
  expectTypeOf<Json<typeof sync.hold.$post>>().toEqualTypeOf<{ heldSince: number | null }>();
  expectTypeOf<Json<typeof sync.release.$post>>().toEqualTypeOf<{ released: boolean }>();
});
