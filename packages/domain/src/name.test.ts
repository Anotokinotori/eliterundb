import { describe, expect, it } from 'vitest';
import { NAME_LIMITS, runnerNameSchema } from './name.ts';

// 走者の名前（DK-0049）。
const paths = (value: unknown) => runnerNameSchema.safeParse(value).error?.issues.map((issue) => issue.path.join('.'));

describe('走者の名前', () => {
  it('日本語名と、ローマ字の、2つ。どちらも要る', () => {
    expect(NAME_LIMITS).toEqual({ ja: 12, romaji: 16 });
    expect(runnerNameSchema.safeParse({ ja: 'かなで', romaji: 'Kanade' }).success).toBe(true);
    expect(runnerNameSchema.safeParse({ ja: 'かなで' }).success).toBe(false);
    expect(runnerNameSchema.safeParse({ romaji: 'Kanade' }).success).toBe(false);
    expect(paths({ ja: 'かなで', romaji: null })).toEqual(['romaji']);
    expect(paths({ ja: null, romaji: 'Kanade' })).toEqual(['ja']);
    expect(runnerNameSchema.safeParse({ ja: 'かなで', romaji: 'Kanade', display: 'ja' }).success).toBe(false);
  });

  it('ローマ字は、半角の英字で始まり、英数字と「. _ \' -」と空白だけ。空白は、続けず、最後に置かない', () => {
    for (const romaji of ['Kanade', 'K', 'k', 'Tsuki 2', "O'Neil", 'a.b_c-d', 'A b c d', 'A .B', 'A -b', "A 'b", 'A _b', 'A 9', 'Zz9', 'A'.repeat(16), 'A b'.padEnd(16, 'c')]) {
      expect(runnerNameSchema.safeParse({ ja: 'かなで', romaji }).success, romaji).toBe(true);
    }
    const refused = [
      '',
      ' Kanade',
      'Kanade ',
      'Ka  nade',
      '1Kanade',
      '_Kanade',
      '.Kanade',
      "'Kanade",
      '-Kanade',
      'かなで',
      'Kanaで',
      'Ｋanade',
      'Kanadé',
      'Kanade!',
      'Ka/nade',
      'Ka@nade',
      'Ka\nnade',
      'Kanade\n',
      'Ka\tnade',
      '<b>',
      'A'.repeat(17),
    ];
    for (const romaji of refused) expect(paths({ ja: 'かなで', romaji }), JSON.stringify(romaji)).toEqual(['romaji']);
  });

  it('長さと文字の、両方が合わなくても、断るのは1回', () => {
    expect(paths({ ja: 'かなで', romaji: '!'.repeat(40) })).toEqual(['romaji']);
    expect(paths({ ja: 'かなで', romaji: `${'A'.repeat(16)} ` })).toEqual(['romaji']);
  });

  it('日本語名は、短い名前の決まり。12 字まで', () => {
    for (const ja of ['かなで', 'カナデ', '奏', 'Kanade', 'かな で', 'あ'.repeat(12), '🌙'.repeat(12)]) {
      expect(runnerNameSchema.safeParse({ ja, romaji: 'Kanade' }).success, ja).toBe(true);
    }
    for (const ja of ['', ' ', ' かなで', 'かなで ', 'あ'.repeat(13), 'か\nな', '​']) {
      expect(paths({ ja, romaji: 'Kanade' }), JSON.stringify(ja)).toEqual(['ja']);
    }
  });
});
