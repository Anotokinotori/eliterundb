import { describe, expect, test } from 'vitest';
import { type Digits, diffText, timeText } from './time-text.ts';

const shown = (ms: number, digits?: Digits) => {
  const { main, rest } = timeText(ms, digits);
  return main + rest;
};

describe('タイム', () => {
  test('見せる桁より下は、切り捨てる', () => {
    expect(shown(1_902_080)).toBe('31:42');
    expect(shown(1_902_999)).toBe('31:42');
    expect(shown(1_902_999, 1)).toBe('31:42.9');
    expect(shown(1_902_999, 2)).toBe('31:42.99');
    expect(shown(59_999)).toBe('0:59');
    expect(shown(60_000)).toBe('1:00');
  });
  test('1時間からは、時間も書く', () => {
    expect(shown(3_599_999)).toBe('59:59');
    expect(shown(3_600_000)).toBe('1:00:00');
    expect(shown(36_065_000)).toBe('10:01:05');
  });
  test('始まるまでの残りは、0 に向かって減る', () => {
    expect(shown(-2000)).toBe('−0:02');
    expect(shown(-1001)).toBe('−0:02');
    expect(shown(-1000)).toBe('−0:01');
    expect(shown(-1)).toBe('−0:01');
    expect(shown(0)).toBe('0:00');
    expect(shown(-500, 2)).toBe('−0:00.50');
  });
  test('読み上げは、時・分・秒で伝える', () => {
    expect(timeText(1_902_080, 2).said).toBe('31分42秒08');
    expect(timeText(1_902_080).said).toBe('31分42秒');
    expect(timeText(7_000).said).toBe('7秒');
    expect(timeText(3_600_000).said).toBe('1時間0分0秒');
    expect(timeText(-2000).said).toBe('マイナス2秒');
  });
});

describe('タイムの差', () => {
  const diff = (ms: number, from: number, digits?: Digits) => {
    const { main, rest } = diffText(ms, from, digits);
    return main + rest;
  };
  test('見えている2つの数の、引き算と同じになる', () => {
    // 元の値の差は 0.2秒でも、見えている数は 1:00 と 0:59。
    expect(diff(60_100, 59_900)).toBe('+0:01');
    // 元の値の差は 0.9秒でも、見えている数は、どちらも 1:00。
    expect(diff(60_000, 60_900)).toBe('±0:00');
    expect(diff(60_000, 60_900, 1)).toBe('−0:00.9');
  });
  test('符号と、読み上げ', () => {
    expect(diff(1_902_080, 1_947_400)).toBe('−0:45');
    expect(diff(4_000_000, 100_000)).toBe('+1:05:00');
    expect(diffText(67_000, 60_000).said).toBe('プラス7秒');
    expect(diffText(60_000, 67_000).said).toBe('マイナス7秒');
    expect(diffText(60_000, 60_000).said).toBe('差なし');
  });
});
