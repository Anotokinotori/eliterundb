import { expect, test } from 'vitest';
import { deviceTraitsOf } from './device.ts';

const PHONE = { kind: 'phone', system: 'android', browser: 'chrome' };

test('決めた言葉だけを読む。知らない言葉・文字でない値・欠けた欄は、その欄だけが分からない', () => {
  expect(deviceTraitsOf(PHONE)).toStrictEqual(PHONE);
  for (const other of ['watch', 'Phone', '', 1, null, undefined, ['phone'], { phone: 1 }]) expect(deviceTraitsOf({ ...PHONE, kind: other })).toStrictEqual({ ...PHONE, kind: null });
  expect(deviceTraitsOf({ system: 'windows' })).toStrictEqual({ kind: null, system: 'windows', browser: null });
  expect(deviceTraitsOf({ browser: 'other', name: '書斎のPC' })).toStrictEqual({ kind: null, system: null, browser: 'other' });
});

test('1つも分からなければ、null（手がかりが無いのと、同じ）', () => {
  for (const value of [undefined, null, 'phone', 3, [], ['phone', 'android', 'chrome'], {}, { kind: 'watch', system: 'BeOS', browser: 'x' }]) expect(deviceTraitsOf(value)).toBeNull();
});
