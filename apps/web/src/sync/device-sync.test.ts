import { TEST_KINDS, type Note } from '@eliterundb/sync/testing';
import { forceCloseDatabase, IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REPLY_WAIT } from '../api/ask.ts';
import { createApiClient } from '../api/client.ts';
import { LocalDb, type Displaced } from '../store/db.ts';
import { DeviceStore } from '../store/sync-store.ts';
import {
  DeviceSync,
  HALT_RETRY_MS,
  channelLinkBell,
  type CopyErased,
  type CopyKept,
  type DeviceSyncParts,
  type DeviceSyncStatus,
  type LinkBell,
  type LinkNews,
  type Trouble,
  type WithdrawalCancelled,
  type Withdrawn,
} from './device-sync.ts';
import { CANCEL, Cloud, ERASE, FakeClock, FakeHall, FakeLocks, KEEP, LINK, LIST, ONE, SYNC, TWO, UNLINK, WITHDRAW, refusedWith, tick, unreachable, type Route } from './fakes.ts';
import { RUNNER_TIMING, SyncRunner, type SyncStatus } from './runner.ts';
import { httpTransport } from './transport.ts';

// 端末の側の、同期のつなぎ（DK-0078）の試験。
// 端末の保存は、本物の入れ物（`DeviceStore`）を、IndexedDB の作り物（fake-indexeddb）に載せる。回す仕掛けと、通信（`httpTransport`）と、
// API の窓口も、本物。時計・タブを1つにする仕掛け・タブのあいだの知らせは、にせもの。サーバーは、にせの fetch
// （つないだ端末の一覧・模型のサーバー。道と、断り方は、apps/server の api.ts に合わせてある。本物の受け口は、サーバーの試験が見る）。

const T = RUNNER_TIMING;
const START = 1_800_000_000_000;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const N = (id: string, over: Partial<Note> = {}): Note => ({ id, title: 't', body: 'b', tags: [], ...over });

// ---- にせの、タブのあいだの知らせ（つなぎの様子） ----

/**
 * 同じ保存を開いている、ほかのタブにだけ届く知らせ（自分には届かない。届くのは、あとで）。
 * 本物（`channelLinkBell`）と同じく、知らせられるのは、聞いているあいだだけ（聞くのを、やめたあと・聞き始める前の知らせは、出ない）。
 */
class FakeLinkHall {
  readonly #ears = new Set<{ readonly bell: LinkBell; readonly heard: (news: LinkNews) => void }>();
  /** 知らせたもの（知らせた順。出なかった知らせは、入らない）。 */
  readonly told: LinkNews[] = [];
  /** まだ届いていない知らせの数。 */
  flying = 0;

  get listening(): number {
    return this.#ears.size;
  }

  bell(): LinkBell {
    /** この鈴の耳（聞いているあいだだけ、ある）。 */
    let mine: object | null = null;
    const bell: LinkBell = {
      tell: (news) => {
        if (mine === null) return;
        this.told.push(news);
        for (const ear of this.#ears) {
          if (ear.bell === bell) continue;
          this.flying += 1;
          setImmediate(() => {
            this.flying -= 1;
            if (this.#ears.has(ear)) ear.heard(news);
          });
        }
      },
      listen: (heard) => {
        const ear = { bell, heard };
        this.#ears.add(ear);
        mine = ear;
        return () => {
          this.#ears.delete(ear);
          if (mine === ear) mine = null;
        };
      },
    };
    return bell;
  }
}

// ---- 端末（保存と、タブ） ----

/** 端末の保存1つ（タブが、いくつ開いても、同じ中身）。 */
interface Storage {
  readonly label: string;
  readonly factory: InstanceType<typeof IDBFactory>;
  readonly locks: FakeLocks;
  readonly hall: FakeHall;
  readonly links: FakeLinkHall;
  /** 決めた名前の数（保存を消して、作り直すと、次の名前になる）。 */
  names: number;
}

/** 呼び出しを、`track` に通す写し（済んでいない読み書きを、試験の台が数える）。 */
function tracking<S extends object>(target: S, track: <R>(work: Promise<R>) => Promise<R>): S {
  return new Proxy(target, {
    get(inner, key): unknown {
      const value: unknown = Reflect.get(inner, key, inner);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]): unknown => {
        const out: unknown = (value as (...given: unknown[]) => unknown).apply(inner, args);
        return out instanceof Promise ? track(out) : out;
      };
    },
  });
}

/** タブ1つ：保存を開いて、入れ物・回す仕掛け・同期のつなぎを持つ（assemble.ts と同じつなぎ方）。 */
class Tab {
  shown: boolean;
  readonly db: LocalDb;
  readonly store: DeviceStore;
  readonly runner: SyncRunner;
  readonly sync: DeviceSync;
  /** つなぎが出した様子（出した順）。 */
  readonly statuses: DeviceSyncStatus[] = [];
  /** 保存が言った、使えなくなった訳。 */
  readonly displaced: Displaced[] = [];

  constructor(rig: Rig, storage: Storage, shown: boolean) {
    this.shown = shown;
    this.db = new LocalDb('test', {
      indexedDB: storage.factory,
      IDBKeyRange,
      displaced: (why) => {
        this.displaced.push(why);
        this.sync.displaced(why);
      },
    });
    this.store = tracking(
      new DeviceStore(this.db, {
        kinds: TEST_KINDS,
        newName: () => `${storage.label}-${storage.names++}`,
        changed: () => {
          this.runner.poke();
        },
      }),
      (work) => rig.track(work),
    );
    const client = createApiClient({ fetch: rig.cloud.fetch });
    const http = httpTransport({ client, account: async () => (await this.store.link())?.account ?? null, clock: rig.clock });
    this.runner = new SyncRunner({
      store: this.store,
      transport: (request, signal) => rig.track(http(request, signal)),
      hold: storage.locks.hold,
      bell: storage.hall.bell(),
      clock: rig.clock,
      random: () => 0.5,
      visible: () => this.shown,
    });
    this.sync = new DeviceSync({ db: this.db, store: this.store, runner: this.runner, client, bell: storage.links.bell(), clock: rig.clock });
    this.sync.subscribe((status) => {
      this.statuses.push(status);
    });
  }

  status(): DeviceSyncStatus {
    return this.sync.status();
  }

  /** 生きている1件の名前。 */
  async kept(): Promise<string[]> {
    return (await this.db.items.toArray()).filter((row) => row.value !== null).map((row) => `${row.kind}/${row.id}`);
  }
}

/** 試験の台：にせの時計・にせのサーバー・保存とタブ。 */
class Rig {
  readonly clock = new FakeClock(START);
  readonly cloud = new Cloud(this.clock);
  readonly tabs: Tab[] = [];
  readonly #storages: Storage[] = [];
  /** 入れ物の読み書きと、同期の通信の、済んでいない数。 */
  #busy = 0;

  storage(label = 'phone'): Storage {
    const storage: Storage = { label, factory: new IDBFactory(), locks: new FakeLocks(), hall: new FakeHall(), links: new FakeLinkHall(), names: 0 };
    this.#storages.push(storage);
    return storage;
  }

  tab(storage: Storage, shown = true): Tab {
    const tab = new Tab(this, storage, shown);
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

  /** 入れ物の読み書き・同期の通信・知らせが、済むまで回す（止めておいた要求は、待たない）。 */
  async settle(): Promise<void> {
    let quiet = 0;
    for (let spins = 0; quiet < 5; spins++) {
      if (spins > 2_000_000) throw new Error('落ち着かない');
      await tick();
      const flying = this.#storages.some((storage) => storage.hall.flying > 0 || storage.links.flying > 0);
      quiet = this.#busy > this.cloud.stalled || flying ? 0 : quiet + 1;
    }
  }

  /** 時刻を `ms` だけ進める。期限の来た予定を、順に走らせる（走らせるたびに、落ち着くまで回す）。 */
  async advance(ms = 0): Promise<void> {
    const end = this.clock.now() + ms;
    for (let ran = 0; ; ran++) {
      if (ran > 10_000) throw new Error('予定が尽きない');
      await this.settle();
      const task = this.clock.due(end);
      if (task === undefined) break;
      this.clock.set(Math.max(this.clock.now(), task.at));
      task.run();
    }
    this.clock.set(end);
  }

  /** タブを閉じる（読み込み直しの、前の半分）。 */
  async shut(tab: Tab): Promise<void> {
    tab.sync.close();
    await this.settle();
    tab.db.close();
  }

  async close(): Promise<void> {
    for (const tab of this.tabs) tab.sync.close();
    await this.settle();
    for (const tab of this.tabs) tab.db.close();
  }
}

async function scene(run: (rig: Rig) => Promise<void>): Promise<void> {
  const rig = new Rig();
  try {
    await run(rig);
    // 時計に、待てない待ちを渡していない。
    expect(rig.clock.odd).toEqual([]);
  } finally {
    await rig.close();
  }
}

/** 同期を選んで、つないで、落ち着いた所から始める。 */
async function linked(rig: Rig, storage = rig.storage()): Promise<Tab> {
  const tab = rig.tab(storage);
  await tab.sync.open();
  expect(await tab.sync.connect((rig.cloud.who ?? ONE).id)).toEqual({ type: 'linked' });
  await rig.advance();
  expect(tab.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
  return tab;
}

/** 手元で書いて、送る時刻まで進める。 */
async function writeAndWait(rig: Rig, tab: Tab, id: string): Promise<void> {
  await tab.store.edit('note', id, N(id));
  await rig.advance(T.pokeDelayMs);
}

/** `run` のあいだに、届いた要求の道。 */
async function during(rig: Rig, run: () => Promise<void>): Promise<string[]> {
  const from = rig.cloud.calls.length;
  await run();
  return rig.cloud.routes().slice(from);
}

const STOPPED: SyncStatus = { state: 'stopped' };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('画面を開いたとき（open）', () => {
  it('何も無い保存（まだ、同期を選んでいない）：要求を1つも出さず、保存に何も書かず、保存の名前も決めない。書いても・時が経っても・画面に戻っても・試し直しても、出さない', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = rig.tab(storage);
      expect(tab.status()).toEqual({ link: 'none', account: null, sync: STOPPED, displaced: null });
      await tab.sync.open();
      await rig.advance();
      // 開いたのは、読むため。台帳も、覚えも、作っていない。
      expect([await tab.db.ledger.count(), await tab.db.link.count(), await tab.db.state.count()]).toEqual([0, 0, 0]);
      expect(storage.names).toBe(0);
      await writeAndWait(rig, tab, 'a');
      await rig.advance(DAY);
      tab.sync.wake();
      tab.sync.retry();
      tab.sync.resume();
      await rig.advance(DAY);
      expect(rig.cloud.calls).toEqual([]);
      expect(tab.status()).toEqual({ link: 'none', account: null, sync: STOPPED, displaced: null });
      expect(tab.statuses).toEqual([]);
      expect(await tab.db.ledger.count()).toBe(0);
      expect(await tab.kept()).toEqual(['note/a']);
    }));

  it('つないである保存を、開き直す（読み込み直し）：回し始める。ログインの今も、つなぐ道も、呼ばない', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const first = await linked(rig, storage);
      await rig.shut(first);
      const tab = rig.tab(storage);
      const routes = await during(rig, async () => {
        await tab.sync.open();
        await rig.advance();
        await writeAndWait(rig, tab, 'a');
      });
      expect(routes.length).toBeGreaterThan(0);
      expect(new Set(routes)).toEqual(new Set([SYNC]));
      expect(tab.status()).toMatchObject({ link: 'on', account: 'account-1', sync: { state: 'ready' } });
      expect(rig.cloud.stored('account-1')).toEqual({ 'note/a': N('a') });
    }));

  it('端末の保存を読めなければ、投げる（回し始めない）', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      vi.spyOn(tab.store, 'link').mockRejectedValue(new Error('読めない'));
      await expect(tab.sync.open()).rejects.toThrow('読めない');
      await rig.advance(DAY);
      expect(rig.cloud.calls).toEqual([]);
      expect(tab.status().sync).toEqual(STOPPED);
    }));
});

describe('同期を選ぶ（connect）', () => {
  it('何も無い保存から：この保存の名前で、つなぐ道を呼び、覚えて、回し始める。手元にあったものが、届く', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = rig.tab(storage);
      await tab.sync.open();
      await tab.store.edit('note', 'a', N('a'));
      await rig.advance(DAY);
      expect(rig.cloud.calls).toEqual([]);

      expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'linked' });
      // つないだ、と覚えてから、答える。
      expect(await tab.store.link()).toEqual({ account: 'account-1', phase: 'on' });
      expect(tab.status()).toMatchObject({ link: 'on', account: 'account-1', displaced: null });
      await rig.advance();
      const routes = rig.cloud.routes();
      expect(routes.slice(0, 2)).toEqual([LINK, SYNC]);
      expect(new Set(routes.slice(1))).toEqual(new Set([SYNC]));
      // つなぐ道に渡した名前は、同期の要求の名前と同じ（保存の名前）。
      expect(rig.cloud.calls[0]?.body).toEqual({ device: 'phone-0' });
      expect(rig.cloud.calls[1]?.body).toMatchObject({ device: 'phone-0' });
      // つなぐ道と、同期の要求には、どのアカウントのつもりかを書く。
      expect(rig.cloud.calls.slice(0, 2).map((call) => call.meant)).toEqual(['account-1', 'account-1']);
      expect(rig.cloud.linked('account-1')).toEqual(['phone-0']);
      expect(rig.cloud.stored('account-1')).toEqual({ 'note/a': N('a') });
      expect(tab.status()).toEqual({ link: 'on', account: 'account-1', sync: { state: 'ready', syncedAt: START + DAY }, displaced: null });
      expect(storage.links.told).toEqual(['changed']);
      // そのあとに書いたものも、届く。
      await writeAndWait(rig, tab, 'b');
      expect(Object.keys(rig.cloud.stored('account-1'))).toEqual(['note/a', 'note/b']);
    }));

  it('open を呼んでいなくても、つなげる（ほかのタブの知らせも、聞き始める）', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = rig.tab(storage);
      expect(storage.links.listening).toBe(0);
      expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'linked' });
      expect(storage.links.listening).toBe(1);
      await rig.advance();
      expect(tab.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
    }));

  it('つないでおける数が、いっぱいなら、full。覚えず、回し始めない（保存の名前は、決まっている）', () =>
    scene(async (rig) => {
      rig.cloud.limit = 1;
      rig.cloud.person('account-1').devices.set('other', 1);
      const storage = rig.storage();
      const tab = rig.tab(storage);
      await tab.sync.open();
      expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'full' });
      await rig.advance(DAY);
      expect(rig.cloud.routes()).toEqual([LINK]);
      expect(await tab.store.link()).toBeNull();
      expect(tab.status()).toEqual({ link: 'none', account: null, sync: STOPPED, displaced: null });
      expect(storage.links.told).toEqual([]);
      expect(await tab.store.name()).toBe('phone-0');
      // 一覧から、1つ外したあとで、もう一度選ぶと、同じ名前で、つながる。
      rig.cloud.person('account-1').devices.clear();
      expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'linked' });
      expect(rig.cloud.linked('account-1')).toEqual(['phone-0']);
    }));

  it('つなぐ道の答えに、写しを消す予約の欄が無い（前の版のサーバー）ときは、足されなかったのを、いっぱい、と読む（full）。覚えず、回し始めない', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = rig.tab(storage);
      await tab.sync.open();
      // 前の版のサーバーの、いっぱいのときの答え（欄は、`linked` だけ）。
      rig.cloud.answer(LINK, () => Response.json({ linked: false }));
      expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'full' });
      await rig.advance(DAY);
      expect(rig.cloud.routes()).toEqual([LINK]);
      expect(await tab.store.link()).toBeNull();
      expect(tab.status()).toEqual({ link: 'none', account: null, sync: STOPPED, displaced: null });
      expect(storage.links.told).toEqual([]);
    }));

  const LINK_FAILS: readonly (readonly [string, () => Response, Trouble])[] = [
    ['ログインが切れた', () => refusedWith('signed-out'), { type: 'signed-out' }],
    ['今のログインが、別の人', () => refusedWith('other-account'), { type: 'switched' }],
    ['入室を許可されていない', () => refusedWith('not-admitted'), { type: 'not-admitted' }],
    ['利用を止められている', () => refusedWith('suspended'), { type: 'suspended' }],
    ['退会の予約がある', () => refusedWith('withdrawing'), { type: 'withdrawing' }],
    ['その日の枠が尽きた', () => refusedWith('busy'), { type: 'busy', retryAfterMs: null }],
    ['その日の枠が尽きた（待ち時間つき）', () => refusedWith('busy', { 'retry-after': '90' }), { type: 'busy', retryAfterMs: 90_000 }],
    ['サイトを止めている', () => refusedWith('maintenance'), { type: 'busy', retryAfterMs: null }],
    ['同期を止めている', () => refusedWith('feature-stopped'), { type: 'busy', retryAfterMs: null }],
    ['同期を休んでいる', () => refusedWith('feature-resting'), { type: 'busy', retryAfterMs: null }],
    ['届かない', unreachable, { type: 'offline' }],
    ['サーバーの不調', () => new Response('oops', { status: 500 }), { type: 'offline' }],
    ['形に合わない、と断られた', () => refusedWith('bad-request'), { type: 'failed' }],
    ['送り元を、断られた', () => refusedWith('cross-origin'), { type: 'failed' }],
    ['知らない断り', () => Response.json({ error: 'later-name' }, { status: 400 }), { type: 'failed' }],
    ['真偽でない答え', () => Response.json({ linked: 'yes' }), { type: 'failed' }],
    ['欄の無い答え', () => Response.json({}), { type: 'failed' }],
    ['入れ物でない答え', () => Response.json(null), { type: 'failed' }],
  ];

  it.each(LINK_FAILS)('つなぐ道が、うまくいかなかった（%s）：訳を返す。覚えず、回し始めない', (_name, answer, trouble) =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      await tab.sync.open();
      rig.cloud.answer(LINK, answer);
      expect(await tab.sync.connect(ONE.id)).toEqual(trouble);
      await rig.advance(DAY);
      expect(rig.cloud.routes()).toEqual([LINK]);
      expect(await tab.store.link()).toBeNull();
      expect(tab.status()).toEqual({ link: 'none', account: null, sync: STOPPED, displaced: null });
    }));

  it('入室の前の人・止められている人は、つなぐ道に断られる（端末は、先回りして断らない）', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      rig.cloud.who = { ...ONE, admitted: false };
      expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'not-admitted' });
      rig.cloud.who = { ...ONE, suspended: true };
      expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'suspended' });
      expect(rig.cloud.routes()).toEqual([LINK, LINK]);
      expect(rig.cloud.linked('account-1')).toEqual([]);
      // 通るようになれば、つながる。
      rig.cloud.who = ONE;
      expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'linked' });
    }));

  it('端末の保存を、読み書きできなければ、failed（投げない。誤りは、console.error に出す）', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      const boom = new Error('書けない');
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(tab.store, 'name').mockRejectedValue(boom);
      expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'failed' });
      expect(error.mock.calls).toEqual([[boom]]);
      // つなぐ道は、呼んでいない。
      expect(rig.cloud.routes()).toEqual([]);
    }));

  it('open を呼ぶ前に、外そうとして、外せなかったときも、つないであった保存は、回し直して、様子を合わせる', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      await rig.shut(await linked(rig, storage));
      const tab = rig.tab(storage);
      rig.cloud.answer(UNLINK, unreachable);
      expect(await tab.sync.disconnect()).toEqual({ type: 'offline' });
      await rig.advance();
      expect(tab.status()).toMatchObject({ link: 'on', account: 'account-1', sync: { state: 'ready' } });
    }));

  it.each(['on', 'off', 'cut'] as const)(
    '別のアカウントの写しに、つないだことのある保存（%s）は、今のログインの人の写しには、つながない（other-account）。つなぐ道を、呼ばない',
    (phase) =>
      scene(async (rig) => {
        const storage = rig.storage();
        const tab = await linked(rig, storage);
        await writeAndWait(rig, tab, 'mine');
        if (phase === 'off') expect(await tab.sync.disconnect()).toEqual({ type: 'unlinked' });
        if (phase === 'cut') expect(await tab.store.cutOff()).toBe(true);
        await rig.shut(tab);

        // 別の人が、同じ端末で、ログインした。
        rig.cloud.who = TWO;
        const next = rig.tab(storage);
        const routes = await during(rig, async () => {
          await next.sync.open();
          await rig.advance();
          expect(await next.sync.connect(TWO.id)).toEqual({ type: 'other-account' });
          await rig.advance(DAY);
        });
        // つないであった保存（on）は、開いたときに、1回だけ、同期の要求を出して、つながれていない、と断られる。
        expect(routes).toEqual(phase === 'on' ? [SYNC] : []);
        expect(rig.cloud.linked('account-2')).toEqual([]);
        expect(rig.cloud.stored('account-2')).toEqual({});
        expect(await next.store.link()).toEqual({ account: 'account-1', phase: phase === 'on' ? 'cut' : phase });
        expect(next.status()).toMatchObject({ link: phase === 'on' ? 'cut' : phase, account: 'account-1', sync: STOPPED });
        // 端末の中身は、残っている。
        expect(await next.kept()).toEqual(['note/mine']);
        // 画面が、まだ、元の人を見せたままでも、つながらない（サーバーが断る）。
        expect(await next.sync.connect(ONE.id)).toEqual({ type: 'switched' });
        expect([rig.cloud.linked('account-2'), rig.cloud.stored('account-2')]).toEqual([[], {}]);
        expect(await next.store.link()).toEqual({ account: 'account-1', phase: phase === 'on' ? 'cut' : phase });
        // 元の人が、ログインし直せば、つなぎ直せる。
        rig.cloud.who = ONE;
        expect(await next.sync.connect(ONE.id)).toEqual({ type: 'linked' });
        await rig.advance();
        expect(next.status()).toMatchObject({ link: 'on', account: 'account-1', sync: { state: 'ready' } });
      }),
  );

  it.each([
    ['選ぶ前に', false],
    ['選んだあと、つなぐ道に着く前に', true],
  ])('画面が見せている人から、ログインが、別の人に替わったら（%s）、つながない（switched。覚えず、回し始めない）。今の人を見せて、選び直すと、その人の写しに、つなぐ', (_name, late) =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      await tab.store.edit('note', 'a', N('a'));
      if (!late) rig.cloud.who = TWO;
      const gate = rig.cloud.hold(LINK);
      const waiting = tab.sync.connect(ONE.id);
      while (!gate.reached) await tick();
      rig.cloud.who = TWO;
      gate.open();
      expect(await waiting).toEqual({ type: 'switched' });
      await rig.advance(DAY);
      expect(rig.cloud.calls.map(({ route, as, meant }) => [route, as, meant])).toEqual([[LINK, 'account-2', 'account-1']]);
      expect([rig.cloud.linked('account-1'), rig.cloud.linked('account-2')]).toEqual([[], []]);
      expect(await tab.store.link()).toBeNull();
      expect(tab.status()).toEqual({ link: 'none', account: null, sync: STOPPED, displaced: null });

      expect(await tab.sync.connect(TWO.id)).toEqual({ type: 'linked' });
      await rig.advance();
      expect(tab.status()).toMatchObject({ link: 'on', account: 'account-2', sync: { state: 'ready' } });
      expect([rig.cloud.stored('account-1'), rig.cloud.stored('account-2')]).toEqual([{}, { 'note/a': N('a') }]);
    }));

  it('もう、つないである端末で、もう一度選んでも、linked（一覧は、1つのまま）', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'linked' });
      await rig.advance();
      expect(rig.cloud.linked('account-1')).toEqual(['phone-0']);
      expect(tab.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
    }));

  it('つなぐ道を待っているあいだに、ほかのタブが、この保存を、別のアカウントの写しに、つないだら、今、足した行を外して、other-account', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const a = rig.tab(storage);
      const b = rig.tab(storage, false);
      // タブ a は、覚えを読んだあと、つなぐ道を待つ。そのあいだに、タブ b が、account-2 として、つなぐ。
      const gate = rig.cloud.hold(LINK);
      const waiting = a.sync.connect(ONE.id);
      while (!gate.reached) await tick();
      rig.cloud.who = TWO;
      expect(await b.sync.connect(TWO.id)).toEqual({ type: 'linked' });
      await rig.settle();
      expect(await a.store.link()).toEqual({ account: 'account-2', phase: 'on' });
      // ログインが、account-1 に替わってから、タブ a の要求が、通る。
      rig.cloud.who = ONE;
      gate.open();
      expect(await waiting).toEqual({ type: 'other-account' });
      expect(rig.cloud.calls.filter((call) => call.as === 'account-1').map((call) => [call.route, call.meant])).toEqual([
        [LINK, 'account-1'],
        [UNLINK, 'account-1'],
      ]);
      expect(rig.cloud.linked('account-1')).toEqual([]);
      expect(await a.store.link()).toEqual({ account: 'account-2', phase: 'on' });
    }));
});

describe('この端末を外す（disconnect）', () => {
  it('回す仕掛けを止めて、外す道を呼び、外した、と覚える。端末の中身も、サーバーの写しも、そのまま。そのあとは、要求を出さない（読み込み直しても）', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = await linked(rig, storage);
      await writeAndWait(rig, tab, 'a');
      await tab.store.erase('note', 'a', rig.clock.now());
      await tab.store.edit('note', 'b', N('b'));
      const rows = { items: await tab.db.items.toArray(), ledger: await tab.db.ledger.toArray(), trash: await tab.db.trash.toArray() };
      const copy = rig.cloud.stored('account-1');
      expect(copy).toEqual({ 'note/a': N('a') });

      const routes = await during(rig, async () => {
        expect(await tab.sync.disconnect()).toEqual({ type: 'unlinked' });
      });
      expect(routes).toEqual([UNLINK]);
      expect(rig.cloud.calls.at(-1)?.body).toEqual({ device: 'phone-0' });
      expect(rig.cloud.linked('account-1')).toEqual([]);
      expect(await tab.store.link()).toEqual({ account: 'account-1', phase: 'off' });
      expect(await tab.store.state()).toEqual({ syncedAt: null, held: null });
      expect(tab.status()).toEqual({ link: 'off', account: 'account-1', sync: STOPPED, displaced: null });
      expect(storage.links.told).toEqual(['changed', 'changed']);
      // 中身は、そのまま（まだ送っていない変更も、ごみ箱も）。
      expect({ items: await tab.db.items.toArray(), ledger: await tab.db.ledger.toArray(), trash: await tab.db.trash.toArray() }).toEqual(rows);
      expect(rig.cloud.stored('account-1')).toEqual(copy);

      // 外したあとは、何をしても、要求を出さない。
      const after = await during(rig, async () => {
        await rig.advance(T.pokeDelayMs);
        await writeAndWait(rig, tab, 'c');
        tab.sync.wake();
        tab.sync.retry();
        await rig.advance(DAY);
        await rig.shut(tab);
        const next = rig.tab(storage);
        await next.sync.open();
        await rig.advance(DAY);
        expect(next.status()).toEqual({ link: 'off', account: 'account-1', sync: STOPPED, displaced: null });
      });
      expect(after).toEqual([]);
    }));

  it('外したあとで、選び直すと、同じ名前で、つながる。外しているあいだに書いたものも、届く', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      await writeAndWait(rig, tab, 'a');
      expect(await tab.sync.disconnect()).toEqual({ type: 'unlinked' });
      await writeAndWait(rig, tab, 'b');
      expect(Object.keys(rig.cloud.stored('account-1'))).toEqual(['note/a']);
      expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'linked' });
      await rig.advance();
      expect(rig.cloud.linked('account-1')).toEqual(['phone-0']);
      expect(Object.keys(rig.cloud.stored('account-1'))).toEqual(['note/a', 'note/b']);
      expect(tab.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
    }));

  const UNLINK_FAILS: readonly (readonly [string, () => Response, Trouble])[] = [
    ['届かない', unreachable, { type: 'offline' }],
    ['その日の枠が尽きた', () => refusedWith('busy', { 'retry-after': '60' }), { type: 'busy', retryAfterMs: 60_000 }],
    ['同期を止めている', () => refusedWith('feature-stopped'), { type: 'busy', retryAfterMs: null }],
    ['ログインが切れた', () => refusedWith('signed-out'), { type: 'signed-out' }],
    ['真偽でない答え', () => Response.json({ unlinked: 1 }), { type: 'failed' }],
  ];

  it.each(UNLINK_FAILS)('外す道が、うまくいかなかった（%s）：訳を返す。つないだままで、回し直す', (_name, answer, trouble) =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = await linked(rig, storage);
      rig.cloud.answer(UNLINK, answer);
      expect(await tab.sync.disconnect()).toEqual(trouble);
      await rig.advance();
      expect(await tab.store.link()).toEqual({ account: 'account-1', phase: 'on' });
      expect(tab.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
      expect(storage.links.told).toEqual(['changed']);
      // 回っている（書いたものが、届く）。
      await writeAndWait(rig, tab, 'a');
      expect(rig.cloud.stored('account-1')).toEqual({ 'note/a': N('a') });
    }));

  it('一度も、つないでいない端末：何も呼ばずに、unlinked（保存の名前も、決めない）', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      await tab.sync.open();
      expect(await tab.sync.disconnect()).toEqual({ type: 'unlinked' });
      expect(rig.cloud.calls).toEqual([]);
      expect(await tab.db.ledger.count()).toBe(0);
      expect(tab.status().link).toBe('none');
    }));

  it('外された端末（cut）を、本人が外す：外す道は、一覧に無い、と答えるが、外した、と覚える（off）', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      rig.cloud.person('account-1').devices.clear();
      await writeAndWait(rig, tab, 'a');
      expect(tab.status()).toMatchObject({ link: 'cut', sync: STOPPED });
      expect(await tab.sync.disconnect()).toEqual({ type: 'unlinked' });
      expect(await tab.store.link()).toEqual({ account: 'account-1', phase: 'off' });
      // 外せなかったときも、外された端末は、回し直さない。
      expect(await tab.store.cutOff()).toBe(false);
    }));

  it('外された端末（cut）で、外す道が、うまくいかなくても、回し直さない', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      rig.cloud.person('account-1').devices.clear();
      await writeAndWait(rig, tab, 'a');
      rig.cloud.answer(UNLINK, unreachable);
      const routes = await during(rig, async () => {
        expect(await tab.sync.disconnect()).toEqual({ type: 'offline' });
        await rig.advance(DAY);
      });
      expect(routes).toEqual([UNLINK]);
      expect(tab.status()).toMatchObject({ link: 'cut', sync: STOPPED });
    }));

  it('飛んでいる同期の要求は、やめてから、外す（その要求が、あとで、つながれていない、と断られても、外された、とは覚えない）', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      const gate = rig.cloud.hold(SYNC);
      await writeAndWait(rig, tab, 'a');
      expect(gate.reached).toBe(true);
      expect(tab.status().sync).toEqual({ state: 'syncing' });
      expect(await tab.sync.disconnect()).toEqual({ type: 'unlinked' });
      gate.open();
      await rig.advance(DAY);
      // やめた要求は、サーバーに渡っていない。
      expect(rig.cloud.routes().at(-1)).toBe(UNLINK);
      expect(await tab.store.link()).toEqual({ account: 'account-1', phase: 'off' });
      expect(tab.status()).toEqual({ link: 'off', account: 'account-1', sync: STOPPED, displaced: null });
    }));

  it('今のログインが、この保存を、つないだ人でなければ、外さない（switched）。どちらの人の一覧も、変わらない。つないだ人が、ログインし直せば、外せる', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      rig.cloud.person('account-2').devices.set('phone-0', 5);
      rig.cloud.who = TWO;
      expect(await tab.sync.disconnect()).toEqual({ type: 'switched' });
      expect(rig.cloud.calls.at(-1)).toMatchObject({ route: UNLINK, as: 'account-2', meant: 'account-1' });
      expect([rig.cloud.linked('account-1'), rig.cloud.linked('account-2')]).toEqual([['phone-0'], ['phone-0']]);
      // 回し直した仕掛けは、次の同期の要求を断られて、止まる（外された、と覚える）。
      await rig.advance(DAY);
      expect(await tab.store.link()).toEqual({ account: 'account-1', phase: 'cut' });
      expect(await tab.sync.disconnect()).toEqual({ type: 'switched' });
      rig.cloud.who = ONE;
      expect(await tab.sync.disconnect()).toEqual({ type: 'unlinked' });
      expect([rig.cloud.linked('account-1'), rig.cloud.linked('account-2')]).toEqual([[], ['phone-0']]);
      expect(tab.status()).toEqual({ link: 'off', account: 'account-1', sync: STOPPED, displaced: null });
    }));
});

describe('サーバーに、つながれていない、と断られたとき（外された）', () => {
  it('そう覚えて（cut）、止まる。つなぐ道を、勝手には呼ばない。書いても・時が経っても・画面に戻っても・試し直しても・読み込み直しても、要求を出さない。端末の中身は、残る', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = await linked(rig, storage);
      await writeAndWait(rig, tab, 'a');
      // ほかの端末から、この端末を外した。
      rig.cloud.person('account-1').devices.delete('phone-0');
      const routes = await during(rig, async () => {
        await writeAndWait(rig, tab, 'b');
      });
      expect(routes).toEqual([SYNC]);
      expect(await tab.store.link()).toEqual({ account: 'account-1', phase: 'cut' });
      expect(tab.status()).toEqual({ link: 'cut', account: 'account-1', sync: STOPPED, displaced: null });
      // 様子は、断られた → 覚えた、の順に出る。
      expect(tab.statuses.slice(-2)).toEqual([
        { link: 'on', account: 'account-1', sync: { state: 'blocked', why: 'unlinked' }, displaced: null },
        { link: 'cut', account: 'account-1', sync: STOPPED, displaced: null },
      ]);
      expect(storage.links.told).toEqual(['changed', 'changed']);
      // 最後に済んだ時刻は、残す（いつまでの分が、届いているかが、分かる）。
      expect((await tab.store.state()).syncedAt).not.toBeNull();

      const after = await during(rig, async () => {
        await writeAndWait(rig, tab, 'c');
        tab.sync.wake();
        tab.sync.retry();
        await rig.advance(DAY);
        tab.sync.wake();
        tab.sync.retry();
        await rig.advance();
        await rig.shut(tab);
        const next = rig.tab(storage);
        await next.sync.open();
        await rig.advance(DAY);
        expect(next.status()).toEqual({ link: 'cut', account: 'account-1', sync: STOPPED, displaced: null });
        expect(await next.kept()).toEqual(['note/a', 'note/b', 'note/c']);
      });
      expect(after).toEqual([]);
      expect(rig.cloud.linked('account-1')).toEqual([]);
      expect(Object.keys(rig.cloud.stored('account-1'))).toEqual(['note/a']);
    }));

  it('つないだあとに、ログインが、別の人に替わったら、その人の一覧に、この端末の名前があっても、何も送り込まず・受け取らずに、止まる。つないだ人が戻って、選び直すと、続きから', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = await linked(rig, storage);
      rig.cloud.who = TWO;
      // 別の人の一覧にも、同じ名前がある（つなぐ途中で、外しそこねた行など）。写しには、その人の物がある。
      const other = await linked(rig, rig.storage('tablet'));
      await writeAndWait(rig, other, 'theirs');
      await rig.shut(other);
      rig.cloud.person('account-2').devices.set('phone-0', rig.clock.now());

      const from = rig.cloud.calls.length;
      await writeAndWait(rig, tab, 'mine');
      expect(rig.cloud.calls.slice(from).map(({ route, as, meant }) => [route, as, meant])).toEqual([[SYNC, 'account-2', 'account-1']]);
      expect(tab.status()).toEqual({ link: 'cut', account: 'account-1', sync: STOPPED, displaced: null });
      expect(Object.keys(rig.cloud.stored('account-2'))).toEqual(['note/theirs']);
      expect(await tab.kept()).toEqual(['note/mine']);

      rig.cloud.who = ONE;
      expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'linked' });
      await rig.advance();
      expect(tab.status()).toMatchObject({ link: 'on', account: 'account-1', sync: { state: 'ready' } });
      expect(Object.keys(rig.cloud.stored('account-1'))).toEqual(['note/mine']);
    }));

  it('本人が、選び直すと、つながって、外されていたあいだに書いたものが、届く', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      rig.cloud.person('account-1').devices.clear();
      await writeAndWait(rig, tab, 'a');
      expect(tab.status().link).toBe('cut');
      expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'linked' });
      await rig.advance();
      expect(tab.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
      expect(rig.cloud.stored('account-1')).toEqual({ 'note/a': N('a') });
    }));

  it('覚えを書けなかったら、誤りを、console.error に出す（回す仕掛けは、止まったまま）', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      const boom = new Error('書けない');
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(tab.store, 'cutOff').mockRejectedValue(boom);
      rig.cloud.person('account-1').devices.clear();
      const routes = await during(rig, async () => {
        await writeAndWait(rig, tab, 'a');
        await rig.advance(DAY);
      });
      expect(routes).toEqual([SYNC]);
      expect(error.mock.calls).toEqual([[boom]]);
      expect(tab.status()).toMatchObject({ link: 'on', sync: { state: 'blocked', why: 'unlinked' } });
    }));
});

describe('通されなくなって、止まったあとの、始め直し', () => {
  /** 止まる訳と、その訳で断るようにする手・また通るようにする手。 */
  const HALTS: readonly (readonly ['signed-out' | 'not-admitted' | 'suspended' | 'withdrawing' | 'sync-held', (cloud: Cloud) => void, (cloud: Cloud) => void])[] = [
    ['signed-out', (cloud) => (cloud.who = null), (cloud) => (cloud.who = ONE)],
    ['not-admitted', (cloud) => (cloud.who = { ...ONE, admitted: false }), (cloud) => (cloud.who = ONE)],
    ['suspended', (cloud) => (cloud.who = { ...ONE, suspended: true }), (cloud) => (cloud.who = ONE)],
    ['withdrawing', (cloud) => (cloud.person('account-1').withdrawing = { requestedAt: START, dueAt: START + 7 * DAY }), (cloud) => (cloud.person('account-1').withdrawing = null)],
    ['sync-held', (cloud) => (cloud.person('account-1').heldSince = START), (cloud) => (cloud.person('account-1').heldSince = null)],
  ];

  it.each(HALTS)(
    '%s で止まったら：つないだまま。時計では、始め直さない。画面に戻った・つながった（wake）では、止まってから、決めた間が過ぎていれば、要求を1つ出す',
    (why, halt, lift) =>
      scene(async (rig) => {
        const tab = await linked(rig);
        halt(rig.cloud);
        expect(await during(rig, () => writeAndWait(rig, tab, 'a'))).toEqual([SYNC]);
        const halted = { link: 'on', account: 'account-1', sync: { state: 'blocked', why }, displaced: null };
        expect(tab.status()).toEqual(halted);
        expect(await tab.store.link()).toEqual({ account: 'account-1', phase: 'on' });

        // 時が経つだけ・手元で書くだけでは、試さない。
        expect(
          await during(rig, async () => {
            await rig.advance(7 * DAY);
            await writeAndWait(rig, tab, 'b');
          }),
        ).toEqual([]);

        // 間が過ぎているので、画面に戻ると、1回だけ試す（まだ、通らない）。
        expect(
          await during(rig, async () => {
            tab.sync.wake();
            await rig.advance();
          }),
        ).toEqual([SYNC]);
        expect(tab.status()).toEqual(halted);

        // 止まり直してから、間が過ぎるまでは、何度戻っても、試さない。
        expect(
          await during(rig, async () => {
            tab.sync.wake();
            await rig.advance(HALT_RETRY_MS - 1);
            tab.sync.wake();
            await rig.advance();
          }),
        ).toEqual([]);

        // 過ぎたら、試す。通るようになっていれば、回り始めて、待っていた変更が、届く。
        lift(rig.cloud);
        await rig.advance(1);
        tab.sync.wake();
        await rig.advance();
        expect(tab.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
        expect(Object.keys(rig.cloud.stored('account-1'))).toEqual(['note/a', 'note/b']);
      }),
  );

  it.each(HALTS)('%s で止まったあと、本人が、試し直す（retry）と、間を待たずに、始め直す', (why, halt, lift) =>
    scene(async (rig) => {
      const tab = await linked(rig);
      halt(rig.cloud);
      await writeAndWait(rig, tab, 'a');
      expect(tab.status().sync).toEqual({ state: 'blocked', why });
      expect(
        await during(rig, async () => {
          tab.sync.retry();
          await rig.advance();
        }),
      ).toEqual([SYNC]);
      expect(tab.status().sync).toEqual({ state: 'blocked', why });
      lift(rig.cloud);
      tab.sync.retry();
      await rig.advance();
      expect(tab.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
      expect(rig.cloud.stored('account-1')).toEqual({ 'note/a': N('a') });
    }));

  it('管理者に、同期を止められている人（sync-held）：画面を開くたびに、1回だけ試して、止まる。外す・つなぐは、止められていても、できる（つないだあと、止まる）。一覧に、止めた時刻が載る。戻されると、続きから届く', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = await linked(rig, storage);
      rig.cloud.person('account-1').heldSince = START + 7;
      await writeAndWait(rig, tab, 'a');
      expect(await tab.sync.devices(ONE.id)).toMatchObject({ type: 'listed', devices: [{ device: 'phone-0' }], erasing: null, heldSince: START + 7 });
      await rig.shut(tab);
      const held = { link: 'on', account: 'account-1', sync: { state: 'blocked', why: 'sync-held' }, displaced: null };
      const next = rig.tab(storage);
      expect(
        await during(rig, async () => {
          await next.sync.open();
          await rig.advance(DAY);
        }),
      ).toEqual([SYNC]);
      expect(next.status()).toEqual(held);
      expect(await next.sync.disconnect()).toEqual({ type: 'unlinked' });
      expect(
        await during(rig, async () => {
          expect(await next.sync.connect(ONE.id)).toEqual({ type: 'linked' });
          await rig.advance(DAY);
        }),
      ).toEqual([LINK, SYNC]);
      expect(next.status()).toEqual(held);
      expect(await next.store.link()).toEqual({ account: 'account-1', phase: 'on' });
      expect(await next.kept()).toEqual(['note/a']);
      expect(await next.store.unsent()).toBe(1);
      expect(rig.cloud.stored('account-1')).toEqual({});
      rig.cloud.person('account-1').heldSince = null;
      await rig.shut(next);
      const last = rig.tab(storage);
      await last.sync.open();
      await rig.advance();
      expect(last.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
      expect(rig.cloud.stored('account-1')).toEqual({ 'note/a': N('a') });
      expect(await last.store.unsent()).toBe(0);
    }));

  it('画面が古い（reload）で止まったら、画面に戻っても・試し直しても・ログインが通ると分かっても、始め直さない（読み込み直す）', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      rig.cloud.answer(SYNC, () => Response.json({ status: 'reload' }));
      await writeAndWait(rig, tab, 'a');
      expect(tab.status()).toMatchObject({ link: 'on', sync: { state: 'blocked', why: 'reload' } });
      expect(
        await during(rig, async () => {
          await rig.advance(HALT_RETRY_MS);
          tab.sync.wake();
          tab.sync.retry();
          tab.sync.cleared(ONE.id);
          await rig.advance(DAY);
        }),
      ).toEqual([]);
    }));

  it('止まっていないときの wake・retry は、回す仕掛けに、そのまま渡す（届かなかったあとの待ちは、すぐに試す。間が空いていれば、受け取りに行く）', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      // 届かなかった：やり直しを待っている。
      rig.cloud.answer(SYNC, unreachable, unreachable, unreachable);
      await writeAndWait(rig, tab, 'a');
      expect(tab.status().sync).toMatchObject({ state: 'retrying', why: 'offline' });
      expect(
        await during(rig, async () => {
          tab.sync.wake();
          await rig.advance();
        }),
      ).toEqual([SYNC]);
      expect(tab.status().sync).toMatchObject({ state: 'retrying', why: 'offline' });
      expect(
        await during(rig, async () => {
          tab.sync.retry();
          await rig.advance();
        }),
      ).toEqual([SYNC]);
      tab.sync.retry();
      await rig.advance();
      expect(tab.status().sync).toMatchObject({ state: 'ready' });
      expect(rig.cloud.stored('account-1')).toEqual({ 'note/a': N('a') });
      // 待機：前の1回りから、間が空いていなければ、受け取りに行かない。空いていれば、行く。
      expect(
        await during(rig, async () => {
          tab.sync.wake();
          await rig.advance(T.wakeGapMs);
          tab.sync.wake();
          await rig.advance();
        }),
      ).toEqual([SYNC]);
    }));

  it('計測中（pause）は、要求を出さない。戻す（resume）と、待っていた分を、片付ける', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      tab.sync.pause();
      expect(tab.status().sync).toEqual({ state: 'paused' });
      expect(await during(rig, () => writeAndWait(rig, tab, 'a'))).toEqual([]);
      tab.sync.resume();
      await rig.advance(T.pokeDelayMs);
      expect(rig.cloud.stored('account-1')).toEqual({ 'note/a': N('a') });
    }));

  it('また通ると分かったら（cleared）、間を待たずに、始め直す。ほかの人のこと・止まっていないときは、何もしない', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      const cleared = (shown: string) => during(rig, async () => (tab.sync.cleared(shown), rig.advance()));
      expect(await cleared(ONE.id), '止まっていない').toEqual([]);
      const { who } = rig.cloud;
      rig.cloud.who = null;
      await writeAndWait(rig, tab, 'a');
      expect(tab.status().sync).toEqual({ state: 'blocked', why: 'signed-out' });
      rig.cloud.who = who;
      expect(await cleared(TWO.id), 'ほかの人').toEqual([]);
      expect((await cleared(ONE.id)).length).toBeGreaterThan(0);
      expect(tab.status().sync.state).toBe('ready');
    }));

  it('止まったあとで、計測で止めて、戻しても（pause・resume）、始め直しの間は、止まったときから数える。止めているあいだに、始め直したら、要求は、戻してから出て、そこから数え直す', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      rig.cloud.who = null;
      await writeAndWait(rig, tab, 'a');
      const halted: SyncStatus = { state: 'blocked', why: 'signed-out' };
      expect(tab.status().sync).toEqual(halted);
      const wake = (): Promise<string[]> =>
        during(rig, async () => {
          tab.sync.wake();
          await rig.advance();
        });

      // 止めて、戻しただけ。要求は、出ない。止まってから、間が過ぎる 1 ミリ秒前までは、画面に戻っても、試さない。
      await rig.advance(HALT_RETRY_MS - 1000);
      expect(
        await during(rig, async () => {
          tab.sync.pause();
          await rig.advance();
          tab.sync.resume();
          await rig.advance(999);
          tab.sync.wake();
          await rig.advance();
        }),
      ).toEqual([]);
      expect(tab.status().sync).toEqual(halted);
      // 止まってから（戻してから、ではない）、間が過ぎたら、試す。
      await rig.advance(1);
      expect(await wake()).toEqual([SYNC]);
      expect(tab.status().sync).toEqual(halted);

      // 計測で止めているあいだに、間が過ぎて、画面に戻った：始め直すが、要求は、戻すまで、出さない。
      tab.sync.pause();
      expect(
        await during(rig, async () => {
          await rig.advance(HALT_RETRY_MS);
          tab.sync.wake();
          await rig.advance(MINUTE);
          tab.sync.wake();
          await rig.advance(MINUTE);
        }),
      ).toEqual([]);
      expect(tab.status().sync).toEqual({ state: 'paused' });
      expect(
        await during(rig, async () => {
          tab.sync.resume();
          await rig.advance();
        }),
      ).toEqual([SYNC]);
      expect(tab.status().sync).toEqual(halted);
      // その要求で、止まり直した。間は、そこから数える。
      await rig.advance(HALT_RETRY_MS - 1);
      expect(await wake()).toEqual([]);
      await rig.advance(1);
      expect(await wake()).toEqual([SYNC]);
    }));
});

describe('端末の中身を消す（erase）', () => {
  it('保存ごと消す。サーバーは、呼ばない（写しも、つないだ端末の一覧も、そのまま）。このタブの保存は、もう使えない（つなぐ・外すは、何もしない）', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = await linked(rig, storage);
      await writeAndWait(rig, tab, 'a');
      const routes = await during(rig, async () => {
        expect(await tab.sync.erase()).toBe(true);
        await rig.advance(DAY);
      });
      expect(routes).toEqual([]);
      expect(await storage.factory.databases()).toEqual([]);
      expect(tab.status()).toEqual({ link: 'none', account: null, sync: STOPPED, displaced: 'deleted' });
      expect(storage.links.told).toEqual(['changed', 'wiped']);
      expect(rig.cloud.linked('account-1')).toEqual(['phone-0']);
      expect(rig.cloud.stored('account-1')).toEqual({ 'note/a': N('a') });

      // 消したあとは、読み込み直すまで、何もしない（空の保存を、作り直さない）。
      const after = await during(rig, async () => {
        expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'failed' });
        expect(await tab.sync.disconnect()).toEqual({ type: 'failed' });
        expect(await tab.sync.remove(ONE.id, 'phone-0')).toEqual({ type: 'failed' });
        expect(await tab.sync.eraseCopy(ONE.id)).toEqual({ type: 'failed' });
        expect(await tab.sync.keepCopy(ONE.id)).toEqual({ type: 'failed' });
        expect(await tab.sync.withdraw(ONE.id)).toEqual({ type: 'failed' });
        expect(await tab.sync.cancelWithdrawal(ONE.id)).toEqual({ type: 'failed' });
        expect(await tab.sync.erase()).toBe(false);
        tab.sync.wake();
        tab.sync.retry();
        await rig.advance(DAY);
      });
      expect(after).toEqual([]);
      expect(await storage.factory.databases()).toEqual([]);
    }));

  it('消したあとで、読み込み直すと、何も無い保存（まだ、同期を選んでいない）。選ぶと、新しい名前で、つながって、写しを、受け取る', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = await linked(rig, storage);
      await writeAndWait(rig, tab, 'a');
      expect(await tab.sync.erase()).toBe(true);
      const next = rig.tab(storage);
      await next.sync.open();
      await rig.advance(DAY);
      expect(next.status()).toEqual({ link: 'none', account: null, sync: STOPPED, displaced: null });
      expect(await next.kept()).toEqual([]);
      expect(await next.sync.connect(ONE.id)).toEqual({ type: 'linked' });
      await rig.advance();
      expect(rig.cloud.linked('account-1')).toEqual(['phone-0', 'phone-1']);
      expect(await next.kept()).toEqual(['note/a']);
    }));

  it('別のアカウントの写しに、つないだことのある保存も、消してから、読み込み直せば、今のログインの人の写しに、つなげる', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = await linked(rig, storage);
      await writeAndWait(rig, tab, 'mine');
      rig.cloud.who = TWO;
      expect(await tab.sync.connect(TWO.id)).toEqual({ type: 'other-account' });
      expect(await tab.sync.erase()).toBe(true);
      const next = rig.tab(storage);
      await next.sync.open();
      expect(await next.sync.connect(TWO.id)).toEqual({ type: 'linked' });
      await rig.advance();
      expect(next.status()).toMatchObject({ link: 'on', account: 'account-2', sync: { state: 'ready' } });
      // 前の人のデータは、今の人の写しに、入らない。
      expect(rig.cloud.stored('account-2')).toEqual({});
      expect(rig.cloud.stored('account-1')).toEqual({ 'note/mine': N('mine') });
    }));

  it('同期を選んでいない端末でも、消せる（要求は、出さない）', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = rig.tab(storage);
      await tab.store.edit('note', 'a', N('a'));
      expect(await tab.sync.erase()).toBe(true);
      expect(await storage.factory.databases()).toEqual([]);
      expect(rig.cloud.calls).toEqual([]);
      expect(tab.status()).toEqual({ link: 'none', account: null, sync: STOPPED, displaced: 'deleted' });
    }));

  it('ほかのタブは、知らせを聞いて、保存を閉じ、開き直さない（回す仕掛けも、止まる）。保存の知らせが届かないタブ（接続を、ブラウザに閉じられていた）も、空の保存を、作り直さない', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const a = await linked(rig, storage);
      const b = rig.tab(storage, false);
      const c = rig.tab(storage, false);
      await b.sync.open();
      await c.sync.open();
      await rig.advance();
      expect(b.status()).toMatchObject({ link: 'on', sync: { state: 'standby' } });
      // タブ c の接続は、ブラウザが閉じた（保存の知らせは、届かない）。
      forceCloseDatabase(c.db.backendDB() as unknown as Parameters<typeof forceCloseDatabase>[0]);
      while (c.db.isOpen()) await tick();

      expect(await a.sync.erase()).toBe(true);
      await rig.advance();
      for (const tab of [b, c]) {
        expect(tab.status()).toEqual({ link: 'on', account: 'account-1', sync: STOPPED, displaced: 'deleted' });
        expect(tab.displaced).toEqual(['deleted']);
        await expect(tab.store.edit('note', 'x', N('x'))).rejects.toMatchObject({ name: 'DatabaseClosedError' });
        await expect(tab.store.link()).rejects.toMatchObject({ name: 'DatabaseClosedError' });
      }
      await rig.advance(DAY);
      expect(await storage.factory.databases()).toEqual([]);
    }));

  it('ほかの接続が、保存を閉じないあいだは、終わらない。そのとき、blocked を呼ぶ', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = await linked(rig, storage);
      const raw = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = storage.factory.open('test');
        request.onsuccess = () => {
          resolve(request.result);
        };
        request.onerror = () => {
          reject(request.error ?? new Error('開けない'));
        };
      });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const blocked = vi.fn();
      let done: boolean | null = null;
      const erasing = tab.sync.erase(blocked).then((erased) => {
        done = erased;
      });
      while (blocked.mock.calls.length === 0) await tick();
      for (let spin = 0; spin < 50; spin++) await tick();
      expect(done).toBeNull();
      // 回す仕掛けは、もう止めてある。ほかのタブへの知らせも、消し終わる前に、出してある。
      expect(tab.status().sync).toEqual(STOPPED);
      expect(storage.links.told.at(-1)).toBe('wiped');
      raw.close();
      await erasing;
      expect(done).toBe(true);
      expect(await storage.factory.databases()).toEqual([]);
      warn.mockRestore();
    }));

  it('消せなかったら、投げる（回す仕掛けは、止めたまま）', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      vi.spyOn(tab.db, 'delete').mockRejectedValue(new Error('消せない'));
      await expect(tab.sync.erase()).rejects.toThrow('消せない');
      expect(tab.status().sync).toEqual(STOPPED);
      expect(await during(rig, () => rig.advance(DAY))).toEqual([]);
    }));
});

describe('退会（withdraw・cancelWithdrawal。DK-0082）', () => {
  it('選ぶ：予約の時刻を返す。端末の覚えも、中身も、変えない。次の要求で、ログインが切れている、と断られて、止まる', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = await linked(rig, storage);
      await writeAndWait(rig, tab, 'a');
      const routes = await during(rig, async () => {
        expect(await tab.sync.withdraw(ONE.id)).toEqual({ type: 'withdrawing', requestedAt: rig.clock.now(), dueAt: rig.clock.now() + 7 * DAY });
        await rig.advance();
      });
      expect(routes).toEqual([WITHDRAW]);
      expect(tab.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
      expect(await during(rig, () => writeAndWait(rig, tab, 'b'))).toEqual([SYNC]);
      expect(tab.status()).toEqual({ link: 'on', account: 'account-1', sync: { state: 'blocked', why: 'signed-out' }, displaced: null });
      expect(await tab.store.link()).toEqual({ account: 'account-1', phase: 'on' });
      expect(await tab.kept()).toEqual(['note/a', 'note/b']);
      expect(await tab.store.unsent()).toBe(1);
      expect(storage.links.told).toEqual(['changed']);
    }));

  it('取り消す：ログインし直して開くと、予約があるので、止まっている（withdrawing）。取り消すと、間を待たずに、始め直して、待っていた変更が、届く', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = await linked(rig, storage);
      await tab.sync.withdraw(ONE.id);
      await writeAndWait(rig, tab, 'a');
      await rig.shut(tab);
      rig.cloud.who = ONE;
      const next = rig.tab(storage);
      expect(
        await during(rig, async () => {
          await next.sync.open();
          await rig.advance(DAY);
        }),
      ).toEqual([SYNC]);
      expect(next.status()).toEqual({ link: 'on', account: 'account-1', sync: { state: 'blocked', why: 'withdrawing' }, displaced: null });
      expect(
        await during(rig, async () => {
          expect(await next.sync.cancelWithdrawal(ONE.id)).toEqual({ type: 'cancelled', was: true });
          await rig.advance();
        }),
      ).toEqual([CANCEL, SYNC]);
      expect(next.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
      expect(rig.cloud.stored('account-1')).toEqual({ 'note/a': N('a') });
      expect(await next.store.unsent()).toBe(0);
    }));

  it('管理者が、先に取り消していても（was は偽）、止まっていれば、始め直す', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      rig.cloud.person('account-1').withdrawing = { requestedAt: START, dueAt: START + 7 * DAY };
      await writeAndWait(rig, tab, 'a');
      expect(tab.status().sync).toEqual({ state: 'blocked', why: 'withdrawing' });
      rig.cloud.person('account-1').withdrawing = null;
      expect(await tab.sync.cancelWithdrawal(ONE.id)).toEqual({ type: 'cancelled', was: false });
      await rig.advance();
      expect(tab.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
    }));

  it('同期を選んでいない端末・外した端末からも、選べて、取り消せる。覚えは、変えず、回し始めない', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const never = rig.tab(storage);
      const off = await linked(rig);
      expect(await off.sync.disconnect()).toEqual({ type: 'unlinked' });
      const routes = await during(rig, async () => {
        for (const tab of [never, off]) {
          expect((await tab.sync.withdraw(ONE.id)).type).toBe('withdrawing');
          rig.cloud.who = ONE;
          expect(await tab.sync.cancelWithdrawal(ONE.id)).toEqual({ type: 'cancelled', was: true });
        }
        await rig.advance(DAY);
      });
      expect(routes).toEqual([WITHDRAW, CANCEL, WITHDRAW, CANCEL]);
      expect(storage.names).toBe(0);
      expect(never.status()).toEqual({ link: 'none', account: null, sync: STOPPED, displaced: null });
      expect(off.status()).toEqual({ link: 'off', account: 'account-1', sync: STOPPED, displaced: null });
    }));

  it('予約が、取り消されずに、消えたあと、新しいアカウントで戻った端末：前の写しにつないだ保存なので、つながない（other-account）。中身は、残る', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = await linked(rig, storage);
      await writeAndWait(rig, tab, 'a');
      await tab.sync.withdraw(ONE.id);
      rig.cloud.people.delete('account-1');
      rig.cloud.who = { ...ONE, id: 'account-1-again' };
      await rig.shut(tab);
      const next = rig.tab(storage);
      await next.sync.open();
      await rig.advance();
      expect(next.status()).toEqual({ link: 'cut', account: 'account-1', sync: STOPPED, displaced: null });
      expect(await next.sync.connect('account-1-again')).toEqual({ type: 'other-account' });
      expect(await next.kept()).toEqual(['note/a']);
      expect(rig.cloud.stored('account-1-again')).toEqual({});
    }));

  const WITHDRAW_FAILS: readonly (readonly [string, () => Response, Withdrawn])[] = [
    ['ログインしていない', () => refusedWith('signed-out'), { type: 'signed-out' }],
    ['届かない', unreachable, { type: 'offline' }],
    ['その日の枠が尽きた', () => refusedWith('busy', { 'retry-after': '30' }), { type: 'busy', retryAfterMs: 30_000 }],
    ['止めている', () => refusedWith('feature-stopped'), { type: 'busy', retryAfterMs: null }],
    ['予約の無い答え', () => Response.json({}), { type: 'failed' }],
    ['予約の形が違う答え', () => Response.json({ withdrawing: { requestedAt: 1 } }), { type: 'failed' }],
  ];

  it.each(WITHDRAW_FAILS)('予約を、置けなかった（%s）：訳を返す。つないだまま、回り続ける', (_name, answer, trouble) =>
    scene(async (rig) => {
      const tab = await linked(rig);
      rig.cloud.answer(WITHDRAW, answer);
      expect(await tab.sync.withdraw(ONE.id)).toEqual(trouble);
      await writeAndWait(rig, tab, 'a');
      expect(tab.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
      expect(rig.cloud.stored('account-1')).toEqual({ 'note/a': N('a') });
    }));

  const CANCEL_FAILS: readonly (readonly [string, () => Response, WithdrawalCancelled])[] = [
    ['ログインしていない', () => refusedWith('signed-out'), { type: 'signed-out' }],
    ['届かない', unreachable, { type: 'offline' }],
    ['サイトを止めている', () => refusedWith('maintenance'), { type: 'busy', retryAfterMs: null }],
    ['欄の無い答え', () => Response.json({}), { type: 'failed' }],
    ['欄の形が違う答え', () => Response.json({ cancelled: 'yes' }), { type: 'failed' }],
  ];

  it.each(CANCEL_FAILS)('予約を、取り消せなかった（%s）：訳を返す。止まったまま（始め直さない）', (_name, answer, trouble) =>
    scene(async (rig) => {
      const tab = await linked(rig);
      rig.cloud.person('account-1').withdrawing = { requestedAt: START, dueAt: START + 7 * DAY };
      await writeAndWait(rig, tab, 'a');
      rig.cloud.answer(CANCEL, answer);
      expect(
        await during(rig, async () => {
          expect(await tab.sync.cancelWithdrawal(ONE.id)).toEqual(trouble);
          await rig.advance();
        }),
      ).toEqual([CANCEL]);
      expect(tab.status().sync).toEqual({ state: 'blocked', why: 'withdrawing' });
    }));

  it('取り消す道を待っているあいだに、片付けたら、始め直さない', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      rig.cloud.person('account-1').withdrawing = { requestedAt: START, dueAt: START + 7 * DAY };
      await writeAndWait(rig, tab, 'a');
      const gate = rig.cloud.hold(CANCEL);
      const cancelling = tab.sync.cancelWithdrawal(ONE.id);
      await rig.settle();
      expect(gate.reached).toBe(true);
      tab.sync.close();
      gate.open();
      expect(await cancelling).toEqual({ type: 'cancelled', was: true });
      await rig.advance(DAY);
      expect(rig.cloud.routes().at(-1)).toBe(CANCEL);
      expect(tab.runner.status()).toEqual(STOPPED);
    }));

  it('続けて呼んでも、順に行う（予約を置く道が済んでから、取り消す道を呼ぶ。そのときは、もうログインが切れている）', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      const gate = rig.cloud.hold(WITHDRAW);
      const withdrawing = tab.sync.withdraw(ONE.id);
      const cancelling = tab.sync.cancelWithdrawal(ONE.id);
      await rig.settle();
      expect(gate.reached).toBe(true);
      expect(rig.cloud.count(CANCEL)).toBe(0);
      gate.open();
      expect((await withdrawing).type).toBe('withdrawing');
      expect(await cancelling).toEqual({ type: 'signed-out' });
      expect(rig.cloud.routes().slice(-2)).toEqual([WITHDRAW, CANCEL]);
      expect(rig.cloud.person('account-1').withdrawing).not.toBeNull();
    }));

  it('取り消す道を待っているあいだに選んだ操作（退会・外す）も、取り消しが済んでから、始まる', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      const gate = rig.cloud.hold(CANCEL);
      const cancelling = tab.sync.cancelWithdrawal(ONE.id);
      const unlinking = tab.sync.disconnect();
      const withdrawing = tab.sync.withdraw(ONE.id);
      await rig.settle();
      expect(gate.reached).toBe(true);
      expect([rig.cloud.count(UNLINK), rig.cloud.count(WITHDRAW)]).toEqual([0, 0]);
      gate.open();
      expect(await cancelling).toEqual({ type: 'cancelled', was: false });
      expect(await unlinking).toEqual({ type: 'unlinked' });
      expect((await withdrawing).type).toBe('withdrawing');
      expect(rig.cloud.routes().slice(-3)).toEqual([CANCEL, UNLINK, WITHDRAW]);
    }));

  describe('取り消す前に出た同期の要求が、まだ飛んでいるとき', () => {
    const LATE = (): Response => refusedWith('withdrawing');
    const reserve = (rig: Rig): void => {
      rig.cloud.person('account-1').withdrawing = { requestedAt: START, dueAt: START + 7 * DAY };
    };
    /** 予約があるあいだに、`a` を書いて、その要求が、答えを待っている所。答えは、`answers`（空なら、着いたときの、サーバーの答え）。 */
    async function flying(rig: Rig, tab: Tab, ...answers: (() => Response)[]): Promise<{ readonly open: () => void }> {
      reserve(rig);
      const gate = rig.cloud.hold(SYNC);
      rig.cloud.answer(SYNC, ...answers);
      await writeAndWait(rig, tab, 'a');
      expect(gate.reached).toBe(true);
      expect(tab.status().sync).toEqual({ state: 'syncing' });
      return gate;
    }
    /** このあとで、また予約が置かれたら、1回の要求で、止まる（始め直しの印が、残っていない）。 */
    async function stopsAtOnce(rig: Rig, tab: Tab): Promise<void> {
      reserve(rig);
      expect(
        await during(rig, async () => {
          await writeAndWait(rig, tab, 'z');
          await rig.advance(DAY);
        }),
      ).toEqual([SYNC]);
      expect(tab.status().sync).toEqual({ state: 'blocked', why: 'withdrawing' });
    }

    it('その断り（withdrawing）が、取り消した答えのあとに着いても、止まったままにならない：1回だけ始め直して、届く。止まった様子は、出さない', () =>
      scene(async (rig) => {
        const tab = await linked(rig);
        const gate = await flying(rig, tab, LATE);
        const seen = tab.statuses.length;
        const routes = await during(rig, async () => {
          expect(await tab.sync.cancelWithdrawal(ONE.id)).toEqual({ type: 'cancelled', was: true });
          expect(tab.status().sync).toEqual({ state: 'syncing' });
          gate.open();
          await rig.advance();
        });
        expect(routes).toEqual([CANCEL, SYNC, SYNC]);
        expect(tab.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
        expect(tab.statuses.slice(seen).filter((status) => status.sync.state === 'blocked')).toEqual([]);
        expect(rig.cloud.stored('account-1')).toEqual({ 'note/a': N('a') });
        await stopsAtOnce(rig, tab);
      }));

    it('始め直した要求も、断られたら、止まる（余分に出す要求は、1回まで）。そのあとは、時が経っても、出さない', () =>
      scene(async (rig) => {
        const tab = await linked(rig);
        const gate = await flying(rig, tab, LATE, LATE);
        const routes = await during(rig, async () => {
          await tab.sync.cancelWithdrawal(ONE.id);
          gate.open();
          await rig.advance(DAY);
        });
        expect(routes).toEqual([CANCEL, SYNC, SYNC]);
        expect(tab.status().sync).toEqual({ state: 'blocked', why: 'withdrawing' });
      }));

    it('断られずに済んだときは、始め直さない', () =>
      scene(async (rig) => {
        const tab = await linked(rig);
        const gate = await flying(rig, tab);
        expect(
          await during(rig, async () => {
            await tab.sync.cancelWithdrawal(ONE.id);
            gate.open();
            await rig.advance();
          }),
        ).toEqual([CANCEL, SYNC]);
        expect(tab.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
        await stopsAtOnce(rig, tab);
      }));

    it('ほかの訳で断られたときも、始め直さない', () =>
      scene(async (rig) => {
        const tab = await linked(rig);
        const gate = await flying(rig, tab, () => refusedWith('signed-out'));
        expect(
          await during(rig, async () => {
            await tab.sync.cancelWithdrawal(ONE.id);
            gate.open();
            await rig.advance(DAY);
          }),
        ).toEqual([CANCEL, SYNC]);
        expect(tab.status().sync).toEqual({ state: 'blocked', why: 'signed-out' });
      }));

    it('計測で止めたら（pause）、飛んでいた要求は、やめる。止めているあいだは、始め直さず、戻したとき（resume）に、続きから届く', () =>
      scene(async (rig) => {
        const tab = await linked(rig);
        const gate = await flying(rig, tab);
        expect(
          await during(rig, async () => {
            await tab.sync.cancelWithdrawal(ONE.id);
            tab.sync.pause();
            gate.open();
            await rig.advance(DAY);
          }),
        ).toEqual([CANCEL]);
        expect(tab.status().sync).toEqual({ state: 'paused' });
        expect(
          await during(rig, async () => {
            tab.sync.resume();
            await rig.advance();
          }),
        ).toEqual([SYNC]);
        expect(rig.cloud.stored('account-1')).toEqual({ 'note/a': N('a') });
        await stopsAtOnce(rig, tab);
      }));

    it('計測で止めているあいだに、取り消したときも、戻してから、届く（止めているあいだは、要求を出さない）', () =>
      scene(async (rig) => {
        const tab = await linked(rig);
        const gate = await flying(rig, tab);
        tab.sync.pause();
        gate.open();
        expect(
          await during(rig, async () => {
            await tab.sync.cancelWithdrawal(ONE.id);
            await rig.advance(DAY);
          }),
        ).toEqual([CANCEL]);
        tab.sync.resume();
        await rig.advance();
        expect(rig.cloud.stored('account-1')).toEqual({ 'note/a': N('a') });
        await stopsAtOnce(rig, tab);
      }));

    it.each<readonly [name: string, next: (tab: Tab) => Promise<unknown>, routes: string[], link: DeviceSyncStatus['link']]>([
      ['外す', (tab) => tab.sync.disconnect(), [CANCEL, UNLINK], 'off'],
      ['サーバーの写しを消す', (tab) => tab.sync.eraseCopy(ONE.id), [CANCEL, ERASE], 'cut'],
      [
        '片付ける',
        async (tab) => {
          tab.sync.close();
        },
        [CANCEL],
        'on',
      ],
    ])('続けて「%s」を選ぶと、止まったまま（始め直さない）', (_name, next, routes, link) =>
      scene(async (rig) => {
        const tab = await linked(rig);
        const gate = await flying(rig, tab, LATE);
        expect(
          await during(rig, async () => {
            await tab.sync.cancelWithdrawal(ONE.id);
            await next(tab);
            gate.open();
            await rig.advance(DAY);
          }),
        ).toEqual(routes);
        expect(tab.runner.status()).toEqual(STOPPED);
        expect(tab.status().link).toBe(link);
      }),
    );

    it('要求を出したのが、ほかのタブ（持ち主）なら、そのタブは止まり、取り消したタブが、持ち主になって、届ける。余分な要求は、1回', () =>
      scene(async (rig) => {
        const storage = rig.storage();
        const owner = await linked(rig, storage);
        const here = rig.tab(storage, false);
        await here.sync.open();
        await rig.advance();
        const gate = await flying(rig, owner, LATE);
        owner.shown = false;
        here.shown = true;
        expect(here.status().sync).toEqual({ state: 'standby' });
        const routes = await during(rig, async () => {
          expect(await here.sync.cancelWithdrawal(ONE.id)).toEqual({ type: 'cancelled', was: true });
          gate.open();
          await rig.advance();
        });
        expect(routes).toEqual([CANCEL, SYNC, SYNC]);
        expect(owner.status().sync).toEqual({ state: 'blocked', why: 'withdrawing' });
        expect(here.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
        expect(rig.cloud.stored('account-1')).toEqual({ 'note/a': N('a') });
        await stopsAtOnce(rig, here);
      }));
  });
});

describe('サーバーの写しを消す（eraseCopy・keepCopy）', () => {
  const WEEK = 7 * DAY;
  const sorted = (names: string[]): string[] => [...names].sort();

  it('予約を置く道を呼び、この端末は、外された、と覚えて（cut）、止まる。端末の中身も、サーバーの写しも、つないだ端末の一覧も、そのまま。そのあとは、書いても・時が経っても・画面に戻っても・試し直しても、要求を出さない', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = await linked(rig, storage);
      await writeAndWait(rig, tab, 'a');
      const at = rig.clock.now();
      const routes = await during(rig, async () => {
        expect(await tab.sync.eraseCopy(ONE.id)).toEqual({ type: 'erasing', requestedAt: at, dueAt: at + WEEK });
        await rig.advance();
      });
      expect(routes).toEqual([ERASE]);
      expect(tab.status()).toEqual({ link: 'cut', account: 'account-1', sync: STOPPED, displaced: null });
      expect(await tab.store.link()).toEqual({ account: 'account-1', phase: 'cut' });
      expect(storage.links.told).toEqual(['changed', 'changed']);
      expect(await tab.kept()).toEqual(['note/a']);
      expect(rig.cloud.linked('account-1')).toEqual(['phone-0']);
      expect(rig.cloud.stored('account-1')).toEqual({ 'note/a': N('a') });
      expect(rig.cloud.person('account-1').erasing).toEqual({ requestedAt: at, dueAt: at + WEEK });
      const after = await during(rig, async () => {
        await writeAndWait(rig, tab, 'b');
        tab.sync.wake();
        tab.sync.retry();
        await rig.advance(DAY);
      });
      expect(after).toEqual([]);
      expect(sorted(await tab.kept())).toEqual(['note/a', 'note/b']);
    }));

  it('もう一度選んでも、前の予約のまま（期限は、延びない）。一覧の答えに、予約が載る', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      const at = rig.clock.now();
      await tab.sync.eraseCopy(ONE.id);
      await rig.advance(DAY);
      expect(await tab.sync.eraseCopy(ONE.id)).toEqual({ type: 'erasing', requestedAt: at, dueAt: at + WEEK });
      expect(await tab.sync.devices(ONE.id)).toEqual({
        type: 'listed',
        devices: [{ device: 'phone-0', linkedAt: START, here: true, traits: null }],
        limit: 3,
        erasing: { requestedAt: at, dueAt: at + WEEK },
        heldSince: null,
      });
    }));

  it('さいごに分かった一覧（seen）：読むまでは、分からない。読んだ・ここから替えたときに替わり、聞き手に伝える。ほかの人のことは、答えない', () =>
    scene(async (rig) => {
      const tab = await linked(rig, rig.storage('phone'));
      const tablet = await linked(rig, rig.storage('tablet'));
      const names = () => tab.sync.seen(ONE.id).devices?.map(({ device, here }) => `${device}${here ? '（ここ）' : ''}`) ?? null;
      let told = 0;
      tab.sync.subscribe(() => (told += 1));
      expect(tab.sync.seen(ONE.id), 'つなげたので、写しを消す予約は無い').toEqual({ devices: null, full: false, erasing: false });
      expect([(await tab.sync.devices(ONE.id)).type, told]).toEqual(['listed', 1]);
      expect([names(), tab.sync.seen(ONE.id).full]).toEqual([['phone-0（ここ）', 'tablet-0'], false]);
      const same = tab.sync.seen(ONE.id);
      await tab.sync.devices(ONE.id);
      expect([tab.sync.seen(ONE.id) === same, told], '同じなら、伝えない').toEqual([true, 1]);
      expect(tab.sync.seen('account-2')).toEqual({ devices: null, full: false, erasing: null });
      await tablet.sync.disconnect();
      expect(names(), 'ほかの端末のことは、読むまで、分からない').toEqual(['phone-0（ここ）', 'tablet-0']);
      await tab.sync.devices(ONE.id);
      expect(names()).toEqual(['phone-0（ここ）']);
      await tab.sync.disconnect();
      expect(names()).toEqual([]);
      await tab.sync.connect(ONE.id);
      expect(names()).toEqual(['phone-0（ここ）']);
      rig.cloud.next[LIST] = [() => refusedWith('busy')];
      expect((await tab.sync.devices(ONE.id)).type).toBe('busy');
      expect(names(), '読めなければ、前のまま').toEqual(['phone-0（ここ）']);
    }));

  it('一覧を読んでいるあいだに、ここから外したら、替える前の答えを使わず、1度だけ読み直す', () =>
    scene(async (rig) => {
      const tab = await linked(rig, rig.storage('phone'));
      await linked(rig, rig.storage('tablet'));
      const old = { devices: ['phone-0', 'tablet-0'].map((device) => ({ device, linkedAt: START })), limit: 3, erasing: null, heldSince: null };
      const late = async () => (expect((await tab.sync.remove(ONE.id, 'tablet-0')).type).toBe('removed'), Response.json(old));
      await tab.sync.devices(ONE.id);
      const before = rig.cloud.count(LIST);
      rig.cloud.answer(LIST, late);
      const got = await tab.sync.devices(ONE.id);
      expect([got.type === 'listed' && got.devices.map(({ device }) => device), tab.sync.seen(ONE.id).devices?.length, rig.cloud.count(LIST) - before]).toEqual([['phone-0'], 1, 2]);
    }));

  it('写しを消す予約と、いっぱいも、seen で分かる：断られた・置いた・取り消した・外して空いた・ほかのタブでつながった', () =>
    scene(async (rig) => {
      const storage = rig.storage('phone');
      const tab = await linked(rig, storage);
      const beside = rig.tab(storage);
      await beside.sync.open();
      const tablet = await linked(rig, rig.storage('tablet'));
      const seen = (of = tab) => { const { full, erasing } = of.sync.seen(ONE.id); return [full, erasing]; };
      const { dueAt } = (await tablet.sync.eraseCopy(ONE.id)) as { dueAt: number };
      expect(seen(tablet)).toEqual([false, { dueAt }]);
      for (const one of [tab, beside]) expect(await one.sync.connect(ONE.id)).toEqual({ type: 'erasing' });
      expect(seen(), '断られただけでは、いつかは、分からない').toEqual([false, { dueAt: null }]);
      await tab.sync.devices(ONE.id);
      await tab.sync.connect(ONE.id);
      expect(seen(), '分かっている時刻を、消さない').toEqual([false, { dueAt }]);
      expect(await tab.sync.keepCopy(ONE.id)).toEqual({ type: 'kept', was: true });
      expect([seen(), seen(beside)]).toEqual([[false, false], [false, { dueAt: null }]]);
      await tab.sync.disconnect();
      rig.cloud.limit = 1;
      expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'full' });
      expect(seen()).toEqual([true, false]);
      expect(await tab.sync.remove(ONE.id, 'tablet-0')).toEqual({ type: 'removed', was: true });
      expect(seen()).toEqual([false, false]);
      expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'linked' });
      await rig.settle();
      expect([beside.status().link, seen(beside)], 'ほかのタブでつながった').toEqual(['on', [false, false]]);
      await tab.sync.devices(ONE.id);
      expect(seen(), '一覧の数で、いっぱいと分かる').toEqual([true, false]);
      await tab.sync.disconnect();
      expect(seen()).toEqual([false, false]);
    }));

  it('予約があるあいだに、選び直しても（connect）、つながらない（erasing）。覚えず、回し始めない。まだ、同期を選んでいない端末も、同じ', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      await tab.sync.eraseCopy(ONE.id);
      const routes = await during(rig, async () => {
        expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'erasing' });
        await rig.advance(DAY);
      });
      expect(routes).toEqual([LINK]);
      expect(tab.status()).toEqual({ link: 'cut', account: 'account-1', sync: STOPPED, displaced: null });
      const other = rig.tab(rig.storage('tablet'));
      await other.sync.open();
      const more = await during(rig, async () => {
        expect(await other.sync.connect(ONE.id)).toEqual({ type: 'erasing' });
        await rig.advance(DAY);
      });
      expect(more).toEqual([LINK]);
      expect(other.status()).toEqual({ link: 'none', account: null, sync: STOPPED, displaced: null });
      expect(await other.store.link()).toBeNull();
      expect(rig.cloud.linked('account-1')).toEqual(['phone-0']);
    }));

  it('取り消す（keepCopy）：この端末は、外された、のまま（勝手には、つなぎ直さない）。本人が、選び直すと、つながって、続きから、同期する（写しは、前のまま。止まっていたあいだに書いたものも、届く）', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      await writeAndWait(rig, tab, 'a');
      await tab.sync.eraseCopy(ONE.id);
      await writeAndWait(rig, tab, 'b');
      const routes = await during(rig, async () => {
        expect(await tab.sync.keepCopy(ONE.id)).toEqual({ type: 'kept', was: true });
        await rig.advance(DAY);
      });
      expect(routes).toEqual([KEEP]);
      expect(tab.status()).toEqual({ link: 'cut', account: 'account-1', sync: STOPPED, displaced: null });
      expect(rig.cloud.person('account-1').erasing).toBeNull();
      expect(rig.cloud.stored('account-1')).toEqual({ 'note/a': N('a') });
      expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'linked' });
      await rig.advance(T.pokeDelayMs);
      expect(tab.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
      expect(rig.cloud.stored('account-1')).toEqual({ 'note/a': N('a'), 'note/b': N('b') });
      // 写しは、消えていない（消した回数は、0。見比べ直しにも、なっていない）。
      expect(rig.cloud.person('account-1').erased).toBe(0);
      // 取り消すものが無ければ、was が偽。
      expect(await tab.sync.keepCopy(ONE.id)).toEqual({ type: 'kept', was: false });
      expect(tab.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
    }));

  it('ほかの端末は、次の同期の要求が断られて、外された、になる（端末の中身は、そのまま。届いていない変更も、残る）', () =>
    scene(async (rig) => {
      const phone = await linked(rig, rig.storage('phone'));
      const tablet = await linked(rig, rig.storage('tablet'));
      await writeAndWait(rig, tablet, 'a');
      expect((await phone.sync.eraseCopy(ONE.id)).type).toBe('erasing');
      expect(tablet.status()).toMatchObject({ link: 'on' });
      await writeAndWait(rig, tablet, 'b');
      expect(tablet.status()).toEqual({ link: 'cut', account: 'account-1', sync: STOPPED, displaced: null });
      expect(sorted(await tablet.kept())).toEqual(['note/a', 'note/b']);
      expect(await tablet.store.unsent()).toBe(1);
      expect(rig.cloud.stored('account-1')).toEqual({ 'note/a': N('a') });
    }));

  it('期限が過ぎると、サーバーの写しも、つないだ端末の一覧も、消える（取り消せない）。端末の中身は、残る。本人が、選び直すと、つながって、手元の全部が、新しい写しに入る', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      await writeAndWait(rig, tab, 'a');
      await tab.sync.eraseCopy(ONE.id);
      await writeAndWait(rig, tab, 'b');
      const routes = await during(rig, async () => {
        await rig.advance(WEEK);
      });
      // 端末は、止まったまま（期限が来ても、要求を出さない）。
      expect(routes).toEqual([]);
      expect(await tab.sync.devices(ONE.id)).toEqual({ type: 'listed', devices: [], limit: 3, erasing: null, heldSince: null });
      expect(rig.cloud.stored('account-1')).toEqual({});
      expect(rig.cloud.person('account-1').erased).toBe(1);
      expect(await tab.sync.keepCopy(ONE.id)).toEqual({ type: 'kept', was: false });
      expect(sorted(await tab.kept())).toEqual(['note/a', 'note/b']);
      expect(tab.status()).toEqual({ link: 'cut', account: 'account-1', sync: STOPPED, displaced: null });
      expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'linked' });
      await rig.advance(T.pokeDelayMs);
      expect(tab.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
      expect(rig.cloud.stored('account-1')).toEqual({ 'note/a': N('a'), 'note/b': N('b') });
      expect(sorted(await tab.kept())).toEqual(['note/a', 'note/b']);
      expect(await tab.store.unsent()).toBe(0);
    }));

  it('まだ、同期を選んでいない端末からも、呼べる（覚えは、変えない。保存の名前も、決めない）', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = rig.tab(storage);
      const at = rig.clock.now();
      expect(await tab.sync.eraseCopy(ONE.id)).toEqual({ type: 'erasing', requestedAt: at, dueAt: at + WEEK });
      expect(await tab.sync.keepCopy(ONE.id)).toEqual({ type: 'kept', was: true });
      expect(rig.cloud.routes()).toEqual([ERASE, KEEP]);
      expect(tab.status()).toEqual({ link: 'none', account: null, sync: STOPPED, displaced: null });
      expect(await tab.db.ledger.count()).toBe(0);
      expect(storage.names).toBe(0);
      expect(storage.links.told).toEqual([]);
    }));

  it('本人が外した端末（off）から呼んでも、覚えは、外した、のまま', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = await linked(rig, storage);
      expect(await tab.sync.disconnect()).toEqual({ type: 'unlinked' });
      const told = storage.links.told.length;
      expect((await tab.sync.eraseCopy(ONE.id)).type).toBe('erasing');
      expect(tab.status()).toEqual({ link: 'off', account: 'account-1', sync: STOPPED, displaced: null });
      expect(await tab.store.link()).toEqual({ account: 'account-1', phase: 'off' });
      expect(storage.links.told.length).toBe(told);
    }));

  const ERASE_FAILS: readonly (readonly [string, () => Response, CopyErased])[] = [
    ['ログインしていない', () => refusedWith('signed-out'), { type: 'signed-out' }],
    ['入室を許可されていない', () => refusedWith('not-admitted'), { type: 'not-admitted' }],
    ['利用を、止められている', () => refusedWith('suspended'), { type: 'suspended' }],
    ['届かない', unreachable, { type: 'offline' }],
    ['その日の枠が尽きた', () => refusedWith('busy', { 'retry-after': '30' }), { type: 'busy', retryAfterMs: 30_000 }],
    ['止めている', () => refusedWith('feature-stopped'), { type: 'busy', retryAfterMs: null }],
    ['予約の無い答え', () => Response.json({}), { type: 'failed' }],
    ['予約が、空の答え', () => Response.json({ erasing: null }), { type: 'failed' }],
    ['予約の形が違う答え', () => Response.json({ erasing: { requestedAt: '1', dueAt: 2 } }), { type: 'failed' }],
  ];

  it.each(ERASE_FAILS)('予約を、置けなかった（%s）：訳を返す。覚えも、回す仕掛けも、そのまま（つないだまま、回り続ける）', (_name, answer, trouble) =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = await linked(rig, storage);
      rig.cloud.answer(ERASE, answer);
      expect(await tab.sync.eraseCopy(ONE.id)).toEqual(trouble);
      await rig.advance();
      expect(tab.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
      expect(await tab.store.link()).toEqual({ account: 'account-1', phase: 'on' });
      expect(storage.links.told).toEqual(['changed']);
      expect(rig.cloud.person('account-1').erasing).toBeNull();
      await writeAndWait(rig, tab, 'a');
      expect(rig.cloud.stored('account-1')).toEqual({ 'note/a': N('a') });
    }));

  const KEEP_FAILS: readonly (readonly [string, () => Response, CopyKept])[] = [
    ['ログインしていない', () => refusedWith('signed-out'), { type: 'signed-out' }],
    ['届かない', unreachable, { type: 'offline' }],
    ['その日の枠が尽きた', () => refusedWith('busy', { 'retry-after': '30' }), { type: 'busy', retryAfterMs: 30_000 }],
    ['欄の無い答え', () => Response.json({}), { type: 'failed' }],
    ['欄の形が違う答え', () => Response.json({ kept: 'yes' }), { type: 'failed' }],
  ];

  it.each(KEEP_FAILS)('予約を、取り消せなかった（%s）：訳を返す（予約は、残る。覚えも、そのまま）', (_name, answer, trouble) =>
    scene(async (rig) => {
      const tab = await linked(rig);
      await tab.sync.eraseCopy(ONE.id);
      const reserved = rig.cloud.person('account-1').erasing;
      rig.cloud.answer(KEEP, answer);
      expect(await tab.sync.keepCopy(ONE.id)).toEqual(trouble);
      expect(rig.cloud.person('account-1').erasing).toEqual(reserved);
      expect(tab.status()).toMatchObject({ link: 'cut', sync: STOPPED });
    }));

  it('1つのタブで選ぶと、同じ保存を開いている、ほかのタブも、覚えを読み直して、止まる', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const first = await linked(rig, storage);
      const second = rig.tab(storage);
      await second.sync.open();
      await rig.advance();
      expect(second.status()).toMatchObject({ link: 'on' });
      expect((await first.sync.eraseCopy(ONE.id)).type).toBe('erasing');
      await rig.advance();
      expect(second.status()).toEqual({ link: 'cut', account: 'account-1', sync: STOPPED, displaced: null });
      expect(second.runner.status()).toEqual(STOPPED);
      const after = await during(rig, async () => {
        await writeAndWait(rig, second, 'a');
        await rig.advance(DAY);
      });
      expect(after).toEqual([]);
    }));

  it('open を呼んでいないタブで選んでも、ほかのタブに、知らせが届く（選んだタブも、聞き始める）', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const first = await linked(rig, storage);
      const second = rig.tab(storage);
      expect(storage.links.listening).toBe(1);
      expect((await second.sync.eraseCopy(ONE.id)).type).toBe('erasing');
      expect(storage.links.listening).toBe(2);
      // ほかのタブは、同期の要求を出さずに（断られる前に）、止まる。
      const routes = await during(rig, async () => {
        await rig.advance();
      });
      expect(routes).toEqual([]);
      expect(first.status()).toEqual({ link: 'cut', account: 'account-1', sync: STOPPED, displaced: null });
      expect(second.status()).toEqual({ link: 'cut', account: 'account-1', sync: STOPPED, displaced: null });
    }));

  it('続けて呼んでも、順に行う（予約を置く道が済んでから、取り消す道を呼ぶ）', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      const gate = rig.cloud.hold(ERASE);
      const erasing = tab.sync.eraseCopy(ONE.id);
      const keeping = tab.sync.keepCopy(ONE.id);
      await rig.settle();
      expect(gate.reached).toBe(true);
      expect(rig.cloud.count(KEEP)).toBe(0);
      gate.open();
      expect((await erasing).type).toBe('erasing');
      expect(await keeping).toEqual({ type: 'kept', was: true });
      expect(rig.cloud.routes().slice(-2)).toEqual([ERASE, KEEP]);
      expect(rig.cloud.person('account-1').erasing).toBeNull();
    }));

  it('予約を置く道を待っているあいだに、つなぎだけを片付けて、保存が、開いたままなら、道が通ったあと、外された、と覚える（回し始めない。知らせは、出ない）', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = await linked(rig, storage);
      const gate = rig.cloud.hold(ERASE);
      const erasing = tab.sync.eraseCopy(ONE.id);
      await rig.settle();
      expect(gate.reached).toBe(true);
      tab.sync.close();
      const told = storage.links.told.length;
      gate.open();
      expect((await erasing).type).toBe('erasing');
      await rig.settle();
      expect(await tab.store.link()).toEqual({ account: 'account-1', phase: 'cut' });
      expect(tab.runner.status()).toEqual(STOPPED);
      expect(storage.links.told.length).toBe(told);
    }));

  it('予約を置く道を待っているあいだに、保存も閉じたら、道が通ったあと、覚えを書けない（誤りは、console.error）。それでも、予約が置いてある、と答える。読み込み直すと、要求を1つ出して、外された、になる', () =>
    scene(async (rig) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const storage = rig.storage();
      const tab = await linked(rig, storage);
      const at = rig.clock.now();
      const gate = rig.cloud.hold(ERASE);
      const erasing = tab.sync.eraseCopy(ONE.id);
      await rig.settle();
      expect(gate.reached).toBe(true);
      await rig.shut(tab);
      gate.open();
      expect(await erasing).toEqual({ type: 'erasing', requestedAt: at, dueAt: at + WEEK });
      expect(error).toHaveBeenCalledWith(expect.objectContaining({ name: 'DatabaseClosedError' }));
      expect(rig.cloud.person('account-1').erasing).not.toBeNull();
      const next = rig.tab(storage);
      const routes = await during(rig, async () => {
        await next.sync.open();
        expect(next.status()).toMatchObject({ link: 'on', account: 'account-1' });
        await rig.advance(DAY);
      });
      expect(routes).toEqual([SYNC]);
      expect(next.status()).toEqual({ link: 'cut', account: 'account-1', sync: STOPPED, displaced: null });
    }));

  it('予約を置く道を待っているあいだに、保存が、このタブでは、使えなくなったら、道が通っても、回し始めない', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      const gate = rig.cloud.hold(ERASE);
      const erasing = tab.sync.eraseCopy(ONE.id);
      await rig.settle();
      tab.sync.displaced('upgraded');
      gate.open();
      expect((await erasing).type).toBe('erasing');
      await rig.advance(DAY);
      expect(tab.runner.status()).toEqual(STOPPED);
      expect(tab.status().displaced).toBe('upgraded');
    }));
});

describe('タブのあいだ', () => {
  it('1つのタブで、つなぐと、ほかのタブも、覚えを読み直して、回す仕掛けを始める。外すと、ほかのタブも、止める', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const a = rig.tab(storage);
      const b = rig.tab(storage, false);
      await a.sync.open();
      await b.sync.open();
      expect(await a.sync.connect(ONE.id)).toEqual({ type: 'linked' });
      await rig.advance();
      expect(a.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
      // 裏のタブは、順番を待つ。
      expect(b.status()).toEqual({ link: 'on', account: 'account-1', sync: { state: 'standby' }, displaced: null });
      // 裏のタブで書いたものも、届く（持ち主のタブへ、知らせる）。
      await writeAndWait(rig, b, 'from-b');
      expect(rig.cloud.stored('account-1')).toEqual({ 'note/from-b': N('from-b') });

      expect(await a.sync.disconnect()).toEqual({ type: 'unlinked' });
      await rig.advance();
      expect(b.status()).toEqual({ link: 'off', account: 'account-1', sync: STOPPED, displaced: null });
      expect(await during(rig, () => writeAndWait(rig, b, 'later'))).toEqual([]);
      // どのタブからでも、つなぎ直せる。
      expect(await b.sync.connect(ONE.id)).toEqual({ type: 'linked' });
      await rig.advance();
      expect(a.status()).toMatchObject({ link: 'on' });
      expect(Object.keys(rig.cloud.stored('account-1'))).toEqual(['note/from-b', 'note/later']);
    }));

  it('1つのタブが、つながれていない、と断られたら、ほかのタブも、止まる（どのタブも、勝手には、つなぎ直さない）', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const a = await linked(rig, storage);
      const b = rig.tab(storage, false);
      await b.sync.open();
      await rig.advance();
      rig.cloud.person('account-1').devices.clear();
      await writeAndWait(rig, a, 'a');
      await rig.advance();
      for (const tab of [a, b]) expect(tab.status()).toEqual({ link: 'cut', account: 'account-1', sync: STOPPED, displaced: null });
      const routes = await during(rig, async () => {
        b.shown = true;
        b.sync.wake();
        b.sync.retry();
        await rig.advance(DAY);
      });
      expect(routes).toEqual([]);
      expect(rig.cloud.count(LINK)).toBe(1);
    }));

  it('open も connect もしていないタブは、知らせを聞かない。close したあとも、聞かない', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const a = rig.tab(storage);
      const b = rig.tab(storage);
      const c = rig.tab(storage);
      await c.sync.open();
      expect(storage.links.listening).toBe(1);
      c.sync.close();
      expect(storage.links.listening).toBe(0);
      expect(await a.sync.connect(ONE.id)).toEqual({ type: 'linked' });
      await rig.advance();
      expect(b.status().link).toBe('none');
      expect(c.status().link).toBe('none');
      expect(b.status().sync).toEqual(STOPPED);
    }));
});

describe('答えが来ないとき（待つのは、REPLY_WAIT まで）', () => {
  const PHONE = { kind: 'phone', system: 'ios', browser: 'safari' } as const;
  /** サーバーには届いて、答えだけが来ない（`reached` は、届いたときにすること）。 */
  const silent = (rig: Rig, route: Route, reached: () => void = () => {}): void => {
    rig.cloud.answer(route, () => {
      reached();
      return new Promise<Response>(() => {});
    });
  };
  /** 待つ限りの、1ミリ秒前までは待ち、過ぎたら `offline`。 */
  const givesUp = async (rig: Rig, work: Promise<unknown>): Promise<void> => {
    let done: unknown = 'まだ';
    void work.then((result) => (done = result));
    await rig.settle();
    vi.advanceTimersByTime(REPLY_WAIT - 1);
    await rig.settle();
    expect(done).toBe('まだ');
    vi.advanceTimersByTime(1);
    await rig.settle();
    expect(done).toEqual({ type: 'offline' });
  };
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => void vi.useRealTimers());

  it.each<[string, Route, (tab: Tab) => Promise<unknown>]>([
    ['一覧', LIST, (tab) => tab.sync.devices(ONE.id)],
    ['ほかの端末を外す', UNLINK, (tab) => tab.sync.remove(ONE.id, 'tablet-9')],
    ['写しを消す予約を置く', ERASE, (tab) => tab.sync.eraseCopy(ONE.id)],
    ['写しを消す予約を取り消す', KEEP, (tab) => tab.sync.keepCopy(ONE.id)],
    ['退会の予約を置く', WITHDRAW, (tab) => tab.sync.withdraw(ONE.id)],
    ['退会の予約を取り消す', CANCEL, (tab) => tab.sync.cancelWithdrawal(ONE.id)],
  ])('%s：届かなかったとして、終わる。つないだままで、次の操作は通る', (_what, route, act) =>
    scene(async (rig) => {
      const tab = await linked(rig);
      silent(rig, route);
      await givesUp(rig, act(tab));
      expect(tab.status().link).toBe('on');
      expect(await tab.sync.disconnect()).toEqual({ type: 'unlinked' });
    }));

  it('つなぐ：届いていて、答えだけが無ければ、まだつながず、押し直せば、つながる（一覧の行は、増えない）', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      await tab.sync.open();
      silent(rig, LINK, () => rig.cloud.person('account-1').devices.set('phone-0', 7));
      await givesUp(rig, tab.sync.connect(ONE.id, PHONE));
      expect(tab.status().link).toBe('none');
      expect(await tab.sync.connect(ONE.id, PHONE)).toEqual({ type: 'linked' });
      await rig.advance();
      expect([tab.status().link, rig.cloud.linked('account-1')]).toEqual(['on', ['phone-0']]);
    }));

  it('外す：届いていて、答えだけが無ければ、回し直して、次の要求で、外れていると分かる', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      silent(rig, UNLINK, () => rig.cloud.person('account-1').devices.delete('phone-0'));
      await givesUp(rig, tab.sync.disconnect());
      await rig.advance();
      expect(tab.status()).toMatchObject({ link: 'cut', sync: STOPPED });
    }));

  it('退会：届いていて、答えだけが無ければ、2度めは、ログインが切れている。何も起きていない、とは言わない（unsure）', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      const withdraw = () => tab.sync.withdraw(ONE.id);
      rig.cloud.who = null;
      expect(await withdraw(), 'はじめから切れていたなら、何も起きていない').toEqual({ type: 'signed-out' });
      rig.cloud.who = ONE;
      rig.cloud.next[WITHDRAW] = [() => refusedWith('busy')];
      expect((await withdraw()).type).toBe('busy');
      rig.cloud.who = null;
      expect(await withdraw(), '断られただけなら、届いていない').toEqual({ type: 'signed-out' });
      rig.cloud.who = ONE;
      silent(rig, WITHDRAW, () => (rig.cloud.who = null));
      await givesUp(rig, withdraw());
      expect([await withdraw(), await withdraw()]).toEqual([{ type: 'unsure' }, { type: 'unsure' }]);
      expect(await tab.sync.withdraw('account-2'), 'ほかの人の分は、別').toEqual({ type: 'signed-out' });
      rig.cloud.who = ONE; // 入り直した
      expect(await withdraw()).toMatchObject({ type: 'withdrawing' });
      rig.cloud.who = null;
      expect(await withdraw(), '答えが来たら、忘れる').toEqual({ type: 'signed-out' });
    }));
});

describe('つないだ端末の一覧（devices・remove）', () => {
  it('つなぐときに言った手がかりを、一覧で受け取る。知らない言葉・言わなかった端末は、分からない', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      expect(await tab.sync.connect(ONE.id, { kind: 'pc', system: null, browser: 'edge' })).toEqual({ type: 'linked' });
      expect(rig.cloud.calls[0]).toMatchObject({ route: LINK, body: { device: 'phone-0', traits: { kind: 'pc', system: null, browser: 'edge' } } });
      rig.cloud.person('account-1').traits.set('old', { kind: 'watch', system: 'BeOS' });
      for (const name of ['old', 'silent']) rig.cloud.person('account-1').devices.set(name, 5);
      expect(await tab.sync.devices(ONE.id)).toMatchObject({ devices: [{ traits: null }, { traits: null }, { here: true, traits: { kind: 'pc', system: null, browser: 'edge' } }] });
      rig.cloud.person('account-1').devices.clear();
      const plain = rig.tab(rig.storage('desk'));
      await plain.sync.connect(ONE.id);
      expect(rig.cloud.calls.findLast((call) => call.route === LINK)?.body).toEqual({ device: 'desk-0' });
    }));

  it('一覧を、つないだ順に返す。この端末の行に、here が付く', () =>
    scene(async (rig) => {
      rig.cloud.person('account-1').devices.set('tablet-9', 5);
      const tab = await linked(rig);
      expect(await tab.sync.devices(ONE.id)).toEqual({
        type: 'listed',
        devices: [
          { device: 'tablet-9', linkedAt: 5, here: false, traits: null },
          { device: 'phone-0', linkedAt: START, here: true, traits: null },
        ],
        limit: 3,
        erasing: null,
        heldSince: null,
      });
    }));

  it('まだ、同期を選んでいない端末で呼んでも、保存の名前は、決めない（here は、どれにも付かない）', () =>
    scene(async (rig) => {
      rig.cloud.person('account-1').devices.set('tablet-9', 5);
      const tab = rig.tab(rig.storage());
      expect(await tab.sync.devices(ONE.id)).toEqual({ type: 'listed', devices: [{ device: 'tablet-9', linkedAt: 5, here: false, traits: null }], limit: 3, erasing: null, heldSince: null });
      expect(rig.cloud.routes()).toEqual([LIST]);
      expect(await tab.db.ledger.count()).toBe(0);
      expect(tab.status().link).toBe('none');
    }));

  const LIST_FAILS: readonly (readonly [string, () => Response, Trouble])[] = [
    ['ログインしていない', () => refusedWith('signed-out'), { type: 'signed-out' }],
    ['届かない', unreachable, { type: 'offline' }],
    ['その日の枠が尽きた', () => refusedWith('busy', { 'retry-after': '30' }), { type: 'busy', retryAfterMs: 30_000 }],
    ['一覧でない答え', () => Response.json({ devices: 'none', limit: 3 }), { type: 'failed' }],
    ['数の無い答え', () => Response.json({ devices: [] }), { type: 'failed' }],
    ['行の形が違う答え', () => Response.json({ devices: [{ device: 'x' }], limit: 3 }), { type: 'failed' }],
    ['行が、入れ物でない答え', () => Response.json({ devices: [null], limit: 3 }), { type: 'failed' }],
    ['写しを消す予約の形が違う答え（欄が足りない）', () => Response.json({ devices: [], limit: 3, erasing: { requestedAt: 1 } }), { type: 'failed' }],
    ['写しを消す予約の形が違う答え（入れ物でない）', () => Response.json({ devices: [], limit: 3, erasing: 'soon' }), { type: 'failed' }],
    ['同期を止めた時刻の形が違う答え', () => Response.json({ devices: [], limit: 3, erasing: null, heldSince: 'today' }), { type: 'failed' }],
    ['同期を止めた時刻が、真偽の答え', () => Response.json({ devices: [], limit: 3, erasing: null, heldSince: true }), { type: 'failed' }],
  ];

  it.each(LIST_FAILS)('一覧を、読めなかった（%s）：訳を返す', (_name, answer, trouble) =>
    scene(async (rig) => {
      const tab = await linked(rig);
      rig.cloud.answer(LIST, answer);
      expect(await tab.sync.devices(ONE.id)).toEqual(trouble);
    }));

  it('一覧の答えに、写しを消す予約の欄も、同期を止めた時刻の欄も無ければ（前の版のサーバー）、予約は無い・止めていない、と読む', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      rig.cloud.answer(LIST, () => Response.json({ devices: [], limit: 3 }));
      expect(await tab.sync.devices(ONE.id)).toEqual({ type: 'listed', devices: [], limit: 3, erasing: null, heldSince: null });
    }));

  it('ほかの端末を外す：外す道を呼ぶ。この端末の覚えも、回す仕掛けも、そのまま。一覧に無い名前なら、was が偽', () =>
    scene(async (rig) => {
      rig.cloud.person('account-1').devices.set('tablet-9', 5);
      const tab = await linked(rig);
      const routes = await during(rig, async () => {
        expect(await tab.sync.remove(ONE.id, 'tablet-9')).toEqual({ type: 'removed', was: true });
        expect(await tab.sync.remove(ONE.id, 'tablet-9')).toEqual({ type: 'removed', was: false });
      });
      expect(routes).toEqual([UNLINK, UNLINK]);
      expect(rig.cloud.calls.at(-1)?.body).toEqual({ device: 'tablet-9' });
      expect(rig.cloud.linked('account-1')).toEqual(['phone-0']);
      expect(tab.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
      rig.cloud.answer(UNLINK, unreachable, () => Response.json({ unlinked: 'yes' }));
      expect(await tab.sync.remove(ONE.id, 'tablet-9')).toEqual({ type: 'offline' });
      expect(await tab.sync.remove(ONE.id, 'tablet-9')).toEqual({ type: 'failed' });
    }));

  it('まだ、同期を選んでいない端末からも、ほかの端末を外せる（保存の名前は、決めない）', () =>
    scene(async (rig) => {
      rig.cloud.person('account-1').devices.set('lost-phone', 5);
      const tab = rig.tab(rig.storage());
      expect(await tab.sync.remove(ONE.id, 'lost-phone')).toEqual({ type: 'removed', was: true });
      expect(rig.cloud.linked('account-1')).toEqual([]);
      expect(await tab.db.ledger.count()).toBe(0);
      expect(tab.status().link).toBe('none');
    }));

  it('この端末の名前を渡すと、この端末を外す（disconnect と同じ：回す仕掛けを止めて、外した、と覚える）', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      expect(await tab.sync.remove(ONE.id, 'phone-0')).toEqual({ type: 'removed', was: true });
      expect(await tab.store.link()).toEqual({ account: 'account-1', phase: 'off' });
      expect(tab.status()).toEqual({ link: 'off', account: 'account-1', sync: STOPPED, displaced: null });
      expect(await during(rig, () => writeAndWait(rig, tab, 'a'))).toEqual([]);
      // うまくいかなければ、訳を返して、つないだまま。
      expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'linked' });
      rig.cloud.answer(UNLINK, unreachable);
      expect(await tab.sync.remove(ONE.id, 'phone-0')).toEqual({ type: 'offline' });
      expect(await tab.store.link()).toEqual({ account: 'account-1', phase: 'on' });
    }));

  it('別の人の写しに、つないだことのある保存から：今の人の一覧では、同じ名前の行にも、here を付けない。その行を外しても、この保存の覚えは、変えない', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      rig.cloud.person('account-2').devices.set('phone-0', 5);
      rig.cloud.who = TWO;
      expect(await tab.store.cutOff()).toBe(true);
      expect(await tab.sync.devices(TWO.id)).toMatchObject({ type: 'listed', devices: [{ device: 'phone-0', linkedAt: 5, here: false }] });
      expect(await tab.sync.remove(TWO.id, 'phone-0')).toEqual({ type: 'removed', was: true });
      expect([rig.cloud.linked('account-1'), rig.cloud.linked('account-2')]).toEqual([['phone-0'], []]);
      expect(await tab.store.link()).toEqual({ account: 'account-1', phase: 'cut' });
    }));
});

describe('画面が見せている人と、今のログイン', () => {
  const AT = { requestedAt: START, dueAt: START + DAY };
  /** 操作・それが呼ぶ道・通れば変わるものを、今の人に、先に置く。 */
  const OPERATIONS: readonly (readonly [string, (tab: Tab, shown: string) => Promise<{ readonly type: string }>, Route, ((two: ReturnType<Cloud['person']>) => void) | null])[] = [
    ['つなぐ', (tab, shown) => tab.sync.connect(shown), LINK, null],
    ['端末の一覧を読む', (tab, shown) => tab.sync.devices(shown), LIST, null],
    ['ほかの端末を外す', (tab, shown) => tab.sync.remove(shown, 'tablet-9'), UNLINK, null],
    ['写しを消す予約を置く', (tab, shown) => tab.sync.eraseCopy(shown), ERASE, null],
    ['写しを消す予約を取り消す', (tab, shown) => tab.sync.keepCopy(shown), KEEP, (two) => void (two.erasing = AT)],
    ['退会の予約を置く', (tab, shown) => tab.sync.withdraw(shown), WITHDRAW, null],
    ['退会の予約を取り消す', (tab, shown) => tab.sync.cancelWithdrawal(shown), CANCEL, (two) => void (two.withdrawing = AT)],
  ];

  it.each(OPERATIONS)('違えば、通らない（%s）：switched。今の人の物も、この端末も、変わらない。今の人を渡せば、通る', (_name, act, route, place) =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      const two = rig.cloud.person('account-2');
      two.devices.set('tablet-9', 5);
      place?.(two);
      const now = (): unknown => structuredClone({ who: rig.cloud.who, devices: [...two.devices], erasing: two.erasing, withdrawing: two.withdrawing });
      rig.cloud.who = TWO;
      const before = now();
      expect(await act(tab, ONE.id)).toEqual({ type: 'switched' });
      expect(rig.cloud.calls.map((call) => [call.route, call.as, call.meant])).toEqual([[route, 'account-2', 'account-1']]);
      expect(now()).toEqual(before);
      expect(tab.status()).toEqual({ link: 'none', account: null, sync: STOPPED, displaced: null });
      expect(await tab.store.link()).toBeNull();
      const { type } = await act(tab, TWO.id);
      expect(['linked', 'listed', 'removed', 'erasing', 'kept', 'withdrawing', 'cancelled']).toContain(type);
      expect(rig.cloud.calls.find((call) => call.meant === 'account-2')).toMatchObject({ route, as: 'account-2' });
    }));
});

describe('保存が、このタブでは、もう使えなくなったとき（displaced）', () => {
  it.each([
    { given: ['upgraded', 'newer'], shown: 'upgraded' },
    { given: ['newer', 'upgraded'], shown: 'newer' },
    // 消されたことだけは、あとからでも届く。そのあとは、替わらない。
    { given: ['upgraded', 'deleted', 'upgraded'], shown: 'deleted' },
    { given: ['newer', 'deleted', 'newer'], shown: 'deleted' },
    { given: ['deleted', 'upgraded'], shown: 'deleted' },
  ] as const)('回す仕掛けを止めて、様子に出す（$given → $shown）。そのあとは、つなぐ・外すは、何もしない', ({ given, shown }) =>
    scene(async (rig) => {
      const tab = await linked(rig);
      for (const why of given) tab.sync.displaced(why);
      await rig.advance();
      expect(tab.status()).toEqual({ link: 'on', account: 'account-1', sync: STOPPED, displaced: shown });
      const routes = await during(rig, async () => {
        expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'failed' });
        expect(await tab.sync.disconnect()).toEqual({ type: 'failed' });
        tab.sync.wake();
        tab.sync.retry();
        await rig.advance(DAY);
      });
      expect(routes).toEqual([]);
    }));

  it('版を上げられたと知ったあとで、ほかのタブが、この端末の中身を消すと、様子は deleted に替わる', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = await linked(rig, storage);
      const other = rig.tab(storage, false);
      await other.sync.open();
      tab.sync.displaced('upgraded');
      await rig.advance();
      expect(tab.status().displaced).toBe('upgraded');
      await other.sync.erase();
      await rig.advance();
      expect(tab.status().displaced).toBe('deleted');
    }));

  it('保存の知らせ（新しい版のコードが、版を上げる）が、つなぎに届く', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = await linked(rig, storage);
      class Upgraded extends LocalDb {
        constructor() {
          super('test', { indexedDB: storage.factory, IDBKeyRange });
          this.version(6).stores({ extra: 'k' });
        }
      }
      const upgraded = new Upgraded();
      try {
        await upgraded.open();
        await rig.advance();
        expect(tab.displaced).toEqual(['upgraded']);
        expect(tab.status()).toEqual({ link: 'on', account: 'account-1', sync: STOPPED, displaced: 'upgraded' });
      } finally {
        upgraded.close();
      }
    }));
});

describe('様子（status・subscribe）', () => {
  it('変わったときにだけ、出す。聞き手が投げても、ほかの聞き手に出す（誤りは、console.error）。やめた聞き手には、出さない', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      const boom = new Error('聞き手の誤り');
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      const seen: DeviceSyncStatus[] = [];
      const quit = tab.sync.subscribe(() => {
        throw boom;
      });
      tab.sync.subscribe((status) => seen.push(status));
      expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'linked' });
      await rig.advance();
      expect(error.mock.calls.length).toBeGreaterThan(0);
      expect(error.mock.calls.every(([thrown]) => thrown === boom)).toBe(true);
      expect(seen.at(-1)).toEqual(tab.status());
      // 続けて、同じ様子は、出していない。
      expect(seen.some((status, index) => index > 0 && JSON.stringify(status) === JSON.stringify(seen[index - 1]))).toBe(false);
      quit();
      const before = error.mock.calls.length;
      await writeAndWait(rig, tab, 'a');
      expect(error.mock.calls.length).toBe(before);
    }));
});

describe('順番と、使えなくなったあと', () => {
  it('操作は、1つずつ、順に行う（続けて呼んでも、前の操作が済んでから、次が始まる）', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      const routes = await during(rig, async () => {
        const [first, second, third] = await Promise.all([tab.sync.connect(ONE.id), tab.sync.connect(ONE.id), tab.sync.disconnect()]);
        expect([first, second, third]).toEqual([{ type: 'linked' }, { type: 'linked' }, { type: 'unlinked' }]);
        await rig.advance(DAY);
      });
      expect(routes.filter((route) => route !== SYNC)).toEqual([LINK, LINK, UNLINK]);
      expect(await tab.store.link()).toEqual({ account: 'account-1', phase: 'off' });
      expect(rig.cloud.linked('account-1')).toEqual([]);
      expect(tab.status()).toEqual({ link: 'off', account: 'account-1', sync: STOPPED, displaced: null });
    }));

  it('知らせを聞く耳は、タブに1つ（open・つなぐ・外すを、何度呼んでも）', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = await linked(rig, storage);
      await tab.sync.open();
      expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'linked' });
      expect(await tab.sync.disconnect()).toEqual({ type: 'unlinked' });
      expect(storage.links.listening).toBe(1);
    }));

  it('close のあとは、つなぐ・外す・一覧・消す・写しを消す予約を置く・取り消すは、何もしない（要求を出さない）。open を呼んでも、回し始めず、知らせも聞かない。様子も、出さない', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = await linked(rig, storage);
      tab.sync.close();
      await rig.settle();
      expect(storage.links.listening).toBe(0);
      const seen = tab.statuses.length;
      const routes = await during(rig, async () => {
        expect(await tab.sync.connect(ONE.id)).toEqual({ type: 'failed' });
        expect(await tab.sync.disconnect()).toEqual({ type: 'failed' });
        expect(await tab.sync.devices(ONE.id)).toEqual({ type: 'failed' });
        expect(await tab.sync.remove(ONE.id, 'phone-0')).toEqual({ type: 'failed' });
        expect(await tab.sync.remove(ONE.id, 'other')).toEqual({ type: 'failed' });
        expect(await tab.sync.eraseCopy(ONE.id)).toEqual({ type: 'failed' });
        expect(await tab.sync.keepCopy(ONE.id)).toEqual({ type: 'failed' });
        expect(await tab.sync.withdraw(ONE.id)).toEqual({ type: 'failed' });
        expect(await tab.sync.cancelWithdrawal(ONE.id)).toEqual({ type: 'failed' });
        expect(await tab.sync.erase()).toBe(false);
        await tab.sync.open();
        tab.sync.wake();
        tab.sync.retry();
        await writeAndWait(rig, tab, 'a');
        await rig.advance(DAY);
      });
      expect(routes).toEqual([]);
      expect(storage.links.listening).toBe(0);
      expect(tab.runner.status()).toEqual(STOPPED);
      // 覚えと、端末の中身は、そのまま（次に開いたタブが、回し始める）。
      expect(await tab.store.link()).toEqual({ account: 'account-1', phase: 'on' });
      expect(await tab.kept()).toEqual(['note/a']);
      tab.sync.displaced('upgraded');
      expect(tab.statuses.length).toBe(seen);
      // 一度も、聞き始めていないタブも、close のあとは、聞き始めない。
      const idle = rig.tab(storage);
      idle.sync.close();
      await idle.sync.open();
      expect(storage.links.listening).toBe(0);
    }));

  it('つなぐ道を待っているあいだに、このタブを閉じたら、覚えず、回し始めない（failed。一覧に足した行は、残る）', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const tab = rig.tab(storage);
      const gate = rig.cloud.hold(LINK);
      const connecting = tab.sync.connect(ONE.id);
      while (!gate.reached) await tick();
      tab.sync.close();
      gate.open();
      expect(await connecting).toEqual({ type: 'failed' });
      await rig.advance(DAY);
      expect(rig.cloud.routes()).toEqual([LINK]);
      expect(await tab.store.link()).toBeNull();
      expect(tab.runner.status()).toEqual(STOPPED);
      expect(rig.cloud.linked('account-1')).toEqual(['phone-0']);
      // 開き直して、選び直すと、保存の名前は、同じなので、その行に、つながる（端末の中身を消したあとなら、新しい名前になる）。
      const next = rig.tab(storage);
      expect(await next.sync.connect(ONE.id)).toEqual({ type: 'linked' });
      expect(rig.cloud.linked('account-1')).toEqual(['phone-0']);
    }));

  it('外す道を待っているあいだに、保存が、このタブでは、使えなくなったら、外せなくても、回し直さない', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      const gate = rig.cloud.hold(UNLINK);
      rig.cloud.answer(UNLINK, unreachable);
      const leaving = tab.sync.disconnect();
      while (!gate.reached) await tick();
      tab.sync.displaced('upgraded');
      gate.open();
      expect(await leaving).toEqual({ type: 'offline' });
      expect(await during(rig, () => rig.advance(DAY))).toEqual([]);
      expect(tab.runner.status()).toEqual(STOPPED);
      expect(tab.status()).toMatchObject({ link: 'on', displaced: 'upgraded' });
    }));

  it('open を呼ぶ前の、外した端末（off）で、外そうとして、外せなかったら、様子は、off（回し直さない）', () =>
    scene(async (rig) => {
      const storage = rig.storage();
      const first = await linked(rig, storage);
      expect(await first.sync.disconnect()).toEqual({ type: 'unlinked' });
      await rig.shut(first);
      const tab = rig.tab(storage);
      rig.cloud.answer(UNLINK, unreachable);
      expect(await during(rig, async () => expect(await tab.sync.disconnect()).toEqual({ type: 'offline' }))).toEqual([UNLINK]);
      expect(tab.status()).toEqual({ link: 'off', account: 'account-1', sync: STOPPED, displaced: null });
      expect(await during(rig, () => rig.advance(DAY))).toEqual([]);
    }));

  it('つなぎ直しているあいだに届いた、前の要求の断り（つながれていない）では、外された、と覚えない', () =>
    scene(async (rig) => {
      const tab = await linked(rig);
      // ほかの端末から、外された（この端末は、まだ、知らない）。本人が、この端末で、つなぎ直す。
      rig.cloud.person('account-1').devices.delete('phone-0');
      const gate = rig.cloud.hold(LINK);
      const connecting = tab.sync.connect(ONE.id);
      while (!gate.reached) await tick();
      // つなぐ道を待っているあいだに、同期の要求が、断られる（覚えるのは、つなぐのが済むまで、待たされる）。
      await writeAndWait(rig, tab, 'a');
      expect(tab.runner.status()).toEqual({ state: 'blocked', why: 'unlinked' });
      expect(await tab.store.link()).toEqual({ account: 'account-1', phase: 'on' });
      gate.open();
      expect(await connecting).toEqual({ type: 'linked' });
      await rig.advance();
      expect(await tab.store.link()).toEqual({ account: 'account-1', phase: 'on' });
      expect(tab.status()).toMatchObject({ link: 'on', sync: { state: 'ready' } });
      expect(Object.keys(rig.cloud.stored('account-1'))).toEqual(['note/a']);
    }));

  it('聞き手が、その場で、様子を変えても、ほかの聞き手に、古い様子を、あとから出さない', () =>
    scene(async (rig) => {
      const tab = rig.tab(rig.storage());
      await tab.sync.open();
      const seen: DeviceSyncStatus[] = [];
      let acted = false;
      tab.sync.subscribe((status) => {
        if (acted || status.link !== 'on') return;
        acted = true;
        tab.sync.displaced('upgraded');
      });
      tab.sync.subscribe((status) => {
        seen.push(status);
      });
      await tab.sync.connect(ONE.id);
      await rig.settle();
      const from = seen.findIndex((status) => status.displaced !== null);
      expect(from).toBeGreaterThanOrEqual(0);
      expect(seen.slice(from).map((status) => status.displaced)).toEqual(seen.slice(from).map(() => 'upgraded'));
    }));
});

/** 門：`arm()` のあと、最初に `pass()` を通る所を、`open()` まで、待たせる（待たせていないときの `pass()` は、すぐ済む）。 */
class Latch {
  /** 待たせている所まで、来た。 */
  reached = false;
  #armed = false;
  #release: () => void = () => {};
  #opened: Promise<void> = Promise.resolve();

  arm(): void {
    this.#armed = true;
    this.reached = false;
    this.#opened = new Promise<void>((resolve) => {
      this.#release = resolve;
    });
  }

  open(): void {
    this.#release();
  }

  async pass(): Promise<void> {
    if (!this.#armed) return;
    this.#armed = false;
    this.reached = true;
    await this.#opened;
  }

  /** 待たせている所に、来るまで、回す。 */
  async come(): Promise<void> {
    for (let spin = 0; !this.reached; spin++) {
      if (spin > 100_000) throw new Error('門まで、来ない');
      await tick();
    }
  }
}

/** 呼ばれたことを覚えるだけの、回す仕掛け（様子は、試験が決める）。 */
class StubRunner {
  state: SyncStatus = { state: 'stopped' };
  readonly calls: string[] = [];
  /** `stop` が済むのを、待たせる門。 */
  readonly stopping = new Latch();
  readonly #listeners = new Set<(status: SyncStatus) => void>();

  start(): void {
    this.calls.push('start');
  }

  async stop(): Promise<void> {
    this.calls.push('stop');
    await this.stopping.pass();
  }

  wake(): void {
    this.calls.push('wake');
  }

  retry(): void {
    this.calls.push('retry');
  }

  pause(): void {
    this.calls.push('pause');
  }

  resume(): void {
    this.calls.push('resume');
  }

  status(): SyncStatus {
    return this.state;
  }

  subscribe(listener: (status: SyncStatus) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** 様子を変えて、聞き手に出す。 */
  say(state: SyncStatus): void {
    this.state = state;
    for (const listener of this.#listeners) listener(state);
  }
}

describe('回す仕掛けを、にせものに替えて見る（回す仕掛けの動きに、頼らない所）', () => {
  interface Bare {
    readonly db: LocalDb;
    /** 本物の入れ物（試験が、じかに、読み書きする）。 */
    readonly store: DeviceStore;
    readonly runner: StubRunner;
    readonly sync: DeviceSync;
    /** つなぎが呼ぶ、入れ物の口（覚えを読む・つないだ、と覚える・保存の名前を決める）が済むのを、待たせる門。 */
    readonly gates: { readonly link: Latch; readonly linkAs: Latch; readonly name: Latch };
  }
  const opened: Bare[] = [];
  /**
   * 保存の知らせ（displaced）を、つなぎに、つながない形で、組む（保存は、閉じない。使えなくなった、と言われたあとの、
   * つなぎの動きだけを見る）。つなぎに渡す入れ物は、`link`・`linkAs`・`name` が、本物の読み書きが済んでから、門を通る
   * （読み書きは済んだが、つなぎの続きが、まだ走っていない所を、作れる）。
   * 本物の組み立て（assemble.ts）は、片付けるときに、保存も閉じる。保存が閉じたあとの動きは、assemble.test.ts が見る。
   */
  function bare(cloud: Cloud, clock: FakeClock, factory: InstanceType<typeof IDBFactory>, links: FakeLinkHall): Bare {
    const db = new LocalDb('test', { indexedDB: factory, IDBKeyRange });
    const store = new DeviceStore(db, { kinds: TEST_KINDS });
    const gates = { link: new Latch(), linkAs: new Latch(), name: new Latch() };
    const slow: DeviceSyncParts['store'] = {
      name: async () => {
        const name = await store.name();
        await gates.name.pass();
        return name;
      },
      link: async () => {
        const link = await store.link();
        await gates.link.pass();
        return link;
      },
      linkAs: async (account) => {
        const kept = await store.linkAs(account);
        await gates.linkAs.pass();
        return kept;
      },
      unlinkHere: () => store.unlinkHere(),
      cutOff: () => store.cutOff(),
    };
    const runner = new StubRunner();
    const sync = new DeviceSync({ db, store: slow, runner, client: createApiClient({ fetch: cloud.fetch }), bell: links.bell(), clock });
    const made = { db, store, runner, sync, gates };
    opened.push(made);
    return made;
  }
  /** 待っているあいだに、起きること：このタブを片付ける・保存が、このタブでは、使えなくなる。3つめは、そのあとの様子の `displaced`。 */
  const ENDS: readonly (readonly [string, (sync: DeviceSync) => void, Displaced | null])[] = [
    [
      'このタブを、片付けたら（close）',
      (sync) => {
        sync.close();
      },
      null,
    ],
    [
      '保存が、使えなくなったら（displaced）',
      (sync) => {
        sync.displaced('upgraded');
      },
      'upgraded',
    ],
  ];
  const wait = async (): Promise<void> => {
    for (let spin = 0; spin < 200; spin++) await tick();
  };

  afterEach(() => {
    for (const made of opened.splice(0)) {
      made.sync.close();
      made.db.close();
    }
  });

  it('つないだら、回す仕掛けの様子が、変わらなくても、様子に出す', async () => {
    const clock = new FakeClock(START);
    const { runner, sync } = bare(new Cloud(clock), clock, new IDBFactory(), new FakeLinkHall());
    const seen: DeviceSyncStatus[] = [];
    sync.subscribe((status) => seen.push(status));
    expect(await sync.connect(ONE.id)).toEqual({ type: 'linked' });
    expect(runner.calls).toEqual(['start']);
    expect(sync.status()).toEqual({ link: 'on', account: 'account-1', sync: STOPPED, displaced: null });
    expect(seen).toEqual([sync.status()]);
  });

  it('同期を選んでいない端末・外した端末・外された端末では、wake・retry を、回す仕掛けに渡さない。つないである端末では、渡す', async () => {
    const clock = new FakeClock(START);
    const links = new FakeLinkHall();
    const { store, runner, sync } = bare(new Cloud(clock), clock, new IDBFactory(), links);
    const poke = (): string[] => {
      runner.calls.length = 0;
      sync.wake();
      sync.retry();
      return [...runner.calls];
    };
    await sync.open();
    expect(poke()).toEqual([]);
    expect(await sync.connect(ONE.id)).toEqual({ type: 'linked' });
    expect(poke()).toEqual(['wake', 'retry']);
    expect(await sync.disconnect()).toEqual({ type: 'unlinked' });
    expect(poke()).toEqual([]);
    // 外してある端末で、回す仕掛けが、つながれていない、と言っても、覚えは、変えず、ほかのタブにも、知らせない。
    expect(links.told).toEqual(['changed', 'changed']);
    runner.say({ state: 'blocked', why: 'unlinked' });
    await wait();
    expect(await store.link()).toEqual({ account: 'account-1', phase: 'off' });
    expect(links.told).toEqual(['changed', 'changed']);
    runner.say({ state: 'stopped' });
    expect(await sync.connect(ONE.id)).toEqual({ type: 'linked' });
    runner.say({ state: 'blocked', why: 'unlinked' });
    await wait();
    expect(await store.link()).toEqual({ account: 'account-1', phase: 'cut' });
    expect(links.told).toEqual(['changed', 'changed', 'changed', 'changed']);
    expect(poke()).toEqual([]);
  });

  it('保存が、このタブでは、使えなくなったあとに、回す仕掛けが、つながれていない、と言っても、外された、とは覚えない', async () => {
    const clock = new FakeClock(START);
    const { store, runner, sync } = bare(new Cloud(clock), clock, new IDBFactory(), new FakeLinkHall());
    expect(await sync.connect(ONE.id)).toEqual({ type: 'linked' });
    sync.displaced('upgraded');
    runner.say({ state: 'blocked', why: 'unlinked' });
    await wait();
    expect(await store.link()).toEqual({ account: 'account-1', phase: 'on' });
  });

  it('ほかのタブが、端末の中身を消した、と聞いたら、保存の知らせが、つながっていなくても、様子に出して、回す仕掛けを止める', async () => {
    const clock = new FakeClock(START);
    const cloud = new Cloud(clock);
    const factory = new IDBFactory();
    const links = new FakeLinkHall();
    const a = bare(cloud, clock, factory, links);
    const b = bare(cloud, clock, factory, links);
    expect(await a.sync.connect(ONE.id)).toEqual({ type: 'linked' });
    await wait();
    await b.sync.open();
    expect(b.sync.status()).toMatchObject({ link: 'on', displaced: null });
    b.runner.calls.length = 0;
    expect(await a.sync.erase()).toBe(true);
    await wait();
    expect(b.sync.status().displaced).toBe('deleted');
    expect(b.runner.calls).toContain('stop');
    expect(await factory.databases()).toEqual([]);
  });

  // ---- 待ったあとの見直し（待っているあいだに、close・displaced が来て、回す仕掛けは、もう止めてある） ----

  it.each(ENDS)('画面を開いて、覚えを読んでいるあいだに、%s、回し始めない', async (_name, end, displaced) => {
    const clock = new FakeClock(START);
    const { store, runner, sync, gates } = bare(new Cloud(clock), clock, new IDBFactory(), new FakeLinkHall());
    await store.linkAs('account-1');
    gates.link.arm();
    const opening = sync.open();
    await gates.link.come();
    end(sync);
    gates.link.open();
    await opening;
    await wait();
    expect(runner.calls).toEqual(['stop']);
    expect(sync.status()).toEqual({ link: 'none', account: null, sync: STOPPED, displaced });
  });

  it.each(ENDS)(
    '%s、そのあとの、外す・消すは、聞き始めず、回す仕掛けにも、保存にも、触らない。open は、閉じた保存を、読みに行かない（投げない）',
    async (_name, end, displaced) => {
      const clock = new FakeClock(START);
      const links = new FakeLinkHall();
      const { db, runner, sync } = bare(new Cloud(clock), clock, new IDBFactory(), links);
      end(sync);
      db.close();
      expect(await sync.disconnect()).toEqual({ type: 'failed' });
      expect(await sync.erase()).toBe(false);
      expect(links.listening).toBe(0);
      await expect(sync.open()).resolves.toBeUndefined();
      expect(runner.calls).toEqual(['stop']);
      // 使えなくなった保存でも、open は、ほかのタブの知らせを、聞き始める（消す、と聞いたら、保存を、開き直さないように）。片付けたあとは、聞かない。
      expect(links.listening).toBe(displaced === null ? 0 : 1);
    },
  );

  it.each(ENDS)('ほかのタブの知らせで、覚えを読み直しているあいだに、%s、回し直さない', async (_name, end) => {
    const clock = new FakeClock(START);
    const links = new FakeLinkHall();
    const { runner, sync, gates } = bare(new Cloud(clock), clock, new IDBFactory(), links);
    expect(await sync.connect(ONE.id)).toEqual({ type: 'linked' });
    gates.link.arm();
    // ほかのタブ（聞いている）が、知らせる。
    const other = links.bell();
    other.listen(() => {});
    other.tell('changed');
    await gates.link.come();
    end(sync);
    gates.link.open();
    await wait();
    expect(runner.calls).toEqual(['start', 'stop']);
  });

  it.each(ENDS)('つなぐ前に、覚えを読んでいるあいだに、%s、保存の名前を決めず、つなぐ道も、呼ばない（failed）', async (_name, end) => {
    const clock = new FakeClock(START);
    const cloud = new Cloud(clock);
    const { db, store, runner, sync, gates } = bare(cloud, clock, new IDBFactory(), new FakeLinkHall());
    gates.link.arm();
    const connecting = sync.connect(ONE.id);
    await gates.link.come();
    end(sync);
    gates.link.open();
    expect(await connecting).toEqual({ type: 'failed' });
    await wait();
    expect(cloud.routes()).toEqual([]);
    expect(await db.ledger.count()).toBe(0);
    expect(await store.link()).toBeNull();
    expect(runner.calls).toEqual(['stop']);
  });

  it.each(ENDS)('保存の名前を決めているあいだに、%s、つなぐ道を、呼ばない（failed。決めた名前は、保存に残る）', async (_name, end) => {
    const clock = new FakeClock(START);
    const cloud = new Cloud(clock);
    const { db, store, runner, sync, gates } = bare(cloud, clock, new IDBFactory(), new FakeLinkHall());
    gates.name.arm();
    const connecting = sync.connect(ONE.id);
    await gates.name.come();
    end(sync);
    gates.name.open();
    expect(await connecting).toEqual({ type: 'failed' });
    await wait();
    expect(cloud.routes()).toEqual([]);
    expect(cloud.linked('account-1')).toEqual([]);
    expect(await db.ledger.count()).toBe(1);
    expect(await store.link()).toBeNull();
    expect(runner.calls).toEqual(['stop']);
  });

  it.each(ENDS)(
    'つないだ、と覚えているあいだに、%s、回し始めず、failed（覚えは、書いてある。次に開いたタブが、回し始める）',
    async (_name, end, displaced) => {
      const clock = new FakeClock(START);
      const cloud = new Cloud(clock);
      const factory = new IDBFactory();
      const links = new FakeLinkHall();
      const { store, runner, sync, gates } = bare(cloud, clock, factory, links);
      gates.linkAs.arm();
      const connecting = sync.connect(ONE.id);
      await gates.linkAs.come();
      end(sync);
      gates.linkAs.open();
      expect(await connecting).toEqual({ type: 'failed' });
      await wait();
      expect(runner.calls).toEqual(['stop']);
      expect(links.told).toEqual([]);
      expect(sync.status()).toEqual({ link: 'none', account: null, sync: STOPPED, displaced });
      expect(cloud.routes()).toEqual([LINK]);
      expect(await store.link()).toEqual({ account: 'account-1', phase: 'on' });
      const next = bare(cloud, clock, factory, links);
      await next.sync.open();
      expect(next.runner.calls).toEqual(['start']);
    },
  );

  it.each(ENDS)('外す前に、回す仕掛けが止まるのを待っているあいだに、%s、外す道を、呼ばない（failed。回し直さない）', async (_name, end) => {
    const clock = new FakeClock(START);
    const cloud = new Cloud(clock);
    const links = new FakeLinkHall();
    const { store, runner, sync } = bare(cloud, clock, new IDBFactory(), links);
    expect(await sync.connect(ONE.id)).toEqual({ type: 'linked' });
    runner.calls.length = 0;
    runner.stopping.arm();
    const leaving = sync.disconnect();
    await runner.stopping.come();
    end(sync);
    runner.stopping.open();
    expect(await leaving).toEqual({ type: 'failed' });
    await wait();
    expect(cloud.count(UNLINK)).toBe(0);
    expect(runner.calls).toEqual(['stop', 'stop']);
    expect(await store.link()).toEqual({ account: 'account-1', phase: 'on' });
    expect(links.told).toEqual(['changed']);
    expect(cloud.linked('account-1')).toHaveLength(1);
  });

  // 外す道が通ったあとは、見直さずに、覚えを書きに行く。ここは、つなぎだけを片付けて、保存を、開いたままにした形
  // （本物の組み立てでは、起きない。組み立ての片付けは、保存も閉じるので、書けずに、failed になる：assemble.test.ts）。
  // 片付けたあとの知らせは、出ない（通り道は、聞くのを、やめたときに、閉じている）。
  it('外す道を待っているあいだに、つなぎだけを片付けて、保存が、開いたままなら、外す道が通ったあと、外した、と覚える（回し直さない。知らせは、出ない）', async () => {
    const clock = new FakeClock(START);
    const cloud = new Cloud(clock);
    const factory = new IDBFactory();
    const links = new FakeLinkHall();
    const { store, runner, sync } = bare(cloud, clock, factory, links);
    expect(await sync.connect(ONE.id)).toEqual({ type: 'linked' });
    runner.calls.length = 0;
    const gate = cloud.hold(UNLINK);
    const leaving = sync.disconnect();
    while (!gate.reached) await tick();
    sync.close();
    gate.open();
    expect(await leaving).toEqual({ type: 'unlinked' });
    await wait();
    expect(cloud.linked('account-1')).toEqual([]);
    expect(await store.link()).toEqual({ account: 'account-1', phase: 'off' });
    expect(runner.calls).toEqual(['stop', 'stop']);
    expect(links.told).toEqual(['changed']);
    const next = bare(cloud, clock, factory, links);
    await next.sync.open();
    expect(next.runner.calls).toEqual(['stop']);
  });

  it.each(ENDS)('ほかの端末を外す前に、覚えを読んでいるあいだに、%s、外す道を、呼ばない（failed）', async (_name, end) => {
    const clock = new FakeClock(START);
    const cloud = new Cloud(clock);
    cloud.person('account-1').devices.set('tablet-9', 5);
    const { sync, gates } = bare(cloud, clock, new IDBFactory(), new FakeLinkHall());
    gates.link.arm();
    const removing = sync.remove(ONE.id, 'tablet-9');
    await gates.link.come();
    end(sync);
    gates.link.open();
    expect(await removing).toEqual({ type: 'failed' });
    await wait();
    expect(cloud.routes()).toEqual([]);
    expect(cloud.linked('account-1')).toEqual(['tablet-9']);
  });

  it.each(ENDS)('消す前に、回す仕掛けが止まるのを待っているあいだに、%s、消さない（偽。ほかのタブにも、知らせない）', async (_name, end) => {
    const clock = new FakeClock(START);
    const factory = new IDBFactory();
    const links = new FakeLinkHall();
    const { store, runner, sync } = bare(new Cloud(clock), clock, factory, links);
    expect(await sync.connect(ONE.id)).toEqual({ type: 'linked' });
    runner.stopping.arm();
    const erasing = sync.erase();
    await runner.stopping.come();
    end(sync);
    runner.stopping.open();
    expect(await erasing).toBe(false);
    await wait();
    expect(links.told).toEqual(['changed']);
    expect((await factory.databases()).map((found) => found.name)).toEqual(['test']);
    expect(await store.link()).toEqual({ account: 'account-1', phase: 'on' });
  });

  // ---- 始め直しの間の、数え方 ----

  it('止まったままのあいだは、回す仕掛けの様子が出直しても（計測で止めて、戻した）、始め直しの間を、数え直さない。回ってから、止まり直したら、そこから数える', async () => {
    const clock = new FakeClock(START);
    const { runner, sync } = bare(new Cloud(clock), clock, new IDBFactory(), new FakeLinkHall());
    expect(await sync.connect(ONE.id)).toEqual({ type: 'linked' });
    const wake = (): string[] => {
      runner.calls.length = 0;
      sync.wake();
      return [...runner.calls];
    };
    runner.say({ state: 'blocked', why: 'signed-out' });
    clock.set(START + HALT_RETRY_MS - 1000);
    runner.say({ state: 'paused' });
    // 止めているあいだは、回す仕掛けに、渡すだけ。
    expect(wake()).toEqual(['wake']);
    runner.say({ state: 'blocked', why: 'signed-out' });
    clock.set(START + HALT_RETRY_MS - 1);
    expect(wake()).toEqual([]);
    clock.set(START + HALT_RETRY_MS);
    expect(wake()).toEqual(['start']);
    // 回り出してから、止まり直した。間は、そこから。
    runner.say({ state: 'standby' });
    runner.say({ state: 'blocked', why: 'suspended' });
    clock.set(START + 2 * HALT_RETRY_MS - 1);
    expect(wake()).toEqual([]);
    clock.set(START + 2 * HALT_RETRY_MS);
    expect(wake()).toEqual(['start']);
  });

  it('退会を取り消したときの、1回だけの始め直しは、止まった時刻を置かない（また断られた時から、間を数える）。やりとりの最中でないときに取り消したら、次の断りでは、始め直さない', async () => {
    const clock = new FakeClock(START);
    const { runner, sync } = bare(new Cloud(clock), clock, new IDBFactory(), new FakeLinkHall());
    expect(await sync.connect(ONE.id)).toEqual({ type: 'linked' });
    const calls = (run: () => void): string[] => {
      runner.calls.length = 0;
      run();
      return [...runner.calls];
    };
    const refused = (): void => {
      runner.say({ state: 'blocked', why: 'withdrawing' });
    };
    const wake = (): void => {
      sync.wake();
    };
    runner.say({ state: 'syncing' });
    expect(await sync.cancelWithdrawal(ONE.id)).toEqual({ type: 'cancelled', was: false });
    expect(calls(refused)).toEqual(['start']);
    const again = START + 60_000;
    clock.set(again);
    expect(calls(refused)).toEqual([]);
    clock.set(again + HALT_RETRY_MS - 1);
    expect(calls(wake)).toEqual([]);
    clock.set(again + HALT_RETRY_MS);
    expect(calls(wake)).toEqual(['start']);

    runner.say({ state: 'ready', syncedAt: null });
    expect(await sync.cancelWithdrawal(ONE.id)).toEqual({ type: 'cancelled', was: false });
    expect(calls(refused)).toEqual([]);
  });
});

describe('channelLinkBell（BroadcastChannel）', () => {
  it('聞き直すと、前の通り道を閉じる（前の聞き手は、もう呼ばれない）。やめると、通り道を閉じる', async () => {
    const name = `eliterundb-link-test-${Math.random().toString(36).slice(2)}`;
    const a = channelLinkBell(name);
    const b = channelLinkBell(name);
    const closed = vi.spyOn(BroadcastChannel.prototype, 'close');
    const first: LinkNews[] = [];
    const second: LinkNews[] = [];
    const quitB = b.listen(() => {});
    a.listen((news) => first.push(news));
    expect(closed).toHaveBeenCalledTimes(0);
    const quit = a.listen((news) => second.push(news));
    expect(closed).toHaveBeenCalledTimes(1);
    b.tell('changed');
    for (let spin = 0; spin < 20; spin++) await tick();
    expect(first).toEqual([]);
    expect(second).toEqual(['changed']);
    quit();
    expect(closed).toHaveBeenCalledTimes(2);
    quitB();
    expect(closed).toHaveBeenCalledTimes(3);
  });

  it('通り道は、聞き始めたときに開き、返した関数で閉じる。知らせられるのは、聞いているあいだだけ。自分の知らせは、聞こえない。決めた知らせだけを聞く', async () => {
    const name = `eliterundb-link-test-${Math.random().toString(36).slice(2)}`;
    const a = channelLinkBell(name);
    const b = channelLinkBell(name);
    const raw = new BroadcastChannel(name);
    const heardA: LinkNews[] = [];
    const heardB: LinkNews[] = [];
    const wait = async (): Promise<void> => {
      for (let spin = 0; spin < 20; spin++) await tick();
    };
    try {
      // 聞く前は、知らせない。
      a.tell('changed');
      const quitB = b.listen((news) => heardB.push(news));
      await wait();
      expect(heardB).toEqual([]);
      const quitA = a.listen((news) => heardA.push(news));
      a.tell('changed');
      a.tell('wiped');
      raw.postMessage('poke');
      raw.postMessage({ news: 'wiped' });
      await wait();
      expect(heardB).toEqual(['changed', 'wiped']);
      expect(heardA).toEqual([]);
      b.tell('wiped');
      await wait();
      expect(heardA).toEqual(['wiped']);
      // やめたら、聞かない・知らせない。
      quitA();
      b.tell('changed');
      a.tell('changed');
      await wait();
      expect(heardA).toEqual(['wiped']);
      expect(heardB).toEqual(['changed', 'wiped']);
      quitB();
    } finally {
      raw.close();
    }
  });
});
