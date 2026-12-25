import { describe, expect, it } from 'vitest';
import { gather, type Gathered, type Mark } from './gather.ts';

// 点を、近いものどうしまとめる計算（DK-0167）。

const R = 30;
const at = (of: number, x: number, y: number): Mark => ({ x, y, of });
const sorted = (places: readonly Gathered[]) => places.map(({ x, y, of }) => ({ x, y, of: [...of].sort((a, b) => a - b) }));

/** 決まった種の、でたらめな数（0 以上 1 未満）。 */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
}
const shuffled = <T>(all: readonly T[], next: () => number): T[] => all.map((one) => [next(), one] as const).sort(([a], [b]) => a - b).map(([, one]) => one);

/** 同じ決まりを、そのまま書いたもの：毎回、全部の候補を、全部の点から数え直す。 */
function plainly(marks: readonly Mark[], weights: readonly number[], radius: number): Gathered[] {
  const side = radius / 2;
  const mean = (points: readonly Mark[]) => {
    const all = points.reduce((sum, point) => sum + (weights[point.of] ?? 0), 0);
    const of = (axis: 'x' | 'y') => points.reduce((sum, point) => sum + (weights[point.of] ?? 0) * point[axis], 0) / all;
    return { x: of('x'), y: of('y') };
  };
  const cellOf = ({ x, y }: Mark) => `${Math.floor(x / side)} ${Math.floor(y / side)}`;
  const centers = [...new Set(marks.map(cellOf))].map((cell) => mean(marks.filter((mark) => cellOf(mark) === cell)));
  const places: Gathered[] = [];
  for (let left = [...marks]; left.length > 0; ) {
    const around = ({ x, y }: { x: number; y: number }) => left.filter((point) => (point.x - x) ** 2 + (point.y - y) ** 2 <= radius ** 2);
    const weight = (center: { x: number; y: number }) => [...new Set(around(center).map(({ of }) => of))].reduce((sum, of) => sum + (weights[of] ?? 0), 0);
    const [best] = centers.map((center) => ({ ...center, weight: weight(center) })).sort((a, b) => b.weight - a.weight || a.x - b.x || a.y - b.y);
    if (best === undefined) break;
    const points = around(best);
    const { x, y } = mean(points);
    places.push({ x: Math.round(x) + 0, y: Math.round(y) + 0, of: [...new Set(points.map(({ of }) => of))] });
    left = left.filter((point) => !points.includes(point));
  }
  return places;
}

describe('点を、場所にまとめる', () => {
  it('近い点は1つ、遠い点は別の場所。位置は、重みの付いた平均。1人の持ち主は、点がいくつあっても1回', () => {
    expect(sorted(gather([at(0, 100, 100), at(1, 110, 100), at(1, 112, 104), at(2, 500, 500)], [1, 3, 2], R))).toStrictEqual([
      // (100 + 3×110 + 3×112) / 7 ＝ 109.4、(100 + 300 + 312) / 7 ＝ 101.7
      { x: 109, y: 102, of: [0, 1] },
      { x: 500, y: 500, of: [2] },
    ]);
    expect(gather([], [], R)).toStrictEqual([]);
  });

  it('ちょうど `radius` の点は入り、それより遠い点は入らない', () => {
    // 重い持ち主の点が、中心になる。
    expect(sorted(gather([at(0, 0, 0), at(1, 30, 0), at(2, 0, 31)], [9, 1, 1], R))).toStrictEqual([
      { x: 3, y: 0, of: [0, 1] },
      { x: 0, y: 31, of: [2] },
    ]);
  });

  it('先にまとめた場所の点は、次の場所の重みに、数えない', () => {
    // 中心は 0。35 の点（重み 1）のまわりには、はじめは 0 の近くの点も入るが、残るのは、60 の近くの点だけ。
    const marks = [at(0, 0, 0), at(1, 6, 0), at(2, 35, 0), at(3, 64, 0), at(4, 66, 0)];
    expect(sorted(gather(marks, [5, 5, 1, 2, 2], R))).toStrictEqual([
      { x: 3, y: 0, of: [0, 1] },
      { x: 59, y: 0, of: [2, 3, 4] },
    ]);
  });

  it('負の座標・地図の端の、大きな座標でも、同じ形にまとまる', () => {
    for (const [x, y] of [[0, 0], [-4_321, 87], [9_999_900, -9_999_900], [-9_999_990, 9_999_900]] as const) {
      const [place, ...more] = gather([at(0, x, y), at(1, x + 10, y + 20)], [1, 1], R);
      expect([place?.x, place?.y, more], `${x} ${y}`).toStrictEqual([x + 5, y + 10, []]);
    }
  });

  it('でたらめな点で：そのまま書いた計算と同じ。渡す順を混ぜても同じ。どの点も、ちょうど1つの場所に入る', () => {
    let crowded = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const next = random(seed);
      const weights = Array.from({ length: 1 + Math.floor(next() * 12) }, () => 1 + Math.floor(next() * 5));
      const width = 60 + next() * 300;
      const marks = Array.from({ length: Math.floor(next() * 80) }, () => at(Math.floor(next() * weights.length), Math.floor((next() - 0.5) * width), Math.floor((next() - 0.5) * width)));
      const places = gather(marks, weights, R);
      expect(sorted(places), String(seed)).toStrictEqual(sorted(plainly(marks, weights, R)));
      expect(sorted(gather(shuffled(marks, next), weights, R)), String(seed)).toStrictEqual(sorted(places));
      if (places.length > 1 && places.length < marks.length) crowded++;
    }
    expect(crowded).toBeGreaterThan(40);
  });
});
