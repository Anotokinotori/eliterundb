// 走者1人への、管理者の操作（DK-0146・DK-0147。MOD-DEC-0006）：隠してある記録のある人の一覧・1人の記録の一覧・載っている記録をまとめて隠す・
// 名前を直す。道は、api.ts。
//
// - 相手は、走者の番号で選ぶ（アカウントの無い走者も）。扱うのは、その走者が出した（席 0 の）記録。
// - どちらの操作も、パスキーの確かめが効いている管理者（`Admin`）として、入口が通した道からだけ、呼ぶ。何かを変えるときは、同じ取引・同じ条件で、
//   操作の履歴に、1行入れる（admin/log.ts。入るのは、番号だけ。名前は、入れない）。本人の一覧には、その1行が、知らせ1つになって出る（own.ts）。
// - まとめて隠すのは、1件ずつ隠す（moderate.ts の `hideRecord`）のと同じ姿を、1つの取引で作る。切ったものの記録にも、記録ごとの `record-hide` を、
//   1回の呼び出しで入れる。だから、そのあとで1件を見せるのも、前の時点に戻したあとの当て直しも、1件ずつ隠したときと同じ。
//   隠すのは、今ある記録だけ（これから掲載する記録には、効かない）。
// - 名前を直すのは、見た名前と同じときだけ。切ったものの記録には、直したこと（`runner-name`）だけを、書き換える前に入れる（名前は、入れない）。
//   直した時刻（`renamed_at`）は、1人の中で、必ず大きくなり、その人の記録を掲載した・見せた時刻より前にならない（文の中で決める）。本人は、また変えられる。
import type { RunnerName } from '@eliterundb/domain';
import { LIST_MAX, listOf, logRunnerSql, rowsOf } from '../admin/log.ts';
import { seatOnly } from '../login/accounts.ts';
import type { Admin } from '../login/admin.ts';
import { type CutBindings, noteCut, noteCuts } from '../recovery/cuts.ts';
import type { SharedDb } from '../shared/db.ts';
import { summaryColumns } from './content.ts';
import { type Runner, runnerOf, type RunnerRow } from './names.ts';
import { type OwnRecordState, RECORD_STATE, type RecordRow, recordState } from './own.ts';
import { type After, fixedAfter, type Outline, outlineOf, type OutlineRow } from './review.ts';
import { sinceShown } from './rules.ts';

const GONE = { refused: 'gone' } as const;

/** 記録の、3つの分け方：見せている・隠してある・取り下げてある（隠してあるものも）。どの記録も、1つにだけ入る。 */
export const RECORD_STATES = ['shown', 'hidden', 'dropped'] as const;
export type RecordState = (typeof RECORD_STATES)[number];
const IN: Readonly<Record<RecordState, string>> = {
  shown: `r.dropped_at IS NULL AND r.hidden_at IS NULL`,
  hidden: `r.dropped_at IS NULL AND r.hidden_at IS NOT NULL`,
  dropped: `r.dropped_at IS NOT NULL`,
};

/** 一覧の、1回の数の上限。 */
export const RECORDS_PER_PAGE = 50;

/** 一覧の1件。`hiddenAt`：隠した時刻（まとめて隠した記録は、どれも同じ時刻）。`fixing`：直す申請が、待っている（見せる前に、承認するか、断る）。 */
export type RunnerRecord = Outline & OwnRecordState & { readonly hiddenAt: number | null; readonly fixing: boolean };
/**
 * 走者1人の、記録の一覧。`totals`：分けごとの、全部の数。`records`：聞かれた分けの、掲載の新しい順。`next`：続きを読むときに渡す印（続きが
 * 無ければ、null）。`seat`：本人は、まだログインしていない（席だけ。place.ts）。`nameOutdated`：名前が、直す前のものに戻っているか（隠してある記録が無ければ、見ずに false。分からなければ、null）。
 */
export type RunnerRecords = { readonly runner: Runner; readonly accountId: string | null; readonly seat: boolean; readonly nameOutdated: boolean | null; readonly totals: Readonly<Record<RecordState, number>>; readonly records: readonly RunnerRecord[]; readonly next: string | null };

const WHO = `SELECT id, account_id, ja, romaji, renamed_at FROM runners WHERE id = ?1`;
const SEAT = `SELECT 1 AS seat FROM runners AS n JOIN accounts AS a ON a.id = n.account_id WHERE n.id = ?1 AND ${seatOnly('a')}`;
type WhoRow = RunnerRow & { readonly account_id: string | null; readonly renamed_at: number | null };
// その走者の記録だけを、つながりの索引で引く（記録の表を、並びの順に見ていかない）。
const THEIRS = `FROM record_runners AS s CROSS JOIN records AS r ON r.id = s.record_id WHERE s.runner_id = ?1 AND s.seat = 0`;
const TOTALS = `SELECT ${RECORD_STATES.map((state) => `COUNT(*) FILTER (WHERE ${IN[state]}) AS ${state}`).join(', ')} ${THEIRS}`;
// `?2`・`?3` は、前の回の最後の、掲載した時刻と番号。続きがあるかを見るので、1つ多く引く。
const pageOf = (state: RecordState): string =>
  `SELECT ${RECORD_STATE}, r.description, r.link, EXISTS (SELECT 1 FROM record_requests AS q WHERE q.fixes = r.id AND q.declined_at IS NULL) AS fixing, ${summaryColumns('r')} ${THEIRS} AND ${IN[state]} AND (r.published_at, r.id) < (?2, ?3) ORDER BY r.published_at DESC, r.id DESC LIMIT ${RECORDS_PER_PAGE + 1}`;
type ListedRow = RecordRow & OutlineRow & { readonly fixing: number };

/** 走者1人の記録の、`state` の分の、`after` の続き（null なら、はじめから）。その番号の走者がいなければ、`gone`。 */
export async function listRecordsOf(env: CutBindings | undefined, db: SharedDb, _by: Admin, { id, state, after }: { readonly id: string; readonly state: RecordState; readonly after: After | null }): Promise<RunnerRecords | typeof GONE> {
  const [whos, counts, rows, seats] = await db.batch([db.prepare(WHO).bind(id), db.prepare(TOTALS).bind(id), db.prepare(pageOf(state)).bind(id, after?.at ?? Number.MAX_SAFE_INTEGER, after?.id ?? ''), db.prepare(SEAT).bind(id)]);
  const [who] = rowsOf<WhoRow>(whos);
  const [totals] = rowsOf<Record<RecordState, number>>(counts);
  if (who === undefined || totals === undefined) return GONE;
  const found = rowsOf<ListedRow>(rows);
  const records = found.slice(0, RECORDS_PER_PAGE);
  const last = records.at(-1);
  return {
    runner: runnerOf(who),
    accountId: who.account_id,
    seat: rowsOf(seats).length > 0,
    nameOutdated: totals.hidden === 0 ? false : (await fixedAfter(env))('runner-name', who.id, who.renamed_at),
    totals: { shown: totals.shown, hidden: totals.hidden, dropped: totals.dropped },
    records: records.map((row) => ({ ...recordState(row), ...outlineOf(row), hiddenAt: row.hidden_at, fixing: row.fixing !== 0 })),
    next: last === undefined || found.length <= RECORDS_PER_PAGE ? null : `${last.published_at}:${last.id}`,
  };
}

/** 隠してある記録のある走者、1人。`hidden`：隠してある記録の数。`latest`：そのうち、最後に隠した時刻。`nameOutdated`：名前が、直す前のものに戻っているか（分からなければ、null）。 */
export type HiddenRunner = { readonly runner: Runner; readonly accountId: string | null; readonly hidden: number; readonly latest: number; readonly nameOutdated: boolean | null };

// 隠してある記録だけを、その索引で引く（見せている記録が増えても、読む行は、増えない）。
const HIDDEN_ONES = `FROM records AS r CROSS JOIN record_runners AS s ON s.record_id = r.id AND s.seat = 0 WHERE ${IN.hidden}`;
const HIDDEN_RUNNERS = `SELECT n.id, n.account_id, n.ja, n.romaji, n.renamed_at, h.hidden, h.latest FROM (SELECT s.runner_id, COUNT(*) AS hidden, MAX(r.hidden_at) AS latest ${HIDDEN_ONES} GROUP BY s.runner_id) AS h JOIN runners AS n ON n.id = h.runner_id ORDER BY h.latest DESC, n.id LIMIT ${LIST_MAX}`;
const HIDDEN_TOTAL = `SELECT COUNT(DISTINCT s.runner_id) AS total ${HIDDEN_ONES}`;

/**
 * 隠してある（取り下げていない）記録のある走者を、最後に隠したのが新しい順に、`LIST_MAX` 人まで。`total` は、全部の数。操作の履歴に、もう
 * 並ばない分も、前の時点に戻したあとの当て直しで隠れた分も、だれの記録かが、ここで分かる。
 */
export async function listHiddenRunners(env: CutBindings | undefined, db: SharedDb, _by: Admin): Promise<{ readonly runners: readonly HiddenRunner[]; readonly total: number }> {
  const { rows, total } = await listOf<WhoRow & { readonly hidden: number; readonly latest: number }>(db, HIDDEN_RUNNERS, HIDDEN_TOTAL);
  const isOld = rows.length === 0 ? () => false : await fixedAfter(env);
  return { runners: rows.map((row) => ({ runner: runnerOf(row), accountId: row.account_id, hidden: row.hidden, latest: row.latest, nameOutdated: isOld('runner-name', row.id, row.renamed_at) })), total };
}

const VISIBLE = `SELECT r.id, r.shown_at ${THEIRS} AND r.hidden_at IS NULL`;
const HIDE_LOG = logRunnerSql('runner-hide', 'n.account_id', `FROM runners AS n WHERE n.id = ?3 AND EXISTS (SELECT 1 FROM record_runners AS s JOIN records AS r ON r.id = s.record_id WHERE s.runner_id = n.id AND s.seat = 0 AND r.hidden_at IS NULL)`);
// `?2` は、切ったものの記録に入れた時刻。`?3` は、入れた記録の番号（JSON）：見てから書くまでに、ほかの操作が隠していれば、時刻だけを、そこまで進める。
const HIDE_ALL = `UPDATE records SET hidden_at = MAX(?2, COALESCE(shown_at, 0) + 1) WHERE id IN (SELECT s.record_id FROM record_runners AS s WHERE s.runner_id = ?1 AND s.seat = 0) AND (hidden_at IS NULL OR (hidden_at < ?2 AND id IN (SELECT value FROM json_each(?3)))) RETURNING id, hidden_at`;

/**
 * 走者1人の、今ある記録（取り下げてあるものも）を、全部隠す（すぐに、だれにも見えなくなる。本人の一覧には、残る）。もう隠してある記録は、そのまま。
 * 返すのは、隠した数。
 */
export async function hideRecordsOf(env: CutBindings | undefined, db: SharedDb, by: Admin, id: string, now: number): Promise<{ readonly hidden: number } | typeof GONE> {
  const [whos, visible] = await db.batch([db.prepare(WHO).bind(id), db.prepare(VISIBLE).bind(id)]);
  if (rowsOf(whos).length === 0) return GONE;
  const seen = rowsOf<{ id: string; shown_at: number | null }>(visible);
  const at = seen.reduce((latest, { shown_at }) => Math.max(latest, (shown_at ?? 0) + 1), now);
  const noted = new Set(seen.map((record) => record.id));
  await noteCuts(env, [...noted].map((record) => ({ kind: 'record-hide', id: record, at, until: null })));
  const [, done] = await db.batch([db.prepare(HIDE_LOG).bind(now, by.account, id), db.prepare(HIDE_ALL).bind(id, at, JSON.stringify([...noted]))]);
  const hidden = rowsOf<{ id: string; hidden_at: number }>(done);
  // 見てから書くまでに、掲載した・見せていた：入れた記録が、無いか、行の時刻より古い。
  await noteCuts(env, hidden.filter((record) => !noted.has(record.id) || record.hidden_at !== at).map((record) => ({ kind: 'record-hide', id: record.id, at: record.hidden_at, until: null })));
  return { hidden: hidden.length };
}

const RENAME_LOG = logRunnerSql('runner-rename', 'n.account_id', `FROM runners AS n WHERE n.id = ?3 AND n.ja = ?4 AND n.romaji = ?5`);
const RENAME = `UPDATE runners SET ja = ?4, romaji = ?5, renamed_at = MAX(?6, COALESCE(renamed_at, 0) + 1, ${sinceShown('FROM record_runners AS t JOIN records AS r ON r.id = t.record_id WHERE t.runner_id = ?1')}) WHERE id = ?1 AND ja = ?2 AND romaji = ?3 RETURNING id, ja, romaji, renamed_at`;
// 直せなかったとき：入れた記録の時刻まで、行の時刻だけを進める（行にある名前は、その時刻の、今の名前）。
const CAUGHT_UP = `UPDATE runners SET renamed_at = ?2 WHERE id = ?1 AND COALESCE(renamed_at, 0) < ?2`;

/** 走者の名前を、直す（すぐ効く）。見た名前（`seen`）と違っていれば、何も変えずに `changed`。今と同じ名前なら、そのまま。 */
export async function renameRunner(env: CutBindings | undefined, db: SharedDb, by: Admin, { id, seen, name }: { readonly id: string; readonly seen: RunnerName; readonly name: RunnerName }, now: number): Promise<{ readonly renamed: Runner } | { readonly refused: 'gone' | 'changed' }> {
  const who = await db.prepare(WHO).bind(id).first<WhoRow>();
  if (who === null) return GONE;
  if (who.ja !== seen.ja || who.romaji !== seen.romaji) return { refused: 'changed' };
  if (who.ja === name.ja && who.romaji === name.romaji) return { renamed: runnerOf(who) };
  const noted = Math.max(now, (who.renamed_at ?? 0) + 1);
  await noteCut(env, { kind: 'runner-name', id, at: noted, until: null });
  const [, renamed] = await db.batch([
    db.prepare(RENAME_LOG).bind(now, by.account, id, seen.ja, seen.romaji),
    db.prepare(RENAME).bind(id, seen.ja, seen.romaji, name.ja, name.romaji, now),
    db.prepare(CAUGHT_UP).bind(id, noted),
  ]);
  const [row] = rowsOf<RunnerRow & { renamed_at: number }>(renamed);
  if (row === undefined) return { refused: 'changed' };
  if (row.renamed_at !== noted) await noteCut(env, { kind: 'runner-name', id, at: row.renamed_at, until: null });
  return { renamed: runnerOf(row) };
}
