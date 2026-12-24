import { expect, test } from 'vitest';
import { type HeadMove, moveHead } from './head-move.ts';

const START: HeadMove = { y: 0, turn: 0, out: false };
/** 続けて動かしたときの、出入り。 */
const run = (places: number[], max = 5000) => {
  let move = START;
  return places.map((y) => (move = moveHead(move, y, max)).out);
};

test('下へ送ると隠れ、上へ戻すと出る', () => {
  expect(run([300, 600, 580, 560, 700])).toEqual([false, false, true, true, false]);
});

test('少しの動きでは、替えない', () => {
  // 出すほうは 14px、隠すほうは 10px。
  expect(run([600, 587])).toEqual([false, false]);
  expect(run([600, 586])).toEqual([false, true]);
  expect(run([600, 500, 509])).toEqual([false, true, true]);
  expect(run([600, 500, 510])).toEqual([false, true, false]);
});

test('少しずつの動きは、向きが変わった所から数える', () => {
  expect(run([600, 595, 590, 586])).toEqual([false, false, false, true]);
  // 手の震え：行ったり来たりしているあいだは、替えない。
  expect(run([600, 590, 600, 590, 600, 590])).toEqual([false, false, false, false, false, false]);
});

test('いちばん上では、留めない（流れの中にある）', () => {
  expect(run([600, 500, 0])).toEqual([false, true, false]);
  expect(run([600, 500, -40])).toEqual([false, true, false]);
});

test('下の端で跳ね返る分と、中身が短くなって詰まった分は、本人の動きに数えない', () => {
  expect(run([5000, 5080, 5000])).toEqual([false, false, false]);
  expect(moveHead({ y: 4995, turn: 4995, out: true }, 5030, 5000).out).toBe(true); // 端まで 5px。その先は、跳ね返り
  const deep = moveHead(moveHead(START, 3000, 5000), 3100, 5000);
  expect(moveHead(deep, 1000, 1000).out).toBe(false);
  const shown = moveHead(deep, 3000, 5000);
  expect(shown.out).toBe(true);
  expect(moveHead(shown, 1000, 1000).out).toBe(true);
});
