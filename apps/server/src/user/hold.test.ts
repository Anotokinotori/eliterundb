import { edit, FIRST_TIMES_ID, incoming, type MemoryDevice, newMemoryDevice, outgoing, SYNC_KINDS, type SyncResponse, syncResponseSchema } from '@eliterundb/sync';
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { RUNNING } from '../fake-stops.ts';
import { DEVICE_LIMIT } from './devices.ts';
import { ERASE_WAIT_MS, ERASE_WATCH_MS } from './erasure.ts';
import { Hold } from './hold.ts';
import type { SyncReply } from './stores.ts';
import type { UserStore } from './user-store.ts';

// 利用者ごとの入れ物（本物の Durable Object）の、同期を止める印（DK-0081）。
// 道（api.ts）を通した確かめは、api-admin-copies.test.ts。表の形の版は、devices.test.ts。
// 入れ物の時計（`Date.now`）は、にせもの。にせの時刻は、本物の今より、ずっと先に置く（erasure.test.ts と同じ）。

const T0 = 4_000_000_000_000;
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
  return env.USER.get(env.USER.idFromName(`hold-${names}`));
};
type Stub = ReturnType<typeof fresh>;

const bytesOf = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const HELD = { ok: false, code: 'sync-held' };
const UNLINKED = { ok: false, code: 'unlinked' };
const BAD = { ok: false, code: 'bad-request' };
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
const marks = (device: MemoryDevice, ...names: string[]) => edit(SYNC_KINDS, device, 'firstTimes', FIRST_TIMES_ID, { marks: names });

/** 入れ物の表の中身の全部（止める印のほか）と、止める印の行と、掛けてある目覚まし。 */
const insideOf = (stub: Stub) =>
  runInDurableObject(stub, async (_instance, state) => {
    const sql = state.storage.sql;
    return {
      copy: { ledger: sql.exec('SELECT * FROM sync_ledger').toArray(), groups: sql.exec('SELECT * FROM sync_groups').toArray(), devices: sql.exec('SELECT * FROM sync_devices ORDER BY name').toArray() },
      erasure: sql.exec('SELECT * FROM copy_erasure').toArray(),
      hold: sql.exec('SELECT * FROM sync_hold').toArray(),
      alarm: await state.storage.getAlarm(),
    };
  });
/** 入れ物に渡された値の、止める切り替えを、差し替える（undefined は、値が無い）。 */
const halting = (stub: Stub, value: unknown) =>
  runInDurableObject<UserStore, void>(stub, (instance) => {
    const held = instance as unknown as { env: Record<string, unknown> };
    held.env = { ...held.env, HALT: value };
  });

/** 端末を1つつないで、印を1つ送った入れ物。 */
async function synced(): Promise<{ stub: Stub; device: MemoryDevice }> {
  const stub = fresh();
  await halting(stub, undefined);
  expect(await stub.linkDevice('device-1', RUNNING)).toBe('linked');
  const { device, response } = await exchange(stub, marks(newMemoryDevice('device-1'), 'tour.done'));
  expect(response).toMatchObject({ status: 'ok', cursor: 1 });
  return { stub, device };
}

test('印（Hold）：始めは、無い。置くと、その時刻。もう一度置いても、前の時刻のまま。消すと、true で、無くなる。無ければ、false。消したあとに置くと、新しい時刻', async () => {
  await runInDurableObject(fresh(), (_instance, state) => {
    const hold = new Hold(state.storage);
    const rows = () => state.storage.sql.exec('SELECT id, held_at FROM sync_hold').toArray();
    expect(hold.since()).toBeNull();
    expect(hold.release()).toBe(false);
    expect(hold.put(1_000)).toBe(1_000);
    expect(hold.put(5_000)).toBe(1_000);
    expect(hold.since()).toBe(1_000);
    expect(rows()).toStrictEqual([{ id: 1, held_at: 1_000 }]);
    expect(hold.release()).toBe(true);
    expect(rows()).toStrictEqual([]);
    expect(hold.release()).toBe(false);
    // 時刻が 0 でも、止めている。
    expect(hold.put(0)).toBe(0);
    expect(hold.since()).toBe(0);
    expect(hold.put(7)).toBe(0);
  });
});

describe('入れ物の口（UserStore）：同期を止める・戻す', () => {
  test('止めると、つないだ端末の要求は、sync-held（受け取るだけの要求も、変更を載せた要求も）。写しも、一覧も、変わらない。戻すと、続きから通る', async () => {
    const { stub, device } = await synced();
    const before = await insideOf(stub);
    now = T0 + 5;
    expect(await stub.holdSync(RUNNING)).toBe(T0 + 5);
    now = T0 + 9;
    expect(await stub.holdSync(RUNNING)).toBe(T0 + 5);
    const more = marks(device, 'tour.done', 'tour.second');
    expect(await stub.sync(bytesOf(outgoing(SYNC_KINDS, device).request), RUNNING)).toStrictEqual(HELD);
    expect(await stub.sync(bytesOf(outgoing(SYNC_KINDS, more).request), RUNNING)).toStrictEqual(HELD);
    expect(await insideOf(stub)).toStrictEqual({ ...before, hold: [{ id: 1, held_at: T0 + 5 }] });
    expect(await stub.listDevices(RUNNING)).toMatchObject({ devices: [{ device: 'device-1' }], erasing: null, heldSince: T0 + 5 });
    expect(await stub.releaseSync(RUNNING)).toBe(true);
    expect(await stub.releaseSync(RUNNING)).toBe(false);
    expect(await insideOf(stub)).toStrictEqual(before);
    expect((await exchange(stub, more)).response).toMatchObject({ status: 'ok', cursor: 2, results: [{ outcome: 'applied' }] });
    expect((await stub.listDevices(RUNNING)).heldSince).toBeNull();
  });

  test('止めているあいだの要求で出す文は、予約・一覧・止める印を見る、3つだけ（同期の表に、文を出さない。書かない。掃除も、しない）', async () => {
    const { stub, device } = await synced();
    await stub.holdSync(RUNNING);
    const queries: string[] = [];
    await runInDurableObject(stub, (_instance, state) => {
      const real = state.storage.sql.exec.bind(state.storage.sql);
      state.storage.sql.exec = ((query: string, ...bindings: unknown[]) => {
        queries.push(query);
        return real(query, ...bindings);
      }) as typeof state.storage.sql.exec;
    });
    expect(await stub.sync(bytesOf(outgoing(SYNC_KINDS, marks(device, 'tour.done', 'tour.second')).request), RUNNING)).toStrictEqual(HELD);
    await runInDurableObject(stub, (_instance, state) => {
      Reflect.deleteProperty(state.storage.sql, 'exec');
    });
    expect(queries).toStrictEqual(['SELECT requested_at, due_at FROM copy_erasure WHERE id = 1', 'SELECT 1 FROM sync_devices WHERE name = ?', 'SELECT held_at FROM sync_hold WHERE id = 1']);
  });

  test('見る順：読めない要求は、bad-request。写しを消す予約があれば・一覧に無い端末なら、unlinked。そのあとで、sync-held', async () => {
    const { stub, device } = await synced();
    const request = bytesOf(outgoing(SYNC_KINDS, device).request);
    await stub.holdSync(RUNNING);
    expect(await stub.sync(new TextEncoder().encode('{'), RUNNING)).toStrictEqual(BAD);
    expect(await stub.sync(bytesOf(outgoing(SYNC_KINDS, newMemoryDevice('stranger')).request), RUNNING)).toStrictEqual(UNLINKED);
    expect(await stub.sync(request, RUNNING)).toStrictEqual(HELD);
    await stub.eraseCopy(RUNNING);
    expect(await stub.sync(request, RUNNING)).toStrictEqual(UNLINKED);
    // 予約があっても、戻せる・止められる（予約は、そのまま）。
    expect(await stub.releaseSync(RUNNING)).toBe(true);
    expect(await stub.sync(request, RUNNING)).toStrictEqual(UNLINKED);
    expect(await stub.holdSync(RUNNING)).toBe(T0);
    expect(await stub.keepCopy(RUNNING)).toBe(true);
    expect(await stub.sync(request, RUNNING)).toStrictEqual(HELD);
  });

  test('ほかの口は、止めているあいだも、同じに動く（つなぐ・外す・予約を置く・取り消す）。同期したことが無い入れ物も、止められる。ほかの人の入れ物には、効かない', async () => {
    const stub = fresh();
    const other = await synced();
    expect(await stub.holdSync(RUNNING)).toBe(T0);
    expect(await stub.linkDevice('device-1', RUNNING)).toBe('linked');
    expect(await stub.sync(bytesOf(outgoing(SYNC_KINDS, newMemoryDevice('device-1')).request), RUNNING)).toStrictEqual(HELD);
    expect((await insideOf(stub)).copy.ledger).toStrictEqual([]);
    expect(await stub.unlinkDevice('device-1', RUNNING)).toBe(true);
    expect(await stub.eraseCopy(RUNNING)).toStrictEqual({ requestedAt: T0, dueAt: T0 + ERASE_WAIT_MS });
    expect(await stub.linkDevice('device-1', RUNNING)).toBe('erasing');
    expect(await stub.keepCopy(RUNNING)).toBe(true);
    expect((await exchange(other.stub, other.device)).response).toMatchObject({ status: 'ok', cursor: 1 });
  });

  test('止めているあいだに、写しを消す期限が来たら、写しは、消える（目覚まし）。止める印は、残る：つなぎ直した端末の要求も、sync-held', async () => {
    const { stub, device } = await synced();
    await stub.holdSync(RUNNING);
    await stub.eraseCopy(RUNNING);
    now = T0 + ERASE_WAIT_MS;
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await insideOf(stub)).toStrictEqual({ copy: { ledger: [], groups: [], devices: [] }, erasure: [], hold: [{ id: 1, held_at: T0 }], alarm: null });
    expect(await stub.listDevices(RUNNING)).toStrictEqual({ devices: [], limit: DEVICE_LIMIT, erasing: null, heldSince: T0 });
    expect(await stub.linkDevice('device-1', RUNNING)).toBe('linked');
    expect(await stub.sync(bytesOf(outgoing(SYNC_KINDS, device).request), RUNNING)).toStrictEqual(HELD);
  });

  test('止める・戻す口も、期限の来た予約を、先に片付ける。呼ぶ側か、入れ物が、止める切り替えを見ていれば、消さずに、ずらす。目覚ましは、掛け直す', async () => {
    for (const call of [(stub: Stub, halted: boolean) => stub.holdSync({ halted }), (stub: Stub, halted: boolean) => stub.releaseSync({ halted })]) {
      const reserved = async () => {
        now = T0;
        const { stub } = await synced();
        await stub.eraseCopy(RUNNING);
        await runInDurableObject(stub, (_instance, state) => state.storage.deleteAlarm());
        now = T0 + ERASE_WAIT_MS;
        return stub;
      };
      const postponed = { erasure: [{ id: 1, requested_at: T0, due_at: T0 + 2 * ERASE_WAIT_MS }], alarm: T0 + ERASE_WAIT_MS + ERASE_WATCH_MS };
      const erased = await reserved();
      await call(erased, false);
      expect(await insideOf(erased)).toMatchObject({ copy: { ledger: [], groups: [], devices: [] }, erasure: [], alarm: null });
      const told = await reserved();
      await call(told, true);
      expect(await insideOf(told)).toMatchObject({ copy: { devices: [{ name: 'device-1' }] }, ...postponed });
      const saw = await reserved();
      await halting(saw, 'sync');
      await call(saw, false);
      expect(await insideOf(saw)).toMatchObject({ copy: { devices: [{ name: 'device-1' }] }, ...postponed });
    }
  });
});
