import { describe, expect, it } from 'vitest';
import { plannedTotal, routeSegments } from './route.ts';
import { stops } from './testing.ts';

describe('ルートの区間は、点の列をワープの所で切ったもの', () => {
  it('先頭のワープは走り出しの場所で、その前に区間は無い', () => {
    expect(routeSegments(stops('W', 3, '.', 2, 'W', 5, 'W', 1, 1))).toEqual([
      { first: 0, last: 3, plannedCount: 5 },
      { first: 4, last: 5, plannedCount: 5 },
      { first: 6, last: 8, plannedCount: 2 },
    ]);
  });

  it('先頭がワープでなければ、最初のワープまでが最初の区間', () => {
    expect(routeSegments(stops(4, 'W', 2))).toEqual([
      { first: 0, last: 0, plannedCount: 4 },
      { first: 1, last: 2, plannedCount: 2 },
    ]);
  });

  it('ワープが続けば、敵群の無い区間ができる', () => {
    expect(routeSegments(stops('W', 1, 'W', 'W', 2)).map((segment) => segment.plannedCount)).toEqual([1, 0, 2]);
  });

  it('区間は、点の列を、重なりも抜けも無く分ける', () => {
    const list = stops(2, '.', 'W', 'W', 3, '.', 'W', 0, 7, 'W');
    const segments = routeSegments(list);
    expect(segments[0]?.first).toBe(0);
    expect(segments.at(-1)?.last).toBe(list.length - 1);
    segments.forEach((segment, index) => {
      if (index > 0) expect(segment.first).toBe((segments[index - 1]?.last ?? Number.NaN) + 1);
    });
    expect(segments.reduce((sum, segment) => sum + segment.plannedCount, 0)).toBe(plannedTotal(list));
  });

  it('点が無ければ区間も無く、ワープが無ければ区間は1つ', () => {
    expect(routeSegments([])).toEqual([]);
    expect(routeSegments(stops(1, '.', 2))).toEqual([{ first: 0, last: 2, plannedCount: 3 }]);
    expect(routeSegments(stops('W'))).toEqual([{ first: 0, last: 0, plannedCount: 0 }]);
  });
});
