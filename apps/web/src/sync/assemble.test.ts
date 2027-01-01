import { FIRST_TIMES_ID, SYNC_KINDS, type SyncValues } from '@eliterundb/sync';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../api/client.ts';
import { LOCAL_DB_NAME, LocalDb } from '../store/db.ts';
import { DeviceStore } from '../store/sync-store.ts';
import { assembleDevice, DRAFT_SEND_MS, type AssembleOptions, type Device } from './assemble.ts';
import { HALT_RETRY_MS } from './device-sync.ts';
import { Cloud, ERASE, FakeClock, LINK, ONE, SYNC, UNLINK, tick } from './fakes.ts';
import { RUNNER_TIMING } from './runner.ts';

// 本物の部品の組み立て（assemble.ts。DK-0078）の試験。部品そのものの動きは、それぞれの試験が見る。ここは、つなぎ方を見る。
// 端末の保存は、IndexedDB の作り物。サーバーは、にせの fetch（種類の表は、本物）。時計は、にせもの。
// タブのあいだの知らせは、本物の BroadcastChannel（同じ名前で組み立てた2つが、同じ保存を開いた2つのタブ）。

const START = 1_800_000_000_000;
const DAY = 24 * 60 * 60_000;

/** 画面（`visibilityState` を、書き換えられる）。 */
class Page extends EventTarget {
  visibilityState: DocumentVisibilityState = 'visible';
}

/** 聞き手の数を、数える（足した数から、外した数を引く）。 */
function counting(target: EventTarget): { readonly listeners: () => number } {
  let listeners = 0;
  const add = target.addEventListener.bind(target);
  const remove = target.removeEventListener.bind(target);
  target.addEventListener = (...args: Parameters<EventTarget['addEventListener']>): void => {
    listeners += 1;
    add(...args);
  };
  target.removeEventListener = (...args: Parameters<EventTarget['removeEventListener']>): void => {
    listeners -= 1;
    remove(...args);
  };
  return { listeners: () => listeners };
}

interface Bench {
  readonly clock: FakeClock;
  readonly cloud: Cloud;
  readonly factory: InstanceType<typeof IDBFactory>;
  readonly name: string;
  /** 同じ保存を開く、タブを1つ、組み立てる（`over` で、渡すものを、差し替える）。 */
  readonly tab: (over?: Partial<AssembleOptions>) => { readonly device: Device; readonly page: Page; readonly frame: EventTarget };
  /** 入れ物の読み書き・通信・知らせが、済むまで回してから、時刻を `ms` 進めて、期限の来た予定を走らせる。 */
  readonly advance: (ms?: number) => Promise<void>;
}

const made: Device[] = [];

/** 同じ保存を、1つ新しい版で開く、新しい版のコードの代わり（開くと、前の版のタブの保存が、使えなくなる）。 */
function newerCode(name: string, factory: InstanceType<typeof IDBFactory>): LocalDb {
  class Upgraded extends LocalDb {
    constructor() {
      super(name, { indexedDB: factory, IDBKeyRange });
      this.version(6).stores({ extra: 'k' });
    }
  }
  return new Upgraded();
}

function bench(): Bench {
  const clock = new FakeClock(START);
  const cloud = new Cloud(clock, SYNC_KINDS);
  const factory = new IDBFactory();
  // 試験ごとに、別の名前（本物の BroadcastChannel が、ほかの試験と、混ざらない）。
  const name = `assemble-${Math.random().toString(36).slice(2)}`;
  const options: AssembleOptions = { name, indexedDB: factory, IDBKeyRange, client: createApiClient({ fetch: cloud.fetch }), locks: null, clock };
  const spin = async (): Promise<void> => {
    for (let spins = 0; spins < 60; spins++) await tick();
  };
  return {
    clock,
    cloud,
    factory,
    name,
    tab: (over = {}) => {
      const page = new Page();
      const frame = new EventTarget();
      const device = assembleDevice({ ...options, page, frame, ...over });
      made.push(device);
      return { device, page, frame };
    },
    advance: async (ms = 0) => {
      const end = clock.now() + ms;
      for (;;) {
        await spin();
        const task = clock.due(end);
        if (task === undefined) break;
        clock.set(Math.max(clock.now(), task.at));
        task.run();
      }
      clock.set(end);
    },
  };
}

afterEach(() => {
  for (const device of made.splice(0)) device.close();
  vi.restoreAllMocks();
});

describe('本物の部品で、組み立てる（assembleDevice）', () => {
  it('組み立てただけでは、保存を開かず、要求も出さない。open しても、同期を選んでいなければ、要求を出さない', async () => {
    const { cloud, factory, tab, advance } = bench();
    const { device } = tab();
    await advance(DAY);
    expect(await factory.databases()).toEqual([]);
    await device.sync.open();
    await device.records.markOnce('tour.done');
    await advance(DAY);
    expect(cloud.calls).toEqual([]);
    expect(device.sync.status()).toEqual({ link: 'none', account: null, sync: { state: 'stopped' }, displaced: null });
    expect(await device.store.unsent()).toBe(1);
  });

  it('同期を選ぶと、つないで、回し始める。そのあと、読み書きの口（records）で書いたものは、少し待って、届く（入れ物の changed が、回す仕掛けの poke に、つないである）', async () => {
    const { clock, cloud, tab, advance } = bench();
    const { device } = tab();
    await device.sync.open();
    expect(await device.sync.connect(ONE.id)).toEqual({ type: 'linked' });
    await advance();
    expect(cloud.routes().slice(0, 2)).toEqual([LINK, SYNC]);
    expect(device.sync.status()).toEqual({ link: 'on', account: 'account-1', sync: { state: 'ready', syncedAt: START }, displaced: null });
    const before = cloud.count(SYNC);
    await device.records.markOnce('tour.done');
    await advance(RUNNER_TIMING.pokeDelayMs - 1);
    expect(cloud.count(SYNC)).toBe(before);
    await advance(1);
    expect(cloud.stored('account-1')).toEqual({ [`firstTimes/${FIRST_TIMES_ID}`]: { marks: ['tour.done'] } });
    expect(await device.store.unsent()).toBe(0);
    // 画面が読む、最後に済んだ時刻（入れ物の覚え）も、渡した時計の時刻。
    expect((await device.store.state()).syncedAt).toBe(clock.now());
    // 読み書きの口が、入れ物に渡す時刻（ごみ箱に入れた時刻、など）も、渡した時計の時刻。
    const erase = vi.spyOn(DeviceStore.prototype, 'erase');
    await device.records.remove('route', 'none');
    expect(erase.mock.calls).toEqual([['route', 'none', clock.now()]]);
  });

  describe('ルートの下書きは、まとめて送る（DK-0212）', () => {
    const draft = (x: number): SyncValues['routeDraft'] =>
      ({ id: '16fd2706-8baf-433b-82eb-8c7fada847da', origin: 'own', base: null, name: null, createdAt: START, stops: [{ kind: 'enemyGroup', at: { map: '2', floor: null, x, y: 0 }, name: null, plannedCount: 1 }] }) as unknown as SyncValues['routeDraft'];
    const linked = async () => {
      const made = bench();
      const { device, page } = made.tab();
      await device.sync.open();
      await device.sync.connect(ONE.id);
      await made.advance();
      const before = made.cloud.count(SYNC);
      return { ...made, device, page, sent: () => made.cloud.count(SYNC) - before };
    };

    it('下書きだけなら、1つめから DRAFT_SEND_MS のあとに、1回。ほかの種類を書けば、一緒に、すぐ', async () => {
      const { device, advance, sent, cloud } = await linked();
      for (let n = 1; n <= 4; n += 1) {
        await device.records.put('routeDraft', draft(n));
        await advance(10_000);
      }
      await advance(DRAFT_SEND_MS + RUNNER_TIMING.pokeDelayMs - 40_000 - 1);
      expect(sent()).toBe(0);
      await advance(1);
      expect([sent(), cloud.stored('account-1')]).toEqual([1, { [`routeDraft/${draft(4).id}`]: draft(4) }]);
      await device.records.put('routeDraft', draft(5));
      await device.records.together(async (hand) => {
        await hand.put('routeDraft', draft(6));
        await hand.put('route', { id: '0f8fad5b-d9cb-469f-a165-70867728950e', name: 'a', currentVersion: draft(1).id, createdAt: START } as unknown as SyncValues['route']);
      });
      await advance(RUNNER_TIMING.pokeDelayMs);
      expect([sent(), await device.store.unsent()]).toEqual([2, 0]);
      // 待っていた分は、もう無い。
      await advance(DRAFT_SEND_MS * 2);
      expect(sent()).toBe(2);
    });

    it('画面が裏に回ったとき・sendDrafts は、待たせている分を送る。待たせていなければ、送らない。閉じたら、送らない', async () => {
      const { device, page, advance, sent } = await linked();
      const hide = (): void => {
        page.visibilityState = 'hidden';
        page.dispatchEvent(new Event('visibilitychange'));
      };
      hide();
      device.sendDrafts();
      await advance(RUNNER_TIMING.pokeDelayMs);
      expect(sent()).toBe(0);
      for (const [n, send] of [hide, () => device.sendDrafts()].entries()) {
        await device.records.put('routeDraft', draft(n + 1));
        send();
        await advance(RUNNER_TIMING.pokeDelayMs);
        expect([n, sent(), await device.store.unsent()]).toEqual([n, n + 1, 0]);
      }
      await device.records.put('routeDraft', draft(9));
      device.close();
      await advance(DRAFT_SEND_MS * 2);
      expect(sent()).toBe(2);
    });

    it('30 分、15 秒ごとに直し続けても、送るのは、30 回まで', async () => {
      const { device, advance, sent } = await linked();
      const wrote = vi.spyOn(DeviceStore.prototype, 'write');
      for (let n = 1; n <= 120; n += 1) {
        await device.records.put('routeDraft', draft(n));
        await advance(15_000);
      }
      await advance(DRAFT_SEND_MS);
      expect([wrote.mock.calls.length, sent(), await device.store.unsent()]).toEqual([120, 30, 0]);
    });
  });

  it('つながった（online）・画面に出た（visibilitychange で、visible）を、つなぎ・ゲームの中のものの表・出してよいか・画像・地図の wake に、つないである。裏に回った知らせでは、呼ばない', async () => {
    const { cloud, tab, advance } = bench();
    const { device, page, frame } = tab();
    expect(await device.sync.connect(ONE.id)).toEqual({ type: 'linked' });
    await advance();
    const wake = vi.spyOn(device.sync, 'wake');
    const stale = vi.spyOn(device.catalog, 'wake');
    const shut = vi.spyOn(device.materials, 'wake');
    const pictures = vi.spyOn(device.pictures, 'wake');
    const maps = vi.spyOn(device.maps, 'wake');
    frame.dispatchEvent(new Event('online'));
    expect(wake).toHaveBeenCalledTimes(1);
    page.visibilityState = 'hidden';
    page.dispatchEvent(new Event('visibilitychange'));
    expect(wake).toHaveBeenCalledTimes(1);
    page.visibilityState = 'visible';
    page.dispatchEvent(new Event('visibilitychange'));
    expect(wake).toHaveBeenCalledTimes(2);
    expect(stale).toHaveBeenCalledTimes(2);
    expect(shut).toHaveBeenCalledTimes(2);
    expect(pictures).toHaveBeenCalledTimes(2);
    expect(maps).toHaveBeenCalledTimes(2);
    wake.mockRestore();

    // ログインが切れて、止まったあと：間が過ぎてから、つながると、始め直す。
    cloud.who = null;
    await device.records.markOnce('tour.done');
    await advance(RUNNER_TIMING.pokeDelayMs);
    expect(device.sync.status().sync).toEqual({ state: 'blocked', why: 'signed-out' });
    cloud.who = { id: 'account-1', admitted: true, suspended: false };
    await advance(HALT_RETRY_MS);
    expect(device.sync.status().sync).toEqual({ state: 'blocked', why: 'signed-out' });
    frame.dispatchEvent(new Event('online'));
    await advance();
    expect(device.sync.status().sync).toMatchObject({ state: 'ready' });
  });

  it('ゲームの中のものの表は、同期を選んでいなくても、open すれば、取りに行く。閉じたあとは、要求を出さない', async () => {
    const { cloud, tab, advance } = bench();
    const asked: string[] = [];
    const client = createApiClient({
      fetch: (input, init) => {
        const { pathname } = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
        if (pathname !== '/api/catalog') return cloud.fetch(input, init);
        asked.push(pathname);
        return Response.json({ version: 'v1', entries: [] });
      },
    });
    const { device, frame } = tab({ client });
    frame.dispatchEvent(new Event('online'));
    await advance();
    expect(asked).toEqual([]);
    await device.catalog.open();
    expect([asked.length, device.catalog.shown().version, cloud.calls]).toEqual([1, 'v1', []]);
    device.close();
    await advance(DAY);
    frame.dispatchEvent(new Event('online'));
    await advance();
    expect(asked).toHaveLength(1);
  });

  it('画像と地図の引き方は、渡したホストの名前と、覚える所と、画面を使い、画像は、その表から引く。同期を選んでいなくても、open すれば、止めているかを聞く。閉じたあとは、聞かない', async () => {
    const { cloud, tab, advance } = bench();
    let asked = 0;
    const client = createApiClient({ fetch: () => ((asked += 1), Response.json({ on: false, map: false })) });
    const kept = new Map<string, string>();
    const memory = { getItem: (name: string) => kept.get(name) ?? null, setItem: (name: string, value: string) => void kept.set(name, value), removeItem: (name: string) => void kept.delete(name) };
    const mapAsked: string[] = [];
    const { device, page, frame } = tab({ client, hostname: 'localhost', memory, mapFetch: (url) => (mapAsked.push(url), Promise.reject(new TypeError('Failed to fetch'))) });
    const [first] = device.catalog.shown().catalog.characters;
    if (first === undefined) throw new Error('empty catalog');
    const srcOf = (one: Device) => one.pictures.shown().src({ kind: 'character', key: first.key }, 'small');
    expect(srcOf(device)).toBe(`http://localhost:8281/small/${first.icon}.webp`);
    frame.dispatchEvent(new Event('online'));
    await advance(DAY);
    expect(asked).toBe(0);
    // 地図は、出す画面が open するまで、取りに行かない。
    expect(mapAsked).toEqual([]);
    await device.maps.open();
    expect([mapAsked[0], device.maps.shown().state]).toEqual(['http://localhost:8282/maps.json', 'offline']);
    await device.materials.open();
    expect([asked, srcOf(device), device.maps.shown().state, [...kept.keys()].sort(), cloud.calls]).toEqual([1, '', 'stopped', ['eliterundb:map', 'eliterundb:map-list', 'eliterundb:picture-list', 'eliterundb:pictures'], []]);
    // 裏に回っているあいだは、聞かない（渡した画面で見る）。
    page.visibilityState = 'hidden';
    await advance(DAY);
    expect(asked).toBe(1);
    page.visibilityState = 'visible';
    page.dispatchEvent(new Event('visibilitychange'));
    await advance();
    expect(asked).toBe(2);
    // 閉じると、次に聞く予定も、消える。
    const shut = vi.spyOn(device.pictures, 'close');
    device.close();
    expect(shut).toHaveBeenCalledTimes(1);
    page.dispatchEvent(new Event('visibilitychange'));
    await advance(DAY);
    expect(asked).toBe(2);
    // 住所も覚える所も渡さなければ、ブラウザのもの（この試験の Node には、開いている住所が無いので、画像は、出ない）。
    expect(srcOf(tab({ client }).device)).toBe('');
  });

  it('タブを1つにする仕掛けと、タブのあいだの知らせは、保存の名前から作った名前で、求める。画面に出ているタブは、順番を引き取り、裏のタブは、待つ（画面に出ているかは、渡した画面で見る）', async () => {
    const { cloud, name, tab, advance } = bench();
    const asked: { readonly name: string; readonly steal: boolean }[] = [];
    const locks = {
      request: async (lock: string, options: { readonly steal?: boolean }, work: () => Promise<void>): Promise<void> => {
        asked.push({ name: lock, steal: options.steal === true });
        await work();
      },
    } as unknown as LockManager;
    const channels: string[] = [];
    const Real = globalThis.BroadcastChannel;
    vi.stubGlobal(
      'BroadcastChannel',
      class extends Real {
        constructor(channel: string) {
          super(channel);
          channels.push(channel);
        }
      },
    );
    try {
      for (const state of ['visible', 'hidden'] as const) {
        const { device, page } = tab({ locks });
        page.visibilityState = state;
        expect(await device.sync.connect(ONE.id)).toEqual({ type: 'linked' });
        await advance();
        device.close();
      }
    } finally {
      vi.unstubAllGlobals();
    }
    expect(asked).toEqual([
      { name: `${name}:sync`, steal: true },
      { name: `${name}:sync`, steal: false },
    ]);
    expect([...new Set(channels)].sort()).toEqual([`${name}:link`, `${name}:sync`]);
    expect(cloud.linked('account-1')).toHaveLength(1);
  });

  it('保存が、このタブでは、もう使えなくなった知らせ（displaced）を、つなぎに、つないである（回す仕掛けが止まり、様子に出る）', async () => {
    const { factory, name, tab, advance } = bench();
    const { device } = tab();
    expect(await device.sync.connect(ONE.id)).toEqual({ type: 'linked' });
    await advance();
    const upgraded = newerCode(name, factory);
    try {
      await upgraded.open();
      await advance();
      expect(device.sync.status()).toEqual({ link: 'on', account: 'account-1', sync: { state: 'stopped' }, displaced: 'upgraded' });
    } finally {
      upgraded.close();
    }
  });

  // 外す道が通ったあと、覚えを書く前に、保存が閉じた（止めていないもの。DK-0078）。つなぎは、見直さずに、覚えを書きに行くが、
  // 本物の組み立てでは、片付けたときも・保存が使えなくなったときも、保存が閉じているので、書けない。
  it('外す道を待っているあいだに、片付けると（保存も、閉じる）、外す道が通っても、外した、と覚えられない（failed。覚えは、つないだまま）。読み込み直すと、要求を1つ出して、外された、になる', async () => {
    const { cloud, tab, advance } = bench();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { device } = tab();
    await device.sync.open();
    expect(await device.sync.connect(ONE.id)).toEqual({ type: 'linked' });
    await advance();
    const gate = cloud.hold(UNLINK);
    const leaving = device.sync.disconnect();
    while (!gate.reached) await tick();
    device.close();
    gate.open();
    expect(await leaving).toEqual({ type: 'failed' });
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ name: 'DatabaseClosedError' }));
    // サーバーの行は、もう無い。
    expect(cloud.linked('account-1')).toEqual([]);
    // 読み込み直したタブ：覚えは、つないだまま。回し始めて、つながれていない、と断られ、外された、と覚える（勝手には、つなぎ直さない）。
    const before = cloud.calls.length;
    const next = tab();
    await next.device.sync.open();
    expect(next.device.sync.status()).toMatchObject({ link: 'on', account: 'account-1' });
    await advance(DAY);
    expect(cloud.routes().slice(before)).toEqual([SYNC]);
    expect(next.device.sync.status()).toEqual({ link: 'cut', account: 'account-1', sync: { state: 'stopped' }, displaced: null });
  });

  it('そのとき、開いたままの、ほかのタブには、知らせが届かない（つないだまま）。次の同期の要求で、外された、になる', async () => {
    const { cloud, tab, advance } = bench();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { device } = tab();
    const other = tab();
    await device.sync.open();
    await other.device.sync.open();
    expect(await device.sync.connect(ONE.id)).toEqual({ type: 'linked' });
    for (let spins = 0; other.device.sync.status().link !== 'on'; spins++) {
      if (spins > 5_000) throw new Error('届かない');
      await advance();
    }
    const gate = cloud.hold(UNLINK);
    const leaving = device.sync.disconnect();
    while (!gate.reached) await tick();
    device.close();
    gate.open();
    expect(await leaving).toEqual({ type: 'failed' });
    expect(cloud.linked('account-1')).toEqual([]);
    await advance();
    expect(other.device.sync.status()).toMatchObject({ link: 'on', displaced: null });
    await other.device.records.markOnce('tour.done');
    await advance(RUNNER_TIMING.pokeDelayMs);
    expect(other.device.sync.status()).toEqual({ link: 'cut', account: 'account-1', sync: { state: 'stopped' }, displaced: null });
    // 手元には、残っている（届いていない）。
    expect(await other.device.store.unsent()).toBe(1);
    expect(cloud.stored('account-1')).toEqual({});
  });

  it('外す道を待っているあいだに、保存が、使えなくなると（新しい版のコードが、版を上げた）、外す道が通っても、外した、と覚えられない（failed。覚えは、つないだまま）', async () => {
    const { cloud, factory, name, tab, advance } = bench();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { device } = tab();
    await device.sync.open();
    expect(await device.sync.connect(ONE.id)).toEqual({ type: 'linked' });
    await advance();
    const gate = cloud.hold(UNLINK);
    const leaving = device.sync.disconnect();
    while (!gate.reached) await tick();
    const upgraded = newerCode(name, factory);
    try {
      await upgraded.open();
      await advance();
      expect(device.sync.status().displaced).toBe('upgraded');
      gate.open();
      expect(await leaving).toEqual({ type: 'failed' });
      expect(error).toHaveBeenCalledWith(expect.objectContaining({ name: 'DatabaseClosedError' }));
      expect(cloud.linked('account-1')).toEqual([]);
      expect(await new DeviceStore(upgraded).link()).toEqual({ account: 'account-1', phase: 'on' });
      // 回し直さない。様子の覚えも、つないだまま（読み込み直しの案内に、切り替わっている）。
      expect(device.sync.status()).toEqual({ link: 'on', account: 'account-1', sync: { state: 'stopped' }, displaced: 'upgraded' });
    } finally {
      upgraded.close();
    }
  });

  it('外す道を待っているあいだに、ほかのタブが、端末の中身を消すと、外す道が通っても、外した、と覚えられない（failed）。覚えは、保存ごと消えていて、読み込み直すと、まだ、同期を選んでいない端末（要求を出さない）', async () => {
    const { cloud, factory, tab, advance } = bench();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const a = tab();
    const b = tab();
    b.page.visibilityState = 'hidden';
    await a.device.sync.open();
    await b.device.sync.open();
    expect(await a.device.sync.connect(ONE.id)).toEqual({ type: 'linked' });
    for (let spins = 0; b.device.sync.status().link !== 'on'; spins++) {
      if (spins > 5_000) throw new Error('届かない');
      await advance();
    }
    const gate = cloud.hold(UNLINK);
    const leaving = a.device.sync.disconnect();
    while (!gate.reached) await tick();
    expect(await b.device.sync.erase()).toBe(true);
    for (let spins = 0; a.device.sync.status().displaced !== 'deleted'; spins++) {
      if (spins > 5_000) throw new Error('届かない');
      await advance();
    }
    gate.open();
    expect(await leaving).toEqual({ type: 'failed' });
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ name: 'DatabaseClosedError' }));
    // サーバーの行は、もう無い。端末の保存も、無い（つないだまま、という覚えは、残っていない）。
    expect(cloud.linked('account-1')).toEqual([]);
    expect(await factory.databases()).toEqual([]);
    const before = cloud.calls.length;
    const next = tab();
    await next.device.sync.open();
    await advance(DAY);
    expect(next.device.sync.status()).toEqual({ link: 'none', account: null, sync: { state: 'stopped' }, displaced: null });
    expect(cloud.routes().slice(before)).toEqual([]);
  });

  it('サーバーの写しを消す、と選ぶと、予約を置く道を呼び、外された、と覚えて、止まる。端末の中身は、残り、そのあとに書いたものは、届かない', async () => {
    const { cloud, clock, tab, advance } = bench();
    const { device } = tab();
    await device.sync.open();
    expect(await device.sync.connect(ONE.id)).toEqual({ type: 'linked' });
    await device.records.markOnce('tour.done');
    await advance(RUNNER_TIMING.pokeDelayMs);
    expect(Object.keys(cloud.stored('account-1'))).toEqual([`firstTimes/${FIRST_TIMES_ID}`]);
    const at = clock.now();
    const before = cloud.calls.length;
    expect(await device.sync.eraseCopy(ONE.id)).toEqual({ type: 'erasing', requestedAt: at, dueAt: at + 7 * DAY });
    await device.records.markOnce('tour.second');
    await advance(DAY);
    expect(cloud.routes().slice(before)).toEqual([ERASE]);
    expect(device.sync.status()).toEqual({ link: 'cut', account: 'account-1', sync: { state: 'stopped' }, displaced: null });
    expect(await device.store.unsent()).toBe(1);
    expect(await device.sync.devices(ONE.id)).toMatchObject({ type: 'listed', erasing: { requestedAt: at, dueAt: at + 7 * DAY } });
  });

  it('予約を置く道を待っているあいだに、片付けると（保存も、閉じる）、道が通っても、外された、と覚えられない。それでも、予約が置いてある、と答える。読み込み直すと、要求を1つ出して、外された、になる', async () => {
    const { cloud, clock, tab, advance } = bench();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { device } = tab();
    await device.sync.open();
    expect(await device.sync.connect(ONE.id)).toEqual({ type: 'linked' });
    await advance();
    const at = clock.now();
    const gate = cloud.hold(ERASE);
    const erasing = device.sync.eraseCopy(ONE.id);
    while (!gate.reached) await tick();
    device.close();
    gate.open();
    expect(await erasing).toEqual({ type: 'erasing', requestedAt: at, dueAt: at + 7 * DAY });
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ name: 'DatabaseClosedError' }));
    const before = cloud.calls.length;
    const next = tab();
    await next.device.sync.open();
    expect(next.device.sync.status()).toMatchObject({ link: 'on', account: 'account-1' });
    await advance(DAY);
    expect(cloud.routes().slice(before)).toEqual([SYNC]);
    expect(next.device.sync.status()).toEqual({ link: 'cut', account: 'account-1', sync: { state: 'stopped' }, displaced: null });
  });

  it('同じ名前で組み立てた2つ（同じ保存を開いた、2つのタブ）は、つなぎの知らせを、聞き合う。1つが、端末の中身を消すと、もう1つも、保存を閉じる', async () => {
    const { factory, tab, advance } = bench();
    const a = tab();
    const b = tab();
    b.page.visibilityState = 'hidden';
    await a.device.sync.open();
    await b.device.sync.open();
    expect(await a.device.sync.connect(ONE.id)).toEqual({ type: 'linked' });
    const until = async (ready: () => boolean): Promise<void> => {
      for (let spins = 0; !ready(); spins++) {
        if (spins > 5_000) throw new Error('届かない');
        await advance();
      }
    };
    await until(() => b.device.sync.status().link === 'on');
    expect(await a.device.sync.erase()).toBe(true);
    await until(() => b.device.sync.status().displaced === 'deleted');
    await expect(b.device.records.markOnce('tour.done')).rejects.toMatchObject({ name: 'DatabaseClosedError' });
    expect(await factory.databases()).toEqual([]);
  });

  it('close：聞くのをやめ、回す仕掛けを止めて、保存を閉じる（そのあとの、つながった・画面に出た、では、何も起きない）', async () => {
    const { cloud, tab, advance } = bench();
    const { device, page, frame } = tab();
    const pageEars = counting(page);
    const frameEars = counting(frame);
    // 聞き手は、組み立てたときに、足してある（数え始める前）。外すと、-1 になる。
    expect(await device.sync.connect(ONE.id)).toEqual({ type: 'linked' });
    await advance();
    const before = cloud.calls.length;
    device.close();
    expect([pageEars.listeners(), frameEars.listeners()]).toEqual([-1, -1]);
    expect(device.sync.status().sync).toEqual({ state: 'stopped' });
    frame.dispatchEvent(new Event('online'));
    page.dispatchEvent(new Event('visibilitychange'));
    await advance(DAY);
    expect(cloud.calls.length).toBe(before);
    // 保存も、閉じてある（開き直さない）。
    let failure: unknown = null;
    try {
      await device.store.unsent();
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({ name: 'DatabaseClosedError' });
  });

  it('何も渡さなければ、決めた名前の保存・画面の窓口・ブラウザの画面と窓を使う', async () => {
    const page = new Page();
    const frame = new EventTarget();
    const pageEars = counting(page);
    const frameEars = counting(frame);
    vi.stubGlobal('document', page);
    vi.stubGlobal('window', frame);
    try {
      const factory = new IDBFactory();
      const device = assembleDevice({ indexedDB: factory, IDBKeyRange, locks: null });
      made.push(device);
      expect([pageEars.listeners(), frameEars.listeners()]).toEqual([1, 1]);
      expect(device.sync.status()).toEqual({ link: 'none', account: null, sync: { state: 'stopped' }, displaced: null });
      expect(LOCAL_DB_NAME).toBe('eliterundb');
      // 開くと、決めた名前の保存が出来る（同期を選んでいないので、要求は、出さない）。
      await device.sync.open();
      expect((await factory.databases()).map((found) => found.name)).toEqual([LOCAL_DB_NAME]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
