import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { RUNNING } from '../fake-stops.ts';
import type { Admin, AdminLogin } from '../login/admin.ts';
import { checkedAdmin } from '../login/fake-admin.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { ERASE_WAIT_MS } from '../user/erasure.ts';
import type { HaltSeen, UserStores, UserStoreStub } from '../user/stores.ts';
import { eraseCopyOf, holdSyncOf, keepCopyOf, listDevicesOf, releaseSyncOf, unlinkDeviceOf } from './copies.ts';

// 管理者が、相手の、サーバーの写しと、つないだ端末を扱う操作（DK-0080）と、相手の同期を、止める・戻す操作（DK-0081）。共有のデータは、試験の実行環境の D1（手元の入れ物）。
// 利用者ごとの入れ物は、試験の実行環境の、本物の Durable Object（呼ばれた口を見る所だけ、作り物）。
// 管理者の値（`Admin`）は、ログインの確かめと、立場を決める所を通して、作る（login/fake-admin.ts。名乗らせた値は、入れ物への道が、
// 動かしたときに、止める）。入口が渡す所と、道を通した確かめは、api-admin-copies.test.ts。

const db: SharedDb = env.DB;
const NOW = 1_800_000_000_000;
const EPOCH = '2026-01-01';
const ADMIN_ID = '600000000000000009';
/** パスキーの確かめが効いている管理者（アカウントの番号は、`acc-admin`）。試験ごとに、作り直す。 */
let BY: Admin;

type LogRow = { at: number; actor: string; action: string; account_id: string | null; discord_id: string | null; ends_at: number | null };
const logged = async () => (await db.prepare(`SELECT at, actor, action, account_id, discord_id, ends_at FROM admin_log ORDER BY id`).all<LogRow>()).results;
const row = (at: number, action: string, account: string): LogRow => ({ at, actor: 'acc-admin', action, account_id: account, discord_id: null, ends_at: null });

/** アカウントの番号は、試験ごとに変える（入れ物は、番号ごとに残る）。 */
let run = 0;
let one = '';
let two = '';

/** その人の入れ物を、道を通さずに、じかに呼ぶ（本人の操作の代わり）。 */
const storeOf = (account: string) => env.USER.get(env.USER.idFromName(account));

/** 呼ばれた口と、渡された値を、書き留める、入れ物の束（中身は、持たない）。 */
function recording() {
  const asked: string[] = [];
  const called: [string, ...unknown[]][] = [];
  const stub: UserStoreStub = {
    sync: async () => ({ ok: false, code: 'bad-request' }),
    linkDevice: async () => 'full' as const,
    unlinkDevice: async (device: string, seen?: HaltSeen) => {
      called.push(['unlink', device, seen]);
      return true;
    },
    listDevices: async (seen?: HaltSeen) => {
      called.push(['list', seen]);
      return { devices: [], limit: 0, erasing: null, heldSince: null };
    },
    eraseCopy: async (seen?: HaltSeen) => {
      called.push(['erase', seen]);
      return { requestedAt: 1, dueAt: 2 };
    },
    keepCopy: async (seen?: HaltSeen) => {
      called.push(['keep', seen]);
      return true;
    },
    holdSync: async (seen?: HaltSeen) => {
      called.push(['hold', seen]);
      return 3;
    },
    wipe: async () => {
      called.push(['wipe']);
    },
    copyState: async (seen?: HaltSeen) => {
      called.push(['state', seen]);
      return { shape: { whole: true, kinds: {}, bytes: 0, stray: 0, changedAt: null }, devices: 0, erasing: null, heldSince: null, erasedAt: null, broken: false, last: null };
    },
    rewindCopy: async (...args) => {
      called.push(['rewind', ...args]);
      return { refused: 'gone' as const };
    },
    releaseSync: async (seen?: HaltSeen) => {
      called.push(['release', seen]);
      return true;
    },
  };
  const USER: UserStores = {
    idFromName: (name) => {
      asked.push(name);
      return name;
    },
    get: () => stub,
  };
  return { asked, called, USER };
}

beforeAll(async () => {
  await migrate(db);
});

beforeEach(async () => {
  run += 1;
  one = `acc-copies-unit-${run}-one`;
  two = `acc-copies-unit-${run}-two`;
  await db.prepare(`DELETE FROM accounts`).run();
  await db.prepare(`DELETE FROM admin_log`).run();
  // 1人めは、入室を許可された人。2人めは、入室の前の人。
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, '600000000000000001', ?, ?), (?, '600000000000000002', ?, NULL), ('acc-admin', ?, ?, NULL)`).bind(one, NOW, NOW, two, NOW, ADMIN_ID, NOW).run();
  BY = await checkedAdmin(db, { account: 'acc-admin', discordId: ADMIN_ID, epoch: EPOCH, now: NOW });
});

describe('一覧を見る（listDevicesOf）', () => {
  test('相手の、つないだ端末・つないでおける数・写しを消す予約。履歴には、入らない', async () => {
    expect(await storeOf(one).linkDevice('device-1', RUNNING)).toBe('linked');
    const listing = await listDevicesOf(env, db, BY, one);
    expect(listing).toMatchObject({ devices: [{ device: 'device-1' }], erasing: null });
    expect(listing).toStrictEqual(await storeOf(one).listDevices(RUNNING));
    // 入室の前の人の入れ物も、引く（空）。
    expect(await listDevicesOf(env, db, BY, two)).toMatchObject({ devices: [], erasing: null });
    expect(await logged()).toStrictEqual([]);
  });

  test('アカウントが無い番号は、null（入れ物の口を、呼ばない）。ある番号は、その番号の入れ物を、呼ぶ（管理者の番号では、ない）', async () => {
    const { asked, called, USER } = recording();
    expect(await listDevicesOf({ DB: env.DB, USER }, db, BY, 'acc-none')).toBeNull();
    expect(called).toStrictEqual([]);
    expect(await listDevicesOf({ DB: env.DB, USER }, db, BY, one)).toStrictEqual({ devices: [], limit: 0, erasing: null, heldSince: null });
    expect(called).toStrictEqual([['list', { halted: false }]]);
    expect(asked).toStrictEqual(['acc-none', one]);
  });
});

describe('変える操作（unlinkDeviceOf・eraseCopyOf・keepCopyOf・holdSyncOf・releaseSyncOf）と、履歴', () => {
  test('外す：一覧にあって、外したら、true。履歴に、1行（いつ・だれが・相手のアカウントの番号。端末の名前は、入らない）', async () => {
    expect(await storeOf(one).linkDevice('device-1', RUNNING)).toBe('linked');
    expect(await unlinkDeviceOf(env, db, BY, one, 'device-1', NOW + 1)).toBe(true);
    expect((await storeOf(one).listDevices(RUNNING)).devices).toStrictEqual([]);
    expect(await logged()).toStrictEqual([row(NOW + 1, 'device-unlink', one)]);
    expect(JSON.stringify((await db.prepare(`SELECT * FROM admin_log`).all()).results)).not.toContain('device-1');
    // 一覧に無い端末：false。履歴には、命じたこととして、入る。
    expect(await unlinkDeviceOf(env, db, BY, one, 'device-1', NOW + 2)).toBe(false);
    expect(await logged()).toStrictEqual([row(NOW + 1, 'device-unlink', one), row(NOW + 2, 'device-unlink', one)]);
  });

  test('予約を置く・取り消す：入れ物の予約と、履歴の行（時刻は、道が渡した今。予約の時刻は、入れ物の時計）', async () => {
    const before = Date.now();
    const erasing = await eraseCopyOf(env, db, BY, one, NOW + 1);
    if (erasing === null) throw new Error('unexpected');
    expect(erasing.requestedAt).toBeGreaterThanOrEqual(before);
    expect(erasing.dueAt - erasing.requestedAt).toBe(ERASE_WAIT_MS);
    expect((await storeOf(one).listDevices(RUNNING)).erasing).toStrictEqual(erasing);
    // もう一度：予約は、同じ。履歴は、もう1行。
    expect(await eraseCopyOf(env, db, BY, one, NOW + 2)).toStrictEqual(erasing);
    expect(await keepCopyOf(env, db, BY, one, NOW + 3)).toBe(true);
    expect((await storeOf(one).listDevices(RUNNING)).erasing).toBeNull();
    expect(await keepCopyOf(env, db, BY, one, NOW + 4)).toBe(false);
    expect(await logged()).toStrictEqual([row(NOW + 1, 'copy-erase', one), row(NOW + 2, 'copy-erase', one), row(NOW + 3, 'copy-keep', one), row(NOW + 4, 'copy-keep', one)]);
  });

  test('本人が置いた予約を、取り消せる。管理者が置いた予約を、本人が、取り消せる（予約は、1人に1つで、だれが置いたかを、持たない）', async () => {
    const own = await storeOf(one).eraseCopy(RUNNING);
    expect(await eraseCopyOf(env, db, BY, one, NOW + 1)).toStrictEqual(own);
    expect(await keepCopyOf(env, db, BY, one, NOW + 2)).toBe(true);
    expect(await eraseCopyOf(env, db, BY, one, NOW + 3)).not.toBeNull();
    expect(await storeOf(one).keepCopy(RUNNING)).toBe(true);
    expect((await storeOf(one).listDevices(RUNNING)).erasing).toBeNull();
  });

  test('同期を止める・戻す：止めた時刻は、入れ物の時計。もう一度止めても、前の時刻。戻したら、true。止めていなければ、false。履歴は、命じた数だけ', async () => {
    const before = Date.now();
    const since = await holdSyncOf(env, db, BY, one, NOW + 1);
    expect(since).toBeGreaterThanOrEqual(before);
    expect(since).toBeLessThanOrEqual(Date.now());
    expect(await holdSyncOf(env, db, BY, one, NOW + 2)).toBe(since);
    expect((await listDevicesOf(env, db, BY, one))?.heldSince).toBe(since);
    expect((await storeOf(two).listDevices(RUNNING)).heldSince).toBeNull();
    expect(await releaseSyncOf(env, db, BY, one, NOW + 3)).toBe(true);
    expect((await listDevicesOf(env, db, BY, one))?.heldSince).toBeNull();
    expect(await releaseSyncOf(env, db, BY, one, NOW + 4)).toBe(false);
    expect(await logged()).toStrictEqual([row(NOW + 1, 'sync-hold', one), row(NOW + 2, 'sync-hold', one), row(NOW + 3, 'sync-release', one), row(NOW + 4, 'sync-release', one)]);
  });

  test('入室の前の人も、相手にできる（見るのは、アカウントがあるか、だけ。入室の欄は、見ない）', async () => {
    expect(await storeOf(two).linkDevice('device-1', RUNNING)).toBe('linked');
    expect(await unlinkDeviceOf(env, db, BY, two, 'device-1', NOW + 1)).toBe(true);
    expect(await eraseCopyOf(env, db, BY, two, NOW + 2)).not.toBeNull();
    expect(await keepCopyOf(env, db, BY, two, NOW + 3)).toBe(true);
    expect(await holdSyncOf(env, db, BY, two, NOW + 4)).not.toBeNull();
    expect(await releaseSyncOf(env, db, BY, two, NOW + 5)).toBe(true);
    expect(await logged()).toStrictEqual([row(NOW + 1, 'device-unlink', two), row(NOW + 2, 'copy-erase', two), row(NOW + 3, 'copy-keep', two), row(NOW + 4, 'sync-hold', two), row(NOW + 5, 'sync-release', two)]);
  });

  test('アカウントが無い番号では、履歴に入らず、入れ物の口も、呼ばない（外す・取り消す・戻すは、false。予約を置く・同期を止めるは、null）', async () => {
    const { called, USER } = recording();
    expect(await unlinkDeviceOf({ DB: env.DB, USER }, db, BY, 'acc-none', 'device-1', NOW)).toBe(false);
    expect(await eraseCopyOf({ DB: env.DB, USER }, db, BY, 'acc-none', NOW)).toBeNull();
    expect(await keepCopyOf({ DB: env.DB, USER }, db, BY, 'acc-none', NOW)).toBe(false);
    expect(await holdSyncOf({ DB: env.DB, USER }, db, BY, 'acc-none', NOW)).toBeNull();
    expect(await releaseSyncOf({ DB: env.DB, USER }, db, BY, 'acc-none', NOW)).toBe(false);
    expect(called).toStrictEqual([]);
    expect(await logged()).toStrictEqual([]);
  });

  test('相手は、渡した番号の人（管理者の番号の入れ物は、呼ばない）。履歴の「だれが」は、管理者の印の番号。入れ物の口には、渡された値で読んだ、止める切り替えが渡る', async () => {
    const { asked, called, USER } = recording();
    expect(await unlinkDeviceOf({ DB: env.DB, USER }, db, BY, one, 'device-7', NOW + 1)).toBe(true);
    expect(await eraseCopyOf({ DB: env.DB, USER, CUTS: env.CUTS, HALT: 'site' }, db, BY, one, NOW + 2)).toStrictEqual({ requestedAt: 1, dueAt: 2 });
    expect(await keepCopyOf({ DB: env.DB, USER, CUTS: env.CUTS, HALT: 'later' }, db, BY, two, NOW + 3)).toBe(true);
    expect(await holdSyncOf({ DB: env.DB, USER, HALT: 'site' }, db, BY, two, NOW + 4)).toBe(3);
    expect(await releaseSyncOf({ DB: env.DB, USER }, db, BY, one, NOW + 5)).toBe(true);
    expect(asked).toStrictEqual([one, one, two, two, one]);
    expect(called).toStrictEqual([
      ['unlink', 'device-7', { halted: false }],
      // 予約を置く前に、もう置いてある予約の時刻を、一覧で読む（DK-0083）。
      ['list', { halted: true }],
      ['erase', { halted: true }],
      // 取り消す前に、置いてある予約の時刻を、一覧で読む（DK-0083）。
      ['list', { halted: false }],
      ['keep', { halted: false }],
      ['hold', { halted: true }],
      ['release', { halted: false }],
    ]);
    expect(await logged()).toStrictEqual([row(NOW + 1, 'device-unlink', one), row(NOW + 2, 'copy-erase', one), row(NOW + 3, 'copy-keep', two), row(NOW + 4, 'sync-hold', two), row(NOW + 5, 'sync-release', one)]);
  });

  test('管理者の値が、入口の作った値そのものでなければ（名乗らせた値・写した値）、投げて、履歴にも、入らず、入れ物の束も、引かない', async () => {
    const { asked, called, USER } = recording();
    for (const forged of [{ account: 'acc-admin' } as Admin, { ...BY } as Admin]) {
      await expect(listDevicesOf({ DB: env.DB, USER }, db, forged, one)).rejects.toThrow('admin is not checked');
      await expect(unlinkDeviceOf({ DB: env.DB, USER }, db, forged, one, 'device-1', NOW)).rejects.toThrow('admin is not checked');
      await expect(eraseCopyOf({ DB: env.DB, USER }, db, forged, one, NOW)).rejects.toThrow('admin is not checked');
      await expect(keepCopyOf({ DB: env.DB, USER }, db, forged, one, NOW)).rejects.toThrow('admin is not checked');
      await expect(holdSyncOf({ DB: env.DB, USER }, db, forged, one, NOW)).rejects.toThrow('admin is not checked');
      await expect(releaseSyncOf({ DB: env.DB, USER }, db, forged, one, NOW)).rejects.toThrow('admin is not checked');
    }
    expect(asked).toStrictEqual([]);
    expect(called).toStrictEqual([]);
    expect(await logged()).toStrictEqual([]);
  });

  test('入れ物の束が無ければ、投げて、履歴にも、入らない', async () => {
    await expect(listDevicesOf({}, db, BY, one)).rejects.toThrow('user stores are not bound');
    await expect(unlinkDeviceOf({}, db, BY, one, 'device-1', NOW)).rejects.toThrow('user stores are not bound');
    await expect(eraseCopyOf(undefined, db, BY, one, NOW)).rejects.toThrow('user stores are not bound');
    await expect(keepCopyOf({}, db, BY, one, NOW)).rejects.toThrow('user stores are not bound');
    await expect(holdSyncOf({}, db, BY, one, NOW)).rejects.toThrow('user stores are not bound');
    await expect(releaseSyncOf({}, db, BY, one, NOW)).rejects.toThrow('user stores are not bound');
    expect(await logged()).toStrictEqual([]);
  });
});

test('型：受け取るのは、パスキーの確かめが効いている管理者（Admin）だけ', () => {
  const login = { account: 'acc-admin' } as AdminLogin;
  // 道の中身は、動かさない（型の確かめだけ）。
  const never = (): void => {
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    void listDevicesOf(env, db, login, one);
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    void unlinkDeviceOf(env, db, login, one, 'device-1', NOW);
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    void eraseCopyOf(env, db, login, one, NOW);
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    void keepCopyOf(env, db, login, one, NOW);
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    void holdSyncOf(env, db, login, one, NOW);
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    void releaseSyncOf(env, db, login, one, NOW);
    // @ts-expect-error アカウントの番号だけ（文字）は、渡せない。
    void keepCopyOf(env, db, 'acc-admin', one, NOW);
  };
  expect(never).toBeTypeOf('function');
});
