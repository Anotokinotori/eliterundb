import { runnerNameSchema } from '@eliterundb/domain';
import { describe, expect, test } from 'vitest';
import { jaTrouble, nameIn, romajiTrouble } from './name-trouble.ts';

describe('名前の誤りの文', () => {
  test.each([
    ['', null],
    ['  ', null],
    ['かなで', null],
    [' かなで ', null],
    ['あ'.repeat(12), null],
    ['あ'.repeat(13), '12文字までにしてください'],
    ['🎮'.repeat(12), null],
    ['か\u200Bな', '使えない文字が入っています'],
  ])('日本語名：%j', (text, want) => expect(jaTrouble(text)).toBe(want));

  test.each([
    ['', null],
    ['Kanade', null],
    [' Kanade ', null],
    ["K. a_n'a-1", null],
    ['かなで', '半角の英字で入れてください'],
    ['ＫＡＮＡＤＥ', '半角の英字で入れてください'],
    ['1kanade', '英字で始めてください'],
    ['K'.repeat(17), '16文字までにしてください'],
    ['Ka  nade', '空白は、続けて入れられません'],
  ])('ローマ字：%j', (text, want) => expect(romajiTrouble(text)).toBe(want));

  test('誤りの文が無く、空でもなければ、送れる。送る名前は、前後の空白を落とす', () => {
    const texts = ['', ' ', 'K', ' Kanade ', 'か', '1', 'a b', 'a  b', 'x'.repeat(16), 'x'.repeat(17)];
    for (const ja of texts)
      for (const romaji of texts) {
        const fine = [jaTrouble(ja), romajiTrouble(romaji)].every((one) => one === null) && ja.trim() !== '' && romaji.trim() !== '';
        const name = nameIn({ ja, romaji });
        expect(name !== null, `${ja}/${romaji}`).toBe(fine);
        if (name) expect(runnerNameSchema.parse(name)).toEqual({ ja: ja.trim(), romaji: romaji.trim() });
      }
  });
});
