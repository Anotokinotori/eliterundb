import { expect, test } from 'vitest';
import { type Look, shifted } from './steady.ts';

const put = (x: number, y: number, sent: number) => ({ laid: { x, y }, seen: { x, y: y - sent } });
/** y：送った位置。places：ページの中の場所。 */
const at = (y: number, most: number, places: Record<string, [x: number, y: number]>): Look<string> => ({ scrolls: [{ y, most }], places: new Map(Object.entries(places).map(([key, [x, top]]) => [key, put(x, top, y)])) });

test('送っただけでは、動いたとみない。上が増えたら、動いた', () => {
  const before = at(0, 900, { a: [10, 300], b: [10, 420] });
  expect(shifted(before, at(700, 900, { a: [10, 300], b: [10, 420] }))).toEqual([]);
  expect(shifted(before, at(0, 940, { a: [10, 340], b: [10, 460] }))).toEqual(['a', 'b']);
  expect(shifted(before, at(0, 900, { a: [10, 300], b: [24, 420] }))).toEqual(['b']);
});

test('上が増えても、ブラウザが送りを合わせて、画面の上では動いていなければ、数えない', () => {
  expect(shifted(at(300, 900, { a: [10, 400] }), at(372, 972, { a: [10, 472] }))).toEqual([]);
  expect(shifted(at(300, 900, { a: [10, 400] }), at(330, 972, { a: [10, 472] }))).toEqual(['a']);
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
  const page = { y: 0, most: 0 };
  const [far, near] = [900, 700].map((y) => ({ scrolls: [page, { y, most: y }], places: new Map([['a', put(10, 300, y)]]) })) as unknown as [Look<string>, Look<string>];
  expect(shifted(far, near)).toEqual(['a']);
});
