import { describe, expect, it } from 'vitest';
import { jst } from './testing.ts';
import { DAY_MS, epochMsSchema, MAX_RUN_DATE, MIN_RUN_DATE, runDateLast, runDateOf, runDateSchema, runDateStart } from './time.ts';

describe('実走の日付は、日本時間の朝5時で切り替わる', () => {
  it('朝5時の手前は前の日、朝5時ちょうどからその日', () => {
    expect(runDateOf(jst('2026-12-15T04:59:59.999'))).toBe('2026-12-14');
    expect(runDateOf(jst('2026-12-15T05:00:00.000'))).toBe('2026-12-15');
    expect(runDateOf(jst('2026-12-15T23:59:59.999'))).toBe('2026-12-15');
    expect(runDateOf(jst('2026-12-16T00:00:00.000'))).toBe('2026-12-15');
  });

  it('月・年・うるう日をまたいでも同じ', () => {
    expect(runDateOf(jst('2027-01-01T04:59:59.999'))).toBe('2026-12-31');
    expect(runDateOf(jst('2028-03-01T03:00:00.000'))).toBe('2028-02-29');
    expect(runDateOf(jst('2027-03-01T03:00:00.000'))).toBe('2027-02-28');
  });

  it('日付の始まりと終わりは、その日付に入り、すぐ外は隣の日付に入る', () => {
    const date = runDateSchema.parse('2026-12-15');
    const start = runDateStart(date);
    const last = runDateLast(date);
    expect(start).toBe(jst('2026-12-15T05:00:00.000'));
    expect(last - start).toBe(DAY_MS - 1);
    expect(runDateOf(start)).toBe(date);
    expect(runDateOf(last)).toBe(date);
    expect(runDateOf(epochMsSchema.parse(start - 1))).toBe('2026-12-14');
    expect(runDateOf(epochMsSchema.parse(last + 1))).toBe('2026-12-16');
  });

  it('扱う幅の両端でも、日付と時刻が食い違わない', () => {
    for (const text of [MIN_RUN_DATE, MAX_RUN_DATE]) {
      const date = runDateSchema.parse(text);
      expect(runDateOf(epochMsSchema.parse(runDateStart(date)))).toBe(date);
      expect(runDateOf(epochMsSchema.parse(runDateLast(date)))).toBe(date);
    }
    const first = runDateStart(runDateSchema.parse(MIN_RUN_DATE));
    const last = runDateLast(runDateSchema.parse(MAX_RUN_DATE));
    expect(epochMsSchema.safeParse(first - 1).success).toBe(false);
    expect(epochMsSchema.safeParse(last + 1).success).toBe(false);
  });

  it('無い日付と、幅の外の日付は通さない', () => {
    for (const text of ['2026-02-30', '2027-02-29', '2026-13-01', '2026-1-5', '1999-12-31', '3000-01-01', '2026-12-15T00:00']) {
      expect(runDateSchema.safeParse(text).success, text).toBe(false);
    }
    expect(runDateSchema.safeParse('2028-02-29').success).toBe(true);
  });
});
