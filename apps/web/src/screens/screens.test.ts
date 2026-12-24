import { SHEETS } from '@eliterundb/domain';
import { expect, test } from 'vitest';
import { SHEET_PARTS } from './screens.ts';

test('住所の表にある入れ物には、どれも中身があり、表に無い中身は、無い', () => {
  expect(Object.keys(SHEET_PARTS).sort()).toEqual(Object.keys(SHEETS).sort());
});
