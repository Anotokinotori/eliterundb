import {
  SYNC_LIMITS,
  applyResponse,
  costOf,
  deviceNameSchema,
  itemKey,
  markRestored,
  newDeviceMeta,
  newMemoryDevice,
  newMemoryServer,
  readRequest,
  serve,
  type DeviceEffect,
  type DeviceItem,
  type DeviceMeta,
  type MemoryDevice,
  type MemoryServer,
  type SyncQuota,
  type SyncRequest,
  type SyncResponse,
} from '@eliterundb/sync';
import {
  ROOMY,
  TEST_KINDS,
  exchange,
  newWorld,
  pass,
  remove,
  restore,
  scramble,
  settleAll,
  write,
  type Note,
  type Trace,
  type World,
} from '@eliterundb/sync/testing';
import { Dexie, type DBCore, type DBCoreQuery, type DBCoreTable } from 'dexie';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { LocalDb, type ItemKey, type ItemRow } from './db.ts';
import { DeviceStore, type Received, type SyncSignal } from './sync-store.ts';

// 端末の同期の入れ物（IndexedDB）が、模型（`@eliterundb/sync` の `memory.ts`）と同じ結果になることを確かめる（DK-0057）。
// 模型に行った操作の記録を、端末ごとの入れ物に流して、1手ごとに、持っている中身を見比べる。
// 決まりそのもの（何が残り、何が負けるか）は、`packages/sync` の試験が確かめている。
// IndexedDB は、試験のための、メモリの中の作り物（fake-indexeddb）。入れ物ごとに、新しいものを作る。

const LONG = { timeout: 300_000 };

/** 端末の操作の記録。 */
type DeviceTrace = Extract<Trace, { op: 'edit' | 'erase' | 'outgoing' | 'incoming' }>;

function isDeviceTrace(entry: Trace): entry is DeviceTrace {
  return entry.op === 'edit' || entry.op === 'erase' || entry.op === 'outgoing' || entry.op === 'incoming';
}

/** 入れ物が読んだもの。`key` は、主キーで引いた。`index` は、索引（主キーなら、空）で、範囲を読んだ。 */
type Read = { readonly table: string; readonly key: unknown } | { readonly table: string; readonly index: string };

/** 試験が、入れ物の読み書きを見る・止める口。 */
interface Probe {
  /** 真のあいだ、読んだものを `reads` に残す。 */
  watching: boolean;
  reads: Read[];
  /** この名前の表への書き込みを、書いたあとで、失敗させる（1回の書き込みが、まるごと取り消されることを見る）。 */
  failWrites: string | null;
}

function watched(table: DBCoreTable, probe: Probe): DBCoreTable {
  const name = table.name;
  const note = (read: Read): void => {
    if (probe.watching) probe.reads.push(read);
  };
  const indexOf = (query: DBCoreQuery): string => (query.index.isPrimaryKey === true ? '' : (query.index.name ?? ''));
  return {
    ...table,
    get: (req) => {
      note({ table: name, key: req.key });
      return table.get(req);
    },
    getMany: (req) => {
      for (const key of req.keys) note({ table: name, key });
      return table.getMany(req);
    },
    query: (req) => {
      note({ table: name, index: indexOf(req.query) });
      return table.query(req);
    },
    openCursor: (req) => {
      note({ table: name, index: indexOf(req.query) });
      return table.openCursor(req);
    },
    count: (req) => {
      note({ table: name, index: indexOf(req.query) });
      return table.count(req);
    },
    mutate: (req) =>
      probe.failWrites === name
        ? table.mutate(req).then(() => {
            throw new Error(`${name} への書き込みを止めた`);
          })
        : table.mutate(req),
  };
}

/** 入れ物を開く。`factory` は、その端末の IndexedDB（閉じて、開き直すときは、同じものを渡す）。 */
function open(factory: InstanceType<typeof IDBFactory>, probe: Probe): LocalDb {
  const db = new LocalDb('test', { indexedDB: factory, IDBKeyRange });
  db.use({
    stack: 'dbcore',
    name: 'probe',
    create: (down: DBCore): Partial<DBCore> => ({ ...down, table: (name: string) => watched(down.table(name), probe) }),
  });
  return db;
}

/** 端末1台：入れ物と、同じ操作を流した模型。`name` は、その保存の名前（模型と、同じにする）。 */
interface Device {
  readonly name: string;
  readonly factory: InstanceType<typeof IDBFactory>;
  readonly probe: Probe;
  db: LocalDb;
  store: DeviceStore;
  model: MemoryDevice;
}

function newDevice(index = 0): Device {
  const name = `device-${index}`;
  const factory = new IDBFactory();
  const probe: Probe = { watching: false, reads: [], failWrites: null };
  const db = open(factory, probe);
  return { name, factory, probe, db, store: new DeviceStore(db, { kinds: TEST_KINDS, newName: () => name }), model: newMemoryDevice(name) };
}

/** 入れ物を閉じて、開き直す（中身は、IndexedDB に残っている）。 */
function reopen(device: Device): void {
  device.db.close();
  device.db = open(device.factory, device.probe);
  device.store = new DeviceStore(device.db, { kinds: TEST_KINDS, newName: () => device.name });
}

const byKey = (a: DeviceItem, b: DeviceItem): number => {
  const x = itemKey(a.kind, a.id);
  const y = itemKey(b.kind, b.id);
  return x < y ? -1 : x > y ? 1 : 0;
};

/** 入れ物と見比べる形。ごみ箱・退避・知らせは、入った順（`type`・番号・時刻は、外す）。 */
interface Held {
  readonly meta: DeviceMeta;
  readonly items: readonly DeviceItem[];
  readonly trash: readonly object[];
  readonly stash: readonly object[];
  readonly notice: readonly object[];
}

function expected(device: MemoryDevice): Held {
  const of = (type: 'trash' | 'stash' | 'notice'): object[] =>
    device.effects.filter((effect) => effect.type === type).map(({ type: _type, ...rest }) => rest);
  return { meta: device.meta, items: [...device.items.values()].sort(byKey), trash: of('trash'), stash: of('stash'), notice: of('notice') };
}

/** 索引の印が、1件の中身と合っているか（行の欄と、索引で引いた結果の両方）。合わないものを返す。 */
function markProblems(rows: readonly ItemRow[], unsent: readonly ItemKey[], gone: readonly ItemKey[]): string[] {
  const problems: string[] = [];
  const names = (keys: readonly ItemKey[]): string[] => keys.map(([kind, id]) => itemKey(kind, id)).sort();
  for (const row of rows) {
    const name = itemKey(row.kind, row.id);
    // 印のある行は 1、無い行は、欄そのものを持たない。
    const marked = (field: 'unsent' | 'gone', on: boolean): boolean => (on ? row[field] === 1 : !Object.hasOwn(row, field));
    if (!marked('unsent', row.dirty.length > 0)) problems.push(`${name} の unsent`);
    if (!marked('gone', row.value === null)) problems.push(`${name} の gone`);
  }
  const want = (test: (row: ItemRow) => boolean): string[] => rows.filter(test).map((row) => itemKey(row.kind, row.id)).sort();
  if (names(unsent).join() !== want((row) => row.dirty.length > 0).join()) problems.push('unsent の索引');
  if (names(gone).join() !== want((row) => row.value === null).join()) problems.push('gone の索引');
  return problems;
}

/** 入れ物が持っている中身を、模型と同じ形で読む（試験が、表をじかに読む）。索引の印も、確かめる。 */
async function held({ db, name }: Pick<Device, 'db' | 'name'>): Promise<Held> {
  const read = await db.transaction('r', [db.ledger, db.items, db.trash, db.stash, db.notices], async () => ({
    ledger: await db.ledger.toArray(),
    rows: await db.items.toArray(),
    unsent: await db.items.where('unsent').equals(1).primaryKeys(),
    gone: await db.items.where('gone').equals(1).primaryKeys(),
    trash: await db.trash.toArray(),
    stash: await db.stash.toArray(),
    notices: await db.notices.toArray(),
  }));
  expect(markProblems(read.rows, read.unsent, read.gone)).toEqual([]);
  expect(read.ledger.length).toBeLessThanOrEqual(1);
  const strip = <T extends { n: number; at: number }>({ n: _n, at: _at, ...rest }: T): object => rest;
  return {
    // まだ、要求を作っていない入れ物は、台帳を持たない（模型は、始めから持つ）。
    meta: read.ledger[0]?.meta ?? newDeviceMeta(name),
    items: read.rows.map(({ unsent: _unsent, gone: _gone, ...item }) => item).sort(byKey),
    trash: read.trash.map(strip),
    stash: read.stash.map(strip),
    notice: read.notices.map(strip),
  };
}

/** 答えのもとになった要求の、変更の相手と、返ってきた行の相手の名前。 */
function answerKeys(request: SyncRequest, response: SyncResponse): Set<string> {
  const keys = new Set(request.changes.map((change) => itemKey(change.kind, change.id)));
  if (response.status === 'ok' || response.status === 'quota') {
    for (const row of response.rows) keys.add(itemKey(row.kind, row.id));
  }
  return keys;
}

/**
 * `incoming` が読んだものが、決めた範囲か。合わないものを返す。
 * 読んでよいのは、台帳・答えに出てくる1件・消してある1件（`gone` の印）。全部の1件は、世代が変わったときと、受け取り終えたときだけ。
 */
function overreads(reads: readonly Read[], answer: ReadonlySet<string>, whole: boolean): string[] {
  const problems: string[] = [];
  for (const read of reads) {
    if (read.table === 'ledger') continue;
    if (read.table !== 'items') problems.push(`${read.table} を読んだ`);
    else if ('key' in read) {
      const [kind, id] = read.key as ItemKey;
      if (!answer.has(itemKey(kind, id))) problems.push(`答えに無い ${itemKey(kind, id)} を読んだ`);
    } else if (read.index !== 'gone' && !(read.index === '' && whole)) problems.push(`items を、索引「${read.index}」で読んだ`);
  }
  return problems;
}

const SIGNALS = new Set<DeviceEffect['type']>(['quota', 'reload', 'unreadable']);

/** 模型が、その手で、入れ物に伝えたもの（保存しない知らせ）。 */
function signalsOf(before: MemoryDevice, after: MemoryDevice): SyncSignal[] {
  return after.effects
    .slice(before.effects.length)
    .flatMap((effect) => (SIGNALS.has(effect.type) ? [effect.type as SyncSignal] : []));
}

/** 端末ごとの入れ物に、記録を流して、1手ごとに、模型と見比べる台。 */
class Bench {
  readonly devices: Device[];
  /** 流した操作と、答えの中身の数（でたらめな操作が、手順を、ひととおり通っているかを見る）。 */
  readonly counts: Record<string, number> = {};
  #clock = 1_000;

  constructor(devices: number) {
    this.devices = Array.from({ length: devices }, (_, index) => newDevice(index));
  }

  count(what: string): void {
    this.counts[what] = (this.counts[what] ?? 0) + 1;
  }

  /** 数を、`totals` に足す。 */
  addTo(totals: Record<string, number>): void {
    for (const [what, count] of Object.entries(this.counts)) totals[what] = (totals[what] ?? 0) + count;
  }

  /** 記録の1手を、その端末の入れ物に流して、模型と見比べる。端末の操作でなければ、何もしない。 */
  async play(entry: Trace, label = ''): Promise<void> {
    if (!isDeviceTrace(entry)) return;
    const device = this.devices[entry.device] as Device;
    const before = device.model;
    this.#clock += 1;
    this.count(entry.op);
    switch (entry.op) {
      case 'edit':
        await device.store.edit(entry.kind, entry.id, entry.value);
        break;
      case 'erase':
        await device.store.erase(entry.kind, entry.id, this.#clock);
        break;
      case 'outgoing':
        expect(await device.store.outgoing(), label).toEqual(entry.request);
        break;
      case 'incoming': {
        const response = entry.response;
        this.count(`status:${response.status}`);
        if (response.status === 'ok' || response.status === 'quota') {
          if (response.more) this.count('more');
          for (const result of response.results) this.count(`outcome:${result.outcome}`);
        }
        // 全部の1件を回してよいか（世代が変わった・受け取り終えた）は、模型の、手の前の姿から決める。
        const reconciled = applyResponse(TEST_KINDS, before.meta, before.items, entry.request, response);
        const whole = reconciled.rebaseAt !== null || reconciled.sweep;
        if (whole) this.count('whole');
        device.probe.reads = [];
        device.probe.watching = true;
        // 通信に載せたのと同じに、文字にしてから渡す。
        const received = await device.store.incoming(entry.request, JSON.parse(JSON.stringify(response)), this.#clock);
        device.probe.watching = false;
        expect(received.signals, label).toEqual(signalsOf(before, entry.after));
        expect(overreads(device.probe.reads, answerKeys(entry.request, response), whole), label).toEqual([]);
        // 使ったか（模型の台帳が、新しい値に替わったか）と、受け取る続きがあるか（サーバーに続きがある・受け取り直しの途中）も、模型と合う。
        const used = entry.after.meta !== before.meta;
        const further = (response.status === 'ok' || response.status === 'quota') && response.more;
        expect({ used: received.used, more: received.more }, label).toEqual({ used, more: used && (entry.after.meta.full || further) });
        if (received.more) this.count('received-more');
        break;
      }
    }
    device.model = entry.after;
    expect(await held(device), label).toEqual(expected(entry.after));
  }

  /** 記録を、全部流す。`reopenEvery` が 0 でなければ、その手数ごとに、その端末の入れ物を閉じて、開き直す。 */
  async replay(trace: readonly Trace[], label = '', reopenEvery = 0): Promise<void> {
    for (const [index, entry] of trace.entries()) {
      await this.play(entry, `${label} 手 ${index}`);
      if (reopenEvery > 0 && isDeviceTrace(entry) && index % reopenEvery === 0) await this.reopen(entry.device);
    }
  }

  /** 端末の入れ物を閉じて、開き直す。開き直しても、同じ中身。開き直したときの、模型の状態を数える。 */
  async reopen(index: number): Promise<void> {
    const device = this.devices[index] as Device;
    const meta = device.model.meta;
    const items = [...device.model.items.values()];
    this.count('reopen');
    if (meta.pending !== null) this.count('reopen-pending');
    if (meta.full) this.count('reopen-full');
    if (items.some((item) => item.pass > 0)) this.count('reopen-pass');
    if (items.some((item) => item.over)) this.count('reopen-over');
    reopen(device);
    expect(await held(device)).toEqual(expected(device.model));
  }

  /** 端末 `from` の保存を、そのまま、端末 `to` に写す（名前も、送りの番号も、同じになる）。 */
  async copy(from: number, to: number): Promise<void> {
    const source = this.devices[from] as Device;
    (this.devices[to] as Device).db.close();
    const factory = new IDBFactory();
    const probe: Probe = { watching: false, reads: [], failWrites: null };
    const db = open(factory, probe);
    await db.items.bulkPut(await source.db.items.toArray());
    await db.ledger.bulkPut(await source.db.ledger.toArray());
    await db.trash.bulkPut(await source.db.trash.toArray());
    await db.stash.bulkPut(await source.db.stash.toArray());
    await db.notices.bulkPut(await source.db.notices.toArray());
    const store = new DeviceStore(db, { kinds: TEST_KINDS, newName: () => source.name });
    const copied: Device = { name: source.name, factory, probe, db, store, model: source.model };
    this.devices[to] = copied;
    expect(await held(copied)).toEqual(expected(source.model));
  }

  close(): void {
    for (const device of this.devices) device.db.close();
  }
}

function traced(run: (world: World) => void, devices = 3, quota = ROOMY): readonly Trace[] {
  const world = newWorld(devices, TEST_KINDS, quota, true);
  run(world);
  return world.trace ?? [];
}

async function replayed(trace: readonly Trace[], devices: number, label = '', reopenEvery = 0): Promise<Bench> {
  const bench = new Bench(devices);
  try {
    await bench.replay(trace, label, reopenEvery);
  } catch (error) {
    bench.close();
    throw error;
  }
  return bench;
}

const N = (id: string, over: Partial<Note> = {}): Note => ({ id, title: 't', body: 'b', tags: [], ...over });

/** でたらめな操作を、種ごとに流す。流した操作と、答えの中身の数を返す。 */
async function scrambled(seeds: readonly number[], restores: boolean, reopenEvery = 0): Promise<Record<string, number>> {
  const totals: Record<string, number> = {};
  for (const seed of seeds) {
    const bench = await replayed(traced((world) => scramble(world, seed, 140, restores)), 3, `種 ${seed}`, reopenEvery);
    bench.close();
    bench.addTo(totals);
  }
  return totals;
}

/** 数が、それぞれ、下限より多い。 */
function expectAtLeast(totals: Record<string, number>, least: Record<string, number>): void {
  for (const [what, count] of Object.entries(least)) expect(totals[what] ?? 0, what).toBeGreaterThan(count);
}

const seeds = (from: number, count: number): number[] => Array.from({ length: count }, (_, index) => from + index);

// 流す種の数（1つの種は、端末3台 × 140 手）。試験の時間が、手元で1分ほどに収まる数にしてある。
const SEEDS = 300;
const RESTORE_SEEDS = 200;
const REOPEN_SEEDS = 12;

describe('同期の入れ物（端末）は、模型と同じ結果になる', () => {
  it('でたらめな操作（書く・消す・届かない・小さく区切った答え・掃除）', LONG, async () => {
    const totals = await scrambled(seeds(1, SEEDS), false);
    // でたらめな操作が、入れ物の手順を、ひととおり通っている（全部を受け取り直す・先に変えられていた・消されていた・
    // 消すのを取りやめた・送り直し・小さく区切った答え・全部の1件を回す片付け）。
    expectAtLeast(totals, {
      'status:resync': 80,
      'outcome:conflict': 300,
      'outcome:gone': 150,
      'outcome:kept': 100,
      'outcome:duplicate': 400,
      more: 400,
      whole: 70,
    });
  });

  it('でたらめな操作（サーバーを、前の時点に戻すことが混ざる）', LONG, async () => {
    const totals = await scrambled(seeds(1001, RESTORE_SEEDS), true);
    expectAtLeast(totals, {
      'status:resync': 400,
      'outcome:conflict': 200,
      'outcome:gone': 50,
      'outcome:kept': 50,
      'outcome:duplicate': 300,
      more: 250,
      whole: 800,
    });
  });

  it('閉じて、開き直しても、続きから動く（でたらめな操作の途中で、何度も開き直す）', LONG, async () => {
    const totals = await scrambled(seeds(2001, REOPEN_SEEDS), false, 3);
    for (const [what, count] of Object.entries(await scrambled(seeds(2101, REOPEN_SEEDS), true, 3))) {
      totals[what] = (totals[what] ?? 0) + count;
    }
    // 返事を待っている送り・全部を受け取り直している途中・受け取り直した回の印、が残っているときにも、開き直している。
    expectAtLeast(totals, { 'reopen-pending': 100, 'reopen-full': 10, 'reopen-pass': 30 });
  });

  it('閉じて、開き直しても、上限で入らなかった印・受け取り直しの途中・返事を待っている送りが、残る', LONG, async () => {
    const reopenAt: number[] = [];
    const trace = traced(
      (world) => {
        const at = (): void => {
          reopenAt.push((world.trace ?? []).length - 1);
        };
        for (let index = 0; index < 6; index++) write(world, 0, 'note', N(`n${index}`), `n${index}`);
        settleAll(world);
        // 端末1が離れているあいだに、消した印が掃除される。端末1は、全部を受け取り直す。
        remove(world, 0, 'note', 'n0');
        exchange(world, 0);
        pass(world, SYNC_LIMITS.tombstoneDays + 1);
        write(world, 1, 'note', N('big', { body: 'y'.repeat(1500) }), 'big');
        expect(exchange(world, 1)).toMatchObject({ status: 'resync', why: 'purged' });
        world.pullBytes = 150;
        expect(exchange(world, 1)).toMatchObject({ status: 'ok', more: true });
        world.pullBytes = undefined;
        at(); // 受け取り直しの途中（`full`・`pass`）。
        exchange(world, 1);
        expect((world.devices[1] as MemoryDevice).meta.full).toBe(false);
        // 上限で入らない。
        expect(exchange(world, 1)).toMatchObject({ status: 'quota' });
        at(); // 上限で入らなかった印（`over`）。
        // 送ったが、返事が届かない。
        write(world, 1, 'note', N('z'), 'z');
        exchange(world, 1, 'response');
        at(); // 返事を待っている送り。
        exchange(world, 1);
        settleAll(world);
      },
      2,
      { totalBytes: 2000, itemBytes: 10_000 },
    );
    const bench = new Bench(2);
    try {
      for (const [index, entry] of trace.entries()) {
        await bench.play(entry, `手 ${index}`);
        if (reopenAt.includes(index)) await bench.reopen(1);
      }
      expect(bench.counts).toMatchObject({ reopen: 3, 'reopen-full': 1, 'reopen-pass': 3, 'reopen-over': 2, 'reopen-pending': 1 });
    } finally {
      bench.close();
    }
  });

  it('種類が違えば、同じ ID でも、別の1件。同じものを2回消すと、ごみ箱に2行ある', async () => {
    const note = N('x');
    const sight = { name: 'x', origin: 'entered', observedAt: 1, level: 1 };
    const trace = traced((world) => {
      write(world, 0, 'note', note, 'x');
      write(world, 0, 'sight', sight, 'x');
      settleAll(world);
      // 片方を直して、もう片方を消す。
      write(world, 1, 'sight', { ...sight, level: 2 }, 'x');
      remove(world, 0, 'note', 'x');
      settleAll(world);
      // 消した印が掃除されても、同じ ID の、別の種類は、残る。
      pass(world, SYNC_LIMITS.tombstoneDays);
      write(world, 1, 'sight', { ...sight, level: 3 }, 'x');
      settleAll(world);
      // 同じものを、ごみ箱から戻して、もう一度消す。
      write(world, 1, 'sight', { ...sight, level: 4 }, 'x');
      remove(world, 1, 'sight', 'x');
      write(world, 1, 'sight', { ...sight, level: 5 }, 'x');
      remove(world, 1, 'sight', 'x');
    }, 2);
    const bench = await replayed(trace, 2);
    try {
      const device = await held(bench.devices[0] as Device);
      expect(device.items.map((item) => [item.kind, item.id, item.value])).toEqual([['sight', 'x', { ...sight, level: 3 }]]);
      const other = bench.devices[1] as Device;
      expect((await held(other)).items.map((item) => [item.kind, item.id, item.value])).toEqual([['sight', 'x', null]]);
      // 2回とも、ごみ箱に残る（前の行を、上書きしない）。行は、入れた時刻を持つ。
      const trashed = (await other.db.trash.toArray()).filter((row) => row.kind === 'sight');
      expect(trashed.map(({ n: _n, at: _at, ...rest }) => rest)).toEqual([
        { kind: 'sight', id: 'x', value: { ...sight, level: 4 }, why: 'here' },
        { kind: 'sight', id: 'x', value: { ...sight, level: 5 }, why: 'here' },
      ]);
      const [first, second] = trashed;
      expect(first?.at).toBeLessThan(second?.at ?? 0);
      // 端末1は、ほかの端末で消された note の x も、ごみ箱に持つ（別の1件）。
      expect((await other.db.trash.where('[kind+id]').equals(['note', 'x']).toArray()).map((row) => row.why)).toEqual(['elsewhere']);
    } finally {
      bench.close();
    }
  });
});

describe('同期の入れ物（端末）', () => {
  it('1回の書き込みの途中で止まったら、台帳も、1件も、ごみ箱も、変わらない', async () => {
    const trace = traced((world) => {
      write(world, 0, 'note', N('a'), 'a');
      write(world, 0, 'note', N('b'), 'b');
      settleAll(world);
      // 端末1が、a を消して、b の題を直す。端末0は、b の本文を直してから、受け取る。
      remove(world, 1, 'note', 'a');
      write(world, 1, 'note', N('b', { title: 'x' }), 'b');
      exchange(world, 1);
      write(world, 0, 'note', N('b', { body: 'mine' }), 'b');
      exchange(world, 0);
    }, 2);
    const last = trace.at(-1);
    if (last?.op !== 'incoming') throw new Error('最後は、端末0の受け取り');
    const bench = await replayed(trace.slice(0, -1), 2);
    try {
      const device = bench.devices[0] as Device;
      // 最後の受け取りは、1件・ごみ箱・退避・台帳の、どれにも書く。
      expect(last.after.effects.slice(device.model.effects.length).map((effect) => effect.type)).toEqual(['trash', 'stash']);
      const before = await held(device);
      expect(before).toEqual(expected(device.model));
      for (const table of ['items', 'trash', 'stash', 'ledger']) {
        device.probe.failWrites = table;
        await expect(device.store.incoming(last.request, last.response, 5)).rejects.toThrow(`${table} への書き込みを止めた`);
        expect(await held(device), table).toEqual(before);
      }
      // 止めていたものを外すと、同じ答えが、入る。
      device.probe.failWrites = null;
      await bench.play(last);
    } finally {
      bench.close();
    }
  });

  it('世代が変わった答えに、送り直しの覚えが付いているときも、模型と同じになる（「サーバーにあった」と覚えて、土台を下げる）', async () => {
    const trace = traced((world) => {
      write(world, 0, 'note', N('a'), 'a');
      settleAll(world);
      // 端末0の「作る」は、サーバーに入ったが、返事が届かない。そのあとで、サーバーが、その時点に戻る。
      write(world, 0, 'note', N('x'), 'x');
      exchange(world, 0, 'response');
      const snapshot = world.server;
      write(world, 1, 'note', N('b'), 'b');
      exchange(world, 1);
      restore(world, snapshot);
      exchange(world, 0);
      settleAll(world);
    }, 2);
    const answers = trace.flatMap((entry) => (entry.op === 'incoming' && entry.device === 0 ? [entry.response] : []));
    expect(answers).toContainEqual(expect.objectContaining({ status: 'resync', why: 'epoch', held: [true] }));
    (await replayed(trace, 2)).close();
  });

  it('「サーバーにあった」と覚える1件を入れてから、土台を下げる（同じ保存の写しがあって、サーバーが2回戻る筋）', async () => {
    const world = newWorld(2, TEST_KINDS, ROOMY, true);
    const x = (): DeviceItem | undefined => (world.devices[0] as MemoryDevice).items.get(itemKey('note', 'x'));
    write(world, 0, 'note', N('w'), 'w');
    exchange(world, 0);
    const first = world.server;
    write(world, 0, 'note', N('x'), 'x');
    exchange(world, 0);
    // ここで、端末0の保存を、端末1に写す（名前も、送りの番号も、同じ）。
    const copiedAt = (world.trace ?? []).length;
    world.devices[1] = world.devices[0] as MemoryDevice;
    // 写しが、x を直して送る（番号 3）。サーバーは、この送りを覚える。
    write(world, 1, 'note', N('x', { title: 'q' }), 'x');
    exchange(world, 1);
    const second = world.server;
    // サーバーを、x の無い時点に戻す。端末0は、x の土台を下げる（サーバーには無いものとして、送り直す）。
    restore(world, first);
    exchange(world, 0);
    for (let round = 0; round < 3 && (world.devices[0] as MemoryDevice).meta.full; round++) exchange(world, 0);
    expect(x()).toMatchObject({ seq: 1, known: false });
    // 端末0が、x を送る（番号 3。写しの送りと、同じ番号・同じ並び）。返事は、届かない。
    exchange(world, 0, 'response');
    expect((world.devices[0] as MemoryDevice).meta.pending).toMatchObject({ batch: 3, changes: [{ op: 'put', kind: 'note', id: 'x' }] });
    // サーバーを、写しの送りを覚えている時点に戻す。端末0の世代を、サーバーは知らないので、同じと言える番号は 0。
    restore(world, second);
    expect(exchange(world, 0)).toMatchObject({ status: 'resync', why: 'epoch', restoredAt: 0, held: [true] });
    // 「サーバーにあった」と覚えてから、土台を下げるので、覚えは、また外れる（順が逆だと、番号 1・覚えたまま、になる）。
    expect(x()).toMatchObject({ seq: 0, known: false });

    const trace = world.trace ?? [];
    const bench = new Bench(2);
    try {
      await bench.replay(trace.slice(0, copiedAt), '写す前');
      await bench.copy(0, 1);
      await bench.replay(trace.slice(copiedAt), '写したあと');
      expect(bench.counts['status:resync']).toBe(2);
    } finally {
      bench.close();
    }
  });

  it('受け取りでは、答えに出てこない1件を読まない', async () => {
    const trace = traced((world) => {
      for (let index = 0; index < 30; index++) write(world, 0, 'note', N(`n${index}`), `n${index}`);
      settleAll(world);
      // 端末0は、消したものと、送っていない変更を持つ。
      remove(world, 0, 'note', 'n1');
      write(world, 0, 'note', N('n2', { title: 'mine' }), 'n2');
      write(world, 1, 'note', N('n5', { body: 'theirs' }), 'n5');
      exchange(world, 1);
      exchange(world, 0);
    }, 2);
    const last = trace.at(-1);
    if (last?.op !== 'incoming') throw new Error('最後は、端末0の受け取り');
    const bench = await replayed(trace.slice(0, -1), 2);
    try {
      const device = bench.devices[0] as Device;
      // 送りを作るときに読むのは、台帳と、送るもののある1件の印だけ（返事を待っている送りを、もう一度出すだけでも、同じ）。
      device.probe.reads = [];
      device.probe.watching = true;
      expect(await device.store.outgoing()).toEqual(last.request);
      device.probe.watching = false;
      expect(device.probe.reads.filter((read) => read.table === 'items')).toEqual([{ table: 'items', index: 'unsent' }]);
      expect(await held(device)).toEqual(expected(device.model));

      device.probe.reads = [];
      device.probe.watching = true;
      await device.store.incoming(last.request, last.response, 5);
      device.probe.watching = false;
      const keys = device.probe.reads.flatMap((read) => ('key' in read && read.table === 'items' ? [read.key] : []));
      const ranges = device.probe.reads.flatMap((read) => ('index' in read ? [`${read.table}:${read.index}`] : []));
      // 送った変更（n1・n2）と、返ってきた行（n5）だけを、主キーで引く。範囲で読むのは、消してある1件の印だけ。
      expect(keys.map((key) => (key as ItemKey).join('/')).sort()).toEqual(['note/n1', 'note/n2', 'note/n5']);
      expect(ranges).toEqual(['items:gone']);
      expect(await held(device)).toEqual(expected(last.after));
    } finally {
      bench.close();
    }
  });

  it('保存の名前は、台帳を作るときに、1回だけ決める。開き直しても、変わらない。別の保存は、別の名前', async () => {
    const probe: Probe = { watching: false, reads: [], failWrites: null };
    const factory = new IDBFactory();
    let made = 0;
    const options = { kinds: TEST_KINDS, newName: () => `name-${++made}` };
    const dbs: LocalDb[] = [];
    const opened = (from: InstanceType<typeof IDBFactory>): LocalDb => {
      const db = open(from, probe);
      dbs.push(db);
      return db;
    };
    try {
      const first = opened(factory);
      const store = new DeviceStore(first, options);
      // 手元で書くだけでは、名前を決めない。
      await store.edit('note', 'a', N('a'));
      expect([made, await first.ledger.count()]).toEqual([0, 0]);
      // 初めて要求を作るときに決めて、送りの番号と、同じ行に持つ。
      expect(await store.outgoing()).toMatchObject({ device: 'name-1', batch: 1 });
      expect((await first.ledger.toArray()).map((row) => [row.meta.device, row.meta.batch])).toEqual([['name-1', 1]]);
      expect(await store.outgoing()).toMatchObject({ device: 'name-1', batch: 1 });
      // 開き直しても、同じ名前で、同じ送りを、もう一度出す。
      first.close();
      expect(await new DeviceStore(opened(factory), options).outgoing()).toMatchObject({ device: 'name-1', batch: 1 });
      expect(made).toBe(1);
      // 別の保存（消して、作り直した）は、別の名前で、番号は、始めから。
      // 送るものが無くても、初めての要求で、台帳を作る（名前が決まっていないと、その要求への答えを、受け取れない）。
      const fresh = opened(new IDBFactory());
      const empty = new DeviceStore(fresh, options);
      const ask = await empty.outgoing();
      expect(ask).toMatchObject({ device: 'name-2', batch: 0, changes: [] });
      expect((await fresh.ledger.toArray()).map((row) => row.meta.device)).toEqual(['name-2']);
      const row = { kind: 'note', id: 'a', seq: 1, value: N('a'), deletedAt: null, fieldSeq: { id: 1, title: 1, body: 1, tags: 1 } };
      const answer = { status: 'ok', epoch: 'e0', purged: 0, cursor: 1, more: false, results: [], rows: [row] };
      expect(await empty.incoming(ask, answer, 5)).toEqual({ signals: [], used: true, more: false });
      expect(await empty.outgoing()).toMatchObject({ device: 'name-2', epoch: 'e0', cursor: 1 });
      expect(made).toBe(2);
      // ふだんの名前は、でたらめで、通信の形に合う。
      const real = await Promise.all([0, 1].map(async () => (await new DeviceStore(opened(new IDBFactory()), { kinds: TEST_KINDS }).outgoing()).device));
      expect(real.every((name) => deviceNameSchema.safeParse(name).success)).toBe(true);
      expect(new Set(real).size).toBe(2);
    } finally {
      for (const db of dbs) db.close();
    }
  });

  it('形に合わない答えは、何も読まず・書かずに、unreadable を返す。画面が古い・上限の答えは、返り値に出る', async () => {
    const device = newDevice();
    try {
      await device.store.edit('note', 'a', N('a'));
      // 知らない種類は、何もしない。
      await device.store.edit('nope', 'a', { id: 'a' });
      const request = await device.store.outgoing();
      expect(request).toMatchObject({ batch: 1, changes: [{ op: 'put', kind: 'note', id: 'a' }] });
      const before = await held(device);
      let deep: unknown = 'x';
      for (let depth = 0; depth < 100; depth++) deep = { in: deep };
      device.probe.reads = [];
      device.probe.watching = true;
      for (const body of [null, 'x', {}, { status: 'ok' }, { status: 'reload', extra: 1 }, deep]) {
        expect(await device.store.incoming(request, body, 5)).toEqual({ signals: ['unreadable'], used: false, more: false });
      }
      device.probe.watching = false;
      expect(device.probe.reads).toEqual([]);
      expect(await held(device)).toEqual(before);

      // 形には合うが、中身が、種類の形に合わない行がある。答えを丸ごと使わない（送りは、返事を待ったまま）。
      const applied = { kind: 'note', id: 'a', outcome: 'applied', fieldSeq: { '*': 1 } };
      const bad = { kind: 'note', id: 'q', seq: 2, value: { id: 'other' }, deletedAt: null, fieldSeq: {} };
      const answer = { status: 'ok', epoch: 'e0', purged: 0, cursor: 2, more: false, results: [applied], rows: [bad] };
      expect(await device.store.incoming(request, answer, 5)).toEqual({ signals: ['unreadable'], used: false, more: false });
      expect(await held(device)).toEqual(before);
      // 画面が古い。
      expect(await device.store.incoming(request, { status: 'reload' }, 5)).toEqual({ signals: ['reload'], used: false, more: false });
      expect(await held(device)).toEqual(before);
      // 上限で入らなかった。
      const quota = { ...answer, status: 'quota', cursor: 0, results: [{ kind: 'note', id: 'a', outcome: 'quota' }], rows: [] };
      expect(await device.store.incoming(request, quota, 5)).toEqual({ signals: ['quota'], used: true, more: false });
      const after = await held(device);
      expect(after.items).toMatchObject([{ kind: 'note', id: 'a', over: true }]);
      expect(after.meta).toMatchObject({ epoch: 'e0', pending: null });
      // もとになった要求が、いまの台帳と合わない答えは、使わない。
      expect(await device.store.incoming(request, answer, 5)).toEqual({ signals: [], used: false, more: false });
      expect(await held(device)).toEqual(after);
    } finally {
      device.db.close();
    }
  });
});

/** 模型のサーバー（入れ物と、じかにやりとりする相手）。 */
interface Remote {
  server: MemoryServer;
  quota: SyncQuota;
  /** 1回に返す大きさの目安を、小さくする（ふだんは、undefined）。 */
  pullBytes: number | undefined;
}

function newRemote(quota: SyncQuota = ROOMY): Remote {
  return { server: newMemoryServer('e0'), quota, pullBytes: undefined };
}

/** 要求を、模型のサーバーに渡して、答えの本文を返す（通信に載せたのと同じに、文字にしてから読む）。 */
function answerOf(remote: Remote, request: SyncRequest): unknown {
  const read = readRequest(JSON.parse(JSON.stringify(request)));
  if (read === null) throw new Error('要求が、形に合わない');
  const served = serve(TEST_KINDS, remote.server, read, 1_800_000_000_000, remote.quota, remote.pullBytes);
  remote.server = served.server;
  return JSON.parse(JSON.stringify(served.response));
}

/** 入れ物が、模型のサーバーと、1往復する。 */
async function talk(store: DeviceStore, remote: Remote): Promise<{ request: SyncRequest; body: unknown; received: Received }> {
  const request = await store.outgoing();
  const body = answerOf(remote, request);
  return { request, body, received: await store.incoming(request, body, 5) };
}

/** 受け取る続きが無くなるまで、往復する。往復ごとの `more` を返す。 */
async function drain(store: DeviceStore, remote: Remote): Promise<boolean[]> {
  const mores: boolean[] = [];
  for (let round = 0; round < 50; round++) {
    const { received } = await talk(store, remote);
    mores.push(received.more);
    if (!received.more) return mores;
  }
  throw new Error('受け取り終わらない');
}

describe('同期の入れ物（端末）が、回す仕掛けに返すもの', () => {
  it('答えを使ったか（used）。使わなかった答えでは、保存は、何も変わらない', async () => {
    const device = newDevice();
    const remote = newRemote();
    try {
      await device.store.edit('note', 'a', N('a'));
      const request = await device.store.outgoing();
      const body = answerOf(remote, request) as object;
      const before = await held(device);
      const unused: Received = { signals: [], used: false, more: false };
      // 答えの数が、送った数と合わない。
      expect(await device.store.incoming(request, { ...body, results: [] }, 5)).toEqual(unused);
      expect(await held(device)).toEqual(before);
      // 読めない本文・形に合わない1件。
      const bad = { kind: 'note', id: 'q', seq: 2, value: { id: 'other' }, deletedAt: null, fieldSeq: {} };
      for (const wrong of [undefined, { status: 'ok' }, { ...body, rows: [bad] }]) {
        expect(await device.store.incoming(request, wrong, 5)).toEqual({ ...unused, signals: ['unreadable'] });
        expect(await held(device)).toEqual(before);
      }
      // 画面が古い。
      expect(await device.store.incoming(request, { status: 'reload' }, 5)).toEqual({ ...unused, signals: ['reload'] });
      expect(await held(device)).toEqual(before);
      // ふつうの答え。
      expect(await device.store.incoming(request, body, 5)).toEqual({ signals: [], used: true, more: false });
      const after = await held(device);
      expect(after.meta).toMatchObject({ epoch: 'e0', batch: 1, pending: null });
      // 要求を作ったあとで、台帳が変わっていた（同じ答えが、もう一度届いた）。
      expect(await device.store.incoming(request, body, 5)).toEqual(unused);
      expect(await held(device)).toEqual(after);
      // 送るものも、新しいものも無い答えも、使う。
      expect((await talk(device.store, remote)).received).toEqual({ signals: [], used: true, more: false });
      // 全部を受け取り直す答え。
      remote.server = { ...remote.server, meta: markRestored(remote.server.meta, 'e1') };
      const again = await talk(device.store, remote);
      expect(again.body).toMatchObject({ status: 'resync', why: 'epoch' });
      expect(again.received).toEqual({ signals: [], used: true, more: true });
      expect((await held(device)).meta).toMatchObject({ epoch: 'e1', cursor: 0, full: true });
    } finally {
      device.db.close();
    }
  });

  it('受け取る続きがあるか（more）。サーバーに続きがある・受け取り直しの途中なら、真', async () => {
    const remote = newRemote();
    const other = newDevice(1);
    const device = newDevice();
    try {
      for (let index = 0; index < 5; index++) await other.store.edit('note', `n${index}`, N(`n${index}`));
      expect((await talk(other.store, remote)).received).toEqual({ signals: [], used: true, more: false });
      // 返す分を、小さく区切る（1回に1件）。
      remote.pullBytes = 150;
      const first = await device.store.outgoing();
      const firstBody = answerOf(remote, first);
      expect(firstBody).toMatchObject({ status: 'ok', more: true });
      expect(await device.store.incoming(first, firstBody, 5)).toEqual({ signals: [], used: true, more: true });
      expect(await drain(device.store, remote)).toEqual([true, true, true, false]);
      expect((await held(device)).items.map((item) => item.id)).toEqual(['n0', 'n1', 'n2', 'n3', 'n4']);
      expect((await talk(device.store, remote)).received.more).toBe(false);
      // 使わなかった答えでは、サーバーに続きがあっても、偽。
      expect(await device.store.incoming(first, firstBody, 5)).toEqual({ signals: [], used: false, more: false });
      const short = { ...(firstBody as object), results: [{ kind: 'note', id: 'n0', outcome: 'quota' }] };
      expect(await device.store.incoming(await device.store.outgoing(), short, 5)).toEqual({ signals: [], used: false, more: false });
      // 全部を受け取り直す答え（resync）のあと、受け取り直し終えるまで、真。
      remote.server = { ...remote.server, meta: markRestored(remote.server.meta, 'e1') };
      expect(await drain(device.store, remote)).toEqual([true, true, true, true, true, false]);
      expect((await held(device)).meta).toMatchObject({ epoch: 'e1', full: false });
      remote.pullBytes = undefined;
      remote.server = { ...remote.server, meta: markRestored(remote.server.meta, 'e2') };
      expect(await drain(device.store, remote)).toEqual([true, false]);
    } finally {
      other.db.close();
      device.db.close();
    }
  });

  it('outgoing(false) は、新しい送りを作らない（返事を待っている送りは、載る）', async () => {
    const device = newDevice();
    const remote = newRemote();
    try {
      await device.store.edit('note', 'a', N('a'));
      expect(await device.store.outgoing(false)).toMatchObject({ batch: 0, changes: [] });
      expect((await held(device)).meta).toMatchObject({ batch: 0, pending: null });
      expect(await device.store.unsent()).toBe(1);
      const sent = await device.store.outgoing();
      expect(sent).toMatchObject({ batch: 1, changes: [{ op: 'put', id: 'a' }] });
      // 返事を待っている送りは、受け取るだけの要求にも、そのまま載る。
      await device.store.edit('note', 'b', N('b'));
      expect(await device.store.outgoing(false)).toEqual(sent);
      expect((await device.store.incoming(sent, answerOf(remote, sent), 5)).used).toBe(true);
      expect(await device.store.outgoing(false)).toMatchObject({ batch: 0, changes: [] });
      expect((await held(device)).meta).toMatchObject({ batch: 1, pending: null });
      expect(await device.store.unsent()).toBe(1);
      // そのあと、ふつうに作れば、送りができる。
      expect(await device.store.outgoing()).toMatchObject({ batch: 2, changes: [{ op: 'put', id: 'b' }] });
    } finally {
      device.db.close();
    }
  });

  it('unsent は、まだ届いていない1件の数（断られた1件・上限で入らなかった1件も、数える）', async () => {
    const big = N('big', { body: 'y'.repeat(600) });
    const remote = newRemote();
    const device = newDevice();
    try {
      expect(await device.store.unsent()).toBe(0);
      await device.store.edit('note', 'a', N('a'));
      await device.store.edit('note', 'b', N('b'));
      expect(await device.store.unsent()).toBe(2);
      await device.store.edit('note', 'a', N('a', { title: 'x' }));
      expect(await device.store.unsent()).toBe(2);
      await talk(device.store, remote);
      expect(await device.store.unsent()).toBe(0);
      await device.store.erase('note', 'a', 5);
      expect(await device.store.unsent()).toBe(1);
      await talk(device.store, remote);
      expect(await device.store.unsent()).toBe(0);
      // サーバーが断った（変えない種類を、変えた）。本人が直すまで、送らないが、数える。
      await device.store.edit('seal', 's', { id: 's', text: 'x' });
      await talk(device.store, remote);
      expect(await device.store.unsent()).toBe(0);
      await device.store.edit('seal', 's', { id: 's', text: 'y' });
      expect(await device.store.unsent()).toBe(1);
      await talk(device.store, remote);
      expect((await held(device)).items).toContainEqual(expect.objectContaining({ kind: 'seal', id: 's', rejected: 'frozen' }));
      expect(await device.store.unsent()).toBe(1);
      expect((await talk(device.store, remote)).request.changes).toEqual([]);
      expect(await device.store.unsent()).toBe(1);
      // 保存量の上限で、入らなかった。
      remote.quota = { totalBytes: remote.server.meta.bytes + costOf({ value: big }) - 1, itemBytes: 10_000 };
      await device.store.edit('note', 'big', big);
      expect(await device.store.unsent()).toBe(2);
      expect((await talk(device.store, remote)).received).toEqual({ signals: ['quota'], used: true, more: false });
      expect((await held(device)).items).toContainEqual(expect.objectContaining({ kind: 'note', id: 'big', over: true }));
      expect(await device.store.unsent()).toBe(2);
    } finally {
      device.db.close();
    }
  });

  it('changed は、手元で書いて・消して、変わったときに、書き込みのあとで、1回ずつ呼ばれる（答えを入れたときは、呼ばれない）', async () => {
    const device = newDevice();
    const remote = newRemote();
    const calls: { inside: boolean; unsent: Promise<number> }[] = [];
    const store: DeviceStore = new DeviceStore(device.db, {
      kinds: TEST_KINDS,
      newName: () => device.name,
      changed: () => {
        // 呼ばれたときに、書き込みは、もう済んでいる（書き込みの外にいて、読めば、書いたものが見える）。
        calls.push({ inside: Boolean(Dexie.currentTransaction as unknown), unsent: store.unsent() });
      },
    });
    const seen = async (): Promise<{ inside: boolean; unsent: number }[]> =>
      Promise.all(calls.map(async (call) => ({ inside: call.inside, unsent: await call.unsent })));
    try {
      await store.edit('note', 'a', N('a'));
      expect(await seen()).toEqual([{ inside: false, unsent: 1 }]);
      // 同じ値を書いた・知らない種類は、呼ばない。
      await store.edit('note', 'a', N('a'));
      await store.edit('nope', 'a', { id: 'a' });
      expect(calls).toHaveLength(1);
      await store.edit('note', 'b', N('b'));
      await store.edit('note', 'a', N('a', { title: 'x' }));
      expect(await seen()).toEqual([1, 2, 2].map((unsent) => ({ inside: false, unsent })));
      // 答えを入れたとき（ふつうの答え・受け取り直し）は、呼ばない。
      await talk(store, remote);
      remote.server = { ...remote.server, meta: markRestored(remote.server.meta, 'e1') };
      expect(await drain(store, remote)).toEqual([true, false]);
      expect(calls).toHaveLength(3);
      await store.erase('note', 'a', 5);
      expect((await seen()).at(-1)).toEqual({ inside: false, unsent: 1 });
      // 消してあるものを消した・無いものを消した、は呼ばない。
      await store.erase('note', 'a', 6);
      await store.erase('note', 'none', 6);
      expect(calls).toHaveLength(4);
      // 書き込みが、途中で止まったら、呼ばない。
      device.probe.failWrites = 'items';
      await expect(store.edit('note', 'c', N('c'))).rejects.toThrow('items への書き込みを止めた');
      await expect(store.erase('note', 'b', 7)).rejects.toThrow('items への書き込みを止めた');
      device.probe.failWrites = null;
      expect(calls).toHaveLength(4);
      expect(await store.unsent()).toBe(1);
    } finally {
      device.db.close();
    }
  });

  it('changed が投げても、書いた・消したは、済んだものとして返す（誤りは、console.error に出す）', async () => {
    const device = newDevice();
    const boom = new Error('changed の誤り');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const store = new DeviceStore(device.db, {
      kinds: TEST_KINDS,
      newName: () => device.name,
      changed: () => {
        throw boom;
      },
    });
    try {
      await expect(store.edit('note', 'a', N('a'))).resolves.toBeUndefined();
      await expect(store.edit('note', 'b', N('b'))).resolves.toBeUndefined();
      expect(error.mock.calls).toEqual([[boom], [boom]]);
      await expect(store.erase('note', 'a', 5)).resolves.toBeUndefined();
      expect(error).toHaveBeenCalledTimes(3);
      // 書いた・消したは、保存に残っている。
      const rows = await device.db.items.toArray();
      expect(rows.map((row) => [row.id, row.value === null])).toEqual([
        ['a', true],
        ['b', false],
      ]);
      expect(await store.unsent()).toBe(2);
    } finally {
      error.mockRestore();
      device.db.close();
    }
  });
});

describe('同期の入れ物（端末）：回す仕掛けの覚え（state・settle）', () => {
  it('まだ書いていなければ、どちらも null。settle は、渡した項目だけを書き換える（行は1つ）', async () => {
    const device = newDevice();
    const busy = { why: 'busy', until: 99 } as const;
    const stalled = { why: 'stalled', until: 100 } as const;
    try {
      expect(await device.store.state()).toEqual({ syncedAt: null, held: null });
      expect(await device.db.state.count()).toBe(0);
      await device.store.settle({ syncedAt: 5 });
      expect(await device.store.state()).toEqual({ syncedAt: 5, held: null });
      await device.store.settle({ held: busy });
      expect(await device.store.state()).toEqual({ syncedAt: 5, held: busy });
      await device.store.settle({});
      expect(await device.store.state()).toEqual({ syncedAt: 5, held: busy });
      await device.store.settle({ syncedAt: 7, held: null });
      expect(await device.store.state()).toEqual({ syncedAt: 7, held: null });
      await device.store.settle({ held: stalled });
      await device.store.settle({ syncedAt: 8 });
      expect(await device.store.state()).toEqual({ syncedAt: 8, held: stalled });
      expect(await device.db.state.toArray()).toEqual([{ name: 'state', syncedAt: 8, held: stalled }]);
    } finally {
      device.db.close();
    }
  });

  it('同じ保存を開いた、別の入れ物からも、読める。開き直しても、残る', async () => {
    const device = newDevice();
    const other = open(device.factory, device.probe);
    try {
      const held = { why: 'stalled', until: 42 } as const;
      await device.store.settle({ syncedAt: 3, held });
      const second = new DeviceStore(other, { kinds: TEST_KINDS });
      expect(await second.state()).toEqual({ syncedAt: 3, held });
      await second.settle({ held: null });
      expect(await device.store.state()).toEqual({ syncedAt: 3, held: null });
      reopen(device);
      expect(await device.store.state()).toEqual({ syncedAt: 3, held: null });
    } finally {
      other.close();
      device.db.close();
    }
  });

  it('2つの入れ物が、同時に、別の項目を書き換えても、両方が残る（読んで・合わせて・書くまでが、1回の書き込み）', async () => {
    const device = newDevice();
    const other = open(device.factory, device.probe);
    const second = new DeviceStore(other, { kinds: TEST_KINDS });
    try {
      for (let round = 1; round <= 10; round++) {
        const held = { why: 'busy', until: round } as const;
        await Promise.all([device.store.settle({ syncedAt: round }), second.settle({ held })]);
        expect(await device.store.state()).toEqual({ syncedAt: round, held });
        await Promise.all([second.settle({ syncedAt: -round }), device.store.settle({ held: null })]);
        expect(await second.state()).toEqual({ syncedAt: -round, held: null });
      }
    } finally {
      other.close();
      device.db.close();
    }
  });

  it('settle は、ほかの表（1件・台帳・ごみ箱）を変えず、changed も呼ばない', async () => {
    const device = newDevice();
    const remote = newRemote();
    const changed = vi.fn();
    const store = new DeviceStore(device.db, { kinds: TEST_KINDS, newName: () => device.name, changed });
    try {
      await store.edit('note', 'a', N('a'));
      await store.edit('note', 'b', N('b'));
      await drain(store, remote);
      await store.erase('note', 'b', 7);
      await store.edit('note', 'c', N('c'));
      const before = await held(device);
      const calls = changed.mock.calls.length;
      await store.settle({ syncedAt: 9, held: { why: 'busy', until: 10 } });
      await store.settle({ held: null });
      expect(await held(device)).toEqual(before);
      expect(changed).toHaveBeenCalledTimes(calls);
      expect(await store.unsent()).toBe(2);
    } finally {
      device.db.close();
    }
  });
});

describe('端末の保存の版', () => {
  it('版 1 の形で作って、中身（1件・台帳・ごみ箱）を入れた保存を、今の LocalDb で開き直しても、中身は、そのまま読めて、覚えの表（state）が使える', async () => {
    // 今の形で、中身を作る（送った1件・消した1件・まだ送っていない1件。台帳と、ごみ箱がある）。
    const source = newDevice();
    const remote = newRemote();
    const tables = ['items', 'ledger', 'trash', 'stash', 'notices'] as const;
    const factory = new IDBFactory();
    let old: Dexie | null = null;
    let db: LocalDb | null = null;
    try {
      for (const id of ['a', 'b', 'c']) await source.store.edit('note', id, N(id));
      await drain(source.store, remote);
      await source.store.erase('note', 'b', 7);
      await source.store.edit('note', 'c', N('c', { body: 'changed' }));
      await source.store.edit('note', 'd', N('d'));
      const dump = Object.fromEntries(await Promise.all(tables.map(async (name) => [name, await source.db.table(name).toArray()] as const)));
      expect(dump.items).toHaveLength(4);
      expect(dump.ledger).toHaveLength(1);
      expect(dump.trash).toHaveLength(1);
      const before = await held(source);

      // 同じ中身を、版 1 の形（覚えの表が無い）の保存に入れる。
      old = new Dexie('test', { indexedDB: factory, IDBKeyRange });
      old.version(1).stores({
        items: '[kind+id], unsent, gone',
        ledger: 'name',
        trash: '++n, [kind+id]',
        stash: '++n, [kind+id]',
        notices: '++n',
      });
      for (const name of tables) await old.table(name).bulkAdd(dump[name] ?? []);
      expect(old.tables.map((table) => table.name).sort()).toEqual(['items', 'ledger', 'notices', 'stash', 'trash']);
      old.close();

      // 今の LocalDb で、開き直す。
      db = new LocalDb('test', { indexedDB: factory, IDBKeyRange });
      await db.open();
      expect(db.verno).toBe(2);
      expect(db.tables.map((table) => table.name).sort()).toEqual(['items', 'ledger', 'notices', 'stash', 'state', 'trash']);
      expect(db.items.schema.indexes.map((index) => index.name).sort()).toEqual(['gone', 'unsent']);
      for (const name of tables) expect(await db.table(name).toArray()).toEqual(dump[name]);
      expect(await held({ db, name: source.name })).toEqual(before);
      const store = new DeviceStore(db, { kinds: TEST_KINDS, newName: () => 'not-used' });
      // 索引も、そのまま使える。送るものは、まだ送っていない2件（消した b と、書き換えた c）と、新しい d。
      expect(await store.unsent()).toBe(await source.store.unsent());
      expect(await store.outgoing()).toEqual(await source.store.outgoing());
      // 覚えの表は、空で始まり、書ける。
      expect(await store.state()).toEqual({ syncedAt: null, held: null });
      await store.settle({ syncedAt: 11, held: { why: 'busy', until: 12 } });
      expect(await store.state()).toEqual({ syncedAt: 11, held: { why: 'busy', until: 12 } });
      // 続きの往復も、ふつうに済む。
      expect((await drain(store, remote)).at(-1)).toBe(false);
      expect(await store.unsent()).toBe(0);
    } finally {
      old?.close();
      db?.close();
      source.db.close();
    }
  });
});
