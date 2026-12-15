// 実走の形（DK-0037・DK-0040・DK-0045。MEAS-DEC-0004・0005@r3・0009・0018・0020・0021・0024、TIME-DEC-0003・0007・0010・0011・0022・0024）。
//
// - 実走の結果の形は、取り方（PC のアプリの計測・手動の計測・動画に打つ印・手で入れる総タイム）によらず、同じ。
// - タイムは、タイマーを始めた時から止めた時まで。区切りは、始めた時からの長さで持つ。区間の長さは、区切りの差で出すので、
//   区間を足すと、必ず総タイムになる。
// - 区切りは、ロードが始まった瞬間（自動）か、本人がキーを押した瞬間（手動）。ロードの長さは、取れたときだけ持つ。
//   取れなかったものを、実測の値として埋めない。
// - 総タイムも、どの区間も、1ミリ秒以上。長さ0の区間を作る区切り（始めた時ちょうど・止めた時ちょうど・同じ時に2つ）は、
//   断る。0 の区間は、速い記録に見えるため。そういう区切りを落とすのは、計る側の仕事。
// - 実走は、そのとき使ったルートの版を指す。ルート無しの実走（総タイムだけ）もある。
// - 完走か中断か・鶴観の状態・撃破数は、本人が確かめて入れる値。入れていないものは null。
import { z } from 'zod';
import type { Basis } from './basis.ts';
import { teamSchema } from './build.ts';
import { runIdSchema } from './id.ts';
import { routeVersionRefSchema } from './route.ts';
import { labelSchema } from './text.ts';
import { durationMsSchema, epochMsSchema, isEpochMs, runDateOf, runDateSchema } from './time.ts';
import { tsurumiLayoutSchema } from './tsurumi.ts';

/** 入れられる大きさの上限。壊れた値や、大きすぎる値を止めるための幅で、製品の決まりではない。 */
export const RUN_LIMITS = { splits: 1000, cycleLength: 16, kills: 9999 } as const;

/**
 * 区切り。`at` は、タイマーを始めた時からの長さ。
 * `by` は、ロードの検出（`load`）か、本人のキー（`manual`）。
 * `loadMs` は、そこで始まったロードの長さ。取れなかったときと、手動の区切りは null。
 */
export const splitSchema = z
  .strictObject({
    at: durationMsSchema,
    by: z.enum(['load', 'manual']),
    loadMs: durationMsSchema.nullable(),
  })
  .refine((split) => split.by === 'load' || split.loadMs === null, { path: ['loadMs'] });
export type Split = z.infer<typeof splitSchema>;

/** 総タイム。1ミリ秒以上。 */
const totalMsSchema = durationMsSchema.refine((ms) => ms >= 1);

/**
 * タイム。
 * - `total`：総タイムだけ。区切りは取っていない。
 * - `splits`：区切りつき。区切りが0個のこともある（ロードが1回も無い走り）。
 */
export const runTimingSchema = z
  .discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('total'), totalMs: totalMsSchema }),
    z.strictObject({
      kind: z.literal('splits'),
      totalMs: totalMsSchema,
      splits: z.array(splitSchema).max(RUN_LIMITS.splits),
    }),
  ])
  .superRefine((timing, context) => {
    if (timing.kind !== 'splits') return;
    timing.splits.forEach((split, index) => {
      // 区切りは、始めた時と止めた時のあいだに、時の順に、重ならずに並ぶ。ロードは、次の区切り（最後は、止めた時）までに終わる。
      const previous = timing.splits[index - 1]?.at ?? 0;
      const next = timing.splits[index + 1]?.at ?? timing.totalMs;
      if (split.at <= previous || split.at >= timing.totalMs) {
        context.addIssue({ code: 'custom', path: ['splits', index, 'at'], message: 'out of order' });
      } else if (split.loadMs !== null && split.at + split.loadMs > next) {
        context.addIssue({ code: 'custom', path: ['splits', index, 'loadMs'], message: 'overlaps the next split' });
      }
    });
  });
export type RunTiming = z.infer<typeof runTimingSchema>;

/**
 * 鶴観の状態。その実走で、本人が確かめたもの。
 * `cycle` は、その日の周期の呼び方（本人の言葉）。`layout` は、走ったときの、地点ごとの配置（DK-0045）。
 * `entered` は、鶴観に入ったか。`fullRound` は、全部回ったか。
 * どれも、確かめていなければ null。呼び方から配置を決めない。配置から呼び方を決めない。
 */
export const tsurumiCheckSchema = z
  .strictObject({
    cycle: labelSchema(RUN_LIMITS.cycleLength).nullable(),
    layout: tsurumiLayoutSchema.nullable(),
    entered: z.boolean().nullable(),
    fullRound: z.boolean().nullable(),
  })
  .refine((check) => check.fullRound !== true || check.entered === true, { path: ['fullRound'] });
export type TsurumiCheck = z.infer<typeof tsurumiCheckSchema>;

/**
 * 実走。
 * - `date`：実走の日付（日本時間の朝5時で切り替わる）。`startedAt` があれば、そこから決まる日付と同じ。
 * - `startedAt`：タイマーが実際に始まった時刻。タイマーで計った実走（`desktop`・`manual`）は、必ず持つ。
 *   ほかは、日付しか分からないので null。
 * - `route`：使ったルートの版。ルート無しは null。
 * - `outcome`：完走（`finished`）か、中断（`interrupted`）。
 * - `source`：タイムの取り方。計り方で分ける（どの画面で使ったかでは、分けない）。
 *   `desktop` は、PC のアプリの計測（計測のキーを使う。MEAS-DEC-0020）。`manual` は、手動の計測（EXP-DEC-0004。
 *   PC のアプリの中で使っても、こちら）。`video` は、動画に打った印のあいだ。`entered` は、手で入れた総タイム。
 *   区切りの `by: 'manual'`（その区切りを、手で打った）とは別のもの。`desktop` の実走にも、手で打った区切りは入る。
 * - `kills`：その実走で倒した数。本人が入れた値で、ルートの予定敵数とは別。入れていなければ null。
 * - `tsurumi`：鶴観の状態。
 * - `team`：そのときの編成（DK-0040）。残していなければ null。
 */
export const runSchema = z
  .strictObject({
    id: runIdSchema,
    date: runDateSchema,
    startedAt: epochMsSchema.nullable(),
    route: routeVersionRefSchema.nullable(),
    outcome: z.enum(['finished', 'interrupted']),
    source: z.enum(['desktop', 'manual', 'video', 'entered']),
    timing: runTimingSchema,
    kills: z.int().min(0).max(RUN_LIMITS.kills).nullable(),
    tsurumi: tsurumiCheckSchema,
    team: teamSchema.nullable(),
  })
  .refine((run) => (run.source === 'desktop' || run.source === 'manual') === (run.startedAt !== null), {
    path: ['startedAt'],
  })
  // 幅の外の時刻は、上の項目の確かめが断る。ここでは、日付を出せる時刻のときだけ比べる。
  .refine((run) => run.startedAt === null || !isEpochMs(run.startedAt) || run.date === runDateOf(run.startedAt), {
    path: ['date'],
  })
  // 手で入れた実走には、計った区切りは無い。
  .refine((run) => run.source !== 'entered' || run.timing.kind === 'total', { path: ['timing'] });
export type Run = z.infer<typeof runSchema>;

/** 実走のタイムの出どころ。計って取れたものは実測、手で入れたものは登録。 */
export function runTimeBasis(run: Run): Extract<Basis, 'measured' | 'registered'> {
  return run.source === 'entered' ? 'registered' : 'measured';
}
