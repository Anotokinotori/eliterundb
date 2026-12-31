import { edit, FIRST_TIMES_ID, incoming, type MemoryDevice, newDeviceMeta, newMemoryDevice, outgoing, requestOf, SYNC_KINDS, type SyncResponse, syncResponseSchema } from '@eliterundb/sync';
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { type FakeStops, HALTED, RUNNING, stoppedDb, UNSURE } from '../fake-stops.ts';
import { migrate } from '../shared/db.ts';
import { DEVICE_LIMIT } from './devices.ts';
import { ERASE_WAIT_MS, ERASE_WATCH_MS, ERASED_TABLES, Erasure, ringAt } from './erasure.ts';
import type { HaltSeen, SyncReply } from './stores.ts';
import type { UserStore } from './user-store.ts';

// 利用者ごとの入れ物（本物の Durable Object）の、サーバーの写しを消す予約（DK-0079）。
// 道（api.ts）を通した確かめは、api-devices.test.ts。表の形の版は、devices.test.ts。
// 入れ物の時計（`Date.now`）は、にせもの。目覚ましは、実行環境の本物（鳴らすのは、試験の道具。時刻は、見ずに、すぐ鳴らす）。
// にせの時刻は、本物の今より、ずっと先に置く（掛けた目覚ましが、試験のあいだに、ひとりでに鳴らないように）。
// 止める切り替え（DK-0065）は、入れ物に渡された値（`env`）を、試験が差し替えて、試す（`halting`）。差し替えないあいだは、
// 実行環境の縛りのまま（手元の秘密のファイルに `HALT` を書いていると、ここの試験は、その値で動く）。
// 呼ぶ側が読んだ切り替え（管理者の道が、口に渡す値。DK-0080）は、口に、じかに渡して、試す（道を通した確かめは、api-admin-copies.test.ts）。

const T0 = 4_000_000_000_000;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
let now = T0;

beforeEach(() => {
  now = T0;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(() => {
  vi.restoreAllMocks();
});

let names = 0;
/** 新しい、空の入れ物。 */
const fresh = () => {
  names += 1;
  return env.USER.get(env.USER.idFromName(`erasure-${names}`));
};
type Stub = ReturnType<typeof fresh>;

const bytesOf = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const UNLINKED = { ok: false, code: 'unlinked' };
const answerOf = (reply: SyncReply): SyncResponse => {
  if (!reply.ok) throw new Error(`refused: ${reply.code}`);
  return syncResponseSchema.parse(JSON.parse(reply.text));
};
/** 模型の端末で、1往復する（要求を作る → 入れ物 → 答えを当てる）。 */
async function exchange(stub: Stub, device: MemoryDevice): Promise<{ device: MemoryDevice; response: SyncResponse }> {
  const out = outgoing(SYNC_KINDS, device);
  const response = answerOf(await stub.sync(bytesOf(out.request), RUNNING));
  return { device: incoming(SYNC_KINDS, out.device, out.request, response), response };
}
const marksOf = (device: MemoryDevice) => device.items.get(`firstTimes/${FIRST_TIMES_ID}`)?.value;
const marked = (name: string, marks: string[]) => edit(SYNC_KINDS, newMemoryDevice(name), 'firstTimes', FIRST_TIMES_ID, { marks });

/** 入れ物の表の、行の数と、台帳の行の中身と、掛けてある目覚まし。 */
const insideOf = (stub: Stub) =>
  runInDurableObject(stub, async (_instance, state) => {
    const sql = state.storage.sql;
    const count = (table: string) => sql.exec<{ n: number }>(`SELECT count(*) AS n FROM ${table}`).one().n;
    return {
      ledger: sql.exec<{ body: string }>('SELECT body FROM sync_ledger').toArray()[0]?.body ?? null,
      groups: count('sync_groups'),
      devices: count('sync_devices'),
      erasure: sql.exec('SELECT id, requested_at, due_at FROM copy_erasure').toArray(),
      alarm: await state.storage.getAlarm(),
    };
  });
const EMPTY = { ledger: null, groups: 0, devices: 0, erasure: [], alarm: null };

/**
 * 入れ物に渡された値の、止める切り替え（`HALT`）を、差し替える（載せた先で、秘密を変えることに当たる）。
 * undefined は、値が無い。入れ物が、メモリから降りるまで、効く。
 */
const halting = (stub: Stub, value: unknown) =>
  runInDurableObject<UserStore, void>(stub, (instance) => {
    const held = instance as unknown as { env: Record<string, unknown> };
    held.env = { ...held.env, HALT: value };
  });

/** 端末を2つつないで、1つめが、印を1つ送った入れ物。 */
async function synced(): Promise<{ stub: Stub; device: MemoryDevice }> {
  const stub = fresh();
  for (const name of ['device-1', 'device-2']) expect(await stub.linkDevice(name, RUNNING)).toBe('linked');
  const { device, response } = await exchange(stub, marked('device-1', ['tour.done']));
  expect(response).toMatchObject({ status: 'ok', cursor: 1, results: [{ outcome: 'applied' }] });
  return { stub, device };
}

describe('写しを消す予約（Erasure）', () => {
  const inStore = <T>(run: (erasure: Erasure, sql: SqlStorage, storage: DurableObjectStorage) => T): Promise<T> =>
    runInDurableObject(fresh(), (_instance, state) => run(new Erasure(state.storage), state.storage.sql, state.storage));
  const rows = (sql: SqlStorage) => sql.exec('SELECT id, requested_at, due_at FROM copy_erasure').toArray();

  test('空ける間は、7日', () => {
    expect(ERASE_WAIT_MS).toBe(604_800_000);
    expect(ERASE_WAIT_MS).toBe(7 * DAY);
  });

  test('見に来る間隔は、1時間。次に鳴らす時刻は、期限か、今から1時間あとの、早いほう', () => {
    expect(ERASE_WATCH_MS).toBe(3_600_000);
    const erasing = { requestedAt: 0, dueAt: 10 * HOUR };
    expect(ringAt(erasing, 0)).toBe(HOUR);
    expect(ringAt(erasing, 9 * HOUR - 1)).toBe(10 * HOUR - 1);
    expect(ringAt(erasing, 9 * HOUR)).toBe(10 * HOUR);
    expect(ringAt(erasing, 9 * HOUR + 1)).toBe(10 * HOUR);
    expect(ringAt(erasing, 10 * HOUR - 1)).toBe(10 * HOUR);
    // 期限が来ている・過ぎている（分からずに、消さなかった）：過ぎた時刻には、掛けない。
    expect(ringAt(erasing, 10 * HOUR)).toBe(11 * HOUR);
    expect(ringAt(erasing, 30 * HOUR)).toBe(31 * HOUR);
  });

  test('始めは、無い。置くと、選んだ時刻と、7日あとの、消す時刻。もう一度置いても、何も変わらない（期限を、延ばさない）', async () => {
    await inStore((erasure, sql) => {
      expect(erasure.pending()).toBeNull();
      expect(rows(sql)).toStrictEqual([]);
      expect(erasure.request(1_000)).toStrictEqual({ requestedAt: 1_000, dueAt: 1_000 + ERASE_WAIT_MS });
      expect(erasure.pending()).toStrictEqual({ requestedAt: 1_000, dueAt: 1_000 + ERASE_WAIT_MS });
      expect(erasure.request(9_000_000)).toStrictEqual({ requestedAt: 1_000, dueAt: 1_000 + ERASE_WAIT_MS });
      expect(rows(sql)).toStrictEqual([{ id: 1, requested_at: 1_000, due_at: 1_000 + ERASE_WAIT_MS }]);
    });
  });

  test('取り消すと、行が消える（true）。無ければ、何も変えずに、false。取り消したあとに置くと、新しい時刻', async () => {
    await inStore((erasure, sql) => {
      expect(erasure.cancel()).toBe(false);
      erasure.request(1_000);
      expect(erasure.cancel()).toBe(true);
      expect(erasure.pending()).toBeNull();
      expect(rows(sql)).toStrictEqual([]);
      expect(erasure.cancel()).toBe(false);
      expect(erasure.request(5_000)).toStrictEqual({ requestedAt: 5_000, dueAt: 5_000 + ERASE_WAIT_MS });
    });
  });

  test('後ろへずらす：消す時刻を、渡した時刻にする。もう、それより後ろなら、何も変えない（前へは、動かさない）。選んだ時刻は、変えない。予約が無ければ、何も置かない', async () => {
    await inStore((erasure, sql) => {
      expect(erasure.postpone(5_000)).toBeNull();
      expect(rows(sql)).toStrictEqual([]);
      erasure.request(1_000);
      const due = 1_000 + ERASE_WAIT_MS;
      expect(erasure.postpone(due - 1)).toStrictEqual({ requestedAt: 1_000, dueAt: due });
      expect(erasure.postpone(due)).toStrictEqual({ requestedAt: 1_000, dueAt: due });
      expect(rows(sql)).toStrictEqual([{ id: 1, requested_at: 1_000, due_at: due }]);
      expect(erasure.postpone(due + 1)).toStrictEqual({ requestedAt: 1_000, dueAt: due + 1 });
      expect(rows(sql)).toStrictEqual([{ id: 1, requested_at: 1_000, due_at: due + 1 }]);
      expect(erasure.postpone(due + 9_000)).toStrictEqual({ requestedAt: 1_000, dueAt: due + 9_000 });
      expect(erasure.postpone(due + 1)).toStrictEqual({ requestedAt: 1_000, dueAt: due + 9_000 });
      expect(rows(sql)).toStrictEqual([{ id: 1, requested_at: 1_000, due_at: due + 9_000 }]);
    });
  });

  test('消すのは、決めた表（同期の台帳・まとまり・つないだ端末と手がかり・予約）の行の全部。表と、表の形の版は、残る', async () => {
    await inStore((erasure, sql) => {
      sql.exec(`INSERT INTO sync_ledger (id, body) VALUES (1, '{}')`);
      for (const n of [1, 2, 3]) sql.exec(`INSERT INTO sync_groups (n, toc, body) VALUES (?, '[]', '')`, n);
      for (const name of ['a', 'b']) sql.exec(`INSERT INTO sync_devices (name, linked_at) VALUES (?, 1)`, name);
      sql.exec(`INSERT INTO sync_device_traits (name, kind) VALUES ('a', 'pc')`);
      erasure.request(1_000);
      erasure.erase();
      for (const table of ERASED_TABLES) expect(sql.exec(`SELECT count(*) AS n FROM ${table}`).one(), table).toStrictEqual({ n: 0 });
      expect(sql.exec('SELECT version FROM schema_version').toArray()).toStrictEqual([{ version: 6 }]);
      // 何も無い入れ物で呼んでも、同じ（投げない）。
      erasure.erase();
      expect(erasure.pending()).toBeNull();
    });
  });

  test('消す表は、入れ物の表の全部（表の形の版の表・同期を止める印の表・前の時点に戻した印と、写しを消した時刻の表を、除く）。表を足したら、消すか、残すかを、ここで決める', async () => {
    await inStore((_erasure, sql) => {
      const tables = sql
        .exec<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY name`)
        .toArray()
        .map((row) => row.name);
      /** 消さずに、残す表。 */
      const kept = ['copy_erased', 'copy_mark', 'schema_version', 'sync_hold'];
      expect([...ERASED_TABLES, ...kept].sort()).toStrictEqual(tables);
    });
  });

  test('消す途中で止まったら、何も消えない（1回の書き込み）', async () => {
    await inStore((_erasure, sql, storage) => {
      sql.exec(`INSERT INTO sync_ledger (id, body) VALUES (1, '{}')`);
      sql.exec(`INSERT INTO sync_groups (n, toc, body) VALUES (1, '[]', '')`);
      sql.exec(`INSERT INTO sync_devices (name, linked_at) VALUES ('a', 1)`);
      sql.exec(`INSERT INTO sync_device_traits (name, kind) VALUES ('a', 'pc')`);
      sql.exec(`INSERT INTO copy_erasure (id, requested_at, due_at) VALUES (1, 1, 2)`);
      for (let failAt = 1; failAt <= ERASED_TABLES.length; failAt++) {
        let deletes = 0;
        const exec = (query: string, ...bindings: unknown[]): unknown => {
          if (query.startsWith('DELETE') && ++deletes === failAt) throw new Error('stopped');
          return sql.exec(query, ...bindings);
        };
        const breaking = { sql: { exec }, transactionSync: <T>(run: () => T): T => storage.transactionSync(run) } as unknown as DurableObjectStorage;
        expect(() => {
          new Erasure(breaking).erase();
        }, String(failAt)).toThrow('stopped');
        for (const table of ERASED_TABLES) expect(sql.exec(`SELECT count(*) AS n FROM ${table}`).one(), `${failAt} ${table}`).toStrictEqual({ n: 1 });
      }
    });
  });
});

describe('入れ物の口（UserStore）：写しを消す予約を、置く・取り消す', () => {
  test('置くと、予約と、1時間あとの目覚まし。その場では、何も消さない（写しも、つないだ端末も、そのまま）。一覧の答えに、予約が載る', async () => {
    const { stub } = await synced();
    const before = await insideOf(stub);
    expect(before).toMatchObject({ groups: 1, devices: 2, erasure: [], alarm: null });
    expect(await stub.eraseCopy(RUNNING)).toStrictEqual({ requestedAt: T0, dueAt: T0 + ERASE_WAIT_MS });
    expect(await insideOf(stub)).toStrictEqual({ ...before, erasure: [{ id: 1, requested_at: T0, due_at: T0 + ERASE_WAIT_MS }], alarm: T0 + ERASE_WATCH_MS });
    const listed = await stub.listDevices(RUNNING);
    expect(listed.erasing).toStrictEqual({ requestedAt: T0, dueAt: T0 + ERASE_WAIT_MS });
    expect(listed.devices.map((row) => row.device)).toStrictEqual(['device-1', 'device-2']);
    expect(listed.limit).toBe(DEVICE_LIMIT);
  });

  test('もう一度置いても、予約は、変わらない（選んだ時刻も、消す時刻も、前のまま）。目覚ましは、そこから1時間あとに、掛け直す', async () => {
    const { stub } = await synced();
    const first = await stub.eraseCopy(RUNNING);
    const inside = await insideOf(stub);
    now = T0 + 3 * DAY;
    expect(await stub.eraseCopy(RUNNING)).toStrictEqual(first);
    expect(await insideOf(stub)).toStrictEqual({ ...inside, alarm: T0 + 3 * DAY + ERASE_WATCH_MS });
  });

  test('何も無い入れ物（同期したことが無い人）でも、置ける。取り消せる', async () => {
    const stub = fresh();
    expect(await stub.eraseCopy(RUNNING)).toStrictEqual({ requestedAt: T0, dueAt: T0 + ERASE_WAIT_MS });
    expect(await insideOf(stub)).toStrictEqual({ ...EMPTY, erasure: [{ id: 1, requested_at: T0, due_at: T0 + ERASE_WAIT_MS }], alarm: T0 + ERASE_WATCH_MS });
    expect(await stub.keepCopy(RUNNING)).toBe(true);
    expect(await insideOf(stub)).toStrictEqual(EMPTY);
  });

  test('予約があるあいだ、同期の要求は、どの端末のものも、unlinked（同期の表を、読まない・書かない）。読めない要求は、bad-request', async () => {
    const { stub, device } = await synced();
    await stub.eraseCopy(RUNNING);
    const before = await insideOf(stub);
    // 何も送らない要求・変更を載せた要求・つないでいない端末の要求。
    expect(await stub.sync(bytesOf(requestOf(newDeviceMeta('device-2'))), RUNNING)).toStrictEqual(UNLINKED);
    expect(await stub.sync(bytesOf(outgoing(SYNC_KINDS, edit(SYNC_KINDS, device, 'firstTimes', FIRST_TIMES_ID, { marks: ['tour.done', 'tour.second'] })).request), RUNNING)).toStrictEqual(UNLINKED);
    expect(await stub.sync(bytesOf(requestOf(newDeviceMeta('stranger'))), RUNNING)).toStrictEqual(UNLINKED);
    expect(await stub.sync(new TextEncoder().encode('{'), RUNNING)).toStrictEqual({ ok: false, code: 'bad-request' });
    expect(await insideOf(stub)).toStrictEqual(before);
    // 同期の表に、文を出していない。
    const queries: string[] = [];
    await runInDurableObject(stub, (_instance, state) => {
      const real = state.storage.sql.exec.bind(state.storage.sql);
      state.storage.sql.exec = ((query: string, ...bindings: unknown[]) => {
        queries.push(query);
        return real(query, ...bindings);
      }) as typeof state.storage.sql.exec;
    });
    expect(await stub.sync(bytesOf(requestOf(newDeviceMeta('device-1'))), RUNNING)).toStrictEqual(UNLINKED);
    await runInDurableObject(stub, (_instance, state) => {
      Reflect.deleteProperty(state.storage.sql, 'exec');
    });
    expect(queries).toStrictEqual(['SELECT requested_at, due_at FROM copy_erasure WHERE id = 1']);
  });

  test('予約があるあいだ、つなぐ口は、端末を足さずに、erasing（もう一覧にある端末でも）。外すのは、できる', async () => {
    const { stub } = await synced();
    await stub.eraseCopy(RUNNING);
    expect(await stub.linkDevice('device-3', RUNNING)).toBe('erasing');
    expect(await stub.linkDevice('device-1', RUNNING)).toBe('erasing');
    expect((await stub.listDevices(RUNNING)).devices.map((row) => row.device)).toStrictEqual(['device-1', 'device-2']);
    expect(await stub.unlinkDevice('device-2', RUNNING)).toBe(true);
    expect(await stub.unlinkDevice('device-2', RUNNING)).toBe(false);
    expect((await stub.listDevices(RUNNING)).devices.map((row) => row.device)).toStrictEqual(['device-1']);
    expect((await stub.listDevices(RUNNING)).erasing).toStrictEqual({ requestedAt: T0, dueAt: T0 + ERASE_WAIT_MS });
  });

  test('取り消すと、予約も、目覚ましも、消える。写しも、つないだ端末も、前のまま：端末は、見比べ直さずに、続きから、同期できる', async () => {
    const { stub, device } = await synced();
    const before = await insideOf(stub);
    await stub.eraseCopy(RUNNING);
    now = T0 + 6 * DAY;
    expect(await stub.keepCopy(RUNNING)).toBe(true);
    expect(await insideOf(stub)).toStrictEqual(before);
    expect((await stub.listDevices(RUNNING)).erasing).toBeNull();
    // 送ってあった端末：続きから（見比べ直し〔resync〕に、ならない）。
    const next = await exchange(stub, edit(SYNC_KINDS, device, 'firstTimes', FIRST_TIMES_ID, { marks: ['tour.done', 'tour.second'] }));
    expect(next.response).toMatchObject({ status: 'ok', cursor: 2, results: [{ outcome: 'applied' }] });
    // もう1つの端末：写しを、受け取れる。
    const other = await exchange(stub, newMemoryDevice('device-2'));
    expect(other.response).toMatchObject({ status: 'ok', cursor: 2 });
    expect(marksOf(other.device)).toStrictEqual({ marks: ['tour.done', 'tour.second'] });
    expect(await stub.linkDevice('device-3', RUNNING)).toBe('linked');
    // もう一度取り消しても、何も無い。
    expect(await stub.keepCopy(RUNNING)).toBe(false);
  });

  test('予約が無ければ、取り消しは、false（何も変えない）', async () => {
    const { stub } = await synced();
    const before = await insideOf(stub);
    expect(await stub.keepCopy(RUNNING)).toBe(false);
    expect(await insideOf(stub)).toStrictEqual(before);
    const empty = fresh();
    expect(await empty.keepCopy(RUNNING)).toBe(false);
    expect(await insideOf(empty)).toStrictEqual(EMPTY);
  });

  test('取り消したあとに、置き直すと、新しい予約（選んだ時刻から、7日）', async () => {
    const { stub } = await synced();
    await stub.eraseCopy(RUNNING);
    now = T0 + 5 * DAY;
    expect(await stub.keepCopy(RUNNING)).toBe(true);
    now = T0 + 6 * DAY;
    expect(await stub.eraseCopy(RUNNING)).toStrictEqual({ requestedAt: T0 + 6 * DAY, dueAt: T0 + 13 * DAY });
    expect((await insideOf(stub)).alarm).toBe(T0 + 6 * DAY + ERASE_WATCH_MS);
    // 前の予約の期限（7日め）では、消えない。
    now = T0 + 7 * DAY;
    expect((await stub.listDevices(RUNNING)).devices).toHaveLength(2);
    expect((await insideOf(stub)).groups).toBe(1);
  });

  test('予約は、入れ物ごと（ほかの人の予約は、こちらに、効かない）', async () => {
    const one = await synced();
    const two = await synced();
    await one.stub.eraseCopy(RUNNING);
    expect((await two.stub.listDevices(RUNNING)).erasing).toBeNull();
    expect((await exchange(two.stub, two.device)).response).toMatchObject({ status: 'ok' });
    now = T0 + ERASE_WAIT_MS;
    expect(await runDurableObjectAlarm(one.stub)).toBe(true);
    expect(await insideOf(one.stub)).toStrictEqual(EMPTY);
    expect(await insideOf(two.stub)).toMatchObject({ groups: 1, devices: 2, erasure: [], alarm: null });
  });
});

describe('入れ物の口（UserStore）：期限が来たら、消す', () => {
  test('目覚ましが、期限に鳴ると、写しも、つないだ端末も、予約も、消える（目覚ましも、残らない）', async () => {
    const { stub } = await synced();
    await stub.eraseCopy(RUNNING);
    now = T0 + ERASE_WAIT_MS;
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await insideOf(stub)).toStrictEqual(EMPTY);
    expect(await stub.listDevices(RUNNING)).toStrictEqual({ devices: [], limit: DEVICE_LIMIT, erasing: null, heldSince: null });
    // もう、鳴らすものは、無い。
    expect(await runDurableObjectAlarm(stub)).toBe(false);
  });

  test('目覚ましが、期限の前に鳴ったら、消さずに、掛け直す（1時間あと。期限のほうが近ければ、期限）', async () => {
    const { stub } = await synced();
    await stub.eraseCopy(RUNNING);
    const before = await insideOf(stub);
    expect(before.alarm).toBe(T0 + ERASE_WATCH_MS);
    now = T0 + ERASE_WATCH_MS;
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await insideOf(stub)).toStrictEqual({ ...before, alarm: T0 + 2 * ERASE_WATCH_MS });
    now = T0 + ERASE_WAIT_MS - ERASE_WATCH_MS - 1;
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await insideOf(stub)).toStrictEqual({ ...before, alarm: T0 + ERASE_WAIT_MS - 1 });
    now = T0 + ERASE_WAIT_MS - 1;
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await insideOf(stub)).toStrictEqual({ ...before, alarm: T0 + ERASE_WAIT_MS });
  });

  test('期限の1ミリ秒前までは、消さない。期限の時刻からは、消す', async () => {
    const { stub } = await synced();
    await stub.eraseCopy(RUNNING);
    now = T0 + ERASE_WAIT_MS - 1;
    expect((await stub.listDevices(RUNNING)).erasing).toStrictEqual({ requestedAt: T0, dueAt: T0 + ERASE_WAIT_MS });
    expect(await insideOf(stub)).toMatchObject({ groups: 1, devices: 2 });
    now = T0 + ERASE_WAIT_MS;
    expect(await stub.listDevices(RUNNING)).toStrictEqual({ devices: [], limit: DEVICE_LIMIT, erasing: null, heldSince: null });
    expect(await insideOf(stub)).toStrictEqual(EMPTY);
  });

  test('目覚ましが鳴らなくても、期限のあとに、最初に呼ばれた口が、消す（一覧・つなぐ・外す・同期の要求・予約を置く・取り消す）', async () => {
    const calls: readonly [string, (stub: Stub) => Promise<unknown>, unknown, Partial<Awaited<ReturnType<typeof insideOf>>>][] = [
      ['一覧', (stub) => stub.listDevices(RUNNING), { devices: [], limit: DEVICE_LIMIT, erasing: null, heldSince: null }, EMPTY],
      // 消したあとの、新しい一覧に、足す。
      ['つなぐ', (stub) => stub.linkDevice('device-9', RUNNING), 'linked', { ...EMPTY, devices: 1 }],
      ['外す', (stub) => stub.unlinkDevice('device-1', RUNNING), false, EMPTY],
      // つないであった端末も、一覧ごと消えているので、つながれていない。
      ['同期の要求', (stub) => stub.sync(bytesOf(requestOf(newDeviceMeta('device-1'))), RUNNING), UNLINKED, EMPTY],
      // 前の予約を片付けてから、新しい予約を置く（何も無い入れ物に）。
      [
        '予約を置く',
        (stub) => stub.eraseCopy(RUNNING),
        { requestedAt: T0 + 8 * DAY, dueAt: T0 + 15 * DAY },
        { ...EMPTY, erasure: [{ id: 1, requested_at: T0 + 8 * DAY, due_at: T0 + 15 * DAY }], alarm: T0 + 8 * DAY + ERASE_WATCH_MS },
      ],
      // 期限が来ていた予約は、取り消せない（消したものは、戻らない）。
      ['取り消す', (stub) => stub.keepCopy(RUNNING), false, EMPTY],
    ];
    for (const [name, call, answer, inside] of calls) {
      now = T0;
      const { stub } = await synced();
      await stub.eraseCopy(RUNNING);
      // 目覚ましを、外しておく（鳴らなかったことにする）。
      await runInDurableObject(stub, (_instance, state) => state.storage.deleteAlarm());
      now = T0 + 8 * DAY;
      expect(await call(stub), name).toStrictEqual(answer);
      expect(await insideOf(stub), name).toStrictEqual(inside);
    }
  });

  test('読めない同期の要求は、期限のあとでも、何も消さない（次の、読める呼び出しが、消す）', async () => {
    const { stub } = await synced();
    await stub.eraseCopy(RUNNING);
    const before = await insideOf(stub);
    now = T0 + 8 * DAY;
    expect(await stub.sync(new TextEncoder().encode('{'), RUNNING)).toStrictEqual({ ok: false, code: 'bad-request' });
    expect(await insideOf(stub)).toStrictEqual(before);
    expect(await stub.sync(bytesOf(requestOf(newDeviceMeta('device-1'))), RUNNING)).toStrictEqual(UNLINKED);
    expect(await insideOf(stub)).toStrictEqual(EMPTY);
  });

  test('予約があるあいだは、口が呼ばれるたびに、目覚ましを、掛け直す（1時間あと。期限のほうが近ければ、期限。失われていても、戻る）。予約が無ければ、掛けない', async () => {
    const calls: readonly [string, (stub: Stub) => Promise<unknown>][] = [
      ['一覧', (stub) => stub.listDevices(RUNNING)],
      ['つなぐ', (stub) => stub.linkDevice('device-9', RUNNING)],
      ['外す', (stub) => stub.unlinkDevice('device-2', RUNNING)],
      ['同期の要求', (stub) => stub.sync(bytesOf(requestOf(newDeviceMeta('device-1'))), RUNNING)],
      ['予約を置く', (stub) => stub.eraseCopy(RUNNING)],
    ];
    for (const [name, call] of calls) {
      now = T0;
      const { stub } = await synced();
      // 予約が無いあいだは、掛けない（予約を置く口は、除く）。
      if (name !== '予約を置く') {
        await call(stub);
        expect((await insideOf(stub)).alarm, name).toBeNull();
      }
      await stub.eraseCopy(RUNNING);
      await runInDurableObject(stub, (_instance, state) => state.storage.deleteAlarm());
      expect((await insideOf(stub)).alarm, name).toBeNull();
      now = T0 + DAY;
      await call(stub);
      expect((await insideOf(stub)).alarm, name).toBe(T0 + DAY + ERASE_WATCH_MS);
      now = T0 + ERASE_WAIT_MS - 1;
      await call(stub);
      expect((await insideOf(stub)).alarm, name).toBe(T0 + ERASE_WAIT_MS);
    }
  });

  test('消したあとに、つなぎ直した端末は、見比べ直して、手元の全部を、新しい写しに送り直す（消す前の写しの中身は、戻らない）', async () => {
    const { stub, device } = await synced();
    // 2つめの端末だけが知っている印は、無い。サーバーにだけある1件も、無い（消したら、どの端末の手元にも無いものは、戻らない）。
    const ledger = (await insideOf(stub)).ledger;
    await stub.eraseCopy(RUNNING);
    now = T0 + ERASE_WAIT_MS;
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    // つなぎ直すまでは、受けない（同期の表も、出来ない）。
    expect(await stub.sync(bytesOf(outgoing(SYNC_KINDS, device).request), RUNNING)).toStrictEqual(UNLINKED);
    expect(await insideOf(stub)).toStrictEqual(EMPTY);
    expect(await stub.linkDevice('device-1', RUNNING)).toBe('linked');
    const again = await exchange(stub, device);
    expect(again.response).toMatchObject({ status: 'resync', why: 'epoch' });
    let current = again.device;
    for (let turns = 0; turns < 5; turns++) {
      const turn = await exchange(stub, current);
      current = turn.device;
      if (turn.response.status === 'ok' && !turn.response.more && outgoing(SYNC_KINDS, current).request.changes.length === 0) break;
    }
    expect(marksOf(current)).toStrictEqual({ marks: ['tour.done'] });
    // 新しい写しは、新しい世代（前の台帳とは、別のもの）。あとからつないだ端末が、受け取れる。
    const after = await insideOf(stub);
    expect(after.ledger).not.toBeNull();
    expect(JSON.parse(after.ledger ?? '{}').meta.epoch).not.toBe(JSON.parse(ledger ?? '{}').meta.epoch);
    expect(await stub.linkDevice('device-5', RUNNING)).toBe('linked');
    const fetched = await exchange(stub, newMemoryDevice('device-5'));
    expect(marksOf(fetched.device)).toStrictEqual({ marks: ['tour.done'] });
  });

  test('目覚ましは、予約が無ければ、何もしない。中で落ちたら、決まった文の例外で、何も消えていない（次に鳴れば、消す）。記録には、種類の名前と、位置だけ', async () => {
    const { stub } = await synced();
    const before = await insideOf(stub);
    await runInDurableObject<UserStore, void>(stub, (instance) => instance.alarm());
    expect(await insideOf(stub)).toStrictEqual(before);
    await stub.eraseCopy(RUNNING);
    const reserved = await insideOf(stub);
    now = T0 + ERASE_WAIT_MS;
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const SECRET = 'ここの文字は、どこにも出ない';
    const thrown = await runInDurableObject<UserStore, unknown>(stub, async (instance, state) => {
      const real = state.storage.sql.exec.bind(state.storage.sql);
      // 消す文の、3つめで、落とす。
      let deletes = 0;
      state.storage.sql.exec = ((query: string, ...bindings: unknown[]) => {
        if (query.startsWith('DELETE') && ++deletes === 3) throw new TypeError(SECRET);
        return real(query, ...bindings);
      }) as typeof state.storage.sql.exec;
      try {
        await instance.alarm();
        return null;
      } catch (error) {
        return error;
      } finally {
        Reflect.deleteProperty(state.storage.sql, 'exec');
      }
    });
    if (!(thrown instanceof Error)) throw new Error('not thrown');
    expect(thrown.message).toBe('failed');
    expect(String(thrown.stack)).not.toContain(SECRET);
    expect(logged.mock.calls.map((call) => call.slice(0, 2))).toStrictEqual([['user store failed', 'TypeError']]);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(SECRET);
    // 落ちた目覚ましは、何も消していない（予約も、目覚ましも、そのまま）。次に鳴れば、消す。
    expect(await insideOf(stub)).toStrictEqual(reserved);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await insideOf(stub)).toStrictEqual(EMPTY);
  });
});

describe('入れ物の口（UserStore）：止める切り替え（DK-0065）が、本人が取り消すのに通る道の、どれかを止めているあいだは、消さない', () => {
  /** 取り消すのに通る道の、どれかが、断られる値（api-devices.test.ts が、道のほうを見る）。 */
  const STOPPING: readonly unknown[] = ['site', 'all', 'sync', 'ＳＹＮＣ', 'admin sync', 'later sync', 'withdrawal', 'login', 'session', 'later, login', 'nope', 'off sync', 7];
  /** どの道も、通る値。 */
  const PASSING: readonly unknown[] = [undefined, '', 'off', 'later', 'admin health'];

  test('止まる値のあいだは、期限に鳴っても、消さない。消す時刻を、そこから7日あとへずらして、1時間あとに、また見る。止まらない値では、期限に、消す', async () => {
    for (const value of [...STOPPING, ...PASSING]) {
      const name = `HALT=${String(value)}`;
      now = T0;
      const { stub } = await synced();
      await stub.eraseCopy(RUNNING);
      const reserved = await insideOf(stub);
      await halting(stub, value);
      now = T0 + ERASE_WAIT_MS;
      expect(await runDurableObjectAlarm(stub), name).toBe(true);
      if (PASSING.includes(value)) {
        expect(await insideOf(stub), name).toStrictEqual(EMPTY);
        continue;
      }
      expect(await insideOf(stub), name).toStrictEqual({ ...reserved, erasure: [{ id: 1, requested_at: T0, due_at: T0 + 2 * ERASE_WAIT_MS }], alarm: T0 + ERASE_WAIT_MS + ERASE_WATCH_MS });
      // 期限を、ずっと過ぎてから鳴っても、同じ（そこから、7日）。
      now = T0 + 30 * DAY;
      expect(await runDurableObjectAlarm(stub), name).toBe(true);
      expect(await insideOf(stub), name).toStrictEqual({ ...reserved, erasure: [{ id: 1, requested_at: T0, due_at: T0 + 37 * DAY }], alarm: T0 + 30 * DAY + ERASE_WATCH_MS });
    }
  });

  test('期限の前に見たときも、ずらす（止まっているのを、最後に見た時から、7日）。解けたあとは、もとの期限では、消えない。新しい期限に、消える', async () => {
    const { stub } = await synced();
    await stub.eraseCopy(RUNNING);
    const reserved = await insideOf(stub);
    await halting(stub, 'sync');
    now = T0 + 2 * DAY;
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await insideOf(stub)).toStrictEqual({ ...reserved, erasure: [{ id: 1, requested_at: T0, due_at: T0 + 9 * DAY }], alarm: T0 + 2 * DAY + ERASE_WATCH_MS });
    // 止まっているあいだ、見るたびに、後ろへ。
    now = T0 + 3 * DAY;
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const postponed = { ...reserved, erasure: [{ id: 1, requested_at: T0, due_at: T0 + 10 * DAY }] };
    expect(await insideOf(stub)).toStrictEqual({ ...postponed, alarm: T0 + 3 * DAY + ERASE_WATCH_MS });
    // 解けた。もとの期限（7日め）に鳴っても、消さない。ずらした時刻は、そのまま（前へ、戻さない）。
    await halting(stub, undefined);
    now = T0 + ERASE_WAIT_MS;
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await insideOf(stub)).toStrictEqual({ ...postponed, alarm: T0 + ERASE_WAIT_MS + ERASE_WATCH_MS });
    now = T0 + 10 * DAY - 1;
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await insideOf(stub)).toStrictEqual({ ...postponed, alarm: T0 + 10 * DAY });
    now = T0 + 10 * DAY;
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await insideOf(stub)).toStrictEqual(EMPTY);
  });

  test('解けたあとは、本人が、取り消せる（写しも、つないだ端末も、そのまま。同じ端末が、続きから、同期できる）', async () => {
    const { stub, device } = await synced();
    await stub.eraseCopy(RUNNING);
    await halting(stub, 'site');
    // 期限を過ぎてから、鳴った。
    now = T0 + 8 * DAY;
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await halting(stub, undefined);
    now = T0 + 9 * DAY;
    const listed = await stub.listDevices(RUNNING);
    expect(listed.erasing).toStrictEqual({ requestedAt: T0, dueAt: T0 + 15 * DAY });
    expect(listed.devices.map((row) => row.device)).toStrictEqual(['device-1', 'device-2']);
    expect(await stub.keepCopy(RUNNING)).toBe(true);
    expect(await insideOf(stub)).toMatchObject({ groups: 1, devices: 2, erasure: [], alarm: null });
    expect((await exchange(stub, device)).response).toMatchObject({ status: 'ok', cursor: 1 });
    // もう、消えない。
    now = T0 + 15 * DAY;
    expect((await stub.listDevices(RUNNING)).devices).toHaveLength(2);
    expect((await insideOf(stub)).groups).toBe(1);
  });

  test('止まっているのを見ているあいだは、期限のあとに、口が呼ばれても、消さない（入口は、そのあいだ、道を断る。ここは、入れ物に届いたときの守り）', async () => {
    const postponed = { requestedAt: T0, dueAt: T0 + 15 * DAY };
    const row = [{ id: 1, requested_at: T0, due_at: T0 + 15 * DAY }];
    const alarm = T0 + 8 * DAY + ERASE_WATCH_MS;
    const calls: readonly [string, (stub: Stub) => Promise<unknown>, unknown, Partial<Awaited<ReturnType<typeof insideOf>>>][] = [
      ['一覧', async (stub) => (await stub.listDevices(RUNNING)).erasing, postponed, { groups: 1, devices: 2, erasure: row, alarm }],
      ['つなぐ', (stub) => stub.linkDevice('device-9', RUNNING), 'erasing', { groups: 1, devices: 2, erasure: row, alarm }],
      ['外す', (stub) => stub.unlinkDevice('device-1', RUNNING), true, { groups: 1, devices: 1, erasure: row, alarm }],
      ['同期の要求', (stub) => stub.sync(bytesOf(requestOf(newDeviceMeta('device-1'))), RUNNING), UNLINKED, { groups: 1, devices: 2, erasure: row, alarm }],
      // 前の予約のまま（新しい予約に、ならない）。
      ['予約を置く', (stub) => stub.eraseCopy(RUNNING), postponed, { groups: 1, devices: 2, erasure: row, alarm }],
      // 取り消せる（消えていないので）。
      ['取り消す', (stub) => stub.keepCopy(RUNNING), true, { groups: 1, devices: 2, erasure: [], alarm: null }],
    ];
    for (const [name, call, answer, inside] of calls) {
      now = T0;
      const { stub } = await synced();
      await stub.eraseCopy(RUNNING);
      const { ledger } = await insideOf(stub);
      await runInDurableObject(stub, (_instance, state) => state.storage.deleteAlarm());
      await halting(stub, 'sync');
      now = T0 + 8 * DAY;
      expect(await call(stub), name).toStrictEqual(answer);
      expect(await insideOf(stub), name).toStrictEqual({ ledger, ...inside });
    }
  });

  test('予約が無ければ、止まっていても、目覚ましは、何もしない（予約を、置かない。目覚ましも、掛けない）', async () => {
    const { stub } = await synced();
    const before = await insideOf(stub);
    await halting(stub, 'all');
    await runInDurableObject<UserStore, void>(stub, (instance) => instance.alarm());
    expect(await insideOf(stub)).toStrictEqual(before);
    expect(before).toMatchObject({ erasure: [], alarm: null });
  });

  test('止まっているあいだに置いた予約（入れ物に届いたとき）も、そこから7日。見るたびに、後ろへ', async () => {
    const stub = fresh();
    await halting(stub, 'sync');
    expect(await stub.eraseCopy(RUNNING)).toStrictEqual({ requestedAt: T0, dueAt: T0 + ERASE_WAIT_MS });
    now = T0 + DAY;
    expect(await stub.eraseCopy(RUNNING)).toStrictEqual({ requestedAt: T0, dueAt: T0 + 8 * DAY });
  });
});

describe('入れ物の口（UserStore）：呼ぶ側が、止まっているのを見た、と渡したとき（DK-0080）も、消さない', () => {
  /** 端末を2つつないで、印を送り、予約を置いた入れ物（入れ物に渡された値は、止まる値でない）。目覚ましは、外しておく。 */
  async function reserved(): Promise<{ stub: Stub; ledger: string | null }> {
    now = T0;
    const { stub } = await synced();
    await halting(stub, undefined);
    await stub.eraseCopy(RUNNING);
    const { ledger } = await insideOf(stub);
    await runInDurableObject(stub, (_instance, state) => state.storage.deleteAlarm());
    return { stub, ledger };
  }

  test('期限のあとに、口が呼ばれても、消さない。消す時刻を、そこから7日あとへずらして、1時間あとに、目覚ましを掛ける（一覧・つなぐ・外す・同期の要求・予約を置く）。取り消す口は、取り消せる', async () => {
    const postponed = { requestedAt: T0, dueAt: T0 + 15 * DAY };
    const row = [{ id: 1, requested_at: T0, due_at: T0 + 15 * DAY }];
    const alarm = T0 + 8 * DAY + ERASE_WATCH_MS;
    const calls: readonly [string, (stub: Stub) => Promise<unknown>, unknown, Partial<Awaited<ReturnType<typeof insideOf>>>][] = [
      ['一覧', async (stub) => (await stub.listDevices(HALTED)).erasing, postponed, { groups: 1, devices: 2, erasure: row, alarm }],
      ['つなぐ', (stub) => stub.linkDevice('device-9', HALTED), 'erasing', { groups: 1, devices: 2, erasure: row, alarm }],
      ['外す', (stub) => stub.unlinkDevice('device-1', HALTED), true, { groups: 1, devices: 1, erasure: row, alarm }],
      ['同期の要求', (stub) => stub.sync(bytesOf(requestOf(newDeviceMeta('device-1'))), HALTED), UNLINKED, { groups: 1, devices: 2, erasure: row, alarm }],
      // 前の予約のまま（新しい予約に、ならない）。
      ['予約を置く', (stub) => stub.eraseCopy(HALTED), postponed, { groups: 1, devices: 2, erasure: row, alarm }],
      // 取り消せる（消えていないので）。
      ['取り消す', (stub) => stub.keepCopy(HALTED), true, { groups: 1, devices: 2, erasure: [], alarm: null }],
    ];
    for (const [name, call, answer, inside] of calls) {
      const { stub, ledger } = await reserved();
      now = T0 + 8 * DAY;
      expect(await call(stub), name).toStrictEqual(answer);
      expect(await insideOf(stub), name).toStrictEqual({ ledger, ...inside });
    }
  });

  test('ずらした時刻は、入れ物に残る：そのあと、入れ物に渡された値が、止まる値でないまま、目覚ましが鳴っても・本人の口が呼ばれても、もとの期限では、消えない。新しい期限に、消える', async () => {
    const { stub, ledger } = await reserved();
    now = T0 + ERASE_WAIT_MS;
    expect((await stub.listDevices(HALTED)).erasing).toStrictEqual({ requestedAt: T0, dueAt: T0 + 2 * ERASE_WAIT_MS });
    now = T0 + ERASE_WAIT_MS + 1;
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await stub.listDevices(RUNNING)).devices).toHaveLength(2);
    now = T0 + 2 * ERASE_WAIT_MS - 1;
    expect(await insideOf(stub)).toMatchObject({ ledger, groups: 1, devices: 2, erasure: [{ id: 1, requested_at: T0, due_at: T0 + 2 * ERASE_WAIT_MS }] });
    expect((await stub.listDevices(RUNNING)).devices).toHaveLength(2);
    now = T0 + 2 * ERASE_WAIT_MS;
    expect(await stub.listDevices(RUNNING)).toStrictEqual({ devices: [], limit: DEVICE_LIMIT, erasing: null, heldSince: null });
    expect(await insideOf(stub)).toStrictEqual(EMPTY);
  });

  test('期限の前に呼ばれたときも、ずらす（止まっているのを、最後に見た時から、7日）。予約が無ければ、何も置かない', async () => {
    const { stub } = await reserved();
    now = T0 + 2 * DAY;
    expect((await stub.listDevices(HALTED)).erasing).toStrictEqual({ requestedAt: T0, dueAt: T0 + 9 * DAY });
    // 止まっているあいだに置いた予約も、そこから7日。
    const empty = fresh();
    await halting(empty, undefined);
    now = T0;
    expect((await empty.listDevices(HALTED)).erasing).toBeNull();
    expect(await empty.unlinkDevice('device-1', HALTED)).toBe(false);
    expect(await empty.keepCopy(HALTED)).toBe(false);
    expect((await insideOf(empty)).erasure).toStrictEqual([]);
    expect(await empty.eraseCopy(HALTED)).toStrictEqual({ requestedAt: T0, dueAt: T0 + ERASE_WAIT_MS });
    now = T0 + DAY;
    expect(await empty.eraseCopy(HALTED)).toStrictEqual({ requestedAt: T0, dueAt: T0 + 8 * DAY });
  });

  test('分からない（null）・渡さない・真でも偽でもない値を渡したときは、期限のあとでも、消さず、ずらさない。次の目覚ましは、1時間あと。入れ物に渡された値が、止まる値なら、ずらす', async () => {
    const seens: readonly unknown[] = [UNSURE, undefined, {}, { halted: 'false' }, { halted: 0 }, null];
    for (const seen of seens) {
      const { stub, ledger } = await reserved();
      now = T0 + 8 * DAY;
      expect((await stub.listDevices(seen as HaltSeen)).erasing, JSON.stringify(seen)).toStrictEqual({ requestedAt: T0, dueAt: T0 + ERASE_WAIT_MS });
      expect(await insideOf(stub), JSON.stringify(seen)).toStrictEqual({ ledger, groups: 1, devices: 2, erasure: [{ id: 1, requested_at: T0, due_at: T0 + ERASE_WAIT_MS }], alarm: T0 + 8 * DAY + ERASE_WATCH_MS });
      await halting(stub, 'sync');
      expect((await stub.listDevices(seen as HaltSeen)).erasing, JSON.stringify(seen)).toStrictEqual({ requestedAt: T0, dueAt: T0 + 15 * DAY });
    }
  });

  test('分からないあいだは、期限の来た予約を、どの口も、そのまま残す：つなぐ・同期は、断る。置く口は、前の予約。取り消す口は、取り消せる', async () => {
    const calls: readonly [string, (stub: Stub) => Promise<unknown>, unknown, number][] = [
      ['つなぐ', (stub) => stub.linkDevice('device-9', UNSURE), 'erasing', 1],
      ['外す', (stub) => stub.unlinkDevice('device-1', UNSURE), true, 1],
      ['同期の要求', (stub) => stub.sync(bytesOf(requestOf(newDeviceMeta('device-1'))), UNSURE), UNLINKED, 1],
      ['予約を置く', (stub) => stub.eraseCopy(UNSURE), { requestedAt: T0, dueAt: T0 + ERASE_WAIT_MS }, 1],
      ['取り消す', (stub) => stub.keepCopy(UNSURE), true, 0],
    ];
    for (const [name, call, answer, left] of calls) {
      const { stub, ledger } = await reserved();
      now = T0 + 8 * DAY;
      expect(await call(stub), name).toStrictEqual(answer);
      const inside = await insideOf(stub);
      expect([inside.ledger, inside.groups, inside.erasure.length, inside.alarm], name).toStrictEqual([ledger, 1, left, left === 0 ? null : T0 + 8 * DAY + ERASE_WATCH_MS]);
    }
  });

  test('止まっていない、と渡したときだけ、期限に、消す（入れ物に渡された値も、止まる値でなければ）', async () => {
    const { stub } = await reserved();
    now = T0 + ERASE_WAIT_MS;
    expect(await stub.listDevices(RUNNING)).toStrictEqual({ devices: [], limit: DEVICE_LIMIT, erasing: null, heldSince: null });
    expect(await insideOf(stub)).toStrictEqual(EMPTY);
    // 外す・同期の要求・予約を置く・取り消す口も、同じ（期限の来た予約を、先に片付ける）。つなぐ口は、片付けたあと、つなぐ（下）。
    const calls: readonly [string, (stub: Stub) => Promise<unknown>, unknown][] = [
      ['外す', (stub) => stub.unlinkDevice('device-1', RUNNING), false],
      ['同期の要求', (stub) => stub.sync(bytesOf(requestOf(newDeviceMeta('device-1'))), RUNNING), UNLINKED],
      ['予約を置く', (stub) => stub.eraseCopy(RUNNING), { requestedAt: T0 + ERASE_WAIT_MS, dueAt: T0 + 2 * ERASE_WAIT_MS }],
      ['取り消す', (stub) => stub.keepCopy(RUNNING), false],
    ];
    for (const [name, call, answer] of calls) {
      const { stub } = await reserved();
      now = T0 + ERASE_WAIT_MS;
      expect(await call(stub), name).toStrictEqual(answer);
      expect(await insideOf(stub), name).toMatchObject({ ledger: null, groups: 0, devices: 0 });
    }
    const linking = await reserved();
    now = T0 + ERASE_WAIT_MS;
    expect(await linking.stub.linkDevice('device-1', RUNNING)).toBe('linked');
    expect(await insideOf(linking.stub)).toMatchObject({ ledger: null, groups: 0, devices: 1, erasure: [] });
  });

  test('どちらかが、止まる値なら、消さない：入れ物に渡された値が、止まる値なら、止まっていない、と渡されても、消さない', async () => {
    const { stub, ledger } = await reserved();
    await halting(stub, 'site');
    now = T0 + ERASE_WAIT_MS;
    expect((await stub.listDevices(RUNNING)).erasing).toStrictEqual({ requestedAt: T0, dueAt: T0 + 2 * ERASE_WAIT_MS });
    expect(await insideOf(stub)).toMatchObject({ ledger, groups: 1, devices: 2 });
  });
});

describe('目覚まし：止める物を、共有のデータから読む（DK-0159）', () => {
  /** 入れ物に渡された値の、共有のデータの、止める物を読む文だけを、差し替える。 */
  const reading = async (stub: Stub, stops: FakeStops, HALT?: string) => {
    const fake = stoppedDb(env.DB, stops);
    await runInDurableObject<UserStore, void>(stub, (instance) => {
      const held = instance as unknown as { env: Record<string, unknown> };
      held.env = { ...held.env, HALT, DB: fake.DB };
    });
    return fake.reads;
  };
  const reserved = async () => {
    now = T0;
    const { stub } = await synced();
    expect(await stub.eraseCopy(RUNNING)).toStrictEqual({ requestedAt: T0, dueAt: T0 + ERASE_WAIT_MS });
    return stub;
  };
  const KEPT = { groups: 1, devices: 2 };

  test('ボタンで止めていれば、期限に鳴っても、消さずに、7日ずらす。関わらない機能なら、消す。読むのは、鳴るたびに1回', async () => {
    for (const name of ['site', 'sync', 'withdrawal', 'nope', 'login']) {
      const stub = await reserved();
      const reads = await reading(stub, { answer: [name] });
      now = T0 + ERASE_WAIT_MS;
      expect(await runDurableObjectAlarm(stub), name).toBe(true);
      expect(await insideOf(stub), name).toMatchObject({ ...KEPT, erasure: [{ due_at: T0 + 2 * ERASE_WAIT_MS }], alarm: now + ERASE_WATCH_MS });
      expect(reads(), name).toBe(1);
    }
    for (const names of [[], ['records', 'map', 'catalog']]) {
      const stub = await reserved();
      await reading(stub, { answer: names });
      now = T0 + ERASE_WAIT_MS;
      await runDurableObjectAlarm(stub);
      expect(await insideOf(stub), names.join()).toStrictEqual(EMPTY);
    }
  });

  test('本物の表から読む', async () => {
    await migrate(env.DB);
    await env.DB.prepare(`INSERT INTO site_stops (name, stopped_at) VALUES ('sync', 1)`).run();
    try {
      const stub = await reserved();
      await halting(stub, undefined);
      now = T0 + ERASE_WAIT_MS;
      await runDurableObjectAlarm(stub);
      expect(await insideOf(stub)).toMatchObject({ ...KEPT, erasure: [{ due_at: T0 + 2 * ERASE_WAIT_MS }] });
      await env.DB.prepare(`DELETE FROM site_stops`).run();
      now = T0 + 2 * ERASE_WAIT_MS;
      await runDurableObjectAlarm(stub);
      expect(await insideOf(stub)).toStrictEqual(EMPTY);
    } finally {
      await env.DB.prepare(`DELETE FROM site_stops`).run();
    }
  });

  test('分からない回が続いても（落ちる・返らない）、投げず、消さず、ずらさず、次は、いつも1時間あと。期限の前なら、期限のほうが近ければ、期限。読めた回に、消す', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const stub = await reserved();
    const stops: { answer: FakeStops['answer'] } = { answer: 'fails' };
    const reads = await reading(stub, stops);
    now = T0 + ERASE_WAIT_MS - 1000;
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect((await insideOf(stub)).alarm).toBe(T0 + ERASE_WAIT_MS);
    now = T0 + ERASE_WAIT_MS;
    for (let i = 0; i < 6; i++) {
      stops.answer = i === 3 ? 'hangs' : 'fails';
      expect(await runDurableObjectAlarm(stub), String(i)).toBe(true);
      const inside = await insideOf(stub);
      expect(inside, String(i)).toMatchObject({ ...KEPT, erasure: [{ due_at: T0 + ERASE_WAIT_MS }], alarm: now + ERASE_WATCH_MS });
      now = inside.alarm ?? Number.NaN;
    }
    expect(reads()).toBe(7);
    // 分からなくても、HALT だけで止まると分かれば、ずらす。
    await reading(stub, { answer: 'fails' }, 'withdrawal');
    await runDurableObjectAlarm(stub);
    expect((await insideOf(stub)).erasure).toMatchObject([{ due_at: now + ERASE_WAIT_MS }]);
    now += ERASE_WAIT_MS;
    await reading(stub, { answer: [] });
    await runDurableObjectAlarm(stub);
    expect(await insideOf(stub)).toStrictEqual(EMPTY);
  });

  test('予約が無ければ、読まない', async () => {
    const { stub } = await synced();
    const reads = await reading(stub, { answer: [] });
    await runInDurableObject(stub, async (_instance, state) => state.storage.setAlarm(T0 + HOUR));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(reads()).toBe(0);
    expect(await insideOf(stub)).toMatchObject({ ...KEPT, erasure: [], alarm: null });
  });

  test('読むあいだに、ほかの口が挟まった：読んだあとの、予約と時刻で決める', async () => {
    const cases: readonly [name: string, during: (stub: Stub) => Promise<unknown>, answer: readonly string[], after: object][] = [
      // 取り消された：消さない。目覚ましも、残らない。
      ['取り消す', (stub) => stub.keepCopy(UNSURE), [], { ...KEPT, erasure: [], alarm: null }],
      // 取り消して、置き直された：新しい予約の期限は、まだ。
      ['取り消して、置き直す', async (stub) => [await stub.keepCopy(UNSURE), await stub.eraseCopy(UNSURE)], [], { ...KEPT, erasure: [{ requested_at: T0 + ERASE_WAIT_MS, due_at: T0 + 2 * ERASE_WAIT_MS }], alarm: T0 + ERASE_WAIT_MS + HOUR }],
      // 止まっているのを見た口が、ずらした：読んだ値が「動いている」でも、消えない。
      ['ずらす', (stub) => stub.listDevices(HALTED), [], { ...KEPT, erasure: [{ due_at: T0 + 2 * ERASE_WAIT_MS }], alarm: T0 + ERASE_WAIT_MS + HOUR }],
      // 動いているのを見た口が、先に片付けた：止まっている、と読めても、何も置かない。
      ['先に消す', (stub) => stub.listDevices(RUNNING), ['site'], EMPTY],
      // つなぐ・同期の要求は、断られて、予約は、そのまま。読めたので、消す。
      ['つなぐ・同期する', async (stub) => [await stub.linkDevice('device-3', UNSURE), await stub.sync(bytesOf(requestOf(newDeviceMeta('device-1'))), UNSURE)], [], EMPTY],
      // 時刻が進んだ：読んだあとの時刻から、ずらす。
      ['時刻が進む', async () => void (now += 1_500), ['sync'], { ...KEPT, erasure: [{ due_at: T0 + 2 * ERASE_WAIT_MS + 1_500 }], alarm: T0 + ERASE_WAIT_MS + 1_500 + HOUR }],
    ];
    for (const [name, during, answer, after] of cases) {
      const stub = await reserved();
      let go: (names: readonly string[]) => void = () => undefined;
      const reads = await reading(stub, { answer: new Promise((resolve) => (go = resolve)) });
      now = T0 + ERASE_WAIT_MS;
      const ringing = runDurableObjectAlarm(stub);
      await vi.waitFor(() => expect(reads()).toBe(1));
      await during(stub);
      go(answer);
      expect(await ringing, name).toBe(true);
      expect(await insideOf(stub), name).toMatchObject(after);
    }
  });

  test('読むあいだに、入れ物ごと消された：表を、作り直さない・目覚ましを、掛けない。消したあとに、また使われた入れ物にも、触らない', async () => {
    for (const again of [false, true]) {
      const stub = await reserved();
      let go: (names: readonly string[]) => void = () => undefined;
      const reads = await reading(stub, { answer: new Promise((resolve) => (go = resolve)) });
      now = T0 + ERASE_WAIT_MS;
      const ringing = runDurableObjectAlarm(stub);
      await vi.waitFor(() => expect(reads()).toBe(1));
      await stub.wipe();
      if (again) expect(await stub.linkDevice('device-1', RUNNING)).toBe('linked');
      go(['site']);
      expect(await ringing).toBe(true);
      const tables = await runInDurableObject(stub, async (_instance, state) => [state.storage.sql.exec<{ n: number }>(`SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'sync_ledger'`).one().n, await state.storage.getAlarm()]);
      expect(tables, String(again)).toStrictEqual([again ? 1 : 0, null]);
      if (again) expect(await insideOf(stub)).toStrictEqual({ ...EMPTY, devices: 1 });
    }
  });
});
