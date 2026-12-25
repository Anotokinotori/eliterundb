import { API_FEATURES, readReply } from '@eliterundb/api-contract';
import { edit, FIRST_TIMES_ID, newMemoryDevice, outgoing, SYNC_KINDS } from '@eliterundb/sync';
import { createExecutionContext } from 'cloudflare:test';
import { env as workerEnv } from 'cloudflare:workers';
import { hc, type InferResponseType } from 'hono/client';
import { afterEach, beforeAll, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { cancellingHalted, WITHDRAW_WAIT_MS } from './account/withdrawal.ts';
import { api, type Bindings } from './api.ts';
import { QUIET_WATCH } from './catalog/fake-source.ts';
import { entryOf } from './entry.ts';
import { RUNNING, stopsBy } from './fake-stops.ts';
import { haltedAs } from './halt.ts';
import { API_HEADERS } from './headers.ts';
import entrypoint from './index.ts';
import { checkedLogin, FAKE_PASSKEYS } from './login/fake-admin.ts';
import { type FakeDiscord, fakeDiscord } from './login/fake-discord.ts';
import { CLEARED_COOKIE, SESSION_COOKIE, startSession } from './login/session.ts';
import { runScheduled } from './scheduled.ts';
import { shared, type SharedDb } from './shared/db.ts';

// 退会の道（DK-0082）を、Worker の入口（index.ts）から呼ぶ。本人の、予約を置く・取り消す道と、管理者の、一覧と取り消し。
// 共有のデータも、利用者ごとの入れ物も、試験の実行環境の、本物（手元の入れ物）。Discord には、つながない（作り物が答える）。
// 時計は、動かさない（期限の先は、時刻で動く処理に、先の時刻を渡して試す）。秘密の値は、どれも、試験のための作り物。

const db: SharedDb = workerEnv.DB;
const EPOCH = '2026-01-01';
const HERE = 'http://localhost';
const OWN = { origin: HERE, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
const NAVIGATION = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
const ADMIN_ID = '900000000000000001';
const MEMBER_ID = '900000000000000002';
const KEY = 'entrance-key-for-the-tests';
const APP = { clientId: '100000000000082004', clientSecret: 'sample-app-secret-for-tests-82e4' };
const REQUEST = '/api/withdrawal/request';
const CANCEL = '/api/withdrawal/cancel';
const LIST = '/api/admin/withdrawals';
const ADMIN_CANCEL = '/api/admin/withdrawals/cancel';
/** D1 を、何度も読み書きする試験の、待ち時間の上限。 */
const D1_HEAVY_MS = 30_000;

type Point = { indexes: string[]; blobs: string[]; doubles: number[] };
let run = 0;
let ids = { admin: '', member: '', pending: '' };
let discord: FakeDiscord;

/** 数えた点を、書き留める。設定は、試験のための作り物。 */
function watching(rest: Bindings = {}) {
  const points: Point[] = [];
  const env = {
    DB: db,
    USER: workerEnv.USER,
    CUTS: workerEnv.CUTS,
    BACKUPS: workerEnv.BACKUPS,
    ...QUIET_WATCH,
    SESSION_EPOCH: EPOCH,
    ADMIN_DISCORD_ID: ADMIN_ID,
    ADMIN_PASSKEYS: FAKE_PASSKEYS,
    GATE_KEY: KEY,
    DISCORD_CLIENT_ID: APP.clientId,
    DISCORD_CLIENT_SECRET: APP.clientSecret,
    USAGE: { writeDataPoint: (point) => void points.push(structuredClone(point)) },
    ...rest,
  } satisfies Bindings as Bindings;
  return { env, points };
}

const cookieOf = (token: string) => ({ cookie: `${SESSION_COOKIE}=${token}` });
/** Worker の入口（index.ts）を呼ぶ。 */
const call = (path: string, env: Bindings, init: RequestInit = {}) => entrypoint.fetch(new Request(`${HERE}${path}`, init) as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
const get = (path: string, env: Bindings, token: string | null) => call(path, env, token === null ? {} : { headers: cookieOf(token) });
const post = (path: string, env: Bindings, token: string | null, body?: unknown) => call(path, env, { method: 'POST', headers: token === null ? OWN : { ...OWN, ...cookieOf(token) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const login = (id: string) => startSession(db, id, EPOCH, Date.now());
const adminToken = async () => (await checkedLogin(db, { account: ids.admin, discordId: ADMIN_ID, epoch: EPOCH, now: Date.now() })).token;

const withdrawals = async () => (await db.prepare(`SELECT account_id FROM withdrawals ORDER BY account_id`).all<{ account_id: string }>()).results.map((row) => row.account_id);
const accounts = async () => (await db.prepare(`SELECT id, discord_id, admitted_at FROM accounts ORDER BY created_at, id`).all<{ id: string; discord_id: string; admitted_at: number | null }>()).results;
const sessions = async () => (await db.prepare(`SELECT account_id FROM sessions ORDER BY account_id`).all<{ account_id: string }>()).results.map((row) => row.account_id);
const logged = async () => (await db.prepare(`SELECT actor, action, account_id FROM admin_log ORDER BY id`).all<{ actor: string; action: string; account_id: string }>()).results;
const json = async (res: Response) => {
  expect(res.status).toBe(200);
  return res.json();
};

/** 端末 `device-1` の、変更を1つ持った、同期の要求。 */
const synced = (env: Bindings, token: string) => post('/api/sync', env, token, outgoing(SYNC_KINDS, edit(SYNC_KINDS, newMemoryDevice('device-1'), 'firstTimes', FIRST_TIMES_ID, { marks: ['a'] })).request);

/** Discord で、ログインし直す（鍵が無ければ、鍵なし）。返すのは、ログインの合言葉（受け付けられなければ、null）と、結果の名前。 */
async function throughDiscord(env: Bindings, user: unknown, key?: string): Promise<{ token: string | null; to: string }> {
  const started = await post('/api/login/discord', env, null, key === undefined ? {} : { key });
  const { url } = (await json(started)) as { url: string };
  const back = new URL(discord.approve(url, user));
  const res = await call(`${back.pathname}${back.search}`, env, { headers: { ...NAVIGATION, cookie: (started.headers.get('set-cookie') ?? '').split(';')[0] ?? '' }, redirect: 'manual' });
  const mine = res.headers.getSetCookie().find((cookie) => cookie.startsWith(`${SESSION_COOKIE}=`));
  return { token: mine?.split(';')[0]?.slice(SESSION_COOKIE.length + 1) ?? null, to: res.headers.get('location') ?? '' };
}

beforeAll(async () => {
  await shared.check({ DB: db });
});

beforeEach(async () => {
  run += 1;
  for (const table of ['accounts', 'invitations', 'suspensions', 'admin_log']) await db.prepare(`DELETE FROM ${table}`).run();
  ids = { admin: `acc-withdrawal-${run}-admin`, member: `acc-withdrawal-${run}-member`, pending: `acc-withdrawal-${run}-pending` };
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, ?, 1, NULL), (?, ?, 2, 2), (?, '900000000000000003', 3, NULL)`).bind(ids.admin, ADMIN_ID, ids.member, MEMBER_ID, ids.pending).run();
  discord = fakeDiscord(APP);
  // この試験から出る要求は、どれも、作り物の Discord に届く（ほかのアドレスへの要求は、作り物が、投げる）。
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => discord.fetch(input as RequestInfo | URL, init));
});

afterEach(() => {
  vi.restoreAllMocks();
});

test('機能の名前に、withdrawal がある', () => {
  expect(API_FEATURES).toContain('withdrawal');
});

describe('退会を選んでから、消えるまで', () => {
  test('予約を置く：7日あとの予約を返し、その人のログインを、全部切って、クッキーを消す。前のログインでは、もう通らない', async () => {
    const [token, other] = [await login(ids.member), await login(ids.member)];
    const admin = await login(ids.admin);
    const { env, points } = watching();
    const before = Date.now();
    const res = await post(REQUEST, env, token);
    expect(res.headers.getSetCookie()).toStrictEqual([CLEARED_COOKIE]);
    for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), header).toBe(value);
    const { withdrawing } = (await json(res)) as { withdrawing: { requestedAt: number; dueAt: number } };
    expect(withdrawing.requestedAt).toBeGreaterThanOrEqual(before);
    expect(withdrawing).toStrictEqual({ requestedAt: withdrawing.requestedAt, dueAt: withdrawing.requestedAt + WITHDRAW_WAIT_MS });
    expect(points).toStrictEqual([{ indexes: ['withdrawal'], blobs: ['ok', '200'], doubles: [expect.any(Number)] }]);
    expect(await withdrawals()).toStrictEqual([ids.member]);
    expect(await sessions()).toStrictEqual([ids.admin]);
    for (const old of [token, other]) expect((await get('/api/session', env, old)).status).toBe(401);
    expect((await get('/api/session', env, admin)).status).toBe(200);
    // 管理者の操作では、ないので、履歴には、入らない。
    expect(await logged()).toStrictEqual([]);
  });

  test('取り消す：Discord でログインし直して（鍵は、要らない）、今の予約が見え、取り消すと、前のとおりに通る。サーバーの写しも、つないだ端末も、そのまま', async () => {
    const { env } = watching();
    const token = await login(ids.member);
    await json(await post('/api/sync/devices/link', env, token, { device: 'device-1' }));
    await json(await synced(env, token));
    const { withdrawing } = (await json(await post(REQUEST, env, token))) as { withdrawing: unknown };

    const { token: again } = await throughDiscord(env, { id: MEMBER_ID, username: 'runner', discriminator: '0' });
    if (again === null) throw new Error('not signed in');
    expect(await json(await get('/api/session', env, again))).toStrictEqual({ id: ids.member, admitted: true, suspended: false, withdrawing, name: null, admin: false });
    const refused = await synced(env, again);
    expect(refused.status).toBe(403);
    expect(await readReply(refused)).toStrictEqual({ type: 'refused', code: 'withdrawing' });

    expect(await json(await post(CANCEL, env, again))).toStrictEqual({ cancelled: true });
    expect(await json(await get('/api/session', env, again))).toStrictEqual({ id: ids.member, admitted: true, suspended: false, withdrawing: null, name: null, admin: false });
    expect(await json(await get('/api/sync/devices', env, again))).toMatchObject({ devices: [{ device: 'device-1' }], erasing: null });
    await json(await synced(env, again));
    // 2回めは、もう無い。期限が過ぎても、消えない。
    expect(await json(await post(CANCEL, env, again))).toStrictEqual({ cancelled: false });
    await runScheduled(env, Date.now() + 2 * WITHDRAW_WAIT_MS);
    expect((await accounts()).map((row) => row.id)).toContain(ids.member);
  });

  test('期限が来る：アカウントも、入れ物の中身も消え、前のログインは通らない。同じ Discord の人が戻ると、新しいアカウント（入室は、はじめから）', async () => {
    const { env } = watching();
    const token = await login(ids.member);
    await json(await post('/api/sync/devices/link', env, token, { device: 'device-1' }));
    await json(await synced(env, token));
    await json(await post(REQUEST, env, token));
    const during = await login(ids.member);
    await runScheduled(env, Date.now() + WITHDRAW_WAIT_MS - 60_000);
    expect((await accounts()).map((row) => row.id)).toContain(ids.member);
    await runScheduled(env, Date.now() + WITHDRAW_WAIT_MS + 60_000);
    expect((await accounts()).map((row) => row.id)).toStrictEqual([ids.admin, ids.pending]);
    expect(await withdrawals()).toStrictEqual([]);
    expect((await get('/api/session', env, during)).status).toBe(401);
    expect((await workerEnv.USER.get(workerEnv.USER.idFromName(ids.member)).listDevices(RUNNING)).devices).toStrictEqual([]);

    // 鍵が無ければ、入れない（知らない人と、同じ）。鍵があれば、申請から。
    const user = { id: MEMBER_ID, username: 'runner', discriminator: '0' };
    expect((await throughDiscord(env, user)).token).toBeNull();
    const { token: again } = await throughDiscord(env, user, KEY);
    if (again === null) throw new Error('not signed in');
    const session = (await json(await get('/api/session', env, again))) as { id: string };
    expect(session).toStrictEqual({ id: expect.any(String), admitted: false, suspended: false, withdrawing: null, name: null, admin: false });
    expect(session.id).not.toBe(ids.member);
  });

  test('もう予約があるときに、もう1度選んでも、期限は、延びない', async () => {
    const { env } = watching();
    const first = await json(await post(REQUEST, env, await login(ids.member)));
    await db.prepare(`UPDATE withdrawals SET requested_at = requested_at - 1000, due_at = due_at - 1000`).run();
    const second = (await json(await post(REQUEST, env, await login(ids.member)))) as { withdrawing: { dueAt: number } };
    expect(second.withdrawing.dueAt).toBe((first as typeof second).withdrawing.dueAt - 1000);
  });
});

describe('だれが、選べるか', () => {
  test('ログインしていれば、入室の前の人・許可を取り消された人・利用を止められている人・管理者も、予約を置けて、取り消せる', async () => {
    const { env } = watching();
    await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES (?, 1, NULL)`).bind(MEMBER_ID).run();
    for (const id of [ids.pending, ids.member, ids.admin]) {
      expect(await json(await post(REQUEST, env, await login(id))), id).toMatchObject({ withdrawing: { dueAt: expect.any(Number) } });
      expect(await withdrawals(), id).toStrictEqual([id]);
      expect(await json(await post(CANCEL, env, await login(id))), id).toStrictEqual({ cancelled: true });
    }
  });

  test('利用を止められている人が、退会しても、止めは、残る（消えたあと、鍵を持って戻っても、アカウントを作れない）', async () => {
    const { env } = watching();
    await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES (?, 1, NULL)`).bind(MEMBER_ID).run();
    await json(await post(REQUEST, env, await login(ids.member)));
    await runScheduled(env, Date.now() + WITHDRAW_WAIT_MS + 60_000);
    expect((await accounts()).map((row) => row.id)).not.toContain(ids.member);
    const back = await throughDiscord(env, { id: MEMBER_ID, username: 'runner', discriminator: '0' }, KEY);
    expect(back.token).toBeNull();
    expect(back.to).toContain('suspended');
    expect((await accounts()).map((row) => row.discord_id)).not.toContain(MEMBER_ID);
    expect((await db.prepare(`SELECT discord_id FROM suspensions`).all()).results).toStrictEqual([{ discord_id: MEMBER_ID }]);
  });

  test('ログインしていなければ、signed-out。ほかの出どころから・送り元を言わない POST は、cross-origin。開いただけ（GET・HEAD）では、届かない。どれも、何も変えない', async () => {
    const { env } = watching();
    const token = await login(ids.member);
    for (const path of [REQUEST, CANCEL]) {
      const nobody = await post(path, env, null);
      expect([nobody.status, await nobody.json()], path).toStrictEqual([401, { error: 'signed-out' }]);
      for (const headers of [{ origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }, {}] as Record<string, string>[]) {
        const foreign = await call(path, env, { method: 'POST', headers: { ...cookieOf(token), ...headers } });
        expect([foreign.status, await foreign.json(), foreign.headers.getSetCookie()], path).toStrictEqual([403, { error: 'cross-origin' }, []]);
      }
      for (const method of ['GET', 'HEAD', 'PUT', 'DELETE']) expect((await call(path, env, { method, headers: { ...OWN, ...cookieOf(token) } })).status, `${method} ${path}`).toBe(404);
    }
    expect(await withdrawals()).toStrictEqual([]);
    expect(await sessions()).toStrictEqual([ids.member]);
  });

  test('本文に、ほかの人の番号を書いても、予約が付くのは、ログインしている本人だけ（本文は、読まない）', async () => {
    const { env } = watching();
    await json(await post(REQUEST, env, await login(ids.pending), { accountId: ids.member, id: ids.member }));
    expect(await withdrawals()).toStrictEqual([ids.pending]);
    expect(await json(await post(CANCEL, env, await login(ids.member), { accountId: ids.pending }))).toStrictEqual({ cancelled: false });
    expect(await withdrawals()).toStrictEqual([ids.pending]);
  });
});

test('予約があるあいだ、中の道（reader・member）は、どれも withdrawing（本文を読まない・入れ物を引かない）。ログインの今・ログアウト・取り消す道と、管理の道は、開いている', async () => {
  const asked: string[] = [];
  const USER = {
    idFromName: (name: string) => {
      asked.push(name);
      return workerEnv.USER.idFromName(name);
    },
    get: (id: DurableObjectId) => workerEnv.USER.get(id),
  } as unknown as NonNullable<Bindings['USER']>;
  const { env } = watching({ USER });
  await json(await post(REQUEST, env, await login(ids.member)));
  const token = await login(ids.member);
  let seen = 0;
  for (const route of api.routes) {
    const found = entryOf(route.handler);
    if (found === undefined || (found.who !== 'reader' && found.who !== 'member')) continue;
    const headers = { ...OWN, ...cookieOf(token) };
    const request = new Request(`${HERE}${route.path}`, route.method === 'GET' ? { headers } : { method: route.method, headers, body: '{}' });
    const res = await entrypoint.fetch(request as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
    const name = `${route.method} ${route.path}`;
    expect([res.status, await res.json()], name).toStrictEqual([403, { error: 'withdrawing' }]);
    expect(request.bodyUsed, name).toBe(false);
    expect(asked, name).toStrictEqual([]);
    seen++;
  }
  expect(seen).toBeGreaterThan(0);
  expect((await get('/api/session', env, token)).status).toBe(200);
  expect((await post('/api/session/sign-out', env, token)).status).toBe(200);
  // 管理者は、自分の予約があっても、管理の操作ができる（自分の予約も、取り消せる）。
  await json(await post(REQUEST, env, await login(ids.admin)));
  const admin = await adminToken();
  expect(await json(await post(ADMIN_CANCEL, env, admin, { accountId: ids.admin }))).toStrictEqual({ cancelled: true });
}, D1_HEAVY_MS);

describe('止める切り替え（DK-0065）', () => {
  test('サイト・全部・読めない値では、予約も、取り消しも、maintenance。この機能では、feature-stopped（どれも、何も変えない）。ほかの機能・later では、通る', async () => {
    await json(await post(REQUEST, watching().env, await login(ids.pending)));
    for (const [HALT, error] of [
      ['all', 'maintenance'],
      ['site', 'maintenance'],
      ['nope', 'maintenance'],
      ['withdrawal', 'feature-stopped'],
    ] as const) {
      for (const [path, id] of [
        [REQUEST, ids.member],
        [CANCEL, ids.pending],
      ] as const) {
        const res = await post(path, watching({ HALT }).env, await login(id));
        expect([res.status, await res.json()], `${HALT} ${path}`).toStrictEqual([503, { error }]);
      }
      expect(await withdrawals(), HALT).toStrictEqual([ids.pending]);
    }
    for (const HALT of ['later', 'admin', 'sync', 'login', 'session']) expect(await json(await post(CANCEL, watching({ HALT }).env, await login(ids.member))), HALT).toStrictEqual({ cancelled: false });
  });

  test('消さずにずらす値（cancellingHalted）は、本人が取り消すのに通る道の、どれかが断る値と、同じ', () => {
    // 取り消すまでに通る道（ログインは、切ってあるので、ログインし直す道も）。
    const needed = ['POST /api/withdrawal/cancel', 'POST /api/login/discord', 'GET /api/login/discord/callback', 'GET /api/session'];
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
        expect(cancellingHalted(stops), `${String(HALT)} + ${String(name)}`).toBe(halted);
        seen.push(halted);
      }
    }
    // 見方が、空振りしていない（止まる値も、止まらない値も、ある）。
    expect(new Set(seen).size).toBe(2);
  });
});

test('予約を置けなかったとき（共有のデータの取引が、落ちた）は、failed。クッキーは、消さない。ログインも、切れていない', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const token = await login(ids.member);
  const DB: SharedDb = { prepare: (sql) => db.prepare(sql), batch: () => Promise.reject(new Error('secret-9f3c')) };
  const res = await post(REQUEST, watching({ DB }).env, token);
  expect([res.status, await res.text(), res.headers.getSetCookie()]).toStrictEqual([500, '{"error":"failed"}', []]);
  expect((await get('/api/session', watching().env, token)).status).toBe(200);
});

describe('管理者の道', () => {
  test('一覧に、予約中の人が出る。取り消すと、一覧から消えて、履歴に1行。本人は、ログインし直すと、前のとおりに通る', async () => {
    const { env, points } = watching();
    const { withdrawing } = (await json(await post(REQUEST, env, await login(ids.member)))) as { withdrawing: { requestedAt: number; dueAt: number } };
    const admin = await adminToken();
    expect(await json(await get(LIST, env, admin))).toStrictEqual({ withdrawals: [{ accountId: ids.member, discordId: MEMBER_ID, detached: false, ...withdrawing, erasing: false }], total: 1 });
    expect(await json(await post(ADMIN_CANCEL, env, admin, { accountId: ids.member }))).toStrictEqual({ cancelled: true });
    expect(await json(await post(ADMIN_CANCEL, env, admin, { accountId: ids.member }))).toStrictEqual({ cancelled: false });
    expect(await json(await get(LIST, env, admin))).toStrictEqual({ withdrawals: [], total: 0 });
    expect(await logged()).toStrictEqual([{ actor: ids.admin, action: 'withdrawal-cancel', account_id: ids.member }]);
    expect((await get('/api/sync/devices', env, await login(ids.member))).status).toBe(200);
    expect(points.filter((point) => point.indexes[0] === 'admin').map((point) => point.blobs)).toStrictEqual(Array.from({ length: 4 }, () => ['ok', '200']));
  });

  test('サイトを止めているあいだも、取り消せる。本文の形が合わなければ、bad-request', async () => {
    await json(await post(REQUEST, watching().env, await login(ids.member)));
    const admin = await adminToken();
    const { env } = watching({ HALT: 'site' });
    for (const body of [{}, { accountId: 1 }, { accountId: '' }, 'nope']) expect((await post(ADMIN_CANCEL, env, admin, body)).status, JSON.stringify(body)).toBe(400);
    expect(await withdrawals()).toStrictEqual([ids.member]);
    expect(await json(await post(ADMIN_CANCEL, env, admin, { accountId: ids.member }))).toStrictEqual({ cancelled: true });
  });
});

test('画面の窓口に見える型：予約を置くと、選んだ時刻と、消す時刻。取り消しは、取り消したか。管理者の一覧は、予約の並び', () => {
  const client = hc<typeof api>(HERE);
  expectTypeOf<InferResponseType<typeof client.api.withdrawal.request.$post>>().toEqualTypeOf<{ withdrawing: { readonly requestedAt: number; readonly dueAt: number } }>();
  expectTypeOf<InferResponseType<typeof client.api.withdrawal.cancel.$post>>().toEqualTypeOf<{ cancelled: boolean }>();
  expectTypeOf<InferResponseType<typeof client.api.admin.withdrawals.$get>['withdrawals'][number]>().toEqualTypeOf<{ readonly accountId: string; readonly discordId: string | null; readonly detached: boolean; readonly requestedAt: number; readonly dueAt: number; readonly erasing: boolean }>();
});
