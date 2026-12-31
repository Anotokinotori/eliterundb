import { expect, it } from 'vitest';
import { dropped, stepped } from './grip.tsx';

it('板の段：1つずつ。端では、そのまま', () => {
  expect([stepped('half', 1), stepped('half', -1), stepped('full', 1), stepped('low', -1)]).toEqual(['full', 'low', 'full', 'low']);
});
it('引っ張って離す：少しなら戻る。大きく動かしたら、2つ', () => {
  expect([dropped('half', 20, 600), dropped('half', 60, 600), dropped('half', -60, 600)]).toEqual(['half', 'low', 'full']);
  expect([dropped('full', 200, 600), dropped('full', 400, 600), dropped('low', -400, 600), dropped('low', 100, 600)]).toEqual(['half', 'low', 'full', 'low']);
});
