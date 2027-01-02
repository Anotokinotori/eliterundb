import { expect, test } from 'vitest';
import { type Look, shifted } from './steady.ts';

const at = (y: number, most: number, places: Record<string, [x: number, y: number]>): Look<string> => ({ scrolls: [{ y, most }], places: new Map(Object.entries(places).map(([key, [x, y]]) => [key, { x, y }])) });

test('送っただけでは、動いたとみない。上が増えたら、動いた', () => {
  const before = at(0, 900, { a: [10, 300], b: [10, 420] });
  expect(shifted(before, at(700, 900, { a: [10, 300], b: [10, 420] }))).toEqual([]);
  expect(shifted(before, at(0, 940, { a: [10, 340], b: [10, 460] }))).toEqual(['a', 'b']);
  expect(shifted(before, at(0, 900, { a: [10, 300], b: [24, 420] }))).toEqual(['b']);
});

test('はじめに出た分と、字の丸めほどの違いは、数えない。あとから出た操作は、数える', () => {
  const before = at(0, 900, { a: [10, 300] });
  expect(shifted(at(0, 0, {}), before)).toEqual([]);
  expect(shifted(before, at(0, 900, { a: [10.4, 300.8], b: [10, 420] }))).toEqual(['b']);
});

test('下まで送っているときに、下が縮むと、送った位置が戻される：どの操作も、画面の上で動いた', () => {
  const before = at(900, 900, { a: [10, 300] });
  expect(shifted(before, at(700, 700, { a: [10, 300] }))).toEqual(['a']);
  expect(shifted(at(700, 900, { a: [10, 300] }), at(700, 700, { a: [10, 300] }))).toEqual([]);
  const places = new Map([['a', { x: 10, y: 300 }]]);
  const page = { y: 0, most: 0 };
  expect(shifted({ scrolls: [page, { y: 900, most: 900 }], places }, { scrolls: [page, { y: 700, most: 700 }], places })).toEqual(['a']);
});
