import { describe, expect, it } from 'vitest';
import { TSURUMI_PATTERNS, TSURUMI_SPOTS, tsurumiLayoutOf, tsurumiLayoutSchema, tsurumiPatternAt } from './tsurumi.ts';

describe('鶴観の配置', () => {
  it('10 文字で、A・B・C だけ', () => {
    expect(TSURUMI_SPOTS).toHaveLength(10);
    for (const text of ['AAAAAAAAAA', 'CBCCCBCCCB', 'ABCABCABCA']) expect(tsurumiLayoutSchema.safeParse(text).success, text).toBe(true);
    for (const text of ['', 'AAAAAAAAA', 'AAAAAAAAAAA', 'aaaaaaaaaa', 'AAAAAAAAAD', 'AAAAAAAAA ', 'AAAAAAAAAA\n', 'ＡAAAAAAAAA']) {
      expect(tsurumiLayoutSchema.safeParse(text).success, JSON.stringify(text)).toBe(false);
    }
    expect(tsurumiLayoutSchema.safeParse(['A']).success).toBe(false);
  });

  it('地点ごとの種類と、行き来できる', () => {
    const layout = tsurumiLayoutSchema.parse('CBCCCBCCCB');
    expect(tsurumiPatternAt(layout, 'A')).toBe('C');
    expect(tsurumiPatternAt(layout, 'B')).toBe('B');
    expect(tsurumiPatternAt(layout, 'J')).toBe('B');
    const patterns = Object.fromEntries(TSURUMI_SPOTS.map((spot) => [spot, tsurumiPatternAt(layout, spot)])) as Parameters<typeof tsurumiLayoutOf>[0];
    expect(tsurumiLayoutOf(patterns)).toBe(layout);
    // 渡した物の、項目の並びの順には、頼らない（地点の名前で引く）。
    const reversed = Object.fromEntries([...TSURUMI_SPOTS].reverse().map((spot) => [spot, patterns[spot]])) as typeof patterns;
    expect(Object.keys(reversed)[0]).toBe('J');
    expect(tsurumiLayoutOf(reversed)).toBe(layout);
    // 全部の組み合わせの数。
    expect(TSURUMI_PATTERNS.length ** TSURUMI_SPOTS.length).toBe(59_049);
  });
});
