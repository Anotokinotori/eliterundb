import {
  costOf,
  edit as modelEdit,
  itemKey,
  newMemoryDevice,
  newMemoryServer,
  outgoing as modelOutgoing,
  readRequest,
  serve,
  type JsonObject,
  type MemoryServer,
  type SyncQuota,
  type SyncRequest,
} from '@eliterundb/sync';
import { ROOMY, TEST_KINDS, alive, newWorld, random, remove, settleAll, stored, write, type Note } from '@eliterundb/sync/testing';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LEDGER, LocalDb } from '../store/db.ts';
import { DeviceStore } from '../store/sync-store.ts';
import {
  RUNNER_TIMING,
  SyncRunner,
  channelBell,
  systemClock,
  webLocksHold,
  type Bell,
  type Clock,
  type Hold,
  type Reply,
  type SyncStatus,
  type Transport,
} from './runner.ts';

// 同期を回す仕掛け（DK-0058）の試験。
// 時計・タブを1つにする仕掛け（Web Locks）・タブのあいだの知らせ（BroadcastChannel）は、にせものを渡す。本物の待ちは、使わない。
// 通信は、模型のサーバー（`@eliterundb/sync` の `serve`）につなぐ。端末の保存は、本物の入れ物（`DeviceStore`）を、
// IndexedDB の作り物（fake-indexeddb）に載せる。数字は、`RUNNER_TIMING` から読む。

const T = RUNNER_TIMING;
const START = 1_800_000_000_000;

const N = (id: string, over: Partial<Note> = {}): Note => ({ id, title: 't', body: 'b', tags: [], ...over });

/** ほかの仕事（IndexedDB の作り物の手順・タブのあいだの知らせ）に、1回、順番を回す。 */
const tick = async (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

// ---- にせの時計 ----

interface Task {
  readonly at: number;
  readonly order: number;
  readonly run: () => void;
  live: boolean;
}

/** にせの時計。時刻を進めるのは、`Rig.advance` だけ。 */
class FakeClock implements Clock {
  #now: number;
  #order = 0;
  #tasks: Task[] = [];

  constructor(now: number) {
    this.#now = now;
  }

  now(): number {
    return this.#now;
  }

  after(ms: number, run: () => void): () => void {
    const task: Task = { at: this.#now + ms, order: this.#order++, run, live: true };
    this.#tasks.push(task);
    return () => {
      task.live = false;
    };
  }

  /** 取り消していない予定の、時刻。 */
  planned(): number[] {
    return this.#tasks
      .filter((task) => task.live)
      .map((task) => task.at)
      .sort((a, b) => a - b);
  }

  /** `until` までに期限の来る、いちばん早い予定を、取り出す。 */
  due(until: number): Task | undefined {
    this.#tasks = this.#tasks.filter((task) => task.live);
    let next: Task | undefined;
    for (const task of this.#tasks) {
      if (task.at > until) continue;
      if (next === undefined || task.at < next.at || (task.at === next.at && task.order < next.order)) next = task;
    }
    if (next !== undefined) next.live = false;
    return next;
  }

  set(now: number): void {
    this.#now = now;
  }
}

// ---- にせの Web Locks ----

interface Ask {
  readonly work: () => Promise<void>;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
  forget: () => void;
}

/**
 * 同じ保存を開いているタブどうしで、分け合う順番（Web Locks と同じ動き）。
 * - 待つ形：先に取った1つだけが走り、終わったら次へ。`signal` が切られたら、待つのをやめて、失敗で終わる。
 * - 取り上げる形：待たずに持つ。今の持ち主の約束は、失敗で終わる（その仕事は、走り続ける）。待っていた分は、待ったまま。
 */
class FakeLocks {
  #holder: Ask | null = null;
  readonly #queue: Ask[] = [];
  /** 取り上げる形で、求めた数。 */
  takes = 0;
  /** 持ち主から、取り上げた数。 */
  stolen = 0;

  get waiting(): number {
    return this.#queue.length;
  }

  get holding(): boolean {
    return this.#holder !== null;
  }

  readonly hold: Hold = async (work, signal, take) =>
    new Promise<void>((resolve, reject) => {
      const ask: Ask = { work, resolve, reject, forget: () => {} };
      if (take) {
        this.takes += 1;
        if (this.#holder !== null) {
          this.stolen += 1;
          this.#holder.reject(new DOMException('取り上げられた', 'AbortError'));
        }
        this.#grant(ask);
        return;
      }
      if (signal.aborted) {
        reject(new DOMException('やめた', 'AbortError'));
        return;
      }
      const quit = (): void => {
        const at = this.#queue.indexOf(ask);
        if (at < 0) return;
        this.#queue.splice(at, 1);
        reject(new DOMException('やめた', 'AbortError'));
      };
      signal.addEventListener('abort', quit);
      ask.forget = () => {
        signal.removeEventListener('abort', quit);
      };
      this.#queue.push(ask);
      this.#next();
    });

  #next(): void {
    if (this.#holder !== null) return;
    const ask = this.#queue.shift();
    if (ask !== undefined) this.#grant(ask);
  }

  #grant(ask: Ask): void {
    ask.forget();
    this.#holder = ask;
    // Web Locks と同じに、持たせてから、あとで走らせる。
    queueMicrotask(() => {
      void ask.work().then(
        () => {
          ask.resolve();
          this.#release(ask);
        },
        (error: unknown) => {
          ask.reject(error);
          this.#release(ask);
        },
      );
    });
  }

  #release(ask: Ask): void {
    if (this.#holder !== ask) return;
    this.#holder = null;
    this.#next();
  }
}

// ---- にせの BroadcastChannel ----

/** 同じ集まりの、ほかの仕掛けにだけ届く知らせ（自分には届かない。届くのは、あとで）。 */
class FakeHall {
  readonly #ears = new Set<{ readonly bell: Bell; readonly heard: () => void }>();
  rings = 0;
  /** まだ届いていない知らせの数。 */
  flying = 0;

  /** 聞いている数。 */
  get listening(): number {
    return this.#ears.size;
  }

  bell(): Bell {
    const bell: Bell = {
      ring: () => {
        this.rings += 1;
        for (const ear of this.#ears) {
          if (ear.bell === bell) continue;
          this.flying += 1;
          setImmediate(() => {
            this.flying -= 1;
            if (this.#ears.has(ear)) ear.heard();
          });
        }
      },
      listen: (heard) => {
        const ear = { bell, heard };
        this.#ears.add(ear);
        return () => {
          this.#ears.delete(ear);
        };
      },
    };
    return bell;
  }
}

// ---- 通信（模型のサーバー） ----

interface Call {
  readonly from: string;
  readonly request: SyncRequest;
  readonly signal: AbortSignal;
  readonly at: number;
}

type Answerer = (request: SyncRequest, signal: AbortSignal) => Reply | Promise<Reply>;

/** 止めておいた答え。`open` で、返す。 */
interface Stall {
  signal: AbortSignal | null;
  readonly open: () => void;
}

class Net {
  server: MemoryServer = newMemoryServer('e0');
  quota: SyncQuota = ROOMY;
  pullBytes: number | undefined = undefined;
  /** 呼ばれた要求（全部）。 */
  readonly calls: Call[] = [];
  /** 次の答えの差し替え（1回ずつ、前から使う）。 */
  readonly next: Answerer[] = [];
  /** 答えの差し替え（ずっと）。 */
  always: Answerer | null = null;
  /** 送り（保存の名前と番号）ごとの、サーバーに入った回数。 */
  readonly applied = new Map<string, number>();
  /** 試験の道具が見つけた誤り（仕掛けは、通信の例外を、届かなかったとして扱うので、ここに残す）。 */
  readonly problems: string[] = [];
  readonly #clock: FakeClock;

  constructor(clock: FakeClock) {
    this.#clock = clock;
  }

  /** 模型のサーバーに、要求を渡す（通信に載せたのと同じに、文字にしてから読む）。 */
  serve(request: SyncRequest): Reply {
    const read = readRequest(JSON.parse(JSON.stringify(request)));
    if (read === null) {
      this.problems.push(`形に合わない要求：${JSON.stringify(request)}`);
      throw new Error('形に合わない要求');
    }
    const before = this.server;
    const served = serve(TEST_KINDS, before, read, this.#clock.now(), this.quota, this.pullBytes);
    this.server = served.server;
    // 送りを受けると、サーバーの台帳が替わる（送り直し・受け取るだけの要求では、替わらない）。
    if (read.batch > 0 && served.server.meta !== before.meta) {
      const key = `${read.device}#${read.batch}`;
      this.applied.set(key, (this.applied.get(key) ?? 0) + 1);
    }
    return { type: 'answer', body: JSON.parse(JSON.stringify(served.response)) };
  }

  /** このあとの要求のうち、通信が、すぐに（同期で）投げる数。 */
  throwNow = 0;

  transport(from: string): Transport {
    const send = async (request: SyncRequest, signal: AbortSignal): Promise<Reply> => {
      const answerer = this.next.shift() ?? this.always;
      return answerer === null ? this.serve(request) : answerer(request, signal);
    };
    return (request, signal) => {
      this.calls.push({ from, request, signal, at: this.#clock.now() });
      if (this.throwNow > 0) {
        this.throwNow -= 1;
        throw new Error('すぐに投げた');
      }
      return send(request, signal);
    };
  }

  /** 次の要求を、サーバーには渡して、答えを止めておく。 */
  stall(): Stall {
    let open = (): void => {};
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    const stall: Stall = {
      signal: null,
      open: () => {
        open();
      },
    };
    this.next.push(async (request, signal) => {
      stall.signal = signal;
      const reply = this.serve(request);
      await opened;
      return reply;
    });
    return stall;
  }

  from(tab: Tab): Call[] {
    return this.calls.filter((call) => call.from === tab.name);
  }
}

/** 形に合わない本文の答え。 */
const unreadable: Answerer = () => ({ type: 'answer', body: { status: 'nope' } });
/** 届かなかった。 */
const offline: Answerer = () => ({ type: 'offline' });
/** いつまでも答えない（`signal` を切られても、終わらない通信）。 */
const hang: Answerer = async () => new Promise<Reply>(() => {});

// ---- 端末（保存と、タブ） ----

/** 端末の保存1つ（タブが、いくつ開いても、同じ中身）。 */
interface Storage {
  readonly name: string;
  readonly factory: InstanceType<typeof IDBFactory>;
  readonly locks: FakeLocks;
  readonly hall: FakeHall;
}

interface TabOptions {
  readonly shown?: boolean;
  readonly random?: () => number;
  readonly hold?: Hold;
  /** 真なら、`visible` を渡さない（仕掛けが、`document.visibilityState` で見る）。 */
  readonly byDocument?: boolean;
}

/** タブ1つ：保存を開いて、入れ物と、回す仕掛けを持つ。入れ物の `changed` は、仕掛けの `poke` につなぐ。 */
class Tab {
  readonly name: string;
  shown: boolean;
  readonly db: LocalDb;
  readonly store: DeviceStore;
  readonly runner: SyncRunner;
  readonly statuses: SyncStatus[] = [];
  /** 入れ物の読み書きの前に、1回ずつ呼ぶもの（失敗させる・止めておく）。 */
  readonly before: { outgoing: (() => Promise<void>)[]; incoming: (() => Promise<void>)[] } = { outgoing: [], incoming: [] };
  /** 仕掛けが、入れ物に渡した `push`（渡さなかったら、undefined）。 */
  readonly pushes: (boolean | undefined)[] = [];
  /** 仕掛けが、答えを入れ物に渡した数と、入れ物が書き終えた数。 */
  incomings = 0;
  received = 0;
  /** 起きたことの順（入れ物が書き終えた、など）。 */
  readonly events: string[];

  constructor(name: string, rig: Rig, storage: Storage, options: TabOptions) {
    this.name = name;
    this.events = rig.events;
    this.shown = options.shown ?? true;
    this.db = rig.open(storage);
    this.store = new DeviceStore(this.db, {
      kinds: TEST_KINDS,
      newName: () => storage.name,
      changed: () => {
        this.runner.poke();
      },
    });
    const store = this.store;
    this.runner = new SyncRunner({
      store: {
        outgoing: async (push) => {
          this.pushes.push(push);
          await this.before.outgoing.shift()?.();
          return rig.track(store.outgoing(push));
        },
        incoming: async (request, body, now) => {
          this.incomings += 1;
          await this.before.incoming.shift()?.();
          const received = await rig.track(store.incoming(request, body, now));
          this.received += 1;
          this.events.push(`${this.name}: 書き終えた`);
          return received;
        },
      },
      transport: rig.net.transport(name),
      hold: options.hold ?? storage.locks.hold,
      bell: storage.hall.bell(),
      clock: rig.clock,
      random: options.random ?? (() => 0.5),
      ...(options.byDocument === true ? {} : { visible: () => this.shown }),
    });
    this.runner.subscribe((status) => {
      this.statuses.push(status);
    });
  }

  status(): SyncStatus {
    return this.runner.status();
  }

  /** 待っている、やり直しの時刻までの時間。 */
  wait(clock: FakeClock): number {
    const status = this.status();
    if (status.state !== 'retrying') throw new Error(`やり直しを待っていない：${JSON.stringify(status)}`);
    return status.at - clock.now();
  }

  /** 生きている1件（名前 → 中身）。 */
  async alive(): Promise<Record<string, JsonObject>> {
    const out: Record<string, JsonObject> = {};
    for (const row of await this.db.items.toArray()) {
      if (row.value !== null) out[itemKey(row.kind, row.id)] = row.value;
    }
    return out;
  }

  async meta(): Promise<{ batch: number; pending: number | null; full: boolean; cursor: number } | null> {
    const row = await this.db.ledger.get(LEDGER);
    if (row === undefined) return null;
    return { batch: row.meta.batch, pending: row.meta.pending?.batch ?? null, full: row.meta.full, cursor: row.meta.cursor };
  }
}

/** 試験の台：にせの時計・模型のサーバー・保存とタブ。 */
class Rig {
  readonly clock = new FakeClock(START);
  readonly net = new Net(this.clock);
  readonly tabs: Tab[] = [];
  readonly events: string[] = [];
  readonly #dbs: LocalDb[] = [];
  readonly #halls: FakeHall[] = [];
  /** 入れ物の読み書きの、済んでいない数。 */
  #busy = 0;

  storage(name = 'device-0'): Storage {
    const storage: Storage = { name, factory: new IDBFactory(), locks: new FakeLocks(), hall: new FakeHall() };
    this.#halls.push(storage.hall);
    return storage;
  }

  open(storage: Storage): LocalDb {
    const db = new LocalDb('test', { indexedDB: storage.factory, IDBKeyRange });
    this.#dbs.push(db);
    return db;
  }

  tab(storage: Storage, options: TabOptions = {}): Tab {
    const tab = new Tab(`tab-${this.tabs.length}`, this, storage, options);
    this.tabs.push(tab);
    return tab;
  }

  async track<R>(work: Promise<R>): Promise<R> {
    this.#busy += 1;
    try {
      return await work;
    } finally {
      this.#busy -= 1;
    }
  }

  /** 入れ物の読み書きと、知らせが、済むまで回す（止めておいた答えは、待たない）。 */
  async settle(): Promise<void> {
    let quiet = 0;
    for (let spins = 0; quiet < 3; spins++) {
      if (spins > 2_000_000) throw new Error('落ち着かない');
      await tick();
      quiet = this.#busy > 0 || this.#halls.some((hall) => hall.flying > 0) ? 0 : quiet + 1;
    }
  }

  /** 時刻を `ms` だけ進める。期限の来た予定を、順に走らせる（走らせるたびに、落ち着くまで回す）。 */
  async advance(ms = 0): Promise<void> {
    const end = this.clock.now() + ms;
    for (;;) {
      await this.settle();
      const task = this.clock.due(end);
      if (task === undefined) break;
      this.clock.set(Math.max(this.clock.now(), task.at));
      task.run();
    }
    this.clock.set(end);
  }

  async close(): Promise<void> {
    for (const tab of this.tabs) void tab.runner.stop();
    await this.settle();
    for (const db of this.#dbs) db.close();
  }
}

async function scene(run: (rig: Rig) => Promise<void>): Promise<void> {
  const rig = new Rig();
  try {
    await run(rig);
    expect(rig.net.problems).toEqual([]);
  } finally {
    await rig.close();
  }
}

/** ほかの端末（模型）が、サーバーに入れておく。 */
function seed(net: Net, notes: readonly Note[]): void {
  let device = newMemoryDevice('seed');
  for (const note of notes) device = modelEdit(TEST_KINDS, device, 'note', note.id, note);
  net.serve(modelOutgoing(TEST_KINDS, device).request);
}

/** 手元で行った操作（模型に、同じ操作を流して、結果を見比べる）。 */
type Op = { readonly op: 'edit'; readonly id: string; readonly value: Note } | { readonly op: 'erase'; readonly id: string };

/** 同じ操作を、模型の端末1台に流して、落ち着くまでやりとりした結果。 */
function modelOf(ops: readonly Op[]): { readonly server: Record<string, JsonObject>; readonly device: Record<string, JsonObject> } {
  const world = newWorld(1);
  for (const op of ops) {
    if (op.op === 'edit') write(world, 0, 'note', op.value, op.id);
    else remove(world, 0, 'note', op.id);
  }
  settleAll(world);
  return { server: stored(world.server), device: alive(world.devices[0] as never) };
}

/** 送りは、どれも、サーバーに1回だけ入った。番号は、1 から、とびなく並ぶ。 */
function expectOnce(net: Net, device = 'device-0'): void {
  const mine = [...net.applied].filter(([key]) => key.startsWith(`${device}#`));
  expect(mine.filter(([, count]) => count !== 1)).toEqual([]);
  expect(mine.map(([key]) => Number(key.slice(device.length + 1))).sort((a, b) => a - b)).toEqual(mine.map((_, index) => index + 1));
}

const ready = (syncedAt: number | null): SyncStatus => ({ state: 'ready', syncedAt });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('同期を回す仕掛け：1つのタブ', () => {
  it('1. start で、すぐ1回りする（送るものが無くても、1往復）。様子は standby → ready → syncing → ready', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      expect(tab.status()).toEqual({ state: 'stopped' });
      tab.runner.start();
      expect(tab.status()).toEqual({ state: 'standby' });
      await rig.advance(0);
      expect(rig.net.calls.map((call) => call.request)).toMatchObject([{ device: 'device-0', batch: 0, changes: [] }]);
      expect(tab.statuses).toEqual([{ state: 'standby' }, ready(null), { state: 'syncing' }, ready(START)]);
      // もう始めていたら、何もしない。時計では、定期に回さない。
      tab.runner.start();
      await rig.advance(T.wakeGapMs * 3);
      expect(rig.net.calls).toHaveLength(1);
      expect(tab.statuses).toHaveLength(4);
      expect(rig.clock.planned()).toEqual([]);
    }));

  it('2. 手元で書くと、pokeDelayMs のあとに送る。続けて書いても、延びず、1回りにまとまる', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      tab.runner.start();
      await rig.advance(0);
      const wroteAt = rig.clock.now();
      await tab.store.edit('note', 'a', N('a'));
      await rig.advance(T.pokeDelayMs / 2);
      await tab.store.edit('note', 'b', N('b'));
      await rig.advance(T.pokeDelayMs / 2 - 1);
      expect(rig.net.calls).toHaveLength(1);
      expect(await tab.store.unsent()).toBe(2);
      await rig.advance(1);
      expect(rig.net.calls).toHaveLength(2);
      expect(rig.net.calls[1]).toMatchObject({ at: wroteAt + T.pokeDelayMs, request: { batch: 1 } });
      expect(rig.net.calls[1]?.request.changes.map((change) => change.id)).toEqual(['a', 'b']);
      expect(await tab.store.unsent()).toBe(0);
      expect(stored(rig.net.server)).toEqual({ 'note/a': N('a'), 'note/b': N('b') });
      expect(tab.status()).toEqual(ready(wroteAt + T.pokeDelayMs));
      // 送るものが無くなったら、要求を出さない。
      await rig.advance(T.wakeGapMs * 3);
      expect(rig.net.calls).toHaveLength(2);
      expectOnce(rig.net);
    }));

  it('3. 1回の送りに入りきらない数を書くと、きっかけ1つで、全部届くまで往復する', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      tab.runner.start();
      await rig.advance(0);
      for (let index = 0; index < 60; index++) {
        const id = `n${String(index).padStart(2, '0')}`;
        await tab.store.edit('note', id, N(id));
      }
      expect(rig.clock.planned()).toHaveLength(1);
      await rig.advance(T.pokeDelayMs);
      expect(rig.net.calls.slice(1).map((call) => [call.request.batch, call.request.changes.length])).toEqual([
        [1, 25],
        [2, 25],
        [3, 10],
      ]);
      expect(await tab.store.unsent()).toBe(0);
      expect(Object.keys(stored(rig.net.server))).toHaveLength(60);
      // 1回りの中で、様子は、1回だけ syncing になる（同じ様子は、知らせない）。
      expect(tab.statuses.slice(4)).toEqual([{ state: 'syncing' }, ready(START + T.pokeDelayMs)]);
      expectOnce(rig.net);
    }));

  it('4. 受け取る続きがあるあいだ、1回りの中で、受け取り終わるまで往復する', () =>
    scene(async (rig) => {
      const notes = ['a', 'b', 'c', 'd', 'e'].map((id) => N(id));
      seed(rig.net, notes);
      rig.net.pullBytes = 150;
      const tab = rig.tab(rig.storage());
      tab.runner.start();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(5);
      expect(rig.net.calls.map((call) => call.request.cursor)).toEqual([0, 1, 2, 3, 4]);
      expect(await tab.alive()).toEqual(Object.fromEntries(notes.map((note) => [`note/${note.id}`, note])));
      expect(tab.statuses).toEqual([{ state: 'standby' }, ready(null), { state: 'syncing' }, ready(START)]);
      // 上限の答えが無いあいだは、どの往復でも、送りを作る形で、入れ物を呼ぶ。
      expect(tab.pushes).toEqual([true, true, true, true, true, true]);
    }));

  it('5. 2台：片方で書いたものが、もう片方の wake で届く。wake は、前の1回りの終わりから wakeGapMs 経つまで、要求を出さない', () =>
    scene(async (rig) => {
      const a = rig.tab(rig.storage('device-a'));
      const b = rig.tab(rig.storage('device-b'));
      a.runner.start();
      b.runner.start();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(2);
      await a.store.edit('note', 'x', N('x'));
      await rig.advance(T.pokeDelayMs);
      expect(rig.net.from(a)).toHaveLength(2);
      b.runner.wake();
      await rig.advance(T.wakeGapMs - T.pokeDelayMs - 1);
      b.runner.wake();
      await rig.advance(0);
      expect(rig.net.from(b)).toHaveLength(1);
      expect(await b.alive()).toEqual({});
      await rig.advance(1);
      b.runner.wake();
      await rig.advance(0);
      expect(rig.net.from(b)).toHaveLength(2);
      expect(await b.alive()).toEqual({ 'note/x': N('x') });
      expect(b.status()).toEqual(ready(START + T.wakeGapMs));
      // 今、済んだばかり。続けて wake しても、要求を出さない。
      b.runner.wake();
      await rig.advance(T.wakeGapMs - 1);
      b.runner.wake();
      await rig.advance(0);
      expect(rig.net.from(b)).toHaveLength(2);
    }));

  it('6. 届かなかった：retrying（offline）。待ちは 2 倍ずつ、retryMaxMs まで。待つあいだの poke は出さず、wake はすぐ試す。成功したら、最初から', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      rig.net.always = offline;
      tab.runner.start();
      await rig.advance(0);
      expect(tab.status()).toEqual({ state: 'retrying', why: 'offline', at: START + T.retryFirstMs });
      const waits: number[] = [];
      for (let attempt = 0; attempt < 8; attempt++) {
        const wait = tab.wait(rig.clock);
        waits.push(wait);
        const calls = rig.net.calls.length;
        await rig.advance(wait - 1);
        expect(rig.net.calls).toHaveLength(calls);
        await rig.advance(1);
        expect(rig.net.calls).toHaveLength(calls + 1);
        expect(tab.status()).toMatchObject({ state: 'retrying', why: 'offline' });
      }
      expect(waits).toEqual([1, 2, 4, 8, 16, 32, 64, 128].map((times) => Math.min(T.retryFirstMs * times, T.retryMaxMs)));
      // 通信が、例外を投げた（すぐに投げる・あとで投げる）ときも、届かなかったとして、待ちを伸ばす。
      rig.net.always = () => {
        throw new Error('つながらない');
      };
      await rig.advance(tab.wait(rig.clock));
      expect(tab.status()).toEqual({ state: 'retrying', why: 'offline', at: rig.clock.now() + T.retryMaxMs });
      rig.net.always = async () => {
        await tick();
        throw new Error('つながらない');
      };
      await rig.advance(tab.wait(rig.clock));
      expect(tab.status()).toEqual({ state: 'retrying', why: 'offline', at: rig.clock.now() + T.retryMaxMs });
      // 待っているあいだに書いても、要求を出さない。wake は、すぐに試す。
      const calls = rig.net.calls.length;
      await tab.store.edit('note', 'a', N('a'));
      await rig.advance(tab.wait(rig.clock) - 1);
      expect(rig.net.calls).toHaveLength(calls);
      rig.net.always = null;
      tab.runner.wake();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(calls + 1);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
      expect(rig.clock.planned()).toEqual([]);
      // 成功したあとの失敗は、最初の待ちから。
      rig.net.next.push(offline);
      await tab.store.edit('note', 'b', N('b'));
      await rig.advance(T.pokeDelayMs);
      expect(tab.status()).toEqual({ state: 'retrying', why: 'offline', at: rig.clock.now() + T.retryFirstMs });
      await rig.advance(T.retryFirstMs);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
      expect(stored(rig.net.server)).toEqual({ 'note/a': N('a'), 'note/b': N('b') });
      expectOnce(rig.net);
    }));

  it.each([
    [0, 1 - T.retryJitter],
    [0.5, 1],
    [0.999_999, 1 + T.retryJitter],
  ])('6. やり直しの待ちは、random で、前後 retryJitter の割合だけ、ずれる（random = %s）', (value, factor) =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage(), { random: () => value });
      rig.net.always = offline;
      tab.runner.start();
      await rig.advance(0);
      const waits: number[] = [];
      for (let attempt = 0; attempt < 8; attempt++) {
        waits.push(tab.wait(rig.clock));
        await rig.advance(tab.wait(rig.clock));
      }
      expect(waits).toEqual(
        [1, 2, 4, 8, 16, 32, 64, 128].map((times) => Math.round(Math.min(T.retryFirstMs * times, T.retryMaxMs) * factor)),
      );
    }));

  it('7. busy：retrying（busy）。待ちは、サーバーの言った時間（busyMinMs〜busyMaxMs）か、busyWaitMs。待つあいだは、poke でも wake でも、出さない', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      const hints: [number | null, number][] = [
        [null, T.busyWaitMs],
        [1_000, T.busyMinMs],
        [2 * T.busyMinMs, 2 * T.busyMinMs],
        [10 * T.busyMaxMs, T.busyMaxMs],
      ];
      for (const [hint] of hints) rig.net.next.push(() => ({ type: 'busy', retryAfterMs: hint }));
      tab.runner.start();
      await rig.advance(0);
      for (const [index, [, wait]] of hints.entries()) {
        expect(tab.status()).toEqual({ state: 'retrying', why: 'busy', at: rig.clock.now() + wait });
        const calls = rig.net.calls.length;
        await tab.store.edit('note', `n${index}`, N(`n${index}`));
        tab.runner.wake();
        tab.runner.poke();
        await rig.advance(wait - 1);
        tab.runner.wake();
        await rig.advance(0);
        expect(rig.net.calls).toHaveLength(calls);
        await rig.advance(1);
        expect(rig.net.calls.length).toBeGreaterThan(calls);
      }
      expect(tab.status()).toEqual(ready(rig.clock.now()));
      expect(await tab.store.unsent()).toBe(0);
    }));

  it('8. 使えなかった答え（答えの数が合わない）・往復が roundsMax に達した：retrying（stalled）。要求を出し続けない', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      rig.net.next.push((request) => ({
        type: 'answer',
        body: {
          status: 'ok',
          epoch: 'e0',
          purged: 0,
          cursor: request.cursor,
          more: false,
          results: [{ kind: 'note', id: 'x', outcome: 'applied', fieldSeq: {} }],
          rows: [],
        },
      }));
      tab.runner.start();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(1);
      expect(tab.status()).toEqual({ state: 'retrying', why: 'stalled', at: START + T.retryFirstMs });
      await rig.advance(T.retryFirstMs);
      expect(tab.status()).toEqual(ready(START + T.retryFirstMs));

      // いつも「続きがある」と答えるサーバー。
      rig.net.always = (request) => ({
        type: 'answer',
        body: { status: 'ok', epoch: 'e0', purged: 0, cursor: request.cursor, more: true, results: [], rows: [] },
      });
      const before = rig.net.calls.length;
      await rig.advance(T.wakeGapMs);
      tab.runner.wake();
      await rig.advance(0);
      expect(rig.net.calls.length - before).toBe(T.roundsMax);
      expect(tab.status()).toEqual({ state: 'retrying', why: 'stalled', at: rig.clock.now() + T.retryFirstMs });
      await rig.advance(T.retryFirstMs - 1);
      expect(rig.net.calls.length - before).toBe(T.roundsMax);
    }));

  it.each(['outgoing', 'incoming'] as const)('9. 入れ物が例外を投げた（%s）：retrying（store）', (which) =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      tab.runner.start();
      await rig.advance(0);
      tab.before[which].push(async () => {
        await tick();
        throw new Error('読み書きできない');
      });
      await tab.store.edit('note', 'a', N('a'));
      await rig.advance(T.pokeDelayMs);
      expect(rig.net.calls).toHaveLength(which === 'outgoing' ? 1 : 2);
      expect(tab.status()).toEqual({ state: 'retrying', why: 'store', at: rig.clock.now() + T.retryFirstMs });
      expect(await tab.store.unsent()).toBe(1);
      await rig.advance(T.retryFirstMs);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
      expect(await tab.store.unsent()).toBe(0);
      expect(stored(rig.net.server)).toEqual({ 'note/a': N('a') });
      expectOnce(rig.net);
    }));

  it('10. 上限：その回りでは、上限の答えのあと、新しい送りを作らない（受け取る続きは、受け取る）。blocked（quota）。消すと、空いて、入る', () =>
    scene(async (rig) => {
      const big = (id: string): Note => N(id, { body: 'y'.repeat(500) });
      seed(rig.net, ['s1', 's2', 's3'].map((id) => N(id)));
      const cost = costOf({ value: big('b1') });
      rig.net.quota = { totalBytes: rig.net.server.meta.bytes + 2 * cost + Math.floor(cost / 2), itemBytes: 10_000 };
      rig.net.pullBytes = 150;
      const tab = rig.tab(rig.storage());
      for (const id of ['b1', 'b2', 'b3']) await tab.store.edit('note', id, big(id));
      tab.runner.start();
      await rig.advance(0);
      // 最初の送りで、b3 が入らない。そのあとは、受け取るだけ（続きを、受け取り終えるまで）。
      expect(rig.net.calls.map((call) => call.request.batch)).toEqual([1, 0, 0, 0, 0]);
      expect(tab.pushes).toEqual([true, false, false, false, false, false]);
      expect(tab.status()).toEqual({ state: 'blocked', why: 'quota' });
      expect(Object.keys(await tab.alive())).toHaveLength(6);
      expect(await tab.store.unsent()).toBe(1);
      expect(Object.keys(stored(rig.net.server))).toEqual(['note/b1', 'note/b2', 'note/s1', 'note/s2', 'note/s3']);
      // 要求を出し続けない（時計では、やり直さない）。
      await rig.advance(T.wakeGapMs * 3);
      expect(rig.net.calls).toHaveLength(5);
      // 消すと、消す変更が届いて、空きができ、入らなかった1件が入る。
      await tab.store.erase('note', 'b1', rig.clock.now());
      await rig.advance(T.pokeDelayMs);
      expect(rig.net.calls[5]?.request.changes.map((change) => [change.op, change.id])).toEqual([
        ['delete', 'b1'],
        ['put', 'b3'],
      ]);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
      expect(await tab.store.unsent()).toBe(0);
      expect(Object.keys(stored(rig.net.server))).toEqual(['note/b2', 'note/b3', 'note/s1', 'note/s2', 'note/s3']);
      expectOnce(rig.net);
    }));

  it('11. 読めない答え：blocked（unreadable）。時計では、やり直さない。wake は、終わった時刻から wakeGapMs 経つまで、出さない', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      tab.runner.start();
      await rig.advance(0);
      rig.net.next.push(unreadable);
      await tab.store.edit('note', 'a', N('a'));
      await rig.advance(T.pokeDelayMs);
      expect(tab.status()).toEqual({ state: 'blocked', why: 'unreadable' });
      expect(rig.net.calls).toHaveLength(2);
      expect(rig.clock.planned()).toEqual([]);
      await rig.advance(T.wakeGapMs - 1);
      tab.runner.wake();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(2);
      await rig.advance(1);
      tab.runner.wake();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(3);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
      expect(await tab.store.unsent()).toBe(0);
      // 手元で書いたら（次のきっかけ）、もう一度試す。
      rig.net.next.push(unreadable);
      await tab.store.edit('note', 'b', N('b'));
      await rig.advance(T.pokeDelayMs);
      expect(tab.status()).toEqual({ state: 'blocked', why: 'unreadable' });
      await tab.store.edit('note', 'c', N('c'));
      await rig.advance(T.pokeDelayMs);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
      expect(stored(rig.net.server)).toEqual({ 'note/a': N('a'), 'note/b': N('b'), 'note/c': N('c') });
    }));

  it('13. 止める（pause）：飛んでいる通信の signal が切られ、結果は使わない。止めているあいだは、何も出さない。resume で、同じ番号で送り直す', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = rig.tab(storage);
      tab.runner.start();
      await rig.advance(0);
      await tab.store.edit('note', 'a', N('a'));
      const stall = rig.net.stall();
      await rig.advance(T.pokeDelayMs);
      expect(tab.status()).toEqual({ state: 'syncing' });
      expect(stall.signal?.aborted).toBe(false);
      tab.runner.pause();
      expect(stall.signal?.aborted).toBe(true);
      expect(tab.status()).toEqual({ state: 'paused' });
      stall.open();
      await rig.settle();
      // 止めた通信の答え（サーバーには、入っている）は、使わない。
      expect(tab.incomings).toBe(1);
      expect(await tab.meta()).toMatchObject({ batch: 1, pending: 1 });
      expect(tab.status()).toEqual({ state: 'paused' });
      // 止めているあいだは、書いても・戻っても・時計を進めても、要求を出さない。
      await tab.store.edit('note', 'b', N('b'));
      tab.runner.wake();
      tab.runner.pause();
      await rig.advance(T.wakeGapMs * 3);
      tab.runner.wake();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(2);
      expect(tab.status()).toEqual({ state: 'paused' });
      expect(storage.locks.holding).toBe(true);
      // 戻すと、すぐに1回りする。止める前の送りを、同じ番号で送り直す（サーバーには、1回だけ入る）。
      tab.runner.resume();
      await rig.advance(0);
      expect(rig.net.calls.slice(2).map((call) => call.request.batch)).toEqual([1, 2]);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
      expect(stored(rig.net.server)).toEqual({ 'note/a': N('a'), 'note/b': N('b') });
      expect(await tab.store.unsent()).toBe(0);
      expectOnce(rig.net);
    }));

  it('13. やり直しを待つあいだに止めたら、待ちは消える。戻したら、すぐ試す', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      rig.net.next.push(offline);
      tab.runner.start();
      await rig.advance(0);
      expect(tab.status()).toMatchObject({ state: 'retrying', why: 'offline' });
      tab.runner.pause();
      expect(tab.status()).toEqual({ state: 'paused' });
      expect(rig.clock.planned()).toEqual([]);
      await rig.advance(T.retryMaxMs * 2);
      expect(rig.net.calls).toHaveLength(1);
      tab.runner.resume();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(2);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
    }));

  it('13. incoming の最中に止めて、すぐ戻したときも、次の1回りが走る。止めたまま書き終えたら、戻したときに、1回りする', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      tab.runner.start();
      await rig.advance(0);
      let open = (): void => {};
      const gate = async (): Promise<void> =>
        new Promise((resolve) => {
          open = resolve;
        });
      // 止めて、すぐ戻す。
      tab.before.incoming.push(gate);
      await tab.store.edit('note', 'a', N('a'));
      await rig.advance(T.pokeDelayMs);
      expect(tab.incomings).toBe(2);
      tab.runner.pause();
      expect(tab.status()).toEqual({ state: 'paused' });
      tab.runner.resume();
      // 端末に書いている最中の1回りが、そのまま続く。
      expect(tab.status()).toEqual({ state: 'syncing' });
      expect(tab.statuses.slice(-3)).toEqual([{ state: 'syncing' }, { state: 'paused' }, { state: 'syncing' }]);
      open();
      await rig.advance(0);
      expect(rig.net.calls.map((call) => call.request.batch)).toEqual([0, 1, 0]);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
      // 止めたまま、書き終える。戻すまで、次の往復をしない。
      tab.before.incoming.push(gate);
      await tab.store.edit('note', 'b', N('b'));
      await rig.advance(T.pokeDelayMs);
      tab.runner.pause();
      open();
      await rig.advance(T.wakeGapMs);
      expect(tab.received).toBe(4);
      expect(rig.net.calls).toHaveLength(4);
      expect(tab.status()).toEqual({ state: 'paused' });
      tab.runner.resume();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(5);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
      expect(await tab.store.unsent()).toBe(0);
    }));

  it('13. 飛んでいるあいだに止めて、すぐ戻しても、止めた通信の答えは使わない（同じ番号で、送り直す）', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      tab.runner.start();
      await rig.advance(0);
      await tab.store.edit('note', 'a', N('a'));
      const stall = rig.net.stall();
      await rig.advance(T.pokeDelayMs);
      tab.runner.pause();
      tab.runner.resume();
      expect(stall.signal?.aborted).toBe(true);
      stall.open();
      await rig.advance(0);
      expect(rig.net.calls.map((call) => call.request.batch)).toEqual([0, 1, 1]);
      expect(tab.incomings).toBe(2);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
      expect(await tab.store.unsent()).toBe(0);
      expectOnce(rig.net);
    }));

  it('13. 止めているあいだに、失敗で終わったら、待ちを予定しない（様子は paused のまま）。戻したら、すぐ試す', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      tab.runner.start();
      await rig.advance(0);
      let open = (): void => {};
      tab.before.incoming.push(async () => {
        await new Promise<void>((resolve) => {
          open = resolve;
        });
        throw new Error('書けない');
      });
      await tab.store.edit('note', 'a', N('a'));
      await rig.advance(T.pokeDelayMs);
      tab.runner.pause();
      open();
      await rig.advance(T.retryMaxMs * 2);
      expect(tab.status()).toEqual({ state: 'paused' });
      expect(rig.clock.planned()).toEqual([]);
      expect(rig.net.calls).toHaveLength(2);
      tab.runner.resume();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(3);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
      expect(await tab.store.unsent()).toBe(0);
    }));

  it('15. stop：飛んでいる通信の signal が切られる。そのあとは、何も出さない。もう1回 start できる', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = rig.tab(storage);
      tab.runner.start();
      await rig.advance(0);
      await tab.store.edit('note', 'a', N('a'));
      const stall = rig.net.stall();
      await rig.advance(T.pokeDelayMs);
      const stopping = tab.runner.stop();
      expect(stall.signal?.aborted).toBe(true);
      expect(tab.status()).toEqual({ state: 'stopped' });
      stall.open();
      await stopping;
      await rig.settle();
      expect(tab.incomings).toBe(1);
      expect(await tab.meta()).toMatchObject({ pending: 1 });
      expect(storage.locks.holding).toBe(false);
      // ほかのタブの知らせも、もう聞かない。
      expect(storage.hall.listening).toBe(0);
      // 止めたあとは、書いても・戻っても・時計を進めても、要求を出さない。
      await tab.store.edit('note', 'b', N('b'));
      tab.runner.poke();
      tab.runner.wake();
      tab.runner.pause();
      tab.runner.resume();
      await rig.advance(T.wakeGapMs * 3);
      expect(rig.net.calls).toHaveLength(2);
      expect(tab.status()).toEqual({ state: 'stopped' });
      await tab.runner.stop();
      // もう1回 start できる。
      tab.runner.start();
      await rig.advance(0);
      expect(rig.net.calls.slice(2).map((call) => call.request.batch)).toEqual([1, 2]);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
      expect(stored(rig.net.server)).toEqual({ 'note/a': N('a'), 'note/b': N('b') });
      expect(storage.hall.listening).toBe(1);
      expectOnce(rig.net);
    }));

  it('15. incoming の最中に stop しても、書き込みは最後まで済み、stop の約束は、それを待つ', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      tab.runner.start();
      await rig.advance(0);
      let open = (): void => {};
      tab.before.incoming.push(
        async () =>
          new Promise((resolve) => {
            open = resolve;
          }),
      );
      await tab.store.edit('note', 'a', N('a'));
      await rig.advance(T.pokeDelayMs);
      const stopping = tab.runner.stop().then(() => {
        rig.events.push('止まった');
      });
      expect(tab.status()).toEqual({ state: 'stopped' });
      await rig.settle();
      expect(rig.events).toEqual(['tab-0: 書き終えた']);
      open();
      await stopping;
      expect(rig.events).toEqual(['tab-0: 書き終えた', 'tab-0: 書き終えた', '止まった']);
      expect(await tab.meta()).toMatchObject({ pending: null });
      expect(await tab.store.unsent()).toBe(0);
      await rig.advance(T.wakeGapMs);
      expect(rig.net.calls).toHaveLength(2);
      tab.runner.start();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(3);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
    }));

  it.each(['pause', 'stop'] as const)('13・15. outgoing の最中に %s したら、その要求は出さない', (how) =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      tab.runner.start();
      await rig.advance(0);
      let open = (): void => {};
      tab.before.outgoing.push(
        async () =>
          new Promise((resolve) => {
            open = resolve;
          }),
      );
      await tab.store.edit('note', 'a', N('a'));
      await rig.advance(T.pokeDelayMs);
      let stopping = Promise.resolve();
      if (how === 'pause') tab.runner.pause();
      else stopping = tab.runner.stop();
      open();
      await stopping;
      await rig.advance(T.wakeGapMs);
      expect(rig.net.calls).toHaveLength(1);
      expect(tab.status()).toEqual({ state: how === 'pause' ? 'paused' : 'stopped' });
      if (how === 'pause') tab.runner.resume();
      else tab.runner.start();
      await rig.advance(0);
      expect(rig.net.calls.map((call) => call.request.batch)).toEqual([0, 1]);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
      expect(await tab.store.unsent()).toBe(0);
    }));

  it.each(['unreadable', 'reload'] as const)('15. incoming の最中に stop したら、その答え（%s）を書き終えても、様子は stopped のまま', (why) =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      tab.runner.start();
      await rig.advance(0);
      let open = (): void => {};
      tab.before.incoming.push(
        async () =>
          new Promise((resolve) => {
            open = resolve;
          }),
      );
      rig.net.next.push(why === 'reload' ? () => ({ type: 'answer', body: { status: 'reload' } }) : unreadable);
      await tab.store.edit('note', 'a', N('a'));
      await rig.advance(T.pokeDelayMs);
      const stopping = tab.runner.stop();
      open();
      await stopping;
      await rig.advance(0);
      expect(tab.received).toBe(2);
      expect(tab.status()).toEqual({ state: 'stopped' });
      expect(tab.statuses.at(-1)).toEqual({ state: 'stopped' });
      // 始め直せば、ふつうに回る（前の回の reload は、持ち越さない）。
      tab.runner.start();
      await rig.advance(0);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
      expect(await tab.store.unsent()).toBe(0);
    }));

  it('15. incoming の最中に stop して、すぐ start し直しても、前の回の答えは、今の回の様子を変えない', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      tab.runner.start();
      await rig.advance(0);
      let open = (): void => {};
      tab.before.incoming.push(
        async () =>
          new Promise((resolve) => {
            open = resolve;
          }),
      );
      rig.net.next.push(unreadable);
      await tab.store.edit('note', 'a', N('a'));
      await rig.advance(T.pokeDelayMs);
      const stopping = tab.runner.stop();
      tab.runner.start();
      await rig.advance(0);
      expect(rig.net.calls.map((call) => call.request.batch)).toEqual([0, 1, 1]);
      const now = ready(rig.clock.now());
      expect(tab.status()).toEqual(now);
      open();
      await stopping;
      await rig.advance(T.wakeGapMs);
      expect(tab.received).toBe(3);
      expect(tab.status()).toEqual(now);
      expect(tab.statuses.at(-1)).toEqual(now);
      expect(await tab.store.unsent()).toBe(0);
    }));

  it('16. subscribe：様子が変わるたびに、1回ずつ呼ばれる。同じ様子では、呼ばれない。返した関数で、やめられる', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      const seen: SyncStatus[] = [];
      const off = tab.runner.subscribe((status) => {
        seen.push(status);
      });
      const other: SyncStatus[] = [];
      tab.runner.subscribe((status) => {
        other.push(status);
      })();
      tab.runner.start();
      await rig.advance(0);
      expect(seen).toEqual([{ state: 'standby' }, ready(null), { state: 'syncing' }, ready(START)]);
      // 様子が変わらない操作（間の空いていない wake・止めていないのに戻す）では、呼ばれない。
      tab.runner.wake();
      tab.runner.resume();
      await rig.advance(0);
      expect(seen).toHaveLength(4);
      tab.runner.pause();
      tab.runner.pause();
      tab.runner.resume();
      expect(seen.slice(4)).toEqual([{ state: 'paused' }, ready(START)]);
      off();
      await tab.runner.stop();
      expect(seen).toHaveLength(6);
      expect(other).toEqual([]);
      expect(tab.statuses.at(-1)).toEqual({ state: 'stopped' });
    }));
});

describe('同期を回す仕掛け：止まる答え', () => {
  it.each(['reload', 'signed-out', 'unlinked'] as const)(
    '12. %s：blocked。wake・時計のどれでも、出さない。持ち主を降り、待っていたタブが試す。書いたら（poke）、持ち主に知らせる。start し直すと、始め直す',
    (why) =>
      scene(async (rig) => {
        const storage = rig.storage();
        const front = rig.tab(storage);
        const back = rig.tab(storage, { shown: false });
        front.runner.start();
        await rig.advance(0);
        back.runner.start();
        await rig.advance(0);
        expect(back.status()).toEqual({ state: 'standby' });
        expect(storage.locks.waiting).toBe(1);
        rig.net.next.push(why === 'reload' ? () => ({ type: 'answer', body: { status: 'reload' } }) : () => ({ type: why }));
        await front.store.edit('note', 'a', N('a'));
        await rig.advance(T.pokeDelayMs);
        expect(front.status()).toEqual({ state: 'blocked', why });
        // 待っていた裏のタブが、持ち主になって、試す（送りかけを、同じ番号で送る）。
        expect(rig.net.from(back).map((call) => call.request.batch)).toEqual([1]);
        expect(back.status()).toEqual(ready(rig.clock.now()));
        expect(await back.store.unsent()).toBe(0);
        // 止まったタブは、戻っても・止めても・時計を進めても、要求を出さず、引き取りもしない（止めてあっても、様子は blocked）。
        const [rings, takes] = [storage.hall.rings, storage.locks.takes];
        front.runner.wake();
        front.runner.pause();
        expect(front.status()).toEqual({ state: 'blocked', why });
        front.runner.resume();
        expect([storage.hall.rings, storage.locks.takes]).toEqual([rings, takes]);
        // 書いたら（poke）、持ち主のタブに知らせる。持ち主が、送る。
        await front.store.edit('note', 'b', N('b'));
        expect(storage.hall.rings).toBe(rings + 1);
        front.runner.poke();
        expect(storage.hall.rings).toBe(rings + 2);
        await rig.advance(T.wakeGapMs * 3);
        front.runner.wake();
        await rig.advance(0);
        expect(storage.locks.takes).toBe(takes);
        expect(rig.net.from(front)).toHaveLength(2);
        expect(rig.net.from(back).map((call) => call.request.batch)).toEqual([1, 2]);
        expect(rig.net.from(back)[1]?.request.changes.map((change) => change.id)).toEqual(['b']);
        expect(front.status()).toEqual({ state: 'blocked', why });
        // start し直すと、始め直す（画面に出ているので、引き取る。送るものは、もう無い）。
        front.runner.start();
        await rig.advance(0);
        expect(rig.net.from(front).map((call) => call.request.batch)).toEqual([0, 1, 0]);
        expect(front.status()).toEqual(ready(rig.clock.now()));
        expect(back.status()).toEqual({ state: 'standby' });
        // 始め直す前の回は、知らせを聞くのを、やめている。
        expect(storage.hall.listening).toBe(2);
        expect(stored(rig.net.server)).toEqual({ 'note/a': N('a'), 'note/b': N('b') });
        expectOnce(rig.net);
      }),
  );
});

describe('同期を回す仕掛け：同じ保存を開いた2つのタブ', () => {
  it('14a. 裏のタブの start は、待つ。裏のタブで書くと、知らせで、持ち主が送る。裏のタブの wake は、何もしない', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const front = rig.tab(storage);
      const back = rig.tab(storage, { shown: false });
      front.runner.start();
      await rig.advance(0);
      back.runner.start();
      await rig.advance(0);
      expect(back.statuses).toEqual([{ state: 'standby' }]);
      expect([storage.locks.takes, storage.locks.waiting]).toEqual([1, 1]);
      await back.store.edit('note', 'a', N('a'));
      expect(storage.hall.rings).toBe(1);
      await rig.advance(T.pokeDelayMs - 1);
      expect(rig.net.calls).toHaveLength(1);
      await rig.advance(1);
      expect(rig.net.calls.map((call) => [call.from, call.request.batch])).toEqual([
        ['tab-0', 0],
        ['tab-0', 1],
      ]);
      expect(stored(rig.net.server)).toEqual({ 'note/a': N('a') });
      back.runner.wake();
      await rig.advance(T.wakeGapMs * 2);
      back.runner.wake();
      await rig.advance(0);
      expect(rig.net.from(back)).toEqual([]);
      expect([storage.locks.takes, storage.locks.stolen]).toEqual([1, 0]);
      expect(back.status()).toEqual({ state: 'standby' });
      // 持ち主が鳴らしたものは、持ち主には聞こえない（自分の書き込みは、自分の poke で送る）。
      await front.store.edit('note', 'b', N('b'));
      expect(storage.hall.rings).toBe(1);
    }));

  it('14a. 知らせを聞いて動くのは、持ち主だけ（待っているほかのタブは、聞いても、要求を出さない）', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const front = rig.tab(storage);
      const back = rig.tab(storage, { shown: false });
      const other = rig.tab(storage, { shown: false });
      front.runner.start();
      await rig.advance(0);
      back.runner.start();
      other.runner.start();
      await rig.advance(0);
      await back.store.edit('note', 'a', N('a'));
      await rig.advance(T.pokeDelayMs * 2);
      expect(rig.net.calls.map((call) => [call.from, call.request.batch])).toEqual([
        ['tab-0', 0],
        ['tab-0', 1],
      ]);
      expect([back.status(), other.status()]).toEqual([{ state: 'standby' }, { state: 'standby' }]);
      expect(rig.clock.planned()).toEqual([]);
    }));

  it('14b. 画面に出ているタブの start は、引き取って、すぐ1回りする。前の持ち主は standby で並び直し、飛んでいた答えは使わない。送りかけは、同じ番号で、1回だけ入る', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const first = rig.tab(storage);
      first.runner.start();
      await rig.advance(0);
      await first.store.edit('note', 'x', N('x'));
      const stall = rig.net.stall();
      await rig.advance(T.pokeDelayMs);
      expect(first.status()).toEqual({ state: 'syncing' });
      const second = rig.tab(storage);
      second.runner.start();
      await rig.advance(0);
      expect(stall.signal?.aborted).toBe(true);
      expect(first.status()).toEqual({ state: 'standby' });
      expect(first.statuses.slice(-2)).toEqual([{ state: 'syncing' }, { state: 'standby' }]);
      expect([storage.locks.stolen, storage.locks.waiting]).toEqual([1, 1]);
      expect(rig.net.from(second).map((call) => call.request.batch)).toEqual([1]);
      expect(second.status()).toEqual(ready(rig.clock.now()));
      stall.open();
      await rig.advance(0);
      expect(first.incomings).toBe(1);
      expect(first.status()).toEqual({ state: 'standby' });
      expect(await second.store.unsent()).toBe(0);
      expect(stored(rig.net.server)).toEqual({ 'note/x': N('x') });
      expectOnce(rig.net);
      // 引き取られたタブは、今の持ち主が、回し終えても、待ったまま（引き取り返さない）。
      await rig.advance(T.wakeGapMs);
      expect(rig.net.from(first)).toHaveLength(2);
      expect(storage.locks.waiting).toBe(1);
    }));

  it.each(['引き取られた', 'stop した'] as const)('14b・15. やり直しを待っているタブが、持ち主でなくなったら（%s）、その予定は残さない', (how) =>
    scene(async (rig) => {
      const storage = rig.storage();
      const first = rig.tab(storage);
      rig.net.next.push(offline);
      first.runner.start();
      await rig.advance(0);
      expect(first.status()).toMatchObject({ state: 'retrying', why: 'offline' });
      expect(rig.clock.planned()).toHaveLength(1);
      if (how === 'stop した') {
        await first.runner.stop();
      } else {
        const second = rig.tab(storage);
        second.runner.start();
        await rig.advance(0);
        expect(second.status()).toEqual(ready(rig.clock.now()));
        expect(first.status()).toEqual({ state: 'standby' });
      }
      expect(rig.clock.planned()).toEqual([]);
    }));

  it('14c. 待っている、画面に出ているタブの poke・wake は、引き取って、すぐ1回りする（続けて呼んでも、引き取りは1回）', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const a = rig.tab(storage);
      const b = rig.tab(storage, { shown: false });
      a.runner.start();
      await rig.advance(0);
      b.runner.start();
      await rig.advance(0);
      b.shown = true;
      b.runner.wake();
      b.runner.wake();
      b.runner.poke();
      expect(storage.locks.takes).toBe(2);
      await rig.advance(0);
      expect(storage.locks.takes).toBe(2);
      expect(rig.net.from(b)).toHaveLength(1);
      expect(b.status()).toEqual(ready(rig.clock.now()));
      expect(a.status()).toEqual({ state: 'standby' });
      // 引き取ったタブは、待つのをやめている（並んでいるのは、引き取られたタブだけ）。
      expect(storage.locks.waiting).toBe(1);
      // やめた待ちの順番が、失敗で終わっても、引き取った順番には、響かない（持ち主のまま、1回で回る）。
      expect(b.statuses).toEqual([{ state: 'standby' }, ready(null), { state: 'syncing' }, ready(rig.clock.now())]);
      // 書いて（poke）引き取ったときは、待たずに、すぐ送る。
      const at = rig.clock.now();
      await a.store.edit('note', 'a', N('a'));
      await a.store.edit('note', 'b', N('b'));
      expect(storage.locks.takes).toBe(3);
      // 画面に出ているタブは、引き取るので、知らせは鳴らさない。
      expect(storage.hall.rings).toBe(0);
      await rig.advance(0);
      expect(rig.net.from(a).at(-1)).toMatchObject({ at, request: { batch: 1 } });
      expect(rig.net.from(a).at(-1)?.request.changes.map((change) => change.id)).toEqual(['a', 'b']);
      expect(a.status()).toEqual(ready(at));
      expect(b.status()).toEqual({ state: 'standby' });
      expect(storage.locks.waiting).toBe(1);
      // 持ち主になったあとの poke は、ふつうに、少し待ってから送る。
      await a.store.edit('note', 'c', N('c'));
      await rig.advance(T.pokeDelayMs - 1);
      expect(await a.store.unsent()).toBe(1);
      await rig.advance(1);
      expect(await a.store.unsent()).toBe(0);
      expect(storage.locks.takes).toBe(3);
      expectOnce(rig.net);
    }));

  it('14d. 止めてある待ちのタブは、様子が paused。poke でも wake でも、引き取らない（poke は、知らせを鳴らす）。resume のとき、画面に出ていれば、引き取る', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const a = rig.tab(storage);
      const b = rig.tab(storage, { shown: false });
      a.runner.start();
      await rig.advance(0);
      b.runner.start();
      await rig.advance(0);
      b.runner.pause();
      // 止めてあれば、持ち主でなくても、paused。
      expect(b.status()).toEqual({ state: 'paused' });
      b.shown = true;
      b.runner.wake();
      await b.store.edit('note', 'a', N('a'));
      expect([storage.locks.takes, storage.hall.rings]).toEqual([1, 1]);
      await rig.advance(T.pokeDelayMs);
      expect(rig.net.calls.map((call) => call.from)).toEqual(['tab-0', 'tab-0']);
      expect(await a.store.unsent()).toBe(0);
      b.runner.resume();
      await rig.advance(0);
      expect(storage.locks.takes).toBe(2);
      expect(rig.net.from(b)).toHaveLength(1);
      expect(b.status()).toEqual(ready(rig.clock.now()));
      expect(a.status()).toEqual({ state: 'standby' });
      expect(b.statuses.slice(0, 3)).toEqual([{ state: 'standby' }, { state: 'paused' }, { state: 'standby' }]);
      // 裏で止めて、裏のまま戻したときは、引き取らない（止めているあいだは paused、戻したら standby）。
      a.runner.pause();
      expect(a.status()).toEqual({ state: 'paused' });
      a.shown = false;
      a.runner.resume();
      await rig.advance(0);
      expect(storage.locks.takes).toBe(2);
      expect(a.status()).toEqual({ state: 'standby' });
    }));

  it('14e. 持ち主を stop すると、待っていた側が持ち主になって、すぐ1回りする', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const a = rig.tab(storage);
      const b = rig.tab(storage, { shown: false });
      a.runner.start();
      await rig.advance(0);
      b.runner.start();
      await rig.advance(0);
      await rig.advance(T.pokeDelayMs);
      await a.runner.stop();
      await rig.advance(0);
      expect(rig.net.from(b)).toHaveLength(1);
      expect(rig.net.from(b)[0]?.at).toBe(START + T.pokeDelayMs);
      expect(b.status()).toEqual(ready(START + T.pokeDelayMs));
      expect(b.statuses).toEqual([{ state: 'standby' }, ready(null), { state: 'syncing' }, ready(START + T.pokeDelayMs)]);
      expect(storage.locks.waiting).toBe(0);
    }));

  it('14e. 持ち主を、incoming の最中に stop したら、待っていた側は、書き終えるのを待ってから、回り始める', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const a = rig.tab(storage);
      const b = rig.tab(storage, { shown: false });
      a.runner.start();
      await rig.advance(0);
      b.runner.start();
      await rig.advance(0);
      let open = (): void => {};
      a.before.incoming.push(
        async () =>
          new Promise((resolve) => {
            open = resolve;
          }),
      );
      await a.store.edit('note', 'x', N('x'));
      await rig.advance(T.pokeDelayMs);
      const stopping = a.runner.stop();
      await rig.advance(0);
      expect(rig.net.from(b)).toEqual([]);
      expect(b.status()).toEqual({ state: 'standby' });
      open();
      await stopping;
      await rig.advance(0);
      // a が書き終えてから、回り始めたので、送りかけは、もう無い。
      expect(rig.net.from(b).map((call) => call.request.batch)).toEqual([0]);
      expect(b.status()).toEqual(ready(rig.clock.now()));
      expect(await b.store.unsent()).toBe(0);
      expectOnce(rig.net);
    }));

  it('14g. incoming の最中に引き取られて、前の持ち主の書き込みと、新しい持ち主の要求が入れ違っても、最後には、模型と同じ結果', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const a = rig.tab(storage);
      a.runner.start();
      await rig.advance(0);
      let open = (): void => {};
      a.before.incoming.push(
        async () =>
          new Promise((resolve) => {
            open = resolve;
          }),
      );
      await a.store.edit('note', 'x', N('x'));
      await rig.advance(T.pokeDelayMs);
      const stall = rig.net.stall();
      const b = rig.tab(storage);
      b.runner.start();
      await rig.advance(0);
      // b は、a と同じ要求を出した（答えは、止めてある）。
      expect(rig.net.from(b)[0]?.request).toEqual(rig.net.from(a)[1]?.request);
      // a が、答えを書き終える。そのあとで、b に、答えが届く（b の要求は、もう台帳と合わない）。
      open();
      await rig.advance(0);
      expect(a.received).toBe(2);
      stall.open();
      await rig.advance(0);
      expect(b.status()).toMatchObject({ state: 'retrying', why: 'stalled' });
      await rig.advance(b.wait(rig.clock));
      expect(b.status()).toEqual(ready(rig.clock.now()));
      expect(await b.store.unsent()).toBe(0);
      expect(await b.meta()).toMatchObject({ pending: null });
      const model = modelOf([{ op: 'edit', id: 'x', value: N('x') }]);
      expect(stored(rig.net.server)).toEqual(model.server);
      expect(await b.alive()).toEqual(model.device);
      expectOnce(rig.net);
      // 引き取られた a は、書き終えたあと、次の往復をしない。
      expect(rig.net.from(a)).toHaveLength(2);
      expect(a.status()).toEqual({ state: 'standby' });
    }));

  it.each([true, false])('14h. 持つ前に、Hold が失敗したら、stopped（画面に出ている：%s）', (shown) =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage(), {
        shown,
        hold: async () => {
          await tick();
          throw new Error('使えない');
        },
      });
      tab.runner.start();
      await rig.advance(0);
      expect(tab.statuses).toEqual([{ state: 'standby' }, { state: 'stopped' }]);
      await tab.store.edit('note', 'a', N('a'));
      tab.runner.wake();
      await rig.advance(T.wakeGapMs * 2);
      expect(rig.net.calls).toEqual([]);
      expect(tab.status()).toEqual({ state: 'stopped' });
    }));
});

/** 2つのタブで、でたらめに、書く・消す・画面を切り替える・きっかけを渡す・答えを止める。最後に、落ち着くまで回す。 */
async function shuffle(rig: Rig, tabs: readonly Tab[], seed: number, steps: number): Promise<Op[]> {
  const rand = random(seed);
  const int = (below: number): number => Math.floor(rand() * below);
  const ids = ['a', 'b', 'c', 'd'];
  const ops: Op[] = [];
  const stalls: Stall[] = [];
  for (const tab of tabs) tab.runner.start();
  for (let step = 0; step < steps; step++) {
    const tab = tabs[int(tabs.length)] as Tab;
    const id = ids[int(ids.length)] as string;
    const roll = int(100);
    if (roll < 30) {
      const value = N(id, { title: `s${step}` });
      ops.push({ op: 'edit', id, value });
      await tab.store.edit('note', id, value);
    } else if (roll < 40) {
      ops.push({ op: 'erase', id });
      await tab.store.erase('note', id, rig.clock.now());
    } else if (roll < 55) tab.shown = !tab.shown;
    else if (roll < 65) tab.runner.wake();
    else if (roll < 70) tab.runner.poke();
    else if (roll < 75) stalls.push(rig.net.stall());
    else if (roll < 80) for (const stall of stalls.splice(0)) stall.open();
    else if (roll < 83) tab.runner.pause();
    else if (roll < 86) tab.runner.resume();
    else if (roll < 88) rig.net.next.push(offline);
    else await rig.advance(int(2 * T.pokeDelayMs));
  }
  // 落ち着くまで回す。
  for (let round = 0; round < 40; round++) {
    for (const stall of stalls.splice(0)) stall.open();
    for (const tab of tabs) {
      tab.shown = true;
      tab.runner.resume();
    }
    await rig.advance(T.wakeGapMs);
    for (const tab of tabs) tab.runner.wake();
    await rig.advance(0);
    const meta = await (tabs[0] as Tab).meta();
    const quiet = tabs.every((tab) => tab.status().state === 'ready' || tab.status().state === 'standby');
    if (quiet && meta?.pending === null && !meta.full && (await (tabs[0] as Tab).store.unsent()) === 0) return ops;
  }
  throw new Error(`種 ${seed}：落ち着かない`);
}

describe('同期を回す仕掛け：引き取り合い・タブを1つにする仕掛けが無い環境', () => {
  it('14f. 引き取り・引き取り返しを、くり返しても、最後には、模型と同じ結果（失われない・二重に入らない）', async () => {
    let stolen = 0;
    for (let seed = 1; seed <= 30; seed++) {
      await scene(async (rig) => {
        const storage = rig.storage();
        const tabs = [rig.tab(storage, { random: random(seed * 7) }), rig.tab(storage, { shown: false, random: random(seed * 11) })];
        const ops = await shuffle(rig, tabs, seed, 80);
        const model = modelOf(ops);
        expect(stored(rig.net.server), `種 ${seed}`).toEqual(model.server);
        expect(await (tabs[0] as Tab).alive(), `種 ${seed}`).toEqual(model.device);
        expectOnce(rig.net);
        stolen += storage.locks.stolen;
      });
    }
    // 引き取りが、何度も起きている。
    expect(stolen).toBeGreaterThan(30);
  });

  it('18. タブを1つにする仕掛けが無い環境で、同じ保存の仕掛けが2つ、同時に回っても、最後には、模型と同じ結果', async () => {
    vi.stubGlobal('navigator', {});
    const direct = webLocksHold('eliterundb-sync');
    vi.unstubAllGlobals();
    let overlaps = 0;
    for (let seed = 101; seed <= 130; seed++) {
      await scene(async (rig) => {
        const storage = rig.storage();
        const tabs = [
          rig.tab(storage, { hold: direct, random: random(seed * 7) }),
          rig.tab(storage, { hold: direct, random: random(seed * 11) }),
        ];
        const ops = await shuffle(rig, tabs, seed, 80);
        const model = modelOf(ops);
        expect(stored(rig.net.server), `種 ${seed}`).toEqual(model.server);
        expect(await (tabs[0] as Tab).alive(), `種 ${seed}`).toEqual(model.device);
        expectOnce(rig.net);
        // 2つが、同じ送りを出した（同時に回った）回数。
        const batches = new Map<number, Set<string>>();
        for (const call of rig.net.calls) {
          if (call.request.batch === 0) continue;
          batches.set(call.request.batch, (batches.get(call.request.batch) ?? new Set()).add(call.from));
        }
        overlaps += [...batches.values()].filter((from) => from.size > 1).length;
      });
    }
    expect(overlaps).toBeGreaterThan(10);
  });
});

describe('同期を回す仕掛け：止める（pause）は、回（start〜stop）でなく、仕掛けが持つ', () => {
  it('(a) start の前に止めても、効く。持ち主になっても、resume するまで、回さない', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = rig.tab(storage);
      tab.runner.pause();
      expect(tab.status()).toEqual({ state: 'stopped' });
      tab.runner.start();
      await rig.advance(0);
      // 引き取る形では並ばない（ほかに持ち主がいないので、持ち主には、なる）。
      expect([storage.locks.takes, storage.locks.holding]).toEqual([0, true]);
      expect(tab.status()).toEqual({ state: 'paused' });
      await tab.store.edit('note', 'a', N('a'));
      tab.runner.wake();
      await rig.advance(T.wakeGapMs * 2);
      tab.runner.wake();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(0);
      tab.runner.resume();
      await rig.advance(0);
      expect(rig.net.calls.map((call) => call.request.batch)).toEqual([1]);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
      expect(await tab.store.unsent()).toBe(0);
    }));

  it('(a) start の前に止めて、戻したら、ふつうに回る（画面に出ていれば、引き取る）', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = rig.tab(storage);
      tab.runner.pause();
      tab.runner.resume();
      expect(tab.status()).toEqual({ state: 'stopped' });
      tab.runner.start();
      await rig.advance(0);
      expect(storage.locks.takes).toBe(1);
      expect(rig.net.calls).toHaveLength(1);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
    }));

  it('(a) stop をしても、止まった（signed-out）あとに start し直しても、resume するまで、止めたまま', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = rig.tab(storage);
      tab.runner.start();
      await rig.advance(0);
      tab.runner.pause();
      await tab.runner.stop();
      expect(tab.status()).toEqual({ state: 'stopped' });
      tab.runner.start();
      await rig.advance(T.wakeGapMs);
      expect(rig.net.calls).toHaveLength(1);
      expect(tab.status()).toEqual({ state: 'paused' });
      tab.runner.resume();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(2);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
      // 止まった（signed-out）あとで止めて、start し直す。
      rig.net.next.push(() => ({ type: 'signed-out' }));
      await tab.store.edit('note', 'a', N('a'));
      await rig.advance(T.pokeDelayMs);
      expect(tab.status()).toEqual({ state: 'blocked', why: 'signed-out' });
      tab.runner.pause();
      expect(tab.status()).toEqual({ state: 'blocked', why: 'signed-out' });
      tab.runner.start();
      await rig.advance(T.wakeGapMs);
      expect(rig.net.calls).toHaveLength(3);
      expect(tab.status()).toEqual({ state: 'paused' });
      tab.runner.resume();
      await rig.advance(0);
      expect(rig.net.calls.slice(3).map((call) => call.request.batch)).toEqual([1]);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
      expect(await tab.store.unsent()).toBe(0);
      // 止めてからの start は、どれも、引き取る形で並んでいない。
      expect(storage.locks.takes).toBe(1);
    }));

  it('(a) 止めてあるあいだの start は、引き取らずに待つ（書いたら、知らせる）。持ち主になっても、resume するまで、回さない', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const a = rig.tab(storage);
      const b = rig.tab(storage);
      a.runner.start();
      await rig.advance(0);
      b.runner.pause();
      b.runner.start();
      await rig.advance(0);
      expect([storage.locks.takes, storage.locks.stolen, storage.locks.waiting]).toEqual([1, 0, 1]);
      expect(a.status()).toEqual(ready(rig.clock.now()));
      // 止めてある b で書くと、引き取らずに、知らせる。a が送る。
      await b.store.edit('note', 'b', N('b'));
      expect(storage.hall.rings).toBe(1);
      await rig.advance(T.pokeDelayMs);
      expect(rig.net.from(a).map((call) => call.request.batch)).toEqual([0, 1]);
      // a をやめると、b が持ち主になるが、回さない。
      await a.runner.stop();
      await rig.advance(T.wakeGapMs);
      expect([storage.locks.waiting, storage.locks.holding]).toEqual([0, true]);
      expect(rig.net.from(b)).toHaveLength(0);
      expect(b.status()).toEqual({ state: 'paused' });
      b.runner.resume();
      await rig.advance(0);
      expect(rig.net.from(b)).toHaveLength(1);
      expect(b.status()).toEqual(ready(rig.clock.now()));
      expect(storage.locks.takes).toBe(1);
    }));

  // `start` も、様子を、同じ順で出す（止めてあれば、持ち主になる前から paused。standby を、先に出さない）。
  it('(a)(e) 止めてあるタブの start は、順番を待っているあいだも、様子が paused', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const a = rig.tab(storage);
      const b = rig.tab(storage);
      a.runner.start();
      await rig.advance(0);
      b.runner.pause();
      b.runner.start();
      await rig.advance(0);
      expect(storage.locks.waiting).toBe(1);
      expect(b.status()).toEqual({ state: 'paused' });
    }));
});

describe('同期を回す仕掛け：そのほかの約束', () => {
  it('(c) busy は、続けて失敗した数に、数えない（戻しもしない）。数を戻すのは、1回りが済んだときだけ', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      const busy: Answerer = () => ({ type: 'busy', retryAfterMs: null });
      for (const answer of [offline, offline, busy, offline]) rig.net.next.push(answer);
      tab.runner.start();
      await rig.advance(0);
      const waits: number[] = [];
      for (let index = 0; index < 4; index++) {
        const wait = tab.wait(rig.clock);
        waits.push(wait);
        await rig.advance(wait);
      }
      expect(waits).toEqual([T.retryFirstMs, 2 * T.retryFirstMs, T.busyWaitMs, 4 * T.retryFirstMs]);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
      // 済んだので、次の失敗は、最初から数える。
      rig.net.next.push(offline);
      await tab.store.edit('note', 'a', N('a'));
      await rig.advance(T.pokeDelayMs);
      expect(tab.wait(rig.clock)).toBe(T.retryFirstMs);
    }));

  it('(d) 端末に書いている最中に resume しても、もう持ち主でなければ、syncing とは出さない（引き取られたタブ）', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const a = rig.tab(storage);
      a.runner.start();
      await rig.advance(0);
      let open = (): void => {};
      a.before.incoming.push(
        async () =>
          new Promise((resolve) => {
            open = resolve;
          }),
      );
      await a.store.edit('note', 'a', N('a'));
      await rig.advance(T.pokeDelayMs);
      expect(a.incomings).toBe(2);
      a.runner.pause();
      const b = rig.tab(storage);
      b.runner.start();
      await rig.advance(0);
      expect(b.status()).toEqual(ready(rig.clock.now()));
      expect(a.status()).toEqual({ state: 'paused' });
      a.shown = false;
      a.runner.resume();
      expect(a.status()).toEqual({ state: 'standby' });
      open();
      await rig.advance(T.wakeGapMs);
      expect(a.received).toBe(2);
      expect(a.status()).toEqual({ state: 'standby' });
      expect(rig.net.from(a)).toHaveLength(2);
      expect(await b.store.unsent()).toBe(0);
    }));

  it('(i) subscribe の聞き手が投げても、同期は止めない（console.error に出す。ほかの聞き手は、呼ばれる。様子も、進む）', () =>
    scene(async (rig) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const tab = rig.tab(rig.storage());
      const boom = new Error('聞き手の誤り');
      tab.runner.subscribe(() => {
        throw boom;
      });
      const after: SyncStatus[] = [];
      tab.runner.subscribe((status) => {
        after.push(status);
      });
      tab.runner.start();
      await rig.advance(0);
      await tab.store.edit('note', 'a', N('a'));
      await rig.advance(T.pokeDelayMs);
      const now = rig.clock.now();
      expect(tab.status()).toEqual(ready(now));
      expect(await tab.store.unsent()).toBe(0);
      const all = [{ state: 'standby' }, ready(null), { state: 'syncing' }, ready(START), { state: 'syncing' }, ready(now)];
      expect(tab.statuses).toEqual(all);
      expect(after).toEqual(all);
      expect(error.mock.calls).toEqual(all.map(() => [boom]));
    }));

  it('(j) signal に従わない通信でも、stop は、通信を待たずに済む。待っていたタブが、持ち主になって、同じ番号で送る', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const a = rig.tab(storage);
      const b = rig.tab(storage, { shown: false });
      a.runner.start();
      await rig.advance(0);
      b.runner.start();
      await rig.advance(0);
      rig.net.next.push(hang);
      await a.store.edit('note', 'a', N('a'));
      await rig.advance(T.pokeDelayMs);
      expect(a.status()).toEqual({ state: 'syncing' });
      const hung = rig.net.calls.at(-1);
      await a.runner.stop();
      expect(hung?.signal.aborted).toBe(true);
      expect(a.status()).toEqual({ state: 'stopped' });
      await rig.advance(0);
      expect(rig.net.from(b).map((call) => call.request.batch)).toEqual([1]);
      expect(b.status()).toEqual(ready(rig.clock.now()));
      expect(a.incomings).toBe(1);
      expect(await b.store.unsent()).toBe(0);
      expectOnce(rig.net);
    }));

  it('(j) signal に従わない通信でも、pause・resume は、通信を待たずに進む。あとで届いた答えは、使わない', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      tab.runner.start();
      await rig.advance(0);
      // サーバーには入るが、答えは、open まで返らない（signal を切られても、返らない）。
      const stall = rig.net.stall();
      await tab.store.edit('note', 'a', N('a'));
      await rig.advance(T.pokeDelayMs);
      tab.runner.pause();
      await rig.settle();
      expect(tab.status()).toEqual({ state: 'paused' });
      tab.runner.resume();
      await rig.advance(0);
      // 戻したら、止めた通信の終わりを待たずに、同じ番号で送り直す。
      expect(rig.net.calls.map((call) => call.request.batch)).toEqual([0, 1, 1]);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
      expect(tab.incomings).toBe(2);
      // 止めた通信の答えが、あとで届いても、使わない。
      stall.open();
      await rig.advance(T.wakeGapMs);
      expect(tab.incomings).toBe(2);
      expect(rig.net.calls).toHaveLength(3);
      expect(await tab.store.unsent()).toBe(0);
      expectOnce(rig.net);
    }));

  it('(j) 通信が、すぐに（同期で）投げた例外も、offline として、やり直す', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      rig.net.throwNow = 1;
      tab.runner.start();
      await rig.advance(0);
      expect(tab.status()).toEqual({ state: 'retrying', why: 'offline', at: rig.clock.now() + T.retryFirstMs });
      await rig.advance(T.retryFirstMs);
      expect(rig.net.calls).toHaveLength(2);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
    }));
});

describe('同期を回す仕掛け：つなぎ方', () => {
  it('visible を渡さなければ、document.visibilityState で見る（裏なら待ち、画面に出たら引き取る。document が無ければ、出ている）', () =>
    scene(async (rig) => {
      const page = { visibilityState: 'hidden' };
      vi.stubGlobal('document', page);
      const storage = rig.storage();
      const front = rig.tab(storage);
      front.runner.start();
      await rig.advance(0);
      const tab = rig.tab(storage, { byDocument: true });
      tab.runner.start();
      tab.runner.wake();
      await rig.advance(0);
      expect(tab.status()).toEqual({ state: 'standby' });
      expect(storage.locks.takes).toBe(1);
      page.visibilityState = 'visible';
      tab.runner.wake();
      await rig.advance(0);
      expect(storage.locks.takes).toBe(2);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
      vi.unstubAllGlobals();
      expect(globalThis.document).toBeUndefined();
      const other = rig.tab(storage, { byDocument: true });
      other.runner.start();
      await rig.advance(0);
      expect(storage.locks.takes).toBe(3);
      expect(other.status()).toEqual(ready(rig.clock.now()));
    }));

  it('17. webLocksHold：locks に null を渡すか、Web Locks が無ければ、そのまま走る', async () => {
    // この環境（Node）には Web Locks がある。null を渡せば、それでも使わない（Web Locks なら、あとで走る）。
    expect(globalThis.navigator.locks).toBeDefined();
    const holds = [webLocksHold('eliterundb-sync', null)];
    for (const navigator of [{}, undefined]) {
      vi.stubGlobal('navigator', navigator);
      holds.push(webLocksHold('eliterundb-sync'));
      vi.unstubAllGlobals();
    }
    for (const hold of holds) {
      const work = vi.fn(async () => {});
      const done = hold(work, new AbortController().signal, true);
      expect(work).toHaveBeenCalledTimes(1);
      await done;
    }
  });

  it('17. webLocksHold：locks を省くと、navigator.locks を使う', async () => {
    const request = vi.fn(async (_name: string, _options: LockOptions, callback: () => Promise<void>) => callback());
    vi.stubGlobal('navigator', { locks: { request } });
    const hold = webLocksHold('eliterundb-sync');
    vi.unstubAllGlobals();
    const work = vi.fn(async () => {});
    await hold(work, new AbortController().signal, false);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[0]).toBe('eliterundb-sync');
    expect(work).toHaveBeenCalledTimes(1);
  });

  it('17. webLocksHold：待つときは signal を渡す。引き取るときは steal を渡して、signal は渡さない', async () => {
    const requests: { name: string; options: LockOptions }[] = [];
    const locks = {
      request: async (name: string, options: LockOptions, callback: () => Promise<void>) => {
        requests.push({ name, options });
        if (options.signal?.aborted === true) throw new DOMException('やめた', 'AbortError');
        return callback();
      },
    } as unknown as LockManager;
    const hold = webLocksHold('eliterundb-sync', locks);
    const signal = new AbortController().signal;
    const work = vi.fn(async () => {});
    await hold(work, signal, false);
    await hold(work, signal, true);
    expect(work).toHaveBeenCalledTimes(2);
    expect(requests).toEqual([
      { name: 'eliterundb-sync', options: { signal } },
      { name: 'eliterundb-sync', options: { steal: true } },
    ]);
    expect(requests[0]?.options.signal).toBe(signal);
    expect(Object.keys(requests[1]?.options ?? {})).toEqual(['steal']);
    // Web Locks の失敗（待つのをやめた・取り上げられた）は、そのまま返す。
    const quit = new AbortController();
    quit.abort();
    await expect(hold(work, quit.signal, false)).rejects.toThrow('やめた');
    expect(work).toHaveBeenCalledTimes(2);
  });

  it('17. channelBell：通り道は、聞き始めたときに開き、返した関数で閉じる。鳴らせるのは、聞いているあいだだけ。poke だけを聞く。聞き直したら、前の通り道は閉じる', () => {
    class FakeChannel {
      static made: FakeChannel[] = [];
      readonly name: string;
      readonly posted: unknown[] = [];
      readonly listeners = new Set<(event: MessageEvent) => void>();
      closed = false;
      constructor(name: string) {
        this.name = name;
        FakeChannel.made.push(this);
      }
      postMessage(data: unknown): void {
        // 本物は、閉じた通り道に送ると、投げる。
        if (this.closed) throw new DOMException('閉じた通り道に送った', 'InvalidStateError');
        this.posted.push(data);
      }
      addEventListener(type: string, listener: (event: MessageEvent) => void): void {
        if (type === 'message') this.listeners.add(listener);
      }
      removeEventListener(type: string, listener: (event: MessageEvent) => void): void {
        if (type === 'message') this.listeners.delete(listener);
      }
      close(): void {
        this.closed = true;
      }
      /** ほかのタブから、届いた（閉じた通り道には、届かない）。 */
      hear(data: unknown): void {
        if (this.closed) return;
        for (const listener of this.listeners) listener({ data } as MessageEvent);
      }
    }
    const nth = (index: number): FakeChannel => {
      const channel = FakeChannel.made[index];
      if (channel === undefined) throw new Error(`BroadcastChannel を ${index + 1} 個めまで作っていない`);
      return channel;
    };
    vi.stubGlobal('BroadcastChannel', FakeChannel);
    const bell = channelBell('eliterundb-sync');
    // 聞く前は、開かない。鳴らしても、何もしない。
    bell.ring();
    expect(FakeChannel.made).toHaveLength(0);
    const heard = vi.fn();
    const off = bell.listen(heard);
    const channel = nth(0);
    expect(channel.name).toBe('eliterundb-sync');
    bell.ring();
    expect(channel.posted).toEqual(['poke']);
    channel.hear('poke');
    expect(heard).toHaveBeenCalledTimes(1);
    for (const data of ['other', { type: 'poke' }, null, undefined, 1]) channel.hear(data);
    expect(heard).toHaveBeenCalledTimes(1);
    off();
    expect(channel.closed).toBe(true);
    expect(channel.listeners.size).toBe(0);
    // やめたあとは、鳴らしても、何もしない（閉じた通り道に、送らない）。
    bell.ring();
    expect(channel.posted).toEqual(['poke']);
    // 聞き直す：新しい通り道を開き、前の通り道を閉じる。前の、やめる関数は、新しい通り道を閉じない。
    const first = vi.fn();
    const offFirst = bell.listen(first);
    const second = vi.fn();
    const offSecond = bell.listen(second);
    expect(FakeChannel.made).toHaveLength(3);
    expect([nth(1).closed, nth(2).closed]).toEqual([true, false]);
    offFirst();
    expect(nth(2).closed).toBe(false);
    bell.ring();
    expect([nth(1).posted, nth(2).posted]).toEqual([[], ['poke']]);
    nth(2).hear('poke');
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([0, 1]);
    offSecond();
    expect(nth(2).closed).toBe(true);
    bell.ring();
    expect(nth(2).posted).toEqual(['poke']);
  });

  it('17. systemClock：now は Date.now。after は、ms のあとに1回呼ぶ。返した関数で、取り消す', () => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    expect(systemClock.now()).toBe(START);
    const run = vi.fn();
    systemClock.after(1_000, run);
    vi.advanceTimersByTime(999);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(systemClock.now()).toBe(START + 1_000);
    const cancelled = vi.fn();
    const cancel = systemClock.after(1_000, cancelled);
    cancel();
    vi.advanceTimersByTime(5_000);
    expect(cancelled).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
