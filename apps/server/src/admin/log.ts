// 管理者の操作の履歴（DK-0075。MOD-DEC-0002・DATA-DEC-0026）。道は、api.ts。
//
// - 管理の操作（admin/admission.ts・admin/measures.ts・admin/withdrawals.ts・admin/numbers.ts・admin/catalog.ts・admin/enemyKinds.ts・records/approve.ts・records/moderate.ts・records/runners.ts・records/place.ts・records/src-place.ts・records/src-link.ts・records/daily.ts・admin/site.ts・recovery/reapply.ts・recovery/rebuild.ts）は、何かを変えるときに、同じ取引（batch）の中で、ここに、1行入れる。
//   入れる条件は、その操作が、何かを変える条件と、同じ（文の中に書く）。何も変えない操作（相手が無い、など）では、入らない。
//   文の中に、条件が無いのは、2つ：止める操作（suspend。期限が、今より先でなければ、取引の前に、やめる。先なら、いつも、行を変える）と、
//   復元（recovery-apply：巻き戻したあとに、記録を当て直した。recovery-restore：写しから戻した。変わった行が無くても、入れる。
//   相手の欄は、空。「だれが」は、戻した先に、その管理者のアカウントが無くても、呼んだときの番号）。
// - 利用者ごとの入れ物を相手にした操作（admin/copies.ts。DK-0080・DK-0081）は、入れ物と、共有のデータが、1つの取引にならないので、
//   書き方が違う：入れ物を呼ぶ前に、1行入れる（相手のアカウントが、あるときだけ）。入るのは、その操作を命じたことで、
//   入れ物が変わったかは、入らない（前から同じ・入れ物で落ちた、でも、行は、残る）。
// - 入るのは、これらのファイルの関数を通った操作だけ（パスキーの確かめ・載せた先の設定の変更・表を、じかに書き換える
//   手作業は、入らない）。
// - 今のコードは、入れるだけ。別なのは、1つ：保存期間の過ぎた行の、Discord の番号の欄を、空にする文（下の `FORGET`。DATA-DEC-0039）。
//   管理者の操作では、呼べない（呼ぶのは、時刻で動く処理〔scheduled.ts〕だけ）。ほかに、書き換える文・消す文を、書いていない
//   （試験が、コードの中の、文の字面を見る：apps/server/scripts/sql.test.mjs）。写しから戻すとき（recovery/rebuild.ts）は、表ごと、
//   写しの中身に入れ替わる：写したあとの行は、無くなる（無くなった数は、復元の「見る」が、答える。DK-0092）。
// - 置くのは、いつ・だれが（管理者の、アカウントの番号）・何を（操作の名前）・だれに（アカウントの番号か、Discord の番号）か、
//   何に（ゲームの表の、もの・公開する記録と走者の番号・ボタンで止めた物の名前・知らせの種類）と、止めたときの期限だけ。人の名前・訳・覚え書き・知らせの文は、置かない。行は、アカウントを指さない（アカウントを消しても、残る）。
// - 読めるのは、パスキーの確かめが効いている管理者（`Admin`）だけ。新しい順に、`LIST_MAX` 件まで（それより古い行を読む道は、まだ無い）。別なのは、
//   記録への操作：その記録を出した人が、自分が相手の行を、読む（records/own.ts。だれが操作したかは、返さない）。
import type { Admin } from '../login/admin.ts';
import type { SharedDb } from '../shared/db.ts';

/** 一覧で、1回に返す数の上限。 */
export const LIST_MAX = 200;

/** 履歴に残す、操作の名前。足すときは、ここに足す（前からある名前は、変えない。前の行が、読めなくなる）。 */
export const ADMIN_ACTIONS = ['grant', 'refuse', 'revoke', 'invite', 'uninvite', 'suspend', 'lift', 'sign-out', 'device-unlink', 'copy-erase', 'copy-keep', 'sync-hold', 'sync-release', 'withdrawal-cancel', 'recovery-apply', 'recovery-restore', 'copy-restore', 'catalog-approve', 'catalog-decline', 'catalog-withdraw', 'catalog-cost', 'map-kinds', 'record-approve', 'record-decline', 'record-amend', 'record-fix', 'record-hide', 'record-show', 'record-erase', 'runner-hide', 'runner-rename', 'post-limit-on', 'post-limit-off', 'record-place', 'seat-erase', 'number-detach', 'number-attach', 'site-stop', 'site-resume', 'notice-set', 'notice-clear', 'src-place', 'src-seen', 'runner-link', 'runner-part'] as const;
export type AdminAction = (typeof ADMIN_ACTIONS)[number];

/** 履歴の1行。 */
export type LogEntry = {
  /** 行の番号（入れた順）。 */
  readonly id: number;
  /** 操作した時刻（ミリ秒）。 */
  readonly at: number;
  /** 操作した管理者の、アカウントの番号。 */
  readonly actor: string;
  /** 操作の名前（`ADMIN_ACTIONS`。新しい版のコードが入れた行では、この版の知らない名前のことがある）。 */
  readonly action: string;
  /** 相手の、アカウントの番号（アカウントを相手にした操作・公開する記録と申請への操作では、出した人）。ほかは、null。 */
  readonly accountId: string | null;
  /** 相手の、Discord の番号（番号を相手にした操作。`number-detach` は、外した番号、`number-attach` は、付けた番号）。ほかは、null（保存期間が過ぎて、空にした行も。`forgetNumbers`）。 */
  readonly discordId: string | null;
  /** 止めたときの、期限（ミリ秒）。期限の無い止めと、ほかの操作は、null。 */
  readonly endsAt: number | null;
  /** ゲームの表の操作（admin/catalog.ts）の、相手（種類・名前・選んだ分けを、`:` でつないだもの）。敵の種類の分類（admin/enemyKinds.ts）では、決めた中身の行の番号。公開する記録と申請への操作では、`record:` と、その番号。走者への操作（records/runners.ts・records/src-link.ts）では、`runner:` と、その番号。ボタンで止める・戻す（admin/site.ts）では、止めた物の名前、知らせでは、その種類。`src-seen`（records/src-place.ts）では、どこまで見たか（`src:` と、その走りの確かめられた時刻）。ほかの操作は、null。 */
  readonly subject: string | null;
};

/**
 * 履歴に、1行入れる文。操作と同じ取引の中で、操作の文より、前に置く（条件は、操作の前の様子で見る）。
 * 利用者ごとの入れ物を相手にした操作（admin/copies.ts）は、取引に入らないので、入れ物を呼ぶ前に、この文だけを送る。
 * `?1` は、今の時刻。`?2` は、操作した管理者の、アカウントの番号。`rest` は、相手のアカウントの番号・相手の Discord の番号・
 * 期限の、3つの値と、入れる条件（`FROM`・`WHERE`）。
 */
export const logSql = (action: AdminAction, rest: string): string => `INSERT INTO admin_log (at, actor, action, account_id, discord_id, ends_at) SELECT ?1, ?2, '${action}', ${rest}`;

/**
 * ゲームの表のもの・ボタンで止める物・知らせ（人でない相手）への操作を、履歴に、1行入れる文。使い方は、`logSql` と同じ。
 * `?1` は、今の時刻。`?2` は、操作した管理者の、アカウントの番号。`?3` は、相手（`subject`）。`rest` は、入れる条件（`FROM`・`WHERE`）。
 */
export const logItemSql = (action: AdminAction, rest: string): string => `INSERT INTO admin_log (at, actor, action, subject) SELECT ?1, ?2, '${action}', ?3 ${rest}`;

/** 公開する記録と申請への操作の、相手（`subject`）。 */
export const recordSubject = (id: string): string => `record:${id}`;
/**
 * 公開する記録か申請への操作を、履歴に、1行入れる文。使い方は、`logSql` と同じ。
 * 代わりに置く操作（records/place.ts）と、読んで載せる操作（records/src-place.ts）だけは、記録を入れる文より、後ろに置く（条件は、その記録が、入ったこと）。
 * `?1` は、今の時刻。`?2` は、操作した管理者の、アカウントの番号。`owner` は、出した人のアカウントの番号（いなければ NULL）の式。
 * `id` は、記録か申請の番号の式（渡さなければ、`?3`）。
 */
export const logRecordSql = (action: AdminAction, owner: string, rest: string, id = '?3'): string => `INSERT INTO admin_log (at, actor, action, account_id, subject) SELECT ?1, ?2, '${action}', ${owner}, '${recordSubject('')}' || ${id} ${rest}`;
/** 走者への操作の、相手（`subject`）。 */
export const runnerSubject = (id: string): string => `runner:${id}`;
/** 走者への操作を、履歴に、1行入れる文。使い方は、`logRecordSql` と同じ（`?3` は、走者の番号）。 */
export const logRunnerSql = (action: AdminAction, owner: string, rest: string): string => `INSERT INTO admin_log (at, actor, action, account_id, subject) SELECT ?1, ?2, '${action}', ${owner}, '${runnerSubject('')}' || ?3 ${rest}`;

const LOG = `SELECT id, at, actor, action, account_id, discord_id, ends_at, subject FROM admin_log ORDER BY id DESC LIMIT ${LIST_MAX}`;
const LOG_TOTAL = `SELECT COUNT(*) AS total FROM admin_log`;

/**
 * 履歴に入った Discord の番号を、残す長さ（ミリ秒。行の時刻 `at` から数える。DATA-DEC-0039・DK-0075）。null のあいだは、
 * どの番号も、空にしない。
 */
export const LOG_NUMBER_KEEP_MS: number | null = null;

// 番号の欄だけを、空にする。操作の名前・時刻・管理者と相手のアカウントの番号・期限は、残す。
const FORGET = `UPDATE admin_log SET discord_id = NULL WHERE discord_id IS NOT NULL AND at <= ?1`;

/**
 * 保存期間の過ぎた行の、Discord の番号の欄を、空にする（時刻で動く処理が呼ぶ）。`keepMs` が null なら、何もしない（共有のデータにも、触らない）。
 * どの行も、同じ長さで扱う：退会した人の番号も、アカウントの無い番号も、今も効いている止めの番号も（止めは、別の表が持つ。admin/measures.ts）。
 */
export async function forgetNumbers(db: SharedDb, now: number, keepMs: number | null = LOG_NUMBER_KEEP_MS): Promise<void> {
  if (keepMs === null) return;
  await db.prepare(FORGET).bind(now - keepMs).run();
}

/** 取引の中の、1つの文の結果から、返ってきた行を読む。 */
export function rowsOf<T>(result: unknown): readonly T[] {
  const rows = (result as { readonly results?: unknown } | null | undefined)?.results;
  if (!Array.isArray(rows)) throw new Error('the statement returned no rows');
  return rows as readonly T[];
}

/** 一覧と、全部の数を、1つの取引で読む。`values` は、2つの文に、同じに渡す値。 */
export async function listOf<R>(db: SharedDb, list: string, count: string, ...values: readonly unknown[]): Promise<{ readonly rows: readonly R[]; readonly total: number }> {
  const [rows, totals] = await db.batch([db.prepare(list).bind(...values), db.prepare(count).bind(...values)]);
  const total = rowsOf<{ total: number }>(totals)[0]?.total;
  if (typeof total !== 'number') throw new Error('the count was not read');
  return { rows: rowsOf<R>(rows), total };
}

/** 操作の履歴（新しい順）。 */
export async function listLog(db: SharedDb, _by: Admin): Promise<{ readonly entries: readonly LogEntry[]; readonly total: number }> {
  const { rows, total } = await listOf<{ id: number; at: number; actor: string; action: string; account_id: string | null; discord_id: string | null; ends_at: number | null; subject: string | null }>(db, LOG, LOG_TOTAL);
  return { entries: rows.map((row) => ({ id: row.id, at: row.at, actor: row.actor, action: row.action, accountId: row.account_id, discordId: row.discord_id, endsAt: row.ends_at, subject: row.subject })), total };
}
