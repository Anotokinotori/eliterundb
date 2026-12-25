// サイト全体への知らせ（DK-0160）を読む。どの画面にも出す分なので、`/api/health`（止めていても答える。api.ts）が、だれにでも返す。
// 書くのは、admin/site.ts。種類ごとに、1つまで（並びは、`NOTICE_KINDS` の順）。
import { type Notice, NOTICE_KINDS } from '@eliterundb/api-contract';
import { within } from './recovery/backups.ts';
import { reportFailure } from './refuse.ts';
import { shared, type SharedBindings } from './shared/db.ts';
import { STOPS_WAIT_MS } from './stops.ts';

/** 出している知らせを読む文。取引の中でも、使う（admin/site.ts）。 */
export const NOTICES = `SELECT kind, text, set_at FROM site_notices`;
export type NoticeRow = { readonly kind: Notice['kind']; readonly text: string; readonly set_at: number };

/** 読んだ行から、知らせの並びを作る。 */
export const noticesIn = (rows: readonly NoticeRow[]): readonly Notice[] => NOTICE_KINDS.flatMap((kind) => rows.filter((row) => row.kind === kind).map((row) => ({ kind, text: row.text, at: row.set_at })));

/** 今の知らせ。読めない・間に合わない（止める物と、同じ長さまで待つ）ときは、記録に出して、null。投げない。 */
export async function noticesOf(env: SharedBindings | undefined): Promise<readonly Notice[] | null> {
  const read = async () => (await (await shared.open(env)).prepare(NOTICES).all<NoticeRow>()).results;
  try {
    return noticesIn(await within(read(), STOPS_WAIT_MS));
  } catch (error) {
    reportFailure(error, 'stops failed');
    return null;
  }
}
