import { expect, test } from 'vitest';
import { type Look, shifted } from './steady.ts';

const at = (y: number, most: number, places: Record<string, [x: number, y: number]>): Look<string> => ({ y, most, places: new Map(Object.entries(places).map(([key, [x, y]]) => [key, { x, y }])) });

test('送っただけでは、動いたとみない。上が増えたら、動いた', () => {
  const before = at(0, 900, { a: [10, 300], b: [10, 420] });
  expect(shifted(before, at(700, 900, { a: [10, 300], b: [10, 420] }))).toEqual([]);
  expect(shifted(before, at(0, 940, { a: [10, 340], b: [10, 460] }))).toEqual(['a', 'b']);
  expect(shifted(before, at(0, 900, { a: [10, 300], b: [24, 420] }))).toEqual(['b']);
});

test('はじめて見る操作は、数えない。字の丸めほどの違いも、数えない', () => {
  const before = at(0, 900, { a: [10, 300] });
  expect(shifted(before, at(0, 900, { a: [10.4, 300.8], b: [10, 420] }))).toEqual([]);
});

test('下まで送っているときに、下が縮むと、送った位置が戻される：どの操作も、画面の上で動いた', () => {
  const before = at(900, 900, { a: [10, 300] });
  expect(shifted(before, at(700, 700, { a: [10, 300] }))).toEqual(['a']);
  expect(shifted(at(700, 900, { a: [10, 300] }), at(700, 700, { a: [10, 300] }))).toEqual([]);
});
