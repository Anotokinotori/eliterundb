import type { RouteStop } from '@eliterundb/domain';
import { describe, expect, it } from 'vitest';
import { outer, pickName, placeOf, pressLeg, pressOnMap, rangeOf, readPick, type RoutePick, routeThing, rowsOf, WHOLE } from './route-pick.ts';

const at = (x: number, y: number, map = '1', floor: string | null = null) => ({ map, floor, x, y });
/** 区間1：0〜2。区間2：3〜4。区間3：5〜6（別の地図の、地下）。 */
const STOPS = [
  { kind: 'warp', warp: 'a', at: at(0, 0), name: '広場' },
  { kind: 'enemyGroup', at: at(100, 50), name: null, plannedCount: 3 },
  { kind: 'enemyGroup', at: at(200, 0), name: null, plannedCount: 4 },
  { kind: 'warp', warp: 'b', at: at(500, 500), name: null },
  { kind: 'enemyGroup', at: at(600, 500), name: null, plannedCount: 1 },
  { kind: 'warp', warp: 'c', at: at(9, 9, '2', 'b1'), name: null },
  { kind: 'enemyGroup', at: at(19, 9, '2', 'b1'), name: null, plannedCount: 2 },
] as unknown as RouteStop[];
const legs = (first: number, last = first): RoutePick => ({ kind: 'legs', first, last });
const stop = (one: number): RoutePick => ({ kind: 'stop', at: one });
const hit = (kind: 'leg' | 'stop', one: number, segment: number) => ({ kind, at: one, segment });

describe('ルートの中の選び', () => {
  it('地点は、その区間の中。外へは、1つずつ', () => {
    expect([rangeOf(WHOLE, STOPS), rangeOf(legs(0, 2), STOPS), rangeOf(stop(4), STOPS)]).toEqual([null, { first: 0, last: 2 }, { first: 1, last: 1 }]);
    expect([outer(stop(4), STOPS), outer(legs(1), STOPS), outer(WHOLE, STOPS)]).toEqual([legs(1), WHOLE, WHOLE]);
  });

  it('区間を押す：選ぶ・もう1度で全体・ここまで', () => {
    expect(pressLeg(WHOLE, 1, STOPS)).toEqual(legs(1));
    expect(pressLeg(legs(1), 1, STOPS)).toEqual(WHOLE);
    expect(pressLeg(legs(0, 2), 1, STOPS)).toEqual(legs(1));
    expect(pressLeg(legs(1), 2, STOPS, true)).toEqual(legs(1, 2));
    expect(pressLeg(legs(1), 0, STOPS, true)).toEqual(legs(0, 1));
    expect(pressLeg(stop(4), 0, STOPS, true)).toEqual(legs(0, 1));
    expect(pressLeg(WHOLE, 1, STOPS, true)).toEqual(legs(1)); // 始まりが無ければ、そこから
  });

  it('地図で押す：敵の地点は、すぐ。ワープは、先に区間、もう1度で地点、もう1度で区間', () => {
    expect(pressOnMap(WHOLE, hit('stop', 4, 1), STOPS)).toEqual(stop(4));
    expect(pressOnMap(stop(4), hit('stop', 4, 1), STOPS)).toEqual(legs(1));
    expect(pressOnMap(WHOLE, hit('stop', 3, 1), STOPS)).toEqual(legs(1));
    expect(pressOnMap(legs(1), hit('stop', 3, 1), STOPS)).toEqual(stop(3));
    expect(pressOnMap(stop(4), hit('stop', 3, 1), STOPS)).toEqual(stop(3));
    expect(pressOnMap(stop(3), hit('stop', 3, 1), STOPS)).toEqual(legs(1));
    expect(pressOnMap(legs(1), hit('leg', 4, 1), STOPS)).toEqual(WHOLE);
    expect(pressOnMap(legs(0), hit('stop', 4, 1), STOPS, true)).toEqual(legs(0, 1));
  });

  it('覚えにあった選びは、いまの点の列に合うときだけ', () => {
    for (const right of [WHOLE, legs(0, 2), stop(6)]) expect(readPick(JSON.parse(JSON.stringify(right)), STOPS)).toEqual(right);
    for (const wrong of [null, 3, {}, { kind: 'legs' }, legs(0, 3), legs(2, 1), legs(-1, 0), legs(0.5), stop(7), stop(-1), { kind: 'stop', at: '1' }]) expect(readPick(wrong, STOPS)).toBeUndefined();
    for (const same of [legs(0, 2), stop(6)]) expect(readPick(same, STOPS), '描くたびに、作り直さない').toBe(same);
    expect(routeThing('r', '1', STOPS, legs(1)).start).toEqual(legs(1));
    expect(routeThing('r', '1', STOPS, legs(9)).start).toEqual(WHOLE);
  });

  it('見せる所：選んだ所の広さ。階は、どれも同じときだけ', () => {
    expect(placeOf(stop(6), STOPS)).toEqual({ map: '2', box: [19, 9, 19, 9], floor: 'b1' });
    expect(placeOf(legs(0), STOPS)).toEqual({ map: '1', box: [0, 0, 200, 50], floor: null });
    expect(placeOf(legs(2), STOPS)).toMatchObject({ map: '2', floor: 'b1' });
    expect(placeOf(WHOLE, STOPS)?.map).toBe('1');
    expect(placeOf(WHOLE, [])).toBeNull();
    const mixed = STOPS.map((one, i) => (i === 1 ? { ...one, at: { ...one.at, floor: 'b2' } } : one)) as RouteStop[];
    expect(placeOf(legs(0), mixed)).not.toHaveProperty('floor');
  });

  it('板の一覧：地図と同じ順・同じ名前', () => {
    const rows = rowsOf(STOPS);
    expect(rows.map(({ name, plannedCount, stops }) => [name, plannedCount, stops.map((one) => one.at)])).toEqual([
      ['区間1', 7, [0, 1, 2]],
      ['区間2', 1, [3, 4]],
      ['区間3', 2, [5, 6]],
    ]);
    expect(rows[0]?.stops[0]?.name).toContain('広場');
    expect([pickName(WHOLE, STOPS), pickName(legs(1), STOPS), pickName(legs(0, 2), STOPS), pickName(stop(1), STOPS)]).toEqual(['ルートの全体', '区間2', '区間1〜3', rows[0]?.stops[1]?.name]);
  });
});
