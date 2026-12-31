import { expect, test } from 'vitest';
import { areaOf, isArea } from './area.ts';
import type { Box } from './view.ts';

const WHOLE: Box = [-100, -50, 900, 450];

test('どの角から引いても、同じ範囲。整数にそろえる', () => {
  const [a, b] = [{ x: 10.4, y: 20.6 }, { x: 200.5, y: 90.2 }];
  for (const [from, to] of [[a, b], [b, a], [{ x: a.x, y: b.y }, { x: b.x, y: a.y }], [{ x: b.x, y: a.y }, { x: a.x, y: b.y }]] as const) expect(areaOf(from, to, WHOLE)).toEqual([10, 21, 201, 90]);
});
test('地図の外へは、出ない', () => {
  expect(areaOf({ x: -500, y: -500 }, { x: 5000, y: 100 }, WHOLE)).toEqual([-100, -50, 900, 100]);
  // まるごと外を囲んだら、大きさが無くなる（囲んだことにならない）。
  expect(isArea(areaOf({ x: 1000, y: 0 }, { x: 2000, y: 400 }, WHOLE), 2)).toBe(false);
});
test('囲んだとみる大きさは、画面で測る（引いているほど、広い範囲が要る）', () => {
  expect([isArea([0, 0, 16, 400], 0), isArea([0, 0, 15, 400], 0), isArea([0, 0, 16, 400], -1), isArea([0, 0, 8, 8], 1)]).toEqual([true, false, false, true]);
});
