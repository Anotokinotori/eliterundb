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
import { DeviceStore, type SyncState } from '../store/sync-store.ts';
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
const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** `setTimeout` が、そのまま待てる、いちばん長い待ち（これより長い・負・数でない待ちは、すぐに走る）。 */
const TIMEOUT_MAX = 2 ** 31 - 1;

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
  /** 渡された、待てない待ち（数でない・負・長すぎる）。本物の `setTimeout` と同じに、すぐに走らせる。 */
  readonly odd: number[] = [];

  constructor(now: number) {
    this.#now = now;
  }

  now(): number {
    return this.#now;
  }

  after(ms: number, run: () => void): () => void {
    const fits = ms >= 0 && ms <= TIMEOUT_MAX;
    if (!fits) this.odd.push(ms);
    const task: Task = { at: this.#now + (fits ? ms : 0), order: this.#order++, run, live: true };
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
  /** 模型のサーバーが、「続きがある」と答えた数。 */
  pages = 0;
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
    if ((served.response.status === 'ok' || served.response.status === 'quota') && served.response.more) this.pages += 1;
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
/** 使えない答え（答えの数が、送った数と合わない）。入れ物は、何も入れない。 */
const unusable: Answerer = (request) => ({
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
});
/** いつも「続きがある」と答えるサーバー（変更の無い要求にだけ使う）。位置（cursor）を、`step` ずつ進める（0 なら、進まない）。 */
const endless =
  (step: number): Answerer =>
  (request) => ({
    type: 'answer',
    body: { status: 'ok', epoch: 'e0', purged: 0, cursor: request.cursor + step, more: true, results: [], rows: [] },
  });
/** 位置（cursor）を `step` だけ進めて、続きがあるか（`more`）を答えるサーバー（変更の無い要求にだけ使う）。 */
const page =
  (step: number, more = true): Answerer =>
  (request) => ({
    type: 'answer',
    body: { status: 'ok', epoch: 'e0', purged: 0, cursor: request.cursor + step, more, results: [], rows: [] },
  });
/** `rounds` 往復めで、「続きは無い」と答えるサーバー（それまでは、位置を1つずつ進めて、「続きがある」と答える）。 */
const endingAt = (rounds: number): Answerer => {
  let asked = 0;
  return (request) => {
    asked += 1;
    return {
      type: 'answer',
      body: { status: 'ok', epoch: 'e0', purged: 0, cursor: request.cursor + 1, more: asked < rounds, results: [], rows: [] },
    };
  };
};
/** サーバーが、今は受けない。 */
const busyFor =
  (retryAfterMs: number | null): Answerer =>
  () => ({ type: 'busy', retryAfterMs });
/** サーバーが、要求を、受け取らずに断った（読めない・大きすぎる、など）。 */
const rejected: Answerer = () => ({ type: 'rejected' });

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
  /** 様子と、それを出した時刻。 */
  readonly timed: { readonly at: number; readonly status: SyncStatus }[] = [];
  /** 入れ物の読み書きの前に、1回ずつ呼ぶもの（失敗させる・止めておく）。 */
  readonly before: {
    outgoing: (() => Promise<void>)[];
    incoming: (() => Promise<void>)[];
    state: (() => Promise<void>)[];
    settle: (() => Promise<void>)[];
  } = { outgoing: [], incoming: [], state: [], settle: [] };
  /** 仕掛けが、覚えを書き換えた中身（渡した順）。 */
  readonly settles: Partial<SyncState>[] = [];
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
        state: async () => {
          await this.before.state.shift()?.();
          return rig.track(store.state());
        },
        settle: async (change) => {
          this.settles.push(change);
          await this.before.settle.shift()?.();
          await rig.track(store.settle(change));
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
      this.timed.push({ at: rig.clock.now(), status });
    });
  }

  /** 出した様子のうち、進まない1回りの待ち（stalled で、出した時刻から、1時間より先にやり直す）。ふつうの失敗の待ちは、もっと短い。 */
  stuck(): { readonly at: number; readonly status: SyncStatus }[] {
    return this.timed.filter(({ at, status }) => status.state === 'retrying' && status.why === 'stalled' && status.at - at > HOUR);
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
    for (let ran = 0; ; ran++) {
      // 予定が、予定を立て続ける（待たずに、要求を出し続ける）なら、止める。
      if (ran > 10_000) throw new Error('予定が尽きない');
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
    // 時計に、待てない待ちを渡していない。
    expect(rig.clock.odd).toEqual([]);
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

  it('8. 使えなかった答え（答えの数が合わない）：retrying（stalled）。待ちは、ふつうの失敗と同じに、retryFirstMs から 2 倍ずつ', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      rig.net.next.push(unusable, unusable);
      tab.runner.start();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(1);
      expect(tab.status()).toEqual({ state: 'retrying', why: 'stalled', at: START + T.retryFirstMs });
      await rig.advance(T.retryFirstMs);
      expect(tab.status()).toEqual({ state: 'retrying', why: 'stalled', at: rig.clock.now() + 2 * T.retryFirstMs });
      await rig.advance(2 * T.retryFirstMs);
      expect(rig.net.calls).toHaveLength(3);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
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
  it.each(['reload', 'signed-out', 'not-admitted', 'suspended', 'unlinked'] as const)(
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

  it('14c. 待っている、画面に出ているタブの wake は、引き取って、すぐ1回りする。poke は、引き取って、pokeDelayMs のあとに1回りする（続けて呼んでも、引き取りは1回）', () =>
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
      // 書いて（poke）引き取ったときは、引き取ってから、pokeDelayMs 待って送る（続けて書いても、延びず、1回にまとまる）。
      const at = rig.clock.now();
      await a.store.edit('note', 'a', N('a'));
      await a.store.edit('note', 'b', N('b'));
      expect(storage.locks.takes).toBe(3);
      // 画面に出ているタブは、引き取るので、知らせは鳴らさない。
      expect(storage.hall.rings).toBe(0);
      await rig.advance(T.pokeDelayMs - 1);
      expect(rig.net.from(a)).toHaveLength(1);
      expect(a.status()).toEqual(ready(START));
      await rig.advance(1);
      expect(rig.net.from(a).at(-1)).toMatchObject({ at: at + T.pokeDelayMs, request: { batch: 1 } });
      expect(rig.net.from(a).at(-1)?.request.changes.map((change) => change.id)).toEqual(['a', 'b']);
      expect(a.status()).toEqual(ready(at + T.pokeDelayMs));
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

  it('14e. 引き取られて、待つ形で並び直したタブも、引き取ったタブを stop したら、持ち主に戻って、すぐ1回りする', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const a = rig.tab(storage);
      a.runner.start();
      await rig.advance(0);
      const b = rig.tab(storage);
      b.runner.start();
      await rig.advance(T.wakeGapMs);
      expect(a.status()).toEqual({ state: 'standby' });
      expect(storage.locks.waiting).toBe(1);
      const stoppedAt = rig.clock.now();
      await b.runner.stop();
      await rig.advance(0);
      expect(rig.net.from(a).map((call) => call.at)).toEqual([START, stoppedAt]);
      expect(a.status()).toEqual(ready(stoppedAt));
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

  it('14i. 待つ形で並んだ順番を、やめた（並び直した）あとで、その仕事が呼ばれても、持ち主にならず・様子を変えず・要求を出さず、すぐ次のタブに渡す', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      // 本物の Web Locks では、持たせた直後に `signal` を切っても、仕事は呼ばれる。その形：待つ形の順番は、切られても、並んだまま、順番が来たら仕事を呼ぶ。
      const late: Hold = async (work, signal, take) => storage.locks.hold(work, take ? signal : new AbortController().signal, take);
      const a = rig.tab(storage);
      const b = rig.tab(storage, { shown: false, hold: late });
      const c = rig.tab(storage, { shown: false });
      a.runner.start();
      await rig.advance(0);
      // b・c の順に、待つ形で並ぶ。
      b.runner.start();
      c.runner.start();
      await rig.advance(0);
      expect(storage.locks.waiting).toBe(2);
      // b が、引き取る（待っていた順番は、やめた。late なので、並んだまま）。
      b.shown = true;
      b.runner.wake();
      await rig.advance(0);
      expect(rig.net.from(b)).toHaveLength(1);
      // a が、引き取り返す。b は、待つ形で、並び直す（いちばん後ろ）。
      b.shown = false;
      a.runner.wake();
      await rig.advance(0);
      expect(a.status()).toEqual(ready(rig.clock.now()));
      expect(b.status()).toEqual({ state: 'standby' });
      // 並び：b の、やめた順番 → c → b の、今の順番。
      expect(storage.locks.waiting).toBe(3);
      const seen = b.statuses.length;
      // a をやめると、やめた順番の仕事が呼ばれる。b は、持ち主にならず、すぐに、次の c に渡す。
      const stoppedAt = rig.clock.now();
      await a.runner.stop();
      await rig.advance(0);
      expect(b.statuses).toHaveLength(seen);
      expect(b.status()).toEqual({ state: 'standby' });
      expect(rig.net.from(b)).toHaveLength(1);
      expect(rig.net.from(c).map((call) => call.at)).toEqual([stoppedAt]);
      expect(c.status()).toEqual(ready(stoppedAt));
      expect([storage.locks.holding, storage.locks.waiting]).toEqual([true, 1]);
      // b は、そのあとも、要求を出さない（c が持っているあいだ、待つ）。
      await rig.advance(T.wakeGapMs * 2);
      expect(rig.net.from(b)).toHaveLength(1);
      expect(rig.clock.planned()).toEqual([]);
    }));
});

/**
 * 2つのタブで、でたらめに、書く・消す・画面を切り替える・きっかけを渡す・答えを止める・サーバーの返す分を小さく区切る（続きを、何回にも分けて受け取る）。
 * 最後に、落ち着くまで回す。
 */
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
    else if (roll < 90) rig.net.pullBytes = rig.net.pullBytes === undefined ? 150 : undefined;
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
  it('14f. 引き取り・引き取り返しを、くり返しても、最後には、模型と同じ結果（失われない・二重に入らない。進まない1回りの待ちは、出ない）', async () => {
    let stolen = 0;
    let pages = 0;
    for (let seed = 1; seed <= 30; seed++) {
      await scene(async (rig) => {
        const storage = rig.storage();
        const tabs = [rig.tab(storage, { random: random(seed * 7) }), rig.tab(storage, { shown: false, random: random(seed * 11) })];
        const ops = await shuffle(rig, tabs, seed, 80);
        const model = modelOf(ops);
        expect(stored(rig.net.server), `種 ${seed}`).toEqual(model.server);
        expect(await (tabs[0] as Tab).alive(), `種 ${seed}`).toEqual(model.device);
        expectOnce(rig.net);
        // 正しく進んでいる1回りを、進まない1回りと取り違えて、長く待たない。
        for (const tab of tabs) expect(tab.stuck(), `種 ${seed}・${tab.name}`).toEqual([]);
        stolen += storage.locks.stolen;
        pages += rig.net.pages;
      });
    }
    // 引き取りが、何度も起きている。続きを、何回にも分けて受け取る1回りも、何度もある。
    expect(stolen).toBeGreaterThan(30);
    expect(pages).toBeGreaterThan(30);
  });

  it('18. タブを1つにする仕掛けが無い環境で、同じ保存の仕掛けが2つ、同時に回っても、最後には、模型と同じ結果（進まない1回りの待ちは、出ない）', async () => {
    vi.stubGlobal('navigator', {});
    const direct = webLocksHold('eliterundb-sync');
    vi.unstubAllGlobals();
    let overlaps = 0;
    let pages = 0;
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
        // 2つが、同じ台帳を、入れ違いに進めても、進んでいる1回りを、進まない1回りと取り違えない。
        for (const tab of tabs) expect(tab.stuck(), `種 ${seed}・${tab.name}`).toEqual([]);
        // 2つが、同じ送りを出した（同時に回った）回数。
        const batches = new Map<number, Set<string>>();
        for (const call of rig.net.calls) {
          if (call.request.batch === 0) continue;
          batches.set(call.request.batch, (batches.get(call.request.batch) ?? new Set()).add(call.from));
        }
        overlaps += [...batches.values()].filter((from) => from.size > 1).length;
        pages += rig.net.pages;
      });
    }
    expect(overlaps).toBeGreaterThan(10);
    expect(pages).toBeGreaterThan(30);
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

  it('(k) 最初の1回りが、読めない答えで終わったあとの wake も、終わった時刻から wakeGapMs を数える（1回も済んでいなくても）', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      rig.net.next.push(unreadable);
      tab.runner.start();
      await rig.advance(0);
      expect(tab.status()).toEqual({ state: 'blocked', why: 'unreadable' });
      tab.runner.wake();
      await rig.advance(T.wakeGapMs - 1);
      tab.runner.wake();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(1);
      await rig.advance(1);
      tab.runner.wake();
      await rig.advance(0);
      expect(rig.net.calls.map((call) => call.at)).toEqual([START, START + T.wakeGapMs]);
      expect(tab.status()).toEqual(ready(START + T.wakeGapMs));
    }));

  it('(l) 読めない答えは、続けて失敗した数を、戻さない（数を戻すのは、1回りが済んだときだけ）', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      rig.net.next.push(offline, offline, unreadable, offline);
      tab.runner.start();
      await rig.advance(0);
      expect(tab.wait(rig.clock)).toBe(T.retryFirstMs);
      await rig.advance(T.retryFirstMs);
      expect(tab.wait(rig.clock)).toBe(2 * T.retryFirstMs);
      await rig.advance(2 * T.retryFirstMs);
      expect(tab.status()).toEqual({ state: 'blocked', why: 'unreadable' });
      // 次のきっかけで、また届かなかった。3 回めの失敗として、待つ。
      tab.runner.poke();
      await rig.advance(T.pokeDelayMs);
      expect(tab.wait(rig.clock)).toBe(4 * T.retryFirstMs);
      await rig.advance(4 * T.retryFirstMs);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
    }));
});

/**
 * `span` だけ、時刻を進める。`pester` なら、そのあいだ、7 分ごとに、きっかけ（wake・poke・pause と resume）を、組み合わせを変えて、いくつもはさむ
 * （どの組み合わせも、最後は、戻してある）。
 */
async function spend(rig: Rig, tab: Tab, span: number, pester: boolean): Promise<void> {
  const end = rig.clock.now() + span;
  const runner = tab.runner;
  const every = 7 * 60_000;
  const patterns: (() => void)[] = [
    () => {
      runner.wake();
      runner.poke();
    },
    () => {
      runner.pause();
      runner.wake();
      runner.poke();
      runner.resume();
    },
    () => {
      runner.poke();
      runner.pause();
      runner.resume();
      runner.wake();
    },
    () => {
      runner.pause();
      runner.resume();
      runner.pause();
      runner.resume();
      runner.wake();
      runner.wake();
      runner.poke();
    },
  ];
  for (let index = 0; pester && rig.clock.now() + every < end; index++) {
    patterns[index % patterns.length]?.();
    await rig.advance(every);
  }
  await rig.advance(end - rig.clock.now());
}

/** 1 時刻ごとの、要求の数（始めた時刻からの、ミリ秒）。 */
function perTime(net: Net): [number, number][] {
  const counts = new Map<number, number>();
  for (const call of net.calls) counts.set(call.at - START, (counts.get(call.at - START) ?? 0) + 1);
  return [...counts];
}

describe('同期を回す仕掛け：進まない1回り（要求の数の上限）', () => {
  it.each([false, true])(
    '19a. 位置の進まないサーバー（いつも「続きがある」）：同じ要求は、1回だけ出し直す。3回めは出さずに、stuckWaitMs 待つ。24 時間で、要求は 9 回（きっかけを、はさむ：%s）',
    (pester) =>
      scene(async (rig) => {
        const tab = rig.tab(rig.storage());
        rig.net.always = endless(0);
        tab.runner.start();
        await rig.advance(0);
        // 1 往復めで、写しの世代を知る。2 往復めと同じ要求を、3 往復めで1回だけ出し直す。4 往復めも同じになるので、出さない。
        expect(rig.net.calls.map((call) => [call.request.epoch, call.request.cursor])).toEqual([
          [null, 0],
          ['e0', 0],
          ['e0', 0],
        ]);
        expect(tab.status()).toEqual({ state: 'retrying', why: 'stalled', at: START + T.stuckWaitMs });
        await spend(rig, tab, DAY - 1, pester);
        // そのあとは、stuckWaitMs ごとに、2 往復（回りの最初の往復は、前の回りの要求と比べない。2 往復めが、1回だけの出し直し）。
        expect(perTime(rig.net)).toEqual([
          [0, 3],
          [6 * HOUR, 2],
          [12 * HOUR, 2],
          [18 * HOUR, 2],
        ]);
        expect(rig.net.calls).toHaveLength(9);
        expect(tab.status()).toEqual({ state: 'retrying', why: 'stalled', at: START + 4 * T.stuckWaitMs });
      }),
  );

  it.each([false, true])(
    '19b. 位置は進むが、終わらないサーバー：roundsMax 往復で、やめて、stuckWaitMs 待つ。24 時間で、要求は 2400 回（きっかけを、はさむ：%s）',
    (pester) =>
      scene(async (rig) => {
        const tab = rig.tab(rig.storage());
        rig.net.always = endless(1);
        tab.runner.start();
        await rig.advance(0);
        expect(rig.net.calls).toHaveLength(T.roundsMax);
        expect(tab.status()).toEqual({ state: 'retrying', why: 'stalled', at: START + T.stuckWaitMs });
        await spend(rig, tab, DAY - 1, pester);
        expect(perTime(rig.net)).toEqual([
          [0, T.roundsMax],
          [6 * HOUR, T.roundsMax],
          [12 * HOUR, T.roundsMax],
          [18 * HOUR, T.roundsMax],
        ]);
        expect(rig.net.calls).toHaveLength(2400);
        expect(tab.status()).toEqual({ state: 'retrying', why: 'stalled', at: START + 4 * T.stuckWaitMs });
      }),
    60_000,
  );

  it.each([
    [T.roundsMax - 1, { state: 'ready', syncedAt: START }],
    [T.roundsMax, { state: 'ready', syncedAt: START }],
    [T.roundsMax + 1, { state: 'retrying', why: 'stalled', at: START + T.stuckWaitMs }],
  ] as const)(
    '19e. ちょうど roundsMax 往復で終わる1回りは、済む。進まない、とするのは、roundsMax 往復しても、まだ、続きがあるとき（%s 往復で終わるサーバー）',
    (rounds, status) =>
      scene(async (rig) => {
        const tab = rig.tab(rig.storage());
        rig.net.always = endingAt(rounds);
        tab.runner.start();
        await rig.advance(0);
        expect(rig.net.calls).toHaveLength(Math.min(rounds, T.roundsMax));
        expect(tab.status()).toEqual(status);
      }),
    60_000,
  );

  it.each([
    [Number.NaN, T.busyWaitMs],
    [Number.POSITIVE_INFINITY, T.busyWaitMs],
    [Number.NEGATIVE_INFINITY, T.busyWaitMs],
    [0, T.busyMinMs],
    [-1, T.busyMinMs],
  ])('19c. busy の retryAfterMs が %s：待ちは %s。時計を進めないうちは、要求は 1 回だけ', (said, wait) =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      for (let index = 0; index < 5; index++) rig.net.next.push(busyFor(said));
      tab.runner.start();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(1);
      expect(tab.status()).toEqual({ state: 'retrying', why: 'busy', at: START + wait });
      tab.runner.wake();
      tab.runner.poke();
      await rig.advance(wait - 1);
      expect(rig.net.calls).toHaveLength(1);
      rig.net.next.splice(0);
      await rig.advance(1);
      expect(rig.net.calls).toHaveLength(2);
      expect(tab.status()).toEqual(ready(START + wait));
    }));

  it('19d. 進まない1回りは、続けて失敗した数に、数えない（戻しもしない）', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      rig.net.next.push(offline, offline, endless(0), endless(0), endless(0), offline);
      tab.runner.start();
      await rig.advance(0);
      const waits: number[] = [];
      for (let index = 0; index < 4; index++) {
        const wait = tab.wait(rig.clock);
        waits.push(wait);
        await rig.advance(wait);
      }
      expect(waits).toEqual([T.retryFirstMs, 2 * T.retryFirstMs, T.stuckWaitMs, 4 * T.retryFirstMs]);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
    }));

  it('19f. 同じ要求を、続けて2回出すのは、よい（2回めの答えで、続きが無くなれば、済む）', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      rig.net.next.push(endless(0), endless(0), page(0, false));
      tab.runner.start();
      await rig.advance(0);
      expect(rig.net.calls.map((call) => [call.request.epoch, call.request.cursor])).toEqual([
        [null, 0],
        ['e0', 0],
        ['e0', 0],
      ]);
      expect(tab.status()).toEqual(ready(START));
    }));

  it('19f. 同じ要求が、2回ずつ続く（2回に1回、位置が進む）サーバーは、同じ要求の見分けでは、やめない（roundsMax 往復で、やめる）', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      let answered = 0;
      rig.net.always = (request, signal) => page(answered++ % 2)(request, signal);
      tab.runner.start();
      await rig.advance(0);
      const cursors = rig.net.calls.map((call) => call.request.cursor);
      expect(cursors.slice(0, 7)).toEqual([0, 0, 1, 1, 2, 2, 3]);
      expect(rig.net.calls).toHaveLength(T.roundsMax);
      expect(tab.status()).toEqual({ state: 'retrying', why: 'stalled', at: START + T.stuckWaitMs });
    }));

  it.each([
    { name: '位置が進まない', step: 0, first: 3, later: 2 },
    { name: '位置は進むが、終わらない', step: 1, first: T.roundsMax, later: T.roundsMax },
  ])(
    '19g. $name サーバー：7 分ごとに、読み込み直し（新しいタブ）・2つのタブの引き取り合い・wake・poke・pause と resume を、はさんでも、要求は、stuckWaitMs ごとの1回りだけ（24 時間）',
    ({ step, first, later }) =>
      scene(async (rig) => {
        const storage = rig.storage();
        const front = rig.tab(storage);
        const back = rig.tab(storage, { shown: false });
        rig.net.always = endless(step);
        front.runner.start();
        back.runner.start();
        await rig.advance(0);
        const seen = await churn(rig, storage, front, back, DAY - 1);
        expect(perTime(rig.net)).toEqual([
          [0, first],
          [6 * HOUR, later],
          [12 * HOUR, later],
          [18 * HOUR, later],
        ]);
        expect(rig.net.calls).toHaveLength(first + 3 * later);
        // 引き取り合いと、読み込み直しが、何度も起きた。
        expect(seen.reloads).toBeGreaterThan(60);
        expect(storage.locks.takes).toBeGreaterThan(100);
        expect(seen.front.status()).toEqual({ state: 'retrying', why: 'stalled', at: START + 4 * T.stuckWaitMs });
        expect(seen.back.status()).toEqual({ state: 'standby' });
      }),
    120_000,
  );
});

/**
 * `span` だけ、時刻を進める。そのあいだ、7 分ごとに、同じ保存を開いた2つのタブ（画面に出ている `front` と、裏の `back`）で、
 * きっかけ（wake・poke・pause と resume）・読み込み直し（タブを stop して、同じ保存の、新しいタブを start）・引き取り合いを、順に、はさむ。
 */
async function churn(
  rig: Rig,
  storage: Storage,
  front: Tab,
  back: Tab,
  span: number,
): Promise<{ readonly front: Tab; readonly back: Tab; readonly reloads: number }> {
  const end = rig.clock.now() + span;
  const every = 7 * 60_000;
  let reloads = 0;
  const swap = (): void => {
    [front, back] = [back, front];
    front.shown = true;
    back.shown = false;
  };
  for (let index = 0; rig.clock.now() + every < end; index++) {
    const step = index % 6;
    if (step === 0) {
      front.runner.wake();
      front.runner.poke();
    } else if (step === 1) {
      await front.runner.stop();
      front = rig.tab(storage);
      front.runner.start();
      reloads += 1;
    } else if (step === 2) {
      swap();
      front.runner.wake();
    } else if (step === 3) {
      front.runner.pause();
      front.runner.wake();
      front.runner.poke();
      front.runner.resume();
      back.runner.wake();
      back.runner.poke();
    } else if (step === 4) {
      swap();
      front.runner.poke();
    } else {
      await back.runner.stop();
      back = rig.tab(storage, { shown: false });
      back.runner.start();
      reloads += 1;
    }
    await rig.advance(every);
  }
  await rig.advance(end - rig.clock.now());
  return { front, back, reloads };
}

/** 決まった時刻までの待ちになる答え（サーバーが、1 時間は受けない・位置の進まないサーバー・要求を、受け取らずに断るサーバー）と、その待ち。 */
const HELD = [
  { label: 'busy', why: 'busy', wait: HOUR, answer: busyFor(HOUR) },
  { label: 'stalled（進まない）', why: 'stalled', wait: T.stuckWaitMs, answer: endless(0) },
  { label: 'stalled（断られた）', why: 'stalled', wait: T.stuckWaitMs, answer: rejected },
] as const;

describe('同期を回す仕掛け：決まった時刻までの待ち（busy・進まない1回り）', () => {
  it.each(HELD)(
    '20a. $label：pause → resume でも、すぐには試さない（様子は、同じ時刻の retrying）。止めているあいだに、時刻が過ぎていたら、resume で、すぐ試す',
    ({ why, wait, answer }) =>
      scene(async (rig) => {
        const tab = rig.tab(rig.storage());
        rig.net.always = answer;
        tab.runner.start();
        await rig.advance(0);
        rig.net.always = null;
        const held: SyncStatus = { state: 'retrying', why, at: START + wait };
        expect(tab.status()).toEqual(held);
        const calls = rig.net.calls.length;
        tab.runner.pause();
        expect(tab.status()).toEqual({ state: 'paused' });
        await rig.advance(wait / 2);
        tab.runner.resume();
        expect(tab.status()).toEqual(held);
        await rig.advance(0);
        expect(rig.net.calls).toHaveLength(calls);
        // 止めて戻すのを、くり返しても、wake・poke でも、時刻までは、試さない。
        tab.runner.pause();
        tab.runner.resume();
        tab.runner.wake();
        tab.runner.poke();
        await rig.advance(wait / 2 - 1);
        expect(rig.net.calls).toHaveLength(calls);
        expect(tab.status()).toEqual(held);
        await rig.advance(1);
        expect(rig.net.calls).toHaveLength(calls + 1);
        expect(tab.status()).toEqual(ready(START + wait));
        // もう一度、待ちになって、止めているあいだに、その時刻が過ぎた。
        rig.net.always = answer;
        tab.runner.poke();
        await rig.advance(T.pokeDelayMs);
        rig.net.always = null;
        const until = rig.clock.now() + wait;
        expect(tab.status()).toEqual({ state: 'retrying', why, at: until });
        const again = rig.net.calls.length;
        tab.runner.pause();
        await rig.advance(wait);
        expect(rig.net.calls).toHaveLength(again);
        tab.runner.resume();
        await rig.advance(0);
        expect(rig.net.calls).toHaveLength(again + 1);
        expect(rig.net.calls.at(-1)?.at).toBe(until);
        expect(tab.status()).toEqual(ready(until));
      }),
  );

  it.each(HELD.flatMap((held) => (['wake', 'poke'] as const).map((how) => ({ ...held, how }))))(
    '20b. $label：ほかのタブが、持ち主を引き取っても（$how）、時刻までは、どのタブも、要求を出さない。引き取り返しても、同じ時刻を待つ',
    ({ why, wait, answer, how }) =>
      scene(async (rig) => {
        const storage = rig.storage();
        const a = rig.tab(storage);
        const b = rig.tab(storage, { shown: false });
        rig.net.always = answer;
        a.runner.start();
        await rig.advance(0);
        rig.net.always = null;
        b.runner.start();
        await rig.advance(0);
        const held: SyncStatus = { state: 'retrying', why, at: START + wait };
        expect(a.status()).toEqual(held);
        const calls = rig.net.calls.length;
        // b が、引き取る。保存に残った待ちを読んで、要求を出さずに、同じ時刻まで待つ（様子は、いったん ready を通る）。
        a.shown = false;
        b.shown = true;
        b.runner[how]();
        await rig.advance(T.pokeDelayMs);
        expect(storage.locks.takes).toBe(2);
        expect(rig.net.calls).toHaveLength(calls);
        expect(b.status()).toEqual(held);
        expect(b.statuses).toEqual([{ state: 'standby' }, ready(null), held]);
        expect(a.status()).toEqual({ state: 'standby' });
        expect(rig.clock.planned()).toEqual([START + wait]);
        // a が、引き取り返す。待ちは、同じ時刻のまま。
        await rig.advance(wait / 2);
        b.shown = false;
        a.shown = true;
        a.runner[how]();
        await rig.advance(T.pokeDelayMs);
        expect(storage.locks.takes).toBe(3);
        expect(a.status()).toEqual(held);
        expect(b.status()).toEqual({ state: 'standby' });
        await rig.advance(wait / 2 - 2 * T.pokeDelayMs - 1);
        expect(rig.net.calls).toHaveLength(calls);
        await rig.advance(1);
        expect(rig.net.calls).toHaveLength(calls + 1);
        expect(rig.net.calls.at(-1)?.from).toBe(a.name);
        expect(a.status()).toEqual(ready(START + wait));
        expect(await a.store.state()).toEqual({ syncedAt: START + wait, held: null });
      }),
  );

  it.each(HELD.flatMap((held) => (['start し直し', '読み込み直し'] as const).map((how) => ({ ...held, how }))))(
    '20c. $label：$how のあとも、待ちは残る（時刻までは、要求を出さない。様子は、同じ時刻の retrying）。時刻が来たら、試す',
    ({ why, wait, answer, how }) =>
      scene(async (rig) => {
        const storage = rig.storage();
        const first = rig.tab(storage);
        rig.net.always = answer;
        first.runner.start();
        await rig.advance(0);
        rig.net.always = null;
        const held: SyncStatus = { state: 'retrying', why, at: START + wait };
        expect(first.status()).toEqual(held);
        expect(await first.store.state()).toEqual({ syncedAt: null, held: { why, until: START + wait } });
        const calls = rig.net.calls.length;
        await rig.advance(wait / 2);
        await first.runner.stop();
        // 読み込み直しは、同じ保存を開いた、新しいタブ（新しい入れ物と、新しい仕掛け）。
        const tab = how === '読み込み直し' ? rig.tab(storage) : first;
        const seen = tab.statuses.length;
        tab.runner.start();
        await rig.advance(0);
        expect(rig.net.calls).toHaveLength(calls);
        expect(tab.status()).toEqual(held);
        expect(tab.statuses.slice(seen)).toEqual([{ state: 'standby' }, ready(null), held]);
        expect(rig.clock.planned()).toEqual([START + wait]);
        // 止めて戻しても・wake・poke でも、時刻までは、試さない。
        tab.runner.pause();
        tab.runner.resume();
        tab.runner.wake();
        tab.runner.poke();
        await rig.advance(wait / 2 - 1);
        expect(rig.net.calls).toHaveLength(calls);
        await rig.advance(1);
        expect(rig.net.calls).toHaveLength(calls + 1);
        expect(tab.status()).toEqual(ready(START + wait));
        expect(await tab.store.state()).toEqual({ syncedAt: START + wait, held: null });
      }),
  );

  it.each(HELD)('20e. $label：どれかのタブが、1回りを済ませたら、待ちは消える（待っていたタブが、持ち主に戻ると、すぐ回る）', ({ why, wait, answer }) =>
    scene(async (rig) => {
      const storage = rig.storage();
      const a = rig.tab(storage);
      const b = rig.tab(storage, { shown: false });
      rig.net.always = answer;
      a.runner.start();
      await rig.advance(0);
      rig.net.always = null;
      b.runner.start();
      await rig.advance(0);
      expect(a.status()).toEqual({ state: 'retrying', why, at: START + wait });
      // b が、引き取って、すぐ試す（本人が「今すぐ試す」を選んだ）。済んで、待ちが消える。
      await rig.advance(wait / 4);
      a.shown = false;
      b.shown = true;
      b.runner.retry();
      await rig.advance(0);
      const done = START + wait / 4;
      expect(b.status()).toEqual(ready(done));
      expect(await b.store.state()).toEqual({ syncedAt: done, held: null });
      // a が、引き取り返す。待ちは、もう無いので、すぐ1回りする（a が覚えていた時刻は、使わない）。
      const calls = rig.net.calls.length;
      await rig.advance(wait / 4);
      b.shown = false;
      a.shown = true;
      a.runner.wake();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(calls + 1);
      expect(a.status()).toEqual(ready(START + wait / 2));
      expect(rig.clock.planned()).toEqual([]);
    }));

  it.each([
    { ahead: Math.max(T.busyMaxMs, T.stuckWaitMs) + 1, waits: false },
    { ahead: Math.max(T.busyMaxMs, T.stuckWaitMs), waits: true },
    { ahead: 1, waits: true },
    { ahead: 0, waits: false },
    { ahead: -1, waits: false },
    { ahead: -DAY, waits: false },
  ])('20f. 保存に残っていた待ちの時刻が、$ahead ミリ秒先：待つのは、今より先で、いちばん長い待ち（6 時間）以内のときだけ（待つ：$waits）', ({ ahead, waits }) =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = rig.tab(storage);
      await tab.store.settle({ syncedAt: START - HOUR, held: { why: 'busy', until: START + ahead } });
      tab.runner.start();
      await rig.advance(0);
      if (waits) {
        expect(rig.net.calls).toHaveLength(0);
        expect(tab.status()).toEqual({ state: 'retrying', why: 'busy', at: START + ahead });
        expect(rig.clock.planned()).toEqual([START + ahead]);
        // 待ちを読んだだけでは、覚えを書き換えない。
        expect(tab.settles).toEqual([]);
        await rig.advance(ahead);
      }
      const done = START + (waits ? ahead : 0);
      expect(rig.net.calls.map((call) => call.at)).toEqual([done]);
      expect(tab.status()).toEqual(ready(done));
      expect(await tab.store.state()).toEqual({ syncedAt: done, held: null });
    }));

  it('20f. 保存に残っていた待ちの理由（stalled）も、そのまま、様子に出す', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      await tab.store.settle({ held: { why: 'stalled', until: START + HOUR } });
      tab.runner.start();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(0);
      expect(tab.status()).toEqual({ state: 'retrying', why: 'stalled', at: START + HOUR });
      await rig.advance(HOUR);
      expect(tab.status()).toEqual(ready(START + HOUR));
    }));

  it.each([
    { end: 'ready', synced: true, held: null },
    { end: 'quota', synced: true, held: null },
    { end: 'unreadable', synced: false, held: null },
    { end: 'offline', synced: false, held: null },
    { end: 'unusable', synced: false, held: null },
    { end: 'busy', synced: false, held: 'busy' },
    { end: 'stuck', synced: false, held: 'stalled' },
    { end: 'rejected', synced: false, held: 'stalled' },
    { end: 'signed-out', synced: false, held: null },
    { end: 'not-admitted', synced: false, held: null },
    { end: 'suspended', synced: false, held: null },
    { end: 'unlinked', synced: false, held: null },
    { end: 'reload', synced: false, held: null },
  ] as const)('20g. 済んだ時刻（syncedAt）を書くのは、1回りが済んだとき（ready・blocked: quota）だけ（$end で終わる：書く $synced）', ({ end, synced, held }) =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      tab.runner.start();
      await rig.advance(0);
      expect(tab.settles).toEqual([{ syncedAt: START, held: null }]);
      // 間を空けて、もう1回り。その終わり方で、覚えが、どう変わるか。
      await rig.advance(T.wakeGapMs);
      const now = rig.clock.now();
      const answers: Record<Exclude<typeof end, 'quota' | 'ready' | 'stuck'>, Answerer> = {
        unreadable,
        offline,
        unusable,
        busy: busyFor(HOUR),
        rejected,
        'signed-out': () => ({ type: 'signed-out' }),
        'not-admitted': () => ({ type: 'not-admitted' }),
        suspended: () => ({ type: 'suspended' }),
        unlinked: () => ({ type: 'unlinked' }),
        reload: () => ({ type: 'answer', body: { status: 'reload' } }),
      };
      if (end === 'quota') {
        // 送る1件が、保存量の上限で入らない。
        rig.net.quota = { totalBytes: rig.net.server.meta.bytes + 1, itemBytes: 10_000 };
        await tab.store.edit('note', 'a', N('a'));
      } else if (end === 'stuck') rig.net.always = endless(0);
      else if (end !== 'ready') rig.net.next.push(answers[end]);
      tab.runner.wake();
      await rig.advance(0);
      rig.net.always = null;
      const until = end === 'busy' ? now + HOUR : now + T.stuckWaitMs;
      expect(await tab.store.state()).toEqual({
        syncedAt: synced ? now : START,
        held: held === null ? null : { why: held, until },
      });
      expect(tab.settles.slice(1)).toEqual(synced ? [{ syncedAt: now, held: null }] : held === null ? [] : [{ held: { why: held, until } }]);
      if (end === 'quota') expect(tab.status()).toEqual({ state: 'blocked', why: 'quota' });
    }));

  /** 入れ物の覚えの読み書きを、1回、失敗させる。 */
  const failOnce = (tab: Tab, which: 'state' | 'settle'): Error => {
    const thrown = new Error(`${which} を読み書きできない`);
    tab.before[which].push(async () => {
      await tick();
      throw thrown;
    });
    return thrown;
  };

  it('20h. 覚えを読めなかったら（state が投げた）：retrying（store）。要求は出さない。ふつうの失敗と同じに、retryFirstMs のあとに、やり直す', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      failOnce(tab, 'state');
      tab.runner.start();
      await rig.advance(0);
      expect(tab.status()).toEqual({ state: 'retrying', why: 'store', at: START + T.retryFirstMs });
      expect(rig.net.calls).toHaveLength(0);
      await rig.advance(T.retryFirstMs);
      expect(tab.status()).toEqual(ready(START + T.retryFirstMs));
      expect(await tab.store.state()).toEqual({ syncedAt: START + T.retryFirstMs, held: null });
    }));

  it.each(['ready', 'quota'] as const)(
    '20h. 済んだことを、覚えに書けなかったら（settle が投げた）：1回りの結果（%s）は、そのまま。誤りは console.error に出す。保存の覚えは、前のまま',
    (end) =>
      scene(async (rig) => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const tab = rig.tab(rig.storage());
        if (end === 'quota') {
          rig.net.quota = { totalBytes: rig.net.server.meta.bytes + 1, itemBytes: 10_000 };
          await tab.store.edit('note', 'a', N('a'));
        }
        const thrown = failOnce(tab, 'settle');
        tab.runner.start();
        await rig.advance(0);
        expect(tab.status()).toEqual(end === 'ready' ? ready(START) : { state: 'blocked', why: 'quota' });
        expect(tab.statuses.filter((status) => status.state === 'retrying')).toEqual([]);
        expect(tab.settles).toEqual([{ syncedAt: START, held: null }]);
        expect(error.mock.calls).toEqual([[thrown]]);
        expect(await tab.store.state()).toEqual({ syncedAt: null, held: null });
        // やり直しを、予定しない。
        expect(rig.clock.planned()).toEqual([]);
        const calls = rig.net.calls.length;
        await rig.advance(T.wakeGapMs);
        expect(rig.net.calls).toHaveLength(calls);
      }),
  );

  it.each(HELD)(
    '20h. $label の待ちを、覚えに書けなかったら：このタブは、その時刻まで待つ（様子は retrying・$why ・同じ at。store にしない）。誤りは console.error に出す',
    ({ why, wait, answer }) =>
      scene(async (rig) => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const tab = rig.tab(rig.storage());
        const thrown = failOnce(tab, 'settle');
        rig.net.always = answer;
        tab.runner.start();
        await rig.advance(0);
        rig.net.always = null;
        const calls = rig.net.calls.length;
        expect(tab.status()).toEqual({ state: 'retrying', why, at: START + wait });
        expect(error.mock.calls).toEqual([[thrown]]);
        // 保存には、残っていない（このタブの中だけの待ち）。
        expect(await tab.store.state()).toEqual({ syncedAt: null, held: null });
        expect(rig.clock.planned()).toEqual([START + wait]);
        // 止めて戻しても・wake・poke でも、時刻までは、試さない。
        tab.runner.pause();
        tab.runner.resume();
        tab.runner.wake();
        tab.runner.poke();
        await rig.advance(wait - 1);
        expect(rig.net.calls).toHaveLength(calls);
        await rig.advance(1);
        expect(rig.net.calls).toHaveLength(calls + 1);
        expect(tab.status()).toEqual(ready(START + wait));
        expect(await tab.store.state()).toEqual({ syncedAt: START + wait, held: null });
      }),
  );

  it('20h. retry の1回りが済んだのに、覚えに書けなかったら：保存に残った古い待ちを、次の（retry でない）1回りは、その時刻まで守る', () =>
    scene(async (rig) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const tab = rig.tab(rig.storage());
      const held = { why: 'busy', until: START + HOUR } as const;
      await tab.store.settle({ held });
      tab.runner.start();
      await rig.advance(1000);
      expect(rig.net.calls).toHaveLength(0);
      const thrown = failOnce(tab, 'settle');
      tab.runner.retry();
      await rig.advance(0);
      expect(rig.net.calls.map((call) => call.at)).toEqual([START + 1000]);
      expect(tab.status()).toEqual(ready(START + 1000));
      expect(error.mock.calls).toEqual([[thrown]]);
      expect(await tab.store.state()).toEqual({ syncedAt: null, held });
      // 手元で書いた。次の1回りは、保存に残った待ちを読んで、要求を出さずに、その時刻まで待つ。
      await tab.store.edit('note', 'a', N('a'));
      await rig.advance(T.pokeDelayMs);
      expect(rig.net.calls).toHaveLength(1);
      expect(tab.status()).toEqual({ state: 'retrying', why: 'busy', at: START + HOUR });
      await rig.advance(HOUR - 1000 - T.pokeDelayMs);
      expect(rig.net.calls.map((call) => call.at)).toEqual([START + 1000, START + HOUR]);
      expect(tab.status()).toEqual(ready(START + HOUR));
      expect(await tab.store.state()).toEqual({ syncedAt: START + HOUR, held: null });
    }));

  it.each((['offline', 'stalled', 'store'] as const).flatMap((why) => (['wake', 'pause → resume'] as const).map((how) => ({ why, how }))))(
    '20d. ふつうの失敗（$why）の待ちは、$how で、すぐ試す',
    ({ why, how }) =>
      scene(async (rig) => {
        const tab = rig.tab(rig.storage());
        if (why === 'offline') rig.net.next.push(offline);
        else if (why === 'stalled') rig.net.next.push(unusable);
        else {
          tab.before.outgoing.push(async () => {
            await tick();
            throw new Error('読み書きできない');
          });
        }
        tab.runner.start();
        await rig.advance(0);
        expect(tab.status()).toEqual({ state: 'retrying', why, at: START + T.retryFirstMs });
        const calls = rig.net.calls.length;
        if (how === 'wake') tab.runner.wake();
        else {
          tab.runner.pause();
          tab.runner.resume();
        }
        await rig.advance(0);
        expect(rig.net.calls).toHaveLength(calls + 1);
        expect(tab.status()).toEqual(ready(START));
      }),
  );
});

describe('同期を回す仕掛け：回っている最中のきっかけ・引き取りの待ち・様子の聞き手', () => {
  it('21a. 回っている最中の wake は、何もしない（終わったあとで、もう1回りしない）。poke は、終わったあとで、すぐ、もう1回りする', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      let open = (): void => {};
      const gate = async (): Promise<void> =>
        new Promise((resolve) => {
          open = resolve;
        });
      // 最初の1回り（前の1回りが無いので、間の空いた wake と同じ）の最中に、画面に戻った。
      tab.before.incoming.push(gate);
      tab.runner.start();
      await rig.advance(0);
      expect(tab.status()).toEqual({ state: 'syncing' });
      tab.runner.wake();
      open();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(1);
      expect(tab.status()).toEqual(ready(START));
      expect(rig.clock.planned()).toEqual([]);
      // 間が空いたあとの1回りの最中に、書いた（poke）。wake は、やはり何もしない。
      await rig.advance(T.wakeGapMs);
      tab.before.incoming.push(gate);
      tab.runner.wake();
      await rig.advance(0);
      expect(tab.status()).toEqual({ state: 'syncing' });
      tab.runner.poke();
      tab.runner.wake();
      open();
      await rig.advance(0);
      const at = START + T.wakeGapMs;
      expect(rig.net.calls.map((call) => call.at)).toEqual([START, at, at]);
      expect(tab.status()).toEqual(ready(at));
      expect(rig.clock.planned()).toEqual([]);
    }));

  it.each([
    { why: 'offline', wait: T.retryFirstMs, answer: offline, after: [] },
    { why: 'stalled', wait: T.retryFirstMs, answer: unusable, after: [] },
    // 位置の進まない答えのあと、同じ要求を、1回だけ出し直す（その答えも、進まない）。
    { why: 'stalled', wait: T.stuckWaitMs, answer: endless(0), after: [endless(0)] },
  ] as const)('21b. 失敗で終わる1回り（$why で、待ち $wait ミリ秒）の最中に poke が来ても、終わったあとで、すぐには、やり直さない', ({ why, wait, answer, after }) =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      tab.runner.start();
      await rig.advance(0);
      let open = (): void => {};
      const opened = new Promise<void>((resolve) => {
        open = resolve;
      });
      rig.net.next.push(async (request, signal) => {
        await opened;
        return answer(request, signal);
      }, ...after);
      await rig.advance(T.wakeGapMs);
      tab.runner.wake();
      await rig.advance(0);
      expect(tab.status()).toEqual({ state: 'syncing' });
      tab.runner.poke();
      open();
      await rig.advance(0);
      const now = rig.clock.now();
      const calls = 2 + after.length;
      expect(tab.status()).toEqual({ state: 'retrying', why, at: now + wait });
      expect(rig.net.calls).toHaveLength(calls);
      await rig.advance(wait - 1);
      expect(rig.net.calls).toHaveLength(calls);
      await rig.advance(1);
      expect(rig.net.calls).toHaveLength(calls + 1);
      expect(tab.status()).toEqual(ready(now + wait));
    }));

  it.each([
    { first: 'poke', second: 'wake', wait: T.pokeDelayMs },
    { first: 'poke', second: 'poke', wait: T.pokeDelayMs },
    { first: 'wake', second: 'poke', wait: 0 },
    { first: 'wake', second: 'wake', wait: 0 },
  ] as const)(
    '21c. 待っている、画面に出ているタブ：$first で引き取り、引き取っている最中に $second が来ても、引き取りは1回。引き取ってから $wait ミリ秒あとに、1回りする',
    ({ first, second, wait }) =>
      scene(async (rig) => {
        const storage = rig.storage();
        const a = rig.tab(storage);
        const b = rig.tab(storage, { shown: false });
        a.runner.start();
        await rig.advance(0);
        b.runner.start();
        await rig.advance(T.wakeGapMs);
        b.shown = true;
        const at = rig.clock.now();
        b.runner[first]();
        b.runner[second]();
        await rig.advance(T.pokeDelayMs);
        expect(storage.locks.takes).toBe(2);
        expect(rig.net.from(b).map((call) => call.at)).toEqual([at + wait]);
        expect(b.status()).toEqual(ready(at + wait));
        expect(a.status()).toEqual({ state: 'standby' });
      }),
  );

  it.each(['pause', 'stop'] as const)('21d. 様子の聞き手が、syncing を聞いた、その場で %s したら、その要求は出さない', (how) =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      tab.runner.start();
      await rig.advance(0);
      let stopping = Promise.resolve();
      const off = tab.runner.subscribe((status) => {
        if (status.state !== 'syncing') return;
        if (how === 'pause') tab.runner.pause();
        else stopping = tab.runner.stop();
      });
      await tab.store.edit('note', 'a', N('a'));
      await rig.advance(T.pokeDelayMs);
      await stopping;
      off();
      expect(rig.net.calls).toHaveLength(1);
      expect(tab.status()).toEqual({ state: how === 'pause' ? 'paused' : 'stopped' });
      expect(tab.statuses.slice(-2)).toEqual([{ state: 'syncing' }, { state: how === 'pause' ? 'paused' : 'stopped' }]);
      await rig.advance(T.wakeGapMs);
      expect(rig.net.calls).toHaveLength(1);
      if (how === 'pause') tab.runner.resume();
      else tab.runner.start();
      await rig.advance(0);
      expect(rig.net.calls.map((call) => call.request.batch)).toEqual([0, 1]);
      expect(tab.status()).toEqual(ready(rig.clock.now()));
      expect(await tab.store.unsent()).toBe(0);
    }));

  it.each(['pause', 'stop'] as const)(
    '21e. 聞き手が、syncing を聞いた、その場で %s したら、あとの聞き手に、古い様子（syncing）を、あとから渡さない',
    (how) =>
      scene(async (rig) => {
        const tab = rig.tab(rig.storage());
        tab.runner.start();
        await rig.advance(0);
        let stopping = Promise.resolve();
        const offFirst = tab.runner.subscribe((status) => {
          if (status.state !== 'syncing') return;
          if (how === 'pause') tab.runner.pause();
          else stopping = tab.runner.stop();
        });
        // あとから聞き始めた聞き手（呼ばれる順も、あと）。
        const heard: SyncStatus[] = [];
        const offSecond = tab.runner.subscribe((status) => {
          heard.push(status);
        });
        await tab.store.edit('note', 'a', N('a'));
        await rig.advance(T.pokeDelayMs);
        await stopping;
        offFirst();
        offSecond();
        // 最後に聞いた様子が、今の様子と、食い違わない。
        expect(heard).toEqual([{ state: how === 'pause' ? 'paused' : 'stopped' }]);
        expect(tab.status()).toEqual(heard[0]);
      }),
  );
});

/** retry で破る待ちの作り方。`読み込み直し` は、busy の待ちを残して、同じ保存の、新しいタブを start する。 */
const WAITS = [
  { name: 'offline', why: 'offline', wait: T.retryFirstMs },
  { name: 'unusable', why: 'stalled', wait: T.retryFirstMs },
  { name: 'store', why: 'store', wait: T.retryFirstMs },
  { name: 'busy', why: 'busy', wait: HOUR },
  { name: 'stuck', why: 'stalled', wait: T.stuckWaitMs },
  { name: '読み込み直し', why: 'busy', wait: HOUR },
] as const;

/** `name` の待ちにした、画面に出ているタブ（持ち主）。 */
async function waiting(rig: Rig, storage: Storage, name: (typeof WAITS)[number]['name']): Promise<Tab> {
  const tab = rig.tab(storage);
  if (name === 'offline') rig.net.next.push(offline);
  else if (name === 'unusable') rig.net.next.push(unusable);
  else if (name === 'stuck') rig.net.next.push(endless(0), endless(0), endless(0));
  else if (name === 'store') {
    tab.before.outgoing.push(async () => {
      await tick();
      throw new Error('読み書きできない');
    });
  } else rig.net.next.push(busyFor(HOUR));
  tab.runner.start();
  await rig.advance(0);
  if (name !== '読み込み直し') return tab;
  await tab.runner.stop();
  const again = rig.tab(storage);
  again.runner.start();
  await rig.advance(0);
  return again;
}

describe('同期を回す仕掛け：本人が「今すぐ試す」を選んだ（retry）', () => {
  it.each(WAITS)('22a. $name の待ち（retrying・$why ）：retry で、待たずに、すぐ1回りする。済んだら、待ちは消える', ({ name, why, wait }) =>
    scene(async (rig) => {
      const tab = await waiting(rig, rig.storage(), name);
      expect(tab.status()).toEqual({ state: 'retrying', why, at: START + wait });
      const calls = rig.net.calls.length;
      await rig.advance(1000);
      expect(rig.net.calls).toHaveLength(calls);
      tab.runner.retry();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(calls + 1);
      expect(rig.net.calls.at(-1)?.at).toBe(START + 1000);
      expect(tab.status()).toEqual(ready(START + 1000));
      expect(await tab.store.state()).toEqual({ syncedAt: START + 1000, held: null });
      expect(rig.clock.planned()).toEqual([]);
    }));

  it('22a. 待っていないときの retry も、すぐ1回りする（wake と違い、前の1回りからの間を見ない）。続けて呼んでも、1回り', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      tab.runner.start();
      await rig.advance(1000);
      tab.runner.wake();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(1);
      tab.runner.retry();
      tab.runner.retry();
      tab.runner.retry();
      await rig.advance(0);
      expect(rig.net.calls.map((call) => call.at)).toEqual([START, START + 1000]);
      expect(tab.status()).toEqual(ready(START + 1000));
    }));

  /**
   * 回っている最中に retry して、その1回りが `answer` で終わる（`store` なら、答えを書くときに、入れ物が投げる）。
   * そのあとで、待たずに、もう1回り（模型のサーバー）して、済む。
   */
  const retriedWhileRunning =
    ({ answer, after }: { readonly answer: Answerer | 'store' | null; readonly after: readonly Answerer[] }) =>
    () =>
      scene(async (rig) => {
        const tab = rig.tab(rig.storage());
        tab.runner.start();
        await rig.advance(T.wakeGapMs);
        let open = (): void => {};
        const opened = new Promise<void>((resolve) => {
          open = resolve;
        });
        rig.net.next.push(async (request, signal) => {
          await opened;
          return answer === null || answer === 'store' ? rig.net.serve(request) : answer(request, signal);
        }, ...after);
        if (answer === 'store') {
          tab.before.incoming.push(async () => {
            await tick();
            throw new Error('読み書きできない');
          });
        }
        tab.runner.wake();
        await rig.advance(0);
        expect(tab.status()).toEqual({ state: 'syncing' });
        tab.runner.retry();
        open();
        await rig.advance(0);
        const now = rig.clock.now();
        expect(rig.net.calls).toHaveLength(1 + 1 + after.length + 1);
        expect(rig.net.calls.at(-1)?.at).toBe(now);
        expect(tab.status()).toEqual(ready(now));
        // あいだに、やり直しの待ち（retrying）を出さない。
        expect(tab.statuses.filter((status) => status.state === 'retrying')).toEqual([]);
        expect(await tab.store.state()).toEqual({ syncedAt: now, held: null });
      });

  it.each([
    { name: '済んだ', answer: null, after: [] },
    { name: 'busy', answer: busyFor(HOUR), after: [] },
    { name: '進まない1回り', answer: endless(0), after: [endless(0)] },
    { name: '届かない', answer: offline, after: [] },
    { name: '入れ物の失敗', answer: 'store', after: [] },
  ] as const)('22b. 回っている最中の retry：終わったあとで、待たずに、もう1回りする（その1回りも、待ちを見ない）。回っていた1回りが「$name 」で終わっても', (setup) =>
    retriedWhileRunning(setup)());

  it('22b. 回っている最中の retry のあと、その1回りが届かずに終わっても、続けて失敗した数に、数えない（次の1回りも届かなければ、1回めの待ち）', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      tab.runner.start();
      await rig.advance(T.wakeGapMs);
      let open = (): void => {};
      const opened = new Promise<void>((resolve) => {
        open = resolve;
      });
      rig.net.next.push(async () => {
        await opened;
        return { type: 'offline' };
      }, offline);
      tab.runner.wake();
      await rig.advance(0);
      tab.runner.retry();
      open();
      await rig.advance(0);
      const now = rig.clock.now();
      expect(rig.net.calls).toHaveLength(3);
      expect(tab.status()).toEqual({ state: 'retrying', why: 'offline', at: now + T.retryFirstMs });
      await rig.advance(T.retryFirstMs);
      expect(tab.status()).toEqual(ready(now + T.retryFirstMs));
    }));

  it('22c. 持ち主でない、画面に出ているタブの retry：持ち主を引き取って、すぐ1回りする（保存に残った待ちを、見ない）', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const a = await waiting(rig, storage, 'busy');
      const b = rig.tab(storage, { shown: false });
      b.runner.start();
      await rig.advance(1000);
      const [calls, takes] = [rig.net.calls.length, storage.locks.takes];
      a.shown = false;
      b.shown = true;
      b.runner.retry();
      await rig.advance(0);
      expect(storage.locks.takes).toBe(takes + 1);
      expect(rig.net.calls).toHaveLength(calls + 1);
      expect(rig.net.from(b).map((call) => call.at)).toEqual([START + 1000]);
      expect(b.status()).toEqual(ready(START + 1000));
      expect(a.status()).toEqual({ state: 'standby' });
      expect(await b.store.state()).toEqual({ syncedAt: START + 1000, held: null });
    }));

  it('22d. 裏のタブ（引き取れない）の retry は、何もしない（知らせも鳴らさない）。あとで持ち主になっても、待ちを破らない', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const a = await waiting(rig, storage, 'busy');
      const b = rig.tab(storage, { shown: false });
      b.runner.start();
      await rig.advance(1000);
      const [calls, takes, rings] = [rig.net.calls.length, storage.locks.takes, storage.hall.rings];
      b.runner.retry();
      await rig.advance(0);
      expect([rig.net.calls.length, storage.locks.takes, storage.hall.rings]).toEqual([calls, takes, rings]);
      expect(b.status()).toEqual({ state: 'standby' });
      // 持ち主が、閉じた。b が持ち主になるが、待ちは、そのまま。
      await a.runner.stop();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(calls);
      expect(b.status()).toEqual({ state: 'retrying', why: 'busy', at: START + HOUR });
      await rig.advance(HOUR - 1001);
      expect(rig.net.calls).toHaveLength(calls);
      await rig.advance(1);
      expect(rig.net.from(b).map((call) => call.at)).toEqual([START + HOUR]);
    }));

  it.each(['pause', 'signed-out', 'start の前', 'stop のあと'] as const)('22e. %s は、retry で、何もしない', (how) =>
    scene(async (rig) => {
      const storage = rig.storage();
      const held: SyncStatus = { state: 'retrying', why: 'busy', at: START + HOUR };
      if (how === 'start の前') {
        const tab = rig.tab(storage);
        await tab.store.settle({ held: { why: 'busy', until: START + HOUR } });
        tab.runner.retry();
        tab.runner.start();
        await rig.advance(0);
        expect(rig.net.calls).toHaveLength(0);
        expect(tab.status()).toEqual(held);
        return;
      }
      if (how === 'signed-out') {
        const tab = rig.tab(storage);
        rig.net.next.push(() => ({ type: 'signed-out' }));
        tab.runner.start();
        await rig.advance(1000);
        const takes = storage.locks.takes;
        tab.runner.retry();
        await rig.advance(0);
        expect(rig.net.calls).toHaveLength(1);
        expect(storage.locks.takes).toBe(takes);
        expect(tab.status()).toEqual({ state: 'blocked', why: 'signed-out' });
        return;
      }
      const tab = await waiting(rig, storage, 'busy');
      await rig.advance(1000);
      if (how === 'pause') {
        tab.runner.pause();
        tab.runner.retry();
        await rig.advance(0);
        expect(tab.status()).toEqual({ state: 'paused' });
        tab.runner.resume();
        await rig.advance(0);
        expect(rig.net.calls).toHaveLength(1);
        expect(tab.status()).toEqual(held);
        await rig.advance(HOUR - 1000);
        expect(rig.net.calls.map((call) => call.at)).toEqual([START, START + HOUR]);
      } else {
        await tab.runner.stop();
        tab.runner.retry();
        await rig.advance(0);
        expect(rig.net.calls).toHaveLength(1);
        expect(tab.status()).toEqual({ state: 'stopped' });
        expect(rig.clock.planned()).toEqual([]);
      }
    }));

  it.each([
    { name: '位置が進まない', answer: endless(0), per: 2, why: 'stalled', wait: T.stuckWaitMs },
    { name: '位置は進むが、終わらない', answer: endless(1), per: T.roundsMax, why: 'stalled', wait: T.stuckWaitMs },
    { name: 'busy の', answer: busyFor(HOUR), per: 1, why: 'busy', wait: HOUR },
  ] as const)(
    '22f. $name サーバー：retry 1回につき、要求は $per 回。待ちを見ないのは、その1回りだけ（また待ちになれば、新しい待ちを、保存に書く）',
    ({ answer, per, why, wait }) =>
      scene(async (rig) => {
        const storage = rig.storage();
        const tab = rig.tab(storage);
        rig.net.always = answer;
        tab.runner.start();
        await rig.advance(0);
        let calls = rig.net.calls.length;
        for (let index = 0; index < 3; index++) {
          await rig.advance(10 * 60_000);
          const now = rig.clock.now();
          tab.runner.retry();
          tab.runner.retry();
          await rig.advance(0);
          expect(rig.net.calls.length - calls).toBe(per);
          calls = rig.net.calls.length;
          expect(tab.status()).toEqual({ state: 'retrying', why, at: now + wait });
          expect(await tab.store.state()).toEqual({ syncedAt: null, held: { why, until: now + wait } });
          // wake・poke・止めて戻す、では、試さない。
          tab.runner.wake();
          tab.runner.poke();
          tab.runner.pause();
          tab.runner.resume();
          await rig.advance(T.pokeDelayMs);
          expect(rig.net.calls).toHaveLength(calls);
        }
        // 読み込み直しても、最後の retry が書いた待ちを守る。
        const until = rig.clock.now() - T.pokeDelayMs + wait;
        await tab.runner.stop();
        const again = rig.tab(storage);
        again.runner.start();
        await rig.advance(0);
        expect(rig.net.calls).toHaveLength(calls);
        expect(again.status()).toEqual({ state: 'retrying', why, at: until });
      }),
    60_000,
  );

  it('22g. retry のあと、1回りを始める前に、持ち主を引き取られたら、「今すぐ試す」は消える（持ち主に戻っても、待ちを破らない）', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const a = await waiting(rig, storage, 'busy');
      const b = rig.tab(storage, { shown: false });
      b.runner.start();
      await rig.advance(1000);
      const held: SyncStatus = { state: 'retrying', why: 'busy', at: START + HOUR };
      const calls = rig.net.calls.length;
      a.runner.retry();
      a.shown = false;
      b.shown = true;
      b.runner.wake();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(calls);
      expect(b.status()).toEqual(held);
      expect(a.status()).toEqual({ state: 'standby' });
      // a が、引き取り返す。
      await rig.advance(1000);
      b.shown = false;
      a.shown = true;
      a.runner.wake();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(calls);
      expect(a.status()).toEqual(held);
      await rig.advance(HOUR - 2000);
      expect(rig.net.from(a).map((call) => call.at)).toEqual([START, START + HOUR]);
    }));

  it('22h. 待ちを見ないのは、retry の、その1回りだけ。次の1回りは、ほかの仕掛けが書いた待ちを守る（タブを1つにする仕掛けが無い環境）', async () => {
    vi.stubGlobal('navigator', {});
    const direct = webLocksHold('eliterundb-sync');
    vi.unstubAllGlobals();
    await scene(async (rig) => {
      const storage = rig.storage();
      const a = rig.tab(storage, { hold: direct });
      const b = rig.tab(storage, { hold: direct });
      a.runner.start();
      b.runner.start();
      await rig.advance(1000);
      a.runner.retry();
      await rig.advance(0);
      expect(a.status()).toEqual(ready(START + 1000));
      // b が、サーバーに断られて、待ちを書く。
      rig.net.next.push(busyFor(HOUR));
      b.runner.retry();
      await rig.advance(0);
      const until = START + 1000 + HOUR;
      expect(b.status()).toEqual({ state: 'retrying', why: 'busy', at: until });
      const calls = rig.net.calls.length;
      // a の次の1回り（間が空いたあとの wake）は、b が書いた待ちを守る。
      await rig.advance(T.wakeGapMs);
      a.runner.wake();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(calls);
      expect(a.status()).toEqual({ state: 'retrying', why: 'busy', at: until });
    });
  });

  it.each(['retry のすぐあと', '覚えを読んでいる最中'] as const)(
    '22i. retry のあと、1回りを始める前に止めたら（%s に pause）、戻したときに、その（待ちを見ない）1回りをする',
    (when) =>
      scene(async (rig) => {
        const tab = await waiting(rig, rig.storage(), 'busy');
        await rig.advance(1000);
        if (when === '覚えを読んでいる最中') {
          tab.before.state.push(async () => {
            tab.runner.pause();
          });
        }
        tab.runner.retry();
        if (when === 'retry のすぐあと') tab.runner.pause();
        await rig.advance(1000);
        expect(rig.net.calls).toHaveLength(1);
        expect(tab.status()).toEqual({ state: 'paused' });
        tab.runner.resume();
        await rig.advance(0);
        expect(rig.net.calls.map((call) => call.at)).toEqual([START, START + 2000]);
        expect(tab.status()).toEqual(ready(START + 2000));
        expect(await tab.store.state()).toEqual({ syncedAt: START + 2000, held: null });
      }),
  );

  it('22j. poke で引き取っている最中の retry は、その引き取りの待ち（pokeDelayMs）のあとに、待ちを見ない1回りをする', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const a = await waiting(rig, storage, 'busy');
      const b = rig.tab(storage, { shown: false });
      b.runner.start();
      await rig.advance(1000);
      a.shown = false;
      b.shown = true;
      b.runner.poke();
      b.runner.retry();
      await rig.advance(T.pokeDelayMs - 1);
      expect(rig.net.from(b)).toEqual([]);
      await rig.advance(1);
      expect(rig.net.from(b).map((call) => call.at)).toEqual([START + 1000 + T.pokeDelayMs]);
      expect(b.status()).toEqual(ready(START + 1000 + T.pokeDelayMs));
      expect(a.status()).toEqual({ state: 'standby' });
      expect(storage.locks.takes).toBe(2);
    }));
});

describe('同期を回す仕掛け：同じ要求を、1回は出し直す理由（タブを1つにする仕掛けが無い環境の入れ違い）', () => {
  it('19h. 全部を受け取り直している途中で、もう1つの仕掛けが、受け取り直しを最初に戻しても（同じ要求が2回続く）、止まらずに、最後まで受け取る', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const direct = webLocksHold('eliterundb-sync', null);
      const a = rig.tab(storage, { hold: direct });
      // 同じ保存を開いた、もう1つのタブ（回さずに、入れ物だけを使う）。
      const b = rig.tab(storage, { hold: direct });
      // a の 3 往復めの要求を作る直前に、b が、同じ台帳で1往復した（掃除した番号が、受け取った番号より先、という答え）。
      const noop = async (): Promise<void> => {};
      a.before.outgoing.push(noop, noop, async () =>
        rig.track(
          (async () => {
            const request = await b.store.outgoing(true);
            const body = { status: 'ok', epoch: 'e1', purged: 10, cursor: 6, more: true, results: [], rows: [] };
            expect(await b.store.incoming(request, body, rig.clock.now())).toEqual({ signals: [], used: true, more: true });
          })(),
        ),
      );
      let asked = 0;
      rig.net.always = (request) => {
        asked += 1;
        if (asked === 1) return { type: 'answer', body: { status: 'resync', epoch: 'e1', why: 'epoch', restoredAt: 0, held: [] } };
        return { type: 'answer', body: { status: 'ok', epoch: 'e1', purged: 0, cursor: request.cursor + 5, more: asked < 5, results: [], rows: [] } };
      };
      a.runner.start();
      await rig.advance(0);
      const asks = rig.net.from(a).map((call) => [call.request.epoch, call.request.cursor, call.request.full]);
      // 2 往復めと 3 往復めが、同じ要求（b が、受け取り直しを、最初に戻した）。1回は出し直すので、続きを受け取れる。
      expect(asks.slice(1)).toEqual([
        ['e1', 0, true],
        ['e1', 0, true],
        ['e1', 5, true],
        ['e1', 10, true],
      ]);
      expect(a.stuck()).toEqual([]);
      expect(a.status()).toEqual(ready(START));
      expect(await a.meta()).toMatchObject({ full: false, cursor: 15 });
    }));
});

describe('同期を回す仕掛け：覚えを書く順・「今すぐ試す」の細かい所', () => {
  /** 入れ物の覚えの書き込みを、`open` を呼ぶまで、止めておく（試験の台は、待たない）。 */
  const holdSettle = (tab: Tab): (() => void) => {
    let open = (): void => {};
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    tab.before.settle.push(async () => opened);
    return open;
  };

  it.each(HELD.flatMap((held) => (['待つ', 'stop'] as const).map((after) => ({ ...held, after }))))(
    '23a. $label の待ちは、入れ物に書き終えてから、失敗として終わる（書いているあいだは、retrying を出さない。stop は、書き終えるのを待つ）。書いている最中に：$after',
    ({ why, wait, answer, after }) =>
      scene(async (rig) => {
        const tab = rig.tab(rig.storage());
        const open = holdSettle(tab);
        rig.net.always = answer;
        tab.runner.start();
        await rig.advance(0);
        rig.net.always = null;
        const held = { why, until: START + wait };
        expect(tab.settles).toEqual([{ held }]);
        expect(tab.status()).toEqual({ state: 'syncing' });
        expect(rig.clock.planned()).toEqual([]);
        if (after === '待つ') {
          open();
          await rig.advance(0);
          expect(tab.status()).toEqual({ state: 'retrying', why, at: START + wait });
        } else {
          let stopped = false;
          const stopping = tab.runner.stop().then(() => {
            stopped = true;
          });
          await rig.advance(0);
          expect(stopped).toBe(false);
          open();
          await stopping;
          expect(tab.status()).toEqual({ state: 'stopped' });
          expect(tab.statuses.filter((status) => status.state === 'retrying')).toEqual([]);
        }
        expect(await tab.store.state()).toEqual({ syncedAt: null, held });
      }),
  );

  it.each(['待つ', 'stop'] as const)(
    '23b. 済んだことも、入れ物に書き終えてから、1回りが終わる（書いているあいだは、ready を出さない。stop は、書き終えるのを待つ）。書いている最中に：%s',
    (after) =>
      scene(async (rig) => {
        const tab = rig.tab(rig.storage());
        const open = holdSettle(tab);
        tab.runner.start();
        await rig.advance(0);
        expect(rig.net.calls).toHaveLength(1);
        expect(tab.settles).toEqual([{ syncedAt: START, held: null }]);
        expect(tab.status()).toEqual({ state: 'syncing' });
        if (after === '待つ') {
          open();
          await rig.advance(0);
          expect(tab.status()).toEqual(ready(START));
        } else {
          let stopped = false;
          const stopping = tab.runner.stop().then(() => {
            stopped = true;
          });
          await rig.advance(0);
          expect(stopped).toBe(false);
          open();
          await stopping;
          expect(tab.status()).toEqual({ state: 'stopped' });
          expect(tab.statuses.filter((status) => status.state === 'ready' && status.syncedAt !== null)).toEqual([]);
        }
        expect(await tab.store.state()).toEqual({ syncedAt: START, held: null });
      }),
  );

  it.each(['ready', 'quota'] as const)('23c. %s を聞いた、その場で、覚えを読むと、新しい syncedAt が読める（覚えを書き終えてから、様子を出す）', (end) =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      tab.runner.start();
      await rig.advance(T.wakeGapMs);
      expect(await tab.store.state()).toEqual({ syncedAt: START, held: null });
      if (end === 'quota') {
        rig.net.quota = { totalBytes: rig.net.server.meta.bytes + 1, itemBytes: 10_000 };
        await tab.store.edit('note', 'a', N('a'));
      }
      // 覚えの書き込みに、少し手間がかかる。
      tab.before.settle.push(async () =>
        rig.track(
          (async () => {
            for (let spin = 0; spin < 20; spin++) await tick();
          })(),
        ),
      );
      const reads: Promise<SyncState>[] = [];
      const off = tab.runner.subscribe((status) => {
        if (status.state === 'ready' || status.state === 'blocked') reads.push(tab.store.state());
      });
      tab.runner.wake();
      await rig.advance(0);
      off();
      const now = START + T.wakeGapMs;
      expect(tab.status()).toEqual(end === 'ready' ? ready(now) : { state: 'blocked', why: 'quota' });
      expect(await Promise.all(reads)).toEqual([{ syncedAt: now, held: null }]);
    }));

  it('23d. 「今すぐ試す」の1回りが、届かずに終わったら、保存の待ちは、そのまま残る。次の（今すぐ試すでない）1回りは、要求を出さずに、元の時刻まで待つ', () =>
    scene(async (rig) => {
      const tab = await waiting(rig, rig.storage(), 'stuck');
      const until = START + T.stuckWaitMs;
      const calls = rig.net.calls.length;
      await rig.advance(1000);
      rig.net.next.push(offline);
      tab.runner.retry();
      await rig.advance(0);
      expect(rig.net.calls).toHaveLength(calls + 1);
      expect(tab.status()).toEqual({ state: 'retrying', why: 'offline', at: START + 1000 + T.retryFirstMs });
      expect(await tab.store.state()).toEqual({ syncedAt: null, held: { why: 'stalled', until } });
      // やり直しの時刻に、保存の待ちを読んで、要求を出さずに、元の時刻まで待つ。
      await rig.advance(T.retryFirstMs);
      expect(rig.net.calls).toHaveLength(calls + 1);
      expect(tab.status()).toEqual({ state: 'retrying', why: 'stalled', at: until });
      await rig.advance(until - rig.clock.now() - 1);
      expect(rig.net.calls).toHaveLength(calls + 1);
      await rig.advance(1);
      expect(rig.net.calls).toHaveLength(calls + 2);
      expect(tab.status()).toEqual(ready(until));
    }));

  it.each([
    { when: '覚えを読んでいる最中', requests: 1 },
    { when: '通信の最中', requests: 2 },
  ] as const)(
    '23e. 1回りの、$when に retry：busy で終わる。要求は $requests 回（覚えを読んでいる最中なら、その1回りが、待ちを見ずに試し、もう1回りは、足さない）',
    ({ when, requests }) =>
      scene(async (rig) => {
        const tab = rig.tab(rig.storage());
        let open = (): void => {};
        const opened = new Promise<void>((resolve) => {
          open = resolve;
        });
        if (when === '覚えを読んでいる最中') {
          // 保存に、前の待ちが残っている（retry が無ければ、この1回りは、要求を出さない）。
          await tab.store.settle({ held: { why: 'busy', until: START + 2 * HOUR } });
          tab.before.state.push(async () => opened);
        } else {
          rig.net.next.push(async () => {
            await opened;
            return { type: 'busy', retryAfterMs: HOUR };
          });
        }
        rig.net.always = busyFor(HOUR);
        tab.runner.start();
        await rig.advance(0);
        expect(rig.net.calls).toHaveLength(when === '覚えを読んでいる最中' ? 0 : 1);
        expect(tab.status()).toEqual(when === '覚えを読んでいる最中' ? ready(null) : { state: 'syncing' });
        tab.runner.retry();
        open();
        await rig.advance(0);
        rig.net.always = null;
        expect(rig.net.calls).toHaveLength(requests);
        expect(tab.status()).toEqual({ state: 'retrying', why: 'busy', at: START + HOUR });
        expect(await tab.store.state()).toEqual({ syncedAt: null, held: { why: 'busy', until: START + HOUR } });
        expect(rig.clock.planned()).toEqual([START + HOUR]);
      }),
  );

  it.each(HELD)('23f. $label：止めているあいだに、待ちの時刻が過ぎたら、resume で、過ぎた待ちを、様子に出さない（すぐ試す）', ({ why, wait, answer }) =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      tab.runner.start();
      await rig.advance(T.wakeGapMs);
      rig.net.always = answer;
      tab.runner.wake();
      await rig.advance(0);
      rig.net.always = null;
      const at = START + T.wakeGapMs;
      expect(tab.status()).toEqual({ state: 'retrying', why, at: at + wait });
      tab.runner.pause();
      await rig.advance(wait);
      const seen = tab.statuses.length;
      tab.runner.resume();
      expect(tab.status()).toEqual(ready(START));
      await rig.advance(0);
      const now = at + wait;
      expect(tab.statuses.slice(seen)).toEqual([ready(START), { state: 'syncing' }, ready(now)]);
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
