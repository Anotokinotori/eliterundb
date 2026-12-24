// 公開する記録・走者・ルートを、読む所（DK-0125）。だれにでも返す答えは、どれも、ここで読んだ値から作る。
//
// - 見せるのは、隠されても、取り下げられてもいなくて、つながる走者の1人は、退会の予約をしていない記録だけ（`SHOWN`）。
// - 走者（名前）は、見せる記録があって、退会の予約をしていないときだけ。公開ルートの版は、見せる記録が、それを使っているときだけ。
// - 見せないものは、無いのと同じ null（訳は、返さない）。アカウントの番号は、読まない。
// - ここが作った値は、覚えておく（`isShown`）。答えに出す所は、`publicAnswer` を通す。
import type { PublicRoute, PublicRouteVersion, RecordContent, RecordSummary } from '@eliterundb/domain';
import { rowsOf } from '../admin/log.ts';
import type { SharedDb } from '../shared/db.ts';
import { contentOf, type ContentRow, summaryColumns, summaryOf, type SummaryRow } from './content.ts';
import { type Runner, runnerOf, type RunnerRow } from './names.ts';

/** 走者（`p`）が、退会の予約をしていない。アカウントの無い走者は、予約が無い。 */
const HERE = `NOT EXISTS (SELECT 1 FROM withdrawals AS w WHERE w.account_id = p.account_id)`;
/** 記録（`r`）を、見せる。 */
const SHOWN = `r.hidden_at IS NULL AND r.dropped_at IS NULL AND EXISTS (SELECT 1 FROM record_runners AS s JOIN runners AS p ON p.id = s.runner_id WHERE s.record_id = r.id AND ${HERE})`;

declare const SEEN: unique symbol;
/** ここが作った値。 */
export type Shown<T extends object> = T & { readonly [SEEN]: true };
const MADE = new WeakSet<object>();
function shown<T extends object>(value: T): Shown<T> {
  MADE.add(value);
  return value as Shown<T>;
}
/** ここが作った値、そのものか（型を名乗らせた値・写して作り直した値は、違う）。 */
export function isShown(value: unknown): value is Shown<object> {
  return typeof value === 'object' && value !== null && MADE.has(value);
}
/** だれにでも返す答えに、出す値。ここが作った値でなければ、投げる。 */
export function publicAnswer<T extends object>(value: Shown<T>): T {
  if (!isShown(value)) throw new Error('the value was not read as public');
  return value;
}

/** 見せる記録、1件の全部。`runners` は、席の順。 */
export type ShownRecord = Shown<{ readonly id: string; readonly content: RecordContent; readonly runners: readonly Runner[]; readonly publishedAt: number; readonly changedAt: number }>;
/** 見せる走者と、その見せる記録（掲載の新しい順）。 */
export type ShownRunner = Shown<Runner & { readonly records: readonly { readonly id: string; readonly summary: RecordSummary; readonly publishedAt: number }[] }>;
/** 見せる、公開ルートの版。 */
export type ShownRoute = Shown<{ readonly route: PublicRoute; readonly version: PublicRouteVersion; readonly runner: Runner }>;

const RECORD = `SELECT r.id, r.core, r.extras, r.description, r.link, r.published_at, r.changed_at FROM records AS r WHERE r.id = ?1 AND ${SHOWN}`;
const RUNNERS = `SELECT p.id, p.ja, p.romaji FROM record_runners AS t JOIN runners AS p ON p.id = t.runner_id WHERE t.record_id = ?1 AND ${HERE} ORDER BY t.seat`;

export async function shownRecord(db: SharedDb, id: string): Promise<ShownRecord | null> {
  const [records, runners] = await db.batch([RECORD, RUNNERS].map((sql) => db.prepare(sql).bind(id)));
  const [row] = rowsOf<ContentRow & { id: string; published_at: number; changed_at: number }>(records);
  if (row === undefined) return null;
  return shown({ id: row.id, content: contentOf(row), runners: rowsOf<RunnerRow>(runners).map(runnerOf), publishedAt: row.published_at, changedAt: row.changed_at });
}

const RUNNER = `SELECT p.id, p.ja, p.romaji FROM runners AS p WHERE p.id = ?1 AND ${HERE}`;
const RECORDS_OF = `SELECT r.id, r.published_at, ${summaryColumns('r')} FROM record_runners AS t JOIN records AS r ON r.id = t.record_id WHERE t.runner_id = ?1 AND ${SHOWN} ORDER BY r.published_at DESC, r.id`;

export async function shownRunner(db: SharedDb, id: string): Promise<ShownRunner | null> {
  const [runners, records] = await db.batch([RUNNER, RECORDS_OF].map((sql) => db.prepare(sql).bind(id)));
  const [runner] = rowsOf<RunnerRow>(runners);
  const rows = rowsOf<SummaryRow & { id: string; published_at: number }>(records);
  if (runner === undefined || rows.length === 0) return null;
  return shown({ ...runnerOf(runner), records: rows.map((row) => ({ id: row.id, summary: summaryOf(row), publishedAt: row.published_at })) });
}

const ROUTE = `SELECT v.id AS version, v.stops, o.id AS route, o.name, o.reuse, p.id, p.ja, p.romaji FROM public_route_versions AS v JOIN public_routes AS o ON o.id = v.route_id JOIN runners AS p ON p.id = o.runner_id WHERE v.id = ?1 AND ${HERE} AND EXISTS (SELECT 1 FROM records AS r WHERE r.route_version = v.id AND ${SHOWN})`;

export async function shownRoute(db: SharedDb, version: string): Promise<ShownRoute | null> {
  const row = await db.prepare(ROUTE).bind(version).first<RunnerRow & { version: string; stops: string; route: string; name: string; reuse: number }>();
  if (row === null) return null;
  return shown({
    route: { id: row.route, name: row.name, reuse: row.reuse !== 0 } as PublicRoute,
    version: { id: row.version, route: row.route, stops: JSON.parse(row.stops) } as PublicRouteVersion,
    runner: runnerOf(row),
  });
}
