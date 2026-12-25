import { describe, expect, it } from 'vitest';
import { recordSourceSchema, sourceUrl } from './source.ts';

// 記録の出どころ（DK-0162）。

const SOURCE = { site: 'src', id: 'abcd1234', low: true, mavuika: false };

describe('記録の出どころ', () => {
  it('4つの欄が、ちょうどそろったものだけを通す', () => {
    expect(recordSourceSchema.parse(SOURCE)).toStrictEqual(SOURCE);
    const wrong: Record<string, unknown> = {
      欄が足りない: { site: 'src', id: 'abcd1234', low: true },
      知らない欄: { ...SOURCE, name: 'x' },
      知らない場所: { ...SOURCE, site: 'other' },
      大文字: { ...SOURCE, id: 'ABCD1234' },
      短い: { ...SOURCE, id: 'abcd123' },
      長い: { ...SOURCE, id: 'abcd12345' },
      道を含む: { ...SOURCE, id: '../a?b#c' },
      行の終わり: { ...SOURCE, id: 'abcd1234\n' },
      数: { ...SOURCE, low: 1 },
      無い: null,
    };
    for (const [name, value] of Object.entries(wrong)) expect(recordSourceSchema.safeParse(value).success, name).toBe(false);
  });

  it('元のページの URL', () => {
    expect(sourceUrl(recordSourceSchema.parse(SOURCE))).toBe('https://www.speedrun.com/gi_EE/runs/abcd1234');
  });
});
