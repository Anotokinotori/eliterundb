// 記録・走者・申請を、番号で指す住所（DK-0231）。ほかの画面（運用の履歴）も使うので、記録の言葉（record-words.ts）とは分けてある。
import { addressOf, recordIdSchema } from '@eliterundb/domain';

/** この画面の、どこか。list：隠してある人の一覧。 */
export type Spot = { readonly list?: string | undefined; readonly runner?: string | undefined; readonly record?: string | undefined };
export const recordsAt = (spot: Spot) => addressOf('adminRecords', { query: { list: spot.list ?? null, runner: spot.runner ?? null, record: spot.record ?? null } });
/** 確認待ちで、その申請を開く。 */
export const requestAt = (id: string) => addressOf('adminQueue', { query: { request: id } });
/** 記録と走者の番号の形か。 */
export const isCode = (text: string) => recordIdSchema.safeParse(text).success;
/** 打った字が、1つの番号なら、その番号。 */
export function codeIn(typed: string): string | null {
  const code = typed.trim().toLowerCase();
  return isCode(code) ? code : null;
}
