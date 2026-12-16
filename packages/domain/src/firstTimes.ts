// 本人が、初めて済ませたことの印（DK-0063）。
//
// - 画面は、これを読んで、出すものを変える（まだ開いていない入口の印・初回の紹介・まだ1走も残していない人への見せ方）。
// - 持つのは、印の集まり1つだけ。印は、足すだけで、外さない（1度済ませたことは、元の記録を消しても、済んだまま）。
// - 2つの端末の印は、足し合わせる。どちらが先でも、何度合わせても、同じになる。
// - 印の名前は、使う機能が決める。複数の機能にまたがる印だけを、ここに置く。
import { z } from 'zod';
import { has, type Computed } from './basis.ts';

// 書き方は、1通りだけ（英小文字で始まり、英小文字と数字を、`.` か `-` でつなぐ）。同じ印に、2つの書き方を作らない。
const MARK = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;

/** 印の名前。 */
export const onceMarkSchema = z.string().max(64).regex(MARK);
export type OnceMark = z.infer<typeof onceMarkSchema>;

const inOrder = (marks: readonly string[]): boolean => marks.every((mark, index) => index === 0 || (marks[index - 1] as string) < mark);

/** 初めて済ませたことの印。1人に1つ。`marks` は、文字の順で、重なりが無い（同じ中身は、同じ並びになる）。型の上で、書き換えられない。 */
export const firstTimesSchema = z.strictObject({ marks: z.array(onceMarkSchema).refine(inOrder).readonly() }).readonly();
export type FirstTimes = z.infer<typeof firstTimesSchema>;

/** まだ、何も済ませていない（どこからも、同じ1つを使うので、凍らせてある）。 */
export const NO_FIRST_TIMES: FirstTimes = Object.freeze({ marks: Object.freeze([]) });

/**
 * 実走を、1つでも残したことがある（完走でも、中断でも。残した実走を、あとで消しても、付いたまま）。
 * 同期で受け取っている途中の端末では、実走が、この印より先に届くことがある。
 * 「残したことがあるか」は、印だけでなく、今、持っている実走でも見る（DK-0063）。
 */
export const RUN_SAVED_MARK: OnceMark = 'run.saved';

/** 完走した実走を、1つでも残したことがある（あとで消しても・中断に直しても、付いたまま）。読み方は、上と同じ。 */
export const RUN_FINISHED_MARK: OnceMark = 'run.finished';

/** その印が、付いているか。 */
export function hasMark(times: FirstTimes | undefined, mark: OnceMark): boolean {
  return times?.marks.includes(mark) ?? false;
}

// 重なりを除いてから、並べる（等しい2つを、比べることは、無い）。
function ordered(marks: readonly OnceMark[]): readonly OnceMark[] {
  return [...new Set(marks)].sort((a, b) => (a < b ? -1 : 1));
}

/** 印を足す（いくつでも）。全部が、もう付いていれば、渡したものを、そのまま返す（書く側が、書かずに済む）。 */
export function withMark(times: FirstTimes | undefined, ...marks: readonly OnceMark[]): FirstTimes {
  const now = times ?? NO_FIRST_TIMES;
  return marks.every((mark) => now.marks.includes(mark)) ? now : { marks: ordered([...now.marks, ...marks]) };
}

/** 2つの端末の印を、足し合わせる。合わせられないことは、無い。 */
export function mergeFirstTimes(a: FirstTimes, b: FirstTimes): Computed<FirstTimes, never> {
  return has({ marks: ordered([...a.marks, ...b.marks]) });
}
