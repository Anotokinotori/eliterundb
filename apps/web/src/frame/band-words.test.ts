import { expect, test } from 'vitest';
import type { Busy } from '../app/status.ts';
import { backWord, stoppedWords, whenWord } from './band-words.ts';

const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();

test.each([
  [at(25, 9, 1), at(25, 1), '朝9時ごろ'],
  [at(26, 9, 1), at(25, 13), 'あすの朝9時ごろ'],
  [at(25, 8, 58), at(25, 1), '朝9時ごろ'],
  [at(25, 17), at(25, 13), '17時ごろ'],
  [at(26, 0, 1), at(25, 13), 'あすの0時ごろ'],
])('戻る見込み', (back, now, word) => {
  expect(backWord({ back }, now)).toBe(word);
});

test('止まっている物：まだ無い画面のことは、言わない', () => {
  const all: Busy['parts'] = ['shown', 'login', 'sync', 'submit', 'ai'];
  expect(stoppedWords(all, () => false)).toBe('ログイン・同期');
  expect(stoppedWords(all, () => true)).toBe('公開記録・ログイン・同期・記録の申請・AI相談');
  expect(stoppedWords(all, (page) => page === 'home')).toBe('公開記録・ログイン・同期');
  expect(stoppedWords(['submit'], () => false)).toBe('');
});

test('いつの知らせか', () => {
  expect(whenWord(at(5, 9, 4))).toBe('12月5日 9:04');
});
