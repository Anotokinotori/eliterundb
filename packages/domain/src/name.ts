// 走者の名前（DK-0049。UI-DEC-0050・0106）。
//
// - 名前は、日本語名と、ローマ字の、2つ。
// - 記録やルートは、名前を持たない。人を指し、出すときに、今の名前を引く。
// - 人の指し方（アカウントの ID）と、登録していない人の名前の扱いは、ここに無い。
import { z } from 'zod';
import { labelSchema } from './text.ts';

/** 上限。 */
export const NAME_LIMITS = { ja: 12, romaji: 16 } as const;

// 半角の英字で始まり、英数字と「. _ ' -」と空白だけ。空白は、続けず、最後に置かない。長さも、ここで見る（断る所を、1つにする）。
const ROMAJI = new RegExp(`^(?=.{1,${NAME_LIMITS.romaji}}$)[A-Za-z](?:[A-Za-z0-9._'-]| (?=[A-Za-z0-9._'-]))*$`);

/**
 * 走者の名前。
 * - `ja`：日本語名。短い名前の決まり（前後に空白が無い・見えない文字だけではない、など）に従う。
 * - `romaji`：ローマ字。半角の英字で始まり、英数字と「. _ ' -」と空白だけ。空白は、続けず、最後に置かない。
 */
export const runnerNameSchema = z.strictObject({
  ja: labelSchema(NAME_LIMITS.ja),
  romaji: z.string().regex(ROMAJI),
});
export type RunnerName = z.infer<typeof runnerNameSchema>;
