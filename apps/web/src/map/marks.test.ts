import type { MapEnemies } from '@eliterundb/domain';
import { describe, expect, it } from 'vitest';
import { randomOf } from './fakes.ts';
import { APART, bunches, circlesOf, finish, FROM, Grid, isFrom, isOnFloor, type Layout, levelOf, levelText, type Mark, marksOf, nearest, type Placed, type PlacedUse, placeEnemies, placeUses, type Placing, PLACING, type Put, shareText, type Slowly, stepOf, Steps, type Use } from './marks.ts';
import { circleSide } from './sprites.ts';
import { type Box, isInside, scaleOf } from './view.ts';

// 地図の印の計算（DK-0178・DK-0180・DK-0181）。速いやり方の答えを、端から全部を見る、遅い手本とくらべる。

const EVERYWHERE: Box = [-1e7, -1e7, 1e7, 1e7];
const mark = (x: number, y: number, more: Partial<Mark> = {}): Mark => ({ x, y, picture: null, depth: 'surface', floor: null, ...more });
/** 固まった印（5つほどずつ）と、離れた印と、同じ場所の印。 */
function scattered(count: number, seed: number): Mark[] {
  const random = randomOf(seed);
  const all: Mark[] = [];
  while (all.length < count) {
    const [x, y] = [random() * 12_000 - 6000, random() * 9000 - 2000];
    const size = Math.ceil(random() * 9);
    for (let i = 0; i < size; i++) all.push(mark(x + random() * 90, y + random() * 90, { picture: `${i}` }));
    if (random() < 0.05) all.push(mark(x, y), mark(x, y));
  }
  return all.slice(0, count);
}
const MARKS = scattered(1500, 7);
const steps = (from: number, to: number): number[] => Array.from({ length: Math.round((to - from) * 4) + 1 }, (_, at) => from + at / 4);
const FAR = steps(FROM.enemies + 0.1, FROM.icons - 0.25);
const NEAR = steps(FROM.icons, 1.5);
const always = (): boolean => true;
const allIn = <T extends Put>(layout: Layout<T> | null): T[] => layout?.placed.inside(EVERYWHERE) ?? [];
const farOf = (placing: Placing<Placed>, step: number): Placed[] => allIn(placing.far.at(stepOf(step), always));
const nearOf = (placing: Placing<Placed>, step: number): Placed[] => allIn(placing.near.at(stepOf(step), always));
const sum = (all: readonly Placed[]): number => all.reduce((total, { count }) => total + count, 0);
/** 画面で、いちばん近い2つの間（px）。端から全部の組を見る。 */
function closest(all: readonly Put[], scale: number, far: (across: number, down: number) => number): number {
  let least = Infinity;
  for (const [at, a] of all.entries()) for (const b of all.slice(at + 1)) least = Math.min(least, far(Math.abs(a.x - b.x) * scale, Math.abs(a.y - b.y) * scale));
  return least;
}

describe('場所から引く升目', () => {
  const grid = new Grid(MARKS, 256);
  it('範囲の中にあるものを、端から全部を見たときと同じだけ、入れた順に返す', () => {
    const random = randomOf(3);
    for (let i = 0; i < 60; i++) {
      const [x, y, side] = [random() * 14_000 - 7000, random() * 12_000 - 3000, random() ** 3 * 9000];
      const box: Box = [x, y, x + side, y + side * random()];
      expect(grid.inside(box)).toEqual(MARKS.filter((one) => isInside(box, one)));
    }
  });
  it('いちばん近いものを、端から全部を見たときと同じに選ぶ。枠は四角', () => {
    const random = randomOf(4);
    let hits = 0;
    for (let i = 0; i < 400; i++) {
      const near = MARKS[Math.floor(random() * MARKS.length)] as Mark;
      const [spot, reach] = [{ x: near.x + random() * 200 - 100, y: near.y + random() * 200 - 100 }, random() * 120];
      const passes = ({ picture }: Mark): boolean => picture !== '2';
      const inside = MARKS.filter((one) => passes(one) && Math.max(Math.abs(one.x - spot.x), Math.abs(one.y - spot.y)) <= reach);
      const slow = inside.toSorted((a, b) => Math.hypot(a.x - spot.x, a.y - spot.y) - Math.hypot(b.x - spot.x, b.y - spot.y))[0];
      const found = nearest(grid, spot, reach, passes);
      expect(found && [found.x, found.y]).toEqual(slow ? [slow.x, slow.y] : null);
      hits += found === null ? 0 : 1;
    }
    expect(hits).toBeGreaterThan(100);
    expect(hits).toBeLessThan(400);
  });
  it('同じ場所なら、後のもの（上に描くほう）', () => {
    const [a, b] = [mark(5, 5, { picture: '1' }), mark(5, 5, { picture: '2' })];
    expect(nearest(new Grid([a, b], 10), { x: 6, y: 5 }, 3, always)).toBe(b);
  });
  it('数でない場所のものは、入れない。何も無くても、壊れない', () => {
    expect(new Grid([mark(NaN, 1), mark(1, Infinity), mark(1, 1)], 10).inside(EVERYWHERE)).toEqual([mark(1, 1)]);
    expect(new Grid<Mark>([], 10).inside(EVERYWHERE)).toEqual([]);
    expect(nearest(new Grid<Mark>([], 10), { x: 0, y: 0 }, 50, always)).toBeNull();
  });
});

describe('近いものどうしの組', () => {
  it('端から全部を見たときと、同じ組になる', () => {
    for (const reach of [1, 40, 300, 5000]) {
      const slow: Mark[][] = [];
      const rest = new Set(MARKS);
      for (const seed of MARKS) {
        if (!rest.delete(seed)) continue;
        const bunch = [seed, ...[...rest].filter(({ x, y }) => (x - seed.x) ** 2 + (y - seed.y) ** 2 <= reach ** 2)];
        for (const one of bunch) rest.delete(one);
        slow.push(bunch);
      }
      expect(finish(bunches(MARKS, reach))).toEqual(slow);
    }
  });
});

describe('敵の数の丸', () => {
  const placing = placeEnemies(MARKS);
  it('どの寄り方でも、数の合計と真ん中が合い、丸どうしが重ならない', () => {
    // 2つめは、すきまなく散らばった印（まとめた真ん中どうしが、近くなりやすい）。
    const random = randomOf(11);
    const packed = Array.from({ length: 1500 }, () => mark(random() * 5000, random() * 5000));
    for (const [marks, made] of [[MARKS, placing], [packed, placeEnemies(packed)]] as const) {
      const middle = marks.reduce((total, { x }) => total + x, 0) / marks.length;
      for (const step of FAR) {
        const circles = farOf(made, step);
        expect(sum(circles)).toBe(marks.length);
        expect(circles.reduce((total, { x, count }) => total + x * count, 0) / marks.length).toBeCloseTo(middle, 6);
        expect(circles.every((one) => one.mark === null)).toBe(true);
        expect(closest(circles, scaleOf(stepOf(step)), Math.hypot)).toBeGreaterThan(circleSide(1e6));
      }
    }
  });
  it('まとめた丸の真ん中どうしが、また近くなっても、離れるまで、まとめる', () => {
    // 1度まとめただけでは、近いままの組が残る種。
    for (const seed of [0, 159, 167]) {
      const random = randomOf(seed);
      const circles = Array.from({ length: 600 }, (): Placed => ({ x: random() * 1500, y: random() * 1500, count: 1 + Math.floor(random() ** 4 * 200), dx: 0, dy: 0, mark: null }));
      const made = finish(circlesOf(circles, 1));
      expect(sum(made)).toBe(sum(circles));
      expect(closest(made, 1, Math.hypot)).toBeGreaterThan(circleSide(1e6));
    }
  });
  it('引くと、くっつくだけ：替わらない丸は同じ物で、替わった分の数が合う', () => {
    for (const [at, step] of FAR.slice(1).entries()) {
      const [wide, close] = [new Set(farOf(placing, FAR[at] as number)), new Set(farOf(placing, step))];
      const [made, gone] = [[...wide].filter((one) => !close.has(one)), [...close].filter((one) => !wide.has(one))];
      expect(sum(made)).toBe(sum(gone));
      expect(made.length).toBeLessThan(gone.length);
      expect(wide.size - made.length).toBeGreaterThan(0);
    }
  });
  it('同じ寄り方なら、どの順で見てきても、同じ丸', () => {
    const other = placeEnemies(MARKS);
    for (const step of FAR.toReversed()) farOf(other, step);
    for (const step of FAR) expect(farOf(other, step)).toEqual(farOf(placing, step));
  });
});

describe('敵の絵', () => {
  const placing = placeEnemies(MARKS);
  it('どの寄り方でも、印が1つずつ全部あり、絵どうしが重ならない', () => {
    for (const step of NEAR) {
      const [icons, scale] = [nearOf(placing, step), scaleOf(stepOf(step))];
      expect(new Set(icons.map((one) => one.mark))).toEqual(new Set(MARKS));
      expect(icons).toHaveLength(MARKS.length);
      const drawn = icons.map((one) => ({ ...one, x: one.x + one.dx / scale, y: one.y + one.dy / scale }));
      expect(closest(drawn, scale, Math.max)).toBeGreaterThan(PLACING.cell - 0.01);
      // 端で切れる物を描き落とさないように、ずれの大きさも言う。
      expect(placing.near.at(stepOf(step), always)?.reach).toBe(Math.max(...icons.flatMap(({ dx, dy }) => [Math.abs(dx), Math.abs(dy)])));
    }
  });
  it('離れている印は、その場所。固まっているものは、真ん中のまわり', () => {
    const [alone, beside, a, b] = [mark(1000, 1000), mark(1035, 1000), mark(0, 0), mark(10, 0)];
    const icons = nearOf(placeEnemies([alone, beside, a, b]), 0);
    const at = (which: Mark) => (({ x, y, dx, dy }) => [x, y, dx, dy])(icons.find((one) => one.mark === which) as Placed);
    expect([at(alone), at(beside)]).toEqual([[1000, 1000, 0, 0], [1035, 1000, 0, 0]]);
    expect([at(a), at(b)]).toEqual([[5, 0, -17, 0], [5, 0, 17, 0]]);
    // 5つなら、3つと2つ。余った行は、真ん中に寄せる。
    const five = nearOf(placeEnemies(Array.from({ length: 5 }, () => mark(0, 0))), 0);
    expect(five.map(({ dx, dy }) => [dx, dy])).toEqual([[-34, -17], [0, -17], [34, -17], [-17, 17], [17, 17]]);
  });
  it('中身の替わらない組は、段が替わっても、同じ物を返す（描き替えない）', () => {
    const [a, b] = [0, 0.25].map((step) => new Set(nearOf(placing, step))) as [Set<Placed>, Set<Placed>];
    expect([...a].filter((one) => b.has(one)).length).toBeGreaterThan(MARKS.length / 3);
  });
});

describe('壊れたものと、多すぎるもの', () => {
  it('0 件・数でない場所・5,000 件が同じ場所でも、終わる', () => {
    for (const marks of [[], [mark(NaN, NaN)]]) expect([farOf(placeEnemies(marks), -2), nearOf(placeEnemies(marks), 0)]).toEqual([[], []]);
    const same = placeEnemies(Array.from({ length: 5000 }, () => mark(1, 2)));
    expect(farOf(same, -2)).toEqual([expect.objectContaining({ x: expect.closeTo(1), y: expect.closeTo(2), count: 5000 })]);
    expect(nearOf(same, 0)).toHaveLength(5000);
  });
  it('知らない深さの番号は、地上とみる', () => {
    const data = { kinds: [{ id: '1', name: 'a', elite: true, picture: null, marks: [[1, 2], [3, 4, 1, '9'], [5, 6, 99]] }] } as unknown as MapEnemies;
    expect(marksOf(data)).toEqual([mark(1, 2), mark(3, 4, { depth: 'underground', floor: '9' }), mark(5, 6)]);
  });
});

describe('段と、少しずつ進める計算', () => {
  it('段は、引いた側に丸める。出し始める寄り方では、もう出ている', () => {
    expect([-1.25, -1.2501, -1.01, -1, 0.99].map(stepOf)).toEqual([-1.25, -1.5, -1.25, -1, 0.75]);
    expect([isFrom(-2.6, FROM.enemies), isFrom(-2.61, FROM.enemies), isFrom(-1.25 - 1e-9, FROM.icons)]).toEqual([true, false, true]);
  });
  it('時間が無ければ null。続きから進めて、同じ答えになる。途中で段が替わっても、作りかけを終わらせる', () => {
    let made = 0;
    const work = new Steps(function* (step): Slowly<number> {
      for (let i = 0; i < 3; i++) yield;
      made++;
      return step * 2;
    });
    const once = (): (() => boolean) => {
      let left = 2;
      return () => left-- > 0;
    };
    expect([work.at(1, () => false), work.at(1, once()), work.at(1, once()), work.at(1, () => false)]).toEqual([null, null, 2, 2]);
    expect([work.at(3, once()), work.at(5, once()), work.at(3, () => false), work.at(5, always), made]).toEqual([null, null, 6, 10, 3]);
  });
  it('並べる計算は、印 100 につき、2度は休む', () => {
    for (const work of [placeEnemies(MARKS).far, placeEnemies(MARKS).near]) {
      let rests = 0;
      while (work.at(FROM.icons, (() => { let left = 1; return () => left-- > 0; })()) === null) rests++;
      expect(rests).toBeGreaterThan(MARKS.length / 50);
    }
  });
});

describe('使っている人の割合', () => {
  it('段と、字', () => {
    expect([NaN, 0.001, 0.09, 0.1, 0.25, 0.49, 0.5, 1].map(levelOf)).toEqual([0, 0, 0, 1, 2, 2, 3, 3]);
    expect([0.001, 0.0099, 0.01, 0.255, 1, 1.2, NaN].map(shareText)).toEqual(['1%未満', '1%未満', '1%', '26%', '100%', '100%', '1%未満']);
    expect(([0, 1, 2, 3] as const).map(levelText)).toEqual(['10%未満', '10%以上', '25%以上', '50%以上']);
  });
  it('段は、字と、いつも合う', () => {
    const from = [0, 10, 25, 50];
    for (let all = 3; all <= 60; all++) {
      for (let some = 1; some <= all; some++) {
        const [text, level] = [shareText(some / all), levelOf(some / all)];
        expect(level, `${some}/${all} ${text}`).toBe(from.findLastIndex((least) => parseInt(text, 10) >= least));
      }
    }
  });

  const random = randomOf(9);
  const uses = scattered(700, 5).map(({ x, y }): Use => ({ x, y, floor: null, share: random() }));
  const placing = placeUses(uses);
  const sorted = uses.toSorted((a, b) => b.share - a.share);
  /** 遅い手本：端から全部を見て、もっと使われている場所が、`apart` より近くに無いもの。使われていないものから。 */
  const slowly = (step: number, apart: number): Use[] => sorted.filter((one, at) => sorted.slice(0, at).every(({ x, y }) => Math.hypot(one.x - x, one.y - y) * scaleOf(step) >= apart)).reverse();
  const spots = (some: readonly { readonly x: number; readonly y: number; readonly share: number }[]) => some.map(({ x, y, share }) => [x, y, share]);
  it('近くに、もっと使われている場所があるものは、出さない。描く順は、使われているほうが上で、字は、どの印よりも上', () => {
    for (const step of [-2.75, -2, -1.5]) {
      const found = allIn(placing.far.at(step, always));
      expect(spots(found)).toEqual(spots(slowly(step, APART.mark)));
      expect([found.some(({ isTag }) => isTag), found.length < uses.length]).toEqual([false, true]);
    }
    for (const step of [-1.25, 0]) {
      const found = allIn(placing.near.at(step, always));
      const [marks, tags] = [slowly(step, APART.mark), slowly(step, APART.tag)];
      expect([spots(found), found.map(({ isTag }) => isTag)]).toEqual([spots([...marks, ...tags]), [...marks.map(() => false), ...tags.map(() => true)]]);
      expect(tags.length).toBeLessThan(marks.length);
    }
  });
  it('寄っても、減らない（印も、字も）。段が替わっても、同じ物のまま', () => {
    let [before, most] = [new Set<PlacedUse>(), 0];
    for (const step of [...FAR, ...NEAR].map(stepOf)) {
      const found = new Set(allIn((step < FROM.icons ? placing.far : placing.near).at(step, always)));
      expect([...before].filter((one) => !found.has(one)), `${step}`).toEqual([]);
      most = Math.max(most, found.size - before.size);
      before = found;
    }
    expect(most).toBeGreaterThan(10);
  });
  it('階を選んでいるあいだは、その階のものだけ。地上では、全部', () => {
    const [ground, cave] = [{ floor: null }, { floor: '9' }];
    expect([isOnFloor(ground, null), isOnFloor(cave, null), isOnFloor(ground, '9'), isOnFloor(cave, '9'), isOnFloor(cave, '8')]).toEqual([true, true, false, true, false]);
  });
});
