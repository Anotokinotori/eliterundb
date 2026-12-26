// 名前の決まり（DK-0149。packages/domain の name.ts）に合わないときの、直し方の文。
import { NAME_LIMITS, runnerNameSchema } from '@eliterundb/domain';

const tooLong = (most: number) => `${most}文字までにしてください`;

/** 日本語名の誤り。正しいか、まだ空なら、null。前後の空白は、数えない（送るときに、落とす）。 */
export function jaTrouble(text: string): string | null {
  const ja = text.trim();
  if (ja === '' || runnerNameSchema.shape.ja.safeParse(ja).success) return null;
  return Array.from(ja).length > NAME_LIMITS.ja ? tooLong(NAME_LIMITS.ja) : '使えない文字が入っています';
}
/** ローマ字の誤り。正しいか、まだ空なら、null。 */
export function romajiTrouble(text: string): string | null {
  const romaji = text.trim();
  if (romaji === '' || runnerNameSchema.shape.romaji.safeParse(romaji).success) return null;
  if (!/^[A-Za-z0-9 ._'-]*$/.test(romaji)) return '半角の英字で入れてください';
  if (!/^[A-Za-z]/.test(romaji)) return '英字で始めてください';
  return romaji.length > NAME_LIMITS.romaji ? tooLong(NAME_LIMITS.romaji) : '空白は、続けて入れられません';
}

export type NameDraft = { readonly ja: string; readonly romaji: string };
/** 送れる形の名前。まだ送れなければ、null。 */
export function nameIn({ ja, romaji }: NameDraft) {
  const read = runnerNameSchema.safeParse({ ja: ja.trim(), romaji: romaji.trim() });
  return read.success ? read.data : null;
}
