import type { RouteStop } from '@eliterundb/domain';
import { describe, expect, it } from 'vitest';
import { randomOf } from './fakes.ts';
import { arrowsOn, clipped, countedIn, countSide, isMovable, legAt, mainMap, movedTo, routeBox, type RouteShape, segmentsOf, shapeOf, type ShapeInput, STEP_SIDE, stopAt, stopName, type Stop } from './route-shape.ts';
import { scaleOf } from './view.ts';

// ルートの線と地点の計算（DK-0188〜DK-0191）。

const at = (x: number, y: number, map = '1', floor: string | null = null) => ({ map, floor, x, y });
const warp = (id: string, where = at(0, 0), name: string | null = null) => ({ kind: 'warp', warp: id, at: where, name }) as unknown as RouteStop;
const group = (where: ReturnType<typeof at>, plannedCount = 1, name: string | null = null) => ({ kind: 'enemyGroup', at: where, name, plannedCount }) as unknown as RouteStop;
const via = (where: ReturnType<typeof at>) => ({ kind: 'via', at: where }) as unknown as RouteStop;
const shape = (stops: readonly RouteStop[], more: Partial<ShapeInput> = {}): RouteShape => shapeOf({ stops, map: '1', floor: null, range: null, next: null, chosen: null, warps: null, ...more });

/** 3つの区間：1（曲がり目つき）・2・3（1と同じワープから）。 */
const THREE = [warp('a'), group(at(100, 0), 3), via(at(100, 100)), group(at(200, 100), 5), warp('b', at(500, 0)), group(at(600, 0), 2), warp('a'), group(at(0, -300), 9)];
const numbers = (all: readonly number[]): number[] => all.toSorted((a, b) => a - b);
const of = ({ stops }: RouteShape, stop: number): Stop => stops.find((one) => one.at === stop) as Stop;

describe('線と地点', () => {
  it('次の点がワープなら飛ぶ線、ほかは歩く線。向きは、点の列の順', () => {
    const { legs } = shape(THREE);
    expect(legs.map(({ kind, after, segment }) => `${after} ${kind} ${segment}`)).toEqual(['0 walk 0', '1 walk 0', '2 walk 0', '3 warp 1', '4 walk 1', '5 warp 2', '6 walk 2']);
    expect(legs[3]).toMatchObject({ from: { x: 200, y: 100 }, to: { x: 500, y: 0 } });
  });
  it('先頭がワープでなければ、はじめの区間は、ワープ無しで始まる', () => {
    expect(segmentsOf([group(at(0, 0)), warp('a'), group(at(1, 1))])).toEqual([0, 1, 1]);
    expect(segmentsOf([warp('a'), group(at(1, 1))])).toEqual([0, 0]);
    expect(shape([])).toEqual({ stops: [], legs: [], doors: [] });
  });
  it('選んだ区間だけが強い。飛ぶ線は、両側の区間の、弱いほうに合わせる', () => {
    const tones = (more: Partial<ShapeInput>) => shape(THREE, more).legs.map(({ tone }) => tone[0]).join('');
    expect(tones({})).toBe('ppppppp');
    expect(tones({ range: { first: 0, last: 0 } })).toBe('sssdddd');
    // 続いた区間なら、あいだの飛ぶ線も。
    expect(tones({ range: { first: 0, last: 1 } })).toBe('sssssdd');
    // 走っているとき：いまの区間が強く、次の区間は、弱くしない。
    expect(tones({ range: { first: 1, last: 1 }, next: 2 })).toBe('ddddspp');
    expect(shape(THREE, { range: { first: 1, last: 1 }, next: 2 }).stops.map((one) => [one.at, one.tone[0]])).toEqual([[3, 'd'], [2, 'd'], [1, 'd'], [0, 'd'], [7, 'p'], [6, 'p'], [5, 's'], [4, 's']]);
  });
  it('重なる順：選んだ地点 → 強い区間 → 区間の番号 → 番号の小さいもの', () => {
    const top = (more: Partial<ShapeInput>) => shape(THREE, more).stops.map((one) => one.at).toReversed();
    expect(top({})).toEqual([0, 4, 6, 1, 2, 3, 5, 7]);
    expect(top({ range: { first: 1, last: 1 }, chosen: 7 })).toEqual([7, 4, 5, 0, 6, 1, 2, 3]);
    // 階を選んでいれば、その階のものが、ほかの階のものより上。
    const floors = [group(at(0, 0)), group(at(0, 0, '1', '10')), warp('a')];
    expect(shape(floors, { floor: '10' }).stops.map((one) => one.at)).toEqual([0, 2, 1]);
  });
  it('いま見ている地図の分だけ。続きがほかの地図にある所は、出る所と、入る所が分かる', () => {
    const stops = [warp('a'), group(at(100, 0)), warp('x', at(9, 9, '3')), group(at(90, 9, '3')), warp('b', at(500, 0)), group(at(600, 0))];
    const one = shape(stops);
    expect([numbers(one.stops.map((stop) => stop.at)), one.legs.map(({ after }) => after)]).toEqual([[0, 1, 4, 5], [0, 4]]);
    expect(one.doors.map(({ at: stop, map, isOut, segment, x }) => [stop, map, isOut, segment, x])).toEqual([[1, '3', true, 1, 100], [4, '3', false, 2, 500]]);
    const three = shape(stops, { map: '3', range: { first: 0, last: 1 } });
    expect([three.legs.map(({ after }) => after), three.doors.map(({ map, isOut, tone }) => [map, isOut, tone])]).toEqual([[2], [['1', false, 'strong'], ['1', true, 'dim']]]);
    expect(shape(stops, { map: '9' })).toEqual({ stops: [], legs: [], doors: [] });
  });
  it('階を選んでいるときは、ほかの階の点と、そこへ続く線が弱い。地上では、どれも弱くない', () => {
    const stops = [warp('a'), group(at(1, 0, '1', '10')), group(at(2, 0, '1', '10')), group(at(3, 0, '1', '11'))];
    const offs = (floor: string | null) => [numbers(shape(stops, { floor }).stops.filter(({ isOff }) => isOff).map((one) => one.at)), shape(stops, { floor }).legs.map(({ isOff }) => isOff)];
    expect(offs('10')).toEqual([[0, 3], [true, false, true]]);
    expect(offs(null)).toEqual([[], [false, false, false]]);
  });
  it('ワープは、いまの地図のデータの場所に。データから消えたものは、写しの場所に、それと分かる形で。まだ分からないあいだは、消えたことにしない', () => {
    const stops = [warp('a', at(1, 1)), group(at(50, 50)), warp('gone', at(7, 7))];
    const known = shape(stops, { warps: new Map([['a', { x: 30, y: 40 }]]) });
    expect([of(known, 0), of(known, 2)]).toMatchObject([{ x: 30, y: 40, isGone: false }, { x: 7, y: 7, isGone: true }]);
    expect(known.legs[0]?.from).toEqual({ x: 30, y: 40 });
    expect([of(shape(stops), 0), of(shape(stops), 2)]).toMatchObject([{ x: 1, isGone: false }, { x: 7, isGone: false }]);
  });
  it('同じワープから始まる区間は、横に並ぶ。引っ張っている点は、線も一緒に動く', () => {
    expect([0, 4, 6].map((stop) => of(shape(THREE), stop).dx)).toEqual([0, 0, 26]);
    // 数えるのは、同じ場所の、ワープだけ。
    const apart = shape([group(at(0, 0)), group(at(0, 0)), warp('a'), warp('b', at(0, 50))]);
    expect([2, 3].map((stop) => of(apart, stop).dx)).toEqual([0, 0]);
    const moved = shape(THREE, { moved: { stop: 1, spot: { x: 7, y: 8 } } });
    expect([of(moved, 1).x, moved.legs[0]?.to, moved.legs[1]?.from]).toEqual([7, { x: 7, y: 8 }, { x: 7, y: 8 }]);
  });
  it('1つの区間だけの形：ほかの区間は、線も、並べる場所も、取らない', () => {
    const third = shape(THREE, { only: { first: 2, last: 2 } });
    expect([third.stops.map((one) => [one.at, one.dx, one.tone, one.segment]), third.legs.map(({ after }) => after)]).toEqual([[[7, 0, 'plain', 2], [6, 0, 'plain', 2]], [6]]);
    expect(shape(THREE, { only: { first: 0, last: 1 } }).legs.map(({ after }) => after)).toEqual([0, 1, 2, 3, 4]);
  });
  it('見せる広さは、その地図の、その区間の分。点の多い地図が、主の地図', () => {
    const stops = [...THREE, warp('x', at(9, 9, '3'))];
    expect([routeBox(stops, '1'), routeBox(stops, '1', { first: 1, last: 1 }), routeBox(stops, '2')]).toEqual([[0, -300, 600, 100], [500, 0, 600, 0], null]);
    expect([mainMap(stops), mainMap(stops, { first: 3, last: 3 }), mainMap([])]).toEqual(['1', '3', null]);
    expect(mainMap([group(at(0, 0, '2')), group(at(0, 0, '1'))]), '同じ数なら、先に出てくる地図').toBe('2');
  });
});

describe('混み合ったとき', () => {
  const near = [warp('a'), group(at(10, 0), 1), group(at(100, 0), 2), group(at(110, 0), 3), group(at(400, 0), 4)];
  const counted = (zoom: number, more: Partial<ShapeInput> = {}, unit = 1) => numbers([...countedIn(shape(near, more), zoom, unit)]);
  it('区間の番号とも、先に選んだ数とも、重ならないものだけに、数が出る', () => {
    expect([counted(-3.25), counted(-2.75), counted(-1), counted(0), counted(1), counted(2)]).toEqual([[], [4], [2, 4], [2, 4], [2, 4], [1, 2, 3, 4]]);
    // 同じ段のあいだは、替わらない。字を大きくしていれば、もっと寄ってから。
    expect([counted(-2.76), counted(1.99), counted(2, {}, 2)]).toEqual([counted(-3), counted(1.75), counted(1)]);
  });
  it('選んだ区間の数は、引いても出る。選んだ地点の数は、いつも出て、まわりがよける', () => {
    expect(counted(-3.5, { range: { first: 0, last: 0 } })).toEqual([4]);
    expect(counted(0, { chosen: 3 })).toEqual([3, 4]);
    expect(counted(-5, { chosen: 1 })).toEqual([1]);
  });
  it('横に並べた番号とも、重ならない。3桁の丸は、大きい分だけ、離れてから', () => {
    const beside = (x: number, count = 1) => [...countedIn(shape([warp('a'), warp('a'), group(at(x, 0), count)]), 0, 1)];
    expect([beside(40), beside(52), beside(52, 100), beside(56, 100)]).toEqual([[], [2], [], [2]]);
  });
  it.each([1, 2, 3, 4])('でたらめに置いても、数どうしも、区間の番号とも、重ならない（種 %i）', (seed) => {
    const random = randomOf(seed);
    const stops = Array.from({ length: 200 }, (_, i) => (i % 5 === 0 ? warp(`${i}`, at(random() * 3000, random() * 3000)) : group(at(random() * 3000, random() * 3000), Math.floor(random() * 200))));
    for (const zoom of [-2.9, -1.3, 0, 0.8]) {
      const all = shape(stops);
      const shown = countedIn(all, zoom, 1);
      const round = all.stops.filter((one) => shown.has(one.at));
      expect(shown.size).toBeGreaterThan(0);
      const others = all.stops.filter((one) => one.kind === 'warp' || shown.has(one.at));
      for (const a of round) for (const b of others) if (a !== b) expect(Math.hypot(a.x - b.x, a.y - b.y) * scaleOf(zoom)).toBeGreaterThanOrEqual(countSide(a.count) / 2 + (b.kind === 'warp' ? STEP_SIDE : countSide(b.count)) / 2 - 1e-6);
    }
  });
});

describe('線の、見える分', () => {
  it('枠の中の分だけに切る。枠を横切らなければ、無い', () => {
    const box = [0, 0, 100, 100] as const;
    expect(clipped({ x: -100, y: 50 }, { x: 300, y: 50 }, box)).toEqual([0.25, 0.5]);
    expect(clipped({ x: 10, y: 10 }, { x: 20, y: 90 }, box)).toEqual([0, 1]);
    expect(clipped({ x: 50, y: 200 }, { x: 50, y: 0 }, box)).toEqual([0.5, 1]);
    expect([clipped({ x: -10, y: 50 }, { x: -10, y: 60 }, box), clipped({ x: -50, y: 20 }, { x: 20, y: -50 }, box), clipped({ x: 200, y: 0 }, { x: 300, y: 0 }, box)]).toEqual([null, null, null]);
  });
  it('向きの印は、短い線では真ん中に1つ、長い線では同じ間で、端の地点からは離して置く。短すぎれば、無い', () => {
    expect([[...arrowsOn(49)], [...arrowsOn(60)], [...arrowsOn(200)], [...arrowsOn(600)]]).toEqual([[], [30], [85], [85, 255, 425]]);
    // 見えている分だけ数えても、同じ所に来る。
    expect([...arrowsOn(100_000, [50_000, 50_300])]).toEqual([...arrowsOn(100_000)].filter((one) => one >= 50_000 && one <= 50_300));
  });
});

describe('押した所', () => {
  const place = ({ x, y }: { x: number; y: number }) => ({ x: x + 500, y: y + 500 });
  const all = shape(THREE, { range: { first: 2, last: 2 } });
  const stop = (x: number, y: number, isTouch = false) => stopAt(all, { x: 500 + x, y: 500 + y }, place, 1, isTouch, ({ kind }) => (kind === 'via' ? 0 : 13))?.at ?? null;
  const leg = (x: number, y: number, isTouch = false) => legAt(all, { x: 500 + x, y: 500 + y }, place, 1, isTouch)?.after ?? null;
  it('形の上なら、いちばん上のもの。指なら、44px まで受けて、近いもの', () => {
    expect([stop(100, 0), stop(112, 0), stop(115, 0), stop(121, 0, true), stop(123, 0, true)]).toEqual([1, 1, null, 1, null]);
    // 同じワープの2つめは、ずらして描いた所。描いていないものは、押せない。
    expect([stop(0, 0), stop(26, 0), stop(100, 100), stop(100, 100, true)]).toEqual([0, 6, null, null]);
    // 重なる所。形の外を指で押したときは、上かどうかより、近さ。
    const pair = shape([group(at(0, 0)), group(at(10, 0))]);
    const both = (x: number, y: number, isTouch = false) => stopAt(pair, { x: 500 + x, y: 500 + y }, place, 1, isTouch, () => 13)?.at;
    expect([both(5, 0), both(2, 15, true), both(8, 15, true)]).toEqual([0, 0, 1]);
    // 区間の番号は、菱形。横に並べた2つめの、見えている左の角は、2つめ。斜め外は、どれでもない。
    const beside = (x: number, y: number) => stopAt(shape([warp('a'), warp('a')]), { x: 500 + x, y: 500 + y }, place, 1, false, () => 19)?.at ?? null;
    expect([beside(13, 0), beside(15, 5), beside(12, 12), beside(26, 18)]).toEqual([0, 1, null, 1]);
    // 印を2倍にしたとき：並べた間も、当たる所も、2倍。指なら、22px より外でも、菱形の角までの長さの中。
    const large = (x: number, y: number, isTouch = false) => stopAt(shape([warp('a'), warp('a')]), { x: 500 + x, y: 500 + y }, place, 2, isTouch, () => 19)?.at ?? null;
    expect([large(82, 0), large(-20, 25), large(-20, 25, true), large(-30, 30, true)]).toEqual([1, null, 0, null]);
  });
  it('線は、いちばん近いもの。重なる所では、強いほう', () => {
    expect([leg(50, 6), leg(50, 12), leg(50, 12, true), leg(50, 30, true), leg(300, 70), leg(0, -200)]).toEqual([0, null, 0, null, 3, 6]);
    const beside = shape([warp('a'), group(at(200, 0)), group(at(200, 5)), group(at(0, 5))]);
    expect([0, 5].map((y) => legAt(beside, { x: 600, y: 500 + y }, place, 1, false)?.after)).toEqual([0, 2]);
    const twice = shape([warp('a'), group(at(200, 0)), warp('a'), group(at(200, 0))], { range: { first: 0, last: 0 } });
    expect(legAt(twice, { x: 600, y: 500 }, place, 1, false)?.after).toBe(0);
    // 強いほうが、あとにあっても。弱いほうが、少しだけ（1px まで）近くても。
    const near = (first: number, y: number) => legAt(shape([warp('a'), group(at(200, 0)), warp('b', at(0, 1)), group(at(200, 1))], { range: { first, last: first } }), { x: 600, y: 500 + y }, place, 1, false)?.after;
    expect([near(1, 0.2), near(0, 0.8)]).toEqual([2, 0]);
    // 印を2倍にしたとき、線は、2倍の太さで受ける。
    expect([1, 2].map((unit) => legAt(all, { x: 550, y: 512 }, place, unit, false)?.after)).toEqual([undefined, 0]);
  });
});

it('動かした先は、小数1桁。地図と階は、そのまま。ワープは、動かせない', () => {
  expect([warp('a'), group(at(0, 0)), via(at(0, 0)), undefined].map(isMovable)).toEqual([false, true, true, false]);
  expect(movedTo(group(at(1, 2, '3', '10')), { x: 5.04, y: -6.27 })).toEqual({ map: '3', floor: '10', x: 5, y: -6.3 });
});
it('読み上げの名前：区間の番号・区間の中での順番・名前・予定の数', () => {
  const stops = [warp('a', at(0, 0), '広場'), group(at(1, 0), 3), group(at(2, 0), 0, '門の前'), warp('b'), via(at(3, 0)), group(at(4, 0), 12)];
  expect(stops.map((_, one) => stopName(stops, one))).toEqual(['区間1の始まり：広場', '区間1の敵地点1（予定3体）', '区間1の敵地点2：門の前（予定0体）', '区間2の始まり', '区間2の曲がり目', '区間2の敵地点1（予定12体）']);
  expect(stopName(stops, 9)).toBe('');
});
