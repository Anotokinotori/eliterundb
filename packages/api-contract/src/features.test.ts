import { expect, test } from 'vitest';
import { API_FEATURES } from './features.ts';

// 機能の名前は、数える・止めるときの単位（DK-0064）。名前は外に出る。

test('機能の名前は、1つ以上あり、重ならない', () => {
  expect(API_FEATURES.length).toBeGreaterThan(0);
  expect(new Set(API_FEATURES).size).toBe(API_FEATURES.length);
});

test('機能の名前は、小文字と - だけ（- は、語のあいだにだけ）', () => {
  for (const feature of API_FEATURES) expect(feature).toMatch(/^[a-z]+(?:-[a-z]+)*$/);
});

test('機能の名前は、64 字まで（数える先の、名前の欄に収まる。DK-0066）', () => {
  for (const feature of API_FEATURES) expect(feature.length).toBeLessThanOrEqual(64);
});
