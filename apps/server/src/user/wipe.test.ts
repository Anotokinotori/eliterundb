import { edit, FIRST_TIMES_ID, incoming, type MemoryDevice, newMemoryDevice, outgoing, SYNC_KINDS, syncResponseSchema } from '@eliterundb/sync';
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { RUNNING } from '../fake-stops.ts';
import { ERASE_WATCH_MS } from './erasure.ts';
import type { UserStore } from './user-store.ts';

// 利用者ごとの入れ物（本物の Durable Object）を、入れ物ごと消す口（DK-0082）。だれの分を、いつ消すかは、scheduled.test.ts。
// 入れ物の時計（`Date.now`）は、にせもの。にせの時刻は、本物の今より、ずっと先に置く（erasure.test.ts と同じ）。

const T0 = 4_000_000_000_000;

beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(T0);
});
afterEach(() => {
  vi.restoreAllMocks();
});

let names = 0;
/** 新しい、空の入れ物。 */
const fresh = () => {
  names += 1;
  return env.USER.get(env.USER.idFromName(`wipe-${names}`));
};
type Stub = ReturnType<typeof fresh>;

/** 模型の端末で、1往復する（要求を作る → 入れ物 → 答えを当てる）。 */
async function exchange(stub: Stub, device: MemoryDevice): Promise<MemoryDevice> {
  const out = outgoing(SYNC_KINDS, device);
  const reply = await stub.sync(new TextEncoder().encode(JSON.stringify(out.request)), RUNNING);
  if (!reply.ok) throw new Error(`refused: ${reply.code}`);
  return incoming(SYNC_KINDS, out.device, out.request, syncResponseSchema.parse(JSON.parse(reply.text)));
}

/** 中身のある入れ物：つないだ端末・送った変更・写しを消す予約（と、目覚まし）・同期を止める印。 */
async function filled(): Promise<Stub> {
  const stub = fresh();
  expect(await stub.linkDevice('device-1', RUNNING)).toBe('linked');
  await exchange(stub, edit(SYNC_KINDS, newMemoryDevice('device-1'), 'firstTimes', FIRST_TIMES_ID, { marks: ['a'] }));
  await stub.holdSync(RUNNING);
  await stub.eraseCopy(RUNNING);
  return stub;
}

/** 入れ物にある表の名前（実行環境が持つものを除く）と、掛けてある目覚まし。口を通さない（表を作り直さない）。 */
const insideOf = (stub: Stub) =>
  runInDurableObject(stub, async (_instance, state) => ({
    tables: state.storage.sql
      .exec<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf%' ESCAPE '\\' AND name NOT LIKE 'sqlite%' ORDER BY name`)
      .toArray()
      .map((row) => row.name),
    alarm: await state.storage.getAlarm(),
  }));

describe('入れ物ごと消す（wipe）', () => {
  test('表も、表の形の版も、目覚ましも、何も残らない。もう1度呼んでも、同じ', async () => {
    const stub = await filled();
    const before = await insideOf(stub);
    // 確かめの前提：中身がある。
    expect(before.tables).toEqual(expect.arrayContaining(['copy_erasure', 'sync_devices', 'sync_groups', 'sync_hold', 'sync_ledger']));
    expect(before.alarm).toBe(T0 + ERASE_WATCH_MS);
    await stub.wipe();
    expect(await insideOf(stub)).toStrictEqual({ tables: [], alarm: null });
    await stub.wipe();
    expect(await insideOf(stub)).toStrictEqual({ tables: [], alarm: null });
    // 鳴らす目覚ましも、無い。
    expect(await runDurableObjectAlarm(stub)).toBe(false);
  });

  test('消したあとに、同じ入れ物（同じ実体）が、どの口から呼ばれても、落ちずに、空の入れ物として答える', async () => {
    const calls: readonly [string, (stub: Stub) => Promise<unknown>, unknown][] = [
      ['list', async (stub) => ({ ...(await stub.listDevices(RUNNING)), limit: 0 }), { devices: [], limit: 0, erasing: null, heldSince: null }],
      ['sync', async (stub) => await stub.sync(new TextEncoder().encode(JSON.stringify(outgoing(SYNC_KINDS, newMemoryDevice('device-1')).request)), RUNNING), { ok: false, code: 'unlinked' }],
      ['link', (stub) => stub.linkDevice('device-2', RUNNING), 'linked'],
      ['unlink', (stub) => stub.unlinkDevice('device-1', RUNNING), false],
      ['keep', (stub) => stub.keepCopy(RUNNING), false],
      ['release', (stub) => stub.releaseSync(RUNNING), false],
      ['hold', (stub) => stub.holdSync(RUNNING), T0],
    ];
    for (const [name, ask, expected] of calls) {
      const stub = await filled();
      await stub.wipe();
      expect(await ask(stub), name).toStrictEqual(expected);
    }
  });

  test('消すのと同時に、ほかの口が呼ばれても、そのあとの呼び出しは、落ちない', async () => {
    const stub = await filled();
    await runInDurableObject<UserStore, void>(stub, async (instance) => {
      const wiping = instance.wipe();
      // 待っているあいだに、挟まる。
      instance.listDevices(RUNNING);
      await wiping;
      expect(instance.listDevices(RUNNING)).toMatchObject({ devices: [], erasing: null, heldSince: null });
    });
    expect(await stub.listDevices(RUNNING)).toMatchObject({ devices: [], erasing: null, heldSince: null });
  });

  test('消えるのが、呼んだあとになっても、そのあいだに挟まった呼び出しのあとで、落ちない（作り直した表が、消えたあと、また作り直す）', async () => {
    const stub = await filled();
    await runInDurableObject<UserStore, void>(stub, async (instance, state) => {
      const erase = state.storage.deleteAll.bind(state.storage);
      const spy = vi.spyOn(state.storage, 'deleteAll').mockImplementation(async () => {
        await Promise.resolve();
        await erase();
      });
      const wiping = instance.wipe();
      expect(instance.listDevices(RUNNING).devices).toHaveLength(1);
      await wiping;
      spy.mockRestore();
      expect(instance.listDevices(RUNNING)).toMatchObject({ devices: [], erasing: null, heldSince: null });
    });
  });

  test('ほかの人の入れ物は、変わらない。1度も使っていない入れ物も、消せる', async () => {
    const [one, two] = [await filled(), await filled()];
    const before = await insideOf(two);
    await one.wipe();
    expect(await insideOf(two)).toStrictEqual(before);
    const never = fresh();
    await never.wipe();
    expect(await insideOf(never)).toStrictEqual({ tables: [], alarm: null });
  });

  test('消せなければ、決まった文の例外を投げて、記録に出す（もとの例外のメッセージは、出さない）。中身は、残る', async () => {
    const stub = await filled();
    const before = await insideOf(stub);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await runInDurableObject<UserStore, void>(stub, async (instance, state) => {
      const spy = vi.spyOn(state.storage, 'deleteAll').mockRejectedValue(new Error('secret-9f3c'));
      await expect(instance.wipe()).rejects.toThrow(/^(?!.*secret).*$/);
      spy.mockRestore();
    });
    expect(error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(error.mock.calls)).not.toContain('secret');
    expect(await insideOf(stub)).toStrictEqual(before);
    expect((await stub.listDevices(RUNNING)).devices).toHaveLength(1);
  });
});
