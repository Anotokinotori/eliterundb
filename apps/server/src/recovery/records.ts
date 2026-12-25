// 共有のデータを、前の時点に戻したあとの、公開する記録（DK-0134）：切ったもの・消したものの記録（cuts.ts）の当て直し方と、戻す前の写しから
// 足し直すもの。使うのは、reapply.ts（1つの取引で送る）。
//
// - 当て直し方（`RECORD_STEPS`）：時刻を比べるのは、行に、比べる時刻があるときだけ。消した記録・消した走者の行は、時刻を見ずに、消す。
//   - 取り下げ（`record-drop`）は、まだ取り下げていなければ、付ける（行が、その取り下げを戻したあとの姿か、その時刻より後に掲載したものなら、
//     付けない）。消す時刻は、今から `DROP_WAIT_MS` あと。戻した（`record-return`）は、それより前の取り下げを、外す。
//   - 隠した（`record-hide`）は、隠れていなければ、隠す（行が、その隠しを外して見せたあとの姿なら、隠さない）。
//   - 狭めた（`record-narrow`）：行が、その前に狭めたままなら、任意の部分を、全部外す（どの部分を狭めたかは、記録に無い）。その時刻より
//     後に掲載した行は、狭めたあとの中身なので、変えない。
//   - 走者の名前を直した（`runner-name`）：走者の行が、その前の名前のままなら、その走者のつながる記録を、全部隠す。その時刻より後に掲載した・
//     見せた記録は、管理者が、今の名前を見ているので、変えない。直したあとの名前が、戻す前の写しにあれば、先に、その名前にそろう（下）。
//   - 直した（`record-fix`）：行の中身が、その前のままなら、隠す。直したあとの中身が、戻す前の写しにあれば、直す申請として足す（下）。
//   - speedrun.com の走者を外した（`runner-part`。DK-0166）：それより前の結び付きが残っていれば、外す。結び付けた（`runner-link`）：それより前の、
//     ほかの先への結び付きは、外す。まだ結び付いていなければ、相手が、退会の予約をしている（まだ消し始めていない）ときだけ、結び付ける。相手が
//     消し始めているか、アカウントが無いか、結び付けられなければ、その走者が載せた記録を隠す（一緒に消える走者は、`runner-erase` で消す）。そのほかでは、結び付けない（管理者が、もう1度、結び付ける）。
//     取り下げなどの記録と、退会の予約より後に当てる。走者の行が無ければ、することが無い（載せ直すときに、候補に出る。records/src-place.ts）。
// - 足し直すもの（`recordsBefore` が、写しから選ぶ）：どれも、もう1度、管理者が承認するまで、見えない。
//   - 走者の名前と番号（アカウントのある人だけ。もういる人の名前は、写しの値にそろえる）・公開に使ったルートと版の番号。
//   - 申請は、戻した先にあったものを、全部消してから、入れ直す。待っている申請は、写しが、サイトを止めたあとに取ったものなら、写しの
//     とおりに（それより古い写しには、取り消したもの・出し直す前のものが、入りうる）。写しが無ければ、空にする。`revision` は、入れ直した
//     時刻から（戻す前の申請と、見分ける）。
//   - 直す申請は、当て直したあとも、その記録を出した人のものだけ。
//   - 戻した先より後に承認した記録は、同じ番号の、新しい申請に。取り下げた・隠した・消したものと、ほかの場所から読んで載せたもの（候補に、もう1度出る。
//     出どころは、申請に入らない）は、足さない。写しの行が、狭めた・直した
//     記録より前の姿なら、それも足さない。
import { DAY_MS, RECORD_PARTS } from '@eliterundb/domain';
import { CONTENT_COLUMNS, narrowed } from '../records/content.ts';
import { DROP_WAIT_MS } from '../records/published.ts';
import { mine, reseating } from '../records/rules.ts';
import type { SharedDb, SharedStatement } from '../shared/db.ts';
import { bytesOf, CHUNK_BYTES, rowsIn, type SharedCopy, type TableRows } from './backup-format.ts';
import { ownersIn } from './compare.ts';
import type { Cut, CutKind } from './cuts.ts';

type Row = TableRows['rows'][number];

// どの文も、`?1` は、記録の並び（JSON）。`?2` は、取り下げた記録の、消す時刻。
const DROP = `UPDATE records SET dropped_at = j.value ->> 'at', due_at = ?2 FROM json_each(?1) AS j WHERE records.id = j.value ->> 'id' AND records.dropped_at IS NULL AND COALESCE(records.returned_at, 0) < j.value ->> 'at' AND records.published_at <= j.value ->> 'at' RETURNING id`;
const RETURN = `UPDATE records SET dropped_at = NULL, due_at = NULL, returned_at = j.value ->> 'at' FROM json_each(?1) AS j WHERE records.id = j.value ->> 'id' AND records.dropped_at < j.value ->> 'at' AND records.erasing_at IS NULL RETURNING id`;
const ERASE = `DELETE FROM records WHERE id IN (SELECT j.value ->> 'id' FROM json_each(?1) AS j) RETURNING id`;
const HIDE = `UPDATE records SET hidden_at = j.value ->> 'at' FROM json_each(?1) AS j WHERE records.id = j.value ->> 'id' AND records.hidden_at IS NULL AND COALESCE(records.shown_at, 0) < j.value ->> 'at' RETURNING id`;
const FIX = `UPDATE records SET hidden_at = j.value ->> 'at' FROM json_each(?1) AS j WHERE records.id = j.value ->> 'id' AND records.hidden_at IS NULL AND records.changed_at < j.value ->> 'at' RETURNING id`;
const ALL = narrowed('records', RECORD_PARTS);
const NARROW = `UPDATE records SET extras = ${ALL.extras}, description = ${ALL.description}, route_version = ${ALL.routeVersion}, revision = records.revision + 1, narrowed_at = j.value ->> 'at' FROM json_each(?1) AS j WHERE records.id = j.value ->> 'id' AND COALESCE(records.narrowed_at, 0) < j.value ->> 'at' AND records.published_at <= j.value ->> 'at' RETURNING id`;
const HIDE_OLD_NAME = `UPDATE records SET hidden_at = j.value ->> 'at' FROM json_each(?1) AS j JOIN runners AS n ON n.id = j.value ->> 'id' JOIN record_runners AS t ON t.runner_id = n.id WHERE records.id = t.record_id AND COALESCE(n.renamed_at, 0) < j.value ->> 'at' AND records.hidden_at IS NULL AND records.published_at <= j.value ->> 'at' AND COALESCE(records.shown_at, 0) < j.value ->> 'at' RETURNING id`;
// 走者の結び付き。`linked_at` は、結び付けたか、外した、最後の時刻。
const LINKED_NOW = `runners.id = j.value ->> 'id' AND runners.linked_to IS NOT NULL AND runners.linked_at < j.value ->> 'at'`;
const part = (when: string): string => `UPDATE runners SET linked_to = NULL, linked_at = j.value ->> 'at' FROM json_each(?1) AS j WHERE ${LINKED_NOW} AND ${when} RETURNING id`;
const PART = part('TRUE');
const PART_FROM_OTHERS = part(`runners.linked_to IS NOT j.value ->> 'other'`);
const unlinked = (n: string): string => `${n}.id = j.value ->> 'id' AND ${n}.linked_to IS NULL AND COALESCE(${n}.linked_at, 0) <= j.value ->> 'at'`;
const LEAVING = `EXISTS (SELECT 1 FROM withdrawals AS w WHERE w.account_id = j.value ->> 'other')`;
const CAN_STAY = `EXISTS (SELECT 1 FROM withdrawals AS w WHERE w.account_id = j.value ->> 'other' AND w.erasing_at IS NULL)`;
const LINK_AGAIN = `UPDATE runners SET linked_to = j.value ->> 'other', linked_at = j.value ->> 'at' FROM json_each(?1) AS j WHERE ${unlinked('runners')} AND ${CAN_STAY} AND EXISTS (SELECT 1 FROM runners AS o WHERE o.account_id = j.value ->> 'other') RETURNING id`;
const RESEAT = reseating(`SELECT j.value ->> 'id' FROM json_each(?1) AS j`);
const HIDE_UNLINKED = `UPDATE records SET hidden_at = j.value ->> 'at' FROM json_each(?1) AS j JOIN runners AS n ON ${unlinked('n')} WHERE records.placed_as = n.id AND (${LEAVING} OR NOT EXISTS (SELECT 1 FROM accounts AS a WHERE a.id = j.value ->> 'other')) AND records.hidden_at IS NULL AND records.published_at <= j.value ->> 'at' AND COALESCE(records.shown_at, 0) < j.value ->> 'at' RETURNING id`;
const ERASE_RUNNER = `DELETE FROM runners WHERE id IN (SELECT j.value ->> 'id' FROM json_each(?1) AS j) RETURNING id`;

type RecordKind = Extract<CutKind, `record-${string}` | `runner-${string}`>;
/** 種類ごとの、当て直し方（文が、いくつかのものもある）。 */
export const RECORD_STEPS: Readonly<Record<RecordKind, (db: SharedDb, cuts: string, now: number) => SharedStatement | readonly SharedStatement[]>> = {
  'record-drop': (db, cuts, now) => db.prepare(DROP).bind(cuts, now + DROP_WAIT_MS),
  'record-return': (db, cuts) => db.prepare(RETURN).bind(cuts),
  'record-erase': (db, cuts) => db.prepare(ERASE).bind(cuts),
  'record-hide': (db, cuts) => db.prepare(HIDE).bind(cuts),
  'record-narrow': (db, cuts) => db.prepare(NARROW).bind(cuts),
  'record-fix': (db, cuts) => db.prepare(FIX).bind(cuts),
  'runner-link': (db, cuts) => [PART_FROM_OTHERS, LINK_AGAIN, RESEAT, HIDE_UNLINKED].map((sql) => db.prepare(sql).bind(cuts)),
  'runner-part': (db, cuts) => [PART, RESEAT].map((sql) => db.prepare(sql).bind(cuts)),
  'runner-erase': (db, cuts) => db.prepare(ERASE_RUNNER).bind(cuts),
  'runner-name': (db, cuts) => db.prepare(HIDE_OLD_NAME).bind(cuts),
};

/** 足し直す申請の、1つ。`before`：直す記録の中身が、この時刻より前のときだけ、足す（null なら、記録があれば、足す）。 */
type Asked = { readonly before: number | null; readonly [column: string]: unknown };
/** 戻す前の写しから選んだ、足し直すもの。 */
export type RecordsBefore = { readonly runners: readonly Row[]; readonly routeIds: readonly Row[]; readonly requests: readonly Asked[] };

/** 記録の中身が使うルートを、申請に添える形（JSON）にする。点の列は、公開した版の字のまま（承認のときに、字で比べる）。 */
function routesIn(copy: SharedCopy): (version: unknown) => string | null {
  const routes = new Map(rowsIn(copy, 'public_routes').map((row) => [row['id'], row]));
  const versions = new Map(rowsIn(copy, 'public_route_versions').map((row) => [row['id'], row]));
  return (id) => {
    const version = versions.get(id);
    const route = routes.get(version?.['route_id']);
    if (version === undefined || route === undefined) return null;
    const head = JSON.stringify({ id: route['id'], name: route['name'], reuse: route['reuse'] !== 0 });
    return `{"route":${head},"version":{"id":${JSON.stringify(id)},"route":${JSON.stringify(route['id'])},"stops":${String(version['stops'])}}}`;
  };
}

/**
 * 足し直すものを、写し（戻す前の姿）から選ぶ。`after` は、戻した先（時計のずれの分だけ、1日前から選ぶ。戻した先にある記録は、足す側が、
 * 変えない）。`last`：写しが、サイトを止めたあとに取った、戻す直前の姿か。
 */
export function recordsBefore(copy: SharedCopy, { after, last, cuts }: { readonly after: number; readonly last: boolean; readonly cuts: readonly Cut[] }): RecordsBefore {
  const cutAt = (kind: CutKind) => new Map(cuts.filter((cut) => cut.kind === kind).map((cut) => [cut.id as unknown, cut.at]));
  const [drops, erased, hides, narrows, fixes] = (['record-drop', 'record-erase', 'record-hide', 'record-narrow', 'record-fix'] as const).map(cutAt) as [Map<unknown, number>, Map<unknown, number>, Map<unknown, number>, Map<unknown, number>, Map<unknown, number>];
  const owners = ownersIn(copy);
  const routeOf = routesIn(copy);
  const records = rowsIn(copy, 'records');
  const asked = (row: Row, fixes: string | null, before: number | null): Asked => ({ ...row, fixes, account_id: owners.get(row['id']) ?? null, sent_key: row['id'], route: routeOf(row['route_version']), asked_at: row['changed_at'], before });
  // 直したあとの中身が、入っていない行（前の復元のあと、直す申請が、まだ待っている行も）。
  const isUnfixed = (row: Row): boolean => (fixes.get(row['id']) ?? 0) > Number(row['changed_at']);
  // 狭めた・直した記録より前の姿の行（止めたあとの写しなら、それが、いちばん新しい姿）。
  const isPast = (row: Row): boolean => !last && (isUnfixed(row) || (narrows.get(row['id']) ?? 0) > Math.max(Number(row['narrowed_at']), Number(row['published_at']) - 1));
  const isPulled = (row: Row): boolean => row['dropped_at'] !== null || row['hidden_at'] !== null || (drops.get(row['id']) ?? 0) > Number(row['returned_at'] ?? 0) || (hides.get(row['id']) ?? 0) > Number(row['shown_at'] ?? 0) || erased.has(row['id']);
  return {
    runners: rowsIn(copy, 'runners').filter((row) => row['account_id'] !== null),
    routeIds: rowsIn(copy, 'public_route_ids'),
    requests: [
      ...records.filter((row) => fixes.has(row['id']) && !isUnfixed(row) && !isPast(row)).map((row) => asked(row, String(row['id']), fixes.get(row['id']) ?? null)),
      ...records.filter((row) => (row['source'] ?? null) === null && Number(row['published_at']) > after - DAY_MS && !isPulled(row) && !isPast(row)).map((row) => asked(row, null, null)),
      ...(last ? rowsIn(copy, 'record_requests').filter((row) => row['declined_at'] === null) : []).map((row) => ({ ...row, before: null })),
    ],
  };
}

/** 行の並びを、`columns` の順の値の JSON にして、1つの値の大きさまでの、束に分ける。 */
function chunksOf(rows: readonly Row[], columns: readonly string[]): readonly string[] {
  const chunks: string[][] = [];
  let size = CHUNK_BYTES;
  for (const row of rows) {
    const text = JSON.stringify(columns.map((column) => row[column] ?? null));
    const bytes = bytesOf(text) + 1;
    if (size + bytes > CHUNK_BYTES) {
      chunks.push([]);
      size = 0;
    }
    chunks[chunks.length - 1]?.push(text);
    size += bytes;
  }
  return chunks.map((chunk) => `[${chunk.join(',')}]`);
}

const RUNNER = ['id', 'account_id', 'ja', 'romaji', 'made_at', 'added_on', 'added', 'sent_on', 'renamed_at', 'named_on', 'named'];
const RETURN_RUNNERS = `INSERT INTO runners (${RUNNER.join(', ')}) SELECT ${RUNNER.map((_column, i) => `j.value ->> ${i}`).join(', ')} FROM json_each(?1) AS j JOIN accounts AS a ON a.id = j.value ->> 1 WHERE TRUE ON CONFLICT (id) DO UPDATE SET ${RUNNER.slice(2).map((column) => `${column} = excluded.${column}`).join(', ')} ON CONFLICT DO NOTHING`;
/** 走者を足し直し、もういる人の名前（と、直した時刻・その日の回数）を、写しの値にそろえる文（切ったものの記録より、先に当てる）。 */
export const returningRunners = (db: SharedDb, { runners }: RecordsBefore): readonly SharedStatement[] => chunksOf(runners, RUNNER).map((chunk) => db.prepare(RETURN_RUNNERS).bind(chunk));

const FORGET_REQUESTS = `DELETE FROM record_requests`;
const ASKED = ['id', 'fixes', 'account_id', 'sent_key', ...CONTENT_COLUMNS.split(', '), 'route', 'asked_at'];
const MEASURED = `(${['core', 'extras', 'description', 'link', 'route'].map((column) => `COALESCE(LENGTH(CAST(j.value ->> ${ASKED.indexOf(column)} AS BLOB)), 0)`).join(' + ')})`;
// 新しい記録の申請は、その番号の記録が、無いときだけ。直す申請は、その人が出した、その記録が、あって、（`before` があれば）中身がそれより前のときだけ。
const RETURN_REQUESTS = `INSERT INTO record_requests (${ASKED.join(', ')}, revision, bytes) SELECT ${ASKED.map((_column, i) => `j.value ->> ${i}`).join(', ')}, ?2, ${MEASURED} FROM json_each(?1) AS j JOIN accounts AS a ON a.id = j.value ->> 2 WHERE CASE WHEN j.value ->> 1 IS NULL THEN NOT EXISTS (SELECT 1 FROM records AS r WHERE r.id = j.value ->> 0) ELSE EXISTS (SELECT 1 FROM records AS r WHERE r.id = j.value ->> 1 AND ${mine('r.id', 'j.value ->> 2')} AND (j.value ->> ${ASKED.length} IS NULL OR r.changed_at < j.value ->> ${ASKED.length})) END ON CONFLICT DO NOTHING RETURNING id`;
const RETURN_ROUTE_IDS = `INSERT INTO public_route_ids (id, runner_id) SELECT j.value ->> 0, j.value ->> 1 FROM json_each(?1) AS j WHERE TRUE ON CONFLICT (id) DO NOTHING`;
// 走者のいない番号は、だれのものでもない（だれも使えない）。
const FREE_ROUTE_IDS = `UPDATE public_route_ids SET runner_id = NULL WHERE runner_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM runners AS n WHERE n.id = public_route_ids.runner_id)`;

/** 切ったものの記録を当てたあとに送る文。`asked` は、足し直した申請の番号を返す文。写しが無ければ、申請を空にするだけ。 */
export function returningRequests(db: SharedDb, before: RecordsBefore | null, now: number): { readonly first: readonly SharedStatement[]; readonly asked: readonly SharedStatement[]; readonly rest: readonly SharedStatement[] } {
  return {
    first: [db.prepare(FORGET_REQUESTS)],
    asked: chunksOf(before?.requests ?? [], [...ASKED, 'before']).map((chunk) => db.prepare(RETURN_REQUESTS).bind(chunk, now)),
    rest: [...chunksOf(before?.routeIds ?? [], ['id', 'runner_id']).map((chunk) => db.prepare(RETURN_ROUTE_IDS).bind(chunk)), db.prepare(FREE_ROUTE_IDS)],
  };
}
