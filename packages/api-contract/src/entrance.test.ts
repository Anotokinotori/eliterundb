import { expect, test } from 'vitest';
import { ENTRANCE, ENTRANCE_MODES } from './entrance.ts';

// 関所の形（DK-0070）。替えるのは、オーナーが決めたときだけ（GTM-DEC-0005@r2・GTM-DEC-0009）。
// 替える前に要るものは、DK-0070 の申し送り（関所の形を替える PR）。

test('関所の形は、3つ（許可つき・鍵だけ・関所なし）', () => {
  expect(ENTRANCE_MODES).toStrictEqual(['approval', 'token', 'open']);
});

test('今の関所の形は、許可つき（替えるときは、ここも、DK-0070 も、一緒に直す）', () => {
  expect(ENTRANCE).toBe('approval');
});
