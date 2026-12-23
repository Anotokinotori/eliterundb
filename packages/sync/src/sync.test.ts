import { DATA_FORMAT_VERSION, OBSERVED_AHEAD_MS } from '@eliterundb/domain';
import { describe, expect, it } from 'vitest';
import { applyResponse, buildOutbox, newDeviceMeta, receive, removeLocal, requestOf, settle, writeLocal, type DeviceItem } from './device.ts';
import { fingerprint, jsonSize, utf8Length, type Json } from './json.ts';
import type { MemoryDevice } from './memory.ts';
import { edit, incoming, newMemoryDevice, outgoing, serve } from './memory.ts';
import { applyBatch, gate, isPurgeable, newServerMeta } from './server.ts';
import {
  ROOMY,
  TEST_KINDS,
  alive,
  effects,
  exchange,
  item,
  lost,
  newWorld,
  pass,
  remove,
  replaced,
  restore,
  settleAll,
  stored,
  write,
  type Note,
  type Sight,
  type Tally,
  type World,
} from './testing.ts';
import {
  SYNC_LIMITS,
  readRequest,
  readResponse,
  syncRequestSchema,
  type Change,
  type ServerItem,
  type SyncRequest,
  type SyncResponse,
} from './wire.ts';

// 端末 N 台とサーバーの、筋書き（DK-0052〜DK-0055）。
const N = (id: string, over: Partial<Note> = {}): Note => ({ id, title: 't', body: 'b', tags: [], ...over });
const sight = (level: number, observedAt: number, origin: Sight['origin'] = 'imported'): Sight => ({
  name: 'hu',
  origin,
  observedAt,
  level,
});
const tally = (entries: number[], owner = 'u'): Tally => ({ pool: 'p', owner, entries });
const device = (world: World, index: number): MemoryDevice => world.devices[index] as MemoryDevice;

/** 全部の端末が、同じ `note/a` を持っている所から始める。 */
function shared(devices = 2): World {
  const world = newWorld(devices);
  write(world, 0, 'note', N('a'), 'a');
  settleAll(world);
  return world;
}

/** やりとりするが、答えのうち、続きの行だけは、まだ届かないことにする（行は、あとのやりとりで届く）。 */
function exchangeWithoutRows(world: World, index: number): void {
  const out = outgoing(world.kinds, device(world, index));
  const served = serve(world.kinds, world.server, out.request, world.now, world.quota);
  if (served.response.status !== 'ok') throw new Error(served.response.status);
  world.server = served.server;
  const answer = { ...served.response, rows: [], cursor: out.request.cursor, more: true };
  world.devices[index] = incoming(world.kinds, out.device, out.request, answer);
}

/** やりとりの、送ってから返事を受けるまでのあいだに、手元で `during` をする。 */
function exchangeWhile(world: World, index: number, during: () => void): void {
  const out = outgoing(world.kinds, device(world, index));
  world.devices[index] = out.device;
  const served = serve(world.kinds, world.server, out.request, world.now, world.quota);
  world.server = served.server;
  during();
  world.devices[index] = incoming(world.kinds, device(world, index), out.request, served.response);
}

/** 返事を待っている送り（ほかの1件）を作っておく。次のやりとりでは、いま手元にある変更は、送られない。 */
function holdOutbox(world: World, index: number): void {
  write(world, index, 'note', N('held'), 'held');
  exchange(world, index, 'request');
}

function sameEverywhere(world: World): void {
  settleAll(world);
  for (const one of world.devices) expect(alive(one)).toEqual(stored(world.server));
}

describe('作る・直す', () => {
  it('1台で作ったものが、もう1台に届く。送った端末は、受けた番号を覚えて、送るものが無くなる', () => {
    const world = newWorld(2);
    write(world, 0, 'note', N('a'), 'a');
    expect(item(world, 0, 'note', 'a')).toMatchObject({ seq: 0, dirty: ['*'], known: false });
    exchange(world, 0);
    expect(item(world, 0, 'note', 'a')).toMatchObject({ seq: 1, own: {}, dirty: [], known: true });
    exchange(world, 1);
    expect(alive(device(world, 1))).toEqual({ 'note/a': N('a') });
    expect(stored(world.server)).toEqual({ 'note/a': N('a') });
    expect(world.server.meta.seq).toBe(1);
  });

  it('別々の項目を、2台で変えると、両方が残る', () => {
    const world = shared();
    write(world, 0, 'note', N('a', { title: 'A' }), 'a');
    write(world, 1, 'note', N('a', { body: 'B', tags: ['x'] }), 'a');
    exchange(world, 0);
    exchange(world, 1);
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/a': N('a', { title: 'A', body: 'B', tags: ['x'] }) });
    for (const index of [0, 1]) {
      expect(lost(world, index)).toEqual([]);
      expect(effects(world, index, 'notice')).toEqual([]);
    }
  });

  it('同じ項目を、2台で変えると、先にサーバーへ届いた方が残る。負けた値は、退避に入り、知らせが出る', () => {
    const world = shared();
    write(world, 0, 'note', N('a', { title: 'zero' }), 'a');
    write(world, 1, 'note', N('a', { title: 'one', body: 'B1' }), 'a');
    exchange(world, 0);
    exchange(world, 1);
    // 負けたのは、ぶつかった項目だけ。別の項目は、入っている。
    expect(alive(device(world, 1))).toEqual({ 'note/a': N('a', { title: 'zero', body: 'B1' }) });
    expect(lost(world, 1)).toEqual([
      { type: 'stash', kind: 'note', id: 'a', value: { title: 'one' }, whole: false },
    ]);
    expect(effects(world, 1, 'notice')).toEqual([{ type: 'notice', kind: 'note', id: 'a', what: 'conflict' }]);
    sameEverywhere(world);
    expect(lost(world, 0)).toEqual([]);
    expect(effects(world, 0, 'notice')).toEqual([]);
  });

  it('同じ値に変えたのなら、ぶつからない。その上に、続けて書ける', () => {
    const world = shared();
    write(world, 0, 'note', N('a', { title: 'same' }), 'a');
    write(world, 1, 'note', N('a', { title: 'same' }), 'a');
    exchange(world, 0);
    const seq = world.server.meta.seq;
    exchange(world, 1);
    expect(world.server.meta.seq).toBe(seq);
    expect(effects(world, 1, 'notice')).toEqual([]);
    expect(item(world, 1, 'note', 'a')).toMatchObject({ dirty: [], seq });
    write(world, 1, 'note', N('a', { title: 'next' }), 'a');
    exchange(world, 1);
    expect(effects(world, 1, 'notice')).toEqual([]);
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/a': N('a', { title: 'next' }) });
  });

  it('自分が入れた項目の上には、その姿を受け取る前でも、続けて書ける。見ていない項目の上には、書けない', () => {
    const world = shared();
    write(world, 1, 'note', N('a', { body: 'other' }), 'a');
    exchange(world, 1);
    // 端末0は、body の変更を、まだ見ていない。答えだけを受け取り、続きの行は、あとで届くとする。
    const first = outgoing(TEST_KINDS, edit(TEST_KINDS, device(world, 0), 'note', 'a', N('a', { title: 'one' })));
    const served = serve(TEST_KINDS, world.server, first.request, world.now, ROOMY);
    if (served.response.status !== 'ok') throw new Error(served.response.status);
    world.server = served.server;
    const answer = { ...served.response, rows: [], cursor: first.request.cursor, more: true };
    const acked = incoming(TEST_KINDS, first.device, first.request, answer);
    expect(acked.items.get('note/a')).toMatchObject({ seq: 1, own: { title: 3 }, dirty: [] });
    world.devices[0] = edit(TEST_KINDS, acked, 'note', 'a', N('a', { title: 'two', body: 'mine' }));
    exchange(world, 0);
    // title は、自分の変更の続きなので、入る。body は、見ていない変更があったので、負ける。
    expect(stored(world.server)).toEqual({ 'note/a': N('a', { title: 'two', body: 'other' }) });
    expect(lost(world, 0)).toEqual([
      { type: 'stash', kind: 'note', id: 'a', value: { body: 'mine' }, whole: false },
    ]);
    sameEverywhere(world);
  });

  it('送ってから、返事を受ける前に、さらに直した分は、残っていて、次に送る', () => {
    const world = shared(1);
    const out = outgoing(TEST_KINDS, edit(TEST_KINDS, device(world, 0), 'note', 'a', N('a', { title: 'one' })));
    const served = serve(TEST_KINDS, world.server, out.request, world.now, ROOMY);
    world.server = served.server;
    const edited = edit(TEST_KINDS, out.device, 'note', 'a', N('a', { title: 'two', body: 'B' }));
    world.devices[0] = incoming(TEST_KINDS, edited, out.request, served.response);
    expect(stored(world.server)).toEqual({ 'note/a': N('a', { title: 'one' }) });
    expect(alive(device(world, 0))).toEqual({ 'note/a': N('a', { title: 'two', body: 'B' }) });
    expect(item(world, 0, 'note', 'a')?.dirty.toSorted()).toEqual(['body', 'title']);
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/a': N('a', { title: 'two', body: 'B' }) });
    expect(effects(world, 0, 'notice')).toEqual([]);
  });

  it('要求を作ったあとで、台帳が変わっていたら、その答えは使わない', () => {
    const world = shared(1);
    const out = outgoing(TEST_KINDS, device(world, 0));
    const served = serve(TEST_KINDS, world.server, out.request, world.now, ROOMY);
    const moved = { ...out.device, meta: { ...out.device.meta, cursor: 0 } };
    expect(incoming(TEST_KINDS, moved, out.request, served.response).meta).toEqual(moved.meta);
  });
});

describe('返事が届かないとき', () => {
  it('同じ送りを送り直しても、2回は入らない。端末は、いまの姿から、入ったことを知る', () => {
    const world = shared(1);
    write(world, 0, 'note', N('a', { title: 'A' }), 'a');
    write(world, 0, 'note', N('b'), 'b');
    expect(exchange(world, 0, 'response')).toBeNull();
    const seq = world.server.meta.seq;
    expect(seq).toBe(3);
    expect(device(world, 0).meta.pending?.changes.length).toBe(2);
    exchange(world, 0);
    expect(world.server.meta.seq).toBe(seq);
    expect(device(world, 0).meta.pending).toBeNull();
    expect(item(world, 0, 'note', 'a')).toMatchObject({ dirty: [], known: true });
    expect(item(world, 0, 'note', 'b')).toMatchObject({ dirty: [], known: true });
    expect(effects(world, 0, 'notice')).toEqual([]);
    sameEverywhere(world);
  });

  it('要求が届かなかったときも、同じ番号で、送り直す', () => {
    const world = shared(1);
    write(world, 0, 'note', N('a', { title: 'A' }), 'a');
    exchange(world, 0, 'request');
    const batch = device(world, 0).meta.pending?.batch;
    exchange(world, 0, 'request');
    expect(device(world, 0).meta.pending?.batch).toBe(batch);
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/a': N('a', { title: 'A' }) });
  });

  it('送り直すまでのあいだに、ほかの端末が書き換えていたら、手元の値は、退避に入る', () => {
    const world = shared();
    write(world, 0, 'note', N('a', { title: 'zero' }), 'a');
    exchange(world, 0, 'response');
    exchange(world, 1);
    write(world, 1, 'note', N('a', { title: 'one' }), 'a');
    exchange(world, 1);
    exchange(world, 0);
    expect(alive(device(world, 0))).toEqual({ 'note/a': N('a', { title: 'one' }) });
    expect(lost(world, 0)).toEqual([
      { type: 'stash', kind: 'note', id: 'a', value: { title: 'zero' }, whole: false },
    ]);
    sameEverywhere(world);
  });

  it('上限で入らなかった送りの返事が届かなくても、送らないままには、ならない', () => {
    const world = newWorld(1, TEST_KINDS, { totalBytes: 320, itemBytes: 10_000 });
    write(world, 0, 'note', N('a'), 'a');
    exchange(world, 0);
    write(world, 0, 'note', N('b', { body: 'x'.repeat(200) }), 'b');
    exchange(world, 0, 'response');
    // 送り直しへの答えが、「前に受けたときも、サーバーに無かった」と言う。入っていないので、送るものとして残す。
    expect(exchange(world, 0)).toMatchObject({ results: [{ outcome: 'duplicate', held: false, item: null }] });
    expect(item(world, 0, 'note', 'b')).toMatchObject({ dirty: ['*'], known: false });
    world.quota = ROOMY;
    sameEverywhere(world);
    expect(Object.keys(stored(world.server))).toEqual(['note/a', 'note/b']);
  });
});

describe('消す・戻す', () => {
  it('消すと、ほかの端末でも消えて、どちらの端末でも、ごみ箱に入る', () => {
    const world = shared();
    remove(world, 0, 'note', 'a');
    exchange(world, 0);
    exchange(world, 1);
    expect(alive(device(world, 1))).toEqual({});
    expect(effects(world, 0, 'trash')).toEqual([{ type: 'trash', kind: 'note', id: 'a', value: N('a'), why: 'here' }]);
    expect(effects(world, 1, 'trash')).toEqual([
      { type: 'trash', kind: 'note', id: 'a', value: N('a'), why: 'elsewhere' },
    ]);
    expect(effects(world, 1, 'notice')).toEqual([]);
    expect(stored(world.server)).toEqual({});
  });

  it('消そうとしたものが、知らないあいだに直されていたら、消すのを取りやめて、知らせる', () => {
    const world = shared();
    write(world, 1, 'note', N('a', { title: 'one' }), 'a');
    exchange(world, 1);
    remove(world, 0, 'note', 'a');
    exchange(world, 0);
    expect(alive(device(world, 0))).toEqual({ 'note/a': N('a', { title: 'one' }) });
    expect(effects(world, 0, 'notice')).toEqual([{ type: 'notice', kind: 'note', id: 'a', what: 'kept' }]);
    expect(item(world, 0, 'note', 'a')).toMatchObject({ dirty: [] });
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/a': N('a', { title: 'one' }) });
  });

  it('消されたものを、消されたと知らない端末が直しても、戻らない。直した中身は、ごみ箱に入り、知らせが出る', () => {
    const world = shared();
    remove(world, 0, 'note', 'a');
    exchange(world, 0);
    write(world, 1, 'note', N('a', { title: 'one' }), 'a');
    exchange(world, 1);
    expect(alive(device(world, 1))).toEqual({});
    expect(effects(world, 1, 'trash')).toEqual([
      { type: 'trash', kind: 'note', id: 'a', value: N('a', { title: 'one' }), why: 'gone' },
    ]);
    expect(effects(world, 1, 'notice')).toEqual([{ type: 'notice', kind: 'note', id: 'a', what: 'gone' }]);
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({});
  });

  it('消されたのを見たうえで、ごみ箱から戻すと、ほかの端末にも戻る', () => {
    const world = shared();
    remove(world, 0, 'note', 'a');
    settleAll(world);
    write(world, 1, 'note', N('a', { title: 'back' }), 'a');
    exchange(world, 1);
    expect(stored(world.server)).toEqual({ 'note/a': N('a', { title: 'back' }) });
    sameEverywhere(world);
    expect(effects(world, 0, 'notice')).toEqual([]);
    expect(effects(world, 1, 'notice')).toEqual([]);
  });

  it('自分で消して、返事を受ける前に戻しても、戻る', () => {
    const world = shared();
    remove(world, 0, 'note', 'a');
    exchange(world, 0, 'response');
    expect(stored(world.server)).toEqual({});
    write(world, 0, 'note', N('a', { title: 'again' }), 'a');
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/a': N('a', { title: 'again' }) });
    expect(effects(world, 0, 'notice')).toEqual([]);
  });

  it('作ってすぐ消すと、送る前なら、何も送らない。作る送りが出たあとなら、次の送りで、サーバーからも消える', () => {
    const world = newWorld(2);
    write(world, 0, 'note', N('a'), 'a');
    remove(world, 0, 'note', 'a');
    exchange(world, 0);
    expect(world.server.meta.seq).toBe(0);
    expect(item(world, 0, 'note', 'a')).toBeUndefined();

    write(world, 0, 'note', N('b'), 'b');
    exchange(world, 0, 'response');
    remove(world, 0, 'note', 'b');
    expect(stored(world.server)).toEqual({ 'note/b': N('b') });
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({});
    expect(effects(world, 0, 'notice')).toEqual([]);
  });

  it('サーバーに無いものを消しても、消した印を作らない', () => {
    const request = { device: 'd', batch: 1, changes: [{ op: 'delete', kind: 'sight', id: 'hu', base: 0, own: {} }] } as const;
    const applied = applyBatch(TEST_KINDS, newServerMeta('e0'), new Map(), request, 0, ROOMY);
    expect(applied.written).toEqual([]);
    expect(applied.results).toEqual([{ kind: 'sight', id: 'hu', outcome: 'applied', fieldSeq: {} }]);
    expect(applied.meta.seq).toBe(0);
  });
});

describe('長く離れた端末・戻したサーバー', () => {
  it('受け取り直したあとの片付けは、種類 → ID の順に行う（手元に入った順に、よらない）', () => {
    const world = newWorld(2);
    // 端末1の手元に入る順は、sight/hu → note/y → note/x（サーバーの番号の順）。ID だけの順とも、違う。
    write(world, 0, 'sight', sight(1, 1, 'entered'), 'hu');
    exchange(world, 0);
    write(world, 0, 'note', N('y'), 'y');
    exchange(world, 0);
    write(world, 0, 'note', N('x'), 'x');
    settleAll(world);
    expect([...device(world, 1).items.keys()]).toEqual(['sight/hu', 'note/y', 'note/x']);
    // 端末1が離れているあいだに、端末0が全部を消して、印も掃除される。
    for (const [kind, id] of [['note', 'x'], ['sight', 'hu'], ['note', 'y']] as const) remove(world, 0, kind, id);
    exchange(world, 0);
    pass(world, SYNC_LIMITS.tombstoneDays);
    expect(world.server.items.size).toBe(0);
    expect(exchange(world, 1)).toMatchObject({ status: 'resync', why: 'purged' });
    sameEverywhere(world);
    expect(effects(world, 1, 'trash').map((effect) => `${effect.kind}/${effect.id}`)).toEqual(['note/x', 'note/y', 'sight/hu']);
  });

  it('消した印を掃除したあとで戻ってきた端末は、全部を受け取り直して、見比べる', () => {
    const world = shared();
    write(world, 0, 'note', N('b'), 'b');
    write(world, 0, 'note', N('c'), 'c');
    settleAll(world);
    // 端末1が、離れる。そのあいだに、端末0が、a と c を消す。
    remove(world, 0, 'note', 'a');
    remove(world, 0, 'note', 'c');
    exchange(world, 0);
    // 決めた日数が過ぎるまでは、消した印を残す。
    pass(world, SYNC_LIMITS.tombstoneDays - 1);
    expect(world.server.meta.purged).toBe(0);
    expect(world.server.items.size).toBe(3);
    pass(world, 1);
    exchange(world, 0);
    expect(world.server.meta.purged).toBe(world.server.meta.seq);
    expect(world.server.items.size).toBe(1);
    // 端末0は、サーバーが印を掃除したと知って、消した覚えを捨てる。
    expect(device(world, 0).items.size).toBe(1);

    // 端末1は、そのあいだに、c を直し、d を作っていた。
    write(world, 1, 'note', N('c', { title: 'mine' }), 'c');
    write(world, 1, 'note', N('d'), 'd');
    expect(exchange(world, 1)).toMatchObject({ status: 'resync', why: 'purged' });
    sameEverywhere(world);
    expect(Object.keys(stored(world.server))).toEqual(['note/b', 'note/d']);
    // 消されたものは、ごみ箱へ。直していたものは、知らせも出る。
    expect(effects(world, 1, 'trash')).toEqual([
      { type: 'trash', kind: 'note', id: 'a', value: N('a'), why: 'elsewhere' },
      { type: 'trash', kind: 'note', id: 'c', value: N('c', { title: 'mine' }), why: 'gone' },
    ]);
    expect(effects(world, 1, 'notice')).toEqual([{ type: 'notice', kind: 'note', id: 'c', what: 'gone' }]);
  });

  it('初めてつなぐ端末は、消した印が掃除済みでも、ふつうに受け取る', () => {
    const world = shared(1);
    remove(world, 0, 'note', 'a');
    write(world, 0, 'note', N('b'), 'b');
    exchange(world, 0);
    pass(world, SYNC_LIMITS.tombstoneDays + 1);
    world.devices.push(device(newWorld(1), 0));
    world.last.push(null);
    write(world, 1, 'note', N('z'), 'z');
    expect(exchange(world, 1)).toMatchObject({ status: 'ok' });
    sameEverywhere(world);
    expect(Object.keys(stored(world.server))).toEqual(['note/b', 'note/z']);
  });

  it('サーバーを前の時点に戻したら、端末が、戻る前の中身を、送り直す', () => {
    const world = shared();
    const snapshot = world.server;
    write(world, 0, 'note', N('a', { title: 'new' }), 'a');
    write(world, 0, 'note', N('b'), 'b');
    write(world, 0, 'note', N('gone'), 'gone');
    settleAll(world);
    remove(world, 1, 'note', 'gone');
    settleAll(world);
    const before = stored(world.server);
    expect(before).toEqual({ 'note/a': N('a', { title: 'new' }), 'note/b': N('b') });

    restore(world, snapshot);
    expect(stored(world.server)).toEqual({ 'note/a': N('a') });
    expect(exchange(world, 1)).toMatchObject({ status: 'resync', why: 'epoch', restoredAt: snapshot.meta.seq });
    sameEverywhere(world);
    expect(stored(world.server)).toEqual(before);
    for (const index of [0, 1]) {
      expect(lost(world, index)).toEqual([]);
      expect(effects(world, index, 'notice')).toEqual([]);
    }
  });

  it('戻したあと、2台の写しが食い違っていたら、先に送り直した方が残り、あとの方は、退避に入る', () => {
    const world = shared();
    const snapshot = world.server;
    write(world, 0, 'note', N('a', { title: 'older' }), 'a');
    settleAll(world);
    write(world, 0, 'note', N('a', { title: 'newer' }), 'a');
    exchange(world, 0);
    restore(world, snapshot);
    // 古い写しを持つ端末1が、先に送り直す。
    exchange(world, 1);
    exchange(world, 1);
    exchange(world, 1);
    expect(stored(world.server)).toEqual({ 'note/a': N('a', { title: 'older' }) });
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/a': N('a', { title: 'older' }) });
    expect(lost(world, 0)).toEqual([
      { type: 'stash', kind: 'note', id: 'a', value: { title: 'newer' }, whole: false },
    ]);
    expect(effects(world, 0, 'notice')).toEqual([{ type: 'notice', kind: 'note', id: 'a', what: 'conflict' }]);
    expect(lost(world, 1)).toEqual([]);
  });

  it('戻した先で、消したはずのものが生きていたら、消したことも、送り直す', () => {
    const world = shared();
    write(world, 0, 'note', N('b'), 'b');
    settleAll(world);
    const snapshot = world.server;
    remove(world, 1, 'note', 'b');
    settleAll(world);
    restore(world, snapshot);
    expect(Object.keys(stored(world.server))).toEqual(['note/a', 'note/b']);
    sameEverywhere(world);
    expect(Object.keys(stored(world.server))).toEqual(['note/a']);
  });

  it('知らない世代の端末は、全部を、サーバーが知らないものとして、見比べる', () => {
    const world = shared();
    const snapshot = world.server;
    write(world, 0, 'note', N('a', { title: 'mine' }), 'a');
    write(world, 0, 'note', N('b'), 'b');
    exchange(world, 0);
    // 世代の記録が、つながっていない写し。
    world.server = { meta: { ...snapshot.meta, epoch: 'other', lineage: {} }, items: snapshot.items };
    expect(exchange(world, 0)).toMatchObject({ status: 'resync', why: 'epoch', restoredAt: 0 });
    settleAll(world);
    // 作ったものは、戻る。ぶつかった項目は、先にあった方が残り、手元の値は、退避に入る。
    expect(stored(world.server)).toEqual({ 'note/a': N('a'), 'note/b': N('b') });
    expect(alive(device(world, 0))).toEqual(stored(world.server));
    expect(lost(world, 0)).toEqual([
      { type: 'stash', kind: 'note', id: 'a', value: { title: 'mine' }, whole: false },
    ]);
  });
});

describe('取り込み直せるもの・合わせるもの・変えないもの', () => {
  it('取り込んだものは、あとで見た状態が残る。古い取り込みは、あとから届いても、置き換えず、退避もしない', () => {
    const world = newWorld(2);
    write(world, 0, 'sight', sight(80, 100), 'hu');
    write(world, 1, 'sight', sight(90, 200), 'hu');
    exchange(world, 0);
    exchange(world, 1);
    expect(stored(world.server)).toEqual({ 'sight/hu': sight(90, 200) });
    sameEverywhere(world);

    write(world, 1, 'sight', sight(95, 400), 'hu');
    exchange(world, 1);
    // 端末0は、400 の状態を見る前に、300 の状態を取り込んだ。
    write(world, 0, 'sight', sight(70, 300), 'hu');
    exchange(world, 0);
    expect(alive(device(world, 0))).toEqual({ 'sight/hu': sight(95, 400) });
    expect(lost(world, 0)).toEqual([]);
    expect(effects(world, 0, 'notice')).toEqual([]);
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'sight/hu': sight(95, 400) });

    // 新しい状態を見たあとで、古い状態を取り込んでも、同じ。送り続けない。
    write(world, 1, 'sight', sight(60, 350), 'hu');
    exchange(world, 1);
    expect(alive(device(world, 1))).toEqual({ 'sight/hu': sight(95, 400) });
    expect(item(world, 1, 'sight', 'hu')).toMatchObject({ dirty: [] });
    expect(lost(world, 1)).toEqual([]);
    expect(effects(world, 1, 'notice')).toEqual([]);
    const batch = device(world, 1).meta.batch;
    exchange(world, 1);
    expect(device(world, 1).meta.batch).toBe(batch);
  });

  it('手で入れた変更は、丸ごとを1つとして、先に届いた方が残る', () => {
    const world = newWorld(2);
    write(world, 0, 'sight', sight(80, 100), 'hu');
    settleAll(world);
    write(world, 0, 'sight', sight(85, 100, 'entered'), 'hu');
    write(world, 1, 'sight', sight(70, 100, 'entered'), 'hu');
    exchange(world, 0);
    exchange(world, 1);
    expect(alive(device(world, 1))).toEqual({ 'sight/hu': sight(85, 100, 'entered') });
    expect(lost(world, 1)).toEqual([
      { type: 'stash', kind: 'sight', id: 'hu', value: sight(70, 100, 'entered'), whole: true },
    ]);
    expect(effects(world, 1, 'notice')).toEqual([{ type: 'notice', kind: 'sight', id: 'hu', what: 'conflict' }]);
    sameEverywhere(world);
  });

  it('祈願は、2台の取り込みが、合わさる', () => {
    const world = newWorld(2);
    write(world, 0, 'tally', tally([1, 2]), 'p');
    write(world, 1, 'tally', tally([2, 3]), 'p');
    exchange(world, 0);
    exchange(world, 1);
    expect(stored(world.server)).toEqual({ 'tally/p': tally([1, 2, 3]) });
    expect(alive(device(world, 1))).toEqual({ 'tally/p': tally([1, 2, 3]) });
    sameEverywhere(world);
    // もう入っている分だけを送っても、何も変わらない。
    const seq = world.server.meta.seq;
    write(world, 0, 'tally', tally([1, 2]), 'p');
    sameEverywhere(world);
    expect(world.server.meta.seq).toBe(seq);
    expect(stored(world.server)).toEqual({ 'tally/p': tally([1, 2, 3]) });
    for (const index of [0, 1]) expect(effects(world, index, 'notice')).toEqual([]);
  });

  it('合わせられない祈願は、先に届いた方が残り、あとの方は、退避に入る', () => {
    const world = newWorld(2);
    write(world, 0, 'tally', tally([1, 2]), 'p');
    write(world, 1, 'tally', tally([9], 'someone-else'), 'p');
    exchange(world, 0);
    exchange(world, 1);
    expect(alive(device(world, 1))).toEqual({ 'tally/p': tally([1, 2]) });
    expect(lost(world, 1)).toEqual([
      { type: 'stash', kind: 'tally', id: 'p', value: tally([9], 'someone-else'), whole: true },
    ]);
    expect(effects(world, 1, 'notice')).toEqual([{ type: 'notice', kind: 'tally', id: 'p', what: 'conflict' }]);
    sameEverywhere(world);

    // 先に届いたものを見たうえで、合わせられないものに替えても、同じ（替えるなら、消してから、作り直す）。
    write(world, 0, 'tally', tally([7], 'another'), 'p');
    exchange(world, 0);
    expect(alive(device(world, 0))).toEqual({ 'tally/p': tally([1, 2]) });
    expect(lost(world, 0)).toEqual([
      { type: 'stash', kind: 'tally', id: 'p', value: tally([7], 'another'), whole: true },
    ]);
    expect(effects(world, 0, 'notice')).toEqual([{ type: 'notice', kind: 'tally', id: 'p', what: 'conflict' }]);
    remove(world, 0, 'tally', 'p');
    write(world, 0, 'tally', tally([7], 'another'), 'p');
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'tally/p': tally([7], 'another') });
  });

  it('変えない種類は、見たうえで変えた中身を断る。断られた1件は、本人が直すまで送らない', () => {
    const world = newWorld(2);
    write(world, 0, 'seal', { id: 's', text: 'x' }, 's');
    settleAll(world);
    const seq = world.server.meta.seq;
    write(world, 1, 'seal', { id: 's', text: 'y' }, 's');
    exchange(world, 1);
    expect(world.server.meta.seq).toBe(seq);
    expect(item(world, 1, 'seal', 's')).toMatchObject({ rejected: 'frozen', dirty: ['*'] });
    expect(effects(world, 1, 'notice')).toEqual([{ type: 'notice', kind: 'seal', id: 's', what: 'rejected' }]);
    const batch = device(world, 1).meta.batch;
    exchange(world, 1);
    expect(device(world, 1).meta.batch).toBe(batch);
    // 直したら、また送る（同じ中身なら、通る）。
    write(world, 1, 'seal', { id: 's', text: 'x' }, 's');
    expect(item(world, 1, 'seal', 's')).toMatchObject({ rejected: null });
    sameEverywhere(world);
    expect(world.server.meta.seq).toBe(seq);
  });
});

describe('見た時刻が、サーバーの時計より、先に進んでいるもの', () => {
  const ahead = (world: World, ms: number): number => world.now + OBSERVED_AHEAD_MS + ms;

  it('決めた幅を越えて先なら、断る（サーバーには、残らない）。時計を直して取り込み直すと、入る。幅の中なら、受ける', () => {
    const world = newWorld(2);
    const wrong = sight(80, ahead(world, 1));
    write(world, 0, 'sight', wrong, 'hu');
    expect(exchange(world, 0)).toMatchObject({ results: [{ outcome: 'invalid', why: 'clock' }] });
    expect(stored(world.server)).toEqual({});
    expect(item(world, 0, 'sight', 'hu')).toMatchObject({ value: wrong, dirty: ['*'], rejected: 'clock' });
    expect(effects(world, 0, 'notice')).toEqual([{ type: 'notice', kind: 'sight', id: 'hu', what: 'rejected' }]);

    write(world, 0, 'sight', sight(81, world.now), 'hu');
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'sight/hu': sight(81, world.now) });

    write(world, 1, 'sight', sight(82, ahead(world, 0)), 'hu');
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'sight/hu': sight(82, ahead(world, 0)) });
  });

  it('ほかの端末の、正しい時刻の取り込みを、止めない。断られた取り込みは、それが届いたら、譲る（退避も、知らせも、しない）', () => {
    const world = newWorld(2);
    write(world, 0, 'sight', sight(80, ahead(world, 1)), 'hu');
    exchange(world, 0);
    write(world, 1, 'sight', sight(90, world.now - 5000), 'hu');
    expect(exchange(world, 1)).toMatchObject({ results: [{ outcome: 'applied' }] });
    exchange(world, 0);
    expect(item(world, 0, 'sight', 'hu')).toMatchObject({ value: sight(90, world.now - 5000), dirty: [], rejected: null });
    expect(lost(world, 0)).toEqual([]);
    expect(effects(world, 0, 'notice')).toHaveLength(1);
    sameEverywhere(world);

    // 時計を直した端末の、あとの取り込みも、入る。
    write(world, 0, 'sight', sight(91, world.now), 'hu');
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'sight/hu': sight(91, world.now) });
  });

  it('まだ送っていない、先の時刻の取り込みは、送って、断られるまで、手元に残る', () => {
    const world = newWorld(2);
    const wrong = sight(80, ahead(world, 1));
    holdOutbox(world, 0);
    write(world, 0, 'sight', wrong, 'hu');
    write(world, 1, 'sight', sight(90, world.now), 'hu');
    exchange(world, 1);
    exchange(world, 0);
    expect(item(world, 0, 'sight', 'hu')).toMatchObject({ value: wrong, dirty: ['*'], rejected: null });
    expect(exchange(world, 0)).toMatchObject({ results: [{ outcome: 'invalid', why: 'clock' }] });
    expect(stored(world.server)['sight/hu']).toEqual(sight(90, world.now));
  });

  it('時刻のほかの訳で断られた取り込みは、古い取り込みが届いても、譲らない（本人が直すまで、手元に残る）', () => {
    const world = newWorld(2);
    const newer = sight(80, world.now);
    write(world, 0, 'sight', newer, 'hu');
    world.quota = { ...ROOMY, itemBytes: 10 };
    expect(exchange(world, 0)).toMatchObject({ results: [{ outcome: 'invalid', why: 'size' }] });
    world.quota = ROOMY;
    write(world, 1, 'sight', sight(90, world.now - 5000), 'hu');
    exchange(world, 1);
    exchange(world, 0);
    expect(item(world, 0, 'sight', 'hu')).toMatchObject({ value: newer, dirty: ['*'], rejected: 'size' });
    expect(stored(world.server)).toEqual({ 'sight/hu': sight(90, world.now - 5000) });
  });

  it('手で入れた値も、断る。そのあとで、ほかの端末の値が届いたら、退避に入れて、知らせる', () => {
    const world = newWorld(2);
    const wrong = sight(80, ahead(world, 1), 'entered');
    write(world, 0, 'sight', wrong, 'hu');
    expect(exchange(world, 0)).toMatchObject({ results: [{ outcome: 'invalid', why: 'clock' }] });
    write(world, 1, 'sight', sight(90, world.now), 'hu');
    exchange(world, 1);
    exchange(world, 0);
    expect(alive(device(world, 0))).toEqual({ 'sight/hu': sight(90, world.now) });
    expect(lost(world, 0)).toEqual([{ type: 'stash', kind: 'sight', id: 'hu', value: wrong, whole: true }]);
    sameEverywhere(world);
  });

  it('サーバーにある値の上の書き換えも・消したものの作り直しも、同じに断る。消すのは、時刻によらない', () => {
    const world = newWorld(1);
    write(world, 0, 'sight', sight(80, world.now), 'hu');
    settleAll(world);
    write(world, 0, 'sight', sight(81, ahead(world, 1)), 'hu');
    expect(exchange(world, 0)).toMatchObject({ results: [{ outcome: 'invalid', why: 'clock' }] });
    expect(stored(world.server)).toEqual({ 'sight/hu': sight(80, world.now) });
    remove(world, 0, 'sight', 'hu');
    expect(exchange(world, 0)).toMatchObject({ results: [{ outcome: 'applied' }] });
    write(world, 0, 'sight', sight(82, ahead(world, 1)), 'hu');
    expect(exchange(world, 0)).toMatchObject({ results: [{ outcome: 'invalid', why: 'clock' }] });
    expect(stored(world.server)).toEqual({});
  });
});

describe('合わせるものを、消してから、作り直したとき', () => {
  /** 全部の端末が [1, 2] を持っている所から、端末0が、消して、[7] で作り直した。ほかの端末は、まだ知らない。 */
  function remade(devices = 2): World {
    const world = newWorld(devices);
    write(world, 0, 'tally', tally([1, 2]), 'p');
    settleAll(world);
    remove(world, 0, 'tally', 'p');
    write(world, 0, 'tally', tally([7]), 'p');
    exchange(world, 0);
    exchange(world, 0);
    expect(stored(world.server)).toEqual({ 'tally/p': tally([7]) });
    return world;
  }
  const conflicted = (value: Tally) => ({
    lost: [{ type: 'stash', kind: 'tally', id: 'p', value, whole: true }],
    notices: [{ type: 'notice', kind: 'tally', id: 'p', what: 'conflict' }],
  });

  it('消したのをまだ受け取っていない端末が送ってきた中身は、合わさらない（消した分が、戻らない）。退避に入り、知らせが出る', () => {
    const world = remade();
    write(world, 1, 'tally', tally([1, 2, 3]), 'p');
    expect(exchange(world, 1)).toMatchObject({ results: [{ outcome: 'conflict', fieldSeq: {}, lost: ['*'] }] });
    expect(item(world, 1, 'tally', 'p')).toMatchObject({ value: tally([7]), dirty: [] });
    expect(lost(world, 1)).toEqual(conflicted(tally([1, 2, 3])).lost);
    expect(effects(world, 1, 'notice')).toEqual(conflicted(tally([1, 2, 3])).notices);
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'tally/p': tally([7]) });

    // 作り直したものを受け取ったあとなら、足せる。
    write(world, 1, 'tally', tally([7, 9]), 'p');
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'tally/p': tally([7, 9]) });
  });

  it('送る前に、作り直したものが届いたときも、手元で合わせない', () => {
    const world = remade();
    holdOutbox(world, 1);
    write(world, 1, 'tally', tally([1, 2, 3]), 'p');
    exchange(world, 1);
    expect(item(world, 1, 'tally', 'p')).toMatchObject({ value: tally([7]), dirty: [] });
    expect(lost(world, 1)).toEqual(conflicted(tally([1, 2, 3])).lost);
    sameEverywhere(world);
    expect(stored(world.server)['tally/p']).toEqual(tally([7]));
  });

  it('長く離れて、全部を受け取り直した端末でも、同じ', () => {
    const world = remade();
    write(world, 0, 'note', N('x'), 'x');
    exchange(world, 0);
    remove(world, 0, 'note', 'x');
    exchange(world, 0);
    write(world, 1, 'tally', tally([1, 2, 3]), 'p');
    pass(world, 91);
    expect(world.server.items.has('note/x')).toBe(false);
    expect(exchange(world, 1)).toMatchObject({ status: 'resync', why: 'purged' });
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'tally/p': tally([7]) });
    expect(lost(world, 1)).toEqual(conflicted(tally([1, 2, 3])).lost);
  });

  it('初めてつなぐ端末が、つなぐ前に持っていた中身も、合わさらない（消したことを、知らない）', () => {
    const world = remade();
    world.devices.push(newMemoryDevice('device-new'));
    write(world, 2, 'tally', tally([2, 5]), 'p');
    expect(exchange(world, 2)).toMatchObject({ results: [{ outcome: 'conflict' }] });
    expect(lost(world, 2)).toEqual(conflicted(tally([2, 5])).lost);
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'tally/p': tally([7]) });
  });

  it('足すものが無い中身なら、消したことを知らなくても、ぶつからない（知らせも、出ない）', () => {
    const world = remade(3);
    write(world, 0, 'tally', tally([7, 8]), 'p');
    exchange(world, 0);
    write(world, 1, 'tally', tally([7]), 'p');
    expect(exchange(world, 1)).toMatchObject({ results: [{ outcome: 'stale' }] });
    write(world, 2, 'tally', tally([7, 8]), 'p');
    expect(exchange(world, 2)).toMatchObject({ results: [{ outcome: 'applied' }] });
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'tally/p': tally([7, 8]) });
    for (const index of [1, 2]) {
      expect(lost(world, index)).toEqual([]);
      expect(effects(world, index, 'notice')).toEqual([]);
    }
  });

  it('消したのを見た端末どうしの取り込みは、作り直したあとも、合わさる', () => {
    const world = newWorld(2);
    write(world, 0, 'tally', tally([1, 2]), 'p');
    settleAll(world);
    remove(world, 0, 'tally', 'p');
    exchange(world, 0);
    exchange(world, 1);
    write(world, 0, 'tally', tally([7]), 'p');
    write(world, 1, 'tally', tally([5]), 'p');
    exchange(world, 0);
    exchange(world, 1);
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'tally/p': tally([5, 7]) });
    for (const index of [0, 1]) expect(effects(world, index, 'notice')).toEqual([]);
  });

  it('作り直した端末は、その行を受け取る前でも、続けて足せて、また消せる', () => {
    for (const next of ['add', 'remove'] as const) {
      const world = newWorld(2);
      write(world, 0, 'tally', tally([1, 2]), 'p');
      settleAll(world);
      remove(world, 0, 'tally', 'p');
      write(world, 0, 'tally', tally([7]), 'p');
      exchangeWithoutRows(world, 0);
      exchangeWithoutRows(world, 0);
      expect(item(world, 0, 'tally', 'p')).toMatchObject({ dirty: [], own: { '*': 3 }, seq: 1 });
      if (next === 'add') write(world, 0, 'tally', tally([7, 8]), 'p');
      else remove(world, 0, 'tally', 'p');
      expect(exchange(world, 0)).toMatchObject({ results: [{ outcome: 'applied' }] });
      sameEverywhere(world);
      expect(stored(world.server)).toEqual(next === 'add' ? { 'tally/p': tally([7, 8]) } : {});
      expect(effects(world, 0, 'notice')).toEqual([]);
      expect(lost(world, 0)).toEqual([]);
    }
  });

  it('作り直した端末が、消した印の行を受け取る前に作り直しても、消したのを知らない端末の中身は、合わさらない', () => {
    const world = newWorld(2);
    write(world, 0, 'tally', tally([1, 2]), 'p');
    settleAll(world);
    remove(world, 0, 'tally', 'p');
    write(world, 0, 'tally', tally([7]), 'p');
    exchangeWithoutRows(world, 0);
    exchangeWithoutRows(world, 0);
    write(world, 1, 'tally', tally([1, 2, 3]), 'p');
    expect(exchange(world, 1)).toMatchObject({ results: [{ outcome: 'conflict' }] });
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'tally/p': tally([7]) });
    expect(lost(world, 1)).toEqual(conflicted(tally([1, 2, 3])).lost);
  });

  it('作り直した端末が、その行を受け取る前に、ほかの端末の足した分が届いても、手元の続きと、合わさる', () => {
    const world = newWorld(2);
    write(world, 0, 'tally', tally([1, 2]), 'p');
    settleAll(world);
    remove(world, 0, 'tally', 'p');
    write(world, 0, 'tally', tally([7]), 'p');
    exchangeWithoutRows(world, 0);
    exchangeWithoutRows(world, 0);
    exchange(world, 1);
    write(world, 1, 'tally', tally([7, 9]), 'p');
    exchange(world, 1);
    holdOutbox(world, 0);
    write(world, 0, 'tally', tally([7, 8]), 'p');
    exchange(world, 0);
    expect(item(world, 0, 'tally', 'p')).toMatchObject({ value: tally([7, 8, 9]), dirty: ['*'] });
    expect(lost(world, 0)).toEqual([]);
    sameEverywhere(world);
    expect(stored(world.server)['tally/p']).toEqual(tally([7, 8, 9]));
  });

  it('作り直しの返事が届かなくても、送り直したあとで、続けて足せる', () => {
    const world = newWorld(2);
    write(world, 0, 'tally', tally([1, 2]), 'p');
    settleAll(world);
    remove(world, 0, 'tally', 'p');
    write(world, 0, 'tally', tally([7]), 'p');
    exchange(world, 0);
    exchange(world, 0, 'response');
    write(world, 0, 'tally', tally([7, 8]), 'p');
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'tally/p': tally([7, 8]) });
    expect(lost(world, 0)).toEqual([]);
    expect(effects(world, 0, 'notice')).toEqual([]);
  });

  it('もう1度、消して作り直したら、前の作り直ししか見ていない端末の中身も、合わさらない', () => {
    const world = remade();
    settleAll(world);
    write(world, 1, 'tally', tally([7, 8]), 'p');
    remove(world, 0, 'tally', 'p');
    write(world, 0, 'tally', tally([9]), 'p');
    exchange(world, 0);
    exchange(world, 0);
    expect(exchange(world, 1)).toMatchObject({ results: [{ outcome: 'conflict' }] });
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'tally/p': tally([9]) });
    expect(lost(world, 1)).toEqual(conflicted(tally([7, 8])).lost);
  });

  it('サーバーは、作り直した1件に、消した印の番号を持つ（合わせる種類だけ）。あとで足しても、残る', () => {
    const world = remade();
    const marks = (key: string) => world.server.items.get(key)?.fieldSeq;
    expect(marks('tally/p')).toEqual({ '-': 2, '*': 3 });
    write(world, 0, 'tally', tally([7, 8]), 'p');
    exchange(world, 0);
    expect(marks('tally/p')).toEqual({ '-': 2, '*': 4 });
    write(world, 0, 'sight', sight(80, 100), 'hu');
    exchange(world, 0);
    remove(world, 0, 'sight', 'hu');
    exchange(world, 0);
    write(world, 0, 'sight', sight(90, 200), 'hu');
    exchange(world, 0);
    expect(marks('sight/hu')).toEqual({ '*': 7 });
  });
});

describe('変えないものを、2台が、同じ ID で作ったとき', () => {
  it('先に届いた方が残り、あとの方は、退避に入る（断られた印は、付かない）', () => {
    const world = newWorld(2);
    write(world, 0, 'seal', { id: 's', text: 'x' }, 's');
    write(world, 1, 'seal', { id: 's', text: 'y' }, 's');
    exchange(world, 0);
    exchange(world, 1);
    expect(item(world, 1, 'seal', 's')).toMatchObject({ value: { id: 's', text: 'x' }, dirty: [], rejected: null });
    expect(lost(world, 1)).toEqual([
      { type: 'stash', kind: 'seal', id: 's', value: { id: 's', text: 'y' }, whole: true },
    ]);
    expect(effects(world, 1, 'notice')).toEqual([{ type: 'notice', kind: 'seal', id: 's', what: 'conflict' }]);
    sameEverywhere(world);
  });

  it('断られた1件が、あとから届いた行に負けたら、断られた印も、消える', () => {
    const world = newWorld(2);
    write(world, 0, 'range', { id: 'r', low: 0, high: 9 }, 'r');
    // 端末1は、形に合わないものを作って、断られる。
    write(world, 1, 'range', { id: 'r', low: 5, high: 1 }, 'r');
    exchange(world, 1);
    expect(item(world, 1, 'range', 'r')).toMatchObject({ rejected: 'shape' });
    exchange(world, 0);
    exchange(world, 1);
    expect(item(world, 1, 'range', 'r')).toMatchObject({ value: { id: 'r', low: 0, high: 9 }, dirty: [], rejected: null });
    sameEverywhere(world);
  });
});

describe('形と上限', () => {
  it('別々の項目の変更を合わせた1件が、形の確かめを通らなければ、あとから届いた方が、丸ごと負ける', () => {
    const world = newWorld(2);
    write(world, 0, 'range', { id: 'r', low: 0, high: 10 }, 'r');
    settleAll(world);
    write(world, 0, 'range', { id: 'r', low: 8, high: 10 }, 'r');
    write(world, 1, 'range', { id: 'r', low: 0, high: 5 }, 'r');
    exchange(world, 0);
    exchange(world, 1);
    expect(stored(world.server)).toEqual({ 'range/r': { id: 'r', low: 8, high: 10 } });
    expect(alive(device(world, 1))).toEqual(stored(world.server));
    expect(lost(world, 1)).toEqual([
      { type: 'stash', kind: 'range', id: 'r', value: { high: 5 }, whole: false },
    ]);
    expect(effects(world, 1, 'notice')).toEqual([{ type: 'notice', kind: 'range', id: 'r', what: 'conflict' }]);
    sameEverywhere(world);
  });

  it('見たうえで送った中身が、形に合わなければ、断る。端末は、本人が直すまで、送らない', () => {
    const world = newWorld(1);
    write(world, 0, 'range', { id: 'r', low: 5, high: 1 }, 'r');
    exchange(world, 0);
    expect(world.server.meta.seq).toBe(0);
    expect(item(world, 0, 'range', 'r')).toMatchObject({ rejected: 'shape', dirty: ['*'] });
    write(world, 0, 'range', { id: 'other', low: 0, high: 1 }, 'r');
    exchange(world, 0);
    expect(item(world, 0, 'range', 'r')).toMatchObject({ rejected: 'shape' });
    write(world, 0, 'range', { id: 'r', low: 0, high: 1 }, 'r');
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'range/r': { id: 'r', low: 0, high: 1 } });
  });

  it('知らない種類・一部だけの送り・大きすぎる1件は、断る', () => {
    const head = { base: 0, own: {} };
    const request = {
      device: 'd',
      batch: 1,
      changes: [
        { op: 'put', kind: 'ghost', id: 'x', ...head, whole: true, fields: { id: 'x' } },
        { op: 'delete', kind: 'constructor', id: 'x', ...head },
        { op: 'put', kind: 'seal', id: 's', ...head, whole: false, fields: { text: 'x' } },
        { op: 'put', kind: 'note', id: 'a', ...head, whole: false, fields: { title: 'x' } },
        { op: 'put', kind: 'note', id: 'big', ...head, whole: true, fields: N('big', { body: 'x'.repeat(500) }) },
        { op: 'put', kind: 'note', id: 'ok', ...head, whole: true, fields: N('ok') },
      ],
    } as const;
    const quota = { totalBytes: 10_000, itemBytes: 400 };
    const applied = applyBatch(TEST_KINDS, newServerMeta('e0'), new Map(), request, 0, quota);
    expect(applied.results.map((result) => (result.outcome === 'invalid' ? result.why : result.outcome))).toEqual([
      'kind',
      'kind',
      'partial',
      'gone',
      'size',
      'applied',
    ]);
    expect(applied.written.map((written) => written.id)).toEqual(['ok']);
  });

  it('保存量の上限を越えて大きくなる変更は、入らない。消す変更は通り、空いたら、入る', () => {
    // 1件は、中身（190 バイトほど）と、1件ごとの目安で、300 バイト弱。2件は、入らない。消した印と1件なら、入る。
    const world = newWorld(2, TEST_KINDS, { totalBytes: 420, itemBytes: 10_000 });
    write(world, 0, 'note', N('a', { body: 'x'.repeat(150) }), 'a');
    write(world, 0, 'note', N('b', { body: 'y'.repeat(150) }), 'b');
    expect(exchange(world, 0)).toMatchObject({ status: 'quota' });
    expect(Object.keys(stored(world.server))).toEqual(['note/a']);
    // 入らなかった1件には、印が付く（画面は、どれが入っていないかを言える）。断られた印とは、別。
    expect(item(world, 0, 'note', 'b')).toMatchObject({ dirty: ['*'], rejected: null, over: true });
    expect(item(world, 0, 'note', 'a')).toMatchObject({ dirty: [], over: false });
    expect(effects(world, 0, 'quota').length).toBe(1);
    // 端末には、残っている（消さない）。
    expect(Object.keys(alive(device(world, 0)))).toEqual(['note/a', 'note/b']);
    remove(world, 0, 'note', 'a');
    sameEverywhere(world);
    expect(Object.keys(stored(world.server))).toEqual(['note/b']);
    expect(item(world, 0, 'note', 'b')).toMatchObject({ dirty: [], over: false });
    // 生きている1件の中身と、1件ごとの目安（消した印の分も）。
    expect(world.server.meta.bytes).toBe(JSON.stringify(N('b', { body: 'y'.repeat(150) })).length + 2 * SYNC_LIMITS.rowBytes);
  });

  it('データの形の版が違う相手とは、やりとりしない', () => {
    const world = shared(1);
    write(world, 0, 'note', N('a', { title: 'A' }), 'a');
    const out = outgoing(TEST_KINDS, device(world, 0));
    const request = { ...out.request, format: out.request.format + 1 };
    const served = serve(TEST_KINDS, world.server, request, world.now, ROOMY);
    expect(served.response).toEqual({ status: 'reload' });
    expect(served.server).toBe(world.server);
    const after = incoming(TEST_KINDS, out.device, out.request, served.response);
    expect(after.effects.at(-1)).toEqual({ type: 'reload' });
    expect(after.meta).toEqual(out.device.meta);
  });

  it('送りは、数と大きさで区切る。受け取りは、大きさで区切り、続きを取りに行く', () => {
    const world = newWorld(2);
    for (let index = 0; index < 60; index++) {
      // 送る順は、ID の順。番号の桁をそろえて、小さいものが先に並ぶようにする。
      const name = `n${String(index).padStart(2, '0')}`;
      write(world, 0, 'note', N(name, { body: 'x'.repeat(index < 30 ? 10 : 3000) }), name);
    }
    const sizes: number[] = [];
    const unsent = (): boolean => [...device(world, 0).items.values()].some((entry) => entry.dirty.length > 0);
    for (let round = 0; round < 20 && unsent(); round++) {
      const out = outgoing(TEST_KINDS, device(world, 0));
      sizes.push(out.request.changes.length);
      expect(syncRequestSchema.safeParse(out.request).success).toBe(true);
      expect(JSON.stringify(out.request.changes).length).toBeLessThan(SYNC_LIMITS.pushBytes + 100);
      exchange(world, 0);
    }
    // 小さい 30 件は、数で区切る（25 件）。大きいもの（1つ 3 KB あまり）は、大きさで区切る（10 件ずつ）。
    expect(sizes).toEqual([SYNC_LIMITS.pushChanges, 15, 10, 10]);

    const pages: number[] = [];
    for (let round = 0; round < 20; round++) {
      const response = exchange(world, 1);
      if (response === null || response.status === 'reload' || response.status === 'resync') throw new Error('unexpected');
      pages.push(response.rows.length);
      expect(JSON.stringify(response.rows).length).toBeLessThan(SYNC_LIMITS.pullBytes + 4000);
      if (!response.more) break;
    }
    expect(pages.length).toBeGreaterThan(2);
    expect(pages.reduce((sum, size) => sum + size, 0)).toBe(60);
    sameEverywhere(world);
  });
});

describe('送ってから返事を受けるまでに、手元を変えたとき', () => {
  it('作って、送ってから直した分は、項目ごとに送る', () => {
    const world = newWorld(1);
    write(world, 0, 'note', N('a'), 'a');
    exchangeWhile(world, 0, () => write(world, 0, 'note', N('a', { title: 'later' }), 'a'));
    expect(stored(world.server)).toEqual({ 'note/a': N('a') });
    expect(item(world, 0, 'note', 'a')).toMatchObject({ dirty: ['title'], known: true });
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/a': N('a', { title: 'later' }) });
  });

  it('丸ごとを1つとして扱う種類でも、送ってから直した分は、残っていて、次に送る', () => {
    const world = newWorld(1);
    write(world, 0, 'sight', sight(80, 100), 'hu');
    settleAll(world);
    write(world, 0, 'sight', sight(85, 100, 'entered'), 'hu');
    exchangeWhile(world, 0, () => write(world, 0, 'sight', sight(86, 100, 'entered'), 'hu'));
    expect(stored(world.server)).toEqual({ 'sight/hu': sight(85, 100, 'entered') });
    expect(item(world, 0, 'sight', 'hu')).toMatchObject({ dirty: ['*'], value: sight(86, 100, 'entered') });
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'sight/hu': sight(86, 100, 'entered') });
    expect(effects(world, 0, 'notice')).toEqual([]);
  });

  it('断られる送りの返事を受ける前に、本人が直していたら、断られた印を付けずに、直したものを送る', () => {
    const world = newWorld(1);
    write(world, 0, 'range', { id: 'r', low: 5, high: 1 }, 'r');
    exchangeWhile(world, 0, () => write(world, 0, 'range', { id: 'r', low: 0, high: 1 }, 'r'));
    expect(item(world, 0, 'range', 'r')).toMatchObject({ rejected: null, dirty: ['*'] });
    expect(effects(world, 0, 'notice')).toEqual([]);
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'range/r': { id: 'r', low: 0, high: 1 } });
  });
});

describe('行が、あとから届くとき', () => {
  it('消したのをサーバーが受けたと知ったあとなら、消した印の行を受け取る前でも、戻せる', () => {
    const world = shared();
    remove(world, 0, 'note', 'a');
    exchangeWithoutRows(world, 0);
    expect(item(world, 0, 'note', 'a')).toMatchObject({ value: null, dirty: [], own: { '-': 2 } });
    write(world, 0, 'note', N('a', { title: 'back' }), 'a');
    exchange(world, 0);
    expect(stored(world.server)).toEqual({ 'note/a': N('a', { title: 'back' }) });
    expect(effects(world, 0, 'notice')).toEqual([]);
    sameEverywhere(world);
  });

  it('自分が入れた丸ごとの変更の上には、その行を受け取る前でも、続けて書ける', () => {
    const world = newWorld(2);
    write(world, 0, 'sight', sight(80, 100), 'hu');
    settleAll(world);
    write(world, 0, 'sight', sight(85, 100, 'entered'), 'hu');
    exchangeWithoutRows(world, 0);
    holdOutbox(world, 0);
    write(world, 0, 'sight', sight(86, 100, 'entered'), 'hu');
    // 自分が入れた行（85）が届く。手元の 86 は、それを見たうえの変更。
    exchange(world, 0);
    expect(alive(device(world, 0))['sight/hu']).toEqual(sight(86, 100, 'entered'));
    expect(lost(world, 0)).toEqual([]);
    sameEverywhere(world);
    expect(stored(world.server)['sight/hu']).toEqual(sight(86, 100, 'entered'));
    expect(effects(world, 0, 'notice')).toEqual([]);
  });

  it('別々の項目を、2回に分けて送っても、前に入れた項目の番号を、覚えている', () => {
    const world = shared();
    write(world, 0, 'note', N('a', { title: 'T' }), 'a');
    exchangeWithoutRows(world, 0);
    write(world, 0, 'note', N('a', { title: 'T', body: 'B' }), 'a');
    exchangeWithoutRows(world, 0);
    expect(item(world, 0, 'note', 'a')).toMatchObject({ seq: 1, own: { title: 2, body: 3 }, dirty: [] });
    // 1回目に入れた項目の上にも、続けて書ける。
    write(world, 0, 'note', N('a', { title: 'T2', body: 'B' }), 'a');
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/a': N('a', { title: 'T2', body: 'B' }) });
    expect(effects(world, 0, 'notice')).toEqual([]);
  });

  it('入れた項目の行を受け取る前に、サーバーが戻ったら、その項目を、送り直す', () => {
    const world = shared();
    const snapshot = world.server;
    write(world, 0, 'note', N('a', { title: 'mine' }), 'a');
    exchangeWithoutRows(world, 0);
    expect(item(world, 0, 'note', 'a')).toMatchObject({ seq: 1, own: { title: 2 }, dirty: [] });
    restore(world, snapshot);
    exchange(world, 0);
    expect(item(world, 0, 'note', 'a')).toMatchObject({ own: {}, dirty: ['title'] });
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/a': N('a', { title: 'mine' }) });
  });

  it('消されていたものを戻して、その行を受け取る前に、サーバーが戻ったら、丸ごとを、送り直す', () => {
    const world = shared();
    remove(world, 1, 'note', 'a');
    settleAll(world);
    // ここまで戻す。サーバーには、消した印だけがある。
    const snapshot = world.server;
    // 端末0が、ごみ箱から戻す。サーバーは受けたが、行は、まだ届かない。
    write(world, 0, 'note', N('a', { title: 'back' }), 'a');
    exchangeWithoutRows(world, 0);
    expect(item(world, 0, 'note', 'a')).toMatchObject({ seq: 2, own: { id: 3, title: 3, body: 3, tags: 3 }, dirty: [] });
    restore(world, snapshot);
    exchange(world, 0);
    // 項目ごとの送りでは、消した印の上に、1件を作れない（断られて、止まる）。丸ごとを送る。
    expect(item(world, 0, 'note', 'a')).toMatchObject({ seq: 2, own: {}, dirty: ['*'], known: true });
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/a': N('a', { title: 'back' }) });
    expect(effects(world, 0, 'notice')).toEqual([]);
  });

  it('同じ値にしたのなら、丸ごとを1つとして扱う種類でも、ぶつからない', () => {
    const world = newWorld(2);
    write(world, 0, 'sight', sight(80, 100), 'hu');
    settleAll(world);
    holdOutbox(world, 1);
    write(world, 1, 'sight', sight(85, 100, 'entered'), 'hu');
    write(world, 0, 'sight', sight(85, 100, 'entered'), 'hu');
    exchange(world, 0);
    exchange(world, 1);
    expect(item(world, 1, 'sight', 'hu')).toMatchObject({ dirty: [] });
    expect(lost(world, 1)).toEqual([]);
    expect(effects(world, 1, 'notice')).toEqual([]);
    sameEverywhere(world);
  });

  it('消そうとしているあいだに届いた行が、もう見たものなら、消すのを続ける', () => {
    const world = shared();
    write(world, 0, 'note', N('a', { title: 'x' }), 'a');
    exchangeWithoutRows(world, 0);
    holdOutbox(world, 0);
    remove(world, 0, 'note', 'a');
    exchange(world, 0);
    expect(item(world, 0, 'note', 'a')).toMatchObject({ value: null, dirty: ['-'] });
    expect(effects(world, 0, 'notice')).toEqual([]);
    sameEverywhere(world);
    expect(Object.keys(stored(world.server))).toEqual(['note/held']);
  });

  it('消してから作り直そうとしているあいだに届いた行が、もう見たものなら、そのまま、消すのを先に送る', () => {
    const world = newWorld(2);
    write(world, 0, 'tally', tally([1, 2]), 'p');
    exchangeWithoutRows(world, 0);
    holdOutbox(world, 0);
    remove(world, 0, 'tally', 'p');
    write(world, 0, 'tally', tally([6], 'another'), 'p');
    // 作り直したものを、送る前に、さらに直しても、消すのを先に送ることは、変わらない。
    write(world, 0, 'tally', tally([7], 'another'), 'p');
    expect(item(world, 0, 'tally', 'p')).toMatchObject({ dirty: ['-', '*'] });
    exchange(world, 0);
    expect(item(world, 0, 'tally', 'p')).toMatchObject({ dirty: ['-', '*'], value: tally([7], 'another') });
    expect(lost(world, 0)).toEqual([]);
    sameEverywhere(world);
    expect(stored(world.server)['tally/p']).toEqual(tally([7], 'another'));
    expect(effects(world, 0, 'notice')).toEqual([]);
  });

  it('消してから作り直そうとしているあいだに、ほかの端末が消していたら、作り直したものだけを送る', () => {
    const world = newWorld(2);
    write(world, 0, 'tally', tally([1, 2]), 'p');
    settleAll(world);
    remove(world, 1, 'tally', 'p');
    exchange(world, 1);
    holdOutbox(world, 0);
    remove(world, 0, 'tally', 'p');
    write(world, 0, 'tally', tally([7], 'another'), 'p');
    exchange(world, 0);
    expect(item(world, 0, 'tally', 'p')).toMatchObject({ dirty: ['*'], value: tally([7], 'another') });
    sameEverywhere(world);
    expect(stored(world.server)['tally/p']).toEqual(tally([7], 'another'));
    expect(effects(world, 0, 'notice')).toEqual([]);
    expect(effects(world, 0, 'trash').map((effect) => effect.why)).toEqual(['here']);
  });
});

describe('守りの重ね', () => {
  it('サーバーを戻したのに、世代を変えていなかったら、先の番号を持つ端末は、全部を見比べ直す', () => {
    const world = shared();
    const snapshot = world.server;
    write(world, 0, 'note', N('a', { title: 'new' }), 'a');
    write(world, 0, 'note', N('b'), 'b');
    settleAll(world);
    const before = stored(world.server);
    world.server = snapshot;
    expect(exchange(world, 0)).toMatchObject({ status: 'resync', why: 'epoch', restoredAt: snapshot.meta.seq });
    exchange(world, 0);
    exchange(world, 0);
    expect(stored(world.server)).toEqual(before);
  });

  it('上限を越えているあいだも、小さくする変更と、消す変更は、通る', () => {
    const world = newWorld(1);
    write(world, 0, 'note', N('a', { body: 'x'.repeat(150) }), 'a');
    write(world, 0, 'note', N('b', { body: 'y'.repeat(150) }), 'b');
    settleAll(world);
    // 上限が、いまの量より小さくなった（合計は 400 バイトほど）。
    world.quota = { totalBytes: 60, itemBytes: 10_000 };
    write(world, 0, 'note', N('a', { body: 'x' }), 'a');
    remove(world, 0, 'note', 'b');
    write(world, 0, 'note', N('c'), 'c');
    expect(exchange(world, 0)).toMatchObject({ status: 'quota' });
    expect(stored(world.server)).toEqual({ 'note/a': N('a', { body: 'x' }) });
    expect(item(world, 0, 'note', 'c')).toMatchObject({ dirty: ['*'] });
  });

  it('全部を受け取り直すのが、何回かに分かれても、まだ届いていないものを、消されたと取り違えない', () => {
    const world = newWorld(2);
    for (let index = 0; index < 40; index++) write(world, 0, 'note', N(`n${index}`, { body: 'x'.repeat(3000) }), `n${index}`);
    write(world, 0, 'note', N('old'), 'old');
    settleAll(world);
    remove(world, 0, 'note', 'old');
    exchange(world, 0);
    pass(world, SYNC_LIMITS.tombstoneDays);
    expect(exchange(world, 1)).toMatchObject({ status: 'resync', why: 'purged' });
    expect(exchange(world, 1)).toMatchObject({ status: 'ok', more: true });
    expect(device(world, 1).meta.full).toBe(true);
    sameEverywhere(world);
    expect(Object.keys(alive(device(world, 1))).length).toBe(40);
    expect(effects(world, 1, 'trash').map((effect) => effect.id)).toEqual(['old']);
  });

  it('消してから作り直そうとしていたものが、長く離れているあいだに消されていたら、作り直したものを、新しいものとして送る', () => {
    const world = newWorld(2);
    write(world, 0, 'tally', tally([1, 2]), 'p');
    settleAll(world);
    remove(world, 0, 'tally', 'p');
    exchange(world, 0);
    pass(world, SYNC_LIMITS.tombstoneDays);
    remove(world, 1, 'tally', 'p');
    write(world, 1, 'tally', tally([7], 'another'), 'p');
    expect(exchange(world, 1)).toMatchObject({ status: 'resync', why: 'purged' });
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'tally/p': tally([7], 'another') });
    expect(effects(world, 1, 'notice')).toEqual([]);
  });
});

describe('サーバーの答えの中身', () => {
  it('送り直しには、何も入れずに、いまの姿だけを返す', () => {
    const world = newWorld(1);
    write(world, 0, 'note', N('a'), 'a');
    expect(exchange(world, 0, 'response')).toBeNull();
    const before = world.server;
    expect(exchange(world, 0)).toMatchObject({
      status: 'ok',
      results: [{ kind: 'note', id: 'a', outcome: 'duplicate', held: true, item: { seq: 1, value: N('a') } }],
    });
    expect(world.server).toEqual(before);
  });

  it('一部の項目だけが入ったときは、入った項目の番号と、負けた項目を返す', () => {
    const world = shared();
    write(world, 0, 'note', N('a', { title: 'A' }), 'a');
    exchange(world, 0);
    write(world, 1, 'note', N('a', { title: 'B', body: 'B' }), 'a');
    expect(exchange(world, 1)).toMatchObject({
      results: [{ outcome: 'conflict', lost: ['title'], fieldSeq: { body: 3 }, item: { seq: 3, value: N('a', { title: 'A', body: 'B' }) } }],
    });
  });

  it('どの項目も負けたときは、何も入れずに、負けた項目を返す', () => {
    const world = shared();
    write(world, 0, 'note', N('a', { title: 'A' }), 'a');
    exchange(world, 0);
    write(world, 1, 'note', N('a', { title: 'B' }), 'a');
    expect(exchange(world, 1)).toMatchObject({ results: [{ outcome: 'conflict', lost: ['title'], fieldSeq: {}, item: { seq: 2 } }] });
    expect(world.server.meta.seq).toBe(2);
  });

  it('同じ値だった項目は、いまの番号を返す（端末は、行を受け取る前でも、送るものが無くなる）', () => {
    const world = shared();
    write(world, 0, 'note', N('a', { title: 'same' }), 'a');
    exchange(world, 0);
    write(world, 1, 'note', N('a', { title: 'same' }), 'a');
    exchangeWithoutRows(world, 1);
    expect(item(world, 1, 'note', 'a')).toMatchObject({ dirty: [], own: { title: 2 } });
    expect(world.server.meta.seq).toBe(2);
  });

  it('消した印は、中身も、項目ごとの番号も、持たない', () => {
    const world = shared(1);
    write(world, 0, 'note', N('a', { title: 'A' }), 'a');
    exchange(world, 0);
    remove(world, 0, 'note', 'a');
    exchange(world, 0);
    expect(world.server.items.get('note/a')).toEqual({ kind: 'note', id: 'a', seq: 3, value: null, deletedAt: world.now, fieldSeq: {} });
  });

  it('見たうえで直した項目が、ほかの項目と合わなければ、断る（負けには、しない）', () => {
    const world = newWorld(1);
    write(world, 0, 'range', { id: 'r', low: 0, high: 9 }, 'r');
    settleAll(world);
    write(world, 0, 'range', { id: 'r', low: 10, high: 9 }, 'r');
    expect(exchange(world, 0)).toMatchObject({ results: [{ outcome: 'invalid', why: 'shape' }] });
    expect(item(world, 0, 'range', 'r')).toMatchObject({ rejected: 'shape', dirty: ['low'] });
    expect(lost(world, 0)).toEqual([]);
    expect(stored(world.server)).toEqual({ 'range/r': { id: 'r', low: 0, high: 9 } });
  });

  it('丸ごとを1つとして扱う種類でも、いまある1件を、形に合わない中身では、置き換えない・合わせない', () => {
    const world = newWorld(1);
    write(world, 0, 'sight', sight(80, 100), 'hu');
    write(world, 0, 'tally', tally([1]), 'p');
    settleAll(world);
    write(world, 0, 'sight', { ...sight(85, 200), level: 'high' }, 'hu');
    write(world, 0, 'tally', { pool: 'p', owner: 'u', entries: ['x'] }, 'p');
    expect(exchange(world, 0)).toMatchObject({
      results: [
        { kind: 'sight', outcome: 'invalid', why: 'shape' },
        { kind: 'tally', outcome: 'invalid', why: 'shape' },
      ],
    });
    expect(stored(world.server)).toEqual({ 'sight/hu': sight(80, 100), 'tally/p': tally([1]) });
  });
});

describe('消してから作り直す・合わせる（端末の覚え）', () => {
  it('自分の ID を持つ種類は、消して、送る前に作り直すと、消したことは送らず、丸ごとの上書きを送る', () => {
    const world = shared(1);
    remove(world, 0, 'note', 'a');
    write(world, 0, 'note', N('a', { title: 'again' }), 'a');
    expect(item(world, 0, 'note', 'a')).toMatchObject({ dirty: ['*'] });
    exchange(world, 0);
    expect(world.server.meta.seq).toBe(2);
    expect(stored(world.server)).toEqual({ 'note/a': N('a', { title: 'again' }) });
  });

  it('祈願：手元の分が、サーバーの値に、もう入っていたら、送るものは無くなる', () => {
    const world = newWorld(2);
    write(world, 0, 'tally', tally([1, 2]), 'p');
    exchange(world, 0);
    write(world, 1, 'tally', tally([1]), 'p');
    expect(exchange(world, 1)).toMatchObject({ results: [{ outcome: 'stale' }] });
    expect(item(world, 1, 'tally', 'p')).toMatchObject({ value: tally([1, 2]), dirty: [] });
    expect(lost(world, 1)).toEqual([]);
  });

  it('消してから作り直そうとしているあいだに、知らない変更が届いたら、消すのを取りやめて、ふつうの決まりで見比べる', () => {
    const world = newWorld(2);
    write(world, 0, 'sight', sight(80, 100), 'hu');
    settleAll(world);
    holdOutbox(world, 0);
    remove(world, 0, 'sight', 'hu');
    write(world, 0, 'sight', sight(90, 300), 'hu');
    expect(item(world, 0, 'sight', 'hu')).toMatchObject({ dirty: ['-', '*'] });
    write(world, 1, 'sight', sight(85, 200), 'hu');
    exchange(world, 1);
    exchange(world, 0);
    // 手元の取り込みのほうが、あとで見た状態なので、手元の値が残る。消すのは、送らない。
    expect(item(world, 0, 'sight', 'hu')).toMatchObject({ dirty: ['*'], value: sight(90, 300) });
    const before = world.server.meta.seq;
    sameEverywhere(world);
    expect(stored(world.server)['sight/hu']).toEqual(sight(90, 300));
    expect(world.server.meta.seq).toBe(before + 1);
  });

  it('消してから作り直そうとしていたものは、サーバーを戻したあとも、消すのを先に送る', () => {
    const world = newWorld(1);
    write(world, 0, 'tally', tally([1]), 'p');
    settleAll(world);
    const snapshot = world.server;
    write(world, 0, 'tally', tally([1, 2]), 'p');
    settleAll(world);
    remove(world, 0, 'tally', 'p');
    write(world, 0, 'tally', tally([7], 'another'), 'p');
    restore(world, snapshot);
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'tally/p': tally([7], 'another') });
    expect(effects(world, 0, 'notice')).toEqual([]);
    expect(lost(world, 0)).toEqual([]);
  });
});

describe('何回も戻したサーバー', () => {
  it('2回戻したあとに戻ってきた、最初の世代の端末にも、同じだと言える番号を返す', () => {
    const world = shared();
    const first = world.server;
    write(world, 0, 'note', N('b'), 'b');
    exchange(world, 0);
    restore(world, first);
    for (let round = 0; round < 4; round++) exchange(world, 0);
    expect(stored(world.server)).toEqual({ 'note/a': N('a'), 'note/b': N('b') });
    const second = world.server;
    write(world, 0, 'note', N('c'), 'c');
    exchange(world, 0);
    restore(world, second);
    expect(world.server.meta.lineage).toEqual({ e0: first.meta.seq, e1: second.meta.seq });
    // 端末1は、最初の世代のまま。最初に戻した所までは、いまのサーバーと同じものを見ている。
    expect(exchange(world, 1)).toMatchObject({ status: 'resync', why: 'epoch', restoredAt: first.meta.seq });
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/a': N('a'), 'note/b': N('b'), 'note/c': N('c') });
    for (const index of [0, 1]) expect(lost(world, index)).toEqual([]);
  });
});

describe('断られた印', () => {
  it('断られた「消す」を、本人が戻したら、断られた印は消えて、また送る', () => {
    const kind = TEST_KINDS.note;
    const synced = { ...writeLocal(kind, undefined, 'note', 'a', N('a')), seq: 1, dirty: [], known: true };
    const removed = removeLocal(synced).item;
    if (removed === null) throw new Error('removed');
    const refused = settle(kind, removed, { op: 'delete', kind: 'note', id: 'a', base: 1, own: {} }, { kind: 'note', id: 'a', outcome: 'invalid', why: 'kind' }, 0).item;
    if (refused === null) throw new Error('refused');
    expect(refused).toMatchObject({ value: null, rejected: 'kind', dirty: ['-'] });
    expect(writeLocal(kind, refused, 'note', 'a', N('a'))).toMatchObject({ value: N('a'), rejected: null, dirty: ['*'] });
  });

  it('大きさで断られた項目が残っていれば、ほかの端末の直した項目が届いても、断られた印は残る', () => {
    const world = shared();
    write(world, 0, 'note', N('a', { body: 'x'.repeat(100) }), 'a');
    world.quota = { ...ROOMY, itemBytes: 100 };
    expect(exchange(world, 0)).toMatchObject({ results: [{ outcome: 'invalid', why: 'size' }] });
    world.quota = ROOMY;
    write(world, 1, 'note', N('a', { title: 'one' }), 'a');
    exchange(world, 1);
    exchange(world, 0);
    expect(item(world, 0, 'note', 'a')).toMatchObject({ value: N('a', { title: 'one', body: 'x'.repeat(100) }), dirty: ['body'], rejected: 'size' });
  });
});

describe('更新前の退避（ほかの端末の変更で、書き換わる前の値）', () => {
  const kept = (value: Record<string, unknown>, whole = false, kind = 'note', id = 'a') => ({ type: 'stash', kind, id, value, whole });

  it('ほかの端末が直した項目は、受け取った端末の退避に、前の値が残る（知らせは、出ない）。直した端末には、残らない', () => {
    const world = shared();
    write(world, 0, 'note', N('a', { title: 'broken', body: '' }), 'a');
    settleAll(world);
    expect(replaced(world, 1)).toEqual([kept({ title: 't', body: 'b' })]);
    expect(replaced(world, 0)).toEqual([]);
    for (const index of [0, 1]) {
      expect(lost(world, index)).toEqual([]);
      expect(effects(world, index, 'notice')).toEqual([]);
    }
  });

  it('自分の変更が、行として返ってきても、何も残らない', () => {
    const world = shared(1);
    write(world, 0, 'note', N('a', { title: 'A' }), 'a');
    write(world, 0, 'sight', sight(70, 100, 'entered'), 'hu');
    write(world, 0, 'tally', tally([1]), 'p');
    settleAll(world);
    write(world, 0, 'sight', sight(60, 200, 'entered'), 'hu');
    write(world, 0, 'tally', tally([1, 2]), 'p');
    settleAll(world);
    expect(effects(world, 0, 'stash')).toEqual([]);
  });

  it('手元で、別の項目を直している途中でも、書き換わった項目だけが、残る', () => {
    const world = shared();
    write(world, 0, 'note', N('a', { title: 'A' }), 'a');
    exchange(world, 0);
    write(world, 1, 'note', N('a', { tags: ['x'] }), 'a');
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/a': N('a', { title: 'A', tags: ['x'] }) });
    expect(replaced(world, 1)).toEqual([kept({ title: 't' })]);
    expect(replaced(world, 0)).toEqual([kept({ tags: [] })]);
    for (const index of [0, 1]) expect(lost(world, index)).toEqual([]);
  });

  it('同じ項目で負けたときは、負けた値と、ほかに書き換わった項目が、別々に残る', () => {
    const world = shared();
    write(world, 0, 'note', N('a', { title: 'A', body: 'B0' }), 'a');
    exchange(world, 0);
    write(world, 1, 'note', N('a', { title: 'B' }), 'a');
    exchange(world, 1);
    expect(lost(world, 1)).toEqual([kept({ title: 'B' })]);
    expect(replaced(world, 1)).toEqual([kept({ body: 'b' })]);
  });

  it('合わせた1件が、形に合わずに負けたときも、ほかに書き換わった項目は、残る（サーバーが気づいたとき）', () => {
    const world = newWorld(2);
    write(world, 0, 'range', { id: 'r', low: 0, high: 10 }, 'r');
    settleAll(world);
    write(world, 0, 'range', { id: 'r', low: 8, high: 10 }, 'r');
    write(world, 1, 'range', { id: 'r', low: 0, high: 5 }, 'r');
    exchange(world, 0);
    exchange(world, 1);
    expect(lost(world, 1)).toEqual([kept({ high: 5 }, false, 'range', 'r')]);
    expect(replaced(world, 1)).toEqual([kept({ low: 0 }, false, 'range', 'r')]);
    sameEverywhere(world);
  });

  it('合わせた1件が、形に合わずに負けたときも、ほかに書き換わった項目は、残る（端末が、受け取って気づいたとき）', () => {
    const world = newWorld(2);
    write(world, 0, 'range', { id: 'r', low: 0, high: 10 }, 'r');
    settleAll(world);
    write(world, 0, 'range', { id: 'r', low: 8, high: 10 }, 'r');
    exchange(world, 0);
    // 端末1は、受け取りを頼んだあと、答えが返る前に、手元で直す。
    const out = outgoing(world.kinds, device(world, 1));
    const served = serve(world.kinds, world.server, out.request, world.now, world.quota);
    const edited = edit(world.kinds, out.device, 'range', 'r', { id: 'r', low: 0, high: 5 });
    const after = incoming(world.kinds, edited, out.request, served.response);
    expect(alive(after)).toEqual({ 'range/r': { id: 'r', low: 8, high: 10 } });
    expect(after.items.get('range/r')).toMatchObject({ dirty: [] });
    expect(after.effects).toEqual([
      { type: 'stash', kind: 'range', id: 'r', value: { high: 5 }, whole: false, why: 'lost' },
      { type: 'notice', kind: 'range', id: 'r', what: 'conflict' },
      { type: 'stash', kind: 'range', id: 'r', value: { low: 0 }, whole: false, why: 'replaced' },
    ]);
  });

  it('取り込んだ値は、書き換わっても、残さない。手で入れた値は、残す', () => {
    const world = newWorld(2);
    write(world, 0, 'sight', sight(80, 100), 'hu');
    settleAll(world);
    write(world, 0, 'sight', sight(85, 200), 'hu');
    settleAll(world);
    write(world, 0, 'sight', sight(70, 300, 'entered'), 'hu');
    settleAll(world);
    expect(replaced(world, 1)).toEqual([]);
    write(world, 0, 'sight', sight(60, 400, 'entered'), 'hu');
    settleAll(world);
    expect(replaced(world, 1)).toEqual([kept(sight(70, 300, 'entered'), true, 'sight', 'hu')]);
    expect(lost(world, 1)).toEqual([]);
  });

  it('祈願：手元の分が、相手の値に入っていれば、残さない。入っていなければ（消して、作り直されていた）、残す', () => {
    const world = newWorld(2);
    write(world, 0, 'tally', tally([1]), 'p');
    settleAll(world);
    write(world, 0, 'tally', tally([1, 2]), 'p');
    settleAll(world);
    expect(replaced(world, 1)).toEqual([]);
    remove(world, 0, 'tally', 'p');
    write(world, 0, 'tally', tally([7], 'another'), 'p');
    exchange(world, 0);
    exchange(world, 0);
    exchange(world, 1);
    expect(alive(device(world, 1))).toEqual({ 'tally/p': tally([7], 'another') });
    expect(replaced(world, 1)).toEqual([kept(tally([1, 2]), true, 'tally', 'p')]);
  });

  it('祈願：同じ持ち主でも、手元の分が、相手の値に入っていなければ、残す', () => {
    const world = newWorld(2);
    write(world, 0, 'tally', tally([1, 2]), 'p');
    settleAll(world);
    remove(world, 0, 'tally', 'p');
    write(world, 0, 'tally', tally([3]), 'p');
    exchange(world, 0);
    exchange(world, 0);
    exchange(world, 1);
    expect(alive(device(world, 1))).toEqual({ 'tally/p': tally([3]) });
    expect(replaced(world, 1)).toEqual([kept(tally([1, 2]), true, 'tally', 'p')]);
    expect(lost(world, 1)).toEqual([]);
  });

  it('変えないものが、消して、別の中身で作り直されていたら、前の中身を、残す', () => {
    const world = newWorld(2);
    write(world, 0, 'seal', { id: 's', text: 'x' }, 's');
    settleAll(world);
    remove(world, 0, 'seal', 's');
    exchange(world, 0);
    write(world, 0, 'seal', { id: 's', text: 'y' }, 's');
    exchange(world, 0);
    exchange(world, 1);
    expect(alive(device(world, 1))).toEqual({ 'seal/s': { id: 's', text: 'y' } });
    expect(replaced(world, 1)).toEqual([kept({ id: 's', text: 'x' }, true, 'seal', 's')]);
  });
});

describe('サーバーから来た1件の、形の確かめ', () => {
  it('種類の形に合わない1件・知らない種類の1件・ID の合わない1件が返ってきたら、その答えは、使わない', () => {
    const world = shared();
    write(world, 0, 'note', N('a', { title: 'A' }), 'a');
    exchange(world, 0);
    const out = outgoing(world.kinds, device(world, 1));
    const served = serve(world.kinds, world.server, out.request, world.now, world.quota);
    if (served.response.status !== 'ok') throw new Error(served.response.status);
    const answer = served.response;
    expect(answer.rows).toHaveLength(1);
    const withRows = (rows: typeof answer.rows) => incoming(world.kinds, out.device, out.request, { ...answer, rows });
    const bad = [
      answer.rows.map((row) => ({ ...row, value: { id: 'a', title: 5 } })),
      answer.rows.map((row) => ({ ...row, value: N('other') })),
      [{ kind: 'ghost', id: 'g', seq: 2, value: { id: 'g' }, deletedAt: null, fieldSeq: {} }],
      // 合っている1件と一緒に来ても、使わない。
      [...answer.rows, { kind: 'note', id: 'b', seq: 3, value: { id: 'b' }, deletedAt: null, fieldSeq: {} }],
    ];
    for (const rows of bad) {
      const after = withRows(rows);
      expect(after.effects).toEqual([...out.device.effects, { type: 'unreadable' }]);
      expect(after.items).toEqual(out.device.items);
      expect(after.meta).toEqual(out.device.meta);
    }
    // 消した印は、中身を持たないので、通る。合っている1件も、通る。
    expect(withRows(answer.rows).effects.filter((effect) => effect.type === 'unreadable')).toEqual([]);
    const gone = withRows(answer.rows.map((row) => ({ ...row, value: null, deletedAt: 1, fieldSeq: {} })));
    expect(gone.effects.filter((effect) => effect.type === 'unreadable')).toEqual([]);
  });

  it('変更への答えに付いてきた1件も、確かめる。通らなければ、送りは、返事を待ったまま', () => {
    const world = shared();
    write(world, 0, 'note', N('a', { title: 'A' }), 'a');
    exchange(world, 0);
    write(world, 1, 'note', N('a', { title: 'B' }), 'a');
    const out = outgoing(world.kinds, device(world, 1));
    const served = serve(world.kinds, world.server, out.request, world.now, world.quota);
    if (served.response.status !== 'ok') throw new Error(served.response.status);
    const results = served.response.results.map((result) =>
      result.outcome === 'conflict' ? { ...result, item: { ...result.item, value: { id: 'a', title: 5 } } } : result,
    );
    expect(results[0]).toMatchObject({ outcome: 'conflict' });
    const after = incoming(world.kinds, out.device, out.request, { ...served.response, results, rows: [] });
    expect(after.effects.at(-1)).toEqual({ type: 'unreadable' });
    expect(after.meta.pending).toEqual(out.device.meta.pending);
    expect(after.items.get('note/a')).toMatchObject({ value: N('a', { title: 'B' }), dirty: ['title'] });
  });
});

describe('大きすぎる変更は、送らない（buildOutbox の barred）', () => {
  /** 作ったばかりの `note` の、本文のほかの分の大きさ（変更1つ）。本文は、半角だけなので、1字が、1バイト。 */
  const shell = (id: string): number => {
    const built = buildOutbox(TEST_KINDS, newDeviceMeta('d'), [writeLocal(TEST_KINDS.note, undefined, 'note', id, N(id, { body: '' }))]);
    return jsonSize(built.meta.pending?.changes[0] as unknown as Json);
  };
  /** 変更1つが、ちょうど `bytes` になる本文。 */
  const bodyFor = (id: string, bytes: number): string => 'x'.repeat(bytes - shell(id));

  it('変更1つが、上限（changeBytes）を越える1件は、送りに入れず、断られた印と、知らせにする。ほかの変更は、同じ送りで、送る', () => {
    const world = newWorld(1);
    write(world, 0, 'note', N('a'), 'a');
    write(world, 0, 'note', N('big', { body: bodyFor('big', SYNC_LIMITS.changeBytes + 1) }), 'big');
    write(world, 0, 'note', N('c'), 'c');
    const before = device(world, 0);
    const out = outgoing(TEST_KINDS, before);
    expect(out.request.changes.map((change) => change.id)).toEqual(['a', 'c']);
    expect(out.device.items.get('note/big')).toEqual({ ...before.items.get('note/big'), rejected: 'size' });
    expect(out.device.items.get('note/big')).toMatchObject({ dirty: ['*'], known: false });
    expect(out.device.effects).toEqual([{ type: 'notice', kind: 'note', id: 'big', what: 'rejected' }]);
    // ほかの1件は、変わらない。
    expect(out.device.items.get('note/a')).toBe(before.items.get('note/a'));

    // やりとりを続けても、その1件は、送らない。知らせも、足さない。端末には、残る。
    settleAll(world);
    expect(Object.keys(stored(world.server))).toEqual(['note/a', 'note/c']);
    expect(Object.keys(alive(device(world, 0))).sort()).toEqual(['note/a', 'note/big', 'note/c']);
    expect(effects(world, 0, 'notice')).toHaveLength(1);
    const again = outgoing(TEST_KINDS, device(world, 0));
    expect(again.request.changes).toEqual([]);
    expect(again.device.meta.pending).toBeNull();
    expect(again.device.effects).toBe(device(world, 0).effects);
  });

  it('ちょうど上限の変更は、送る（1つ越えたら、送らない）', () => {
    for (const [over, sent] of [
      [0, true],
      [1, false],
    ] as const) {
      const made = writeLocal(TEST_KINDS.note, undefined, 'note', 'big', N('big', { body: bodyFor('big', SYNC_LIMITS.changeBytes + over) }));
      const built = buildOutbox(TEST_KINDS, newDeviceMeta('d'), [made]);
      const changes = built.meta.pending?.changes ?? [];
      expect(changes.map((change) => jsonSize(change as unknown as Json))).toEqual(sent ? [SYNC_LIMITS.changeBytes] : []);
      expect(built.barred.map((step) => step.item)).toEqual(sent ? [] : [{ ...made, rejected: 'size' }]);
      // 送るものが無ければ、送りの番号も、進めない。
      expect(built.meta.batch).toBe(sent ? 1 : 0);
    }
  });

  it('本人が、小さく直すと、印が消えて、次の送りで送る。直しても、大きいままなら、また、印と知らせ', () => {
    const world = newWorld(1);
    const huge = bodyFor('big', SYNC_LIMITS.changeBytes + 1);
    write(world, 0, 'note', N('big', { body: huge }), 'big');
    exchange(world, 0);
    expect(item(world, 0, 'note', 'big')).toMatchObject({ rejected: 'size' });
    // 題だけを直す（まだ、サーバーに無い1件なので、丸ごと送る。大きいまま）。
    write(world, 0, 'note', N('big', { body: huge, title: 'again' }), 'big');
    expect(item(world, 0, 'note', 'big')).toMatchObject({ rejected: null });
    exchange(world, 0);
    expect(item(world, 0, 'note', 'big')).toMatchObject({ rejected: 'size' });
    expect(effects(world, 0, 'notice')).toHaveLength(2);
    expect(stored(world.server)).toEqual({});
    // 小さくすると、送られる。
    write(world, 0, 'note', N('big', { body: 'small' }), 'big');
    settleAll(world);
    expect(stored(world.server)).toEqual({ 'note/big': N('big', { body: 'small' }) });
    expect(item(world, 0, 'note', 'big')).toMatchObject({ rejected: null, dirty: [] });
    expect(effects(world, 0, 'notice')).toHaveLength(2);
  });

  it('サーバーにある1件の、1つの項目を、大きく書き換えたときも、送らない（送るのは、変えた項目だけなので、その項目の大きさで決まる）', () => {
    const world = newWorld(2);
    write(world, 0, 'note', N('a'), 'a');
    settleAll(world);
    write(world, 0, 'note', N('a', { body: 'y'.repeat(SYNC_LIMITS.changeBytes) }), 'a');
    write(world, 0, 'note', N('b'), 'b');
    exchange(world, 0);
    expect(item(world, 0, 'note', 'a')).toMatchObject({ rejected: 'size', dirty: ['body'], known: true });
    // サーバーと、ほかの端末は、前の中身のまま。後ろの1件は、届く。
    settleAll(world);
    expect(stored(world.server)).toEqual({ 'note/a': N('a'), 'note/b': N('b') });
    expect(alive(device(world, 1))).toEqual(stored(world.server));
    // 大きい1件を消すと、消す変更は、小さいので、送られる。
    remove(world, 0, 'note', 'a');
    settleAll(world);
    expect(stored(world.server)).toEqual({ 'note/b': N('b') });
    expect(alive(device(world, 1))).toEqual(stored(world.server));
  });

  it('返事を受けていない送りがあるあいだは、見ない（次に、送りを作るときに見る）', () => {
    const world = newWorld(1);
    holdOutbox(world, 0);
    write(world, 0, 'note', N('big', { body: bodyFor('big', SYNC_LIMITS.changeBytes + 1) }), 'big');
    const waiting = device(world, 0);
    const dirty = [...waiting.items.values()].filter((entry) => entry.dirty.length > 0);
    expect(buildOutbox(TEST_KINDS, waiting.meta, dirty)).toEqual({ meta: waiting.meta, drop: [], barred: [] });
    // 返事を受けたあとの送りで、見る。
    exchange(world, 0);
    exchange(world, 0);
    expect(item(world, 0, 'note', 'big')).toMatchObject({ rejected: 'size' });
  });
});

describe('送る順', () => {
  it('消す変更が先、次に種類の表の順、ID の順。入れ物が渡す順には、よらない', () => {
    const world = newWorld(1);
    write(world, 0, 'note', N('gone'), 'gone');
    write(world, 0, 'tally', { pool: 'old', owner: 'u', entries: [1] }, 'old');
    write(world, 0, 'sight', sight(80, 100), 'hu');
    settleAll(world);
    remove(world, 0, 'tally', 'old');
    remove(world, 0, 'note', 'gone');
    // 消してから、作り直す（消すのを、先に送る）。
    remove(world, 0, 'sight', 'hu');
    write(world, 0, 'sight', sight(10, 50), 'hu');
    write(world, 0, 'tally', tally([1]), 'p');
    write(world, 0, 'note', N('b'), 'b');
    write(world, 0, 'seal', { id: 's', text: 'x' }, 's');
    write(world, 0, 'note', N('a'), 'a');
    write(world, 0, 'range', { id: 'r', low: 0, high: 1 }, 'r');
    const dirty = [...device(world, 0).items.values()].filter((entry) => entry.dirty.length > 0);
    const expected = [
      ['delete', 'note', 'gone'],
      ['delete', 'sight', 'hu'],
      ['delete', 'tally', 'old'],
      ['put', 'note', 'a'],
      ['put', 'note', 'b'],
      ['put', 'range', 'r'],
      ['put', 'seal', 's'],
      ['put', 'tally', 'p'],
    ];
    const orders = [dirty, [...dirty].reverse(), [...dirty.slice(3), ...dirty.slice(0, 3)]];
    for (const order of orders) {
      const built = buildOutbox(TEST_KINDS, device(world, 0).meta, order);
      expect(built.meta.pending?.changes.map((change) => [change.op, change.kind, change.id])).toEqual(expected);
    }
  });

  it('上限に達していても、消す変更は、入らない変更の後ろで待たない（消せば、空きができる）', () => {
    const world = newWorld(2);
    write(world, 1, 'note', N('zz-big', { body: 'x'.repeat(3000) }), 'zz-big');
    settleAll(world);
    // これ以上は、ほとんど入らない上限にする。
    world.quota = { totalBytes: world.server.meta.bytes + 100, itemBytes: 10_000 };
    // 端末0が、入らない1件を、1回の送りより多く作る。そのあとで、大きい1件を受け取る。
    for (let index = 0; index < 30; index++) {
      const name = `a${String(index).padStart(2, '0')}`;
      write(world, 0, 'note', N(name, { body: 'y'.repeat(200) }), name);
    }
    expect(exchange(world, 0)).toMatchObject({ status: 'quota' });
    expect(alive(device(world, 0))).toHaveProperty(['note/zz-big']);
    expect(Object.keys(stored(world.server))).toEqual(['note/zz-big']);

    remove(world, 0, 'note', 'zz-big');
    for (let round = 0; round < 4; round++) exchange(world, 0);
    // 消す変更が、入っている。空いた分だけ、待っていた1件も、入る。
    expect(world.server.items.get('note/zz-big')).toMatchObject({ value: null });
    const kept = Object.keys(stored(world.server));
    expect(kept.length).toBeGreaterThan(5);
    expect(kept.length).toBeLessThan(30);
    expect(kept).toContain('note/a00');
  });
});

describe('返事が届かなかった「作る」が、消されて、消した印も掃除されたとき', () => {
  // サーバーは受けたが、返事が届かない。そのあいだに、ほかの端末が受け取って消し、決めた日数が過ぎる。
  function createdThenPurged(world: World): void {
    write(world, 0, 'note', N('x'), 'x');
    expect(exchange(world, 0, 'response')).toBeNull();
    exchange(world, 1);
    remove(world, 1, 'note', 'x');
    exchange(world, 1);
    pass(world, SYNC_LIMITS.tombstoneDays);
    expect(world.server.items.has('note/x')).toBe(false);
  }
  const trashed = [{ type: 'trash', kind: 'note', id: 'x', value: N('x'), why: 'gone' }];
  const told = [{ type: 'notice', kind: 'note', id: 'x', what: 'gone' }];

  it('初めてのやりとりだった端末：送り直しへの答えで、前はサーバーにあったと知り、作り直さない（ごみ箱に入れて、知らせる）', () => {
    const world = newWorld(2);
    createdThenPurged(world);
    expect(exchange(world, 0)).toMatchObject({ status: 'ok', results: [{ outcome: 'duplicate', held: true, item: null }] });
    expect(item(world, 0, 'note', 'x')).toBeUndefined();
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({});
    expect(effects(world, 0, 'trash')).toEqual(trashed);
    expect(effects(world, 0, 'notice')).toEqual(told);
  });

  it('前にやりとりしていた端末：全部を受け取り直す前に、前はサーバーにあったと知り、作り直さない', () => {
    const world = shared();
    createdThenPurged(world);
    expect(exchange(world, 0)).toMatchObject({ status: 'resync', why: 'purged', held: [true] });
    expect(item(world, 0, 'note', 'x')).toMatchObject({ known: true, dirty: ['*'] });
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/a': N('a') });
    expect(effects(world, 0, 'trash')).toEqual(trashed);
    expect(effects(world, 0, 'notice')).toEqual(told);
  });

  it('サーバーを、そのあとの時点に戻したときも、作り直さない', () => {
    const world = shared();
    createdThenPurged(world);
    restore(world, world.server);
    expect(exchange(world, 0)).toMatchObject({ status: 'resync', why: 'epoch', held: [true] });
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/a': N('a') });
    expect(effects(world, 0, 'trash')).toEqual(trashed);
    expect(effects(world, 0, 'notice')).toEqual(told);
  });

  it('上限で入らなかった「作る」は、長く離れたあとでも、新しいものとして、送る', () => {
    const world = shared();
    world.quota = { totalBytes: world.server.meta.bytes + 50, itemBytes: 10_000 };
    write(world, 0, 'note', N('x'), 'x');
    expect(exchange(world, 0, 'response')).toBeNull();
    expect(world.server.items.has('note/x')).toBe(false);
    // そのあいだに、ほかの端末が、別の1件を消して、消した印が掃除される。
    remove(world, 1, 'note', 'a');
    exchange(world, 1);
    pass(world, SYNC_LIMITS.tombstoneDays);
    world.quota = ROOMY;
    expect(exchange(world, 0)).toMatchObject({ status: 'resync', why: 'purged', held: [false] });
    expect(item(world, 0, 'note', 'x')).toMatchObject({ known: false, dirty: ['*'] });
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/x': N('x') });
    expect(effects(world, 0, 'notice')).toEqual([]);
  });

  it('手元で消してから送り直したら、消すのは、そのまま入る（自分が作ったものを、知らない変更とは見ない）', () => {
    const world = newWorld(1);
    write(world, 0, 'note', N('x'), 'x');
    expect(exchange(world, 0, 'response')).toBeNull();
    remove(world, 0, 'note', 'x');
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({});
    expect(world.server.items.get('note/x')).toMatchObject({ value: null });
    expect(effects(world, 0, 'notice')).toEqual([]);
  });

  it('手元で消してから、全部を受け取り直すことになったら、消すのを取りやめて、知らせる（中身は、失わない）', () => {
    const world = shared();
    write(world, 0, 'note', N('x'), 'x');
    expect(exchange(world, 0, 'response')).toBeNull();
    remove(world, 0, 'note', 'x');
    // そのあいだに、ほかの端末が、別の1件を消して、消した印が掃除される。
    exchange(world, 1);
    remove(world, 1, 'note', 'a');
    exchange(world, 1);
    pass(world, SYNC_LIMITS.tombstoneDays);
    expect(exchange(world, 0)).toMatchObject({ status: 'resync', why: 'purged', held: [true] });
    sameEverywhere(world);
    // 受け取り直しでは、自分が入れた番号が分からないので、見ていない変更として扱う（消さない側に、倒す）。
    expect(stored(world.server)).toEqual({ 'note/x': N('x') });
    expect(effects(world, 0, 'notice')).toEqual([{ type: 'notice', kind: 'note', id: 'x', what: 'kept' }]);
  });

  it('手元で直してから送り直したら、直した値が、そのまま入る（自分が作ったものを、知らない変更とは見ない）', () => {
    const world = newWorld(1);
    write(world, 0, 'note', N('x'), 'x');
    expect(exchange(world, 0, 'response')).toBeNull();
    write(world, 0, 'note', N('x', { title: 'mine' }), 'x');
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/x': N('x', { title: 'mine' }) });
    expect(effects(world, 0, 'stash')).toEqual([]);
    expect(effects(world, 0, 'notice')).toEqual([]);
  });

  it('手元で直してから、全部を受け取り直すことになったら、直した値を退避に入れて、知らせる（サーバーには、前に送った値が残る）', () => {
    const world = shared();
    write(world, 0, 'note', N('x'), 'x');
    expect(exchange(world, 0, 'response')).toBeNull();
    write(world, 0, 'note', N('x', { title: 'mine' }), 'x');
    // そのあいだに、ほかの端末が、別の1件を消して、消した印が掃除される。
    exchange(world, 1);
    remove(world, 1, 'note', 'a');
    exchange(world, 1);
    pass(world, SYNC_LIMITS.tombstoneDays);
    expect(exchange(world, 0)).toMatchObject({ status: 'resync', why: 'purged', held: [true] });
    sameEverywhere(world);
    // 受け取り直しでは、自分が入れた番号が分からないので、見ていない変更として扱う（直した項目は、負ける。値は、退避に残る）。
    expect(stored(world.server)).toEqual({ 'note/x': N('x') });
    expect(effects(world, 0, 'stash')).toEqual([{ type: 'stash', kind: 'note', id: 'x', value: { title: 'mine' }, whole: false, why: 'lost' }]);
    expect(effects(world, 0, 'notice')).toEqual([{ type: 'notice', kind: 'note', id: 'x', what: 'conflict' }]);
  });
});

describe('全部を受け取り直している途中で、消した印が掃除されたとき', () => {
  it('最初から、受け取り直す（途中で受け取った1件が、そのあとで消されて、印も掃除されていても、手元に残さない）', () => {
    const world = shared();
    write(world, 0, 'note', N('b'), 'b');
    write(world, 0, 'note', N('c'), 'c');
    settleAll(world);
    // 端末1が離れているあいだに、c が消されて、印が掃除される。
    remove(world, 0, 'note', 'c');
    exchange(world, 0);
    pass(world, SYNC_LIMITS.tombstoneDays);
    // 端末1は、全部を受け取り直す。1回に1件ずつしか届かないことにして、a を受け取った所で、また離れる。
    world.pullBytes = 150;
    expect(exchange(world, 1)).toMatchObject({ status: 'resync', why: 'purged' });
    expect(exchange(world, 1)).toMatchObject({ status: 'ok', more: true, rows: [{ id: 'a' }] });
    expect(device(world, 1).meta).toMatchObject({ full: true, cursor: 1, pass: 1 });
    // そのあいだに、a も消されて、印が掃除される。
    remove(world, 0, 'note', 'a');
    exchange(world, 0);
    pass(world, SYNC_LIMITS.tombstoneDays);
    // 続きには、a の消した印が、もう無い。掃除が進んだことに気づいて、最初からやり直す。
    expect(exchange(world, 1)).toMatchObject({ status: 'ok', rows: [{ id: 'b' }] });
    expect(device(world, 1).meta).toMatchObject({ full: true, cursor: 0, pass: 2, purged: world.server.meta.purged });
    world.pullBytes = undefined;
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/b': N('b') });
    expect(effects(world, 1, 'trash')).toEqual([
      { type: 'trash', kind: 'note', id: 'a', value: N('a'), why: 'elsewhere' },
      { type: 'trash', kind: 'note', id: 'c', value: N('c'), why: 'elsewhere' },
    ]);
  });

  it('掃除が進んでいなければ、そのまま続ける', () => {
    const world = shared();
    write(world, 0, 'note', N('b'), 'b');
    write(world, 0, 'note', N('c'), 'c');
    settleAll(world);
    remove(world, 0, 'note', 'c');
    exchange(world, 0);
    pass(world, SYNC_LIMITS.tombstoneDays);
    world.pullBytes = 150;
    exchange(world, 1);
    exchange(world, 1);
    // 続きを受け取るあいだに、ほかの端末が書いても、やり直さない。
    write(world, 0, 'note', N('d'), 'd');
    exchange(world, 0);
    exchange(world, 1);
    expect(device(world, 1).meta).toMatchObject({ pass: 1 });
    world.pullBytes = undefined;
    sameEverywhere(world);
    expect(device(world, 1).meta).toMatchObject({ full: false, pass: 1 });
    expect(Object.keys(stored(world.server))).toEqual(['note/a', 'note/b', 'note/d']);
  });

  it('受け取り直しの途中でなければ、やり直さない（ふつうは、サーバーが、見比べ直すように言うので、起きない）', () => {
    const meta = { ...newDeviceMeta('d'), epoch: 'e0', cursor: 5 };
    const response: SyncResponse = { status: 'ok', epoch: 'e0', purged: 9, cursor: 12, more: false, results: [], rows: [] };
    const got = applyResponse(TEST_KINDS, meta, new Map(), requestOf(meta), response);
    expect(got.meta).toEqual({ ...meta, cursor: 12, purged: 9 });
  });

  it('もう受け取った番号までの印が掃除されたのなら、そのまま続ける', () => {
    const world = shared();
    write(world, 0, 'note', N('b'), 'b');
    write(world, 0, 'note', N('c'), 'c');
    settleAll(world);
    remove(world, 0, 'note', 'a');
    exchange(world, 0);
    pass(world, 50);
    remove(world, 0, 'note', 'b');
    write(world, 0, 'note', N('d'), 'd');
    exchange(world, 0);
    pass(world, SYNC_LIMITS.tombstoneDays - 50);
    // a の印だけが、掃除されている。端末1は、全部を受け取り直す（c → b の消した印 → d の順に、1件ずつ）。
    world.pullBytes = 150;
    expect(exchange(world, 1)).toMatchObject({ status: 'resync', why: 'purged' });
    exchange(world, 1);
    expect(exchange(world, 1)).toMatchObject({ more: true, rows: [{ id: 'b', value: null }] });
    const before = device(world, 1).meta;
    expect(before).toMatchObject({ full: true, pass: 1 });
    // b の印も、掃除される。端末1は、その印を、もう受け取っている。
    pass(world, 50);
    expect(world.server.meta.purged).toBeGreaterThan(before.purged);
    expect(world.server.meta.purged).toBe(before.cursor);
    expect(exchange(world, 1)).toMatchObject({ more: false, rows: [{ id: 'd' }] });
    world.pullBytes = undefined;
    expect(device(world, 1).meta).toMatchObject({ full: false, pass: 1 });
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/c': N('c'), 'note/d': N('d') });
  });
});

describe('消した印があって断られた「作る」の、返事が届かなかったとき', () => {
  it('印が掃除されたあとで送り直しても、作り直さない（サーバーは、印も「あった」と覚えている）', () => {
    const world = newWorld(2);
    write(world, 0, 'note', N('a'), 'a');
    exchange(world, 0);
    remove(world, 0, 'note', 'a');
    exchange(world, 0);
    // 端末1は、まだ、何も受け取っていない。同じ名前で作って送る。サーバーは、消されたのを見ていない変更として断るが、返事が届かない。
    write(world, 1, 'note', N('a', { title: 'mine' }), 'a');
    exchange(world, 1, 'response');
    expect(world.answered?.response).toMatchObject({ status: 'ok', results: [{ outcome: 'gone' }] });
    pass(world, SYNC_LIMITS.tombstoneDays);
    expect(stored(world.server)).toEqual({});
    expect(world.server.items.size).toBe(0);
    // 送り直す。サーバーには、もう、印も無い。
    expect(exchange(world, 1)).toMatchObject({ status: 'ok', results: [{ outcome: 'duplicate', held: true, item: null }] });
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({});
    expect(effects(world, 1, 'trash')).toEqual([{ type: 'trash', kind: 'note', id: 'a', value: N('a', { title: 'mine' }), why: 'gone' }]);
    expect(effects(world, 1, 'notice')).toEqual([{ type: 'notice', kind: 'note', id: 'a', what: 'gone' }]);
  });
});

describe('返事が届かなかった「消す」', () => {
  it('そのあいだに、ほかの端末が戻して、また消していても、ごみ箱から戻せば、戻る（消えているのを見たうえの、本人の操作）', () => {
    const world = shared(3);
    remove(world, 0, 'note', 'a');
    expect(exchange(world, 0, 'response')).toBeNull();
    // 端末1が、消えたのを受け取って、ごみ箱から戻す。端末2が、それを受け取って、また消す。
    exchange(world, 1);
    write(world, 1, 'note', N('a', { title: 'back' }), 'a');
    exchange(world, 1);
    exchange(world, 2);
    remove(world, 2, 'note', 'a');
    exchange(world, 2);
    // 端末0の送り直しには、いまの姿（端末2の消した印）が返る。手元でも消えているので、何も起きない。
    expect(exchange(world, 0)).toMatchObject({ results: [{ outcome: 'duplicate', item: { value: null } }] });
    expect(item(world, 0, 'note', 'a')).toMatchObject({ value: null, dirty: [] });
    expect(effects(world, 0, 'notice')).toEqual([]);
    // 消えているのを見ている端末が、ごみ箱から戻すのは、知ったうえの変更（どの端末の消しかは、問わない）。
    write(world, 0, 'note', N('a'), 'a');
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/a': N('a') });
  });

  it('そのあいだに、ほかの端末が戻していたら、送り直しでは、消さない（消すのを取りやめて、知らせる）', () => {
    const world = shared();
    remove(world, 0, 'note', 'a');
    expect(exchange(world, 0, 'response')).toBeNull();
    exchange(world, 1);
    write(world, 1, 'note', N('a', { title: 'back' }), 'a');
    exchange(world, 1);
    exchange(world, 0);
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/a': N('a', { title: 'back' }) });
    expect(effects(world, 0, 'notice')).toEqual([{ type: 'notice', kind: 'note', id: 'a', what: 'kept' }]);
  });
});

describe('端末の保存の名前', () => {
  it('端末の保存が持ち、要求に載せる（送りの番号と、同じ台帳にある）。サーバーは、送りの覚えを、その名前で引く', () => {
    const world = newWorld(2);
    expect(device(world, 0).meta.device).toBe('device-0');
    write(world, 1, 'note', N('a'), 'a');
    const out = outgoing(world.kinds, device(world, 1));
    expect(out.request).toMatchObject({ device: 'device-1', batch: 1 });
    expect(out.device.meta).toMatchObject({ device: 'device-1', batch: 1 });
    exchange(world, 1);
    exchange(world, 0);
    // 送っていない端末の覚えは、作らない。
    expect(world.server.meta.batches).toEqual({ 'device-1': { batch: 1, held: [true], at: world.now, mark: expect.any(Number) } });
  });

  it('ほかの名前で作った要求への答えは、使わない', () => {
    const meta = { ...newDeviceMeta('d'), epoch: 'e0', cursor: 5 };
    const response: SyncResponse = { status: 'ok', epoch: 'e0', purged: 0, cursor: 12, more: false, results: [], rows: [] };
    expect(applyResponse(TEST_KINDS, meta, new Map(), { ...requestOf(meta), device: 'other' }, response).meta).toBe(meta);
    expect(applyResponse(TEST_KINDS, meta, new Map(), requestOf(meta), response).meta).toMatchObject({ cursor: 12 });
  });

  it('形は、英数字で始まり、英数字と - _ の、64 字まで。無い・合わないものは、断る', () => {
    const asking = (device: unknown): unknown => ({ format: DATA_FORMAT_VERSION, device, epoch: null, cursor: 0, full: false, batch: 0, changes: [] });
    for (const name of ['d', 'device-0', 'A_b-9', '0b5c4f0e-3f0a-4a52-9d6c-0d3b6a1f2c11', 'constructor', 'x'.repeat(64)]) {
      expect(readRequest(asking(name))).not.toBeNull();
    }
    for (const name of ['', 'x'.repeat(65), 'a b', 'a/b', '__proto__', '-a', 'é', 7, null, ['d']]) {
      expect(readRequest(asking(name))).toBeNull();
    }
    expect(readRequest({ format: DATA_FORMAT_VERSION, epoch: null, cursor: 0, full: false, batch: 0, changes: [] })).toBeNull();
  });

  it('親から受け継いだ名前と同じ名前でも、覚えは、その名前のものだけを引く', () => {
    const put: Change = { op: 'put', kind: 'note', id: 'a', base: 0, own: {}, whole: true, fields: N('a') };
    const request = { device: 'constructor', batch: 1, changes: [put] };
    const first = applyBatch(TEST_KINDS, newServerMeta('e0'), new Map(), request, 0, ROOMY);
    expect(first.results).toMatchObject([{ outcome: 'applied' }]);
    expect(Object.keys(first.meta.batches)).toEqual(['constructor']);
    const again = applyBatch(TEST_KINDS, first.meta, new Map(first.written.map((item) => ['note/a', item])), request, 0, ROOMY);
    expect(again.results).toMatchObject([{ outcome: 'duplicate', held: true }]);
  });
});

describe('覚えておく、端末の保存の名前の数', () => {
  const put = (id: string): Change => ({ op: 'put', kind: 'note', id, base: 0, own: {}, whole: true, fields: N(id) });
  /** サーバーの、台帳と1件。`send` は、その名前で、送りを1つ入れる。 */
  function server() {
    const items = new Map<string, ServerItem>();
    const held = { meta: newServerMeta('e0') };
    const send = (device: string, now: number, batch = 1) => {
      const applied = applyBatch(TEST_KINDS, held.meta, items, { device, batch, changes: [put(`${device}-${batch}`)] }, now, ROOMY);
      for (const item of applied.written) items.set(`${item.kind}/${item.id}`, item);
      held.meta = applied.meta;
      return applied.results;
    };
    return { held, send, names: () => Object.keys(held.meta.batches).sort() };
  }
  const name = (n: number): string => `d${String(n).padStart(2, '0')}`;
  const all = Array.from({ length: SYNC_LIMITS.receipts }, (_, n) => name(n));

  it('決めた数までは、全部を覚える。越えたら、いちばん前に受けたものから、忘れる', () => {
    expect(SYNC_LIMITS.receipts).toBe(32);
    const { held, send, names } = server();
    for (const [n, device] of all.entries()) send(device, n);
    expect(names()).toEqual(all);
    // いちばん前に受けた d00 が、もう一度送る（いちばん前では、なくなる）。数は、増えない。
    send('d00', 100, 2);
    send('d05', 100, 2);
    expect(names()).toEqual(all);
    // 新しい名前が来ると、いちばん前に受けた d01 を忘れる。
    send('new', 101);
    expect(names()).toEqual([...all.filter((device) => device !== 'd01'), 'new'].sort());
    expect(held.meta.batches).toMatchObject({ d00: { batch: 2, at: 100 }, d05: { batch: 2, at: 100 }, d02: { batch: 1, at: 2 }, new: { batch: 1, at: 101 } });
    // 覚えている名前の送り直しは、入れない。忘れた名前の送り直しは、送り直しとは分からないので、新しい送りとして扱う。
    expect(send('d02', 102)).toMatchObject([{ outcome: 'duplicate', held: true }]);
    expect(send('d01', 103)).not.toMatchObject([{ outcome: 'duplicate' }]);
    expect(names()).toEqual([...all.filter((device) => device !== 'd02'), 'new'].sort());
  });

  it('同じ時刻に受けたものは、名前の順で、後ろから忘れる。いま送ってきた名前は、忘れない', () => {
    const { send, names } = server();
    // 入る順を、名前の順と変えておく（入った順に、よらない）。
    for (const device of [...all].reverse()) send(device, 7);
    send('a', 7);
    expect(names()).toEqual(['a', ...all.slice(0, -1)].sort());
    // 時計が戻っていても、いま送ってきた名前は、残す。
    send('zz', 0);
    expect(names()).toEqual(['a', ...all.slice(0, -2), 'zz'].sort());
  });
});

describe('送り直しへの、サーバーの覚え', () => {
  const put = (id: string, over: Partial<Note> = {}): Change => ({ op: 'put', kind: 'note', id, base: 0, own: {}, whole: true, fields: N(id, over) });
  const request = (batch: number, changes: Change[], over: Partial<SyncRequest> = {}): SyncRequest => ({
    format: DATA_FORMAT_VERSION,
    device: 'd',
    epoch: 'e0',
    cursor: 0,
    full: false,
    batch,
    changes,
    ...over,
  });

  it('受けたあとに、その1件が、サーバーにあったかを、変更ごとに覚える（入らなかった「作る」・無いものを消したのは、偽）', () => {
    const quota = { totalBytes: 400, itemBytes: 10_000 };
    const changes: Change[] = [
      put('a'),
      put('big', { body: 'x'.repeat(500) }),
      { op: 'delete', kind: 'note', id: 'nothing', base: 0, own: {} },
      put('huge', { body: 'x'.repeat(20_000) }),
      put('dead'),
    ];
    // `dead` は、消した印がある（この端末は、消されたのを見ていないので、作れない）。印も、「あった」に数える。
    const dead: ServerItem = { kind: 'note', id: 'dead', seq: 3, value: null, deletedAt: 0, fieldSeq: {} };
    const meta = { ...newServerMeta('e0'), seq: 3, bytes: SYNC_LIMITS.rowBytes };
    const applied = applyBatch(TEST_KINDS, meta, new Map([['note/dead', dead]]), request(1, changes), 0, quota);
    expect(applied.results.map((result) => result.outcome)).toEqual(['applied', 'quota', 'applied', 'invalid', 'gone']);
    const mark = fingerprint(JSON.stringify(changes.map((change) => [change.op, change.kind, change.id])));
    expect(applied.meta.batches).toEqual({ d: { batch: 1, held: [true, false, false, false, true], at: 0, mark } });
  });

  it('答えるのは、最後に受けた送りと、同じ番号で、変更の並び（何を・どれに）も同じ、送り直しにだけ（ほかは、分からないので、偽）', () => {
    const first = applyBatch(TEST_KINDS, newServerMeta('e0'), new Map(), request(1, [put('a')]), 0, ROOMY);
    const second = applyBatch(TEST_KINDS, first.meta, new Map(), request(2, [put('b'), put('c')]), 0, ROOMY);
    const held = (device: string, batch: number, changes: Change[]): (boolean | null)[] =>
      applyBatch(TEST_KINDS, second.meta, new Map(), request(batch, changes, { device }), 0, ROOMY).results.map((result) =>
        result.outcome === 'duplicate' ? result.held : null,
      );
    expect(held('d', 2, [put('b'), put('c')])).toEqual([true, true]);
    expect(held('d', 1, [put('a')])).toEqual([false]);
    // 相手の並びが同じでも、番号が違えば、その送りの覚えではない。
    expect(held('d', 1, [put('b'), put('c')])).toEqual([false, false]);
    expect(held('d', 2, [put('b')])).toEqual([false]);
    // 番号と数が合っても、相手か、何をするかが違えば、別の送り（同じ保存の写しが、2か所で使われている、など）。並びの順も、見る。
    expect(held('d', 2, [put('b'), put('x')])).toEqual([false, false]);
    expect(held('d', 2, [put('c'), put('b')])).toEqual([false, false]);
    expect(held('d', 2, [put('b'), { op: 'put', kind: 'sight', id: 'c', base: 0, own: {}, whole: true, fields: sight(1, 1) }])).toEqual([false, false]);
    expect(held('d', 2, [put('b'), { op: 'delete', kind: 'note', id: 'c', base: 0, own: {} }])).toEqual([false, false]);
    // 送る値が違っても、変更の並びが同じなら、同じ送りとして答える（見るのは、何をするか・種類・ID だけ）。
    expect(held('d', 2, [put('b', { title: 'other' }), put('c')])).toEqual([true, true]);
    // ほかの名前の送りは、送り直しではない（覚えは、要求の名前で引く）。
    expect(held('other', 2, [put('b'), put('c')])).toEqual([null, null]);

    // 見比べ直すように言うときも、同じ。
    const away = { ...second.meta, purged: 5, seq: 9 };
    const resync = (device: string, batch: number, changes: Change[]): unknown => gate(away, request(batch, changes, { cursor: 1, device }));
    expect(resync('d', 2, [put('b'), put('c')])).toMatchObject({ status: 'resync', why: 'purged', held: [true, true] });
    expect(resync('d', 1, [put('a')])).toMatchObject({ status: 'resync', held: [] });
    expect(resync('d', 1, [put('b'), put('c')])).toMatchObject({ status: 'resync', held: [] });
    expect(resync('d', 3, [put('b'), put('c')])).toMatchObject({ status: 'resync', held: [] });
    expect(resync('d', 2, [put('b')])).toMatchObject({ status: 'resync', held: [] });
    expect(resync('d', 2, [put('b'), put('x')])).toMatchObject({ status: 'resync', held: [] });
    expect(resync('d', 3, [put('e')])).toMatchObject({ status: 'resync', held: [] });
    expect(resync('other', 2, [put('b'), put('c')])).toMatchObject({ status: 'resync', held: [] });
    expect(resync('d', 0, [])).toMatchObject({ status: 'resync', held: [] });
  });
});

describe('同じ保存の写しが、2か所で使われたとき', () => {
  it('片方の「作る」を、もう片方の送りの送り直しとは、読まない（入らなかったと読んで、次の番号で送る）', () => {
    const world = newWorld(3);
    write(world, 0, 'note', N('base'), 'base');
    settleAll(world);
    // 端末0の保存を、そのまま写す（名前も、送りの番号も、同じになる）。
    world.devices[2] = device(world, 0);
    expect(device(world, 2).meta).toMatchObject({ device: 'device-0', batch: 1 });
    write(world, 0, 'note', N('x'), 'x');
    exchange(world, 0);
    write(world, 2, 'note', N('y'), 'y');
    // 同じ番号なので、入らない。けれども、相手が違うので、「前は、サーバーにあった」とは、答えない。
    expect(exchange(world, 2)).toMatchObject({ status: 'ok', results: [{ id: 'y', outcome: 'duplicate', held: false, item: null }] });
    expect(effects(world, 2, 'trash')).toEqual([]);
    expect(effects(world, 2, 'notice')).toEqual([]);
    expect(item(world, 2, 'note', 'y')).toMatchObject({ value: N('y'), dirty: ['*'] });
    // 次の番号で、入る。
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/base': N('base'), 'note/x': N('x'), 'note/y': N('y') });
    expect(effects(world, 2, 'trash')).toEqual([]);
  });

  it('同じ1件を、両方で直したら、あとから送った側の値は、退避に入り、知らせが出る', () => {
    const world = newWorld(3);
    write(world, 0, 'note', N('a'), 'a');
    settleAll(world);
    world.devices[2] = device(world, 0);
    write(world, 0, 'note', N('a', { title: 'from-0' }), 'a');
    exchange(world, 0);
    write(world, 2, 'note', N('a', { title: 'from-2' }), 'a');
    expect(exchange(world, 2)).toMatchObject({ results: [{ outcome: 'duplicate', held: true, item: { seq: 2 } }] });
    expect(effects(world, 2, 'stash')).toEqual([{ type: 'stash', kind: 'note', id: 'a', value: { title: 'from-2' }, whole: false, why: 'lost' }]);
    expect(effects(world, 2, 'notice')).toEqual([{ type: 'notice', kind: 'note', id: 'a', what: 'conflict' }]);
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/a': N('a', { title: 'from-0' }) });
  });

  it('片方で消したものを、もう片方で、知らずに直したら、直した値は、ごみ箱に入り、知らせが出る', () => {
    const world = newWorld(3);
    write(world, 0, 'note', N('a'), 'a');
    settleAll(world);
    world.devices[2] = device(world, 0);
    remove(world, 0, 'note', 'a');
    exchange(world, 0);
    write(world, 2, 'note', N('a', { title: 'from-2' }), 'a');
    exchange(world, 2);
    expect(effects(world, 2, 'trash')).toEqual([{ type: 'trash', kind: 'note', id: 'a', value: N('a', { title: 'from-2' }), why: 'gone' }]);
    expect(effects(world, 2, 'notice')).toEqual([{ type: 'notice', kind: 'note', id: 'a', what: 'gone' }]);
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({});
  });

  it('片方で消したものを、もう片方で、消されたのを見たうえで、作り直したら、入る（消す送りの送り直しとは、読まない）', () => {
    const world = newWorld(3);
    write(world, 0, 'note', N('a'), 'a');
    settleAll(world);
    world.devices[2] = device(world, 0);
    remove(world, 0, 'note', 'a');
    exchange(world, 0);
    settleAll(world);
    // 消した印が、掃除される。写しのほうは、消されたのを受け取っている。
    pass(world, SYNC_LIMITS.tombstoneDays + 1);
    expect(world.server.items.size).toBe(0);
    expect(effects(world, 2, 'trash')).toEqual([{ type: 'trash', kind: 'note', id: 'a', value: N('a'), why: 'elsewhere' }]);
    write(world, 2, 'note', N('a', { title: 'again' }), 'a');
    // 番号は、消した送りと同じ。相手も、同じ。けれども、消す送りではないので、「前は、サーバーにあった」とは、答えない。
    expect(exchange(world, 2)).toMatchObject({ results: [{ id: 'a', outcome: 'duplicate', held: false, item: null }] });
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/a': N('a', { title: 'again' }) });
    expect(effects(world, 2, 'trash')).toHaveLength(1);
    expect(effects(world, 2, 'notice')).toEqual([]);
  });
});

describe('上限で入らなかった1件', () => {
  const cost = (note: Note): number => SYNC_LIMITS.rowBytes + jsonSize(note);
  const big = (index: number): Note => N(`a${String(index).padStart(2, '0')}`, { body: 'y'.repeat(300) });
  const mid = N('m', { body: 'y'.repeat(100) });
  const tiny = N('z');

  it('上限のほかの答えを受けたら、印は消える', () => {
    const world = newWorld(1, TEST_KINDS, { totalBytes: 200, itemBytes: 10_000 });
    write(world, 0, 'note', big(0), 'a00');
    expect(exchange(world, 0)).toMatchObject({ status: 'quota' });
    expect(item(world, 0, 'note', 'a00')).toMatchObject({ over: true, rejected: null });
    // 1件の上限のほうが、小さくなった。今度は、大きすぎるとして、断られる。
    world.quota = { totalBytes: 10_000, itemBytes: 100 };
    expect(exchange(world, 0)).toMatchObject({ status: 'ok', results: [{ outcome: 'invalid', why: 'size' }] });
    expect(item(world, 0, 'note', 'a00')).toMatchObject({ over: false, rejected: 'size' });
  });

  it('本人が、項目を直したら・消したら、印は消える', () => {
    const world = newWorld(1, TEST_KINDS, { totalBytes: cost(tiny) + 50, itemBytes: 10_000 });
    write(world, 0, 'note', tiny, 'z');
    settleAll(world);
    const grown = { ...tiny, body: 'y'.repeat(300) };
    write(world, 0, 'note', grown, 'z');
    expect(exchange(world, 0)).toMatchObject({ status: 'quota' });
    expect(item(world, 0, 'note', 'z')).toMatchObject({ dirty: ['body'], over: true });
    write(world, 0, 'note', { ...grown, title: 't2' }, 'z');
    expect(item(world, 0, 'note', 'z')).toMatchObject({ dirty: ['body', 'title'], over: false });
    expect(exchange(world, 0)).toMatchObject({ status: 'quota' });
    expect(item(world, 0, 'note', 'z')).toMatchObject({ over: true });
    remove(world, 0, 'note', 'z');
    expect(item(world, 0, 'note', 'z')).toMatchObject({ dirty: ['-'], over: false });
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({});
  });

  it('受け取った1件と同じ中身になって、送るものが無くなったら、印も消える', () => {
    const mine: DeviceItem = {
      kind: 'note',
      id: 'a00',
      value: big(0),
      seq: 0,
      own: {},
      dirty: ['*'],
      known: false,
      rejected: null,
      over: true,
      pass: 0,
    };
    // ほかの端末が、同じ中身を、先に入れていた。
    const row: ServerItem = { kind: 'note', id: 'a00', seq: 4, value: big(0), deletedAt: null, fieldSeq: { id: 4, title: 4, body: 4, tags: 4 } };
    expect(receive(TEST_KINDS.note, mine, row, 0)).toEqual({ item: { ...mine, seq: 4, dirty: [], known: true, over: false }, effects: [] });
  });

  it('後ろに回す（ほかの変更は、その後ろで待たない）。その中では、小さいものを先に送る。本人が直したら、ふつうの順に戻す', () => {
    const world = newWorld(1);
    write(world, 0, 'note', N('keep', { body: 'x'.repeat(3000) }), 'keep');
    settleAll(world);
    const full = world.server.meta.bytes;
    // 小さな1件だけが入る空きにする。入らない1件を、1回の送りより多く作る。
    world.quota = { totalBytes: full + cost(tiny), itemBytes: 10_000 };
    for (let index = 0; index < 30; index++) write(world, 0, 'note', big(index), big(index).id);
    expect(exchange(world, 0)).toMatchObject({ status: 'quota' });
    expect(item(world, 0, 'note', 'a00')).toMatchObject({ over: true });
    expect(item(world, 0, 'note', 'a24')).toMatchObject({ over: true });
    // まだ送っていない1件には、印が無い。
    expect(item(world, 0, 'note', 'a25')).toMatchObject({ over: false });

    // あとから作った、小さな1件と、中くらいの1件。入らなかった1件より、先に送る。
    write(world, 0, 'note', mid, 'm');
    write(world, 0, 'note', tiny, 'z');
    expect(exchange(world, 0)).toMatchObject({ status: 'quota' });
    expect(Object.keys(stored(world.server))).toEqual(['note/keep', 'note/z']);
    expect(item(world, 0, 'note', 'm')).toMatchObject({ over: true });
    expect(item(world, 0, 'note', 'z')).toMatchObject({ dirty: [], over: false });

    // 中くらいの1件が入る空きができた。入らなかった1件の中では、小さいものを先に送るので、入る。
    world.quota = { totalBytes: full + cost(tiny) + cost(mid), itemBytes: 10_000 };
    expect(exchange(world, 0)).toMatchObject({ status: 'quota' });
    expect(Object.keys(stored(world.server))).toEqual(['note/keep', 'note/m', 'note/z']);
    expect(item(world, 0, 'note', 'm')).toMatchObject({ dirty: [], over: false });

    // 本人が直したら、印は消える（直したものを、ふつうの順で送る）。
    write(world, 0, 'note', { ...big(29), body: 'short' }, 'a29');
    expect(item(world, 0, 'note', 'a29')).toMatchObject({ over: false });
    const sent = outgoing(world.kinds, device(world, 0)).request.changes.map((change) => change.id);
    expect(sent[0]).toBe('a29');
    expect(sent.length).toBe(SYNC_LIMITS.pushChanges);
  });

  it('送ってから、返事を受ける前に、本人が直していたら、印を付けない', () => {
    const world = newWorld(1, TEST_KINDS, { totalBytes: 200, itemBytes: 10_000 });
    write(world, 0, 'note', big(0), 'a00');
    exchangeWhile(world, 0, () => write(world, 0, 'note', N('a00'), 'a00'));
    expect(item(world, 0, 'note', 'a00')).toMatchObject({ dirty: ['*'], over: false });
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/a00': N('a00') });
  });
});

describe('保存量の数え方', () => {
  it('消した印も、1件ごとの目安の分を数える（作って消すのを繰り返しても、上限の中に収まる）。掃除すれば、空く', () => {
    const one = SYNC_LIMITS.rowBytes + jsonSize(N('n0'));
    const world = newWorld(1, TEST_KINDS, { totalBytes: 2 * SYNC_LIMITS.rowBytes + one, itemBytes: 10_000 });
    for (const name of ['n0', 'n1', 'n2']) {
      write(world, 0, 'note', N(name), name);
      expect(exchange(world, 0)).toMatchObject({ status: 'ok' });
      remove(world, 0, 'note', name);
      expect(exchange(world, 0)).toMatchObject({ status: 'ok' });
    }
    // 消した印が、3つ。もう、新しい1件は、入らない。
    expect(world.server.meta.bytes).toBe(3 * SYNC_LIMITS.rowBytes);
    write(world, 0, 'note', N('n3'), 'n3');
    expect(exchange(world, 0)).toMatchObject({ status: 'quota' });
    pass(world, SYNC_LIMITS.tombstoneDays);
    expect(world.server.meta.bytes).toBe(0);
    sameEverywhere(world);
    expect(stored(world.server)).toEqual({ 'note/n3': N('n3') });
    expect(world.server.meta.bytes).toBe(one);
  });

  it('文字の列の印は、同じ文字なら同じで、実行環境によらない', () => {
    // FNV-1a（32 ビット）の、知られている値。
    expect(fingerprint('')).toBe(0x811c9dc5);
    expect(fingerprint('a')).toBe(0xe40c292c);
    expect(fingerprint('foobar')).toBe(0xbf9cf968);
    expect(fingerprint('[["note","a"]]')).toBe(fingerprint('[["note","a"]]'));
    expect(fingerprint('[["note","a"]]')).not.toBe(fingerprint('[["note","b"]]'));
    expect(fingerprint('あ')).not.toBe(fingerprint('い'));
    // 英字でない文字は、文字の符号の単位（16 ビット）を、そのまま掛け合わせる（上の 8 ビットも、捨てない）。
    // 印は、台帳に残る。作り方を変えると、変える前に受けた送りの送り直しを、見分けられなくなるので、値を固定する。
    expect(fingerprint('あ')).toBe(0xc7252b85);
    expect(fingerprint('鶴観')).toBe(0x7fd4a5f0);
    expect(fingerprint('😀')).toBe(0xcb31c4b8);
  });

  it('大きさは、UTF-8 のバイトで数える（文字の数では、ない）', () => {
    expect(utf8Length('aé あ😀')).toBe(1 + 2 + 1 + 3 + 4);
    // 対になっていないサロゲートは、置き換えの文字として数える。
    expect(utf8Length('\ud83d')).toBe(3);
    expect(utf8Length('\ude00x')).toBe(4);
    const value = { title: '鶴観の周回', body: 'é😀' };
    expect(jsonSize(value)).toBe(new TextEncoder().encode(JSON.stringify(value)).length);
  });
});

describe('消した印を残す日数', () => {
  it('90日、残す（DATA-DEC-0036）。ちょうど90日が過ぎたら、掃除してよい', () => {
    expect(SYNC_LIMITS.tombstoneDays).toBe(90);
    const day = 86_400_000;
    const gone = { kind: 'note', id: 'a', seq: 2, value: null, deletedAt: 1000, fieldSeq: {} };
    expect(isPurgeable(gone, 1000 + 90 * day - 1)).toBe(false);
    expect(isPurgeable(gone, 1000 + 90 * day)).toBe(true);
    // 消していない1件は、いつまでも、掃除しない（見るのは、消した時刻だけ）。
    const live = { ...gone, value: N('a'), deletedAt: null };
    expect(isPurgeable(live, 1000 + 900 * day)).toBe(false);

    const world = shared();
    remove(world, 0, 'note', 'a');
    exchange(world, 0);
    pass(world, 89);
    expect(world.server.items.size).toBe(1);
    pass(world, 1);
    expect(world.server.items.size).toBe(0);
  });
});

describe('受け取ったものの、深さの確かめ', () => {
  const nest = (levels: number): Json => {
    let value: Json = 0;
    for (let count = 0; count < levels; count++) value = [value];
    return value;
  };
  const asking = (tags: Json): unknown => ({
    format: DATA_FORMAT_VERSION,
    device: 'd',
    epoch: null,
    cursor: 0,
    full: false,
    batch: 1,
    changes: [{ op: 'put', kind: 'note', id: 'a', base: 0, own: {}, whole: true, fields: { id: 'a', title: 't', body: 'b', tags } }],
  });
  const answering = (tags: Json): unknown => ({
    status: 'ok',
    epoch: 'e0',
    purged: 0,
    cursor: 1,
    more: false,
    results: [],
    rows: [{ kind: 'note', id: 'a', seq: 1, value: { id: 'a', title: 't', body: 'b', tags }, deletedAt: null, fieldSeq: { id: 1 } }],
  });

  it('入れ子が深すぎる要求・答えは、形の確かめの前に断る（確かめそのものを、止めさせない）', () => {
    // 中身は、上から数えて4段目。そこから、決めた深さまで。
    expect(SYNC_LIMITS.depth).toBe(32);
    const most = SYNC_LIMITS.depth - 4;
    expect(readRequest(asking(nest(most)))).not.toBeNull();
    expect(readRequest(asking(nest(most + 1)))).toBeNull();
    expect(readRequest(asking(nest(5000)))).toBeNull();
    expect(readResponse(answering(nest(most)))).not.toBeNull();
    expect(readResponse(answering(nest(most + 1)))).toBeNull();
    expect(readResponse(answering(nest(5000)))).toBeNull();
  });

  it('形に合わないものは、null', () => {
    expect(readRequest(asking([]))).toEqual(asking([]));
    for (const body of [null, 'x', 7, [], {}, { ...(asking([]) as object), extra: 1 }, { ...(asking([]) as object), cursor: -1 }]) {
      expect(readRequest(body)).toBeNull();
      expect(readResponse(body)).toBeNull();
    }
  });

  it('1つの送りに、同じ1件の変更が2つあるものは、断る（種類か ID が違えば、よい）', () => {
    const put = (kind: string, id: string) => ({ op: 'put', kind, id, base: 0, own: {}, whole: true, fields: { id } });
    const sending = (...changes: unknown[]): unknown => ({ ...(asking([]) as object), changes });
    expect(readRequest(sending(put('note', 'a'), put('note', 'b'), put('range', 'a')))).not.toBeNull();
    expect(readRequest(sending(put('note', 'a'), put('note', 'b'), put('note', 'a')))).toBeNull();
    expect(readRequest(sending(put('note', 'a'), { op: 'delete', kind: 'note', id: 'a', base: 1, own: {} }))).toBeNull();
  });
});
