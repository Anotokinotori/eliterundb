// 公開する記録を、消す所（DK-0133）：取り下げの期限が来た記録・退会する人だけの記録・だれにもつながらない記録と走者。
//
// - 取り下げの期限（`eraseDropped`。時刻で動く処理が呼ぶ）：先に、消し始めた時刻（`erasing_at`）を付ける（付いたら、戻せない。付けるのも、
//   戻すのも、同じ行への1つの文なので、片方だけが効く）→ 切ったもの・消したものの記録に書く（書けるまで、消さない）→ 行を消す。
//   途中で落ちたら、印の付いた行が残り、次の回が、はじめから、やり直す。
// - 戻す道のどれかが止まっているあいだは、消さずに、消す時刻を、後ろへずらす（退会の予約と同じ考え。account/withdrawal.ts）。
// - 退会（`erasingRecordsOf`。account/withdrawal.ts の `eraseAccount` の取引に入る）：その人のほかに、つながる走者のいない記録を消し、
//   公開に使った番号の、使った走者の欄を空にする（番号は残り、だれも使えない）。ほかの表は、アカウントの行と一緒に消える。
import { rowsOf } from '../admin/log.ts';
import { type DeclaredList, type Halting, haltsAny, type Reading } from '../halt.ts';
import { type CutBindings, mustNote } from '../recovery/cuts.ts';
import type { SharedDb, SharedStatement } from '../shared/db.ts';
import { DROP_WAIT_MS } from './published.ts';

/** 時刻で動く処理が、1回に消す記録の数の上限（取り下げの期限が来たもの・だれにもつながらないもの、それぞれ）。残りは、次の回。 */
export const RECORDS_PER_RUN = 100;

/** 本人が、取り下げた記録を戻すのに通る道の、名乗り（ログインし直す道も。試験が、道の名乗りと比べる。api-records.test.ts）。 */
export const RETURNING_AS: DeclaredList = [{ feature: 'own-records' }, { feature: 'login', open: 'maintenance' }, { feature: 'session', open: 'maintenance' }];

/** 本人が取り下げた記録を戻す道の、どれかが、止まっているか。 */
export const returningHalted = (stops: Reading): Halting => haltsAny(stops, RETURNING_AS);

/** まだ消し始めていない、取り下げた記録の、消す時刻を、`?1` より前にならないようにする。記録の当て直し（recovery/reapply.ts）も、この文を使う。 */
export const POSTPONE_DROPPED = `UPDATE records SET due_at = ?1 WHERE due_at < ?1 AND erasing_at IS NULL`;

/** 消す時刻を、今から `DROP_WAIT_MS` あとより前にならないように、後ろへずらす。 */
export async function postponeDropped(db: SharedDb, now: number): Promise<void> {
  await db.prepare(POSTPONE_DROPPED).bind(now + DROP_WAIT_MS).run();
}

// 前に消し始めて、終わらなかったものも、付け直して返す（まだのものが、先）。
const TAKE = `UPDATE records SET erasing_at = ?1 WHERE id IN (SELECT id FROM records WHERE due_at <= ?1 ORDER BY erasing_at, due_at, id LIMIT ?2) RETURNING id`;
const ERASE = `DELETE FROM records WHERE erasing_at IS NOT NULL AND id IN (SELECT value FROM json_each(?1))`;

/** 取り下げの期限が来た記録を、消す（`limit` 件まで）。切ったもの・消したものの記録に書けなければ、投げる（行は、残る）。 */
export async function eraseDropped(env: CutBindings | undefined, db: SharedDb, now: number, limit: number = RECORDS_PER_RUN): Promise<void> {
  const ids = rowsOf<{ id: string }>(await db.prepare(TAKE).bind(now, limit).all()).map((row) => row.id);
  if (ids.length === 0) return;
  await mustNote(env, ids.map((id) => ({ kind: 'record-erase', id, at: now, until: null })));
  await db.prepare(ERASE).bind(JSON.stringify(ids)).run();
}

/** つながる走者が、1人もいない記録を消す文（だれにも見えず、だれも操作できない。退会の後始末）。 */
const SWEEP_UNLINKED = `DELETE FROM records WHERE id IN (SELECT r.id FROM records AS r WHERE NOT EXISTS (SELECT 1 FROM record_runners AS t WHERE t.record_id = r.id) LIMIT ?1)`;
// どの記録にも付いていない、アカウントの無い走者（src-place.ts が作る）。アカウントに結び付いた走者（src-link.ts）は、記録が無くても、残す。
const SWEEP_RUNNERS = `DELETE FROM runners WHERE id IN (SELECT n.id FROM runners AS n WHERE n.account_id IS NULL AND n.linked_to IS NULL AND NOT EXISTS (SELECT 1 FROM record_runners AS t WHERE t.runner_id = n.id) LIMIT ?1)`;
/** つながりの無い記録と、アカウントも記録も無い走者を、消す（それぞれ `limit` 件まで。時刻で動く処理が呼ぶ）。つながりの表のほうが壊れたときも、1度に全部は、消えない。 */
export async function sweepUnlinked(db: SharedDb, limit: number = RECORDS_PER_RUN): Promise<void> {
  await db.batch([SWEEP_UNLINKED, SWEEP_RUNNERS].map((sql) => db.prepare(sql).bind(limit)));
}

const RUNNERS_OF = `SELECT id FROM runners WHERE account_id IN (SELECT value FROM json_each(?1)) OR linked_to IN (SELECT value FROM json_each(?1))`;
/** そのアカウントの人たちの、走者の番号（結び付いた走者も。アカウントの行を消すと、どれも、一緒に消える）。 */
export async function runnersOf(db: SharedDb, accounts: readonly string[]): Promise<readonly string[]> {
  return rowsOf<{ id: string }>(await db.prepare(RUNNERS_OF).bind(JSON.stringify(accounts)).all()).map((row) => row.id);
}

// 退会で消し始めた人（`?1`）の、走者。
const LEAVING = `SELECT p.id FROM runners AS p JOIN withdrawals AS w ON w.account_id = p.account_id WHERE p.account_id = ?1 AND w.erasing_at IS NOT NULL`;
const ERASE_RECORDS_OF = `DELETE FROM records WHERE id IN (SELECT t.record_id FROM record_runners AS t WHERE t.runner_id IN (${LEAVING})) AND NOT EXISTS (SELECT 1 FROM record_runners AS o WHERE o.record_id = records.id AND o.runner_id NOT IN (${LEAVING}))`;
const FORGET_ROUTES_OF = `UPDATE public_route_ids SET runner_id = NULL WHERE runner_id IN (${LEAVING})`;

/** 退会する人のアカウントの行を消す前に、同じ取引で送る文。消し始めた印のある人でなければ、何も変えない。 */
export const erasingRecordsOf = (db: SharedDb, account: string): readonly SharedStatement[] => [ERASE_RECORDS_OF, FORGET_ROUTES_OF].map((sql) => db.prepare(sql).bind(account));
