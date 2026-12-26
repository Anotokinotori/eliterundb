import { expect, it } from 'vitest';
import { Fader } from './fader.ts';

// 印の出入り（DK-0179）。

it('決まりが替わったときは、短く重ねて入れ替わる', () => {
  const fader = new Fader<string>();
  fader.step(['a'], false, 0, 100);
  expect(fader.alphaOf('a')).toBe(1);
  expect(fader.step(['b'], true, 1000, 100)).toBe(true);
  expect([fader.alphaOf('a'), fader.alphaOf('b'), fader.leaving()]).toEqual([1, 0, ['a']]);
  expect(fader.step(['b'], false, 1040, 100)).toBe(true);
  expect([fader.alphaOf('a'), fader.alphaOf('b')]).toEqual([expect.closeTo(0.6), expect.closeTo(0.4)]);
  // 途中で戻れば、いまの濃さから戻る。
  expect(fader.step(['a'], true, 1050, 100)).toBe(true);
  expect([fader.alphaOf('a'), fader.leaving()]).toEqual([expect.closeTo(0.5), ['b']]);
  expect(fader.step(['a'], false, 1200, 100)).toBe(false);
  expect([fader.alphaOf('a'), fader.alphaOf('b'), fader.leaving()]).toEqual([1, 0, []]);
});
it('地図を動かして見えたもの・見えなくなったものは、重ねない', () => {
  const fader = new Fader<string>();
  fader.step(['a'], false, 0, 100);
  expect(fader.step(['b'], false, 10, 100)).toBe(false);
  expect([fader.alphaOf('a'), fader.alphaOf('b'), fader.leaving()]).toEqual([0, 1, []]);
});
it('動きを減らす設定では、すぐに入れ替わる。途中で設定が替わっても、残らない', () => {
  const fader = new Fader<string>();
  fader.step(['a'], true, 0, 0);
  expect(fader.step(['b'], true, 10, 0)).toBe(false);
  expect([fader.alphaOf('a'), fader.alphaOf('b')]).toEqual([0, 1]);
  fader.step(['c'], true, 20, 100);
  expect(fader.step(['c'], false, 21, 0)).toBe(false);
  expect([fader.alphaOf('b'), fader.alphaOf('c')]).toEqual([0, 1]);
});
