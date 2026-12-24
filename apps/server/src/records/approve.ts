// 申請を、承認する文（DK-0126）。呼ぶ口（管理者の道と、操作の履歴）は、まだ無い。
//
// - 申請の行の中身を、文の中で、そのまま、記録の行へ写す（中身を、読み出さない）。1つの取引で送る。
// - どの文も、同じ条件（`APPROVABLE`）を見る。満たさなければ、どの文も、何も変えない。申請の行を消すのは、いちばん後ろ。
import { rowsOf } from '../admin/log.ts';
import type { SharedDb, SharedStatement } from '../shared/db.ts';
import { CONTENT_COLUMNS } from './content.ts';
import { mine, named, publishRoute, routeFree } from './rules.ts';

/**
 * 承認できる申請（`q`）の条件。`?1` は申請の番号、`?2` は見た `revision`、`?3` は今の時刻。
 * 断られていない・出した人が名前を決めてある・退会の予約が無い・利用を止められていない・直す申請なら、今も、その記録を出した人である・
 * ルートの番号が、その人のものか、まだだれも使っていない。
 */
export const APPROVABLE = `q.id = ?1 AND q.revision = ?2 AND q.declined_at IS NULL AND ${named('q.account_id')} AND NOT EXISTS (SELECT 1 FROM withdrawals AS w WHERE w.account_id = q.account_id) AND NOT EXISTS (SELECT 1 FROM suspensions AS x JOIN accounts AS a ON a.discord_id = x.discord_id WHERE a.id = q.account_id AND (x.ends_at IS NULL OR x.ends_at > ?3)) AND (q.fixes IS NULL OR ${mine('q.fixes', 'q.account_id')}) AND ${routeFree('q.route', 'q.account_id')}`;

const COPIED = CONTENT_COLUMNS.split(', ')
  .map((column) => `q.${column}`)
  .join(', ');
const STEPS = [
  `INSERT INTO records (id, ${CONTENT_COLUMNS}, revision, published_at, changed_at) SELECT q.id, ${COPIED}, 1, ?3, ?3 FROM record_requests AS q WHERE q.fixes IS NULL AND ${APPROVABLE}`,
  `INSERT INTO record_runners (record_id, seat, runner_id) SELECT q.id, 0, p.id FROM record_requests AS q JOIN runners AS p ON p.account_id = q.account_id WHERE q.fixes IS NULL AND ${APPROVABLE}`,
  `UPDATE records SET (${CONTENT_COLUMNS}) = (${COPIED}), revision = records.revision + 1, changed_at = ?3 FROM record_requests AS q WHERE records.id = q.fixes AND ${APPROVABLE}`,
  ...publishRoute(`SELECT q.route, q.account_id FROM record_requests AS q WHERE q.route IS NOT NULL AND ${APPROVABLE}`, '?3'),
  `DELETE FROM record_requests AS q WHERE ${APPROVABLE} RETURNING id`,
];

/** 承認する文の全部（1つの取引で送る）と、その答えの読み方（承認したら、true。条件を満たさず、何も変えていなければ、false）。 */
export function approvalOf(db: SharedDb, request: { readonly id: string; readonly revision: number }, now: number): { readonly statements: readonly SharedStatement[]; readonly approved: (results: readonly unknown[]) => boolean } {
  return { statements: STEPS.map((sql) => db.prepare(sql).bind(request.id, request.revision, now)), approved: (results) => rowsOf(results[STEPS.length - 1]).length === 1 };
}
