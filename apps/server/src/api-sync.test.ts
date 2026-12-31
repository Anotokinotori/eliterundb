import { ACCOUNT_HEADER, readReply, REFUSALS } from '@eliterundb/api-contract';
import { edit, FIRST_TIMES_ID, incoming, type MemoryDevice, newDeviceMeta, newMemoryDevice, outgoing, requestOf, SYNC_KINDS, SYNC_LIMITS, type SyncRequest, syncRequestSchema, type SyncResponse, syncResponseSchema } from '@eliterundb/sync';
import { createExecutionContext, runInDurableObject } from 'cloudflare:test';
import { env as workerEnv } from 'cloudflare:workers';
import { hc, type InferRequestType, type InferResponseType } from 'hono/client';
import { afterEach, beforeAll, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { type Api, api, type Bindings, SYNC_BODY_BYTES } from './api.ts';
import { entryOf } from './entry.ts';
import { RUNNING } from './fake-stops.ts';
import { API_HEADERS } from './headers.ts';
import entrypoint from './index.ts';
import { SESSION_COOKIE, startSession } from './login/session.ts';
import { shared, type SharedDb } from './shared/db.ts';
import type { UserStores } from './user/stores.ts';
import { SYNC_QUOTA } from './user/sync-store.ts';

// 同期の受け口（POST /api/sync。DK-0076）を、Worker の入口（index.ts）から呼ぶ。
// 利用者ごとの入れ物は、試験の実行環境の、本物の Durable Object。共有のデータは、試験の実行環境の D1（手元の入れ物）。
// 端末の側は、メモリの中の模型（@eliterundb/sync の memory.ts）。種類の表は、本物（`SYNC_KINDS`）。

const db: SharedDb = workerEnv.DB;
const EPOCH = '2026-01-01';
const HERE = 'http://localhost';
const OWN = { origin: HERE, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
const FOREIGN = { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' };

type Point = { indexes: string[]; blobs: string[]; doubles: number[] };

/** 入れ物の束を包んで、引かれた名前と、渡された本文の長さを、書き留める。 */
function watching(rest: Bindings = {}) {
  const points: Point[] = [];
  const asked: string[] = [];
  const handed: number[] = [];
  const sent: string[] = [];
  const DB: SharedDb = {
    prepare: (sql) => {
      sent.push(sql);
      return db.prepare(sql);
    },
    batch: (statements) => db.batch(statements),
  };
  const USER: UserStores = {
    idFromName: (name) => {
      asked.push(name);
      return workerEnv.USER.idFromName(name);
    },
    get: (id) => {
      const stub = workerEnv.USER.get(id);
      return {
        sync: (body, seen) => {
          handed.push(body.byteLength);
          return stub.sync(body, seen);
        },
        linkDevice: (device, seen, traits) => stub.linkDevice(device, seen, traits),
        unlinkDevice: (device, seen) => stub.unlinkDevice(device, seen),
        listDevices: (seen) => stub.listDevices(seen),
        eraseCopy: (seen) => stub.eraseCopy(seen),
        keepCopy: (seen) => stub.keepCopy(seen),
        holdSync: (seen) => stub.holdSync(seen),
        releaseSync: (seen) => stub.releaseSync(seen),
        copyState: (seen) => stub.copyState(seen),
        rewindCopy: (target, floor, seen) => stub.rewindCopy(target, floor, seen),
        wipe: () => stub.wipe(),
      };
    },
  };
  const env = { DB, SESSION_EPOCH: EPOCH, USER, CUTS: workerEnv.CUTS, USAGE: { writeDataPoint: (point) => void points.push(structuredClone(point)) }, ...rest } satisfies Bindings as Bindings;
  return { points, asked, handed, sent, env };
}

/** Worker の入口（index.ts）を呼ぶ。 */
const call = (env: Bindings, init: RequestInit = {}, path = '/api/sync') => entrypoint.fetch(new Request(`${HERE}${path}`, init) as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
const cookieOf = (token: string) => ({ cookie: `${SESSION_COOKIE}=${token}` });
/** 同期の受け口に、本文を送る。`body` が文字でなければ、JSON にする。 */
const post = (env: Bindings, token: string | null, body: unknown, headers: Record<string, string> = OWN) =>
  call(env, { method: 'POST', headers: token === null ? headers : { ...headers, ...cookieOf(token) }, body: typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body) });

/** ここの試験が使う、端末の保存の名前。 */
const DEVICES = ['device-1', 'device-2', 'device-a', 'device-b'] as const;

/** 何も送らない要求（受け取りに行くだけ）。 */
const pull = (device = 'device-1'): SyncRequest => requestOf(newDeviceMeta(device));

/** 答えを、同期の答えとして読む（形に合わなければ、投げる）。 */
async function answerOf(res: Response): Promise<SyncResponse> {
  expect(res.status).toBe(200);
  return syncResponseSchema.parse(await res.json());
}

/** 模型の端末で、1往復する（要求を作る → 受け口 → 答えを当てる）。 */
async function exchange(env: Bindings, token: string, device: MemoryDevice): Promise<{ device: MemoryDevice; response: SyncResponse }> {
  const out = outgoing(SYNC_KINDS, device);
  const response = await answerOf(await post(env, token, out.request));
  return { device: incoming(SYNC_KINDS, out.device, out.request, response), response };
}

const firstTimes = (...marks: string[]) => ({ marks });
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
  ids.one = `acc-sync-${run}-one`;
  ids.two = `acc-sync-${run}-two`;
  ids.pending = `acc-sync-${run}-pending`;
  ids.suspended = `acc-sync-${run}-suspended`;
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
  // 受け口は、つないだ端末の要求だけを受ける（DK-0077。確かめは、api-devices.test.ts）。ここの試験が使う端末を、先に、つないでおく。
  for (const id of [ids.one, ids.two]) {
    const stub = workerEnv.USER.get(workerEnv.USER.idFromName(id));
    for (const device of DEVICES) expect(await stub.linkDevice(device, RUNNING)).toBe('linked');
  }
  // この試験から、外へ、要求を出さない。
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.reject(new Error('the tests do not reach the network')));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('名乗り', () => {
  test('機能は sync、相手は member。止めていても答える・あとでよい・ほかのサイトから移ってくる、とは名乗らない', () => {
    const route = api.routes.find((r) => r.method === 'POST' && r.path === '/api/sync');
    expect(entryOf(route?.handler)).toStrictEqual({ feature: 'sync', who: 'member' });
  });

  test('本文の上限は、入れ物が受ける1件の上限の、2 倍', () => {
    expect(SYNC_BODY_BYTES).toBe(2 * SYNC_QUOTA.itemBytes);
  });
});

describe('同期の要求を、その人の入れ物へ渡す', () => {
  test('受け取りに行くだけの要求に、同期の答え（JSON）。決めたヘッダーが付く。数えるのは、sync・ok・200 の1点', async () => {
    const { env, points, asked, handed } = watching();
    const request = pull();
    const res = await post(env, tokens.one, request);
    expect(res.headers.get('content-type')).toBe('application/json');
    for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), header).toBe(value);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const answer = await answerOf(res);
    expect(answer).toMatchObject({ status: 'ok', cursor: 0, more: false, results: [], rows: [] });
    // 入れ物は、アカウントの番号で引く。本文は、送られたままのバイトで渡る。
    expect(asked).toStrictEqual([ids.one]);
    expect(handed).toStrictEqual([new TextEncoder().encode(JSON.stringify(request)).byteLength]);
    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({ indexes: ['sync'], blobs: ['ok', '200'] });
  });

  test('画面の読み方（readReply）では、ok と、同期の答え', async () => {
    const reply = await readReply(await post(watching().env, tokens.one, pull()));
    if (reply.type !== 'ok') throw new Error(`unexpected: ${reply.type}`);
    expect(syncResponseSchema.safeParse(reply.body).success).toBe(true);
  });

  test('1台が書いたものが、同じ人の、もう1台に届く（本物の種類の表）。ほかの人の入れ物には、入らない', async () => {
    const { env } = watching();
    let first = edit(SYNC_KINDS, newMemoryDevice('device-a'), 'firstTimes', FIRST_TIMES_ID, firstTimes('tour.done'));
    const sent = await exchange(env, tokens.one, first);
    first = sent.device;
    expect(sent.response).toMatchObject({ status: 'ok', results: [{ outcome: 'applied' }] });
    // 同じ人の、別の端末（別のログイン）。
    const again = await startSession(db, ids.one, EPOCH, Date.now());
    const second = (await exchange(env, again, newMemoryDevice('device-b'))).device;
    expect(marksOf(second)).toStrictEqual(firstTimes('tour.done'));
    // ほかの人。同じ端末の保存の名前を、送ってきても、その人の入れ物にしか、届かない。
    const other = await exchange(env, tokens.two, newMemoryDevice('device-b'));
    expect(other.response).toMatchObject({ status: 'ok', rows: [] });
    expect(marksOf(other.device)).toBeUndefined();
    // 2人の入れ物の世代は、別。
    if (sent.response.status !== 'ok' || other.response.status !== 'ok') throw new Error('unexpected');
    expect(other.response.epoch).not.toBe(sent.response.epoch);
  });

  test('届かなかった返事のあとの送り直しは、2回は入らない（同じ送りとして、答える）', async () => {
    const { env } = watching();
    const out = outgoing(SYNC_KINDS, edit(SYNC_KINDS, newMemoryDevice('device-a'), 'firstTimes', FIRST_TIMES_ID, firstTimes('tour.done')));
    const first = await answerOf(await post(env, tokens.one, out.request));
    const second = await answerOf(await post(env, tokens.one, out.request));
    expect(first).toMatchObject({ status: 'ok', cursor: 1, results: [{ outcome: 'applied' }] });
    expect(second).toMatchObject({ status: 'ok', cursor: 1, results: [{ outcome: 'duplicate' }] });
  });

  test('形の版が違う要求には、入れ物の答え（reload）を、そのまま返す', async () => {
    const res = await post(watching().env, tokens.one, { ...pull(), format: 0 });
    expect(await answerOf(res)).toStrictEqual({ status: 'reload' });
  });

  test('本文の中に、ほかの人の番号らしい値があっても、入れ物は、ログインしたアカウントのもの（知らない欄のある要求は、形に合わない）', async () => {
    const { env, asked } = watching();
    const res = await post(env, tokens.one, { ...pull(), account: ids.two, user: ids.two });
    expect(res.status).toBe(400);
    expect(asked).toStrictEqual([ids.one]);
  });
});

describe('読めない・形に合わない・大きすぎる本文', () => {
  test('入れ物が、形に合わない、と答えた要求は、400 と bad-request（訳も、本文の値も、答えに出さない）。入れ物には、何も入らない', async () => {
    const { env, points } = watching();
    const bodies: unknown[] = [
      { nope: 'ここの文字は、答えに出ない' },
      '{"format":',
      '',
      'null',
      '"文字"',
      '[]',
      // 変更の数が、多すぎる。
      { ...pull(), batch: 1, changes: Array.from({ length: SYNC_LIMITS.requestChanges + 1 }, (_, i) => ({ op: 'delete', kind: 'run', id: `r-${i}`, base: 0, own: {} })) },
      // 入れ子が、深すぎる。
      `{"format":${'['.repeat(40)}${']'.repeat(40)}}`,
      // 壊れた UTF-8。
      new Uint8Array([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d]),
    ];
    for (const [index, body] of bodies.entries()) {
      const res = await post(env, tokens.one, body);
      const name = `本文 ${index}`;
      expect(res.status, name).toBe(REFUSALS['bad-request']);
      expect(await res.text(), name).toBe('{"error":"bad-request"}');
    }
    expect(points.map((p) => p.blobs.join(' '))).toStrictEqual(bodies.map(() => 'refused 400'));
    // 入れ物は、まだ、1件も持っていない（世代の名前だけが、決まっている）。
    expect(await answerOf(await post(env, tokens.one, pull()))).toMatchObject({ status: 'ok', cursor: 0, rows: [] });
  });

  test('JSON と名乗らない本文は、入れ物を引かずに bad-request', async () => {
    const { env, asked } = watching();
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'application/jsonx']) {
      const res = await post(env, tokens.one, pull(), { ...OWN, 'content-type': type });
      expect(res.status, type).toBe(400);
      expect(await res.json(), type).toStrictEqual({ error: 'bad-request' });
    }
    expect(asked).toStrictEqual([]);
  });

  test('上限ちょうどの本文は、入れ物へ渡る。1 バイト多いと、入れ物を引かずに、413 と too-large', async () => {
    const { env, asked, handed } = watching();
    const pad = (size: number) => {
      const head = `{"pad":"`;
      const tail = `"}`;
      return `${head}${'x'.repeat(size - head.length - tail.length)}${tail}`;
    };
    // 上限ちょうど：受け口は通り、入れ物が、形に合わない、と答える（bad-request）。
    const fits = await post(env, tokens.one, pad(SYNC_BODY_BYTES));
    expect(fits.status).toBe(400);
    expect(asked).toStrictEqual([ids.one]);
    expect(handed).toStrictEqual([SYNC_BODY_BYTES]);
    const over = await post(env, tokens.one, pad(SYNC_BODY_BYTES + 1));
    expect(over.status).toBe(REFUSALS['too-large']);
    expect(await over.json()).toStrictEqual({ error: 'too-large' });
    expect(asked).toStrictEqual([ids.one]);
  });

  test('1件の上限を越えた1件は、本文の上限までなら、入れ物に届いて、その1件として断られる（invalid・size）。ほかの1件は、そのあとも入る', async () => {
    const { env } = watching();
    // 形には合うが、中身の大きさ（JSON の文字の、UTF-8 のバイト数）が、1件の上限を越える1件（印を、たくさん持つ）。
    const marks = Array.from({ length: 17_000 }, (_, i) => `m${String(i).padStart(5, '0')}${'x'.repeat(58)}`);
    const value = { marks };
    expect(new TextEncoder().encode(JSON.stringify(value)).byteLength).toBeGreaterThan(SYNC_QUOTA.itemBytes);
    const out = outgoing(SYNC_KINDS, edit(SYNC_KINDS, newMemoryDevice('device-a'), 'firstTimes', FIRST_TIMES_ID, value));
    const sent = new TextEncoder().encode(JSON.stringify(out.request)).byteLength;
    expect(sent).toBeGreaterThan(SYNC_QUOTA.itemBytes);
    expect(sent).toBeLessThanOrEqual(SYNC_BODY_BYTES);
    const answer = await answerOf(await post(env, tokens.one, out.request));
    expect(answer).toMatchObject({ status: 'ok', cursor: 0, results: [{ kind: 'firstTimes', outcome: 'invalid', why: 'size' }] });
    // 同じ人の、ふつうの大きさの1件は、入る。
    const next = await exchange(env, tokens.one, edit(SYNC_KINDS, newMemoryDevice('device-b'), 'firstTimes', FIRST_TIMES_ID, firstTimes('tour.done')));
    expect(next.response).toMatchObject({ status: 'ok', cursor: 1, results: [{ outcome: 'applied' }] });
  });

  test('端末が送る、いちばん大きい要求（変更の上限ちょうどの1件と、いちばん長い外側）は、本文の上限に収まる。受け口を通り、入れ物が、その1件として断る。1 バイト多い変更は、端末が、送らない', async () => {
    const { env, handed } = watching();
    const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
    const made = (marks: string[]) => outgoing(SYNC_KINDS, edit(SYNC_KINDS, newMemoryDevice('device-a'), 'firstTimes', FIRST_TIMES_ID, { marks }));
    // 印を、たくさん持つ1件で、変更1つを、ちょうど `size` バイトにする（印は、64 字まで。最後の2つを、短くして合わせる）。
    const shell = bytes(made([]).request.changes[0]);
    const marksFor = (size: number): string[] => {
      const mark = (index: number, length: number) => `m${String(index).padStart(5, '0')}${'x'.repeat(length - 6)}`;
      // 印1つは、引用符とコンマを足して、長さ + 3 バイト（最初の1つは、コンマが無い）。
      const count = Math.ceil((size - shell + 1) / 67);
      const spare = shell + 67 * count - 1 - size;
      const last = Math.min(spare, 58);
      return Array.from({ length: count }, (_, index) => mark(index, index === count - 1 ? 64 - last : index === count - 2 ? 64 - (spare - last) : 64));
    };
    const out = made(marksFor(SYNC_LIMITS.changeBytes));
    expect(out.request.changes.map(bytes)).toStrictEqual([SYNC_LIMITS.changeBytes]);
    // 外側を、要求の形（syncRequestSchema）が通す、いちばん長いものにしても、収まる
    // （名前と世代は、64 字。世代は、1字が、JSON で 6 バイトになる字。番号は、いちばん大きい整数）。
    const longest = { ...out.request, device: `d${'-'.repeat(63)}`, epoch: '\u0000'.repeat(64), cursor: Number.MAX_SAFE_INTEGER, batch: Number.MAX_SAFE_INTEGER };
    expect(syncRequestSchema.safeParse(longest).success).toBe(true);
    expect(bytes(longest)).toBeGreaterThan(bytes(out.request));
    expect(bytes(longest)).toBeLessThanOrEqual(SYNC_BODY_BYTES);
    // 受け口は、要求ごとは、断らない。入れ物が、1件として断る（後ろの変更を、止めない）。
    const answer = await answerOf(await post(env, tokens.one, out.request));
    expect(answer).toMatchObject({ status: 'ok', results: [{ kind: 'firstTimes', outcome: 'invalid', why: 'size' }] });
    expect(handed).toStrictEqual([bytes(out.request)]);
    // 1 バイト多い変更は、送りに入らない（端末が、断られた1件として扱う）。
    const over = made(marksFor(SYNC_LIMITS.changeBytes + 1));
    expect(over.request.changes).toStrictEqual([]);
    expect(over.device.items.get(`firstTimes/${FIRST_TIMES_ID}`)).toMatchObject({ rejected: 'size' });
    expect(over.device.effects).toStrictEqual([{ type: 'notice', kind: 'firstTimes', id: FIRST_TIMES_ID, what: 'rejected' }]);
  });
});

describe('入口の確かめ（通すのは、関所の中に入った人だけ）', () => {
  test('ログインしていない：401 と signed-out。入室の前：403 と not-admitted。止められている：403 と suspended。どれも、入れ物を引かない・本文を読まない', async () => {
    const cases: readonly [string, string | null, number, string][] = [
      ['ログインしていない', null, 401, 'signed-out'],
      ['知らない合言葉', 'x'.repeat(43), 401, 'signed-out'],
      ['入室の前', tokens.pending, 403, 'not-admitted'],
      ['止められている', tokens.suspended, 403, 'suspended'],
    ];
    for (const [name, token, status, code] of cases) {
      const { env, asked, points } = watching();
      const request = new Request(`${HERE}/api/sync`, { method: 'POST', headers: token === null ? OWN : { ...OWN, ...cookieOf(token) }, body: JSON.stringify(pull()) });
      const res = await entrypoint.fetch(request as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
      expect(res.status, name).toBe(status);
      expect(await res.json(), name).toStrictEqual({ error: code });
      expect(asked, name).toStrictEqual([]);
      expect(request.bodyUsed, name).toBe(false);
      expect(points, name).toStrictEqual([{ indexes: ['sync'], blobs: ['refused', String(status)], doubles: [0] }]);
    }
  });

  test('ほかのアカウントのつもりで送った要求は、つないだ端末の名前でも、403 と other-account（入れ物を引かない・本文を読まない）。そのアカウントのつもりなら、通る', async () => {
    const { env, asked, handed } = watching();
    const change = outgoing(SYNC_KINDS, edit(SYNC_KINDS, newMemoryDevice('device-1'), 'firstTimes', FIRST_TIMES_ID, firstTimes('tour.done'))).request;
    const res = await post(env, tokens.two, change, { ...OWN, [ACCOUNT_HEADER]: ids.one });
    expect(res.status).toBe(403);
    expect(await readReply(res)).toStrictEqual({ type: 'refused', code: 'other-account' });
    expect((await post(env, tokens.two, '{', { ...OWN, [ACCOUNT_HEADER]: ids.one })).status).toBe(403);
    expect([asked, handed]).toStrictEqual([[], []]);
    expect((await answerOf(await post(env, tokens.two, pull(), { ...OWN, [ACCOUNT_HEADER]: ids.two }))).status).toBe('ok');
    expect(asked).toStrictEqual([ids.two]);
  });

  test('ほかの出どころから・送り元を言わない POST は、cross-origin（共有のデータを、読まない。入れ物を、引かない）', async () => {
    for (const headers of [FOREIGN, { 'content-type': 'application/json' }]) {
      const { env, asked, sent } = watching();
      const res = await post(env, tokens.one, pull(), headers);
      const name = JSON.stringify(headers);
      expect(res.status, name).toBe(403);
      expect(await res.json(), name).toStrictEqual({ error: 'cross-origin' });
      expect(sent, name).toStrictEqual([]);
      expect(asked, name).toStrictEqual([]);
    }
  });

  test('GET・HEAD は、受けない（not-found）', async () => {
    const { env, asked } = watching();
    for (const method of ['GET', 'HEAD']) {
      const res = await call(env, { method, headers: cookieOf(tokens.one) });
      expect(res.status, method).toBe(404);
    }
    expect(asked).toStrictEqual([]);
  });

  test('止める切り替え：サイトを止めているあいだ・全部を止めているあいだ・sync を止めているあいだは、断る（共有のデータも、入れ物も、使わない）。ほかの機能を止めても、止まらない', async () => {
    const cases: readonly [string, number, string | null][] = [
      ['site', 503, 'maintenance'],
      ['all', 503, 'maintenance'],
      ['sync', 503, 'feature-stopped'],
      ['nope', 503, 'maintenance'],
      // あとでよい道では、ない。
      ['later', 200, null],
      ['admin login session health', 200, null],
    ];
    for (const [halt, status, code] of cases) {
      const { env, asked, sent, points } = watching({ HALT: halt });
      const res = await post(env, tokens.one, pull());
      expect(res.status, halt).toBe(status);
      if (code === null) {
        expect(asked, halt).toStrictEqual([ids.one]);
        continue;
      }
      expect(await res.json(), halt).toStrictEqual({ error: code });
      expect(sent, halt).toStrictEqual([]);
      expect(asked, halt).toStrictEqual([]);
      expect(points, halt).toStrictEqual([{ indexes: ['sync'], blobs: ['halted', '503'], doubles: [0] }]);
    }
  });
});

describe('落ちたとき', () => {
  test('入れ物の束が無い（縛りが無い）：500 と failed（確かめられないときは、通さない）', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { env, points } = watching({ USER: undefined });
    const res = await post(env, tokens.one, pull());
    expect(res.status).toBe(500);
    expect(await res.json()).toStrictEqual({ error: 'failed' });
    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({ indexes: ['sync'], blobs: ['failed', '500'] });
  });

  test('入れ物が投げた（台帳が、形に合わない）：500 と failed。メッセージは、答えにも、手元の記録にも出さない。入れ物の中身は、変わらない', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { env, points } = watching();
    await answerOf(await post(env, tokens.one, pull()));
    const stub = workerEnv.USER.get(workerEnv.USER.idFromName(ids.one));
    const SECRET = 'ここの文字は、どこにも出ない';
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec('UPDATE sync_ledger SET body = ?', JSON.stringify({ broken: SECRET }));
    });
    const res = await post(env, tokens.one, pull());
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).toBe('{"error":"failed"}');
    for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), header).toBe(value);
    expect(points.at(-1)).toMatchObject({ indexes: ['sync'], blobs: ['failed', '500'] });
    // 手元の記録には、種類の名前と、位置だけ（DK-0064）。入れ物が、中の位置を出し、受け口が、呼んだ位置を出す。
    // 入れ物が、外へ投げるのは、決まった文の例外（もとのメッセージは、入れ物の外へ出ない。user/stores.test.ts）。
    expect(JSON.stringify(logged.mock.calls)).not.toContain(SECRET);
    expect(JSON.stringify(logged.mock.calls)).not.toContain('broken');
    expect(logged.mock.calls.map((call) => call.slice(0, 2))).toStrictEqual([
      ['user store failed', 'ZodError'],
      ['api failed', 'Error'],
    ]);
    expect(logged.mock.calls[0]?.slice(2).some((position) => /user\/sync-store\.ts:\d+:\d+$/.test(String(position)))).toBe(true);
    expect(logged.mock.calls[1]?.slice(2).some((position) => /src\/api\.ts:\d+:\d+$/.test(String(position)))).toBe(true);
    // 台帳は、書き換わっていない（作り直さない）。
    const body = await runInDurableObject(stub, (_instance, state) => state.storage.sql.exec<{ body: string }>('SELECT body FROM sync_ledger').one().body);
    expect(body).toBe(JSON.stringify({ broken: SECRET }));
  });

  // 入れ物（Durable Object）の、その日の枠が尽きたときに、事業者が、どんな文で投げるかは、確かめていない（DK-0076 の「確かめていないこと」）。
  // ここで留めるのは、入れ物の中の失敗も、ほかの道と同じ読み分け（refuse.ts の `failureOf`）を通ることだけ。
  test('入れ物の中の保存が、共有のデータの枠の誤りと同じ語を持つ文で投げたら、429 と busy と、待ち時間（もとの文は、答えにも、記録にも出さない）', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { env, points } = watching();
    await answerOf(await post(env, tokens.one, pull()));
    const stub = workerEnv.USER.get(workerEnv.USER.idFromName(ids.one));
    const SECRET = 'ここの文字は、どこにも出ない';
    // 本物の入れ物の、SQL の口を、投げるものに差し替える（入れ物は、同じ口を、持ち続けている）。
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec = () => {
        throw new Error(`Exceeded the daily limit of the free tier. ${SECRET}`);
      };
    });
    const res = await post(env, tokens.one, pull());
    expect(res.status).toBe(429);
    expect(await res.text()).toBe('{"error":"busy"}');
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(points.at(-1)).toMatchObject({ indexes: ['sync'], blobs: ['failed', '429'] });
    expect(JSON.stringify(logged.mock.calls)).not.toContain(SECRET);
    expect(logged.mock.calls.map((call) => call.slice(0, 3))).toStrictEqual([
      ['user store failed', 'Error', 'daily-limit'],
      ['api failed', 'Error', 'daily-limit'],
    ]);
    // 差し替えを外すと、同じ入れ物が、また答える（落ちたのは、差し替えた口のせい。入れ物の中身は、変わっていない）。
    await runInDurableObject(stub, (_instance, state) => {
      Reflect.deleteProperty(state.storage.sql, 'exec');
    });
    expect((await answerOf(await post(env, tokens.one, pull()))).status).toBe('ok');
  });

  // 入れ物は、答えを作ったあとで、期限の過ぎた、消した印を掃除する。そこで落ちても、要求の分は、もう、書き終えている。
  test('入れ物が、答えたあとの掃除で落ちても、200 と、同期の答え（変更は、入っている）。数えるのは ok。記録には、掃除の頭の語で、種類の名前と、位置だけ', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { env, points } = watching();
    await answerOf(await post(env, tokens.one, pull()));
    const stub = workerEnv.USER.get(workerEnv.USER.idFromName(ids.one));
    const SECRET = 'ここの文字は、どこにも出ない';
    // 本物の入れ物の、書き込みの口を差し替える。要求1つにつき、書き込みは、2回（要求の分・掃除）。2回めだけを、落とす。
    await runInDurableObject(stub, (_instance, state) => {
      const real = state.storage.transactionSync.bind(state.storage);
      let calls = 0;
      state.storage.transactionSync = (<T>(run: () => T): T => {
        calls += 1;
        // その日の枠と読める文にする（掃除の失敗は、答えを、busy にも、failed にも、変えない）。
        if (calls % 2 === 0) throw new Error(`Exceeded the daily limit of the free tier. ${SECRET}`);
        return real(run);
      }) as typeof state.storage.transactionSync;
    });
    const sent = outgoing(SYNC_KINDS, edit(SYNC_KINDS, newMemoryDevice('device-1'), 'firstTimes', FIRST_TIMES_ID, firstTimes('tour.done')));
    const res = await post(env, tokens.one, sent.request);
    for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), header).toBe(value);
    expect(res.headers.get('retry-after')).toBeNull();
    expect(await answerOf(res)).toMatchObject({ status: 'ok', cursor: 1, results: [{ outcome: 'applied' }] });
    expect(points.at(-1)).toMatchObject({ indexes: ['sync'], blobs: ['ok', '200'] });
    // 記録は、入れ物の、掃除の1行だけ（受け口は、落ちていない）。メッセージは、出ない。
    expect(JSON.stringify(logged.mock.calls)).not.toContain(SECRET);
    expect(logged.mock.calls.map((call) => call.slice(0, 3))).toStrictEqual([['user store cleanup failed', 'Error', 'daily-limit']]);
    expect(logged.mock.calls[0]?.slice(3).some((position) => /user\/user-store\.ts:\d+:\d+$/.test(String(position)))).toBe(true);
    // 同じ要求を送り直すと、もう入っている、と答える（1回めの変更は、入っていた）。掃除は、要求のたびに、また試して、また、記録に出る。
    expect(await answerOf(await post(env, tokens.one, sent.request))).toMatchObject({ status: 'ok', cursor: 1, results: [{ outcome: 'duplicate' }] });
    expect(logged.mock.calls.map((call) => call[0])).toStrictEqual(['user store cleanup failed', 'user store cleanup failed']);
    // 差し替えを外す。もう1台は、その変更を、1つだけ受け取る。記録は、増えない。
    await runInDurableObject(stub, (_instance, state) => {
      Reflect.deleteProperty(state.storage, 'transactionSync');
    });
    const other = await exchange(env, tokens.one, newMemoryDevice('device-2'));
    expect(other.response).toMatchObject({ status: 'ok', cursor: 1 });
    expect(marksOf(other.device)).toStrictEqual(firstTimes('tour.done'));
    expect(logged.mock.calls).toHaveLength(2);
  });

  test('入れ物の呼び出しが、共有のデータの枠の誤りと同じ語（exceeded・daily・limit）を持つ文で投げたら、429 と busy と、待ち時間', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const USER: UserStores = {
      idFromName: (name) => name,
      get: () => ({
        sync: () => Promise.reject(new Error('Exceeded the daily limit of the free tier.')),
        linkDevice: () => Promise.reject(new Error('unexpected')),
        unlinkDevice: () => Promise.reject(new Error('unexpected')),
        listDevices: () => Promise.reject(new Error('unexpected')),
        eraseCopy: () => Promise.reject(new Error('unexpected')),
        keepCopy: () => Promise.reject(new Error('unexpected')),
        holdSync: () => Promise.reject(new Error('unexpected')),
        releaseSync: () => Promise.reject(new Error('unexpected')),
        copyState: () => Promise.reject(new Error('unexpected')),
        rewindCopy: () => Promise.reject(new Error('unexpected')),
        wipe: () => Promise.reject(new Error('unexpected')),
      }),
    };
    const { env, points } = watching({ USER });
    const res = await post(env, tokens.one, pull());
    expect(res.status).toBe(429);
    expect(await res.json()).toStrictEqual({ error: 'busy' });
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(points.at(-1)).toMatchObject({ indexes: ['sync'], blobs: ['failed', '429'] });
  });
});

test('画面の窓口に見える型：送る形は、同期の要求。うまくいった答えは、同期の答え（断りは、型に出ない）', () => {
  const client = hc<Api>(HERE);
  type Sent = InferRequestType<typeof client.api.sync.$post>;
  type Got = InferResponseType<typeof client.api.sync.$post>;
  expectTypeOf<Sent>().toEqualTypeOf<{ json: SyncRequest }>();
  expectTypeOf<Got>().toEqualTypeOf<SyncResponse>();
  expect(typeof client.api.sync.$post).toBe('function');
});
