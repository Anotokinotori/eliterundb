import { edit, erase, incoming, type JsonObject, type MemoryDevice, newMemoryDevice, outgoing, SYNC_KINDS, type SyncResponse, syncResponseSchema } from '@eliterundb/sync';
import { env, evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { RUNNING } from '../fake-stops.ts';
import type { CopyRestore } from '../recovery/cuts.ts';
import { forgetCuts } from '../recovery/fake-cuts.ts';
import { CutLog } from '../recovery/cut-log.ts';
import { CUT_LOG_NAME } from '../recovery/cuts.ts';
import { ERASE_WAIT_MS } from './erasure.ts';
import { timeMachine } from './fake-rewind.ts';
import { arrivalOf, laterOf, type Mark, oldestOf, overshootOf, refusalOf, REWIND_MAX_MS, wentBack } from './rewind.ts';
import type { CopyState } from './stores.ts';
import { STEP_WAIT_MS, type UserStore } from './user-store.ts';

// 利用者ごとの入れ物（本物の Durable Object）を、1人分だけ、前の時点に戻す（DK-0094）。事業者の2つの口だけが、作り物（fake-rewind.ts）で、
// 記録の入れ物・入れ物が起き直すこと・同期の規則（`@eliterundb/sync` の、端末の側も）は、本物。道を通した確かめは、api-copy-restore.test.ts。
// 入れ物の時計（`Date.now`）は、にせもの。にせの時刻は、本物の今より、ずっと先に置く（erasure.test.ts と同じ）。

const T0 = 4_000_000_000_000;
const HOUR = 60 * 60 * 1000;
let now = T0;
let machine: ReturnType<typeof timeMachine>;
let names = 0;
let name = '';

beforeEach(async () => {
  now = T0;
  names += 1;
  name = `rewind-${names}`;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  machine = timeMachine();
  await forgetCuts();
});
afterEach(() => {
  vi.restoreAllMocks();
});

type Stub = DurableObjectStub<UserStore>;
/** その人の入れ物（呼ぶたびに、引き直す：起き直したあとの、前の代わりは、使えない）。 */
const store = (): Stub => env.USER.get(env.USER.idFromName(name));
const cuts = () => env.CUTS.get(env.CUTS.idFromName(CUT_LOG_NAME));
const rowsOf = async (): Promise<CopyRestore[]> => [...(await cuts().copyRestores(String(store().id)))];

/** 前の時点に戻す（2つの口を差し替えてから、呼ぶ）。返すのは、入れ物の答え。 */
async function rewind(target: { to: number } | { undo: number }, floor: number | null = null) {
  await machine.fit(store());
  return await store().rewindCopy(target, floor, RUNNING);
}
/** 起き直すまで呼んで、様子を読む（管理者の道と同じ。user/stores.ts）。 */
async function state(): Promise<CopyState> {
  for (let left = 2; ; left -= 1) {
    try {
      return await store().copyState(RUNNING);
    } catch (error) {
      if (left === 0) throw error;
    }
  }
}
/** 戻して、起き直すところまで。 */
async function rewound(target: { to: number } | { undo: number }): Promise<{ at: number; state: CopyState }> {
  const reply = await rewind(target);
  if ('refused' in reply) throw new Error(`refused: ${reply.refused}`);
  const after = await state();
  expect(after.last?.at).toBe(reply.at);
  return { at: reply.at, state: after };
}
/** 投げたか（入れ物の口の返す物を、じかに `expect` に渡すと、だれも受けない例外が、残る）。 */
const fell = async (run: () => Promise<unknown>): Promise<boolean> => {
  try {
    await run();
    return false;
  } catch {
    return true;
  }
};
const keep = () => machine.keep(store(), now);

type Refused = { refused: string };
/** 模型の端末で、1往復する（要求を作る → 入れ物 → 答えを当てる）。断られたら、その名前。 */
async function exchange(device: MemoryDevice): Promise<{ device: MemoryDevice; response: SyncResponse } | Refused> {
  const out = outgoing(SYNC_KINDS, device);
  const reply = await store().sync(new TextEncoder().encode(JSON.stringify(out.request)), RUNNING);
  if (!reply.ok) return { refused: reply.code };
  const response = syncResponseSchema.parse(JSON.parse(reply.text));
  return { device: incoming(SYNC_KINDS, out.device, out.request, response), response };
}
/** 送るものも、受け取るものも、無くなるまで、往復する。 */
async function settle(device: MemoryDevice): Promise<MemoryDevice> {
  let at = device;
  for (let turn = 0; turn < 20; turn += 1) {
    const step = await exchange(at);
    if ('refused' in step) throw new Error(`refused: ${step.refused}`);
    at = step.device;
    if (step.response.status === 'ok' && !step.response.more && [...at.items.values()].every((item) => item.dirty.length === 0)) return at;
  }
  throw new Error('did not settle');
}
/** ルートの ID。 */
const R = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const put = (device: MemoryDevice, n: number, title: string) => edit(SYNC_KINDS, device, 'route', R(n), { id: R(n), name: title, currentVersion: R(n), createdAt: 1_800_000_000_000 } satisfies JsonObject);
/** 端末の、生きているルートの名前。 */
const titles = (device: MemoryDevice) => Object.fromEntries([...device.items.values()].filter((item) => item.kind === 'route' && item.value !== null).map((item) => [item.id, item.value?.['name']]));
/** 入れ物の表の中身の全部（表の名前ごと）。 */
const insideOf = () =>
  runInDurableObject(store(), (_instance, { storage }) =>
    Object.fromEntries(['sync_ledger', 'sync_groups', 'sync_devices', 'sync_device_traits', 'copy_erasure', 'sync_hold', 'copy_mark', 'copy_erased'].map((table) => [table, storage.sql.exec(`SELECT * FROM ${table}`).toArray()])),
  );

/** 端末を2台つないで、1つめの時点（ルート2つ）を取っておき、そのあと、書き足し・書き換え・消した入れ物。 */
async function lived() {
  for (const device of ['phone', 'desk']) expect(await store().linkDevice(device, RUNNING, { kind: 'pc', system: null, browser: null })).toBe('linked');
  let phone = await settle(put(put(newMemoryDevice('phone'), 1, 'はじめ'), 2, '消す前'));
  let desk = await settle(newMemoryDevice('desk'));
  await keep();
  const good = now;
  now += HOUR;
  phone = await settle(put(erase(phone, 'route', R(2)), 1, '直した'));
  desk = await settle(put(desk, 3, 'あとから'));
  phone = await settle(phone);
  now += HOUR;
  await keep();
  now += HOUR;
  return { phone, desk, good };
}
const LATEST = { [R(1)]: '直した', [R(3)]: 'あとから' };
/** 本人が、端末をつなぎ直して、管理者が、止めを外す。 */
async function reopen(...devices: string[]) {
  for (const device of devices) expect(await store().linkDevice(device, RUNNING)).toBe('linked');
  expect(await store().releaseSync(RUNNING)).toBe(true);
}

test('試験の作り物が要る訳：手元の実行環境の、本物の2つの口は、投げる（投げなくなったら、ここで見える）', async () => {
  await runInDurableObject(store(), async (_instance, { storage }) => {
    await expect(storage.getBookmarkForTime(Date.now() - HOUR)).rejects.toThrow('point-in-time recovery');
    await expect(storage.onNextSessionRestoreBookmark('mark')).rejects.toThrow('point-in-time recovery');
  });
});

describe('断る決まりと、起きたときの見分け', () => {
  const row = (at: number, more: Partial<CopyRestore> = {}): CopyRestore => ({ at, to: at - 50, erasedAt: null, undo: 'mark', outcome: 'landed', openedAt: null, ...more });
  const mark = (more: Partial<Mark> = {}): Mark => ({ settled: 0, how: 'landed', broken: false, leaving: null, ...more });

  test('起きたとき：行が無い・済ませた番号が追いついていれば、ふつう。離れる印が残っていれば、戻っていない。どちらでもなければ、戻っている', () => {
    expect(arrivalOf([], mark())).toStrictEqual({ is: 'usual', again: null });
    expect(arrivalOf([row(100)], mark({ settled: 100 }))).toStrictEqual({ is: 'usual', again: null });
    expect(arrivalOf([row(100)], mark({ settled: 101 }))).toStrictEqual({ is: 'usual', again: null });
    // 結果が、まだ書けていなければ、書き直す。
    expect(arrivalOf([row(100, { outcome: null })], mark({ settled: 100, how: 'broken' }))).toStrictEqual({ is: 'usual', again: 'broken' });
    expect(arrivalOf([row(100, { outcome: null })], mark({ settled: 100, how: 'stayed' }))).toStrictEqual({ is: 'usual', again: 'stayed' });
    expect(arrivalOf([row(100)], mark({ leaving: 100 }))).toMatchObject({ is: 'stayed' });
    expect(arrivalOf([row(100)], mark())).toMatchObject({ is: 'back' });
    // 前の復元の「離れる」印が残った時点に、着いた。
    expect(arrivalOf([row(200), row(100)], mark({ settled: 50, leaving: 100 }))).toMatchObject({ is: 'back', restore: { at: 200 } });
    // 戻らなかった、と書いた行：印が追いついていれば、ふつう。印が前の姿なら、あとから戻った。
    expect(arrivalOf([row(100, { outcome: 'stayed' })], mark({ settled: 100, how: 'stayed' }))).toStrictEqual({ is: 'usual', again: null });
    expect(arrivalOf([row(100, { outcome: 'stayed' })], mark({ settled: 50 }))).toMatchObject({ is: 'back', restore: { at: 100 } });
  });

  test('戻らなかった分は、見せる並びにも、断る決まりにも、入らない', () => {
    const rows = [row(300, { outcome: 'stayed', openedAt: 350 }), row(200, { outcome: null }), row(100, { openedAt: 150 })];
    expect(wentBack(rows).map(({ at }) => at)).toStrictEqual([200, 100]);
    expect([refusalOf(rows, 150, null), refusalOf(rows, 151, null), oldestOf(rows, null, REWIND_MAX_MS)]).toStrictEqual(['discarded', null, 151]);
    expect(overshootOf([row(400), ...rows], row(400), mark({ settled: 100 }), null)).toBeNull();
  });

  test('断る：写しを消した時刻まで・止めを外した時刻まで（いちばん新しいもの）。外していない復元は、数えない', () => {
    expect(refusalOf([], 10, null)).toBeNull();
    expect(refusalOf([], 10, 10)).toBe('erased');
    expect(refusalOf([], 11, 10)).toBeNull();
    const rows = [row(400), row(300, { openedAt: 350 }), row(100, { openedAt: 150 })];
    expect(refusalOf(rows, 350, null)).toBe('discarded');
    expect(refusalOf(rows, 351, null)).toBeNull();
    expect(refusalOf([row(400)], 1, null)).toBeNull();
    expect([laterOf(null, null), laterOf(1, null), laterOf(null, 2), laterOf(3, 2)]).toStrictEqual([null, 1, 2, 3]);
    // 管理者に見せる端は、断る決まりの、ちょうど隣。
    const at = 1_000 + REWIND_MAX_MS;
    expect([oldestOf([], null, at), oldestOf(rows, null, 360 + REWIND_MAX_MS), oldestOf(rows, 9_999, at)]).toStrictEqual([1_001, 361, 10_000]);
    expect(oldestOf(rows, null, REWIND_MAX_MS)).toBe(351);
    expect(REWIND_MAX_MS).toBe((30 * 24 - 1) * HOUR);
  });

  test('印は、およそ：消す前に着いたら erased・外した復元より前に着いたら discarded', () => {
    expect(overshootOf([row(100)], row(100), mark(), null)).toBeNull();
    expect(overshootOf([row(100)], row(100, { erasedAt: 40 }), mark(), 40)).toBeNull();
    expect(overshootOf([row(100)], row(100, { erasedAt: 40 }), mark(), 39)).toBe('erased');
    expect(overshootOf([row(100)], row(100, { erasedAt: 40 }), mark(), null)).toBe('erased');
    const rows = [row(300), row(200), row(100, { openedAt: 150 })];
    expect(overshootOf(rows, row(300), mark({ settled: 99 }), null)).toBe('discarded');
    expect(overshootOf(rows, row(300), mark({ settled: 100 }), null)).toBeNull();
    // 見るのは、その復元より前の復元だけ（自分が、もう外してあっても、数えない）。
    expect(overshootOf([row(100, { openedAt: 150 })], row(100, { openedAt: 150 }), mark(), null)).toBeNull();
  });
});

describe('戻す（rewindCopy）→ 起き直す → 直す', () => {
  test('写しは、その時点の中身。世代が変わり、つないだ端末は空、同期は止まっている。記録の入れ物に、結果が残る', async () => {
    const { good } = await lived();
    const before = await insideOf();
    const { at, state: after } = await rewound({ to: good });
    expect(after).toStrictEqual({ shape: { whole: true, kinds: { route: { live: 2, gone: 0, odd: 0 } }, bytes: after.shape.bytes, stray: 0, changedAt: T0 }, devices: 0, erasing: null, heldSince: now, erasedAt: null, broken: false, last: { at, outcome: 'landed' } });
    const inside = await insideOf();
    expect([before['sync_device_traits'], inside['sync_device_traits']]).toMatchObject([[{ kind: 'pc' }, { kind: 'pc' }], []]);
    const epochOf = (rows: unknown) => (JSON.parse((rows as { body: string }[])[0]?.body ?? '') as { meta: { epoch: string; lineage: object } }).meta;
    const [old, fresh] = [epochOf(before['sync_ledger']), epochOf(inside['sync_ledger'])];
    expect(fresh.epoch).not.toBe(old.epoch);
    expect(Object.keys(fresh.lineage)).toStrictEqual([old.epoch]);
    expect(await rowsOf()).toStrictEqual([{ at, to: good, erasedAt: null, undo: 'mark-1', outcome: 'landed', openedAt: null }]);
    // もう1度起きても、直し直さない。
    await evictDurableObject(store());
    expect(await insideOf()).toStrictEqual(inside);
  });

  test('端末2台：どちらも unlinked → つなぎ直すと sync-held → 止めを外すと、手元の新しい中身を送り直して、戻す前と同じ中身に、そろう', async () => {
    let { phone, desk, good } = await lived();
    await rewound({ to: good });
    expect(await exchange(phone)).toStrictEqual({ refused: 'unlinked' });
    expect(await store().linkDevice('phone', RUNNING)).toBe('linked');
    expect(await exchange(phone)).toStrictEqual({ refused: 'sync-held' });
    await reopen('desk');
    phone = await settle(phone);
    desk = await settle(desk);
    phone = await settle(phone);
    expect(titles(phone)).toStrictEqual(LATEST);
    expect(titles(desk)).toStrictEqual(LATEST);
    // 退避に入るのは、戻した写しにあった、古い値だけ。戻す前の、どちらの端末の値も、失わない。
    expect([...phone.effects, ...desk.effects].filter((effect) => effect.type === 'stash')).toMatchObject([{ id: R(1), value: { name: 'はじめ' }, why: 'replaced' }]);
    expect((await rowsOf())[0]?.openedAt).toBe(now);
  });

  test('端末を全部失った人：新しい端末をつなぐと、戻した時点の中身が、入る。戻す前の端末が、あとから来ても、そろう', async () => {
    const { phone, good } = await lived();
    await rewound({ to: good });
    await reopen('new-phone');
    let fresh = await settle(newMemoryDevice('new-phone'));
    expect(titles(fresh)).toStrictEqual({ [R(1)]: 'はじめ', [R(2)]: '消す前' });
    fresh = await settle(put(fresh, 4, '新しい端末で'));
    expect(await store().linkDevice('phone', RUNNING)).toBe('linked');
    const old = await settle(phone);
    fresh = await settle(fresh);
    expect(titles(old)).toStrictEqual({ ...LATEST, [R(4)]: '新しい端末で' });
    expect(titles(fresh)).toStrictEqual(titles(old));
  });

  test('戻す前へ、戻れる：番号（at）を渡すと、戻す直前の中身。そこから、また、別の時点へも', async () => {
    const { phone, good } = await lived();
    const first = await rewound({ to: good });
    now += 1000;
    const second = await rewound({ undo: first.at });
    expect(second.state.shape.kinds).toStrictEqual({ route: { live: 2, gone: 1, odd: 0 } });
    expect(second.at).toBeGreaterThan(first.at);
    now += 1000;
    const third = await rewound({ to: good });
    expect(third.state.shape.kinds).toStrictEqual(first.state.shape.kinds);
    expect((await rowsOf()).map((row) => row.outcome)).toStrictEqual(['landed', 'landed', 'landed']);
    await reopen('phone');
    expect(titles(await settle(phone))).toStrictEqual(LATEST);
  });

  test('止めを外したあとは、その前の時点へは、戻さない（discarded）。外したあとの時点へは、戻せる。戻す前の印も、使えない', async () => {
    const { phone, good } = await lived();
    const first = await rewound({ to: good });
    await reopen('phone');
    const after = await settle(phone);
    now += HOUR;
    await keep();
    const later = now;
    now += HOUR;
    const inside = await insideOf();
    expect(await rewind({ to: good })).toStrictEqual({ refused: 'discarded' });
    expect(await rewind({ to: first.at })).toStrictEqual({ refused: 'discarded' });
    expect(await rewind({ undo: first.at })).toStrictEqual({ refused: 'discarded' });
    expect(await insideOf()).toStrictEqual(inside);
    await rewound({ to: later });
    await reopen('phone');
    expect(titles(await settle(put(after, 5, 'さらに')))).toStrictEqual({ ...LATEST, [R(5)]: 'さらに' });
  });

  test('写しを消したあと：消した時より前へは、戻さない（erased）。消す予約があれば、erasing。時計が前に戻っても、番号は、必ず大きくなる', async () => {
    const { good } = await lived();
    await store().eraseCopy(RUNNING);
    expect(await rewind({ to: good })).toStrictEqual({ refused: 'erasing' });
    now += ERASE_WAIT_MS;
    expect(await rewind({ to: good })).toStrictEqual({ refused: 'erased' });
    expect((await state()).erasedAt).toBe(now);
    // 入れ物が知らない（この版より前に消した）ときは、記録の時刻で断る。
    name = `${name}-other`;
    const other = await lived();
    expect(await rewind({ to: other.good }, other.good)).toStrictEqual({ refused: 'erased' });
    const first = await rewound({ to: other.good });
    now -= 10 * HOUR;
    const second = await rewound({ to: first.at });
    expect(second.at).toBe(first.at + 1);
    // 入れ物の中の番号が、消えていても（入れ物ごと消したあと）、記録の入れ物の番号より、大きくなる。
    await store().wipe();
    expect(await rewind({ to: first.at })).toStrictEqual({ at: second.at + 1 });
  });

  test('写しを消した時刻は、消すたびに、新しくなる（2回め・3回めの前へも、戻さない）', async () => {
    await lived();
    for (let turn = 0; turn < 2; turn += 1) {
      await keep();
      const before = now;
      await store().eraseCopy(RUNNING);
      now += ERASE_WAIT_MS;
      expect((await state()).erasedAt).toBe(now);
      expect(await rewind({ to: before })).toStrictEqual({ refused: 'erased' });
    }
  });

  test('戻す前の印が無い・知らない番号は、gone。時刻から引けなければ、投げて、何も変わらない', async () => {
    const { good } = await lived();
    const inside = await insideOf();
    expect(await rewind({ undo: 12345 })).toStrictEqual({ refused: 'gone' });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    machine.faults.lookup = 'fails';
    // 外へ出すのは、決まった文だけ（もとの例外の文は、出さない）。
    expect(await rewind({ to: good }).then(() => 'ok', String)).toBe('Error: failed');
    expect(await insideOf()).toStrictEqual(inside);
    expect(await rowsOf()).toStrictEqual([]);
    expect((await store().listDevices(RUNNING)).devices).toHaveLength(2);
  });
});

describe('途中で落ちたとき', () => {
  test('頼みが通らずに落ちた：起き直すと、前の姿のまま（stayed）。端末は、続きから通る。行は残るが、戻す前へは、戻れない。もう1度、戻せる', async () => {
    const { phone, good } = await lived();
    const before = await insideOf();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    machine.faults.ask = 'refused';
    const { at, state: after } = await rewound({ to: good });
    expect(after).toMatchObject({ devices: 2, heldSince: null, last: { at, outcome: 'stayed' }, shape: { kinds: { route: { live: 2, gone: 1 } } } });
    const inside = await insideOf();
    for (const table of ['sync_ledger', 'sync_groups', 'sync_devices']) expect(inside[table]).toStrictEqual(before[table]);
    expect(await rowsOf()).toMatchObject([{ at, undo: null, outcome: 'stayed', openedAt: null }]);
    await cuts().undoOfCopyRestore(String(store().id), at, 'mark');
    expect(await rewind({ undo: at })).toStrictEqual({ refused: 'gone' });
    expect(titles(await settle(phone))).toStrictEqual(LATEST);
    delete machine.faults.ask;
    expect((await rewound({ to: good })).state.last?.outcome).toBe('landed');
  });

  test('戻らなかった、と決めたあとに、頼みが効いた：次に起きたときに気づいて、直す（黙って、古い中身で、動かない）', async () => {
    const { phone, good } = await lived();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    machine.faults.ask = 'late';
    const { at, state: stayed } = await rewound({ to: good });
    expect(stayed).toMatchObject({ devices: 2, heldSince: null, last: { at, outcome: 'stayed' } });
    // 別の訳で、同期を止めて、外しても、その行には、外した時刻が付かない。
    await store().holdSync(RUNNING);
    expect(await store().releaseSync(RUNNING)).toBe(true);
    now += HOUR;
    await machine.takeEffect(store());
    expect(await state()).toMatchObject({ devices: 0, heldSince: now, last: { at, outcome: 'landed' }, shape: { kinds: { route: { live: 2, gone: 0 } } } });
    expect(await rowsOf()).toMatchObject([{ at, undo: null, outcome: 'landed', openedAt: null }]);
    expect(await exchange(phone)).toStrictEqual({ refused: 'unlinked' });
    await reopen('phone');
    expect(titles(await settle(phone))).toMatchObject(LATEST);
  });

  test('頼みが通ったのに落ちた（返事が、失われた）：起き直すと、戻っていて、直してある。戻す前の印は、無い', async () => {
    const { good } = await lived();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    machine.faults.ask = 'lost';
    const { at, state: after } = await rewound({ to: good });
    expect(after).toMatchObject({ devices: 0, heldSince: now, last: { at, outcome: 'landed' } });
    expect(await rowsOf()).toMatchObject([{ at, undo: null, outcome: 'landed' }]);
    expect(await rewind({ undo: at })).toStrictEqual({ refused: 'gone' });
  });

  test('記録の入れ物に書けなければ、戻らない（stayed）', async () => {
    const { good } = await lived();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await machine.fit(store());
    await runInDurableObject<UserStore, void>(store(), (instance) => {
      const held = instance as unknown as { env: { CUTS: { get: (id: never) => object } } };
      const real = held.env.CUTS;
      held.env = { ...held.env, CUTS: { ...real, idFromName: () => 'cuts', get: () => ({ copyRestores: async () => [], startCopyRestore: async () => Promise.reject(new Error('down')) }) } } as never;
    });
    const reply = await store().rewindCopy({ to: good }, null, RUNNING);
    expect(reply).toHaveProperty('at');
    expect((await state()).devices).toBe(2);
    expect(await rowsOf()).toStrictEqual([]);
  });

  test('戻ったのに、記録の入れ物が答えないあいだは、起きない（どの口も、落ちる）。答えれば、直してから、受ける', async () => {
    const { phone, good } = await lived();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await rewind({ to: good });
    // 記録の入れ物の、行を読む口だけが、落ちる。
    const id = String(store().id);
    await runInDurableObject(cuts(), (_instance, { storage }) => void storage.sql.exec(`ALTER TABLE copy_restores RENAME TO away`));
    for (let turn = 0; turn < 3; turn += 1) {
      expect(await fell(() => exchange(phone))).toBe(true);
      expect(await fell(async () => await store().linkDevice('phone', RUNNING))).toBe(true);
    }
    await runInDurableObject(cuts(), (_instance, { storage }) => void storage.sql.exec(`ALTER TABLE away RENAME TO copy_restores`));
    expect(await exchange(phone)).toStrictEqual({ refused: 'unlinked' });
    expect(await cuts().copyRestores(id)).toMatchObject([{ outcome: 'landed' }]);
  });

  test('戻って直したのに、結果を書けなかった：そのまま動く。次に起きたときに、書き直す', async () => {
    const { good } = await lived();
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ending = vi.spyOn(CutLog.prototype, 'endCopyRestore').mockImplementation(() => {
      throw new Error('down');
    });
    const { at, state: after } = await rewound({ to: good });
    expect(after).toMatchObject({ devices: 0, last: { at, outcome: 'landed' } });
    expect(await rowsOf()).toMatchObject([{ at, outcome: null }]);
    expect(log.mock.calls.map(([head]) => head)).toContain('cut log failed');
    ending.mockRestore();
    const inside = await insideOf();
    await evictDurableObject(store());
    expect(await insideOf()).toStrictEqual(inside);
    expect(await rowsOf()).toMatchObject([{ at, outcome: 'landed' }]);
  });

  test('返事が、返らないとき：決めた長さで切る（起きるとき・時刻から引くとき・戻ると頼むとき）。長さは、10 秒', { timeout: 20_000 }, async () => {
    const { phone, good } = await lived();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // 待つ長さだけを、短くする（にせの時計を外から進めると、入れ物の中の続きが、試験の側で動いて、実行環境が止める）。
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number) => real(run, ms === STEP_WAIT_MS ? 50 : ms)) as typeof setTimeout);
    // 時刻から引く口が、返らない：何も変わらない。
    machine.faults.lookup = 'hangs';
    await machine.fit(store());
    expect(await fell(async () => await store().rewindCopy({ to: good }, null, RUNNING))).toBe(true);
    delete machine.faults.lookup;
    expect((await state()).devices).toBe(2);
    expect(await rowsOf()).toStrictEqual([]);
    // 戻ると頼んだ返事が、返らない：起き直して、決まる。
    machine.faults.ask = 'hangs';
    await machine.fit(store());
    expect(await store().rewindCopy({ to: good }, null, RUNNING)).toHaveProperty('at');
    delete machine.faults.ask;
    // 起きるときに、記録の入れ物が、返らない：起きない。
    const asking = vi.spyOn(CutLog.prototype, 'copyRestores').mockImplementation(() => new Promise(() => undefined) as never);
    expect(await fell(async () => await store().listDevices(RUNNING))).toBe(true);
    expect(await fell(() => exchange(phone))).toBe(true);
    asking.mockRestore();
    expect(await exchange(phone)).toStrictEqual({ refused: 'unlinked' });
    expect((await state()).last?.outcome).toBe('landed');
    expect(STEP_WAIT_MS).toBe(10_000);
  });

  test('戻す支度と、止めを外すあいだ（記録の入れ物を待つあいだ）は、ほかの呼び出しを、待たせる', async () => {
    const { good } = await lived();
    /** 記録の入れ物の、その口だけを、少し遅くする。 */
    const slowly = <K extends 'copyRestores' | 'openCopyRestores'>(key: K) => {
      const real = CutLog.prototype[key] as (...args: unknown[]) => unknown;
      return vi.spyOn(CutLog.prototype, key).mockImplementation(async function (this: CutLog, ...args: unknown[]) {
        await new Promise((next) => setTimeout(next, 150));
        return real.apply(this, args);
      } as never);
    };
    await machine.fit(store());
    const reading = slowly('copyRestores');
    const one = store();
    const rewinding = one.rewindCopy({ to: good }, null, RUNNING);
    // 支度のあいだに来た端末は、足されない（待って、起き直しに当たって、落ちる）。
    const linking = fell(async () => await one.linkDevice('late', RUNNING));
    expect(await rewinding).toHaveProperty('at');
    expect(await linking).toBe(true);
    reading.mockRestore();
    expect((await state()).devices).toBe(0);

    const opening = slowly('openCopyRestores');
    const two = store();
    const releasing = two.releaseSync(RUNNING);
    const listing = two.listDevices(RUNNING);
    expect(await releasing).toBe(true);
    // 外し終えてから、読む。
    expect((await listing).heldSince).toBeNull();
    opening.mockRestore();
  });

  test('止めを外すとき、記録の入れ物に書けなければ、外さない', async () => {
    const { phone, good } = await lived();
    await rewound({ to: good });
    await store().linkDevice('phone', RUNNING);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await runInDurableObject(cuts(), (_instance, { storage }) => void storage.sql.exec(`ALTER TABLE copy_restores RENAME TO away`));
    expect(await fell(async () => await store().releaseSync(RUNNING))).toBe(true);
    await runInDurableObject(cuts(), (_instance, { storage }) => void storage.sql.exec(`ALTER TABLE away RENAME TO copy_restores`));
    expect(await exchange(phone)).toStrictEqual({ refused: 'sync-held' });
    expect(await store().releaseSync(RUNNING)).toBe(true);
    expect(await store().releaseSync(RUNNING)).toBe(false);
  });

  test('戻す支度のあとに、入れ物ごと消す（退会の期限）が来たら、消さずに、落ちる。次は、起き直した入れ物を、消せる', async () => {
    const { good } = await lived();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await rewind({ to: good });
    expect(await fell(async () => await store().wipe())).toBe(true);
    await store().wipe();
    expect((await state()).shape.kinds).toStrictEqual({});
  });
});

describe('戻った先が、思ったところでなかったとき', () => {
  test('戻った先に、写しを消す予約と、同期を止める印があった：予約は、無くす（目覚ましも）。止めた時刻は、今にする', async () => {
    const { phone } = await lived();
    await store().holdSync(RUNNING);
    await store().eraseCopy(RUNNING);
    now += 1;
    await keep();
    const there = now;
    now += HOUR;
    await store().keepCopy(RUNNING);
    await store().releaseSync(RUNNING);
    now += HOUR;
    await rewind({ to: there });
    // 目覚ましは、戻るかどうか、文書に無い。残っていたとしても、外す。
    await runInDurableObject(store(), (_instance, { storage }) => storage.setAlarm(now + 1000 * HOUR));
    const after = await state();
    expect(after).toMatchObject({ erasing: null, heldSince: now, devices: 0, last: { outcome: 'landed' } });
    expect(await runInDurableObject(store(), (_instance, { storage }) => storage.getAlarm())).toBe(null);
    await reopen('phone');
    expect(titles(await settle(phone))).toStrictEqual(LATEST);
  });

  test('台帳が壊れていた時点：broken。止めは、外せない。別の時点か、戻す前へ、戻れば、外せる', async () => {
    const { phone, good } = await lived();
    const seconds = now;
    await runInDurableObject(store(), (_instance, { storage }) => void storage.sql.exec(`UPDATE sync_ledger SET body = '{'`));
    now += HOUR;
    await machine.keep(store(), now);
    await runInDurableObject(store(), (_instance, { storage }) => void storage.sql.exec(`UPDATE sync_ledger SET body = '{'`));
    now += HOUR;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const first = await rewound({ to: seconds + HOUR });
    expect(first.state).toMatchObject({ broken: true, last: { outcome: 'broken' }, shape: { whole: false }, devices: 0 });
    expect(await store().releaseSync(RUNNING)).toBe('broken');
    expect((await rowsOf())[0]).toMatchObject({ outcome: 'broken', openedAt: null });
    // 頼みが通らなくても、使えないことは、変わらない。
    machine.faults.ask = 'refused';
    expect((await rewound({ to: good })).state).toMatchObject({ broken: true, last: { outcome: 'stayed' } });
    delete machine.faults.ask;
    expect((await rewound({ to: good })).state).toMatchObject({ broken: false, last: { outcome: 'landed' } });
    await reopen('phone');
    expect(titles(await settle(phone))).toStrictEqual(LATEST);
  });

  test('使えない写しは、消して、やり直すこともできる：予約の期限が来れば、使えない印も消えて、止めを外せる', async () => {
    const { good } = await lived();
    await runInDurableObject(store(), (_instance, { storage }) => void storage.sql.exec(`UPDATE sync_groups SET body = 'x'`));
    now += 1;
    await machine.keep(store(), now);
    now += HOUR;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect((await rewound({ to: now - HOUR })).state.broken).toBe(true);
    await store().eraseCopy(RUNNING);
    now += ERASE_WAIT_MS;
    expect(await state()).toMatchObject({ broken: false, shape: { whole: true, kinds: {} }, heldSince: expect.any(Number) as number });
    expect(await store().releaseSync(RUNNING)).toBe(true);
    expect(await rewind({ to: good })).toStrictEqual({ refused: 'erased' });
  });

  test('印が、消す前まで行きすぎたら、消した写しを、残さない（空の写しに、なる）', async () => {
    const { phone } = await lived();
    await store().eraseCopy(RUNNING);
    now += ERASE_WAIT_MS;
    expect((await state()).erasedAt).toBe(now);
    const erasedAt = now;
    now += HOUR;
    // 消したあとの時刻で引いたのに、消す前の写しに着く（作り物は、時刻より前の、いちばん新しい写し）。
    const { state: after } = await rewound({ to: now - 1 });
    expect(after).toMatchObject({ shape: { kinds: {} }, erasedAt, broken: false, last: { outcome: 'landed' } });
    await reopen('phone');
    expect(titles(await settle(phone))).toStrictEqual(LATEST);
  });

  test('印が、止めを外した復元より前まで行きすぎたら、broken（止めを外せない）。戻す前へは、戻れる', async () => {
    const { phone, good } = await lived();
    await rewound({ to: good });
    await reopen('phone');
    const synced = await settle(phone);
    now += HOUR;
    const { at, state: far } = await rewound({ to: now - 1 });
    expect(far).toMatchObject({ broken: true, last: { outcome: 'broken' }, shape: { whole: true } });
    expect(await store().releaseSync(RUNNING)).toBe('broken');
    expect((await rewound({ undo: at })).state).toMatchObject({ broken: false, last: { outcome: 'landed' } });
    await reopen('phone');
    expect(titles(await settle(synced))).toStrictEqual(LATEST);
  });
});

describe('様子を見る（copyState）', () => {
  test('種類ごとの数・消した印・はぐれた行・形の合わない1件・最後に受けた時刻。中身は、出ない', async () => {
    await lived();
    await runInDurableObject(store(), (_instance, { storage }) => void storage.sql.exec(`INSERT INTO sync_groups (n, toc, body) VALUES (99, '[]', '')`));
    const { shape } = await state();
    expect(shape).toMatchObject({ whole: true, stray: 1, changedAt: T0 + HOUR, kinds: { route: { live: 2, gone: 1, odd: 0 } } });
    expect(shape.bytes).toBeGreaterThan(0);
    expect(JSON.stringify(await state())).not.toMatch(/直した|00000000-|phone/);
    // 行が無い・目次が読めない・台帳が、読めないか、無い：どれも、whole が false で、投げない。
    for (const broken of [`DELETE FROM sync_groups WHERE n < 99`, `UPDATE sync_groups SET toc = '{' WHERE n < 99`, `UPDATE sync_ledger SET body = '{}'`, `DELETE FROM sync_ledger`]) {
      name = `${name}-x`;
      await lived();
      expect((await state()).shape.whole).toBe(true);
      await runInDurableObject(store(), (_instance, { storage }) => void storage.sql.exec(broken));
      expect((await state()).shape.whole, broken).toBe(false);
    }
  });

  test('一覧と、目次と、中身の、どれか1つでも合わなければ、whole が false。形の合わない1件は、数えるだけ', async () => {
    type Listed = { n: number; min: number; max: number; gone: number };
    type Kept = { ledger: { meta: { seq: number }; next: number; groups: Listed[] }; rows: { n: number; toc: string; body: string }[] };
    /** 入れ物の表を、値にして、変えて、書き戻す。 */
    const tamper = (change: (kept: Kept, group: Listed, row: Kept['rows'][number]) => void) =>
      runInDurableObject(store(), (_instance, { storage: { sql } }) => {
        const ledger = JSON.parse(sql.exec<{ body: string }>(`SELECT body FROM sync_ledger`).one().body) as Kept['ledger'];
        const kept: Kept = { ledger, rows: sql.exec<Kept['rows'][number]>(`SELECT n, toc, body FROM sync_groups`).toArray() };
        change(kept, kept.ledger.groups[0] as Listed, kept.rows[0] as Kept['rows'][number]);
        sql.exec(`UPDATE sync_ledger SET body = ?`, JSON.stringify(kept.ledger));
        sql.exec(`DELETE FROM sync_groups`);
        for (const { n, toc, body } of kept.rows) sql.exec(`INSERT INTO sync_groups (n, toc, body) VALUES (?, ?, ?)`, n, toc, body);
      });
    const cases: Record<string, [Parameters<typeof tamper>[0], { whole: boolean; odd: number }]> = {
      'そのまま': [() => undefined, { whole: true, odd: 0 }],
      '一覧の、番号の始め': [(_kept, group) => (group.min -= 1), { whole: false, odd: 0 }],
      '一覧の、番号の終わり': [(_kept, group) => (group.max += 1), { whole: false, odd: 0 }],
      '一覧の、消した時刻': [(_kept, group) => (group.gone += 1), { whole: false, odd: 0 }],
      '目次より、中身が多い': [(_kept, _group, row) => (row.body += `\n${row.body.split('\n')[0] ?? ''}`), { whole: false, odd: 0 }],
      '台帳の番号より、先の1件': [({ ledger }, group) => (ledger.meta.seq = group.max - 1), { whole: false, odd: 0 }],
      '同じ1件が、2か所': [
        ({ ledger, rows }, group, row) => {
          ledger.groups.push({ ...group, n: ledger.next });
          rows.push({ ...row, n: ledger.next });
          ledger.next += 1;
        },
        { whole: false, odd: 0 },
      ],
      '中身の番号が、ちがう1件': [
        (_kept, _group, row) => {
          const lines = row.body.split('\n').map((line) => JSON.parse(line) as { value: { id: string } | null });
          const live = lines.find((line) => line.value !== null)?.value;
          if (live) live.id = R(9);
          row.body = lines.map((line) => JSON.stringify(line)).join('\n');
        },
        { whole: true, odd: 1 },
      ],
    };
    for (const [what, [change, expected]] of Object.entries(cases)) {
      name = `${name}-x`;
      await lived();
      await tamper(change);
      const { shape } = await state();
      expect({ whole: shape.whole, odd: shape.kinds['route']?.odd }, what).toStrictEqual(expected);
    }
  });

  test('1度も使っていない入れ物：空で、壊れていない', async () => {
    expect(await state()).toStrictEqual({ shape: { whole: true, kinds: {}, bytes: 0, stray: 0, changedAt: null }, devices: 0, erasing: null, heldSince: null, erasedAt: null, broken: false, last: null });
  });
});

test('断らずに戻すと、どうなるか：外したあとの世代を知らない写しに戻すと、端末は、土台を失い、消したものが戻る（だから、断る）', async () => {
  const { phone, good } = await lived();
  await rewound({ to: good });
  await reopen('phone');
  let mine = await settle(phone);
  now += HOUR;
  // 断る決まりを、外す（記録の入れ物の、外した時刻を消す）。
  await runInDurableObject(cuts(), (_instance, { storage }) => void storage.sql.exec(`UPDATE copy_restores SET opened_at = NULL`));
  await rewound({ to: good });
  await reopen();
  await store().linkDevice('phone', RUNNING);
  mine = await settle(mine);
  expect(titles(mine)).toHaveProperty([R(2)], '消す前');
});
