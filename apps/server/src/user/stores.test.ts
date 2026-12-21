import type { EntranceMode } from '@eliterundb/api-contract';
import { newDeviceMeta, requestOf, syncResponseSchema } from '@eliterundb/sync';
import { env, runInDurableObject } from 'cloudflare:test';
import { Hono } from 'hono';
import { afterEach, beforeAll, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { entry, type EntryBindings, entryFor } from '../entry.ts';
import type { Insider } from '../login/admit.ts';
import { type Account, readSession, SESSION_COOKIE, startSession } from '../login/session.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { type UserBindings, userStore, type UserStores, type UserStoreStub } from './stores.ts';

// 利用者ごとの入れ物への道（DK-0070）。入れ物は、試験の実行環境の、本物の Durable Object。

const db: SharedDb = env.DB;
const EPOCH = '2026-01-01';
const HERE = 'https://app.example';
const cookieOf = (token: string) => ({ cookie: `${SESSION_COOKIE}=${token}` });

/** アカウントと、そのログインを作る。返すのは、合言葉。 */
async function signIn(id: string, admitted = true): Promise<string> {
  const now = Date.now();
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, ?, ?, ?)`).bind(id, `d-${id}`, now, admitted ? now : null).run();
  return startSession(db, id, EPOCH, now);
}

/**
 * `member` の道を通して、関所の中に入ったアカウントを受け取る（この型で渡すのは、道の入口だけ。試験でも、作らない）。
 * 入口が断ったときは、投げる。
 */
async function enter(token: string, mode: EntranceMode = 'approval'): Promise<Insider> {
  let got: Insider | undefined;
  const app = new Hono<{ Bindings: EntryBindings }>().get('/in', entryFor(mode)({ feature: 'health', who: 'member' }), (c) => {
    got = c.var.account;
    return c.body(null, 204);
  });
  const res = await app.request(`${HERE}/in`, { headers: cookieOf(token) }, { DB: db, SESSION_EPOCH: EPOCH });
  if (got === undefined) throw new Error(`refused: ${res.status}`);
  return got;
}

/** 入室を許可されたアカウントを作り、関所の中に入ったアカウントとして受け取る。 */
const insiderOf = async (id: string) => enter(await signIn(id));

/** 入れ物の束の代わり。引かれた名前と、渡された番号を、書き留める。 */
function recording() {
  const asked: unknown[] = [];
  const stub: UserStoreStub = {
    sync: async () => ({ ok: false, code: 'bad-request' }),
    linkDevice: async () => 'full' as const,
    unlinkDevice: async () => false,
    listDevices: async () => ({ devices: [], limit: 0, erasing: null }),
    eraseCopy: async () => ({ requestedAt: 0, dueAt: 0 }),
    keepCopy: async () => false,
  };
  const USER: UserStores = {
    idFromName: (name) => {
      asked.push(name);
      return { made: name };
    },
    get: (id: unknown) => {
      asked.push(id);
      return stub;
    },
  };
  return { asked, stub, USER };
}

/** 入れ物に渡す本文（受け口が読んだままの、バイト）。 */
const bytesOf = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));

/**
 * 入れ物の、同期の世代の名前（入れ物ごとに、でたらめに作られる。同じ入れ物なら、同じ）。
 * 入れ物は、つないだ端末の要求だけを受ける（DK-0077）ので、先に、つなぐ（もう、つないであれば、何も変わらない）。
 */
async function epochOf(stub: UserStoreStub): Promise<string> {
  expect(await stub.linkDevice('device-1')).toBe('linked');
  const reply = await stub.sync(bytesOf(requestOf(newDeviceMeta('device-1'))));
  if (!reply.ok) throw new Error(`refused: ${reply.code}`);
  const answer = syncResponseSchema.parse(JSON.parse(reply.text));
  if (answer.status !== 'ok') throw new Error('unexpected');
  return answer.epoch;
}

/** 受け取りに行くだけの要求を送り、投げられた値を返す（投げなければ、null）。 */
async function thrownBy(stub: UserStoreStub): Promise<unknown> {
  try {
    await stub.sync(bytesOf(requestOf(newDeviceMeta('device-1'))));
  } catch (error) {
    return error;
  }
  return null;
}

beforeAll(async () => {
  await migrate(db);
});

beforeEach(async () => {
  await db.prepare(`DELETE FROM accounts`).run();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('利用者ごとの入れ物への道（userStore）', () => {
  test('同じアカウントなら、同じ入れ物。違うアカウントなら、別の入れ物', async () => {
    const one = await insiderOf('acc-1');
    const two = await insiderOf('acc-2');
    const first = await epochOf(userStore(env, one));
    expect(await epochOf(userStore(env, one))).toBe(first);
    expect(await epochOf(userStore(env, two))).not.toBe(first);
    // 同じアカウントの、別のログインからでも、同じ入れ物。
    const again = await enter(await startSession(db, 'acc-1', EPOCH, Date.now()));
    expect(again.id).toBe('acc-1');
    expect(await epochOf(userStore(env, again))).toBe(first);
  });

  test('入れ物の名前は、アカウントの番号（入室の欄・ほかの値は、使わない）', async () => {
    const account = await insiderOf('acc-1');
    const { asked, stub, USER } = recording();
    expect(userStore({ USER }, account)).toBe(stub);
    expect(asked).toStrictEqual(['acc-1', { made: 'acc-1' }]);
    // 本物の束でも、アカウントの番号の名前で引いた入れ物と、同じ。
    expect(await epochOf(userStore(env, account))).toBe(await epochOf(env.USER.get(env.USER.idFromName('acc-1'))));
  });

  test('形に合わない本文・JSON として読めない本文・壊れた UTF-8・空の本文は、bad-request（入れ物の答えを、そのまま返す）', async () => {
    const stub = userStore(env, await insiderOf('acc-1'));
    const BAD = { ok: false, code: 'bad-request' };
    expect(await stub.sync(bytesOf({ nope: true }))).toStrictEqual(BAD);
    expect(await stub.sync(new TextEncoder().encode('{"format":'))).toStrictEqual(BAD);
    expect(await stub.sync(new Uint8Array([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d]))).toStrictEqual(BAD);
    expect(await stub.sync(new Uint8Array(0))).toStrictEqual(BAD);
    // とても深い入れ子（JSON としては、読める）。入れ物は、落ちずに、形に合わないものとして断る。
    expect(await stub.sync(new TextEncoder().encode(`${'['.repeat(200_000)}${']'.repeat(200_000)}`))).toStrictEqual(BAD);
    expect(await stub.sync(new TextEncoder().encode(`{"format":${'['.repeat(200_000)}${']'.repeat(200_000)}}`))).toStrictEqual(BAD);
    // 空振りしていない（同じ入れ物が、形に合う本文には、答える）。
    expect(await epochOf(stub)).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('入れ物の中で落ちたら、届くのは、決まった文の例外だけ（もとのメッセージは、届かない）。記録には、種類の名前と、位置だけ', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stub = userStore(env, await insiderOf('acc-1'));
    await epochOf(stub);
    // 台帳の行を、JSON として読めない文字にする（実行環境の誤りの文には、読めなかった文字が、入る）。
    const SECRET = 'ここの文字は、どこにも出ない';
    await runInDurableObject(env.USER.get(env.USER.idFromName('acc-1')), (_instance, state) => {
      state.storage.sql.exec('UPDATE sync_ledger SET body = ?', SECRET);
    });
    const thrown = await thrownBy(stub);
    if (!(thrown instanceof Error)) throw new Error('not thrown');
    expect(thrown.message).toBe('failed');
    expect(thrown.name).toBe('Error');
    expect(thrown.cause).toBeUndefined();
    for (const text of [String(thrown), String(thrown.stack), JSON.stringify(logged.mock.calls)]) {
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(SECRET.slice(0, 2));
      expect(text).not.toContain('JSON');
    }
    // 記録は、1行。種類の名前（JSON として読めない、は SyntaxError）と、位置（落ちた所が、入れ物の中だと分かる）。
    expect(logged.mock.calls).toHaveLength(1);
    expect(logged.mock.calls[0]?.slice(0, 2)).toStrictEqual(['user store failed', 'SyntaxError']);
    expect(logged.mock.calls[0]?.slice(2).some((position) => /user\/sync-store\.ts:\d+:\d+$/.test(String(position)))).toBe(true);
    // 落ちたあとも、同じ要求は、落ち続ける（台帳を、作り直さない）。
    expect(await thrownBy(stub)).toMatchObject({ message: 'failed' });
    expect(logged.mock.calls).toHaveLength(2);
  });

  test('縛りが無ければ、投げる（確かめられないときは、通さない）', async () => {
    const account = await insiderOf('acc-1');
    expect(() => userStore({}, account)).toThrow('user stores are not bound');
    expect(() => userStore(undefined, account)).toThrow('user stores are not bound');
  });

  test('入れ物を引く道（member）：関所があるあいだ、入室の前の人・ログインしていない人は、道の手前で断られ、入れ物を引かない', async () => {
    const tokens = { pending: await signIn('acc-pending', false), admitted: await signIn('acc-admitted') };
    const appFor = (mode: EntranceMode) =>
      new Hono<{ Bindings: EntryBindings & UserBindings }>().get('/store', entryFor(mode)({ feature: 'health', who: 'member' }), (c) => {
        userStore(c.env, c.var.account);
        return c.body(null, 204);
      });
    const cases: readonly [EntranceMode, Record<string, string>, number, unknown[]][] = [
      ['approval', {}, 401, []],
      ['approval', cookieOf(tokens.pending), 403, []],
      ['approval', cookieOf(tokens.admitted), 204, ['acc-admitted', { made: 'acc-admitted' }]],
      ['token', cookieOf(tokens.pending), 403, []],
      ['token', cookieOf(tokens.admitted), 204, ['acc-admitted', { made: 'acc-admitted' }]],
      // 関所が無ければ、ログインした人は、入室の欄によらず、自分の入れ物に届く（DK-0070 の表）。
      ['open', {}, 401, []],
      ['open', cookieOf(tokens.pending), 204, ['acc-pending', { made: 'acc-pending' }]],
    ];
    for (const [mode, headers, status, expected] of cases) {
      const { asked, USER } = recording();
      const res = await appFor(mode).request(`${HERE}/store`, { headers }, { DB: db, SESSION_EPOCH: EPOCH, USER });
      const name = `${mode} ${JSON.stringify(Object.keys(headers))} ${status}`;
      expect(res.status, name).toBe(status);
      expect(asked, name).toStrictEqual(expected);
    }
  });

  test('ログインの確かめが作った値そのものでなければ、投げて、入れ物を引かない（広げて番号を替えた値は、型でも止まる。型を通る書き方も、動かすと止まる）', async () => {
    const insider = await insiderOf('acc-1');
    const { asked, stub, USER } = recording();
    // oxlint-disable-next-line typescript/no-misused-spread -- 広げて、番号を替えた値を、わざと作る。
    const swapped = { ...insider, id: 'acc-2' };
    // @ts-expect-error アカウントを広げて、番号を替えた値は、渡せない（ほかの人の番号に、すり替えられない）。
    expect(() => userStore({ USER }, swapped)).toThrow('account is not verified');
    // oxlint-disable-next-line typescript/no-misused-spread -- 広げて写した値を、わざと作る。
    const copied = { ...insider };
    // @ts-expect-error 広げて写しただけの値も、渡せない。
    expect(() => userStore({ USER }, copied)).toThrow('account is not verified');
    // ここから下は、型の確かめを通る書き方。動かしたときに、止まる。
    expect(() => userStore({ USER }, Object.assign(structuredClone(insider), { id: 'acc-2' }))).toThrow('account is not verified');
    expect(() => userStore({ USER }, structuredClone(insider))).toThrow('account is not verified');
    expect(() => userStore({ USER }, { id: 'acc-2', admitted: true, suspended: false } as Insider)).toThrow('account is not verified');
    expect(() => userStore({ USER }, Object.create(insider, { id: { value: 'acc-2', enumerable: true } }) as Insider)).toThrow('account is not verified');
    // 作られた値から、クラスをたどって、別の番号で、作り直した値。
    const Remade = insider.constructor as new (id: string, admitted: boolean) => Insider;
    expect(() => userStore({ USER }, new Remade('acc-2', true))).toThrow('account is not verified');
    // 作られた値そのものを、書き換えようとすると、そこで投げる。
    expect(() => userStore({ USER }, Object.assign(insider, { id: 'acc-2' }))).toThrow(TypeError);
    expect(asked).toStrictEqual([]);
    // 作られた値そのものは、通る。番号は、もとのまま。
    expect(userStore({ USER }, insider)).toBe(stub);
    expect(asked).toStrictEqual(['acc-1', { made: 'acc-1' }]);
  });

  test('型：受け取るのは、入口が、関所の中に通したアカウントだけ。本物の束（Worker に渡される値）を、そのまま渡せる', async () => {
    expectTypeOf(env).toExtend<UserBindings>();
    expectTypeOf(userStore).parameter(1).toEqualTypeOf<Insider>();
    // @ts-expect-error 番号だけ（文字）は、渡せない。
    expect(() => userStore({}, 'acc-1')).toThrow();
    // @ts-expect-error 確かめた印の無い値は、渡せない。
    expect(() => userStore({}, { id: 'acc-1', admitted: true, suspended: false })).toThrow();
    // ログインを確かめただけのアカウント（入口が、中に通していない）は、入室を許可されていても、渡せない。
    const verified: Account | null = await readSession(db, await signIn('acc-1'), EPOCH, Date.now());
    if (verified === null) throw new Error('unexpected');
    expect(verified).toEqual({ id: 'acc-1', admitted: true, suspended: false });
    // @ts-expect-error 関所の中に入った印が無い。
    expect(() => userStore({}, verified)).toThrow('user stores are not bound');
  });

  test('型：入れ物を引けるのは、member の道と、reader の道（ログインしているとき）。signed-in の道のアカウントは、渡せない', () => {
    // 道の中身は、動かさない（型の確かめだけ）。
    const routes = new Hono<{ Bindings: EntryBindings & UserBindings }>()
      .get('/member', entry({ feature: 'health', who: 'member' }), (c) => {
        userStore(c.env, c.var.account);
        return c.body(null);
      })
      .get('/reader', entry({ feature: 'health', who: 'reader' }), (c) => {
        // @ts-expect-error ログインしていない人も来る道では、そのままは、渡せない。
        userStore(c.env, c.var.account);
        if (c.var.account !== null) userStore(c.env, c.var.account);
        return c.body(null);
      })
      .get('/signed-in', entry({ feature: 'health', who: 'signed-in' }), (c) => {
        // @ts-expect-error 入室の前の人も来る道のアカウントは、渡せない。
        userStore(c.env, c.var.account);
        return c.body(null);
      });
    expect(routes.routes.map((route) => route.path)).toStrictEqual(['/member', '/member', '/reader', '/reader', '/signed-in', '/signed-in']);
  });
});
