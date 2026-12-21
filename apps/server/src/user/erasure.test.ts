import { edit, FIRST_TIMES_ID, incoming, type MemoryDevice, newDeviceMeta, newMemoryDevice, outgoing, requestOf, SYNC_KINDS, type SyncResponse, syncResponseSchema } from '@eliterundb/sync';
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { DEVICE_LIMIT } from './devices.ts';
import { ERASE_WAIT_MS, ERASED_TABLES, Erasure } from './erasure.ts';
import type { SyncReply } from './stores.ts';
import type { UserStore } from './user-store.ts';

// 利用者ごとの入れ物（本物の Durable Object）の、サーバーの写しを消す予約（DK-0079）。
// 道（api.ts）を通した確かめは、api-devices.test.ts。表の形の版は、devices.test.ts。
// 入れ物の時計（`Date.now`）は、にせもの。目覚ましは、実行環境の本物（鳴らすのは、試験の道具。時刻は、見ずに、すぐ鳴らす）。
// にせの時刻は、本物の今より、ずっと先に置く（掛けた目覚ましが、試験のあいだに、ひとりでに鳴らないように）。

const T0 = 4_000_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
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
  const response = answerOf(await stub.sync(bytesOf(out.request)));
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

/** 端末を2つつないで、1つめが、印を1つ送った入れ物。 */
async function synced(): Promise<{ stub: Stub; device: MemoryDevice }> {
  const stub = fresh();
  for (const name of ['device-1', 'device-2']) expect(await stub.linkDevice(name)).toBe('linked');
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

  test('消すのは、決めた表（同期の台帳・まとまり・つないだ端末・予約）の行の全部。表と、表の形の版は、残る', async () => {
    await inStore((erasure, sql) => {
      sql.exec(`INSERT INTO sync_ledger (id, body) VALUES (1, '{}')`);
      for (const n of [1, 2, 3]) sql.exec(`INSERT INTO sync_groups (n, toc, body) VALUES (?, '[]', '')`, n);
      for (const name of ['a', 'b']) sql.exec(`INSERT INTO sync_devices (name, linked_at) VALUES (?, 1)`, name);
      erasure.request(1_000);
      erasure.erase();
      for (const table of ERASED_TABLES) expect(sql.exec(`SELECT count(*) AS n FROM ${table}`).one(), table).toStrictEqual({ n: 0 });
      expect(sql.exec('SELECT version FROM schema_version').toArray()).toStrictEqual([{ version: 3 }]);
      // 何も無い入れ物で呼んでも、同じ（投げない）。
      erasure.erase();
      expect(erasure.pending()).toBeNull();
    });
  });

  test('消す表は、入れ物の表の全部（表の形の版の表を、除く）。表を足したら、消すか、残すかを、ここで決める', async () => {
    await inStore((_erasure, sql) => {
      const tables = sql
        .exec<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY name`)
        .toArray()
        .map((row) => row.name);
      /** 消さずに、残す表。 */
      const kept = ['schema_version'];
      expect([...ERASED_TABLES, ...kept].sort()).toStrictEqual(tables);
    });
  });

  test('消す途中で止まったら、何も消えない（1回の書き込み）', async () => {
    await inStore((_erasure, sql, storage) => {
      sql.exec(`INSERT INTO sync_ledger (id, body) VALUES (1, '{}')`);
      sql.exec(`INSERT INTO sync_groups (n, toc, body) VALUES (1, '[]', '')`);
      sql.exec(`INSERT INTO sync_devices (name, linked_at) VALUES ('a', 1)`);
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
  test('置くと、予約と、消す時刻の目覚まし。その場では、何も消さない（写しも、つないだ端末も、そのまま）。一覧の答えに、予約が載る', async () => {
    const { stub } = await synced();
    const before = await insideOf(stub);
    expect(before).toMatchObject({ groups: 1, devices: 2, erasure: [], alarm: null });
    expect(await stub.eraseCopy()).toStrictEqual({ requestedAt: T0, dueAt: T0 + ERASE_WAIT_MS });
    expect(await insideOf(stub)).toStrictEqual({ ...before, erasure: [{ id: 1, requested_at: T0, due_at: T0 + ERASE_WAIT_MS }], alarm: T0 + ERASE_WAIT_MS });
    const listed = await stub.listDevices();
    expect(listed.erasing).toStrictEqual({ requestedAt: T0, dueAt: T0 + ERASE_WAIT_MS });
    expect(listed.devices.map((row) => row.device)).toStrictEqual(['device-1', 'device-2']);
    expect(listed.limit).toBe(DEVICE_LIMIT);
  });

  test('もう一度置いても、何も変わらない（選んだ時刻も、消す時刻も、目覚ましも、前のまま）', async () => {
    const { stub } = await synced();
    const first = await stub.eraseCopy();
    const inside = await insideOf(stub);
    now = T0 + 3 * DAY;
    expect(await stub.eraseCopy()).toStrictEqual(first);
    expect(await insideOf(stub)).toStrictEqual(inside);
  });

  test('何も無い入れ物（同期したことが無い人）でも、置ける。取り消せる', async () => {
    const stub = fresh();
    expect(await stub.eraseCopy()).toStrictEqual({ requestedAt: T0, dueAt: T0 + ERASE_WAIT_MS });
    expect(await insideOf(stub)).toStrictEqual({ ...EMPTY, erasure: [{ id: 1, requested_at: T0, due_at: T0 + ERASE_WAIT_MS }], alarm: T0 + ERASE_WAIT_MS });
    expect(await stub.keepCopy()).toBe(true);
    expect(await insideOf(stub)).toStrictEqual(EMPTY);
  });

  test('予約があるあいだ、同期の要求は、どの端末のものも、unlinked（同期の表を、読まない・書かない）。読めない要求は、bad-request', async () => {
    const { stub, device } = await synced();
    await stub.eraseCopy();
    const before = await insideOf(stub);
    // 何も送らない要求・変更を載せた要求・つないでいない端末の要求。
    expect(await stub.sync(bytesOf(requestOf(newDeviceMeta('device-2'))))).toStrictEqual(UNLINKED);
    expect(await stub.sync(bytesOf(outgoing(SYNC_KINDS, edit(SYNC_KINDS, device, 'firstTimes', FIRST_TIMES_ID, { marks: ['tour.done', 'tour.second'] })).request))).toStrictEqual(UNLINKED);
    expect(await stub.sync(bytesOf(requestOf(newDeviceMeta('stranger'))))).toStrictEqual(UNLINKED);
    expect(await stub.sync(new TextEncoder().encode('{'))).toStrictEqual({ ok: false, code: 'bad-request' });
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
    expect(await stub.sync(bytesOf(requestOf(newDeviceMeta('device-1'))))).toStrictEqual(UNLINKED);
    await runInDurableObject(stub, (_instance, state) => {
      Reflect.deleteProperty(state.storage.sql, 'exec');
    });
    expect(queries).toStrictEqual(['SELECT requested_at, due_at FROM copy_erasure WHERE id = 1']);
  });

  test('予約があるあいだ、つなぐ口は、端末を足さずに、erasing（もう一覧にある端末でも）。外すのは、できる', async () => {
    const { stub } = await synced();
    await stub.eraseCopy();
    expect(await stub.linkDevice('device-3')).toBe('erasing');
    expect(await stub.linkDevice('device-1')).toBe('erasing');
    expect((await stub.listDevices()).devices.map((row) => row.device)).toStrictEqual(['device-1', 'device-2']);
    expect(await stub.unlinkDevice('device-2')).toBe(true);
    expect(await stub.unlinkDevice('device-2')).toBe(false);
    expect((await stub.listDevices()).devices.map((row) => row.device)).toStrictEqual(['device-1']);
    expect((await stub.listDevices()).erasing).toStrictEqual({ requestedAt: T0, dueAt: T0 + ERASE_WAIT_MS });
  });

  test('取り消すと、予約も、目覚ましも、消える。写しも、つないだ端末も、前のまま：端末は、見比べ直さずに、続きから、同期できる', async () => {
    const { stub, device } = await synced();
    const before = await insideOf(stub);
    await stub.eraseCopy();
    now = T0 + 6 * DAY;
    expect(await stub.keepCopy()).toBe(true);
    expect(await insideOf(stub)).toStrictEqual(before);
    expect((await stub.listDevices()).erasing).toBeNull();
    // 送ってあった端末：続きから（見比べ直し〔resync〕に、ならない）。
    const next = await exchange(stub, edit(SYNC_KINDS, device, 'firstTimes', FIRST_TIMES_ID, { marks: ['tour.done', 'tour.second'] }));
    expect(next.response).toMatchObject({ status: 'ok', cursor: 2, results: [{ outcome: 'applied' }] });
    // もう1つの端末：写しを、受け取れる。
    const other = await exchange(stub, newMemoryDevice('device-2'));
    expect(other.response).toMatchObject({ status: 'ok', cursor: 2 });
    expect(marksOf(other.device)).toStrictEqual({ marks: ['tour.done', 'tour.second'] });
    expect(await stub.linkDevice('device-3')).toBe('linked');
    // もう一度取り消しても、何も無い。
    expect(await stub.keepCopy()).toBe(false);
  });

  test('予約が無ければ、取り消しは、false（何も変えない）', async () => {
    const { stub } = await synced();
    const before = await insideOf(stub);
    expect(await stub.keepCopy()).toBe(false);
    expect(await insideOf(stub)).toStrictEqual(before);
    const empty = fresh();
    expect(await empty.keepCopy()).toBe(false);
    expect(await insideOf(empty)).toStrictEqual(EMPTY);
  });

  test('取り消したあとに、置き直すと、新しい予約（選んだ時刻から、7日）', async () => {
    const { stub } = await synced();
    await stub.eraseCopy();
    now = T0 + 5 * DAY;
    expect(await stub.keepCopy()).toBe(true);
    now = T0 + 6 * DAY;
    expect(await stub.eraseCopy()).toStrictEqual({ requestedAt: T0 + 6 * DAY, dueAt: T0 + 13 * DAY });
    expect((await insideOf(stub)).alarm).toBe(T0 + 13 * DAY);
    // 前の予約の期限（7日め）では、消えない。
    now = T0 + 7 * DAY;
    expect((await stub.listDevices()).devices).toHaveLength(2);
    expect((await insideOf(stub)).groups).toBe(1);
  });

  test('予約は、入れ物ごと（ほかの人の予約は、こちらに、効かない）', async () => {
    const one = await synced();
    const two = await synced();
    await one.stub.eraseCopy();
    expect((await two.stub.listDevices()).erasing).toBeNull();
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
    await stub.eraseCopy();
    now = T0 + ERASE_WAIT_MS;
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await insideOf(stub)).toStrictEqual(EMPTY);
    expect(await stub.listDevices()).toStrictEqual({ devices: [], limit: DEVICE_LIMIT, erasing: null });
    // もう、鳴らすものは、無い。
    expect(await runDurableObjectAlarm(stub)).toBe(false);
  });

  test('目覚ましが、期限の前に鳴ったら、消さずに、期限に掛け直す', async () => {
    const { stub } = await synced();
    await stub.eraseCopy();
    const before = await insideOf(stub);
    now = T0 + ERASE_WAIT_MS - 1;
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await insideOf(stub)).toStrictEqual(before);
    expect(before.alarm).toBe(T0 + ERASE_WAIT_MS);
  });

  test('期限の1ミリ秒前までは、消さない。期限の時刻からは、消す', async () => {
    const { stub } = await synced();
    await stub.eraseCopy();
    now = T0 + ERASE_WAIT_MS - 1;
    expect((await stub.listDevices()).erasing).toStrictEqual({ requestedAt: T0, dueAt: T0 + ERASE_WAIT_MS });
    expect(await insideOf(stub)).toMatchObject({ groups: 1, devices: 2 });
    now = T0 + ERASE_WAIT_MS;
    expect(await stub.listDevices()).toStrictEqual({ devices: [], limit: DEVICE_LIMIT, erasing: null });
    expect(await insideOf(stub)).toStrictEqual(EMPTY);
  });

  test('目覚ましが鳴らなくても、期限のあとに、最初に呼ばれた口が、消す（一覧・つなぐ・外す・同期の要求・予約を置く・取り消す）', async () => {
    const calls: readonly [string, (stub: Stub) => Promise<unknown>, unknown, Partial<Awaited<ReturnType<typeof insideOf>>>][] = [
      ['一覧', (stub) => stub.listDevices(), { devices: [], limit: DEVICE_LIMIT, erasing: null }, EMPTY],
      // 消したあとの、新しい一覧に、足す。
      ['つなぐ', (stub) => stub.linkDevice('device-9'), 'linked', { ...EMPTY, devices: 1 }],
      ['外す', (stub) => stub.unlinkDevice('device-1'), false, EMPTY],
      // つないであった端末も、一覧ごと消えているので、つながれていない。
      ['同期の要求', (stub) => stub.sync(bytesOf(requestOf(newDeviceMeta('device-1')))), UNLINKED, EMPTY],
      // 前の予約を片付けてから、新しい予約を置く（何も無い入れ物に）。
      [
        '予約を置く',
        (stub) => stub.eraseCopy(),
        { requestedAt: T0 + 8 * DAY, dueAt: T0 + 15 * DAY },
        { ...EMPTY, erasure: [{ id: 1, requested_at: T0 + 8 * DAY, due_at: T0 + 15 * DAY }], alarm: T0 + 15 * DAY },
      ],
      // 期限が来ていた予約は、取り消せない（消したものは、戻らない）。
      ['取り消す', (stub) => stub.keepCopy(), false, EMPTY],
    ];
    for (const [name, call, answer, inside] of calls) {
      now = T0;
      const { stub } = await synced();
      await stub.eraseCopy();
      // 目覚ましを、外しておく（鳴らなかったことにする）。
      await runInDurableObject(stub, (_instance, state) => state.storage.deleteAlarm());
      now = T0 + 8 * DAY;
      expect(await call(stub), name).toStrictEqual(answer);
      expect(await insideOf(stub), name).toStrictEqual(inside);
    }
  });

  test('読めない同期の要求は、期限のあとでも、何も消さない（次の、読める呼び出しが、消す）', async () => {
    const { stub } = await synced();
    await stub.eraseCopy();
    const before = await insideOf(stub);
    now = T0 + 8 * DAY;
    expect(await stub.sync(new TextEncoder().encode('{'))).toStrictEqual({ ok: false, code: 'bad-request' });
    expect(await insideOf(stub)).toStrictEqual(before);
    expect(await stub.sync(bytesOf(requestOf(newDeviceMeta('device-1'))))).toStrictEqual(UNLINKED);
    expect(await insideOf(stub)).toStrictEqual(EMPTY);
  });

  test('予約があるあいだは、口が呼ばれるたびに、目覚ましを、期限に掛け直す（失われていても、戻る）。予約が無ければ、掛けない', async () => {
    const calls: readonly [string, (stub: Stub) => Promise<unknown>][] = [
      ['一覧', (stub) => stub.listDevices()],
      ['つなぐ', (stub) => stub.linkDevice('device-9')],
      ['外す', (stub) => stub.unlinkDevice('device-2')],
      ['同期の要求', (stub) => stub.sync(bytesOf(requestOf(newDeviceMeta('device-1'))))],
      ['予約を置く', (stub) => stub.eraseCopy()],
    ];
    for (const [name, call] of calls) {
      now = T0;
      const { stub } = await synced();
      // 予約が無いあいだは、掛けない（予約を置く口は、除く）。
      if (name !== '予約を置く') {
        await call(stub);
        expect((await insideOf(stub)).alarm, name).toBeNull();
      }
      await stub.eraseCopy();
      await runInDurableObject(stub, (_instance, state) => state.storage.deleteAlarm());
      expect((await insideOf(stub)).alarm, name).toBeNull();
      now = T0 + DAY;
      await call(stub);
      expect((await insideOf(stub)).alarm, name).toBe(T0 + ERASE_WAIT_MS);
    }
  });

  test('消したあとに、つなぎ直した端末は、見比べ直して、手元の全部を、新しい写しに送り直す（消す前の写しの中身は、戻らない）', async () => {
    const { stub, device } = await synced();
    // 2つめの端末だけが知っている印は、無い。サーバーにだけある1件も、無い（消したら、どの端末の手元にも無いものは、戻らない）。
    const ledger = (await insideOf(stub)).ledger;
    await stub.eraseCopy();
    now = T0 + ERASE_WAIT_MS;
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    // つなぎ直すまでは、受けない（同期の表も、出来ない）。
    expect(await stub.sync(bytesOf(outgoing(SYNC_KINDS, device).request))).toStrictEqual(UNLINKED);
    expect(await insideOf(stub)).toStrictEqual(EMPTY);
    expect(await stub.linkDevice('device-1')).toBe('linked');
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
    expect(await stub.linkDevice('device-5')).toBe('linked');
    const fetched = await exchange(stub, newMemoryDevice('device-5'));
    expect(marksOf(fetched.device)).toStrictEqual({ marks: ['tour.done'] });
  });

  test('目覚ましは、予約が無ければ、何もしない。中で落ちたら、決まった文の例外で、何も消えていない（次に鳴れば、消す）。記録には、種類の名前と、位置だけ', async () => {
    const { stub } = await synced();
    const before = await insideOf(stub);
    await runInDurableObject<UserStore, void>(stub, (instance) => {
      instance.alarm();
    });
    expect(await insideOf(stub)).toStrictEqual(before);
    await stub.eraseCopy();
    const reserved = await insideOf(stub);
    now = T0 + ERASE_WAIT_MS;
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const SECRET = 'ここの文字は、どこにも出ない';
    const thrown = await runInDurableObject<UserStore, unknown>(stub, (instance, state) => {
      const real = state.storage.sql.exec.bind(state.storage.sql);
      // 消す文の、3つめで、落とす。
      let deletes = 0;
      state.storage.sql.exec = ((query: string, ...bindings: unknown[]) => {
        if (query.startsWith('DELETE') && ++deletes === 3) throw new TypeError(SECRET);
        return real(query, ...bindings);
      }) as typeof state.storage.sql.exec;
      try {
        instance.alarm();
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
