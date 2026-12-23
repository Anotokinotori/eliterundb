import { newId, type Run, type RunId } from '@eliterundb/domain';
import { SYNC_KINDS } from '@eliterundb/sync';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../api/client.ts';
import { assembleDevice, type Device } from './assemble.ts';
import { Cloud, ERASE, FakeClock, KEEP, LINK, LIST, ONE, refusedWith, SYNC, tick, TWO, UNLINK, type Route } from './fakes.ts';
import { RUNNER_TIMING } from './runner.ts';

// 続けて送られる要求の上限（DK-0096）に当たった端末の動き。端末の側は、本物の部品（assemble.ts）。サーバーは、模型の前に、上限の模型を置く
// （本物の入口は、サーバーの試験〔apps/server の limit.test.ts〕が見る。ここの模型は、数を、うんと小さくしてある）。

const START = 1_800_000_000_000;
const MINUTE = 60_000;
/** サーバーが、断らないと決めた道と、数えない道（apps/server の api.ts の名乗り）。 */
const FREE: ReadonlySet<Route> = new Set([UNLINK, ERASE, KEEP, 'POST /api/withdrawal/request', 'POST /api/withdrawal/cancel']);

interface Sent {
  readonly at: number;
  readonly route: Route;
  readonly refused: boolean;
}

const made: Device[] = [];

afterEach(() => {
  for (const device of made.splice(0)) device.close();
  vi.restoreAllMocks();
});

/** `room`：1人が、1分に、通してもらえる数（読むだけの要求と、ほかの要求で、別に数える）。サーバーの時計は、端末より、`ahead` だけ進んでいる。 */
function bench(room: number, ahead = 0) {
  const clock = new FakeClock(START);
  const cloud = new Cloud({ now: () => clock.now() + ahead }, SYNC_KINDS);
  const sent: Sent[] = [];
  const passed = new Map<string, number[]>();
  /** 次の同期の答えを、サーバーが受けたあとで、失う数。 */
  const lose = { next: 0 };
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? 'GET';
    const route = `${method} ${input as string}` as Route;
    const now = clock.now() + ahead;
    if (cloud.who !== null && !FREE.has(route)) {
      const key = `${cloud.who.id} ${method === 'GET' ? 'read' : 'write'}`;
      const recent = (passed.get(key) ?? []).filter((at) => at > now - MINUTE);
      const refused = recent.length >= room;
      passed.set(key, refused ? recent : [...recent, now]);
      sent.push({ at: clock.now(), route, refused });
      if (refused) return refusedWith('busy', { 'retry-after': '60' });
    }
    const answer = await cloud.fetch(input, init);
    if (route === SYNC && lose.next > 0) {
      lose.next -= 1;
      throw new TypeError('途中で切れた');
    }
    return answer;
  };
  const tab = (storage = { factory: new IDBFactory(), name: `limited-${Math.random().toString(36).slice(2)}` }) => {
    const page = Object.assign(new EventTarget(), { visibilityState: 'visible' as const });
    const frame = new EventTarget();
    const device = assembleDevice({ name: storage.name, indexedDB: storage.factory, IDBKeyRange, client: createApiClient({ fetch }), locks: null, clock, page, frame });
    made.push(device);
    return { device, storage, frame, page };
  };
  /** 入れ物の読み書き・通信が、済むまで、回す（やりとり中の端末が、あるあいだは、続ける）。 */
  const spin = async (): Promise<void> => {
    for (let quiet = 0, all = 0; quiet < 60 && all < 100_000; all++) {
      await tick();
      quiet = made.some((device) => device.sync.status().sync.state === 'syncing') ? 0 : quiet + 1;
    }
  };
  const advance = async (ms = 0): Promise<void> => {
    const end = clock.now() + ms;
    for (;;) {
      await spin();
      const task = clock.due(end);
      if (task === undefined) break;
      clock.set(Math.max(clock.now(), task.at));
      task.run();
    }
    clock.set(end);
  };
  return { clock, cloud, sent, lose, tab, advance };
}

const run = (): Run => ({
  id: newId<RunId>(),
  date: '2026-12-01' as Run['date'],
  startedAt: null,
  route: null,
  outcome: 'finished',
  source: 'entered',
  timing: { kind: 'total', totalMs: 3_600_000 } as Run['timing'],
  kills: null,
  tsurumi: { cycle: null, layout: null, entered: null, fullRound: null },
  team: null,
});

/** `count` 件の実走を書く。書いた番号を返す。 */
async function write(device: Device, count: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) ids.push(await device.records.put('run', run()));
  return ids.sort();
}
const idsOf = async (device: Device): Promise<string[]> => (await device.records.list('run')).map((one) => one.id).sort();
const leftovers = async (device: Device): Promise<number[]> => [(await device.records.trash()).length, (await device.records.stash()).length, (await device.records.notices()).length];
const inCloud = (cloud: Cloud): string[] =>
  Object.keys(cloud.stored(ONE.id))
    .filter((key) => key.startsWith('run/'))
    .map((key) => key.slice('run/'.length))
    .sort();

/** 断られてから、その端末が、次に送るまでの間（1台だけのとき）。 */
const gaps = (sent: readonly Sent[]): number[] => sent.flatMap((one, at) => (one.refused && sent[at + 1] !== undefined ? [(sent[at + 1] as Sent).at - one.at] : []));

describe('続けて送られる要求の上限に当たった端末（DK-0096）', () => {
  it('初めての同期の途中で断られたら、言われた 60 秒は、何も送らずに待ち、続きから送る。書いたものは、全部が、1回ずつ届く。もう1台にも、全部が届く', async () => {
    const { clock, cloud, sent, tab, advance } = bench(3);
    const { device, frame, page } = tab();
    const ids = await write(device, 170);
    expect(await device.sync.connect(ONE.id)).toEqual({ type: 'linked' });
    await advance();
    // つなぐ・同期・同期、で、3つ。次が、断られる。
    expect(sent.map((one) => one.refused)).toEqual([false, false, false, true]);
    expect(device.sync.status().sync).toEqual({ state: 'retrying', why: 'busy', at: START + MINUTE });
    expect(await device.store.unsent()).toBeGreaterThan(0);
    // 待つあいだは、書いても・画面に戻っても・つながっても、送らない。手元には、書ける。
    ids.push(...(await write(device, 5)));
    ids.sort();
    frame.dispatchEvent(new Event('online'));
    page.dispatchEvent(new Event('visibilitychange'));
    await advance(MINUTE - 1);
    expect(sent).toHaveLength(4);
    expect(await idsOf(device)).toEqual(ids);
    for (let minutes = 0; minutes < 20 && (await device.store.unsent()) > 0; minutes++) await advance(MINUTE);
    expect(await device.store.unsent()).toBe(0);
    expect(inCloud(cloud)).toEqual(ids);
    expect(await idsOf(device)).toEqual(ids);
    expect(await leftovers(device)).toEqual([0, 0, 0]);
    // 断られた回は、何度かある。断られるたびに、60 秒あけている（すぐ送り直した要求が、無い）。
    expect(gaps(sent).length).toBeGreaterThanOrEqual(2);
    expect(Math.min(...gaps(sent))).toBeGreaterThanOrEqual(MINUTE);

    const second = tab().device;
    await advance(MINUTE);
    expect(await second.sync.connect(ONE.id)).toEqual({ type: 'linked' });
    for (let minutes = 0; minutes < 20 && (await idsOf(second)).length < ids.length; minutes++) await advance(MINUTE);
    expect(await idsOf(second)).toEqual(ids);
    expect(clock.odd).toEqual([]);
  });

  it('サーバーが受けたのに答えが失われ、送り直しが断られ、そのあとで通っても、増えない・負けた変更にならない（端末の時計が、サーバーと違っていても）', async () => {
    for (const ahead of [0, 3 * 24 * 60 * MINUTE, -3 * 24 * 60 * MINUTE]) {
      const { cloud, sent, lose, tab, advance } = bench(2, ahead);
      const { device } = tab();
      expect(await device.sync.connect(ONE.id)).toEqual({ type: 'linked' });
      await advance();
      expect(device.sync.status().sync).toMatchObject({ state: 'ready' });
      await advance(MINUTE);
      sent.length = 0;
      const ids = await write(device, 10);
      lose.next = 1;
      await advance(RUNNER_TIMING.pokeDelayMs);
      // 1度めは、サーバーに入った。端末は、届いたかを知らない。
      expect(inCloud(cloud)).toEqual(ids);
      // まだ届いていないと見ているのは、実走 10 件と、初めて書いたことの印（DK-0063）1件。
      expect(await device.store.unsent()).toBe(11);
      expect(device.sync.status().sync).toMatchObject({ state: 'retrying', why: 'offline' });
      // ほかの端末の分で、上限に当たる（この人の、別の端末が、同じ数を使う）。
      const other = tab().device;
      expect(await other.sync.connect(ONE.id)).toEqual({ type: 'linked' });
      await advance(2 * RUNNER_TIMING.retryFirstMs);
      expect(sent.some((one) => one.refused), String(ahead)).toBe(true);
      expect(device.sync.status().sync).toMatchObject({ state: 'retrying', why: 'busy' });
      expect(await device.store.unsent()).toBe(11);
      for (let minutes = 0; minutes < 20 && ((await device.store.unsent()) > 0 || (await idsOf(other)).length < 10); minutes++) await advance(MINUTE);
      expect(await device.store.unsent()).toBe(0);
      expect(inCloud(cloud)).toEqual(ids);
      for (const one of [device, other]) {
        expect(await idsOf(one)).toEqual(ids);
        expect(await leftovers(one)).toEqual([0, 0, 0]);
        one.close();
      }
    }
  });

  it('3台が、別々に書いたものを持って、同時に、つなぐ：譲り合いながら、全部が、全部の端末に届く', async () => {
    const { cloud, sent, tab, advance } = bench(4);
    const three = [tab().device, tab().device, tab().device];
    const ids = (await Promise.all(three.map((device) => write(device, 60)))).flat().sort();
    for (const device of three) {
      let answer = await device.sync.connect(ONE.id);
      // つなぐのも、断られうる（待つ時間を、画面に返す）。その時間のあとに、また選べば、つながる。
      while (answer.type === 'busy') {
        expect(answer).toEqual({ type: 'busy', retryAfterMs: MINUTE });
        await advance(MINUTE);
        answer = await device.sync.connect(ONE.id);
      }
      expect(answer).toEqual({ type: 'linked' });
    }
    const all = async (): Promise<boolean> => (await Promise.all(three.map(async (device) => (await idsOf(device)).length === ids.length && (await device.store.unsent()) === 0))).every(Boolean);
    for (let minutes = 0; minutes < 60 && !(await all()); minutes++) {
      await advance(RUNNER_TIMING.wakeGapMs);
      for (const device of three) device.sync.wake();
    }
    expect(inCloud(cloud)).toEqual(ids);
    for (const device of three) {
      expect(await idsOf(device)).toEqual(ids);
      expect(await leftovers(device)).toEqual([0, 0, 0]);
    }
    expect(sent.some((one) => one.refused)).toBe(true);
  });

  it('待つあいだに、何度、読み込み直しても、同期の要求は、送らない。待ちが明けたら、読み込み直した画面が、続きを送る', async () => {
    const { cloud, sent, tab, advance } = bench(2);
    const first = tab();
    const ids = await write(first.device, 80);
    expect(await first.device.sync.connect(ONE.id)).toEqual({ type: 'linked' });
    await advance();
    expect(sent.filter((one) => one.refused)).toHaveLength(1);
    const before = sent.length;
    let { device } = first;
    for (let times = 0; times < 10; times++) {
      device.close();
      ({ device } = tab(first.storage));
      await device.sync.open();
      await advance(1_000);
      expect(device.sync.status().sync).toEqual({ state: 'retrying', why: 'busy', at: START + MINUTE });
    }
    expect(sent).toHaveLength(before);
    for (let minutes = 0; minutes < 20 && (await device.store.unsent()) > 0; minutes++) await advance(MINUTE);
    expect(inCloud(cloud)).toEqual(ids);
    expect(await leftovers(device)).toEqual([0, 0, 0]);
  });

  it('同期が断られているあいだも、つないだ端末の一覧を読んで、ほかの端末を外せる。写しを消す予約も、置いて、取り消せる。ほかの人は、断られない', async () => {
    const { cloud, sent, tab, advance } = bench(5);
    const [loud, mine] = [tab().device, tab().device];
    expect(await loud.sync.connect(ONE.id)).toEqual({ type: 'linked' });
    await advance();
    expect(await mine.sync.connect(ONE.id)).toEqual({ type: 'linked' });
    await advance();
    // ほかの端末が、送り続けて、この人の分を、使い切る。
    await write(loud, 200);
    await advance(RUNNER_TIMING.pokeDelayMs);
    expect(sent.at(-1)).toMatchObject({ route: SYNC, refused: true });
    const count = sent.length;
    const listed = await mine.sync.devices(ONE.id);
    if (listed.type !== 'listed') throw new Error(listed.type);
    const other = listed.devices.find((one) => !one.here);
    expect(await mine.sync.remove(ONE.id, other?.device ?? '')).toEqual({ type: 'removed', was: true });
    expect(await mine.sync.eraseCopy(ONE.id)).toMatchObject({ type: 'erasing' });
    expect(await mine.sync.keepCopy(ONE.id)).toEqual({ type: 'kept', was: true });
    // 数えられたのは、一覧だけ（同期とは、別の数）。
    expect(sent.slice(count).map((one) => [one.route, one.refused]).filter(([route]) => route !== SYNC)).toEqual([[LIST, false]]);
    cloud.who = TWO;
    const stranger = tab().device;
    expect(await stranger.sync.connect(TWO.id)).toEqual({ type: 'linked' });
    await advance();
    expect(stranger.sync.status().sync).toMatchObject({ state: 'ready' });
    expect(cloud.routes().filter((route) => route === LINK)).toHaveLength(3);
  });
});
