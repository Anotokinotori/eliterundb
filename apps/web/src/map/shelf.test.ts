import { MAP_CELL } from '@eliterundb/domain';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MapGot } from '../sync/maps.ts';
import { cellsIn, levelFor, picturesIn, type Wanted, wantedFor } from './cells.ts';
import { tilesOf } from './fakes.ts';
import { type Bitmap, Shelf } from './shelf.ts';

// 要る絵の選び方と、絵の棚（DK-0175）。絵は、大きさだけの、にせもの。

describe('要る絵', () => {
  // 段 0 で 16×12、-1 で 8×6、-2 で 4×3、-3 で 2×2 マス。
  const TILES = tilesOf({ origin: [0, 0], cellOf: (zoom, x, y) => (zoom === 0 && x === 3 && y === 2 ? 'a' : zoom === 0 && x === 0 ? MAP_CELL.nothing : '.') });
  it('段は、引き伸ばしすぎない、いちばん粗いもの。細かさは、2倍まで数える', () => {
    const at = (zoom: number, ratio: number) => levelFor(TILES, zoom, ratio);
    expect([at(-1, 1), at(-0.7, 1), at(-0.5, 1), at(0, 1), at(1, 1)]).toEqual([-1, -1, 0, 0, 0]);
    expect([at(-2, 2), at(-2, 1.5), at(-2, 3), at(-2, 0.5)]).toEqual([-1, -1, -1, -2]);
    expect([at(-30, 1), Object.is(at(0, 1), -0)]).toEqual([-3, false]);
  });
  it('範囲に掛かるマスだけ。地図の外へは、はみ出さない', () => {
    expect(cellsIn(TILES, 0, [300, 256, 768, 700])).toEqual({ level: 0, left: 1, top: 1, right: 3, bottom: 3 });
    expect(cellsIn(TILES, -1, [300, 256, 768, 700], 1)).toEqual({ level: -1, left: 0, top: 0, right: 3, bottom: 3 });
    expect(cellsIn(TILES, 0, [-9e4, -9e4, -8e4, -8e4], 1)).toEqual({ level: 0, left: 0, top: 0, right: 0, bottom: 0 });
  });
  it('色だけのマスと、何も無いマスは、頼まない', () => {
    expect(picturesIn(TILES, { level: 0, left: 0, top: 2, right: 4, bottom: 3 }).map((path) => path.split('/').at(-1))).toEqual(['1_2.webp', '2_2.webp']);
  });
  it('粗い段の全部 → 階の絵 → 見える所（真ん中から） → まわり。同じ絵は、1度だけ', () => {
    const floor = { key: 'floor', path: '/pictures/floor.webp', side: 100 };
    const wanted = wantedFor(TILES, [768, 768, 1536, 1536], 0, floor).map(({ key }) => key.replace(/^\/tiles\/[^/]+/, ''));
    expect(wanted.slice(0, 5)).toEqual(['/-3/0_0.webp', '/-3/1_0.webp', '/-3/0_1.webp', '/-3/1_1.webp', 'floor']);
    expect(wanted[5]).toBe('/0/4_4.webp');
    expect(wanted.slice(5, 14).every((key) => /\/0\/[345]_[345]\./.test(key))).toBe(true);
    // まわりの1マスを足して 5×5。1つは、色だけのマス。
    expect(wanted).toHaveLength(5 + 24);
    expect(new Set(wanted).size).toBe(wanted.length);
    expect(wantedFor(TILES, [0, 0, 4096, 3072], -3, null)).toHaveLength(4);
  });
});

describe('絵の棚', () => {
  interface Asked {
    readonly path: string;
    readonly signal: AbortSignal;
    readonly answer: (got: MapGot<Blob>) => void;
  }
  let asked: Asked[] = [];
  let open = new Set<Bitmap>();
  const changed = vi.fn<() => void>();
  const blob = new Blob(['x']);
  const decode = vi.fn<(blob: Blob, side: number | undefined) => Promise<Bitmap>>();
  const shelfOf = (most?: number) => new Shelf<Bitmap>({ picture: (path, signal) => new Promise((answer) => asked.push({ path, signal, answer })), decode, changed, ...(most === undefined ? {} : { most }) });
  const want = (...keys: string[]): Wanted[] => keys.map((key) => ({ key, path: `/${key}` }));
  const names = () => asked.map(({ path }) => path.slice(1));
  const answer = async (key: string, got: MapGot<Blob> = { type: 'ok', value: blob }) => {
    asked.findLast(({ path }) => path === `/${key}`)?.answer(got);
    await new Promise((done) => setTimeout(done, 0));
  };
  /** 1枚の大きさ（バイト）。 */
  const ONE = 256 * 256 * 4;
  beforeEach(() => {
    asked = [];
    open = new Set();
    changed.mockReset();
    decode.mockReset().mockImplementation(() => {
      const bitmap: Bitmap = { width: 256, height: 256, close: () => expect(open.delete(bitmap), '2度閉じない').toBe(true) };
      open.add(bitmap);
      return Promise.resolve(bitmap);
    });
  });

  it('同時に8枚まで、渡した順に取る。同じ絵を、2度頼まない', async () => {
    const shelf = shelfOf();
    const all = want('a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j');
    shelf.want(all);
    shelf.want(all);
    expect(names().join('')).toBe('abcdefgh');
    await answer('c');
    expect(names().join('')).toBe('abcdefghi');
    expect(changed).toHaveBeenCalledTimes(1);
    expect(shelf.take('c', 100)?.age).toBe(0);
    expect(shelf.take('c', 130)?.age).toBe(30);
    expect(shelf.take('c', 95)?.age, '時刻が、少し戻っても、0 より小さくしない').toBe(0);
    expect(shelf.take('a', 130)).toBeNull();
    shelf.want(all);
    expect(asked).toHaveLength(9);
  });
  it('要らなくなった絵は、途中でやめ、遅れて届いても使わない', async () => {
    const shelf = shelfOf();
    shelf.want(want('a', 'b'));
    shelf.want(want('b', 'c'));
    expect(asked.map(({ path, signal }) => [path, signal.aborted])).toEqual([['/a', true], ['/b', false], ['/c', false]]);
    await answer('a');
    expect([shelf.take('a', 0), decode.mock.calls.length, changed.mock.calls.length]).toEqual([null, 0, 0]);
    // 解いている途中で、要らなくなったものは、閉じる。
    let finish: (bitmap: Bitmap) => void = vi.fn<() => void>();
    const close = vi.fn<() => void>();
    const late: Bitmap = { width: 1, height: 1, close };
    decode.mockImplementationOnce(() => new Promise((done) => (finish = done)));
    await answer('b');
    shelf.want(want('c'));
    finish(late);
    await answer('c');
    expect(close).toHaveBeenCalledTimes(1);
    expect(shelf.bytes).toBe(ONE);
  });
  it('取れなかった絵は、言われるまで、頼み直さない。解けない絵も、同じ', async () => {
    const shelf = shelfOf();
    shelf.want(want('a', 'b'));
    await answer('a', { type: 'offline' });
    decode.mockRejectedValueOnce(new Error('解けない'));
    await answer('b');
    shelf.want(want('a', 'b'));
    expect(names().join('')).toBe('ab');
    expect([shelf.stateOf(['a', 'b']), shelf.stateOf(['a', 'c'])]).toEqual(['lost', 'waiting']);
    expect([shelf.isSettled(['a', 'b']), shelf.isSettled(['a', 'c'])], 'c は、頼んでもいない').toEqual([true, false]);
    shelf.retry();
    expect(shelf.isSettled(['a', 'b'])).toBe(false);
    expect(names().join('')).toBe('abab');
    await answer('a');
    expect(shelf.stateOf(['a', 'b'])).toBe('ready');
  });
  it('いっぱいになったら、要らない絵のうち、いちばん長く描いていないものから閉じる', async () => {
    const shelf = shelfOf(3 * ONE);
    shelf.want(want('a', 'b', 'c'));
    for (const key of ['a', 'b', 'c']) await answer(key);
    shelf.take('a', 1);
    // 3枚で、いっぱい。1枚を頼む前に、1枚を閉じる（b が、いちばん古い）。
    shelf.want(want('d'));
    expect([shelf.take('b', 2), shelf.take('a', 2) !== null, open.size]).toEqual([null, true, 2]);
    await answer('d');
    expect(shelf.bytes).toBe(3 * ONE);
    // 要るものだけで、いっぱいなら、後ろのものは、頼まない。
    shelf.want(want('a', 'c', 'd', 'e'));
    expect(names()).not.toContain('e');
    expect(open.size).toBe(3);
  });
  it('まとめて届いて、越えたら、要らない絵を、その場で閉じる', async () => {
    const shelf = shelfOf(3 * ONE);
    shelf.want(want('a', 'b'));
    for (const key of ['a', 'b']) await answer(key);
    shelf.want(want('c', 'd', 'e'));
    for (const key of ['c', 'd', 'e']) await answer(key);
    expect([shelf.bytes, open.size, shelf.stateOf(['a', 'b'])]).toEqual([3 * ONE, 3, 'waiting']);
  });
  it('全部を捨てると、1枚も残らない', async () => {
    const shelf = shelfOf();
    shelf.want(want('a', 'b', 'c'));
    await answer('a');
    await answer('b');
    shelf.clear();
    await answer('c');
    expect([open.size, shelf.bytes, asked.at(-1)?.signal.aborted]).toEqual([0, 0, true]);
    // そのあとも、使える。
    shelf.want(want('a'));
    await answer('a');
    expect(shelf.take('a', 0)).not.toBeNull();
  });
});
