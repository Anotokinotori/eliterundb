// 退会の予約の、管理の操作（DK-0082。DATA-DEC-0018@r3）：予約中の人の一覧と、予約の取り消し。道は、api.ts。
//
// - どの操作も、パスキーの確かめが効いている管理者（`Admin`。login/admin.ts）として、入口が通した道からだけ、呼ぶ。
// - 管理者は、予約を置けない（置くのは、本人だけ。account/withdrawal.ts）。管理者が消した席は、行が消えるまで、消し始めた予約として並ぶ。
// - 取り消すと、同じ取引で、操作の履歴に、1行入れる（admin/log.ts）。取り消せるのは、まだ消し始めていない予約だけ。
//   本人のログインは、予約を置いたときに切れたまま（本人が、ログインし直す）。取り消したことは、そのあとに、切ったもの・
//   消したものの記録（recovery/cuts.ts）にも入れる（書けなくても、進める）。
import { CANCEL } from '../account/withdrawal.ts';
import { isDetached, numberIn } from '../login/accounts.ts';
import type { Admin } from '../login/admin.ts';
import { type CutBindings, noteCut } from '../recovery/cuts.ts';
import type { SharedDb } from '../shared/db.ts';
import { LIST_MAX, listOf, logSql, rowsOf } from './log.ts';

/** 退会の予約、1つ。 */
export type Withdrawal = {
  readonly accountId: string;
  /** その人の、Discord の番号。外れているか、管理者が消した席（records/place.ts）か、前の時点に戻したら戻ってきた、もう消した人なら、null。 */
  readonly discordId: string | null;
  /** 管理者が、Discord の番号を外していて、まだ、新しい番号が付いていない（admin/numbers.ts。DK-0155）。 */
  readonly detached: boolean;
  /** 本人が選んだ時刻（ミリ秒）。 */
  readonly requestedAt: number;
  /** 消す時刻（ミリ秒）。 */
  readonly dueAt: number;
  /** 消し始めたか（もう、取り消せない。ふつうは、すぐに終わって、一覧から消える。残っていれば、途中で落ちて、やり直しを待っている）。 */
  readonly erasing: boolean;
};

const WITHDRAWALS = `SELECT w.account_id AS account_id, a.discord_id AS discord_id, w.requested_at AS requested_at, w.due_at AS due_at, w.erasing_at IS NOT NULL AS erasing FROM withdrawals AS w JOIN accounts AS a ON a.id = w.account_id ORDER BY w.due_at, w.account_id LIMIT ${LIST_MAX}`;
const WITHDRAWALS_TOTAL = `SELECT COUNT(*) AS total FROM withdrawals`;
const CANCEL_LOG = logSql('withdrawal-cancel', `w.account_id, NULL, NULL FROM withdrawals AS w WHERE w.account_id = ?3 AND w.erasing_at IS NULL`);

/** 退会の予約の一覧（消す時刻の、早い順）。 */
export async function listWithdrawals(db: SharedDb, _by: Admin): Promise<{ readonly withdrawals: readonly Withdrawal[]; readonly total: number }> {
  const { rows, total } = await listOf<{ account_id: string; discord_id: string; requested_at: number; due_at: number; erasing: number }>(db, WITHDRAWALS, WITHDRAWALS_TOTAL);
  return { withdrawals: rows.map((row) => ({ accountId: row.account_id, discordId: numberIn(row.discord_id), detached: isDetached(row.discord_id), requestedAt: row.requested_at, dueAt: row.due_at, erasing: row.erasing !== 0 })), total };
}

/** そのアカウントの、退会の予約を取り消す。取り消したら、true。予約が無ければ・もう消し始めていれば、何も変えずに、false。 */
export async function cancelWithdrawalOf(env: CutBindings | undefined, db: SharedDb, by: Admin, accountId: string, now: number): Promise<boolean> {
  const [, cancelled] = await db.batch([db.prepare(CANCEL_LOG).bind(now, by.account, accountId), db.prepare(CANCEL).bind(accountId)]);
  if (rowsOf(cancelled).length !== 1) return false;
  await noteCut(env, { kind: 'stay', id: accountId, at: now, until: null });
  return true;
}
