import type { DeviceTraits, EntranceMode } from '@eliterundb/api-contract';
import { newDeviceMeta, requestOf, syncResponseSchema } from '@eliterundb/sync';
import { env, runInDurableObject } from 'cloudflare:test';
import { Hono } from 'hono';
import { afterEach, beforeAll, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { type Leaving, takeDue } from '../account/withdrawal.ts';
import { entry, type EntryBindings, entryFor } from '../entry.ts';
import { RUNNING, stoppedDb, stopsBy } from '../fake-stops.ts';
import { type Admin, type AdminLogin, adminOf } from '../login/admin.ts';
import type { Insider } from '../login/admit.ts';
import { checkedAdmin, checkedLogin, FAKE_PASSKEYS } from '../login/fake-admin.ts';
import { type Account, readAdminSession, readSession, SESSION_COOKIE, startSession } from '../login/session.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { type AdminStore, type HaltSeen, type LeavingStore, type OwnStore, type UserBindings, userStore, userStoreFor, userStoreOfLeaving, type UserStores, type UserStoreStub } from './stores.ts';

// 利用者ごとの入れ物への道（DK-0070）と、管理者が、相手の入れ物を引く道（DK-0080）。入れ物は、試験の実行環境の、本物の Durable Object。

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

const PHONE: DeviceTraits = { kind: 'phone', system: 'android', browser: 'chrome' };

/** 入れ物の束の代わり。引かれた名前と、呼ばれた口・渡された値を、書き留める。 */
function noting() {
  const asked: unknown[] = [];
  const called: unknown[][] = [];
  const stub: UserStoreStub = {
    sync: async (...args) => {
      called.push(['sync', ...args]);
      return { ok: false, code: 'bad-request' };
    },
    linkDevice: async (...args) => {
      called.push(['link', ...args]);
      return 'full' as const;
    },
    unlinkDevice: async (...args) => {
      called.push(['unlink', ...args]);
      return true;
    },
    listDevices: async (...args) => {
      called.push(['list', ...args]);
      return { devices: [], limit: 7, erasing: null, heldSince: null };
    },
    eraseCopy: async (...args) => {
      called.push(['erase', ...args]);
      return { requestedAt: 1, dueAt: 2 };
    },
    keepCopy: async (...args) => {
      called.push(['keep', ...args]);
      return true;
    },
    holdSync: async (...args) => {
      called.push(['hold', ...args]);
      return 3;
    },
    releaseSync: async (...args) => {
      called.push(['release', ...args]);
      return true;
    },
    copyState: async (...args) => {
      called.push(['state', ...args]);
      return { shape: { whole: true, kinds: {}, bytes: 0, stray: 0, changedAt: null }, devices: 0, erasing: null, heldSince: null, erasedAt: null, broken: false, last: null };
    },
    rewindCopy: async (...args) => {
      called.push(['rewind', ...args]);
      return { at: 5 };
    },
    wipe: async (...args) => {
      called.push(['wipe', ...args]);
    },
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
  return { asked, called, USER };
}

/** 止める切り替えの値と、入れ物に渡す `halted`（本人が、写しを消す予約を取り消すのに通る道の、どれかが止まるか）。 */
const HALTS: readonly [halt: unknown, halted: boolean, names?: readonly string[]][] = [
  [undefined, false],
  ['', false],
  ['off', false],
  ['later', false],
  ['admin', false],
  ['admin health', false],
  ['site', true],
  ['all', true],
  ['sync', true],
  ['withdrawal', true],
  ['login', true],
  ['session', true],
  ['admin sync', true],
  ['later login', true],
  ['nope', true],
  ['off sync', true],
  [5, true],
];
/** 同じことを、管理の画面のボタンで止めたとき（`names` は、止めた名前）。 */
const BUTTONS: readonly [halt: unknown, halted: boolean, names: readonly string[]][] = [
  [undefined, false, ['records', 'catalog']],
  [undefined, true, ['site']],
  [undefined, true, ['sync']],
  ['later', true, ['withdrawal']],
  [undefined, true, ['login']],
  [undefined, true, ['nope']],
];

/** 本物の入れ物を、止まっていない、と渡して呼ぶ（本人の口と、同じ形）。 */
const answering = (stub: ReturnType<typeof env.USER.get>): Pick<OwnStore, 'linkDevice' | 'sync'> => ({ linkDevice: (device) => stub.linkDevice(device, RUNNING), sync: (body) => stub.sync(body, RUNNING) });

/** 入れ物に渡す本文（受け口が読んだままの、バイト）。 */
const bytesOf = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));

/**
 * 入れ物の、同期の世代の名前（入れ物ごとに、でたらめに作られる。同じ入れ物なら、同じ）。
 * 入れ物は、つないだ端末の要求だけを受ける（DK-0077）ので、先に、つなぐ（もう、つないであれば、何も変わらない）。
 */
async function epochOf(stub: Pick<OwnStore, 'linkDevice' | 'sync'>): Promise<string> {
  expect(await stub.linkDevice('device-1', null)).toBe('linked');
  const reply = await stub.sync(bytesOf(requestOf(newDeviceMeta('device-1'))));
  if (!reply.ok) throw new Error(`refused: ${reply.code}`);
  const answer = syncResponseSchema.parse(JSON.parse(reply.text));
  if (answer.status !== 'ok') throw new Error('unexpected');
  return answer.epoch;
}

/** 受け取りに行くだけの要求を送り、投げられた値を返す（投げなければ、null）。 */
async function thrownBy(stub: OwnStore): Promise<unknown> {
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
    const first = await epochOf(userStore(env, one, stopsBy()));
    expect(await epochOf(userStore(env, one, stopsBy()))).toBe(first);
    expect(await epochOf(userStore(env, two, stopsBy()))).not.toBe(first);
    // 同じアカウントの、別のログインからでも、同じ入れ物。
    const again = await enter(await startSession(db, 'acc-1', EPOCH, Date.now()));
    expect(again.id).toBe('acc-1');
    expect(await epochOf(userStore(env, again, stopsBy()))).toBe(first);
  });

  test('どの口も、渡された、止める物から作った答えを付けて呼ぶ：本人が、写しを消す予約を取り消すのに通る道の、どれかが止まる値なら、halted が true（ボタンの分でも）', async () => {
    const account = await insiderOf('acc-1');
    const body = new Uint8Array([1, 2]);
    for (const [halt, halted, names] of [...HALTS, ...BUTTONS]) {
      const { called, USER } = noting();
      const store = userStore({ USER, CUTS: env.CUTS }, account, stopsBy(halt, names));
      expect(await store.sync(body)).toStrictEqual({ ok: false, code: 'bad-request' });
      expect(await store.linkDevice('device-1', PHONE)).toBe('full');
      expect(await store.unlinkDevice('device-2')).toBe(true);
      expect(await store.listDevices()).toStrictEqual({ devices: [], limit: 7, erasing: null, heldSince: null });
      expect(await store.eraseCopy()).toStrictEqual({ requestedAt: 1, dueAt: 2 });
      expect(await store.keepCopy()).toBe(true);
      const seen: HaltSeen = { halted };
      expect(called, String(halt)).toStrictEqual([
        ['sync', body, seen],
        ['link', 'device-1', seen, PHONE],
        ['unlink', 'device-2', seen],
        ['list', seen],
        // 予約を置く前と、取り消す前に、置いてある予約の時刻を、一覧で読む（DK-0083）。
        ['list', seen],
        ['erase', seen],
        ['list', seen],
        ['keep', seen],
      ]);
    }
  });

  test('入れ物の名前は、アカウントの番号（入室の欄・ほかの値は、使わない）', async () => {
    const account = await insiderOf('acc-1');
    const { asked, called, USER } = noting();
    const store = userStore({ USER }, account, stopsBy());
    expect(asked).toStrictEqual(['acc-1', { made: 'acc-1' }]);
    // 返すのは、6つの口だけ（同期を止める・戻す口と、写しを前の時点に戻す口と、入れ物ごと消す口は、値にも、無い）。引いただけでは、呼ばない。
    expect(Object.keys(store).sort()).toStrictEqual(['eraseCopy', 'keepCopy', 'linkDevice', 'listDevices', 'sync', 'unlinkDevice']);
    expect(called).toStrictEqual([]);
    // 本物の束でも、アカウントの番号の名前で引いた入れ物と、同じ。
    expect(await epochOf(userStore(env, account, stopsBy()))).toBe(await epochOf(answering(env.USER.get(env.USER.idFromName('acc-1')))));
  });

  test('形に合わない本文・JSON として読めない本文・壊れた UTF-8・空の本文は、bad-request（入れ物の答えを、そのまま返す）', async () => {
    const stub = userStore(env, await insiderOf('acc-1'), stopsBy());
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
    const stub = userStore(env, await insiderOf('acc-1'), stopsBy());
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
    expect(() => userStore({}, account, stopsBy())).toThrow('user stores are not bound');
    expect(() => userStore(undefined, account, stopsBy())).toThrow('user stores are not bound');
  });

  test('入れ物を引く道（member）：関所があるあいだ、入室の前の人・ログインしていない人は、道の手前で断られ、入れ物を引かない', async () => {
    const tokens = { pending: await signIn('acc-pending', false), admitted: await signIn('acc-admitted') };
    const appFor = (mode: EntranceMode) =>
      new Hono<{ Bindings: EntryBindings & UserBindings }>().get('/store', entryFor(mode)({ feature: 'health', who: 'member' }), (c) => {
        userStore(c.env, c.var.account, c.var.stops);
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
      const { asked, USER } = noting();
      const res = await appFor(mode).request(`${HERE}/store`, { headers }, { DB: db, SESSION_EPOCH: EPOCH, USER });
      const name = `${mode} ${JSON.stringify(Object.keys(headers))} ${status}`;
      expect(res.status, name).toBe(status);
      expect(asked, name).toStrictEqual(expected);
    }
  });

  test('ログインの確かめが作った値そのものでなければ、投げて、入れ物を引かない（広げて番号を替えた値は、型でも止まる。型を通る書き方も、動かすと止まる）', async () => {
    const insider = await insiderOf('acc-1');
    const { asked, USER } = noting();
    // oxlint-disable-next-line typescript/no-misused-spread -- 広げて、番号を替えた値を、わざと作る。
    const swapped = { ...insider, id: 'acc-2' };
    // @ts-expect-error アカウントを広げて、番号を替えた値は、渡せない（ほかの人の番号に、すり替えられない）。
    expect(() => userStore({ USER }, swapped, stopsBy())).toThrow('account is not verified');
    // oxlint-disable-next-line typescript/no-misused-spread -- 広げて写した値を、わざと作る。
    const copied = { ...insider };
    // @ts-expect-error 広げて写しただけの値も、渡せない。
    expect(() => userStore({ USER }, copied, stopsBy())).toThrow('account is not verified');
    // ここから下は、型の確かめを通る書き方。動かしたときに、止まる。
    expect(() => userStore({ USER }, Object.assign(structuredClone(insider), { id: 'acc-2' }), stopsBy())).toThrow('account is not verified');
    expect(() => userStore({ USER }, structuredClone(insider), stopsBy())).toThrow('account is not verified');
    expect(() => userStore({ USER }, { id: 'acc-2', admitted: true, suspended: false, withdrawing: null } as Insider, stopsBy())).toThrow('account is not verified');
    expect(() => userStore({ USER }, Object.create(insider, { id: { value: 'acc-2', enumerable: true } }) as Insider, stopsBy())).toThrow('account is not verified');
    // 作られた値から、クラスをたどって、別の番号で、作り直した値。
    const Remade = insider.constructor as new (id: string, admitted: boolean) => Insider;
    expect(() => userStore({ USER }, new Remade('acc-2', true), stopsBy())).toThrow('account is not verified');
    // 作られた値そのものを、書き換えようとすると、そこで投げる。
    expect(() => userStore({ USER }, Object.assign(insider, { id: 'acc-2' }), stopsBy())).toThrow(TypeError);
    expect(asked).toStrictEqual([]);
    // 作られた値そのものは、通る。番号は、もとのまま。
    expect(Object.keys(userStore({ USER }, insider, stopsBy()))).toHaveLength(6);
    expect(asked).toStrictEqual(['acc-1', { made: 'acc-1' }]);
  });

  test('型：受け取るのは、入口が、関所の中に通したアカウントだけ。本物の束（Worker に渡される値）を、そのまま渡せる', async () => {
    expectTypeOf(env).toExtend<UserBindings>();
    expectTypeOf(userStore).parameter(1).toEqualTypeOf<Insider>();
    // @ts-expect-error 番号だけ（文字）は、渡せない。
    expect(() => userStore({}, 'acc-1', stopsBy())).toThrow();
    // @ts-expect-error 確かめた印の無い値は、渡せない。
    expect(() => userStore({}, { id: 'acc-1', admitted: true, suspended: false, withdrawing: null }, stopsBy())).toThrow();
    // ログインを確かめただけのアカウント（入口が、中に通していない）は、入室を許可されていても、渡せない。
    const verified: Account | null = await readSession(db, await signIn('acc-1'), EPOCH, Date.now());
    if (verified === null) throw new Error('unexpected');
    expect(verified).toEqual({ id: 'acc-1', admitted: true, suspended: false, withdrawing: null });
    // @ts-expect-error 関所の中に入った印が無い。
    expect(() => userStore({}, verified, stopsBy())).toThrow('user stores are not bound');
  });

  test('型：入れ物を引けるのは、member の道と、reader の道（ログインしているとき）。signed-in の道のアカウントは、渡せない', () => {
    // 道の中身は、動かさない（型の確かめだけ）。
    const routes = new Hono<{ Bindings: EntryBindings & UserBindings }>()
      .get('/member', entry({ feature: 'health', who: 'member' }), (c) => {
        userStore(c.env, c.var.account, c.var.stops);
        return c.body(null);
      })
      .get('/reader', entry({ feature: 'health', who: 'reader' }), (c) => {
        // @ts-expect-error ログインしていない人も来る道では、そのままは、渡せない。
        userStore(c.env, c.var.account, c.var.stops);
        if (c.var.account !== null) userStore(c.env, c.var.account, c.var.stops);
        return c.body(null);
      })
      .get('/signed-in', entry({ feature: 'health', who: 'signed-in' }), (c) => {
        // @ts-expect-error 入室の前の人も来る道のアカウントは、渡せない。
        userStore(c.env, c.var.account, c.var.stops);
        return c.body(null);
      });
    expect(routes.routes.map((route) => route.path)).toStrictEqual(['/member', '/member', '/reader', '/reader', '/signed-in', '/signed-in']);
  });
});

describe('管理者が、相手の入れ物を引く道（userStoreFor。DK-0080）', () => {
  const ADMIN_ID = '400000000000000001';
  const SETTINGS = { ADMIN_DISCORD_ID: ADMIN_ID, ADMIN_PASSKEYS: FAKE_PASSKEYS };
  /** 管理者のアカウントの行を入れる。 */
  const adminRow = (now: number) => db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-admin', ?, ?, NULL)`).bind(ADMIN_ID, now).run();
  /**
   * パスキーの確かめが効いている管理者の値。ログインの確かめと、立場を決める所（`adminOf`）を通して、作る（名乗らせた値は、
   * 動かしたときに、止まる）。入口が渡す所は、下の試験と、api-admin-copies.test.ts。
   */
  async function admin(): Promise<Admin> {
    const now = Date.now();
    await adminRow(now);
    return checkedAdmin(db, { account: 'acc-admin', discordId: ADMIN_ID, epoch: EPOCH, now });
  }

  test('入れ物の名前は、渡した、相手のアカウントの番号（管理者の番号では、ない）。返すのは、9つの口だけ（同期の要求・つなぐ口は、無い）', async () => {
    const by = await admin();
    const { asked, called, USER } = noting();
    const store = userStoreFor({ DB: db, USER, CUTS: env.CUTS }, by, 'acc-1');
    expect(asked).toStrictEqual(['acc-1', { made: 'acc-1' }]);
    expect(Object.keys(store).sort()).toStrictEqual(['copyRestores', 'copyState', 'eraseCopy', 'holdSync', 'keepCopy', 'listDevices', 'releaseSync', 'rewindCopy', 'unlinkDevice']);
    // 引いただけでは、入れ物の口を、呼ばない。
    expect(called).toStrictEqual([]);
    expect(await store.listDevices()).toStrictEqual({ devices: [], limit: 7, erasing: null, heldSince: null });
    expect(await store.unlinkDevice('device-1')).toBe(true);
    expect(await store.eraseCopy()).toStrictEqual({ requestedAt: 1, dueAt: 2 });
    expect(await store.keepCopy()).toBe(true);
    expect(await store.holdSync()).toBe(3);
    expect(await store.releaseSync()).toBe(true);
    expect(await store.copyState()).toMatchObject({ devices: 0, last: null });
    expect(await store.rewindCopy({ to: 4 }, null)).toStrictEqual({ at: 5 });
    expect(await store.copyRestores()).toStrictEqual([]);
    expect(called.map((one) => one[0])).toStrictEqual(['list', 'unlink', 'list', 'erase', 'list', 'keep', 'hold', 'release', 'state', 'rewind']);
    // 本物の束でも、その番号の名前で引いた入れ物（本人の道が引くのと、同じ入れ物）。ほかの番号では、別の入れ物。
    const account = await insiderOf('acc-for-1');
    expect(await userStore(env, account, stopsBy()).linkDevice('device-1', null)).toBe('linked');
    expect((await userStoreFor(env, by, 'acc-for-1').listDevices()).devices.map((d) => d.device)).toStrictEqual(['device-1']);
    expect((await userStoreFor(env, by, 'acc-for-2').listDevices()).devices).toStrictEqual([]);
  });

  test('どの口も、止める物を読んで（引いたときの、1度だけ）、その答えを付けて呼ぶ（本人の道と、同じ読み方）。ボタンの分が分からなければ、halted は null（HALT で止まる値なら、true）', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const by = await admin();
    for (const [halt, halted, answer] of [...HALTS, ...BUTTONS, [undefined, null, 'fails'], ['later', null, 'fails'], ['sync', true, 'fails']] as const) {
      const { called, USER } = noting();
      const { DB, reads } = stoppedDb(db, { answer: answer ?? [] });
      const store = userStoreFor({ DB, USER, CUTS: env.CUTS, ...({ HALT: halt } as { HALT?: string }) }, by, 'acc-1');
      await store.listDevices();
      await store.unlinkDevice('device-1');
      await store.eraseCopy();
      await store.keepCopy();
      await store.holdSync();
      await store.releaseSync();
      await store.copyState();
      await store.rewindCopy({ undo: 4 }, 3);
      const seen: HaltSeen = { halted };
      expect(called, String(halt)).toStrictEqual([
        ['list', seen],
        ['unlink', 'device-1', seen],
        // 予約を置く前と、取り消す前に、置いてある予約の時刻を、一覧で読む（DK-0083）。
        ['list', seen],
        ['erase', seen],
        ['list', seen],
        ['keep', seen],
        ['hold', seen],
        ['release', seen],
        ['state', seen],
        ['rewind', { undo: 4 }, 3, seen],
      ]);
      // `HALT` が、全部を止めているときは、読まない（足すものが、無い）。
      expect(reads(), String(halt)).toBe(['all', 'nope', 'off sync', '5'].includes(String(halt)) ? 0 : 1);
    }
  });

  test('縛りが無ければ、投げる（確かめられないときは、通さない）', async () => {
    const by = await admin();
    expect(() => userStoreFor({}, by, 'acc-1')).toThrow('user stores are not bound');
    expect(() => userStoreFor(undefined, by, 'acc-1')).toThrow('user stores are not bound');
  });

  test('動かしたときにも見る：名乗らせた値・写して作り直した値・パスキーの確かめの前の管理者の値では、投げて、入れ物の束を、引かない', async () => {
    const by = await admin();
    const { asked, called, USER } = noting();
    const forged: readonly unknown[] = [{ account: 'acc-admin' }, { ...by }, Object.freeze({ ...by }), Object.assign({}, by), Object.create(by as object), [by], 'acc-admin', null, undefined];
    for (const [at, value] of forged.entries()) expect(() => userStoreFor({ USER }, value as Admin, 'acc-1'), String(at)).toThrow('admin is not checked');
    // パスキーの確かめの前の管理者（同じ人の、別のログイン。立場は、login）。
    const now = Date.now();
    const seen = await readAdminSession(db, await startSession(db, 'acc-admin', EPOCH, now), EPOCH, now);
    if (seen === null) throw new Error('unexpected');
    const before = adminOf(SETTINGS, seen, now);
    expect(before.standing).toBe('login');
    expect(() => userStoreFor({ USER }, before.admin as unknown as Admin, 'acc-1')).toThrow('admin is not checked');
    // 確かめが効いているログインを読んでも、アカウントが、ログインの確かめが作った値そのものでなければ（写し）、通らない。
    const copied = adminOf(SETTINGS, { ...seen, account: structuredClone(seen.account), checkedUntil: now + 1000 }, now);
    expect(copied.standing).toBe('checked');
    expect(() => userStoreFor({ USER }, copied.admin as unknown as Admin, 'acc-1')).toThrow('admin is not checked');
    expect(asked).toStrictEqual([]);
    expect(called).toStrictEqual([]);
    // 空振りしていない（作られた値そのものは、通る）。縛りより、先に見る。
    expect(Object.keys(userStoreFor({ USER }, by, 'acc-1'))).toHaveLength(9);
    expect(() => userStoreFor({}, { account: 'acc-admin' } as Admin, 'acc-1')).toThrow('admin is not checked');
  });

  test('入口が、admin の道に渡した値は、通る。admin-login の道に、パスキーの確かめの前に渡した値は、型を名乗らせても、通らない', async () => {
    const now = Date.now();
    await adminRow(now);
    const { token } = await checkedLogin(db, { account: 'acc-admin', discordId: ADMIN_ID, epoch: EPOCH, now });
    const plain = await startSession(db, 'acc-admin', EPOCH, now);
    const attempt = (c: { env: UserBindings; var: { admin: AdminLogin } }) => {
      try {
        userStoreFor(c.env, c.var.admin as unknown as Admin, 'acc-for-9');
        return null;
      } catch (error) {
        return (error as Error).message;
      }
    };
    const app = new Hono<{ Bindings: EntryBindings & UserBindings }>()
      .post('/admin', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), async (c) => c.json({ devices: (await userStoreFor(c.env, c.var.admin, 'acc-for-9').listDevices()).devices }))
      .post('/admin-login', entry({ feature: 'admin', who: 'admin-login', open: 'maintenance' }), (c) => c.json({ threw: attempt(c) }));
    const bindings = { DB: db, SESSION_EPOCH: EPOCH, USER: env.USER, ...SETTINGS };
    const send = (path: string, cookie: string) => app.request(`${HERE}${path}`, { method: 'POST', headers: { origin: HERE, 'sec-fetch-site': 'same-origin', ...cookieOf(cookie) } }, bindings);
    const passed = await send('/admin', token);
    expect(passed.status).toBe(200);
    expect(await passed.json()).toStrictEqual({ devices: [] });
    // 確かめの前のログインは、admin の道では、入口が断る。admin-login の道では、通るが、渡された値は、覚えに無い。
    expect((await send('/admin', plain)).status).toBe(403);
    expect(await (await send('/admin-login', plain)).json()).toStrictEqual({ threw: 'admin is not checked' });
    // 確かめが効いているログインなら、admin-login の道に渡された値も、覚えにある（型は、通らない。上は、名乗らせている）。
    expect(await (await send('/admin-login', token)).json()).toStrictEqual({ threw: null });
  });

  test('型：受け取るのは、パスキーの確かめが効いている管理者の印と、番号。返す口に、同期の要求・つなぐ口は、無い', async () => {
    expectTypeOf(userStoreFor).parameter(1).toEqualTypeOf<Admin>();
    expectTypeOf(userStoreFor).returns.toEqualTypeOf<AdminStore>();
    expectTypeOf<keyof AdminStore>().toEqualTypeOf<'listDevices' | 'unlinkDevice' | 'eraseCopy' | 'keepCopy' | 'holdSync' | 'releaseSync' | 'copyState' | 'rewindCopy' | 'copyRestores'>();
    // 逆に、本人の道が受け取る型には、同期を止める・戻す口（DK-0081）と、写しの様子を見る・前の時点に戻す口（DK-0094）と、入れ物ごと消す口（DK-0082）が、無い。ほかの口は、全部ある。
    expectTypeOf(userStore).returns.toEqualTypeOf<OwnStore>();
    expectTypeOf<Exclude<keyof UserStoreStub, keyof OwnStore>>().toEqualTypeOf<'holdSync' | 'releaseSync' | 'copyState' | 'rewindCopy' | 'wipe'>();
    // @ts-expect-error アカウントの番号だけ（文字）は、管理者の印として、渡せない。
    expect(() => userStoreFor({}, 'acc-admin', 'acc-1')).toThrow('admin is not checked');
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    expect(() => userStoreFor({}, { account: 'acc-admin' } as AdminLogin, 'acc-1')).toThrow('admin is not checked');
    // 本人の道のアカウント（関所の中に入った人）も、渡せない。
    const insider = await insiderOf('acc-1');
    // @ts-expect-error 管理者の印が無い。
    expect(() => userStoreFor({}, insider, 'acc-1')).toThrow('admin is not checked');
  });

  test('型：相手の入れ物を引けるのは、admin の道。admin-login の道・本人の道の値は、渡せない', () => {
    // 道の中身は、動かさない（型の確かめだけ）。
    const routes = new Hono<{ Bindings: EntryBindings & UserBindings }>()
      .post('/admin', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), (c) => {
        userStoreFor(c.env, c.var.admin, 'acc-1');
        return c.body(null);
      })
      .post('/admin-login', entry({ feature: 'admin', who: 'admin-login', open: 'maintenance' }), (c) => {
        // @ts-expect-error パスキーの確かめの前の管理者も来る道の印は、渡せない。
        userStoreFor(c.env, c.var.admin, 'acc-1');
        return c.body(null);
      })
      .post('/member', entry({ feature: 'health', who: 'member' }), (c) => {
        // @ts-expect-error 本人の道のアカウントは、渡せない。
        userStoreFor(c.env, c.var.account, 'acc-1');
        return c.body(null);
      });
    expect(routes.routes.map((route) => route.path)).toStrictEqual(['/admin', '/admin', '/admin-login', '/admin-login', '/member', '/member']);
  });
});

describe('退会の期限が来た人の入れ物（userStoreOfLeaving。DK-0082）', () => {
  /** 期限の来た予約を置いて、消し始めた人として、受け取る。 */
  async function leavingOf(id: string): Promise<Leaving> {
    await signIn(id);
    await db.prepare(`INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) VALUES (?, 1, 2, NULL)`).bind(id).run();
    const [leaving] = await takeDue(db, 3);
    if (leaving === undefined) throw new Error('nothing was taken');
    return leaving;
  }

  test('その人の番号の入れ物の、消す口だけを返す。ほかの口は、動かしたときの値にも、無い', async () => {
    const leaving = await leavingOf('acc-1');
    const { asked, USER } = noting();
    const store = userStoreOfLeaving({ USER }, leaving);
    expect(asked).toStrictEqual(['acc-1', { made: 'acc-1' }]);
    expect(Object.keys(store)).toStrictEqual(['wipe']);
    expectTypeOf(store).toEqualTypeOf<LeavingStore>();
    expectTypeOf<keyof LeavingStore>().toEqualTypeOf<'wipe'>();
  });

  test('takeDue が作った値でなければ（番号だけ・写し・本人の道の値）、投げる。入れ物の束に、触らない', async () => {
    const leaving = await leavingOf('acc-1');
    const { asked, USER } = noting();
    for (const forged of [{ ...leaving }, { id: 'acc-1' }, 'acc-1', null, await insiderOf('acc-2')]) expect(() => userStoreOfLeaving({ USER }, forged as unknown as Leaving)).toThrow('the withdrawal was not taken');
    expect(asked).toStrictEqual([]);
    // @ts-expect-error 番号だけの値は、渡せない。
    expect(() => userStoreOfLeaving({ USER }, { id: 'acc-1' })).toThrow('the withdrawal was not taken');
    expect(() => userStoreOfLeaving({}, leaving)).toThrow('user stores are not bound');
    expect(() => userStoreOfLeaving(undefined, leaving)).toThrow('user stores are not bound');
  });

  test('消すのは、その人の入れ物だけ', async () => {
    const [one, two] = [await insiderOf('acc-one'), await insiderOf('acc-two')];
    const [first, second] = [await epochOf(userStore(env, one, stopsBy())), await epochOf(userStore(env, two, stopsBy()))];
    await db.prepare(`INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) VALUES ('acc-one', 1, 2, NULL)`).run();
    const [leaving] = await takeDue(db, 3);
    if (leaving === undefined) throw new Error('nothing was taken');
    await userStoreOfLeaving(env, leaving).wipe();
    expect(await epochOf(userStore(env, two, stopsBy()))).toBe(second);
    // 消した入れ物は、空から（同期の世代も、新しい）。
    expect(await epochOf(userStore(env, one, stopsBy()))).not.toBe(first);
  });
});
