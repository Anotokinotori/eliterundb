// 同期の試験が使う、にせもの（時計・Web Locks・BroadcastChannel・サーバー）。本物の待ちは、使わない。
// 回す仕掛け（runner.test.ts）と、同期のつなぎ（device-sync.test.ts・assemble.test.ts）の試験が、同じものを使う。
import { ACCOUNT_HEADER, REFUSALS, refusalBody, type RefusalCode } from '@eliterundb/api-contract';
import { newMemoryServer, readRequest, serve, type JsonObject, type MemoryServer, type SyncKinds, type SyncQuota } from '@eliterundb/sync';
import { ROOMY, TEST_KINDS, stored } from '@eliterundb/sync/testing';
import type { Bell, Clock, Hold } from './runner.ts';

/** `setTimeout` が、そのまま待てる、いちばん長い待ち（これより長い・負・数でない待ちは、すぐに走る）。 */
export const TIMEOUT_MAX = 2 ** 31 - 1;

/** ほかの仕事（IndexedDB の作り物の手順・タブのあいだの知らせ）に、1回、順番を回す。 */
export const tick = async (): Promise<void> =>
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
export class FakeClock implements Clock {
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
export class FakeLocks {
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
export class FakeHall {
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

// ---- にせのサーバー ----
//
// にせの fetch（API の窓口に渡す）。今のログインと、1人ごとの、つないだ端末の一覧・写しを消す予約・同期を止める印・退会の予約・
// 模型のサーバーを持つ。同期を止める印は、試験が、じかに変える（管理者の道は、無い）。
// 道と、断り方は、apps/server の api.ts に合わせてある（本物の受け口は、サーバーの試験が見る）。

/** 今のログインの人。 */
export interface Who {
  readonly id: string;
  readonly admitted: boolean;
  readonly suspended: boolean;
}

export const ONE: Who = { id: 'account-1', admitted: true, suspended: false };
export const TWO: Who = { id: 'account-2', admitted: true, suspended: false };

/**
 * 1人分：つないだ端末（名前 → つないだ時刻）と、その手がかり（言った端末だけ。受けた値のまま）と、写しと、写しを消す予約（無ければ、null）と、消した回数と、管理者が、同期を止めた時刻
 * （止めていなければ、null）と、退会の予約（無ければ、null。期限が来ても、消さない。試験が、`people` から消す）。
 */
interface Person {
  readonly devices: Map<string, number>;
  readonly traits: Map<string, unknown>;
  server: MemoryServer;
  erasing: { readonly requestedAt: number; readonly dueAt: number } | null;
  erased: number;
  heldSince: number | null;
  withdrawing: { readonly requestedAt: number; readonly dueAt: number } | null;
}

export type Route =
  | 'GET /api/sync/devices'
  | 'POST /api/sync/devices/link'
  | 'POST /api/sync/devices/unlink'
  | 'POST /api/sync'
  | 'POST /api/sync/copy/erase'
  | 'POST /api/sync/copy/keep'
  | 'POST /api/withdrawal/request'
  | 'POST /api/withdrawal/cancel';


export const LIST: Route = 'GET /api/sync/devices';
export const LINK: Route = 'POST /api/sync/devices/link';
export const UNLINK: Route = 'POST /api/sync/devices/unlink';
export const SYNC: Route = 'POST /api/sync';
export const ERASE: Route = 'POST /api/sync/copy/erase';
export const KEEP: Route = 'POST /api/sync/copy/keep';
export const WITHDRAW: Route = 'POST /api/withdrawal/request';
export const CANCEL: Route = 'POST /api/withdrawal/cancel';

export const refusedWith = (code: RefusalCode, headers: Record<string, string> = {}): Response =>
  Response.json(refusalBody(code), { status: REFUSALS[code], headers });

/** 送り先（窓口は、文字で渡す）。 */
const urlOf = (input: RequestInfo | URL): string => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);

/** 止めておいた要求。`open` で、サーバーに渡す。 */
export interface Gate {
  /** 要求が、ここまで来たか。 */
  reached: boolean;
  readonly open: () => void;
}

export class Cloud {
  /** 今のログイン（ブラウザが送る合言葉の、持ち主）。null は、ログインしていない。 */
  who: Who | null = ONE;
  /** つないでおける数。 */
  limit = 3;
  /** 写しの、保存量の上限。 */
  quota: SyncQuota = ROOMY;
  /** 予約（写しを消す・退会）を置いてから、消すまでの間（本物は、サーバーが決める。apps/server の user/erasure.ts・account/withdrawal.ts）。 */
  eraseWaitMs = 7 * 24 * 60 * 60_000;
  readonly people = new Map<string, Person>();
  /** 届いた要求（道・本文・そのときのログイン・どのアカウントのつもりで送ったか〔書いてなければ null〕）。 */
  readonly calls: { readonly route: string; readonly body: unknown; readonly as: string | null; readonly meant: string | null }[] = [];
  /** 道ごとの、次の答えの差し替え（1回ずつ、前から使う。サーバーには、渡さない）。 */
  readonly next: Partial<Record<Route, (() => Response | Promise<Response>)[]>> = {};
  /** 止めてある、同期の要求の数。 */
  stalled = 0;
  readonly #gates: Partial<Record<Route, { readonly gate: Gate; readonly opened: Promise<void> }[]>> = {};
  readonly #clock: Pick<Clock, 'now'>;
  readonly #kinds: SyncKinds;

  /** `kinds` は、写しが受ける種類の表（渡さなければ、試験用の表）。 */
  constructor(clock: Pick<Clock, 'now'>, kinds: SyncKinds = TEST_KINDS) {
    this.#clock = clock;
    this.#kinds = kinds;
  }

  person(id: string): Person {
    let person = this.people.get(id);
    if (person === undefined) {
      person = { devices: new Map(), traits: new Map(), server: newMemoryServer(`epoch-${id}`), erasing: null, erased: 0, heldSince: null, withdrawing: null };
      this.people.set(id, person);
    }
    return person;
  }

  /** その人の、つないだ端末の名前。 */
  linked(id: string): string[] {
    return [...this.person(id).devices.keys()];
  }

  /** その人の写しの、生きている1件。 */
  stored(id: string): Record<string, JsonObject> {
    return stored(this.person(id).server);
  }

  /** 届いた要求の道（届いた順）。 */
  routes(): string[] {
    return this.calls.map((call) => call.route);
  }

  count(route: Route): number {
    return this.calls.filter((call) => call.route === route).length;
  }

  /** この道の、次の答えを、差し替える。 */
  answer(route: Route, ...answers: (() => Response | Promise<Response>)[]): void {
    (this.next[route] ??= []).push(...answers);
  }

  /** この道の、次の要求を、サーバーに渡す前で、止めておく。 */
  hold(route: Route): Gate {
    let open = (): void => {};
    const opened = new Promise<void>((resolve) => {
      open = resolve;
    });
    const gate: Gate = { reached: false, open };
    (this.#gates[route] ??= []).push({ gate, opened });
    return gate;
  }

  readonly fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const route = `${init?.method ?? 'GET'} ${urlOf(input)}` as Route;
    const held = this.#gates[route]?.shift();
    if (held !== undefined) {
      held.gate.reached = true;
      const signal = init?.signal ?? null;
      if (route === SYNC) this.stalled += 1;
      try {
        // 止めてあるあいだに、やめられたら、サーバーには、渡らない。
        await Promise.race([
          held.opened,
          new Promise<never>((_, reject) => {
            signal?.addEventListener('abort', () => {
              reject(new DOMException('やめた', 'AbortError'));
            });
          }),
        ]);
      } finally {
        if (route === SYNC) this.stalled -= 1;
      }
    }
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const meant = new Headers(init?.headers).get(ACCOUNT_HEADER);
    this.calls.push({ route, body, as: this.who?.id ?? null, meant });
    const swapped = this.next[route]?.shift();
    return swapped === undefined ? this.#answer(route, body, meant) : swapped();
  };

  #answer(route: Route, body: unknown, meant: string | null): Response {
    const who = this.who;
    if (who === null) return refusedWith('signed-out');
    const person = this.person(who.id);
    // 退会の道は、ログインしていれば、答える（入室の前でも・止められていても・退会の予約があっても）。
    // ほかは、関所の中に入った人だけ（止められているか・退会の予約があるかを、先に見る）。
    if (route !== WITHDRAW && route !== CANCEL) {
      if (who.suspended) return refusedWith('suspended');
      if (person.withdrawing !== null) return refusedWith('withdrawing');
      if (!who.admitted) return refusedWith('not-admitted');
    }
    // どのアカウントのつもりで送ったかが、書いてあれば、今のログインと比べる（本物は、apps/server の entry.ts）。
    if (meant !== null && meant !== who.id) return refusedWith('other-account');

    if (route === WITHDRAW) {
      person.withdrawing ??= { requestedAt: this.#clock.now(), dueAt: this.#clock.now() + this.eraseWaitMs };
      // その人のログインは、全部切れる。
      this.who = null;
      return Response.json({ withdrawing: person.withdrawing });
    }
    if (route === CANCEL) {
      const cancelled = person.withdrawing !== null;
      person.withdrawing = null;
      return Response.json({ cancelled });
    }
    const { device, traits } = (body ?? {}) as { readonly device?: unknown; readonly traits?: unknown };
    const now = this.#clock.now();
    /**
     * 期限の来た予約があれば、写しも、つないだ端末の一覧も、予約も、消す（写しは、新しい世代の、空の写しになる）。
     * 返すのは、まだ期限の来ていない予約。本物と同じに、読める要求を受けた口が、先に呼ぶ。
     */
    const erasing = (): Person['erasing'] => {
      if (person.erasing !== null && now >= person.erasing.dueAt) {
        person.devices.clear();
        person.erased += 1;
        person.server = newMemoryServer(`epoch-${who.id}-${person.erased}`);
        person.erasing = null;
      }
      return person.erasing;
    };
    switch (route) {
      case LIST: {
        const pending = erasing();
        // 並びは、本物と同じ（つないだ順。同じ時刻なら、名前の順。apps/server の user/devices.ts）。
        const devices = [...person.devices].map(([name, linkedAt]) => ({ device: name, linkedAt, ...(person.traits.has(name) && { traits: person.traits.get(name) }) })).sort((a, b) => a.linkedAt - b.linkedAt || (a.device < b.device ? -1 : 1));
        return Response.json({ devices, limit: this.limit, erasing: pending, heldSince: person.heldSince });
      }
      case LINK:
        if (typeof device !== 'string') return refusedWith('bad-request');
        // 写しを消す予約があれば、足さない（もう一覧にある端末でも）。
        if (erasing() !== null) return Response.json({ linked: false, erasing: true });
        if (!person.devices.has(device)) {
          if (person.devices.size >= this.limit) return Response.json({ linked: false, erasing: false });
          person.devices.set(device, now);
        }
        if (traits !== undefined) person.traits.set(device, traits);
        return Response.json({ linked: true, erasing: false });
      case UNLINK:
        if (typeof device !== 'string') return refusedWith('bad-request');
        erasing();
        return Response.json({ unlinked: person.devices.delete(device) });
      case ERASE:
        // もう置いてあれば、何も変えない（期限を、延ばさない）。
        person.erasing = erasing() ?? { requestedAt: now, dueAt: now + this.eraseWaitMs };
        return Response.json({ erasing: person.erasing });
      case KEEP: {
        const kept = erasing() !== null;
        person.erasing = null;
        return Response.json({ kept });
      }
      case SYNC: {
        const request = readRequest(body);
        if (request === null) return refusedWith('bad-request');
        // 写しを消す予約があるあいだは、どの端末の要求も、受けない。
        if (erasing() !== null) return refusedWith('unlinked');
        if (!person.devices.has(request.device)) return refusedWith('unlinked');
        // 管理者が、同期を止めているあいだは、つないだ端末の要求も、受けない。
        if (person.heldSince !== null) return refusedWith('sync-held');
        const served = serve(this.#kinds, person.server, request, now, this.quota);
        person.server = served.server;
        return Response.json(served.response);
      }
      default:
        return refusedWith('not-found');
    }
  }
}

/** 届かない（fetch が、投げる）。 */
export const unreachable = (): Response => {
  throw new TypeError('fetch failed');
};
