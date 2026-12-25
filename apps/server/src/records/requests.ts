// 記録の申請（DK-0126）：送る・出し直す・直す申請を送る・取り消す。承認は、approve.ts。
//
// - 申請は、1つに1行（表 `record_requests`）。掲載するまで、本人と、管理者だけが見る。
// - 書くのは、どれも、1つの文。受ける条件は、その文の中で、書くのと同時に見る。受けなかったら、何も変えずに、訳を調べて返す。
// - 送り直し：端末が付けた、同じ `key` の申請があれば、新しく作らずに、その申請を返す（中身が同じかは、見ない）。日付・区分と、
//   直す申請なら、直す記録の今の様子は、その前に見る（前に受けたあとで、記録が変わっていれば、`changed`）。
// - 記録の番号は、申請を受けたときに作る。直す申請の番号は、直す記録の番号と同じ（1つの記録に、直す申請は、1つまで）。
// - 1日1投稿（daily.ts）を効かせているあいだは、新しい記録の申請を、1人1日1つまでにする。受けたのと同じ取引で、走者の行に、その日を書く
//   （だから、取り消しても・断られても、その日の分は、戻らない）。直す申請・出し直し・送り直しは、数えない。
// - `revision` は、新しい記録の申請は 1 から。直す申請は、受けた時刻から（番号が、その記録の前の申請と同じなので、`revision` で見分ける）。
import { DAY_MS, type EpochMs, newShortId, recordChange, type RecordContent, recordCost, type RecordId, runDateOf } from '@eliterundb/domain';
import { rowsOf } from '../admin/log.ts';
import { readCosts } from '../catalog/entries.ts';
import type { Insider } from '../login/admit.ts';
import type { Account } from '../login/session.ts';
import type { SharedDb } from '../shared/db.ts';
import { CONTENT_COLUMNS, CONTENT_VALUES, contentOf, type ContentRow, contentValues, sizeOf } from './content.ts';
import { mine, named, postedOn, type Refused, room, routeFree, routeText, selfOf, type SentRoute, twins, type Twin } from './rules.ts';

/** 断られた申請を、残しておく長さ。 */
export const DECLINED_KEEP_MS = 30 * DAY_MS;

/** 送る中身。`route` は、中身の `route` の、公開する形（道の、形の確かめが、番号の合うことを見ている）。 */
export type SentContent = { readonly content: RecordContent; readonly route: SentRoute | null };
/** 受けた申請。 */
export type Accepted = { readonly sent: { readonly id: string; readonly revision: number } };

/**
 * 走った日と区分から分かる、受けない訳。受けられるなら、null（走った日の分からない中身は、日付では断らない）。
 * 編成が、区分に合うか決められない中身は、受けない。管理者が直す・置くときは、`from`（直す前の中身・置く中身）も決められないなら、受ける。
 */
export async function unfitFor(db: SharedDb, content: RecordContent, now: number, from: RecordContent | null = null): Promise<Refused | null> {
  if (content.date !== null && content.date > runDateOf((now + DAY_MS) as EpochMs)) return { refused: 'date' };
  const costs = await readCosts(db);
  // 出どころは、見ない（本人の申請には、無い。管理者が直すときは、直す前も決められないので、受ける）。
  const fits = recordCost(content, costs, null).fitsCategory ?? (from !== null && recordCost(from, costs, null).fitsCategory === null);
  return fits ? null : { refused: 'category' };
}
/** 共有のデータの、記録の表を見ずに分かる訳。受けられるなら、null。 */
const refusedFor = async (db: SharedDb, content: RecordContent, now: number): Promise<Refused | null> => (content.date === null ? { refused: 'date' } : unfitFor(db, content, now));

// 申請を書く2つの文の、値の場所：?1〜?8 は中身、?9 はルート、?10 は大きさ、?11 はアカウント、?12 は今の時刻、?13 は申請の番号。
const CHECKED = `${named('?11')} AND NOT EXISTS (${twins({ account: '?11', board: '?5', video: '?7', except: '?13' })}) AND ${room({ account: '?11', bytes: '?10', except: '?13' })} AND ${routeFree('?9', '?11')}`;
// ?14 は `key`、?15 は直す記録（新しい記録なら NULL）、?16 は、その記録の、見た `revision`、?17 は今日。
const SEND = `INSERT INTO record_requests (${CONTENT_COLUMNS}, route, bytes, account_id, asked_at, id, sent_key, fixes, revision) SELECT ${CONTENT_VALUES}, ?9, ?10, ?11, ?12, ?13, ?14, ?15, CASE WHEN ?15 IS NULL THEN 1 ELSE ?12 END WHERE NOT EXISTS (SELECT 1 FROM record_requests AS q WHERE (q.account_id = ?11 AND q.sent_key = ?14) OR q.id = ?13) AND (?15 IS NULL OR (EXISTS (SELECT 1 FROM records AS r WHERE r.id = ?15 AND r.revision = ?16 AND r.dropped_at IS NULL) AND ${mine('?15', '?11')})) AND (?15 IS NOT NULL OR NOT ${postedOn({ account: '?11', today: '?17' })}) AND ${CHECKED}`;
// 新しい記録の申請（?3。番号は、その要求で作ったもの）を受けたときだけ、その日を書く。
const POSTED = `UPDATE runners SET sent_on = ?2 WHERE account_id = ?1 AND EXISTS (SELECT 1 FROM daily_limit) AND EXISTS (SELECT 1 FROM record_requests AS q WHERE q.id = ?3)`;
const SENT = `SELECT id, revision FROM record_requests WHERE account_id = ?1 AND sent_key = ?2`;
// ?14 は、その申請の、見た `revision`。
const RESEND = `UPDATE record_requests SET (${CONTENT_COLUMNS}) = (${CONTENT_VALUES}), route = ?9, bytes = ?10, asked_at = ?12, revision = revision + 1, declined_at = NULL, declined_for = NULL WHERE id = ?13 AND account_id = ?11 AND revision = ?14 AND ${CHECKED} RETURNING id, revision`;
const WHY = `SELECT ${named('?1')} AS named, ${routeFree('?2', '?1')} AS free, ${room({ account: '?1', bytes: '?3', except: '?4' })} AS room, ${postedOn({ account: '?1', today: '?5' })} AS posted`;
const TWIN = `${twins({ account: '?1', board: '?2', video: '?3', except: '?4' })} LIMIT 1`;

type Writing = { readonly self: string; readonly id: string; readonly values: ReturnType<typeof contentValues>; readonly route: string | null; readonly bytes: number };
const writing = (self: string, id: string, { content, route }: SentContent): Writing => {
  const [values, text] = [contentValues(content), routeText(route)];
  return { self, id, values, route: text, bytes: sizeOf(values, text) };
};

/** 書けなかった訳を、調べる。どれにも当たらなければ、見たあとに変わった、とする。`today` は、1日の数を見る申請のときだけ、今日。 */
async function whyNot(db: SharedDb, { self, id, values, route, bytes }: Writing, today: string | null): Promise<Refused> {
  const [, , , , board, , video] = values;
  const [whys, others] = await db.batch([db.prepare(WHY).bind(self, route, bytes, id, today), db.prepare(TWIN).bind(self, board, video, id)]);
  const [why] = rowsOf<{ named: number; free: number; room: number; posted: number }>(whys);
  const [other] = rowsOf<Twin>(others);
  if (why?.named === 0) return { refused: 'no-name' };
  if (other !== undefined) return { refused: 'twice', other: { kind: other.kind, id: other.id } };
  if (why?.free === 0) return { refused: 'route' };
  if (why?.posted === 1) return { refused: 'today' };
  return { refused: why?.room === 0 ? 'full' : 'changed' };
}

async function send(db: SharedDb, to: Writing, key: string, fixes: { readonly id: string; readonly revision: number } | null, now: number): Promise<Accepted | Refused> {
  const { self, id, values, route, bytes } = to;
  const today = runDateOf(now as EpochMs);
  const [, sent] = await db.batch([
    db.prepare(SEND).bind(...values, route, bytes, self, now, id, key, fixes?.id ?? null, fixes?.revision ?? null, today),
    db.prepare(SENT).bind(self, key),
    ...(fixes === null ? [db.prepare(POSTED).bind(self, today, id)] : []),
  ]);
  const [row] = rowsOf<{ id: string; revision: number }>(sent);
  return row === undefined ? whyNot(db, to, fixes === null ? today : null) : { sent: { id: row.id, revision: row.revision } };
}

/** 新しい記録を、申請する。 */
export async function sendRecord(db: SharedDb, account: Insider, key: string, sent: SentContent, now: number): Promise<Accepted | Refused> {
  const self = selfOf(account);
  return (await refusedFor(db, sent.content, now)) ?? send(db, writing(self, newShortId<RecordId>(), sent), key, null, now);
}

const FIXED = `SELECT r.core, r.extras, r.description, r.link, r.revision, r.dropped_at, EXISTS (SELECT 1 FROM record_requests AS q WHERE q.fixes = r.id AND q.sent_key <> ?3) AS waiting FROM records AS r WHERE r.id = ?1 AND ${mine('r.id', '?2')}`;

/**
 * 掲載した記録を、直す申請。`revision` は、見た記録のもの。承認するまで、掲載した中身は、変わらない。
 * 出す範囲を変えるだけの中身・同じ中身は、`not-a-fix`（狭める・足すほうの道を使う。形の誤りとして断る）。
 */
export async function sendFix(db: SharedDb, account: Insider, key: string, record: { readonly id: string; readonly revision: number }, sent: SentContent, now: number): Promise<Accepted | Refused | 'not-a-fix'> {
  const self = selfOf(account);
  const row = await db.prepare(FIXED).bind(record.id, self, key).first<ContentRow & { revision: number; dropped_at: number | null; waiting: number }>();
  if (row === null) return { refused: 'gone' };
  if (row.waiting !== 0) return { refused: 'twice', other: { kind: 'request', id: record.id } };
  if (row.revision !== record.revision || row.dropped_at !== null) return { refused: 'changed' };
  if (recordChange(contentOf(row), sent.content).kind !== 'revision') return 'not-a-fix';
  return (await refusedFor(db, sent.content, now)) ?? send(db, writing(self, record.id, sent), key, record, now);
}

const ASKED = `SELECT q.revision AS seen, q.fixes, r.core, r.extras, r.description, r.link FROM record_requests AS q LEFT JOIN records AS r ON r.id = q.fixes WHERE q.id = ?1 AND q.account_id = ?2`;

/** 待っている・断られた申請の中身を、替える（断りは、消える）。`revision` は、見た申請のもの。 */
export async function resend(db: SharedDb, account: Insider, request: { readonly id: string; readonly revision: number }, sent: SentContent, now: number): Promise<Accepted | Refused | 'not-a-fix'> {
  const self = selfOf(account);
  const row = await db.prepare(ASKED).bind(request.id, self).first<{ seen: number } & ((ContentRow & { fixes: string }) | { fixes: null })>();
  if (row === null) return { refused: 'gone' };
  if (row.seen !== request.revision) return { refused: 'changed' };
  if (row.fixes !== null && recordChange(contentOf(row), sent.content).kind !== 'revision') return 'not-a-fix';
  const refused = await refusedFor(db, sent.content, now);
  if (refused !== null) return refused;
  const to = writing(self, request.id, sent);
  const done = await db.prepare(RESEND).bind(...to.values, to.route, to.bytes, self, now, request.id, request.revision).first<{ id: string; revision: number }>();
  return done === null ? whyNot(db, to, null) : { sent: { id: done.id, revision: done.revision } };
}

const CANCEL = `DELETE FROM record_requests WHERE id = ?1 AND account_id = ?2 RETURNING id`;

/** 申請を、取り消す（行を消す）。あって、取り消したら、true。 */
export async function cancelRequest(db: SharedDb, account: Account, id: string): Promise<boolean> {
  return (await db.prepare(CANCEL).bind(id, selfOf(account)).first()) !== null;
}

const SWEEP = `DELETE FROM record_requests WHERE declined_at <= ?1`;

/** 断られてから `DECLINED_KEEP_MS` を過ぎた申請を、消す（時刻で動く処理が呼ぶ）。 */
export async function sweepDeclined(db: SharedDb, now: number): Promise<void> {
  await db.prepare(SWEEP).bind(now - DECLINED_KEEP_MS).run();
}
