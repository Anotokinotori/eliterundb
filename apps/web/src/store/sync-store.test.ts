import {
  SYNC_LIMITS,
  applyResponse,
  costOf,
  deviceNameSchema,
  edit,
  erase,
  itemKey,
  markRestored,
  newDeviceMeta,
  newMemoryDevice,
  newMemoryServer,
  outgoing as modelOutgoing,
  purge,
  readRequest,
  serve,
  type DeviceEffect,
  type DeviceItem,
  type DeviceMeta,
  type JsonObject,
  type MemoryDevice,
  type MemoryServer,
  type SyncKind,
  type SyncKinds,
  type SyncQuota,
  type SyncRequest,
  type SyncResponse,
} from '@eliterundb/sync';
import {
  DAY,
  ROOMY,
  TEST_KINDS,
  exchange,
  newWorld,
  pass,
  remove,
  restore,
  scramble,
  settleAll,
  stored,
  write,
  type Note,
  type Trace,
  type World,
} from '@eliterundb/sync/testing';
import { Dexie, type DBCore, type DBCoreQuery, type DBCoreTable } from 'dexie';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, it, vi, type Mock } from 'vitest';
import { LocalDb, type ItemKey, type ItemRow } from './db.ts';
import { DeviceStore, KEEPING, type Received, type Restored, type SyncSignal } from './sync-store.ts';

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

/**
 * 入れ物が読んだもの。`key` は、主キーで引いた。`index` は、索引（主キーなら、空）で、範囲を読んだ。
 * `how` は、範囲で読んだ中身（`values` 行の中身まで・`keys` キーだけ・`count` 数だけ）。
 */
type Read =
  | { readonly table: string; readonly key: unknown }
  | { readonly table: string; readonly index: string; readonly how: 'values' | 'keys' | 'count' };

/** 試験が、入れ物の読み書きを見る・止める口。 */
interface Probe {
  /** 真のあいだ、読んだものを `reads` に残す。 */
  watching: boolean;
  reads: Read[];
  /** この名前の表への書き込みを、書いたあとで、失敗させる（1回の書き込みが、まるごと取り消されることを見る）。 */
  failWrites: string | null;
  /** 真のあいだ、書いた表の名前を、書いた順に残す。 */
  writes?: string[];
  /** 真のあいだ、1件の表に入れた行の名前（`itemKey`）を、入れた順に残す。 */
  puts?: string[];
  /** 真のあいだ、書いた書き込み（トランザクション）を、書いた順に残す。 */
  transactions?: unknown[];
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
      note({ table: name, index: indexOf(req.query), how: req.values === true ? 'values' : 'keys' });
      return table.query(req);
    },
    openCursor: (req) => {
      note({ table: name, index: indexOf(req.query), how: req.values === true ? 'values' : 'keys' });
      return table.openCursor(req);
    },
    count: (req) => {
      note({ table: name, index: indexOf(req.query), how: 'count' });
      return table.count(req);
    },
    mutate: (req) => {
      if (probe.watching) {
        probe.writes?.push(name);
        probe.transactions?.push(req.trans);
        if (name === 'items' && req.type === 'put') probe.puts?.push(...req.values.map((row) => itemKey((row as ItemRow).kind, (row as ItemRow).id)));
      }
      return probe.failWrites === name
        ? table.mutate(req).then(() => {
            throw new Error(`${name} への書き込みを止めた`);
          })
        : table.mutate(req);
    },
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

function newDevice(index = 0, kinds: SyncKinds = TEST_KINDS): Device {
  const name = `device-${index}`;
  const factory = new IDBFactory();
  const probe: Probe = { watching: false, reads: [], failWrites: null };
  const db = open(factory, probe);
  return { name, factory, probe, db, store: new DeviceStore(db, { kinds, newName: () => name }), model: newMemoryDevice(name) };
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

/** ごみ箱・退避・知らせの、表の名前。 */
const KEPT_TABLE = { trash: 'trash', stash: 'stash', notice: 'notices' } as const;

/** 模型が、その手で、ごみ箱・退避・知らせのどれに、行を足したか（表の名前）。 */
function addedTables(before: MemoryDevice, after: MemoryDevice): Set<string> {
  return new Set(
    after.effects
      .slice(before.effects.length)
      .flatMap((effect) => (effect.type in KEPT_TABLE ? [KEPT_TABLE[effect.type as keyof typeof KEPT_TABLE]] : [])),
  );
}

/**
 * `incoming` が読んだものが、決めた範囲か。合わないものを返す。
 * 読んでよいのは、台帳・答えに出てくる1件・消してある1件（`gone` の印）。全部の1件は、世代が変わったときと、受け取り終えたときだけ。
 * ごみ箱・退避・知らせは、その手で行を足した表（`added`）だけを、片付けるために、索引で読んでよい
 * （入れた時刻の範囲・数・主キーの範囲を、キーだけ）。1行を主キーで引く・中身を読む・足していない表を読む、は、だめ。
 */
function overreads(reads: readonly Read[], answer: ReadonlySet<string>, whole: boolean, added: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  const kept = new Set<string>(Object.values(KEPT_TABLE));
  for (const read of reads) {
    if (read.table === 'ledger') continue;
    if (read.table === 'items') {
      if ('key' in read) {
        const [kind, id] = read.key as ItemKey;
        if (!answer.has(itemKey(kind, id))) problems.push(`答えに無い ${itemKey(kind, id)} を読んだ`);
      } else if (read.index !== 'gone' && !(read.index === '' && whole)) problems.push(`items を、索引「${read.index}」で読んだ`);
    } else if (!kept.has(read.table)) problems.push(`${read.table} を読んだ`);
    else if (!added.has(read.table)) problems.push(`行を足していない ${read.table} を読んだ`);
    else if ('key' in read) problems.push(`${read.table} の1行を、主キーで引いた`);
    else if (read.how === 'values') problems.push(`${read.table} の中身を読んだ`);
    else if (read.index !== 'at' && read.index !== '') problems.push(`${read.table} を、索引「${read.index}」で読んだ`);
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
        const added = addedTables(before, entry.after);
        for (const table of added) this.count(`added:${table}`);
        expect(overreads(device.probe.reads, answerKeys(entry.request, response), whole, added), label).toEqual([]);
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
      // 受け取りで、ごみ箱・退避・知らせに、行を足して、片付けている。
      'added:trash': 1000,
      'added:stash': 1500,
      'added:notices': 500,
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
      'added:trash': 500,
      'added:stash': 800,
      'added:notices': 500,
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
      expect(device.probe.reads.filter((read) => read.table === 'items')).toEqual([{ table: 'items', index: 'unsent', how: 'values' }]);
      expect(await held(device)).toEqual(expected(device.model));

      device.probe.reads = [];
      device.probe.watching = true;
      await device.store.incoming(last.request, last.response, 5);
      device.probe.watching = false;
      const keys = device.probe.reads.flatMap((read) => ('key' in read && read.table === 'items' ? [read.key] : []));
      const ranges = device.probe.reads.flatMap((read) => ('index' in read ? [`${read.table}:${read.index}:${read.how}`] : []));
      // 送った変更（n1・n2）と、返ってきた行（n5）だけを、主キーで引く。1件の範囲で読むのは、消してある1件の印だけ。
      // この答えは、退避にだけ行を足す（n5 の、届いていた本文）。退避は、片付けるために、入れた時刻の範囲と、数を、キーだけ読む。
      expect(last.after.effects.slice(device.model.effects.length).map((effect) => effect.type)).toEqual(['stash']);
      expect(keys.map((key) => (key as ItemKey).join('/')).sort()).toEqual(['note/n1', 'note/n2', 'note/n5']);
      expect(ranges).toEqual(['stash:at:keys', 'stash::count', 'items:gone:values']);
      expect(device.probe.reads.filter((read) => read.table !== 'items' && read.table !== 'ledger' && read.table !== 'stash')).toEqual([]);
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
  /** 種類の表。 */
  readonly kinds: SyncKinds;
}

function newRemote(quota: SyncQuota = ROOMY, kinds: SyncKinds = TEST_KINDS): Remote {
  return { server: newMemoryServer('e0'), quota, pullBytes: undefined, kinds };
}

/** 模型のサーバーが、答えを作る時刻（消した印の時刻になる）。 */
const SERVED_AT = 1_800_000_000_000;

/** 要求を、模型のサーバーに渡して、答えの本文を返す（通信に載せたのと同じに、文字にしてから読む）。 */
function answerOf(remote: Remote, request: SyncRequest): unknown {
  const read = readRequest(JSON.parse(JSON.stringify(request)));
  if (read === null) throw new Error('要求が、形に合わない');
  const served = serve(remote.kinds, remote.server, read, SERVED_AT, remote.quota, remote.pullBytes);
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

describe('同期の入れ物（端末）：いくつかの1件を、1回の書き込みで書く（write）', () => {
  /** 入れ物1つと、その `changed` の呼ばれ方（呼ばれたときに、書き込みの中にいたか）。 */
  function writer(): { device: Device; store: DeviceStore; calls: boolean[] } {
    const device = newDevice();
    const calls: boolean[] = [];
    const store = new DeviceStore(device.db, {
      kinds: TEST_KINDS,
      newName: () => device.name,
      changed: () => {
        calls.push(Boolean(Dexie.currentTransaction as unknown));
      },
    });
    return { device, store, calls };
  }

  /** `run` のあいだに、1件の表へ入れた行の名前と、書いた書き込み（トランザクション）。 */
  async function recorded(device: Device, run: () => Promise<unknown>): Promise<{ puts: string[]; transactions: unknown[] }> {
    device.probe.puts = [];
    device.probe.transactions = [];
    device.probe.watching = true;
    try {
      await run();
    } finally {
      device.probe.watching = false;
    }
    return { puts: device.probe.puts, transactions: device.probe.transactions };
  }

  it('並べた順に、1回の書き込みで入る。changed は、書き込みのあとで、1回だけ。模型で、1つずつ書いたのと、同じになる', async () => {
    const { device, store, calls } = writer();
    try {
      const tally = { pool: 'p', owner: 'u', entries: [1] };
      const writes = [
        { kind: 'note', id: 'b', value: N('b') },
        { kind: 'note', id: 'a', value: N('a') },
        { kind: 'tally', id: 'p', value: tally },
      ] as const;
      const { puts, transactions } = await recorded(device, () => store.write(writes));
      expect(puts).toEqual(['note/b', 'note/a', 'tally/p']);
      expect(new Set(transactions).size).toBe(1);
      expect(calls).toEqual([false]);
      let model = newMemoryDevice(device.name);
      for (const each of writes) model = edit(TEST_KINDS, model, each.kind, each.id, each.value);
      expect(await held(device)).toEqual(expected(model));
      expect(await store.unsent()).toBe(3);
    } finally {
      device.db.close();
    }
  });

  it('途中の next が投げたら、何も入らない（前に並べた書き込みも）。changed も呼ばれない', async () => {
    const { device, store, calls } = writer();
    try {
      await store.write([{ kind: 'note', id: 'a', value: N('a') }]);
      const before = await held(device);
      const boom = new Error('next の誤り');
      const later = vi.fn(() => N('d'));
      await expect(
        store.write([
          { kind: 'note', id: 'a', value: N('a', { title: 'changed' }) },
          { kind: 'note', id: 'b', value: N('b') },
          {
            kind: 'note',
            id: 'c',
            next: () => {
              throw boom;
            },
          },
          { kind: 'note', id: 'd', next: later },
        ]),
      ).rejects.toBe(boom);
      expect(later).not.toHaveBeenCalled();
      expect(await held(device)).toEqual(before);
      expect(calls).toHaveLength(1);
      expect(await store.unsent()).toBe(1);
    } finally {
      device.db.close();
    }
  });

  it('同じ1件への2つの書き込みは、あとの方が、前の方の結果を読む。前の方が書かなければ（null）、今の値を読む', async () => {
    const { device, store, calls } = writer();
    try {
      const seen: (JsonObject | null)[] = [];
      const suffix = (current: JsonObject | null): JsonObject | null => {
        seen.push(current);
        return current === null ? null : { ...current, title: `${current['title'] as string}+` };
      };
      await store.write([
        { kind: 'note', id: 'a', value: N('a') },
        { kind: 'note', id: 'a', next: suffix },
        { kind: 'note', id: 'a', next: suffix },
      ]);
      expect(seen).toEqual([N('a'), N('a', { title: 't+' })]);
      expect(await aliveIn(device.db)).toEqual({ 'note/a': N('a', { title: 't++' }) });
      expect(calls).toHaveLength(1);

      seen.length = 0;
      await store.write([
        {
          kind: 'note',
          id: 'a',
          next: (current) => {
            seen.push(current);
            return null;
          },
        },
        { kind: 'note', id: 'a', next: suffix },
      ]);
      expect(seen).toEqual([N('a', { title: 't++' }), N('a', { title: 't++' })]);
      expect(await aliveIn(device.db)).toEqual({ 'note/a': N('a', { title: 't+++' }) });
      expect(calls).toHaveLength(2);
    } finally {
      device.db.close();
    }
  });

  it('next に渡るのは、今の値（無い・消してあるなら null）。null を返した1件は、書かない', async () => {
    const { device, store, calls } = writer();
    try {
      const seen: (JsonObject | null)[] = [];
      const look = (current: JsonObject | null): null => {
        seen.push(current);
        return null;
      };
      // 無い。
      expect(await writesOf(device, () => store.write([{ kind: 'note', id: 'a', next: look }]))).toEqual([]);
      expect(await device.db.items.count()).toBe(0);
      // 生きている。
      await store.write([{ kind: 'note', id: 'a', value: N('a') }]);
      await store.write([{ kind: 'note', id: 'a', next: look }]);
      // 消してある（消したことの覚えは、残っている）。
      await store.erase('note', 'a', 5);
      expect(await device.db.items.count()).toBe(1);
      await store.write([{ kind: 'note', id: 'a', next: look }]);
      expect(seen).toEqual([null, N('a'), null]);
      expect(calls).toHaveLength(2);
      // 消してある1件に、next で書けば、ごみ箱から戻したのと同じ（手元で書いたもの）。
      await store.write([{ kind: 'note', id: 'a', next: (current) => (current === null ? N('a', { body: 'again' }) : null) }]);
      expect(await aliveIn(device.db)).toEqual({ 'note/a': N('a', { body: 'again' }) });
      expect(calls).toHaveLength(3);
    } finally {
      device.db.close();
    }
  });

  it('知らない種類（親から受け継いだ名前も）は、飛ばす（next も呼ばない）。何も書かなければ、changed は呼ばれない。どれか1つでも書けば、1回', async () => {
    const { device, store, calls } = writer();
    try {
      await store.write([{ kind: 'note', id: 'a', value: N('a') }]);
      expect(calls).toHaveLength(1);
      const before = await held(device);
      const unknown = vi.fn(() => N('x'));
      const nothing = [
        { kind: 'nope', id: 'x', next: unknown },
        { kind: 'toString', id: 'x', next: unknown },
        { kind: 'constructor', id: 'x', value: N('x') },
        // 書かない（null）・今と同じ値。
        { kind: 'note', id: 'a', next: () => null },
        { kind: 'note', id: 'a', value: N('a') },
        { kind: 'note', id: 'a', next: () => N('a') },
      ] as const;
      expect(await writesOf(device, () => store.write(nothing))).toEqual([]);
      expect(await writesOf(device, () => store.write([]))).toEqual([]);
      expect(unknown).not.toHaveBeenCalled();
      expect(await held(device)).toEqual(before);
      expect(calls).toHaveLength(1);
      // 1つでも書けば、changed は、1回。
      await store.write([...nothing, { kind: 'note', id: 'b', value: N('b') }]);
      expect(calls).toEqual([false, false]);
      expect(await aliveIn(device.db)).toEqual({ 'note/a': N('a'), 'note/b': N('b') });
    } finally {
      device.db.close();
    }
  });

  it('読むのは、書く1件だけ（主キーで、書くたびに1件）。知らない種類は、読まない', async () => {
    const { device, store } = writer();
    try {
      await store.write([{ kind: 'note', id: 'z', value: N('z') }]);
      device.probe.reads = [];
      device.probe.watching = true;
      await store.write([
        { kind: 'note', id: 'a', value: N('a') },
        { kind: 'nope', id: 'a', value: N('a') },
        { kind: 'note', id: 'b', next: () => N('b') },
        { kind: 'note', id: 'a', next: () => null },
      ]);
      device.probe.watching = false;
      expect(device.probe.reads).toEqual([
        { table: 'items', key: ['note', 'a'] },
        { table: 'items', key: ['note', 'b'] },
        { table: 'items', key: ['note', 'a'] },
      ]);
    } finally {
      device.db.close();
    }
  });
});

describe('同期の入れ物（端末）：見ながら、作る・書き換える・消す（together）', () => {
  function opened() {
    const device = newDevice();
    const calls: string[][] = [];
    const store = new DeviceStore(device.db, { kinds: TEST_KINDS, newName: () => device.name, changed: (kinds) => calls.push([...kinds].toSorted()) });
    return { device, store, calls };
  }

  it('消してある（null）と、無い（undefined）を見分けて、書いたものは、すぐ読める。答えと、変わった種類（1回だけ）を返す。模型と、同じになる', async () => {
    const { device, store, calls } = opened();
    try {
      await store.edit('note', 'a', N('a'));
      await store.edit('note', 'b', N('b'));
      await store.erase('note', 'b', 5);
      calls.length = 0;
      const answer = await store.together(9, async (hand) => {
        const before = [await hand.get('note', 'a'), await hand.get('note', 'b'), await hand.get('note', 'c'), await hand.get('nothing', 'a')];
        const did = [
          await hand.put('note', 'c', N('c')),
          await hand.put('note', 'c', N('c')),
          await hand.put('tally', 'p', { pool: 'p', owner: 'u', entries: [1] }),
          await hand.remove('note', 'a'),
          await hand.remove('note', 'a'),
          await hand.remove('note', 'zzz'),
          await hand.put('nothing', 'a', {}),
        ];
        return [before, did, await hand.get('note', 'a'), await hand.get('note', 'c')];
      });
      expect(answer).toEqual([[N('a'), null, undefined, undefined], [true, false, true, true, false, false, false], null, N('c')]);
      expect(calls).toEqual([['note', 'tally']]);
      let model = newMemoryDevice(device.name);
      for (const id of ['a', 'b']) model = edit(TEST_KINDS, model, 'note', id, N(id));
      model = erase(model, 'note', 'b');
      model = edit(TEST_KINDS, model, 'note', 'c', N('c'));
      model = edit(TEST_KINDS, model, 'tally', 'p', { pool: 'p', owner: 'u', entries: [1] });
      model = erase(model, 'note', 'a');
      expect(await held(device)).toEqual(expected(model));
      expect((await device.db.trash.toArray()).map(({ id, at }) => [id, at])).toEqual([['b', 5], ['a', 9]]);
      calls.length = 0;
      await store.together(9, async (hand) => hand.get('note', 'c'));
      expect(calls).toEqual([]);
    } finally {
      device.db.close();
    }
  });

  it('途中で投げたら、作ったものも、消したものも、ごみ箱も、もとのまま。ほかの書き込みは、読んでから書くまでのあいだに、入らない', async () => {
    const { device, store, calls } = opened();
    try {
      await store.edit('note', 'a', N('a'));
      const before = await held(device);
      calls.length = 0;
      const broken = store.together(9, async (hand) => {
        await hand.put('note', 'b', N('b'));
        await hand.remove('note', 'a');
        throw new Error('boom');
      });
      await expect(broken).rejects.toThrow('boom');
      expect([await held(device), calls]).toEqual([before, []]);
      const other = new DeviceStore(device.db, { kinds: TEST_KINDS });
      const add = (from: DeviceStore): Promise<void> =>
        from.together(9, async (hand) => {
          const title = (await hand.get('note', 'a'))?.title;
          await hand.get('note', 'b');
          await hand.put('note', 'a', N('a', { title: `${typeof title === 'string' ? title : ''}+` }));
        });
      await Promise.all([add(store), add(other), add(store)]);
      expect((await device.db.items.get(['note', 'a']))?.value?.title).toMatch(/[^+]\+\+\+$/);
    } finally {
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

/** 中身が形に合えば、決まった ID になる種類（ID が、中身によらず決まっている。本物の、聖遺物のスキャンと同じ形）。 */
function fixedId(kind: SyncKind, id: string): SyncKind {
  return { ...kind, idOf: (value: JsonObject) => (kind.idOf(value) === null ? null : id) };
}

/** 戻す試験の種類の表：試験の種類（4つの決まり）に、ID が決まっている種類を足す。 */
const KINDS: SyncKinds = { ...TEST_KINDS, scan: fixedId(TEST_KINDS.sight, 'scan') };

/** 戻す試験の、種類ごとの値。 */
interface Case {
  readonly rule: string;
  readonly kind: string;
  readonly id: string;
  readonly value: JsonObject;
  /** 同じ ID の、違う値。 */
  readonly other: JsonObject;
  /** 消したことが、まだ届かないうちに戻すと、消すのを先に送る（名前が中身で決まる種類は、消してから作り直すと、別のもの）。 */
  readonly anew: boolean;
  /** 生きている `other` を、`value` で書き換えるのを、サーバーが受けない種類（戻すときに、書かずに返す理由）。 */
  readonly refused?: 'frozen' | 'older';
}

const SIGHT = { name: 'x', origin: 'entered', observedAt: 1, level: 1 };
const SCAN = { name: 'a', origin: 'imported', observedAt: 1, level: 1 };
const CASES: readonly Case[] = [
  { rule: 'fields', kind: 'note', id: 'x', value: N('x'), other: N('x', { title: 'other' }), anew: false },
  { rule: 'frozen', kind: 'seal', id: 's', value: { id: 's', text: 'x' }, other: { id: 's', text: 'y' }, anew: false, refused: 'frozen' },
  { rule: 'observed', kind: 'sight', id: 'x', value: SIGHT, other: { ...SIGHT, level: 2 }, anew: true },
  { rule: 'merged', kind: 'tally', id: 'p', value: { pool: 'p', owner: 'me', entries: [1] }, other: { pool: 'p', owner: 'me', entries: [1, 2] }, anew: true },
  { rule: 'ID が決まっている', kind: 'scan', id: 'scan', value: SCAN, other: { ...SCAN, observedAt: 2, level: 2 }, anew: true, refused: 'older' },
];

/**
 * 生きた1件の上に戻す試験の、種類ごとの値。合わせる種類は、合わせられない値（持ち主が違う）にする
 * （合わせられる値を戻すと、今の値と合わせるので、書き換わる前の値は、退避に入らない。下の「合わせる種類を戻す」で見る）。
 */
const OVER_LIVE: readonly Case[] = CASES.map((c) =>
  c.rule === 'merged' ? { ...c, rule: 'merged（持ち主が違い、合わせられない）', other: { ...c.other, owner: 'you' } } : c,
);

/** 2台の端末と、模型のサーバー。端末0（戻す端末）の `changed` を、数える。 */
interface Pair {
  readonly a: Device;
  readonly b: Device;
  readonly remote: Remote;
  readonly changed: Mock<() => void>;
  readonly close: () => void;
}

function newPair(kinds: SyncKinds = KINDS): Pair {
  const a = newDevice(0, kinds);
  const b = newDevice(1, kinds);
  const changed = vi.fn<() => void>();
  a.store = new DeviceStore(a.db, { kinds, newName: () => a.name, changed });
  return {
    a,
    b,
    remote: newRemote(ROOMY, kinds),
    changed,
    close: () => {
      a.db.close();
      b.db.close();
    },
  };
}

/** 送るものも、受け取る続きも、無くなるまで往復する。送った変更の種類（put・delete）を、送った順に返す。 */
async function settleStore(store: DeviceStore, remote: Remote): Promise<string[]> {
  const sent: string[] = [];
  for (let round = 0; round < 20; round++) {
    const { request, received } = await talk(store, remote);
    sent.push(...request.changes.map((change) => change.op));
    if (request.changes.length === 0 && !received.more) return sent;
  }
  throw new Error('落ち着かない');
}

/** サーバーの、消した印を、全部掃除する（残す日数を過ぎた）。 */
function purgeAll(remote: Remote): void {
  remote.server = purge(remote.server, SERVED_AT + (SYNC_LIMITS.tombstoneDays + 1) * DAY);
}

/** 入れ物の、生きている1件（名前 → 中身）。 */
async function aliveIn(db: LocalDb): Promise<Record<string, JsonObject>> {
  const out: Record<string, JsonObject> = {};
  for (const row of await db.items.toArray()) if (row.value !== null) out[itemKey(row.kind, row.id)] = row.value;
  return out;
}

/** 保存の、表の中身（行のまま）。 */
async function rowsOf(db: LocalDb): Promise<Record<string, unknown[]>> {
  return db.transaction('r', [db.ledger, db.items, db.trash, db.stash, db.notices], async () => ({
    ledger: await db.ledger.toArray(),
    items: await db.items.toArray(),
    trash: await db.trash.toArray(),
    stash: await db.stash.toArray(),
    notices: await db.notices.toArray(),
  }));
}

/** `run` のあいだに、書いた表の名前（書いた順）。 */
async function writesOf(device: Device, run: () => Promise<unknown>): Promise<string[]> {
  device.probe.writes = [];
  device.probe.watching = true;
  try {
    await run();
  } finally {
    device.probe.watching = false;
  }
  return device.probe.writes;
}

const stripN = <T extends { readonly n: number }>({ n: _n, ...rest }: T): Omit<T, 'n'> => rest;

/** 端末0のごみ箱に、1行が入るまで。 */
interface Trashing {
  readonly why: 'here' | 'elsewhere' | 'gone';
  readonly when: string;
  /** 端末0のごみ箱に、1行を入れる（そこまでの往復を済ませる）。その行の中身（戻す値）を返す。 */
  readonly setup: (pair: Pair, c: Case) => Promise<JsonObject>;
  /** 戻すとき、端末0が、その1件を覚えているか（消した印が掃除されて、忘れていれば、偽）。 */
  readonly remembered: boolean;
  /** 戻したあと、最初に送るのが、消すことか（消したことが、まだ届いていない）。 */
  readonly deletesFirst: (c: Case) => boolean;
}

const TRASHINGS: readonly Trashing[] = [
  {
    why: 'here',
    when: '消したことが、まだ届いていない',
    setup: async ({ a }, c) => {
      await a.store.erase(c.kind, c.id, 10);
      return c.value;
    },
    remembered: true,
    deletesFirst: (c) => c.anew,
  },
  {
    why: 'here',
    when: '消したことが、届いたあと',
    setup: async ({ a, b, remote }, c) => {
      await a.store.erase(c.kind, c.id, 10);
      await settleStore(a.store, remote);
      await drain(b.store, remote);
      expect(await aliveIn(b.db)).toEqual({});
      return c.value;
    },
    remembered: true,
    deletesFirst: () => false,
  },
  {
    why: 'here',
    when: '消した印が、掃除されたあと',
    setup: async ({ a, b, remote }, c) => {
      await a.store.erase(c.kind, c.id, 10);
      await settleStore(a.store, remote);
      await drain(b.store, remote);
      purgeAll(remote);
      await drain(a.store, remote);
      await drain(b.store, remote);
      expect(await b.db.items.count()).toBe(0);
      return c.value;
    },
    remembered: false,
    deletesFirst: () => false,
  },
  {
    why: 'elsewhere',
    when: 'ほかの端末で消されたのを、受け取ったあと',
    setup: async ({ a, b, remote }, c) => {
      await b.store.erase(c.kind, c.id, 10);
      await settleStore(b.store, remote);
      await drain(a.store, remote);
      return c.value;
    },
    remembered: true,
    deletesFirst: () => false,
  },
  {
    why: 'elsewhere',
    when: '消した印が掃除されてから、全部を受け取り直して、無いと分かった',
    setup: async ({ a, b, remote }, c) => {
      await b.store.erase(c.kind, c.id, 10);
      await settleStore(b.store, remote);
      purgeAll(remote);
      const { body } = await talk(a.store, remote);
      expect(body).toMatchObject({ status: 'resync', why: 'purged' });
      await drain(a.store, remote);
      return c.value;
    },
    remembered: false,
    deletesFirst: () => false,
  },
  {
    why: 'gone',
    when: '手元の変更を送ったら、消されていた',
    setup: async ({ a, b, remote }, c) => {
      await b.store.erase(c.kind, c.id, 10);
      await settleStore(b.store, remote);
      await a.store.edit(c.kind, c.id, c.other);
      await settleStore(a.store, remote);
      expect((await a.db.notices.toArray()).map(stripN)).toEqual([{ kind: c.kind, id: c.id, what: 'gone', at: 5 }]);
      return c.other;
    },
    remembered: true,
    deletesFirst: () => false,
  },
  {
    why: 'gone',
    when: '消されていて、消した印も、掃除されたあと',
    setup: async ({ a, b, remote }, c) => {
      await b.store.erase(c.kind, c.id, 10);
      await settleStore(b.store, remote);
      await a.store.edit(c.kind, c.id, c.other);
      await settleStore(a.store, remote);
      purgeAll(remote);
      await drain(a.store, remote);
      await drain(b.store, remote);
      return c.other;
    },
    remembered: false,
    deletesFirst: () => false,
  },
];

describe('同期の入れ物（端末）：ごみ箱から戻す', () => {
  it.each(TRASHINGS.flatMap((trashing) => CASES.map((c) => ({ ...c, trashing, why: trashing.why, when: trashing.when }))))(
    '$rule の1件を、ごみ箱（$why：$when）から戻すと、手元で書いたものとして送り、サーバーと、もう1台に、戻る',
    async ({ trashing, ...c }) => {
      const pair = newPair();
      const { a, b, remote } = pair;
      const key = itemKey(c.kind, c.id);
      try {
        await a.store.edit(c.kind, c.id, c.value);
        await settleStore(a.store, remote);
        await drain(b.store, remote);
        expect(await aliveIn(b.db)).toEqual({ [key]: c.value });
        const value = await trashing.setup(pair, c);
        const [row, ...more] = await a.db.trash.toArray();
        if (row === undefined) throw new Error('ごみ箱が空');
        expect(more).toEqual([]);
        expect(row).toMatchObject({ kind: c.kind, id: c.id, value, why: trashing.why });
        expect((await a.db.items.get([c.kind, c.id])) !== undefined).toBe(trashing.remembered);

        const calls = pair.changed.mock.calls.length;
        expect(await a.store.restoreTrash(row.n, 20)).toBe('done');
        // ごみ箱の行は、消える。書き換わる値は無いので、退避には、入らない。changed は、1回。
        expect(await a.db.trash.count()).toBe(0);
        expect(await a.db.stash.count()).toBe(0);
        expect(pair.changed).toHaveBeenCalledTimes(calls + 1);
        expect(await aliveIn(a.db)).toEqual({ [key]: value });
        expect(await a.store.unsent()).toBe(1);

        // 次に送るもの。覚えていない1件は、新しく作ったもの（番号 0）として送る。
        const put = { op: 'put', kind: c.kind, id: c.id, whole: true, fields: value };
        const first = trashing.deletesFirst(c)
          ? { op: 'delete', kind: c.kind, id: c.id }
          : trashing.remembered
            ? put
            : { ...put, base: 0, own: {} };
        expect((await a.store.outgoing()).changes).toEqual([expect.objectContaining(first)]);
        expect(await settleStore(a.store, remote)).toEqual(trashing.deletesFirst(c) ? ['delete', 'put'] : ['put']);
        // サーバーが受けた（断っていない）。
        expect(await a.store.unsent()).toBe(0);
        expect(await a.db.items.get([c.kind, c.id])).toMatchObject({ value, rejected: null, over: false, known: true });
        expect(stored(remote.server)).toEqual({ [key]: value });
        // もう1台にも、戻る。
        await drain(b.store, remote);
        expect(await aliveIn(b.db)).toEqual({ [key]: value });
        expect(await aliveIn(a.db)).toEqual({ [key]: value });
      } finally {
        pair.close();
      }
    },
  );

  it.each(OVER_LIVE)(
    '$rule：同じ ID の、生きた1件があれば、その値を、退避に残して（restored）、書き換える（サーバーが受けない書き換えは、書かずに、理由を返す）。同じ値なら、ごみ箱の行を消すだけ（何も書かず、changed も呼ばない）',
    async (c) => {
      const pair = newPair();
      const { a } = pair;
      try {
        await a.store.edit(c.kind, c.id, c.value);
        await a.store.erase(c.kind, c.id, 10);
        await a.store.edit(c.kind, c.id, c.other);
        const [row] = await a.db.trash.toArray();
        if (row === undefined) throw new Error('ごみ箱が空');
        const calls = pair.changed.mock.calls.length;
        if (c.refused === undefined) {
          expect(await writesOf(a, async () => expect(await a.store.restoreTrash(row.n, 20)).toBe('done'))).toEqual(['items', 'stash', 'trash']);
          expect(pair.changed).toHaveBeenCalledTimes(calls + 1);
          expect(await a.db.trash.count()).toBe(0);
          expect((await a.db.stash.toArray()).map(stripN)).toEqual([{ kind: c.kind, id: c.id, value: c.other, whole: true, why: 'restored', at: 20 }]);
          expect(await aliveIn(a.db)).toEqual({ [itemKey(c.kind, c.id)]: c.value });
          expect(await a.store.unsent()).toBe(1);
        } else {
          // 書き換えられない種類・今の値より新しくない取り込み：何も書かず、行は残り、今の値も、そのまま。
          const held = await rowsOf(a.db);
          expect(await writesOf(a, async () => expect(await a.store.restoreTrash(row.n, 20)).toBe(c.refused))).toEqual([]);
          expect(pair.changed).toHaveBeenCalledTimes(calls);
          expect(await rowsOf(a.db)).toEqual(held);
          expect(await aliveIn(a.db)).toEqual({ [itemKey(c.kind, c.id)]: c.other });
        }

        // 同じ値の1件がある。
        await a.store.erase(c.kind, c.id, 30);
        await a.store.edit(c.kind, c.id, c.value);
        const [same] = await a.db.trash.toArray();
        if (same === undefined) throw new Error('ごみ箱が空');
        const before = await rowsOf(a.db);
        const quiet = pair.changed.mock.calls.length;
        expect(await writesOf(a, async () => expect(await a.store.restoreTrash(same.n, 40)).toBe('done'))).toEqual(['trash']);
        expect(pair.changed).toHaveBeenCalledTimes(quiet);
        expect(await rowsOf(a.db)).toEqual({ ...before, trash: (before.trash ?? []).filter((kept) => (kept as { n: number }).n !== same.n) });
      } finally {
        pair.close();
      }
    },
  );

  it.each(OVER_LIVE.filter((c) => c.refused === undefined))('$rule：戻したことで残った退避（restored）を戻すと、戻す前の値に返る（何度でも、やり直せる）', async (c) => {
    const pair = newPair();
    const { a } = pair;
    const key = itemKey(c.kind, c.id);
    // changed が呼ばれたときには、書き込みは、もう済んでいる。
    const seen: { inside: boolean; value: Promise<JsonObject | null | undefined> }[] = [];
    pair.changed.mockImplementation(() => {
      seen.push({ inside: Boolean(Dexie.currentTransaction as unknown), value: a.db.items.get([c.kind, c.id]).then((row) => row?.value) });
    });
    try {
      await a.store.edit(c.kind, c.id, c.value);
      await a.store.erase(c.kind, c.id, 10);
      await a.store.edit(c.kind, c.id, c.other);
      seen.length = 0;
      const [row] = await a.db.trash.toArray();
      if (row === undefined) throw new Error('ごみ箱が空');
      expect(await a.store.restoreTrash(row.n, 20)).toBe('done');
      expect(await a.db.stash.count()).toBe(1);
      let undo = (await a.db.stash.toArray())[0];
      const steps: readonly (readonly [number, JsonObject, JsonObject])[] = [
        [30, c.other, c.value],
        [40, c.value, c.other],
        [50, c.other, c.value],
      ];
      for (const [index, [now, back, kept]] of steps.entries()) {
        if (undo === undefined) throw new Error('退避が空');
        expect(await a.store.restoreStash(undo.n, now)).toBe('done');
        expect(await aliveIn(a.db)).toEqual({ [key]: back });
        const stash = await a.db.stash.toArray();
        expect(stash.map(stripN)).toEqual([{ kind: c.kind, id: c.id, value: kept, whole: true, why: 'restored', at: now }]);
        expect(seen).toHaveLength(index + 2);
        undo = stash[0];
      }
      expect(await Promise.all(seen.map(async (call) => ({ inside: call.inside, value: await call.value })))).toEqual(
        [c.value, c.other, c.value, c.other].map((value) => ({ inside: false, value })),
      );
    } finally {
      pair.close();
    }
  });

  it('取り込んだ値は、今の値より新しいときだけ、戻せる（古い・同じ時刻は older。行は残る）。新しい方を戻したあとは、古い方へ、やり直せない', async () => {
    const pair = newPair();
    const { a } = pair;
    const key = itemKey('scan', 'scan');
    const newer = { ...SCAN, observedAt: 3, level: 3 };
    // 見た時刻が同じで、中身が違う。
    const tied = { ...SCAN, level: 9 };
    try {
      await a.store.edit('scan', 'scan', newer);
      await a.store.erase('scan', 'scan', 10);
      await a.store.edit('scan', 'scan', tied);
      await a.store.erase('scan', 'scan', 11);
      await a.store.edit('scan', 'scan', SCAN);
      const [first, second] = await a.db.trash.toArray();
      if (first === undefined || second === undefined) throw new Error('ごみ箱が足りない');
      const before = await rowsOf(a.db);
      expect(await writesOf(a, async () => expect(await a.store.restoreTrash(second.n, 20)).toBe('older'))).toEqual([]);
      expect(await rowsOf(a.db)).toEqual(before);
      expect(await a.store.restoreTrash(first.n, 30)).toBe('done');
      expect(await aliveIn(a.db)).toEqual({ [key]: newer });
      const [undo] = await a.db.stash.toArray();
      if (undo === undefined) throw new Error('退避が空');
      expect(stripN(undo)).toEqual({ kind: 'scan', id: 'scan', value: SCAN, whole: true, why: 'restored', at: 30 });
      expect(await a.store.restoreStash(undo.n, 40)).toBe('older');
      expect(await aliveIn(a.db)).toEqual({ [key]: newer });
      expect(await a.db.stash.count()).toBe(1);
    } finally {
      pair.close();
    }
  });

  it('書き換えられない種類の、負けた退避は、値の違う1件が生きていれば、戻せない（frozen。行は残る）。消してあれば、戻せる', async () => {
    const pair = newPair();
    const { a } = pair;
    const key = itemKey('seal', 's');
    try {
      await a.store.edit('seal', 's', { id: 's', text: 'y' });
      await a.db.stash.add({ kind: 'seal', id: 's', value: { id: 's', text: 'x' }, whole: true, why: 'lost', at: 5 });
      const [row] = await a.db.stash.toArray();
      if (row === undefined) throw new Error('退避が空');
      const before = await rowsOf(a.db);
      expect(await writesOf(a, async () => expect(await a.store.restoreStash(row.n, 20)).toBe('frozen'))).toEqual([]);
      expect(await rowsOf(a.db)).toEqual(before);
      await a.store.erase('seal', 's', 30);
      expect(await a.store.restoreStash(row.n, 40)).toBe('done');
      expect(await aliveIn(a.db)).toEqual({ [key]: { id: 's', text: 'x' } });
      // 消してあった1件に戻したので、退避に残す、今の値は、無い。
      expect(await a.db.stash.count()).toBe(0);
    } finally {
      pair.close();
    }
  });

  it('丸ごとの退避を戻すと、その値に、置き換わる（今の値にだけある項目は、残らない）', async () => {
    const kinds: SyncKinds = { ...KINDS, memo: { rule: 'fields', idOf: (value) => (typeof value.id === 'string' ? value.id : null) } };
    const pair = newPair(kinds);
    const { a } = pair;
    try {
      await a.store.edit('memo', 'm', { id: 'm', title: 'now', extra: 'only now' });
      await a.db.stash.add({ kind: 'memo', id: 'm', value: { id: 'm', title: 'before' }, whole: true, why: 'replaced', at: 5 });
      const [row] = await a.db.stash.toArray();
      if (row === undefined) throw new Error('退避が空');
      expect(await a.store.restoreStash(row.n, 20)).toBe('done');
      expect(await aliveIn(a.db)).toEqual({ [itemKey('memo', 'm')]: { id: 'm', title: 'before' } });
      expect((await a.db.stash.toArray()).map(stripN)).toEqual([
        { kind: 'memo', id: 'm', value: { id: 'm', title: 'now', extra: 'only now' }, whole: true, why: 'restored', at: 20 },
      ]);
    } finally {
      pair.close();
    }
  });

  it('戻す行が無ければ missing（何も書かない）。戻したあとで、同じ番号を戻しても、missing', async () => {
    const pair = newPair();
    const { a } = pair;
    try {
      await a.store.edit('note', 'x', N('x'));
      await a.store.erase('note', 'x', 10);
      const [row] = await a.db.trash.toArray();
      if (row === undefined) throw new Error('ごみ箱が空');
      const before = await rowsOf(a.db);
      const calls = pair.changed.mock.calls.length;
      expect(
        await writesOf(a, async () => {
          expect(await a.store.restoreTrash(row.n + 1, 20)).toBe('missing');
          expect(await a.store.restoreStash(1, 20)).toBe('missing');
        }),
      ).toEqual([]);
      expect(await rowsOf(a.db)).toEqual(before);
      expect(await a.store.restoreTrash(row.n, 20)).toBe('done');
      expect(await a.store.restoreTrash(row.n, 20)).toBe('missing');
      expect(pair.changed).toHaveBeenCalledTimes(calls + 1);
    } finally {
      pair.close();
    }
  });

  const UNREADABLE: readonly (readonly [string, string, string, JsonObject])[] = [
    ['知らない種類', 'nope', 'x', N('x')],
    ['種類の表の、親から受け継いだ名前', 'toString', 'x', N('x')],
    ['形が合わない', 'note', 'x', { id: 'x', title: 1 }],
    ['ID が違う', 'note', 'x', N('y')],
    ['ID が決まっている種類で、ID が違う', 'scan', 'other', SCAN],
    ['項目をまたぐ決まりに合わない', 'range', 'r', { id: 'r', low: 5, high: 1 }],
  ];

  it.each(UNREADABLE)('戻せない行（%s）は、unreadable。何も書かず、行は残る', async (_name, kind, id, value) => {
    const pair = newPair();
    const { a } = pair;
    try {
      await a.store.edit('note', 'x', N('x', { title: 'now' }));
      await a.db.trash.add({ kind, id, value, why: 'here', at: 1 });
      await a.db.stash.add({ kind, id, value, whole: true, why: 'lost', at: 1 });
      const [trash] = await a.db.trash.toArray();
      const [stash] = await a.db.stash.toArray();
      if (trash === undefined || stash === undefined) throw new Error('行が無い');
      const before = await rowsOf(a.db);
      const calls = pair.changed.mock.calls.length;
      expect(
        await writesOf(a, async () => {
          expect(await a.store.restoreTrash(trash.n, 20)).toBe('unreadable');
          expect(await a.store.restoreStash(stash.n, 20)).toBe('unreadable');
        }),
      ).toEqual([]);
      expect(await rowsOf(a.db)).toEqual(before);
      expect(pair.changed).toHaveBeenCalledTimes(calls);
    } finally {
      pair.close();
    }
  });

  it('種類の表から無くなった種類の行は、unreadable（行は残り、その種類が戻れば、戻せる）', async () => {
    const pair = newPair();
    const { a } = pair;
    try {
      const value = { pool: 'p', owner: 'me', entries: [1] };
      await a.store.edit('tally', 'p', value);
      await a.store.erase('tally', 'p', 10);
      await a.db.stash.add({ kind: 'tally', id: 'q', value: { ...value, pool: 'q' }, whole: true, why: 'lost', at: 1 });
      const [trash] = await a.db.trash.toArray();
      const [stash] = await a.db.stash.toArray();
      if (trash === undefined || stash === undefined) throw new Error('行が無い');
      const before = await rowsOf(a.db);
      const { tally: _tally, ...withoutTally } = KINDS;
      const older = new DeviceStore(a.db, { kinds: withoutTally });
      expect(await older.restoreTrash(trash.n, 20)).toBe('unreadable');
      expect(await older.restoreStash(stash.n, 20)).toBe('unreadable');
      expect(await rowsOf(a.db)).toEqual(before);
      expect(await a.store.restoreTrash(trash.n, 20)).toBe('done');
      expect(await a.store.restoreStash(stash.n, 20)).toBe('done');
      expect(await aliveIn(a.db)).toEqual({ 'tally/p': value, 'tally/q': { ...value, pool: 'q' } });
    } finally {
      pair.close();
    }
  });

  it('項目だけの退避でも、種類の表に無い種類なら、重ねる相手を見る前に unreadable（相手が無くても、absent ではない）。何も書かず、行は残る', async () => {
    const pair = newPair();
    const { a } = pair;
    try {
      await a.store.edit('note', 'x', N('x'));
      await a.db.stash.bulkAdd([
        { kind: 'note', id: 'x', value: { title: 'mine' }, whole: false, why: 'replaced', at: 1 },
        { kind: 'note', id: 'none', value: { title: 'never' }, whole: false, why: 'replaced', at: 1 },
        { kind: 'nope', id: 'none', value: { title: 'never' }, whole: false, why: 'replaced', at: 1 },
        { kind: 'toString', id: 'none', value: { title: 'never' }, whole: false, why: 'replaced', at: 1 },
      ]);
      const [there, none, unknown, inherited] = await a.db.stash.toArray();
      if (there === undefined || none === undefined || unknown === undefined || inherited === undefined) throw new Error('行が無い');
      const before = await rowsOf(a.db);
      const calls = pair.changed.mock.calls.length;
      const { note: _note, ...withoutNote } = KINDS;
      const older = new DeviceStore(a.db, { kinds: withoutNote });
      expect(
        await writesOf(a, async () => {
          for (const row of [there, none, unknown, inherited]) expect(await older.restoreStash(row.n, 20)).toBe('unreadable');
          // 種類の表に、ある種類なら、重ねる相手が無いのは、absent。
          expect(await a.store.restoreStash(none.n, 20)).toBe('absent');
          expect(await a.store.restoreStash(unknown.n, 20)).toBe('unreadable');
          expect(await a.store.restoreStash(inherited.n, 20)).toBe('unreadable');
        }),
      ).toEqual([]);
      expect(await rowsOf(a.db)).toEqual(before);
      expect(pair.changed).toHaveBeenCalledTimes(calls);
      // その種類が戻れば、戻せる。
      expect(await a.store.restoreStash(there.n, 20)).toBe('done');
      expect(await aliveIn(a.db)).toEqual({ 'note/x': N('x', { title: 'mine' }) });
    } finally {
      pair.close();
    }
  });

  it('戻す途中で止まったら、1件も、ごみ箱も、退避も変わらず、changed も呼ばない（1件・ごみ箱・退避の、どれで止めても）', async () => {
    const pair = newPair();
    const { a } = pair;
    try {
      // 戻す先に、同じ ID の、生きた1件がある（1件・退避・ごみ箱の、どれにも書く）。
      await a.store.edit('note', 'x', N('x'));
      await a.store.erase('note', 'x', 10);
      await a.store.edit('note', 'x', N('x', { title: 'now' }));
      // 消してある1件へ戻す（1件と、ごみ箱に書く）。
      await a.store.edit('note', 'y', N('y'));
      await a.store.erase('note', 'y', 11);
      // 丸ごとの退避と、項目だけの退避。
      await a.db.stash.bulkAdd([
        { kind: 'note', id: 'x', value: N('x', { body: 'whole' }), whole: true, why: 'lost', at: 1 },
        { kind: 'note', id: 'x', value: { body: 'part' }, whole: false, why: 'replaced', at: 2 },
      ]);
      const [overX, overY] = await a.db.trash.toArray();
      const [whole, part] = await a.db.stash.toArray();
      if (overX === undefined || overY === undefined || whole === undefined || part === undefined) throw new Error('行が無い');
      const before = await rowsOf(a.db);
      const calls = pair.changed.mock.calls.length;
      const attempts: readonly (readonly [string, () => Promise<unknown>])[] = [
        ['items', () => a.store.restoreTrash(overX.n, 20)],
        ['stash', () => a.store.restoreTrash(overX.n, 20)],
        ['trash', () => a.store.restoreTrash(overX.n, 20)],
        ['items', () => a.store.restoreTrash(overY.n, 20)],
        ['trash', () => a.store.restoreTrash(overY.n, 20)],
        ['items', () => a.store.restoreStash(whole.n, 20)],
        ['stash', () => a.store.restoreStash(whole.n, 20)],
        ['items', () => a.store.restoreStash(part.n, 20)],
        ['stash', () => a.store.restoreStash(part.n, 20)],
      ];
      for (const [table, attempt] of attempts) {
        a.probe.failWrites = table;
        await expect(attempt(), table).rejects.toThrow(`${table} への書き込みを止めた`);
        expect(await rowsOf(a.db), table).toEqual(before);
      }
      a.probe.failWrites = null;
      expect(pair.changed).toHaveBeenCalledTimes(calls);
      // 止めていたものを外すと、戻せる。
      for (const restore of [() => a.store.restoreTrash(overX.n, 20), () => a.store.restoreTrash(overY.n, 20), () => a.store.restoreStash(whole.n, 20), () => a.store.restoreStash(part.n, 20)]) {
        expect(await restore()).toBe('done');
      }
      expect(pair.changed).toHaveBeenCalledTimes(calls + 4);
      expect(await aliveIn(a.db)).toEqual({ 'note/x': N('x', { body: 'part' }), 'note/y': N('y') });
    } finally {
      pair.close();
    }
  });
});

describe('同期の入れ物（端末）：退避から戻す', () => {
  it('丸ごとの退避（届いていた値が、ほかの端末の変更で書き換わった）を戻すと、その値に書き換えて、送る。書き換わる値は、退避に残る', async () => {
    const pair = newPair();
    const { a, b, remote } = pair;
    try {
      await a.store.edit('sight', 'x', SIGHT);
      await settleStore(a.store, remote);
      await drain(b.store, remote);
      await b.store.edit('sight', 'x', { ...SIGHT, level: 2 });
      await settleStore(b.store, remote);
      await drain(a.store, remote);
      const [row, ...rest] = await a.db.stash.toArray();
      if (row === undefined) throw new Error('退避が空');
      expect(rest).toEqual([]);
      expect(stripN(row)).toEqual({ kind: 'sight', id: 'x', value: SIGHT, whole: true, why: 'replaced', at: 5 });
      expect(await a.store.restoreStash(row.n, 20)).toBe('done');
      expect((await a.db.stash.toArray()).map(stripN)).toEqual([
        { kind: 'sight', id: 'x', value: { ...SIGHT, level: 2 }, whole: true, why: 'restored', at: 20 },
      ]);
      expect((await a.store.outgoing()).changes).toEqual([expect.objectContaining({ op: 'put', kind: 'sight', id: 'x', whole: true, fields: SIGHT })]);
      await settleStore(a.store, remote);
      await drain(b.store, remote);
      expect(stored(remote.server)).toEqual({ 'sight/x': SIGHT });
      expect(await aliveIn(b.db)).toEqual({ 'sight/x': SIGHT });
    } finally {
      pair.close();
    }
  });

  it('項目だけの退避は、今の値に、その項目を重ねる（ほかの項目の、あとの変更は、残る）。送るのも、その項目だけ', async () => {
    const pair = newPair();
    const { a, b, remote } = pair;
    try {
      await a.store.edit('note', 'x', N('x'));
      await settleStore(a.store, remote);
      await drain(b.store, remote);
      await b.store.edit('note', 'x', N('x', { title: 'theirs' }));
      await settleStore(b.store, remote);
      await drain(a.store, remote);
      await b.store.edit('note', 'x', N('x', { title: 'theirs', body: 'later' }));
      await settleStore(b.store, remote);
      await drain(a.store, remote);
      const [title, body] = await a.db.stash.toArray();
      if (title === undefined || body === undefined) throw new Error('退避が足りない');
      expect([stripN(title), stripN(body)]).toEqual([
        { kind: 'note', id: 'x', value: { title: 't' }, whole: false, why: 'replaced', at: 5 },
        { kind: 'note', id: 'x', value: { body: 'b' }, whole: false, why: 'replaced', at: 5 },
      ]);
      expect(await a.store.restoreStash(title.n, 20)).toBe('done');
      const now = N('x', { title: 't', body: 'later' });
      expect(await aliveIn(a.db)).toEqual({ 'note/x': now });
      // 書き換わる前の値は、丸ごと、退避に残る。もう1つの退避は、そのまま。
      expect((await a.db.stash.toArray()).map(stripN)).toEqual([
        stripN(body),
        { kind: 'note', id: 'x', value: N('x', { title: 'theirs', body: 'later' }), whole: true, why: 'restored', at: 20 },
      ]);
      expect((await a.store.outgoing()).changes).toEqual([expect.objectContaining({ op: 'put', whole: false, fields: { title: 't' } })]);
      await settleStore(a.store, remote);
      await drain(b.store, remote);
      expect(stored(remote.server)).toEqual({ 'note/x': now });
      expect(await aliveIn(b.db)).toEqual({ 'note/x': now });
    } finally {
      pair.close();
    }
  });

  it('項目だけの退避で、重ねる相手が無い・消してあるなら absent。重ねた値が形に合わなければ unreadable。どちらも、何も書かず、行は残る', async () => {
    const pair = newPair();
    const { a } = pair;
    try {
      await a.store.edit('note', 'x', N('x'));
      await a.store.erase('note', 'x', 10);
      await a.store.edit('range', 'r', { id: 'r', low: 0, high: 5 });
      await a.db.stash.bulkAdd([
        { kind: 'note', id: 'x', value: { title: 'gone' }, whole: false, why: 'replaced', at: 1 },
        { kind: 'note', id: 'none', value: { title: 'never' }, whole: false, why: 'replaced', at: 1 },
        { kind: 'range', id: 'r', value: { low: 9 }, whole: false, why: 'lost', at: 1 },
        { kind: 'note', id: 'x', value: {}, whole: true, why: 'lost', at: 1 },
      ]);
      const [deleted, none, range, empty] = await a.db.stash.toArray();
      if (deleted === undefined || none === undefined || range === undefined || empty === undefined) throw new Error('行が無い');
      const before = await rowsOf(a.db);
      const calls = pair.changed.mock.calls.length;
      expect(
        await writesOf(a, async () => {
          expect(await a.store.restoreStash(deleted.n, 20)).toBe('absent');
          expect(await a.store.restoreStash(none.n, 20)).toBe('absent');
          expect(await a.store.restoreStash(range.n, 20)).toBe('unreadable');
          // 丸ごとの、空の退避は、形に合わない。
          expect(await a.store.restoreStash(empty.n, 20)).toBe('unreadable');
        }),
      ).toEqual([]);
      expect(await rowsOf(a.db)).toEqual(before);
      expect(pair.changed).toHaveBeenCalledTimes(calls);
      // 重ねる相手が戻れば、戻せる。
      expect(await a.store.restoreTrash((await a.db.trash.toArray())[0]?.n ?? 0, 30)).toBe('done');
      expect(await a.store.restoreStash(deleted.n, 30)).toBe('done');
      expect(await aliveIn(a.db)).toMatchObject({ 'note/x': N('x', { title: 'gone' }) });
    } finally {
      pair.close();
    }
  });

  it('項目の無い、項目だけの退避（{}）は、重ねても変わらないので、行を消すだけ（何も書かず、changed も呼ばない）', async () => {
    const pair = newPair();
    const { a } = pair;
    try {
      await a.store.edit('note', 'x', N('x'));
      await a.db.stash.add({ kind: 'note', id: 'x', value: {}, whole: false, why: 'lost', at: 1 });
      const [row] = await a.db.stash.toArray();
      if (row === undefined) throw new Error('退避が空');
      const before = await rowsOf(a.db);
      const calls = pair.changed.mock.calls.length;
      expect(await writesOf(a, async () => expect(await a.store.restoreStash(row.n, 20)).toBe('done'))).toEqual(['stash']);
      expect(await rowsOf(a.db)).toEqual({ ...before, stash: [] });
      expect(pair.changed).toHaveBeenCalledTimes(calls);
    } finally {
      pair.close();
    }
  });
});

/** 戻す行を入れる表と、戻し方。 */
interface Source {
  readonly from: string;
  readonly table: 'trash' | 'stash';
  /** 端末の保存に、戻す行を1つ入れて、その番号を返す。 */
  readonly add: (db: LocalDb, kind: string, id: string, value: JsonObject) => Promise<number>;
  readonly restore: (store: DeviceStore, n: number, now: number) => Promise<Restored>;
}

const SOURCES: readonly Source[] = [
  {
    from: 'ごみ箱',
    table: 'trash',
    add: async (db, kind, id, value) => Number(await db.trash.add({ kind, id, value, why: 'here', at: 1 })),
    restore: (store, n, now) => store.restoreTrash(n, now),
  },
  {
    from: '丸ごとの退避',
    table: 'stash',
    add: async (db, kind, id, value) => Number(await db.stash.add({ kind, id, value, whole: true, why: 'lost', at: 1 })),
    restore: (store, n, now) => store.restoreStash(n, now),
  },
];

/** 合わせる種類（試験の種類 `tally`）の値。 */
const TALLY = (entries: number[], owner = 'me'): JsonObject => ({ pool: 'p', owner, entries });

describe('同期の入れ物（端末）：合わせる種類を、生きた1件の上に戻す', () => {
  it.each(SOURCES)('$from：戻す値が、今の値に、もう含まれている：done。1件は書かず、changed も呼ばない。行は消え、退避は増えない', async (source) => {
    const pair = newPair();
    const { a } = pair;
    try {
      await a.store.edit('tally', 'p', TALLY([1, 2]));
      const n = await source.add(a.db, 'tally', 'p', TALLY([1]));
      const before = await rowsOf(a.db);
      const calls = pair.changed.mock.calls.length;
      expect(await writesOf(a, async () => expect(await source.restore(a.store, n, 20)).toBe('done'))).toEqual([source.table]);
      expect(await rowsOf(a.db)).toEqual({ ...before, [source.table]: [] });
      expect(pair.changed).toHaveBeenCalledTimes(calls);
    } finally {
      pair.close();
    }
  });

  it.each(SOURCES)(
    '$from：戻す値が、今の値に無いものを持つ：合わせた値を書く。退避は増えない。サーバーは、受け取り（stale でない）、もう1台にも、合わせた値が届く',
    async (source) => {
      const pair = newPair();
      const { a, b, remote } = pair;
      try {
        await a.store.edit('tally', 'p', TALLY([1, 2]));
        await settleStore(a.store, remote);
        await drain(b.store, remote);
        const n = await source.add(a.db, 'tally', 'p', TALLY([1, 3]));
        const calls = pair.changed.mock.calls.length;
        expect(await writesOf(a, async () => expect(await source.restore(a.store, n, 20)).toBe('done'))).toEqual(['items', source.table]);
        expect(pair.changed).toHaveBeenCalledTimes(calls + 1);
        expect(await aliveIn(a.db)).toEqual({ 'tally/p': TALLY([1, 2, 3]) });
        // 今の値は、書いた値の中にあるので、退避に入れない。
        expect(await a.db.stash.count()).toBe(0);
        expect(await a.db.trash.count()).toBe(0);
        const { request, body } = await talk(a.store, remote);
        expect(request.changes).toEqual([expect.objectContaining({ op: 'put', kind: 'tally', id: 'p', whole: true, fields: TALLY([1, 2, 3]) })]);
        expect(body).toMatchObject({ status: 'ok', results: [{ kind: 'tally', id: 'p', outcome: 'applied' }] });
        expect(stored(remote.server)).toEqual({ 'tally/p': TALLY([1, 2, 3]) });
        expect(await a.store.unsent()).toBe(0);
        await drain(b.store, remote);
        expect(await aliveIn(b.db)).toEqual({ 'tally/p': TALLY([1, 2, 3]) });
        for (const db of [a.db, b.db]) {
          expect(await db.stash.count()).toBe(0);
          expect(await db.notices.count()).toBe(0);
        }
      } finally {
        pair.close();
      }
    },
  );

  it.each(SOURCES)(
    '$from：合わせられない（持ち主が違う）：戻す値を、そのまま書き、今の値は、退避（restored）に入る。サーバーは、先に届いた値を残す（conflict）。戻した値は、退避（lost）と知らせに残る',
    async (source) => {
      const pair = newPair();
      const { a, b, remote } = pair;
      const theirs = TALLY([9], 'you');
      try {
        await a.store.edit('tally', 'p', TALLY([1, 2]));
        await settleStore(a.store, remote);
        await drain(b.store, remote);
        const n = await source.add(a.db, 'tally', 'p', theirs);
        expect(await source.restore(a.store, n, 20)).toBe('done');
        expect(await aliveIn(a.db)).toEqual({ 'tally/p': theirs });
        const restored = { kind: 'tally', id: 'p', value: TALLY([1, 2]), whole: true, why: 'restored', at: 20 };
        expect((await a.db.stash.toArray()).map(stripN)).toEqual([restored]);
        // サーバーは、合わせられないので、先に届いた値を残す。端末は、サーバーの値に戻り、戻した値は、退避と知らせに入る（黙って消えない）。
        const { body } = await talk(a.store, remote);
        expect(body).toMatchObject({ status: 'ok', results: [{ kind: 'tally', id: 'p', outcome: 'conflict', lost: ['*'] }] });
        expect(stored(remote.server)).toEqual({ 'tally/p': TALLY([1, 2]) });
        expect(await aliveIn(a.db)).toEqual({ 'tally/p': TALLY([1, 2]) });
        expect((await a.db.stash.toArray()).map(stripN)).toEqual([restored, { kind: 'tally', id: 'p', value: theirs, whole: true, why: 'lost', at: 5 }]);
        expect((await a.db.notices.toArray()).map(stripN)).toEqual([{ kind: 'tally', id: 'p', what: 'conflict', at: 5 }]);
        expect(await a.store.unsent()).toBe(0);
        await drain(b.store, remote);
        expect(await aliveIn(b.db)).toEqual({ 'tally/p': TALLY([1, 2]) });
      } finally {
        pair.close();
      }
    },
  );

  it.each(SOURCES)('$from：消してある1件・無い1件へ戻すときは、合わせずに、戻す値を、そのまま書く（退避には、何も入らない）', async (source) => {
    const pair = newPair();
    const { a } = pair;
    try {
      await a.store.edit('tally', 'p', TALLY([1, 2]));
      await a.store.erase('tally', 'p', 10);
      const deleted = await source.add(a.db, 'tally', 'p', TALLY([3]));
      expect(await source.restore(a.store, deleted, 20)).toBe('done');
      expect(await aliveIn(a.db)).toEqual({ 'tally/p': TALLY([3]) });
      const none = await source.add(a.db, 'tally', 'q', { pool: 'q', owner: 'me', entries: [4] });
      expect(await source.restore(a.store, none, 20)).toBe('done');
      expect(await aliveIn(a.db)).toEqual({ 'tally/p': TALLY([3]), 'tally/q': { pool: 'q', owner: 'me', entries: [4] } });
      expect(await a.db.stash.count()).toBe(0);
    } finally {
      pair.close();
    }
  });

  // 合わせた値が、戻す1件の ID にならない（別の ID になる・形に合わない）種類。サーバーも、その値は、合わせない。
  const DRIFTING: SyncKinds = {
    ...KINDS,
    drift: { rule: 'merged', idOf: TEST_KINDS.tally.idOf, merge: (_existing, incoming) => ({ has: true, value: { ...incoming, pool: 'elsewhere' } }) },
    broken: { rule: 'merged', idOf: TEST_KINDS.tally.idOf, merge: () => ({ has: true, value: { broken: true } }) },
  };

  it.each(SOURCES.flatMap((source) => ['drift', 'broken'].map((kind) => ({ ...source, kind }))))(
    '$from：合わせた値が、別の ID になる・形に合わない（$kind）なら、合わせずに、戻す値を、そのまま書き、今の値は、退避に入る。サーバーは、ぶつかったと答える',
    async ({ kind, ...source }) => {
      const pair = newPair(DRIFTING);
      const { a, remote } = pair;
      try {
        await a.store.edit(kind, 'p', TALLY([1]));
        await settleStore(a.store, remote);
        const n = await source.add(a.db, kind, 'p', TALLY([2]));
        expect(await source.restore(a.store, n, 20)).toBe('done');
        expect(await aliveIn(a.db)).toEqual({ [`${kind}/p`]: TALLY([2]) });
        expect((await a.db.stash.toArray()).map(stripN)).toEqual([{ kind, id: 'p', value: TALLY([1]), whole: true, why: 'restored', at: 20 }]);
        const { body } = await talk(a.store, remote);
        expect(body).toMatchObject({ status: 'ok', results: [{ kind, id: 'p', outcome: 'conflict', lost: ['*'] }] });
        expect(stored(remote.server)).toEqual({ [`${kind}/p`]: TALLY([1]) });
      } finally {
        pair.close();
      }
    },
  );
});

describe('同期の入れ物（端末）：取り込み直せる種類で、取り込みと、手で入れた値が、混ざるとき', () => {
  const IMPORTED = { name: 'x', origin: 'imported', observedAt: 5, level: 5 };
  const ENTERED = { name: 'x', origin: 'entered', observedAt: 1, level: 1 };

  it.each(SOURCES)('$from：新しい取り込みの上に、手で入れた（見た時刻の古い）値を戻す：done。サーバーも、受ける', async (source) => {
    const pair = newPair();
    const { a, b, remote } = pair;
    try {
      await a.store.edit('sight', 'x', IMPORTED);
      await settleStore(a.store, remote);
      await drain(b.store, remote);
      const n = await source.add(a.db, 'sight', 'x', ENTERED);
      expect(await source.restore(a.store, n, 20)).toBe('done');
      expect(await aliveIn(a.db)).toEqual({ 'sight/x': ENTERED });
      expect((await a.db.stash.toArray()).map(stripN)).toEqual([{ kind: 'sight', id: 'x', value: IMPORTED, whole: true, why: 'restored', at: 20 }]);
      const { body } = await talk(a.store, remote);
      expect(body).toMatchObject({ status: 'ok', results: [{ kind: 'sight', id: 'x', outcome: 'applied' }] });
      expect(stored(remote.server)).toEqual({ 'sight/x': ENTERED });
      await drain(b.store, remote);
      expect(await aliveIn(b.db)).toEqual({ 'sight/x': ENTERED });
    } finally {
      pair.close();
    }
  });

  it.each(SOURCES)('$from：手で入れた（見た時刻の新しい）値の上に、古い取り込みを戻す：older。何も書かず、行は残る', async (source) => {
    const pair = newPair();
    const { a } = pair;
    try {
      await a.store.edit('sight', 'x', { ...ENTERED, observedAt: 5 });
      const n = await source.add(a.db, 'sight', 'x', { ...IMPORTED, observedAt: 1 });
      const before = await rowsOf(a.db);
      const calls = pair.changed.mock.calls.length;
      expect(await writesOf(a, async () => expect(await source.restore(a.store, n, 20)).toBe('older'))).toEqual([]);
      expect(await rowsOf(a.db)).toEqual(before);
      expect(pair.changed).toHaveBeenCalledTimes(calls);
    } finally {
      pair.close();
    }
  });
});

describe('同期の入れ物（端末）：ごみ箱・退避・知らせを、捨てる・片付ける', () => {
  /** 片付ける時刻。 */
  const T = 1_900_000_000_000;
  /** 期間を、ちょうど過ぎた時刻と、ちょうど期間の時刻。 */
  const EXPIRED = T - KEEPING.ms - 1;
  const EDGE = T - KEEPING.ms;

  /** 3つの表に、期間を過ぎた行（old）と、ちょうど期間の行（edge）を入れる。 */
  async function plant(db: LocalDb): Promise<void> {
    for (const [id, at] of [
      ['old', EXPIRED],
      ['edge', EDGE],
    ] as const) {
      await db.trash.add({ kind: 'note', id, value: N(id), why: 'here', at });
      await db.stash.add({ kind: 'note', id, value: N(id), whole: true, why: 'lost', at });
      await db.notices.add({ kind: 'note', id, what: 'conflict', at });
    }
  }

  /** 3つの表に残っている、入れた行（old・edge）。 */
  async function planted(db: LocalDb): Promise<Record<string, string[]>> {
    const ids = (rows: readonly { readonly id: string }[]): string[] => rows.flatMap((row) => (row.id === 'old' || row.id === 'edge' ? [row.id] : []));
    return { trash: ids(await db.trash.toArray()), stash: ids(await db.stash.toArray()), notices: ids(await db.notices.toArray()) };
  }

  const ALL = ['old', 'edge'];
  const EDGE_ONLY = ['edge'];

  it('残す期間は30日、行の数は、表ごとに5,000行', () => {
    expect(KEEPING).toEqual({ ms: 30 * DAY, rows: 5_000 });
  });

  it('discard：その表の、その番号の1行だけを、捨てる。無い番号は、何もしない（changed も呼ばない）', async () => {
    const pair = newPair();
    const { a } = pair;
    try {
      await plant(a.db);
      const rows = await rowsOf(a.db);
      const n = async (table: 'trash' | 'stash' | 'notices', id: string): Promise<number> =>
        (await a.db[table].toArray()).find((row) => row.id === id)?.n ?? -1;
      const calls = pair.changed.mock.calls.length;
      await a.store.discard('trash', await n('trash', 'old'));
      await a.store.discard('stash', await n('stash', 'edge'));
      await a.store.discard('notices', await n('notices', 'old'));
      expect(await planted(a.db)).toEqual({ trash: EDGE_ONLY, stash: ['old'], notices: EDGE_ONLY });
      const after = await rowsOf(a.db);
      expect(after.items).toEqual(rows.items);
      for (const table of ['trash', 'stash', 'notices'] as const) {
        expect(await writesOf(a, () => a.store.discard(table, 999))).toEqual([table]);
      }
      expect(await rowsOf(a.db)).toEqual(after);
      expect(pair.changed).toHaveBeenCalledTimes(calls);
    } finally {
      pair.close();
    }
  });


  /** 片付けを見る手：`prepare` のあとで、3つの表に、期間を過ぎた行と、ちょうど期間の行を入れてから、`act` を、時刻 T で行う。 */
  interface Trim {
    readonly name: string;
    readonly prepare: (pair: Pair) => Promise<void>;
    readonly act: (pair: Pair) => Promise<unknown>;
    /** `act` のあとに、残っている、入れた行。 */
    readonly left: Record<string, readonly string[]>;
  }

  /** 端末0が、手元の変更を送って、受け取る（答えを入れる時刻は、T）。 */
  async function receiveAt(pair: Pair): Promise<void> {
    const request = await pair.a.store.outgoing();
    await pair.a.store.incoming(request, answerOf(pair.remote, request), T);
  }

  /** 番号（`id` の行）。 */
  async function numberOf(table: { toArray: () => Promise<readonly { readonly n: number; readonly id: string }[]> }, id: string): Promise<number> {
    const row = (await table.toArray()).find((found) => found.id === id);
    if (row === undefined) throw new Error(`${id} の行が無い`);
    return row.n;
  }

  const TRIMS: readonly Trim[] = [
    {
      name: '手元で消す（ごみ箱に足す）',
      prepare: async ({ a }) => {
        await a.store.edit('note', 'x', N('x'));
      },
      act: ({ a }) => a.store.erase('note', 'x', T),
      left: { trash: EDGE_ONLY, stash: ALL, notices: ALL },
    },
    {
      name: '受け取る（先に変えられていた：退避と、知らせに足す）',
      prepare: async ({ a, b, remote }) => {
        await a.store.edit('note', 'x', N('x'));
        await settleStore(a.store, remote);
        await drain(b.store, remote);
        await b.store.edit('note', 'x', N('x', { title: 'theirs' }));
        await settleStore(b.store, remote);
        await a.store.edit('note', 'x', N('x', { title: 'mine' }));
      },
      act: receiveAt,
      left: { trash: ALL, stash: EDGE_ONLY, notices: EDGE_ONLY },
    },
    {
      name: '受け取る（ほかの端末で消された：ごみ箱に足す）',
      prepare: async ({ a, b, remote }) => {
        await a.store.edit('note', 'x', N('x'));
        await settleStore(a.store, remote);
        await drain(b.store, remote);
        await b.store.erase('note', 'x', 1);
        await settleStore(b.store, remote);
      },
      act: receiveAt,
      left: { trash: EDGE_ONLY, stash: ALL, notices: ALL },
    },
    {
      name: 'ごみ箱から戻す（書き換わる値を、退避に足す。ごみ箱は、行を消すだけ）',
      prepare: async ({ a }) => {
        await a.store.edit('note', 'x', N('x'));
        await a.store.erase('note', 'x', T);
        await a.store.edit('note', 'x', N('x', { title: 'now' }));
      },
      act: async ({ a }) => a.store.restoreTrash(await numberOf(a.db.trash, 'x'), T),
      left: { trash: ALL, stash: EDGE_ONLY, notices: ALL },
    },
    {
      name: '退避から戻す（書き換わる値を、退避に足す）',
      prepare: async ({ a }) => {
        await a.store.edit('note', 'x', N('x'));
        await a.db.stash.add({ kind: 'note', id: 'x', value: N('x', { title: 'kept' }), whole: true, why: 'lost', at: T });
      },
      act: async ({ a }) => a.store.restoreStash(await numberOf(a.db.stash, 'x'), T),
      left: { trash: ALL, stash: EDGE_ONLY, notices: ALL },
    },
    {
      name: 'ごみ箱から戻す（書き換わる値が無い：どこにも足さない）',
      prepare: async ({ a }) => {
        await a.store.edit('note', 'x', N('x'));
        await a.store.erase('note', 'x', T);
      },
      act: async ({ a }) => a.store.restoreTrash(await numberOf(a.db.trash, 'x'), T),
      left: { trash: ALL, stash: ALL, notices: ALL },
    },
    {
      name: 'tidy（3つの表を、どれも片付ける）',
      prepare: async () => {},
      act: ({ a }) => a.store.tidy(T),
      left: { trash: EDGE_ONLY, stash: EDGE_ONLY, notices: EDGE_ONLY },
    },
  ];

  it.each(TRIMS)(
    '$name：行を足した表だけ、期間を過ぎた行を消す（入れた時刻が、ちょうど期間の行は、残る）',
    async ({ prepare, act, left }) => {
      const pair = newPair();
      try {
        await prepare(pair);
        await plant(pair.a.db);
        expect(await planted(pair.a.db)).toEqual({ trash: ALL, stash: ALL, notices: ALL });
        await act(pair);
        expect(await planted(pair.a.db)).toEqual(left);
      } finally {
        pair.close();
      }
    },
  );

  it('tidy は、ごみ箱・退避・知らせのほか（1件・台帳）を変えず、changed も呼ばない', async () => {
    const pair = newPair();
    const { a, remote } = pair;
    try {
      await a.store.edit('note', 'x', N('x'));
      await settleStore(a.store, remote);
      await a.store.edit('note', 'y', N('y'));
      await plant(a.db);
      const before = await rowsOf(a.db);
      const calls = pair.changed.mock.calls.length;
      await a.store.tidy(T);
      const after = await rowsOf(a.db);
      expect({ ...after, trash: [], stash: [], notices: [] }).toEqual({ ...before, trash: [], stash: [], notices: [] });
      expect(pair.changed).toHaveBeenCalledTimes(calls);
      // 片付けるものが無ければ、何も書かない。
      expect(await writesOf(a, () => a.store.tidy(T))).toEqual([]);
      expect(await rowsOf(a.db)).toEqual(after);
    } finally {
      pair.close();
    }
  });

  /** ごみ箱に、`count` 行を、番号を1つ飛ばしで入れる（番号は 2・4・6…。いちばん大きい番号は、行の数の2倍）。 */
  async function fill(db: LocalDb, count: number, at: (index: number) => number): Promise<void> {
    await db.trash.bulkAdd(
      Array.from({ length: count }, (_, index) => ({ n: (index + 1) * 2, kind: 'note', id: `r${index}`, value: N(`r${index}`), why: 'here' as const, at: at(index) })),
    );
  }

  it('行の数が、上限を超えたら、入った順（番号）の古い方から、超えた分だけを消す（番号が飛んでいても、数で数える）', LONG, async () => {
    const pair = newPair();
    const { a } = pair;
    try {
      await fill(a.db, KEEPING.rows, () => T);
      // ちょうど上限なら、消さない。
      await a.store.tidy(T);
      expect(await a.db.trash.count()).toBe(KEEPING.rows);
      await a.store.edit('note', 'x', N('x'));
      await a.store.erase('note', 'x', T);
      expect(await a.db.trash.count()).toBe(KEEPING.rows);
      const keys = await a.db.trash.toCollection().primaryKeys();
      expect([keys[0], keys.at(-2), keys.at(-1)]).toEqual([4, KEEPING.rows * 2, KEEPING.rows * 2 + 1]);
    } finally {
      pair.close();
    }
  });

  it('期間を過ぎた行を消してから、数を数える（期間を過ぎた行で、数が収まれば、ほかは消さない）', LONG, async () => {
    const pair = newPair();
    const { a } = pair;
    try {
      // 古い方の2行だけ、期間を過ぎている。
      await fill(a.db, KEEPING.rows, (index) => (index < 2 ? EXPIRED : T));
      await a.store.edit('note', 'x', N('x'));
      await a.store.erase('note', 'x', T);
      expect(await a.db.trash.count()).toBe(KEEPING.rows - 1);
      expect((await a.db.trash.toCollection().primaryKeys())[0]).toBe(6);
    } finally {
      pair.close();
    }
  });
});

describe('同期の入れ物（端末）：大きすぎる変更は、送らない（outgoing）', () => {
  /** 変更1つが、上限（changeBytes）を越える1件（本文だけで、上限と同じ大きさ）。 */
  const BIG = N('big', { body: 'x'.repeat(SYNC_LIMITS.changeBytes) });

  it('上限を越える1件には、断られた印を付けて、知らせを1行足す（渡した時刻）。要求には、ほかの変更だけが載る（模型と、同じ）。直すと、送る', async () => {
    const device = newDevice();
    const remote = newRemote();
    try {
      await device.store.edit('note', 'a', N('a'));
      await device.store.edit('note', 'big', BIG);
      const out = modelOutgoing(TEST_KINDS, edit(TEST_KINDS, edit(TEST_KINDS, device.model, 'note', 'a', N('a')), 'note', 'big', BIG));
      expect(out.request.changes.map((change) => change.id)).toEqual(['a']);
      const writes = await writesOf(device, async () => {
        expect(await device.store.outgoing(true, 77)).toEqual(out.request);
      });
      expect([...new Set(writes)].sort()).toEqual(['items', 'ledger', 'notices']);
      expect(await held(device)).toEqual(expected(out.device));
      expect((await device.db.items.get(['note', 'big']))?.rejected).toBe('size');
      expect(await device.db.notices.toArray()).toEqual([{ n: 1, kind: 'note', id: 'big', what: 'rejected', at: 77 }]);

      // 往復しても、その1件は、送らない。知らせも、足さない。まだ届いていない数には、入ったまま。
      await device.store.incoming(out.request, answerOf(remote, out.request), 80);
      expect((await device.store.outgoing(true, 90)).changes).toEqual([]);
      expect(await device.db.notices.count()).toBe(1);
      expect(await device.store.unsent()).toBe(1);
      expect(Object.keys(stored(remote.server))).toEqual(['note/a']);

      // 本人が、小さく直すと、印が消えて、次の要求に載る。
      await device.store.edit('note', 'big', N('big', { body: 'small' }));
      expect((await device.store.outgoing(true, 91)).changes.map((change) => change.id)).toEqual(['big']);
      expect((await device.db.items.get(['note', 'big']))?.rejected).toBeNull();
      expect(await device.db.notices.count()).toBe(1);
    } finally {
      device.db.close();
    }
  });

  it('受け取るだけの要求（push が偽）を作るときは、見ない（印も、知らせも、付けない）', async () => {
    const device = newDevice();
    try {
      await device.store.edit('note', 'big', BIG);
      expect((await device.store.outgoing(false, 5)).changes).toEqual([]);
      expect((await device.db.items.get(['note', 'big']))?.rejected).toBeNull();
      expect(await device.db.notices.count()).toBe(0);
    } finally {
      device.db.close();
    }
  });

  it('書き込みの途中で止まったら、印も、知らせも、台帳も、変わらない（次に作るときに、また見る）', async () => {
    const device = newDevice();
    try {
      await device.store.edit('note', 'a', N('a'));
      await device.store.edit('note', 'big', BIG);
      const before = await held(device);
      for (const table of ['items', 'notices', 'ledger']) {
        device.probe.failWrites = table;
        await expect(device.store.outgoing(true, 5)).rejects.toThrow(`${table} への書き込みを止めた`);
        expect(await held(device), table).toEqual(before);
        expect(await device.db.ledger.count(), table).toBe(0);
      }
      device.probe.failWrites = null;
      expect((await device.store.outgoing(true, 6)).changes.map((change) => change.id)).toEqual(['a']);
      expect((await device.db.notices.toArray()).map((row) => row.at)).toEqual([6]);
    } finally {
      device.db.close();
    }
  });
});

describe('同期の入れ物（端末）：同期を選んだことの覚え（name・link・linkAs・unlinkHere・cutOff）', () => {
  it('何も無い保存：覚えは、無い（null）。読む・外す・断られた、では、何も書かず、保存の名前も、決めない', async () => {
    const device = newDevice();
    const named = vi.fn(() => 'device-0');
    const store = new DeviceStore(device.db, { kinds: TEST_KINDS, newName: named });
    try {
      const writes = await writesOf(device, async () => {
        expect(await store.link()).toBeNull();
        expect(await store.cutOff()).toBe(false);
        await store.unlinkHere();
        expect(await store.link()).toBeNull();
      });
      expect(writes).toEqual([]);
      expect(named).not.toHaveBeenCalled();
      expect([await device.db.ledger.count(), await device.db.link.count(), await device.db.state.count()]).toEqual([0, 0, 0]);
    } finally {
      device.db.close();
    }
  });

  it('name は、台帳が無ければ、名前を決めて、台帳を作ってから返す。そのあとは、同じ名前（要求の device と同じ。開き直しても）', async () => {
    const device = newDevice();
    let made = 0;
    const naming = (): DeviceStore => new DeviceStore(device.db, { kinds: TEST_KINDS, newName: () => `device-${made++}` });
    try {
      const store = naming();
      expect(await store.name()).toBe('device-0');
      expect((await device.db.ledger.toArray()).map((row) => row.meta)).toEqual([newDeviceMeta('device-0')]);
      expect(await writesOf(device, () => store.name())).toEqual([]);
      expect((await store.outgoing()).device).toBe('device-0');
      device.db.close();
      device.db = open(device.factory, device.probe);
      expect(await naming().name()).toBe('device-0');
      expect(made).toBe(1);
    } finally {
      device.db.close();
    }
  });

  it('先に、要求を作った保存でも、name は、その名前を返す（台帳を、作り直さない）', async () => {
    const device = newDevice();
    try {
      await device.store.edit('note', 'a', N('a'));
      const request = await device.store.outgoing();
      const before = await held(device);
      expect(await device.store.name()).toBe(request.device);
      expect(await held(device)).toEqual(before);
    } finally {
      device.db.close();
    }
  });

  it('linkAs は、つないだ先を覚えて、on にする。同じ先なら、外したあと・断られたあとも、on に戻す。別の先には、付け替えない（偽を返して、何も書かない）', async () => {
    const device = newDevice();
    const { store } = device;
    try {
      expect(await writesOf(device, async () => expect(await store.linkAs('account-1')).toBe(true))).toEqual(['link']);
      expect(await device.db.link.toArray()).toEqual([{ name: 'link', account: 'account-1', phase: 'on' }]);
      expect(await store.link()).toEqual({ account: 'account-1', phase: 'on' });
      expect(await store.linkAs('account-1')).toBe(true);
      for (const phase of ['on', 'off', 'cut'] as const) {
        if (phase === 'off') await store.unlinkHere();
        if (phase === 'cut') expect(await store.cutOff()).toBe(true);
        expect(await store.link(), phase).toEqual({ account: 'account-1', phase });
        expect(await writesOf(device, async () => expect(await store.linkAs('account-2'), phase).toBe(false)), phase).toEqual([]);
        expect(await store.link(), phase).toEqual({ account: 'account-1', phase });
        expect(await store.linkAs('account-1'), phase).toBe(true);
        expect(await store.link(), phase).toEqual({ account: 'account-1', phase: 'on' });
      }
      expect(await device.db.link.count()).toBe(1);
      // つないだ、と覚えるだけでは、保存の名前は、決めない（決めるのは、name と、要求を作るとき）。
      expect(await device.db.ledger.count()).toBe(0);
    } finally {
      device.db.close();
    }
  });

  it('linkAs は、前の回の待ちを消す（最後に済んだ時刻は、残す）。別の先で、断るときは、待ちも、消さない', async () => {
    const device = newDevice();
    const busy = { why: 'busy', until: 99 } as const;
    try {
      await device.store.settle({ syncedAt: 5, held: busy });
      expect(await device.store.linkAs('account-1')).toBe(true);
      expect(await device.store.state()).toEqual({ syncedAt: 5, held: null });
      await device.store.settle({ held: busy });
      expect(await device.store.linkAs('account-2')).toBe(false);
      expect(await device.store.state()).toEqual({ syncedAt: 5, held: busy });
    } finally {
      device.db.close();
    }
  });

  it('unlinkHere は、off にして、回す仕掛けの覚え（最後に済んだ時刻・待ち）を消す。つないだ先は、残す。1件・台帳・ごみ箱・退避・知らせは、変えない', async () => {
    const device = newDevice();
    const remote = newRemote();
    try {
      for (const id of ['a', 'b']) await device.store.edit('note', id, N(id));
      await drain(device.store, remote);
      await device.store.erase('note', 'a', 7);
      await device.store.edit('note', 'c', N('c'));
      await device.store.linkAs('account-1');
      await device.store.settle({ syncedAt: 5, held: { why: 'stalled', until: 99 } });
      const before = await held(device);
      expect([before.items.length, before.trash.length]).toEqual([3, 1]);
      expect((await writesOf(device, () => device.store.unlinkHere())).sort()).toEqual(['link', 'state']);
      expect(await device.store.link()).toEqual({ account: 'account-1', phase: 'off' });
      expect(await device.store.state()).toEqual({ syncedAt: null, held: null });
      expect(await device.db.state.count()).toBe(0);
      expect(await held(device)).toEqual(before);
      // もう一度呼んでも、同じ。
      await device.store.unlinkHere();
      expect(await device.store.link()).toEqual({ account: 'account-1', phase: 'off' });
    } finally {
      device.db.close();
    }
  });

  it('cutOff は、つないである（on）ときだけ、cut にして、真を返す。回す仕掛けの覚えは、消さない', async () => {
    const device = newDevice();
    try {
      await device.store.linkAs('account-1');
      await device.store.settle({ syncedAt: 5 });
      expect(await device.store.cutOff()).toBe(true);
      expect(await device.store.link()).toEqual({ account: 'account-1', phase: 'cut' });
      expect(await device.store.state()).toEqual({ syncedAt: 5, held: null });
      expect(await writesOf(device, async () => expect(await device.store.cutOff()).toBe(false))).toEqual([]);
      // 本人が外したあとは、外された、とは覚えない。
      await device.store.linkAs('account-1');
      await device.store.unlinkHere();
      expect(await device.store.cutOff()).toBe(false);
      expect(await device.store.link()).toEqual({ account: 'account-1', phase: 'off' });
    } finally {
      device.db.close();
    }
  });

  it('同じ保存を開いた、別の入れ物からも、読める。開き直しても、残る。2つの入れ物が、同時に、別の先を覚えようとしても、通るのは、片方だけ', async () => {
    const device = newDevice();
    const other = open(device.factory, device.probe);
    try {
      const second = new DeviceStore(other, { kinds: TEST_KINDS });
      const tried = await Promise.all([device.store.linkAs('account-1'), second.linkAs('account-2')]);
      expect(tried.filter((ok) => ok)).toHaveLength(1);
      const link = { account: tried[0] ? 'account-1' : 'account-2', phase: 'on' };
      expect(await device.store.link()).toEqual(link);
      expect(await second.link()).toEqual(link);
      expect(await second.cutOff()).toBe(true);
      expect(await device.store.link()).toEqual({ ...link, phase: 'cut' });
      reopen(device);
      expect(await device.store.link()).toEqual({ ...link, phase: 'cut' });
    } finally {
      other.close();
      device.db.close();
    }
  });
});

describe('端末の保存の版', () => {
  /**
   * 前の版の表の形（版 1：回す仕掛けの覚えの表が無い。版 2：その表を足した。版 3：ごみ箱・退避・知らせに、入れた時刻の索引を足した。
   * 版 4：同期を選んだことの覚えの表を足した）。どれも、ゲームの中のものの表の覚えの表が無い。
   */
  const OLD_STORES = {
    1: { items: '[kind+id], unsent, gone', ledger: 'name', trash: '++n, [kind+id]', stash: '++n, [kind+id]', notices: '++n' },
    2: { state: 'name' },
    3: { trash: '++n, [kind+id], at', stash: '++n, [kind+id], at', notices: '++n, at' },
    4: { link: 'name' },
  } as const;

  it.each([1, 2, 3, 4] as const)(
    '版 %i の形で作って、中身（1件・台帳・ごみ箱・退避・知らせ）を入れた保存を、今の LocalDb（版 5）で開き直しても、中身と前からある索引は、そのまま使えて、入れた時刻の索引も使える。同期を選んだことの覚えは、無いところから始まる',
    async (from) => {
      // 今の形で、中身を作る（送った1件・消した1件・まだ送っていない1件。台帳と、ごみ箱・退避・知らせがある）。
      const source = newDevice();
      const remote = newRemote();
      const tables = ['items', 'ledger', 'trash', 'stash', 'notices', ...(from >= 2 ? (['state'] as const) : [])] as const;
      const factory = new IDBFactory();
      let old: Dexie | null = null;
      let db: LocalDb | null = null;
      try {
        for (const id of ['a', 'b', 'c']) await source.store.edit('note', id, N(id));
        await drain(source.store, remote);
        await source.store.erase('note', 'b', 7);
        await source.store.edit('note', 'c', N('c', { body: 'changed' }));
        await source.store.edit('note', 'd', N('d'));
        await source.db.stash.add({ kind: 'note', id: 'c', value: { body: 'b' }, whole: false, why: 'replaced', at: 5 });
        await source.db.notices.add({ kind: 'note', id: 'c', what: 'conflict', at: 6 });
        if (from >= 2) await source.store.settle({ syncedAt: 3, held: null });
        const dump = Object.fromEntries(await Promise.all(tables.map(async (name) => [name, await source.db.table(name).toArray()] as const)));
        expect([dump.items, dump.ledger, dump.trash, dump.stash, dump.notices].map((rows) => rows?.length)).toEqual([4, 1, 1, 1, 1]);
        const before = await held(source);

        // 同じ中身を、前の版の形の保存に入れる。
        old = new Dexie('test', { indexedDB: factory, IDBKeyRange });
        old.version(1).stores(OLD_STORES[1]);
        if (from >= 2) old.version(2).stores(OLD_STORES[2]);
        if (from >= 3) old.version(3).stores(OLD_STORES[3]);
        if (from >= 4) old.version(4).stores(OLD_STORES[4]);
        for (const name of tables) await old.table(name).bulkAdd(dump[name] ?? []);
        expect(old.verno).toBe(from);
        old.close();

        // 今の LocalDb で、開き直す。
        db = new LocalDb('test', { indexedDB: factory, IDBKeyRange });
        await db.open();
        expect(db.verno).toBe(5);
        expect(db.backendDB().version).toBe(50);
        expect(db.tables.map((table) => table.name).sort()).toEqual(['catalog', 'items', 'ledger', 'link', 'notices', 'stash', 'state', 'trash']);
        // 索引は、保存の側（IndexedDB）にも、できている。
        const native = db.backendDB();
        const indexes = (name: string): string[] => [...native.transaction(name).objectStore(name).indexNames].sort();
        expect(indexes('items')).toEqual(['gone', 'unsent']);
        expect(indexes('trash')).toEqual(['[kind+id]', 'at']);
        expect(indexes('stash')).toEqual(['[kind+id]', 'at']);
        expect(indexes('notices')).toEqual(['at']);
        for (const name of tables) expect(await db.table(name).toArray()).toEqual(dump[name]);
        expect(await held({ db, name: source.name })).toEqual(before);
        // 前からある行も、入れた時刻の索引に載っている。前からある索引も、使える。
        expect(await db.trash.where('at').equals(7).primaryKeys()).toEqual(dump.trash?.map((row) => (row as { n: number }).n));
        expect(await db.stash.where('at').below(6).count()).toBe(1);
        expect(await db.notices.where('at').between(6, 7).count()).toBe(1);
        expect(await db.trash.where('[kind+id]').equals(['note', 'b']).count()).toBe(1);
        expect(await db.stash.where('[kind+id]').equals(['note', 'c']).count()).toBe(1);
        const store = new DeviceStore(db, { kinds: TEST_KINDS, newName: () => 'not-used' });
        // 1件の索引も、そのまま使える。送るものは、まだ送っていない2件（消した b と、書き換えた c）と、新しい d。
        expect(await store.unsent()).toBe(await source.store.unsent());
        expect(await store.outgoing()).toEqual(await source.store.outgoing());
        // 覚えの表は、版 1 からなら空で始まり、版 2 からなら、そのまま。どちらも、書ける。
        expect(await store.state()).toEqual(from >= 2 ? { syncedAt: 3, held: null } : { syncedAt: null, held: null });
        await store.settle({ syncedAt: 11, held: { why: 'busy', until: 12 } });
        expect(await store.state()).toEqual({ syncedAt: 11, held: { why: 'busy', until: 12 } });
        // 同期を選んだことの覚えは、どの版からでも、無い（まだ、つないでいない）ところから始まり、書ける。
        expect(await store.link()).toBeNull();
        expect(await store.linkAs('account-1')).toBe(true);
        expect(await store.link()).toEqual({ account: 'account-1', phase: 'on' });
        expect(await store.state()).toEqual({ syncedAt: 11, held: null });
        // ゲームの中のものの表の覚えも、無いところから始まる。
        expect(await db.catalog.count()).toBe(0);
        // 片付けも、入れた時刻の索引で、前からある行に効く（期間を過ぎたのは、退避の行だけ）。
        await store.tidy(6 + KEEPING.ms);
        expect([await db.trash.count(), await db.stash.count(), await db.notices.count()]).toEqual([1, 0, 1]);
        // 続きの往復も、ふつうに済む。
        expect((await drain(store, remote)).at(-1)).toBe(false);
        expect(await store.unsent()).toBe(0);
      } finally {
        old?.close();
        db?.close();
        source.db.close();
      }
    },
  );
});
