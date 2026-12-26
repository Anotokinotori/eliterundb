// 公開する記録・走者・ルートを、読む所（DK-0125・DK-0143）。だれにでも返す答えは、どれも、ここで読んだ値から作る。
//
// - 見せるのは、隠されても、取り下げられてもいなくて、つながる走者の1人は、退会の予約をしていない記録だけ（`SHOWN`）。
// - 走者（名前）は、見せる記録があって、退会の予約をしていないときだけ。公開ルートの版は、見せる記録が、それを使っているときだけ。
// - 見せないものは、無いのと同じ null（訳は、返さない）。アカウントの番号は、読まない。答えに出さない列も、読まない。
// - 答えは、だれが聞いても同じ、いつ聞いても同じ：聞いた人・ログインの有無・時計・環境の値を、ここでは受け取らない。変わるのは、
//   共有のデータと、コードが変わったときだけ。
// - ここが作った値は、覚えておく（`isShown`）。答えに出す所は、`publicBody` を通す（道は、showing.ts で作る）。
import { catalogOf, costTableOf, type PartsListPage, type PublicRoute, type PublicRouteVersion, type RecordContent, type RecordListPage, type RecordSource, type RecordSummary } from '@eliterundb/domain';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import { rowsOf } from '../admin/log.ts';
import { entryOf } from '../catalog/entries.ts';
import type { SharedDb } from '../shared/db.ts';
import { contentOf, type ContentRow, setsJson, shows, sourceJson, sourceOf, summaryColumns, summaryJson, summaryOf, type SummaryRow } from './content.ts';
import { type Runner, runnerOf, type RunnerRow } from './names.ts';
import { MARK, type MarkRow, nextOf, type Place } from './shown-mark.ts';

/** 走者（`p`）が、退会の予約をしていない。アカウントの無い走者は、予約が無い。 */
const HERE = `NOT EXISTS (SELECT 1 FROM withdrawals AS w WHERE w.account_id = p.account_id)`;
/** 記録（`r`）を、見せる。 */
const SHOWN = `r.hidden_at IS NULL AND r.dropped_at IS NULL AND EXISTS (SELECT 1 FROM record_runners AS s JOIN runners AS p ON p.id = s.runner_id WHERE s.record_id = r.id AND ${HERE})`;

declare const SEEN: unique symbol;
/** ここが作った値。 */
export type Shown<T extends object> = T & { readonly [SEEN]: true };
const MADE = new WeakSet<object>();
function shown<T extends object>(value: T): Shown<T> {
  freeze(value);
  MADE.add(value);
  return value as Shown<T>;
}
/** 中の値まで、書き換えられないようにする（書き換えようとすると、投げる）。 */
function freeze(value: unknown): void {
  if (typeof value !== 'object' || value === null) return;
  Object.freeze(value);
  for (const one of Object.values(value)) freeze(one);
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

/** ここが組み立てた、答えの文字（JSON）。`T` は、読み戻したときの形。文字は、`publicBody` だけが取り出せる。 */
export type ShownText<T> = { readonly [SEEN]: T };
const TEXTS = new WeakMap<object, string>();
function shownText<T>(text: string): ShownText<T> {
  const handle = Object.freeze({}) as ShownText<T>;
  TEXTS.set(handle, text);
  return handle;
}
/** だれにでも返す答えの、文字（JSON）。ここが作った値・組み立てた文字でなければ、投げる。 */
export const publicBody = (value: Shown<object> | ShownText<unknown>): string => TEXTS.get(value) ?? JSON.stringify(publicAnswer(value as Shown<object>));

/** 公開ルートの版と、その見出し・持ち主。 */
export type RouteInUse = { readonly route: PublicRoute; readonly version: PublicRouteVersion; readonly runner: Runner };
/** 見せる記録、1件の全部。`runners` は、席の順。`source` は、出どころ（ほかの場所から読んだ記録でなければ null）。`route` は、使った公開ルートの版（使っていない・見せないなら null）。 */
export type RecordDetail = { readonly id: string; readonly content: RecordContent; readonly runners: readonly Runner[]; readonly publishedAt: number; readonly source: RecordSource | null; readonly route: RouteInUse | null };
export type ShownRecord = Shown<RecordDetail>;
/** 見せる走者と、その見せる記録（掲載の新しい順）。 */
export type ShownRunner = Shown<Runner & { readonly records: readonly { readonly id: string; readonly summary: RecordSummary; readonly publishedAt: number; readonly source: RecordSource | null }[] }>;
/** 見せる、公開ルートの版。 */
export type ShownRoute = Shown<RouteInUse>;

const RECORD = `SELECT r.id, r.core, r.extras, r.description, r.link, r.published_at, ${sourceJson('r')} AS source FROM records AS r WHERE r.id = ?1 AND ${SHOWN}`;
const RUNNERS = `SELECT p.id, p.ja, p.romaji FROM record_runners AS t JOIN runners AS p ON p.id = t.runner_id WHERE t.record_id = ?1 AND ${HERE} ORDER BY t.seat`;

/** 公開ルートの版（番号は、式 `version`）。 */
const routeSql = (version: string): string =>
  `SELECT v.id AS version, v.stops, o.id AS route, o.name, o.reuse, p.id, p.ja, p.romaji FROM public_route_versions AS v JOIN public_routes AS o ON o.id = v.route_id JOIN runners AS p ON p.id = o.runner_id WHERE v.id = ${version} AND ${HERE} AND EXISTS (SELECT 1 FROM records AS r WHERE r.route_version = v.id AND ${SHOWN})`;
type RouteRow = RunnerRow & { readonly version: string; readonly stops: string; readonly route: string; readonly name: string; readonly reuse: number };
const routeOf = (row: RouteRow): RouteInUse => ({
  route: { id: row.route, name: row.name, reuse: row.reuse !== 0 } as PublicRoute,
  version: { id: row.version, route: row.route, stops: JSON.parse(row.stops) } as PublicRouteVersion,
  runner: runnerOf(row),
});

const ROUTE_OF = routeSql(`(SELECT q.route_version FROM records AS q WHERE q.id = ?1)`);

/** 見せる記録、1件の全部。記録・走者・ルートの版は、1つの取引で読む。 */
export async function shownRecord(db: SharedDb, id: string): Promise<ShownRecord | null> {
  const [records, runners, routes] = await db.batch([RECORD, RUNNERS, ROUTE_OF].map((sql) => db.prepare(sql).bind(id)));
  const [row] = rowsOf<ContentRow & { id: string; published_at: number; source: string | null }>(records);
  if (row === undefined) return null;
  const [route] = rowsOf<RouteRow>(routes);
  return shown({ id: row.id, content: contentOf(row), runners: rowsOf<RunnerRow>(runners).map(runnerOf), publishedAt: row.published_at, source: sourceOf(row.source), route: route === undefined ? null : routeOf(route) });
}

const RUNNER = `SELECT p.id, p.ja, p.romaji FROM runners AS p WHERE p.id = ?1 AND ${HERE}`;
const RECORDS_OF = `SELECT r.id, r.published_at, ${sourceJson('r')} AS source, ${summaryColumns('r')} FROM record_runners AS t JOIN records AS r ON r.id = t.record_id WHERE t.runner_id = ?1 AND ${SHOWN} ORDER BY r.published_at DESC, r.id`;

export async function shownRunner(db: SharedDb, id: string): Promise<ShownRunner | null> {
  const [runners, records] = await db.batch([RUNNER, RECORDS_OF].map((sql) => db.prepare(sql).bind(id)));
  const [runner] = rowsOf<RunnerRow>(runners);
  const rows = rowsOf<SummaryRow & { id: string; published_at: number; source: string | null }>(records);
  if (runner === undefined || rows.length === 0) return null;
  return shown({ ...runnerOf(runner), records: rows.map((row) => ({ id: row.id, summary: summaryOf(row), publishedAt: row.published_at, source: sourceOf(row.source) })) });
}

const ROUTE = routeSql('?1');

export async function shownRoute(db: SharedDb, version: string): Promise<ShownRoute | null> {
  const row = await db.prepare(ROUTE).bind(version).first<RouteRow>();
  return row === null ? null : shown(routeOf(row));
}

/** 一覧の1件（domain の `ListedRecord`）の JSON を、文の中で作る。走者は、席の順。 */
const LISTED = `json_object('id', r.id, 'runners', json((SELECT json_group_array(json_object('id', p.id, 'name', json_object('ja', p.ja, 'romaji', p.romaji)) ORDER BY t.seat) FROM record_runners AS t JOIN runners AS p ON p.id = t.runner_id WHERE t.record_id = r.id AND ${HERE})), 'publishedAt', r.published_at, 'loadExcludedMs', r.extras -> '$.loadExcludedMs', 'source', ${sourceJson('r')}, 'summary', ${summaryJson('r')})`;
/** 1回分の、見せる記録（`r`）。掲載の新しい順。`?1`・`?2` は、続きの場所。`?3` は、件数。 */
const PAGE = `FROM records AS r WHERE (r.published_at, r.id) < (?1, ?2) AND ${SHOWN} ORDER BY r.published_at DESC, r.id DESC LIMIT ?3`;
const LIST = `SELECT r.id, r.published_at, ${LISTED} AS record ${PAGE}`;
const APPROVED = `SELECT entry FROM catalog_entries WHERE entry IS NOT NULL`;
/** どの記録よりも前の場所。 */
const START: Place = { publishedAt: Number.MAX_SAFE_INTEGER, id: '' };

/** 1回分（`found`。`size` より1件多く読んだもの）の、前と後ろの、続きの値。2つとも、一緒に読んだ印から作る。後ろが無ければ、`next` は null。 */
async function aroundOf(mark: string | null, after: Place | null, found: readonly { readonly id: string; readonly published_at: number }[], size: number): Promise<{ readonly asked: string | null; readonly next: string | null }> {
  const last = found.length > size ? found[size - 1] : undefined;
  return { asked: after === null ? null : await nextOf(mark, after), next: last === undefined ? null : await nextOf(mark, { publishedAt: last.published_at, id: last.id }) };
}

/**
 * 一覧の1回分（`after` の続きから、`size` 件まで）と、読んだときの印。印・記録・金数の表は、1つの取引で読む。
 * 金数の表（はじめの表に、管理者が承認した分を重ねたもの）は、はじめの1回にだけ付ける。
 */
export async function shownPage(db: SharedDb, after: Place | null, size: number): Promise<{ readonly mark: string | null; readonly page: ShownText<RecordListPage> }> {
  const from = after ?? START;
  const [marks, listed, approved] = await db.batch([db.prepare(MARK), db.prepare(LIST).bind(from.publishedAt, from.id, size + 1), ...(after === null ? [db.prepare(APPROVED)] : [])]);
  const mark = rowsOf<MarkRow>(marks)[0]?.mark ?? null;
  const found = rowsOf<{ id: string; published_at: number; record: string }>(listed);
  const { asked, next } = await aroundOf(mark, after, found, size);
  const costs = after === null ? costTableOf(catalogOf(CATALOG_BASE, rowsOf<{ entry: string }>(approved).flatMap(({ entry }) => entryOf(entry) ?? []))) : null;
  return { mark, page: shownText(`{"records":[${found.slice(0, size).map((row) => row.record).join(',')}],"costs":${JSON.stringify(costs)},"after":${JSON.stringify(asked)},"next":${JSON.stringify(next)}}`) };
}

const LAYOUT = `r.extras ->> '$.tsurumi.layout'`;
/** 集計に使う分（domain の `ListedParts`）の JSON。どれも出していなければ、NULL。 */
const PARTS = `SELECT r.id, r.published_at, CASE WHEN ${shows('r', 'artifacts')} OR ${LAYOUT} IS NOT NULL OR r.route_version IS NOT NULL THEN json_object('id', r.id, 'sets', json(${setsJson('r')}), 'tsurumi', ${LAYOUT}, 'route', r.route_version) END AS parts ${PAGE}`;
/** その記録が使った、見せる版の、点（domain の `RouteMarks`）の JSON。点は、版ごとに、1度だけ読む。 */
const MARKS = `SELECT (SELECT json_object('id', v.id, 'warps', json_group_array(json_array(s.value ->> '$.at.map', s.value ->> '$.warp')) FILTER (WHERE s.value ->> '$.kind' = 'warp'), 'groups', json_group_array(json_array(s.value ->> '$.at.map', s.value ->> '$.at.floor', CAST(round(s.value ->> '$.at.x') AS INTEGER), CAST(round(s.value ->> '$.at.y') AS INTEGER))) FILTER (WHERE s.value ->> '$.kind' = 'enemyGroup')) FROM json_each(v.stops) AS s) AS marks FROM public_route_versions AS v JOIN public_routes AS o ON o.id = v.route_id JOIN runners AS p ON p.id = o.runner_id WHERE v.id IN (SELECT q.route_version FROM (SELECT r.route_version ${PAGE}) AS q) AND ${HERE} ORDER BY v.id`;

/** 集計に使う分の1回分（`after` の続きから、`size` 件の記録の分）と、読んだときの印。1つの取引で読む。続きの値は、`shownPage` と同じ形。 */
export async function partsPage(db: SharedDb, after: Place | null, size: number): Promise<{ readonly mark: string | null; readonly page: ShownText<PartsListPage> }> {
  const from = after ?? START;
  const [marks, listed, routes] = await db.batch([db.prepare(MARK), db.prepare(PARTS).bind(from.publishedAt, from.id, size + 1), db.prepare(MARKS).bind(from.publishedAt, from.id, size)]);
  const mark = rowsOf<MarkRow>(marks)[0]?.mark ?? null;
  const found = rowsOf<{ id: string; published_at: number; parts: string | null }>(listed);
  const records = found.slice(0, size).flatMap(({ parts }) => parts ?? []);
  const { asked, next } = await aroundOf(mark, after, found, size);
  return { mark, page: shownText(`{"records":[${records.join(',')}],"routes":[${rowsOf<{ marks: string }>(routes).map((row) => row.marks).join(',')}],"after":${JSON.stringify(asked)},"next":${JSON.stringify(next)}}`) };
}
