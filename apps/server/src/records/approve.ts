// 申請の承認（DK-0126・DK-0135）。管理者の道（api.ts）が呼ぶ。
//
// - 申請の行の中身を、文の中で、そのまま、記録の行へ写す（中身を、読み出さない）。操作の履歴と、同じ1つの取引で送る。
// - どの文も、同じ条件（`approvable`）を見る。満たさなければ、どの文も、何も変えない。申請の行を消すのは、いちばん後ろ。
// - 直す申請は、記録の行を書き換えるだけ（無ければ、何も変えない）。切ったものの記録（recovery/cuts.ts の `record-fix`）を、書き換える前に
//   入れる。承認が効かなくても、入れた記録は、消さない。
// - 中身の変わった時刻（`changed_at`）は、1つの記録の中で、必ず大きくなる（文の中で決める）。先に入れた記録の時刻と違ったら、行の時刻で、
//   もう1度、入れる。ほかの書き換えが先に済んでいて、ここですることが残っていなければ、入れた記録の時刻まで、行の時刻だけを進める（`CAUGHT_UP`）。
import { logRecordSql, rowsOf } from '../admin/log.ts';
import { detached } from '../login/accounts.ts';
import type { Admin } from '../login/admin.ts';
import { type CutBindings, noteCut } from '../recovery/cuts.ts';
import type { SharedDb } from '../shared/db.ts';
import { CONTENT_COLUMNS } from './content.ts';
import { mine, named, publishRoute, routeFree } from './rules.ts';

/** 見た申請か、記録：番号と、そのときの `revision`。 */
export type Seen = { readonly id: string; readonly revision: number };

/** 申請（`q`）を出した人が、退会の予約をしていず、利用も止められていず、Discord の番号も外れていない。`now` は、今の時刻。 */
export const inReach = (now: string): string =>
  `NOT EXISTS (SELECT 1 FROM withdrawals AS w WHERE w.account_id = q.account_id) AND NOT EXISTS (SELECT 1 FROM suspensions AS x JOIN accounts AS a ON a.discord_id = x.discord_id WHERE a.id = q.account_id AND (x.ends_at IS NULL OR x.ends_at > ${now})) AND NOT EXISTS (SELECT 1 FROM accounts AS d WHERE d.id = q.account_id AND ${detached('d')})`;
/** 申請（`q`）の、残りの条件：名前を決めてある・直す申請なら、今も、その記録を出した人である・ルートの番号が、その人のものか、まだだれも使っていない。 */
export const SOUND = `${named('q.account_id')} AND (q.fixes IS NULL OR ${mine('q.fixes', 'q.account_id')}) AND ${routeFree('q.route', 'q.account_id')}`;
/** 承認できる申請（`q`）の条件。値の場所は、申請の番号・見た `revision`・今の時刻。 */
const approvable = ({ id, seen, now }: Readonly<Record<'id' | 'seen' | 'now', string>>): string => `q.id = ${id} AND q.revision = ${seen} AND q.declined_at IS NULL AND ${inReach(now)} AND ${SOUND}`;
const APPROVABLE = approvable({ id: '?1', seen: '?2', now: '?3' });

const BEFORE = `SELECT r.changed_at FROM record_requests AS q LEFT JOIN records AS r ON r.id = q.fixes WHERE ${APPROVABLE}`;
const LOG = logRecordSql('record-approve', 'q.account_id', `FROM record_requests AS q WHERE ${approvable({ id: '?3', seen: '?4', now: '?1' })}`);
const COPIED = CONTENT_COLUMNS.split(', ')
  .map((column) => `q.${column}`)
  .join(', ');
// どの文も、`?1` は申請の番号、`?2` は見た `revision`、`?3` は今の時刻。
const REWRITE = `UPDATE records SET (${CONTENT_COLUMNS}) = (${COPIED}), revision = records.revision + 1, changed_at = MAX(?3, records.changed_at + 1) FROM record_requests AS q WHERE records.id = q.fixes AND ${APPROVABLE} RETURNING changed_at`;
const PUBLISH = [
  `INSERT INTO records (id, ${CONTENT_COLUMNS}, revision, published_at, changed_at) SELECT q.id, ${COPIED}, 1, ?3, ?3 FROM record_requests AS q WHERE q.fixes IS NULL AND ${APPROVABLE}`,
  `INSERT INTO record_runners (record_id, seat, runner_id) SELECT q.id, 0, p.id FROM record_requests AS q JOIN runners AS p ON p.account_id = q.account_id WHERE q.fixes IS NULL AND ${APPROVABLE}`,
  ...publishRoute(`SELECT q.route, q.account_id FROM record_requests AS q WHERE q.route IS NOT NULL AND ${APPROVABLE}`, '?3'),
];
const DONE = `DELETE FROM record_requests AS q WHERE ${APPROVABLE} RETURNING id`;

/**
 * 記録（`?1`）の中身の変わった時刻が、見たとき（`?2`）から進んでいて、入れた記録（`?3`）より前なら、そこまで進める。中身は、変えない。
 * 書き換える文より後に置く（自分の書き換えが効いていれば、することが無い）。
 */
export const CAUGHT_UP = `UPDATE records SET changed_at = ?3 WHERE id = ?1 AND changed_at > ?2 AND changed_at < ?3`;

/** 承認する。見たあとに変わった・今は承認できない、なら、何も変えずに false。 */
export async function approveRequest(env: CutBindings | undefined, db: SharedDb, by: Admin, { id, revision }: Seen, now: number): Promise<boolean> {
  const before = await db.prepare(BEFORE).bind(id, revision, now).first<{ changed_at: number | null }>();
  if (before === null) return false;
  const noted = before.changed_at === null ? null : Math.max(now, before.changed_at + 1);
  if (noted !== null) await noteCut(env, { kind: 'record-fix', id, at: noted, until: null });
  const results = await db.batch([
    db.prepare(LOG).bind(now, by.account, id, revision),
    ...[REWRITE, ...PUBLISH, DONE].map((sql) => db.prepare(sql).bind(id, revision, now)),
    ...(noted === null ? [] : [db.prepare(CAUGHT_UP).bind(id, before.changed_at, noted)]),
  ]);
  const [row] = rowsOf<{ changed_at: number }>(results[1]);
  if (row !== undefined && row.changed_at !== noted) await noteCut(env, { kind: 'record-fix', id, at: row.changed_at, until: null });
  return rowsOf(results[2 + PUBLISH.length]).length === 1;
}
