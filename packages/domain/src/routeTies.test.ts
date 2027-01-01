import { describe, expect, it } from 'vitest';
import { matchSegments } from './compute.ts';
import { bringStops, startWork } from './routeEdit.ts';
import { routeSegments, type RouteStop } from './route.ts';
import { SAME_PLACE, tieSegments, type SegmentTie } from './routeTies.ts';
import { lay, run, seeded, version } from './testing.ts';

/** 相手を、短い字にする：`0`＝同じ、`0~path`＝似ている、`?0,2`＝分からない、`-`＝無い。 */
const read = (ties: readonly SegmentTie[]): string =>
  ties.map((tie) => (tie.kind === 'same' ? `${tie.at}` : tie.kind === 'alike' ? `${tie.at}~${tie.differs.join('+')}` : tie.kind === 'unclear' ? `?${tie.among.join(',')}` : '-')).join(' ');
const ties = (from: string, to: string): string => read(tieSegments(lay(from), lay(to)));
/** 点1つの、場所をずらす。 */
const shift = (stops: readonly RouteStop[], at: number, x: number, y = 0): RouteStop[] => stops.map((stop, i) => (i === at ? { ...stop, at: { ...stop.at, x: stop.at.x + x, y: stop.at.y + y } } : stop));

describe('同じ区間', () => {
  it('中身が同じなら、番号が変わっても、見つかる', () => {
    expect(ties('W a b V c X d', 'W a b V c X d')).toBe('0 1 2');
    expect(ties('W a V b X c', 'W a V b Y e X c')).toBe('0 1~next - 2');
    expect(ties('', 'W a')).toBe('-');
    expect(tieSegments(lay('W a'), [])).toEqual([]);
  });
  it('名前だけの違いは、同じ', () => {
    const named = lay('W a V b').map((stop) => (stop.kind === 'via' ? stop : { ...stop, name: 'x' }));
    expect(read(tieSegments(lay('W a V b'), named))).toBe('0 1');
  });
  it('はじまりのワープ・敵群の数・場所・順が違えば、番号が同じでも、別の区間', () => {
    expect(ties('W a V b', 'W a X b')).toBe('0~next -');
    expect(ties('W a b V c', 'W a V c')).toBe('- 1');
    expect(ties('W a b V c', 'W b a V c')).toBe('- 1');
    expect(ties('W a V c', 'W e V c')).toBe('- 1');
    expect(ties('W V c', 'W a V c')).toBe('- 1');
  });
  it('ワープで始まらない、はじめの区間どうしも、中身で見る', () => {
    expect(ties('a V b', 'a V b')).toBe('0 1');
    expect(ties('a V b', 'W a V b')).toBe('- 1');
  });
  it('場所は、決めた離れまで、同じ。地図と階が違えば、別', () => {
    const list = lay('W a .1 b V c');
    const near = (at: number, x: number, y = 0) => read(tieSegments(list, shift(list, at, x, y)));
    expect([near(1, SAME_PLACE), near(1, SAME_PLACE + 0.01), near(1, 12, 12), near(1, -9, 12)]).toEqual(['0 1', '- 1', '- 1', '0 1']);
    expect([near(2, SAME_PLACE), near(2, SAME_PLACE + 0.01)]).toEqual(['0 1', '0~path 1']);
    for (const more of [{ map: 'other' }, { floor: 'f' }]) {
      const other = list.map((stop, i) => (i === 1 ? ({ ...stop, at: { ...stop.at, ...more } } as RouteStop) : stop));
      expect(read(tieSegments(list, other))).toBe('- 1');
    }
    // ワープは、番号で見る。
    expect(near(4, 500)).toBe('0 1');
  });
});

describe('似ている区間', () => {
  it('通る所だけ・予定敵数だけの違いを、分けて返す', () => {
    expect(ties('W a .1 b V c', 'W a b V c')).toBe('0~path 1');
    expect(ties('W a .1 b V c', 'W .1 a b V c')).toBe('0~path 1');
    expect(ties('W a .1 b V c', 'W a .2 b V c')).toBe('0~path 1');
    expect(ties('W a:2 b V c', 'W a:3 b V c')).toBe('0~counts 1');
    expect(ties('W a:2 b:3 V c', 'W a:3 b:2 V c')).toBe('0~counts 1');
    expect(ties('W a:2 .1 V c', 'W a:3 V c')).toBe('0~path+counts 1');
  });
  it('次のワープの違いと、はじめの区間かの違いも、言う', () => {
    expect(ties('W a V b', 'W a')).toBe('0~next');
    expect(ties('W a V b', 'V b')).toBe('1~load');
    expect(ties('W a V b X c', 'V b X c W a')).toBe('1~load 2~next 0~next+load');
  });
});

describe('同じ並びが、いくつもあるとき', () => {
  it('同じ数ずつあれば、順に組にする', () => {
    expect(ties('W a V b W a V b X c', 'W a V b W a V b X c')).toBe('0 1 2 3 4');
    expect(ties('X c W a V b W a V b X', 'X c W a V b W a V b X')).toBe('0 1 2 3 4 5');
  });
  it('数が違えば、決めない', () => {
    expect(ties('X c W a V b W a V b X', 'X c W a V b X')).toBe('0 ?1,3 4 5');
    expect(ties('X c W a V b', 'X c W a V W a V b')).toBe('0 ?1 - ?1 2');
  });
  it('同じワープへ2度行っても、中身で見分ける', () => {
    expect(ties('X c W a V b W e V d', 'X c W e V d W a V b')).toBe('0 3 4~next 1 2~next');
  });
  it('ぴったり同じものを先に組にして、近いだけのものと、取り違えない', () => {
    const twice = lay('X c W a V b W a V d');
    const list = shift(twice, 7, 10);
    // 1つめを消した。残ったのは、2つめ。
    expect(read(tieSegments(list, [...list.slice(0, 2), ...list.slice(6)]))).toBe('0 3 4');
    // 近いものが数珠つなぎで、どちらにも近い。
    const chain = [0, 12, 24].flatMap((x) => shift(lay('W a V b'), 1, x));
    const moved = [3, 15, 27].flatMap((x) => shift(lay('W a V b'), 1, x));
    expect(read(tieSegments([...lay('X c'), ...chain], [...lay('X c'), ...moved])).split(' ').filter((_, i) => i % 2 === 1)).toEqual(['?1,3', '?1,3,5', '?3,5']);
  });
  it('似ているものが2つあれば、決めない', () => {
    expect(ties('X c W a:2 V b W a:3 V b', 'X c W a:4 V b')).toBe('0 ?1,3 4');
    expect(ties('X c W a:4 V b', 'X c W a:2 V b W a:3 V b')).toBe('0 ?1 - ?1 2');
    expect(ties('X c W a:2 V b W a:3 V b', 'X c W a:4 V b W a:5 V b')).toBe('0 ?1,3 2 ?1,3 4');
    // どちらと同じか分からない区間の相手に、似ているだけの区間も、分からない（「無い」とは、言わない）。
    expect(ties('X c W a V b W a V b', 'X c W a:2 V b W a V b')).toBe('0 ?1,3 2 ?1,3 4');
    expect(ties('X c W a V b', 'X c W a V b W a V b W a:2 V b')).toBe('0 ?1 - ?1 - ?1 2');
    // 片方が、同じものとして組になれば、残りは1つ。
    expect(ties('X c W a:2 V b W a:3 V b', 'X c W a:2 V b W a:4 V b')).toBe('0 1 2 3~counts 4');
  });
});

it('実走の区間のタイムを、直したあとのルートの、同じ区間へ引ける', () => {
  const old = { ...version(), stops: lay('W a V b X c') };
  const matched = matchSegments(run(old, 60_000, [[20_000, 1000], [45_000, 1000]]), old);
  const longer = bringStops(startWork(old.stops), 0, lay('Y e'));
  if (!matched.has || !longer.has) throw new Error('unreachable');
  const times = tieSegments(old.stops, longer.value.stops).map((tie) => (tie.kind === 'same' ? matched.value[tie.at]?.ms : tie.kind));
  expect(times).toEqual(['none', 'alike', 25_000, 15_000]);
});

it('でたらめな2つの列で、同じと言った組は、どれも中身が同じで、相手は重ならない。入れ替えても、同じ答え', () => {
  const random = seeded(0x0209_2027);
  const seen: Record<string, number> = { same: 0, alike: 0, unclear: 0, none: 0 };
  // 手本：区間の中身を、字にしたもの（場所は、どれも離れているので、近さは効かない）。
  const keys = (stops: readonly RouteStop[]): string[] =>
    routeSegments(stops).map(({ first, last }, i) => JSON.stringify([i === 0, stops[last + 1]?.kind === 'warp' ? stops[last + 1] : null, stops.slice(first, last + 1)]));
  for (let round = 0; round < 1500; round += 1) {
    const text = (): string => Array.from({ length: random.int(0, 5) }, () => random.pick(['W a', 'W a', 'W a:2', 'W .1 a', 'V b', 'V b', 'X', 'a b'])).join(' ');
    const [from, to] = [lay(text()), lay(text())];
    const [theirs, ours] = [keys(from), keys(to)];
    const found = tieSegments(from, to);
    found.forEach((tie, j) => {
      seen[tie.kind] = (seen[tie.kind] ?? 0) + 1;
      const same = theirs.flatMap((key, i) => (key === ours[j] ? [i] : []));
      const mates = ours.flatMap((key, k) => (key === ours[j] ? [k] : []));
      if (same.length === 0) expect(tie.kind).not.toBe('same');
      else if (same.length === mates.length) expect(tie).toEqual({ kind: 'same', at: same[mates.indexOf(j)] });
      else expect(tie).toEqual({ kind: 'unclear', among: same });
    });
    const used = found.flatMap((tie) => (tie.kind === 'same' || tie.kind === 'alike' ? [tie.at] : []));
    expect(new Set(used).size).toBe(used.length);
    const back = tieSegments(to, from);
    found.forEach((tie, j) => {
      if (tie.kind === 'same' || tie.kind === 'alike') expect(back[tie.at]).toEqual({ ...tie, at: j });
    });
  }
  for (const [kind, times] of Object.entries(seen)) expect([kind, times > 200]).toEqual([kind, true]);
});

it('近い場所が混ざっても、入れ替えて同じ答え。「無い」は、似ている相手が、ほかの組になったときだけ', () => {
  const random = seeded(0x020a_2027);
  const seen: Record<string, number> = { same: 0, alike: 0, unclear: 0, none: 0 };
  // 敵群1つずつの区間。場所は、許しの前後で離れる。はじめの X の区間は、いつも同じ。
  const list = (): { stops: RouteStop[]; spots: number[] } => {
    const spots = Array.from({ length: random.int(0, 4) }, () => random.int(0, 5) * 9);
    return { spots, stops: [...lay('X c'), ...spots.flatMap((x) => shift(lay(random.chance(0.5) ? 'W a:2' : 'W a'), 1, x)), ...lay('W')] };
  };
  for (let round = 0; round < 1500; round += 1) {
    const [from, to] = [list(), list()];
    const [found, back] = [tieSegments(from.stops, to.stops), tieSegments(to.stops, from.stops)];
    const isTied = (i: number): boolean => found.some((tie) => (tie.kind === 'same' || tie.kind === 'alike') && tie.at === i);
    found.forEach((tie, j) => {
      seen[tie.kind] = (seen[tie.kind] ?? 0) + 1;
      if (tie.kind === 'same' || tie.kind === 'alike') expect(back[tie.at]).toEqual({ ...tie, at: j });
      if (tie.kind === 'unclear') for (const i of tie.among) expect(back[i]?.kind).toBe('unclear');
      const spot = to.spots[j - 1];
      if (tie.kind !== 'none' || spot === undefined) return;
      const near = from.spots.flatMap((x, i) => (Math.abs(x - spot) <= SAME_PLACE ? [i + 1] : []));
      expect(near.filter((i) => !isTied(i))).toEqual([]);
    });
  }
  for (const [kind, times] of Object.entries(seen)) expect([kind, times > 200]).toEqual([kind, true]);
});
