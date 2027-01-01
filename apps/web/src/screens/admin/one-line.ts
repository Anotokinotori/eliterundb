// 全体への知らせの文を、サーバーが受ける形（1行・200 字まで。DK-0160）に整える。
import { NOTICE_LENGTH } from '@eliterundb/api-contract';
import { labelSchema } from '@eliterundb/domain';

const sound = labelSchema(NOTICE_LENGTH);
/** 改行（とタブ）は、まわりの空白ごと、空白1つに。前後の空白は、外す。ほかの字は、替えない。 */
export const oneLine = (typed: string) => typed.replace(/\s*[\n\r\t\v\f\u0085\u2028\u2029]\s*/gu, ' ').trim();
/** 字の数。サーバーと同じに、絵文字の1つを、2つと数えない。 */
export const lengthOf = (text: string) => Array.from(text).length;
/** 出せない訳。null：出せる。now：いま出ている文。 */
export function wrongIn(text: string, now: string | null): string | null {
  const over = lengthOf(text) - NOTICE_LENGTH;
  if (text === '') return '文を書いてください。';
  if (over > 0) return `${NOTICE_LENGTH}字までです。あと ${over}字、減らしてください。`;
  if (!sound.safeParse(text).success) return '出せない字が入っています（目に見えない字など）。その字を消してください。';
  return text === now ? 'いま出ている文と、同じです。' : null;
}
