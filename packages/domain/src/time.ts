// 時刻・長さ・実走の日付（DK-0035）。
//
// - 時刻は、UTC の 1970-01-01 からのミリ秒（整数）。場所や夏時間に左右されない。
// - 長さは、ミリ秒（整数・0 以上）。秒の小数で持たない（足し引きで、端数がずれないように）。丸めるのは、出すときだけ。
// - 実走の日付は、日本時間の朝5時で切り替わる（GTM-DEC-0004・TIME-DEC-0024）。朝5時より前は、前の日に入る。
//   日本時間には夏時間が無いので、足し引きだけで決まる。
// - 扱う幅は、2000年から2999年まで。打ち間違いや壊れた値を止めるための幅で、製品の決まりではない。
//   この幅の中では、下の関数は、どれも必ず答えを返し、互いに食い違わない。
import { z } from 'zod';

/** 1日の長さ（ミリ秒）。 */
export const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** 日本時間（UTC より9時間早い）の朝5時は、UTC の前の日の20時。日付を出すときは、時刻に4時間を足して、UTC の日付を読む。 */
const RUN_DATE_SHIFT_MS = (9 - 5) * HOUR_MS;

/** 扱う、いちばん古い実走の日付と、いちばん新しい実走の日付。 */
export const MIN_RUN_DATE = '2000-01-01';
export const MAX_RUN_DATE = '2999-12-31';
const MIN_EPOCH_MS = Date.UTC(2000, 0, 1) - RUN_DATE_SHIFT_MS;
const MAX_EPOCH_MS = Date.UTC(3000, 0, 1) - RUN_DATE_SHIFT_MS - 1;

/** 時刻。UTC の 1970-01-01 からのミリ秒。 */
export const epochMsSchema = z.int().min(MIN_EPOCH_MS).max(MAX_EPOCH_MS).brand<'EpochMs'>();
export type EpochMs = z.infer<typeof epochMsSchema>;

/** 扱う幅の中の時刻か。確かめの途中（幅の外の値が来うる所）で、下の関数を呼ぶ前に使う。 */
export function isEpochMs(value: number): value is EpochMs {
  return Number.isInteger(value) && value >= MIN_EPOCH_MS && value <= MAX_EPOCH_MS;
}

/** 長さ。ミリ秒。実走1回の中の長さなので、1日より短い。 */
export const durationMsSchema = z.int().min(0).max(DAY_MS - 1).brand<'DurationMs'>();
export type DurationMs = z.infer<typeof durationMsSchema>;

/** 実走の日付（`YYYY-MM-DD`）。日本時間の朝5時から、次の朝5時の手前までが、1日。 */
export const runDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((text) => isCalendarDate(text) && text >= MIN_RUN_DATE && text <= MAX_RUN_DATE)
  .brand<'RunDate'>();
export type RunDate = z.infer<typeof runDateSchema>;

function isCalendarDate(text: string): boolean {
  const ms = Date.parse(`${text}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === text;
}

/** その時刻が入る、実走の日付。 */
export function runDateOf(at: EpochMs): RunDate {
  const days = Math.floor((at + RUN_DATE_SHIFT_MS) / DAY_MS);
  return new Date(days * DAY_MS).toISOString().slice(0, 10) as RunDate;
}

/** 実走の日付が始まる時刻（その日の、日本時間の朝5時）。 */
export function runDateStart(date: RunDate): EpochMs {
  return (Date.parse(`${date}T00:00:00Z`) - RUN_DATE_SHIFT_MS) as EpochMs;
}

/** 実走の日付の、最後の時刻（次の日の、日本時間の朝5時の、1ミリ秒前）。 */
export function runDateLast(date: RunDate): EpochMs {
  return (runDateStart(date) + DAY_MS - 1) as EpochMs;
}
