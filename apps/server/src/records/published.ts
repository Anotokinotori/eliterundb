// 掲載した記録への、本人の操作（DK-0126）：4項目を足す・出している部分を引っ込める・取り下げる・戻す。できるのは、その記録を出した人だけ。
//
// - 足すのは、承認なし。見た `revision` と同じで、出していて、直す申請が待っていないときだけ。1日に `ADDS_PER_DAY` 回まで。
// - 狭める・取り下げるは、文の中で書き換える。見たあとに中身が変わっていても、効く。何回行っても、同じ。
//   狭めるのは、直す申請（断られたものも）の中身にも、同じ取引で効く。記録か申請に、引っ込めるものがあれば、申請の `revision` が進む
//   （前の中身を見ている画面からの出し直しが、引っ込めた部分を、申請に戻さない）。
// - 取り下げた記録は、`DROP_WAIT_MS` のあいだ、残る。消し始める前なら、戻せる。消すのは、erase.ts。
// - 切ったもの・消したものの記録（recovery/cuts.ts。DK-0133）にも、入れる：取り下げる・狭めるは、自分の記録で、することがあると見てから、
//   書き換える前に。戻すのは、戻したあとに。書けなくても、操作は、進める。
// - 1つの記録の、取り下げた時刻・戻した時刻・狭めた時刻・中身の変わった時刻は、行った順に、必ず大きくなる（時計が戻っても・同時に来ても。
//   文の中で決める）。狭めた時刻は、掲載した時刻より前にしない。記録と行の、新しさを、時刻で比べるため。同じ操作が、同時に2つ来て、
//   あとのほうに、することが残っていなくても、記録に入れた時刻までは、行の時刻を進める（中身・`revision`・消す時刻は、変えない）。
import { DAY_MS, type EpochMs, recordChange, type RecordPart, runDateOf } from '@eliterundb/domain';
import { rowsOf } from '../admin/log.ts';
import type { Insider } from '../login/admit.ts';
import type { Account } from '../login/session.ts';
import { type CutBindings, noteCut } from '../recovery/cuts.ts';
import type { SharedDb } from '../shared/db.ts';
import { CONTENT_COLUMNS, CONTENT_VALUES, contentOf, type ContentRow, contentValues, narrowed } from './content.ts';
import type { SentContent } from './requests.ts';
import { ADDS_PER_DAY, mine, publishRoute, type Refused, routeFree, routeText, selfOf } from './rules.ts';

/** 取り下げてから、消すまでに、空ける間。 */
export const DROP_WAIT_MS = 7 * DAY_MS;

const GONE = { refused: 'gone' } as const;
const CHANGED = { refused: 'changed' } as const;

// 足してよいか（回数のほか）。値の場所：`id` は記録、`account` はアカウント、`seen` は見た `revision`、`route` は添えたルート。
// `spent` は、その走者（`p`）の、今日の回数の条件。
const addable = ({ id, account, seen, route }: Readonly<Record<'id' | 'account' | 'seen' | 'route', string>>, spent = 'TRUE'): string =>
  `EXISTS (SELECT 1 FROM records AS r JOIN record_runners AS s ON s.record_id = r.id AND s.seat = 0 JOIN runners AS p ON p.id = s.runner_id WHERE r.id = ${id} AND p.account_id = ${account} AND r.revision = ${seen} AND r.hidden_at IS NULL AND r.dropped_at IS NULL AND NOT EXISTS (SELECT 1 FROM record_requests AS q WHERE q.fixes = r.id AND q.declined_at IS NULL) AND ${spent}) AND ${routeFree(route, account)}`;
const left = (today: string): string => `(p.added_on IS NOT ${today} OR p.added < ${ADDS_PER_DAY})`;
const ADDING = `SELECT r.core, r.extras, r.description, r.link, r.revision, r.hidden_at IS NULL AND r.dropped_at IS NULL AND NOT EXISTS (SELECT 1 FROM record_requests AS q WHERE q.fixes = r.id AND q.declined_at IS NULL) AS open, ${left('?3')} AS some_left, ${routeFree('?4', '?2')} AS free FROM records AS r JOIN record_runners AS s ON s.record_id = r.id AND s.seat = 0 JOIN runners AS p ON p.id = s.runner_id WHERE r.id = ?1 AND p.account_id = ?2`;
// 足す文は、この順で、1つの取引：ルートを公開する・今日の回数を1つ進める・中身を書く。進めた回数が上限を越えていたら、中身は書かない
// （ルートも、入っていない。回数だけが、上限の先へ進む。どちらでも、今日は、もう足せない）。
const ADD_ROUTE = publishRoute(`SELECT ?1 AS route, ?2 AS account_id WHERE ${addable({ route: '?1', account: '?2', id: '?4', seen: '?5' }, left('?6'))}`, '?3');
const COUNT = `UPDATE runners SET added = CASE WHEN added_on IS ?5 THEN added + 1 ELSE 1 END, added_on = ?5 WHERE account_id = ?2 AND ${addable({ id: '?1', account: '?2', seen: '?3', route: '?4' })}`;
const ADD = `UPDATE records SET (${CONTENT_COLUMNS}) = (${CONTENT_VALUES}), revision = revision + 1, changed_at = MAX(?9, changed_at + 1) WHERE id = ?10 AND ${addable({ id: '?10', account: '?11', seen: '?12', route: '?14' }, `p.added_on IS ?13 AND p.added <= ${ADDS_PER_DAY}`)} RETURNING revision`;

/**
 * 任意の4項目を、足す。`record.revision` は、見た記録のもの。足したら、新しい `revision` を返す。
 * 足すだけでない中身（ほかを変えた・引っ込めた・同じ・取り方の分からない区切りを足した）は、`not-added`（形の誤りとして断る）。
 */
export async function addParts(db: SharedDb, account: Insider, record: { readonly id: string; readonly revision: number }, { content, route }: SentContent, now: number): Promise<{ readonly added: { readonly revision: number } } | Refused | 'not-added'> {
  const self = selfOf(account);
  const today = runDateOf(now as EpochMs);
  const text = routeText(route);
  const row = await db.prepare(ADDING).bind(record.id, self, today, text).first<ContentRow & { revision: number; open: number; some_left: number; free: number }>();
  if (row === null) return GONE;
  if (row.revision !== record.revision || row.open === 0) return CHANGED;
  const change = recordChange(contentOf(row), content);
  if (change.kind !== 'scope' || change.removed.length > 0 || (change.added.includes('splits') && content.measuredBy === null)) return 'not-added';
  if (row.some_left === 0) return { refused: 'today' };
  if (row.free === 0) return { refused: 'route' };
  const published = text === null ? [] : ADD_ROUTE.map((sql) => db.prepare(sql).bind(text, self, now, record.id, record.revision, today));
  const results = await db.batch([
    ...published,
    db.prepare(COUNT).bind(record.id, self, record.revision, text, today),
    db.prepare(ADD).bind(...contentValues(content), now, record.id, self, record.revision, today, text),
  ]);
  const [added] = rowsOf<{ revision: number }>(results[published.length + 1]);
  return added === undefined ? CHANGED : { added: { revision: added.revision } };
}

const NARROWED_AT = `UPDATE records SET narrowed_at = ?3 WHERE id = ?1 AND COALESCE(narrowed_at, 0) < ?3 AND ${mine('records.id', '?2')}`;

/** 出す範囲を、狭める（選んだ部分を、引っ込める）。もう出していない部分は、そのまま。返すのは、狭めたあとの `revision`。 */
export async function narrowRecord(env: CutBindings | undefined, db: SharedDb, account: Account, id: string, parts: readonly RecordPart[], now: number): Promise<{ readonly narrowed: { readonly revision: number } } | Refused> {
  const self = selfOf(account);
  const [record, request, seen] = [narrowed('records', parts), narrowed('record_requests', parts), narrowed('r', parts)];
  const before = await db.prepare(`SELECT ${seen.some} AS some, r.narrowed_at, r.published_at FROM records AS r WHERE r.id = ?1 AND ${mine('r.id', '?2')}`).bind(id, self).first<{ some: number; narrowed_at: number | null; published_at: number }>();
  if (before === null) return GONE;
  const at = Math.max(now, (before.narrowed_at ?? 0) + 1, before.published_at);
  // 引っ込めるものが無ければ、記録に入れない：当て直すと、あとから足した分まで、外れる。
  const noted = before.some === 0 ? null : at;
  if (noted !== null) await noteCut(env, { kind: 'record-narrow', id, at: noted, until: null });
  const route = parts.includes('route') ? 'NULL' : 'route';
  const bytes = ['core', request.extras, request.description, 'link', route].map((text) => `COALESCE(LENGTH(CAST(${text} AS BLOB)), 0)`).join(' + ');
  // 隠れている記録では、中身の変わった時刻を、進めない：直す前の中身のまま隠れている記録（recovery/records.ts）が、直したあとの中身に見える。
  const [, written, after] = await db.batch([
    db.prepare(`UPDATE record_requests SET extras = ${request.extras}, description = ${request.description}, route_version = ${request.routeVersion}, route = ${route}, bytes = ${bytes}, revision = revision + 1 WHERE fixes = ?1 AND account_id = ?2 AND (${request.some} OR EXISTS (SELECT 1 FROM records AS r WHERE r.id = ?1 AND ${seen.some}))`).bind(id, self),
    db.prepare(`UPDATE records SET extras = ${record.extras}, description = ${record.description}, route_version = ${record.routeVersion}, revision = revision + 1, changed_at = CASE WHEN records.hidden_at IS NULL THEN MAX(?3, records.changed_at + 1) ELSE records.changed_at END, narrowed_at = MAX(?4, COALESCE(records.narrowed_at, 0) + 1) WHERE id = ?1 AND ${mine('records.id', '?2')} AND ${record.some} RETURNING narrowed_at`).bind(id, self, now, at),
    db.prepare(`SELECT r.revision FROM records AS r WHERE r.id = ?1 AND ${mine('r.id', '?2')}`).bind(id, self),
    ...(noted === null ? [] : [db.prepare(NARROWED_AT).bind(id, self, noted)]),
  ]);
  // 見てから書くまでに、ほかの画面が、狭めていた・足していた：入れた記録が、行の時刻より古いか、無い。
  const [changed] = rowsOf<{ narrowed_at: number }>(written);
  if (changed !== undefined && changed.narrowed_at !== noted) await noteCut(env, { kind: 'record-narrow', id, at: changed.narrowed_at, until: null });
  const [row] = rowsOf<{ revision: number }>(after);
  return row === undefined ? GONE : { narrowed: { revision: row.revision } };
}

/** 取り下げた時刻と、消す時刻。 */
export type Dropped = { readonly at: number; readonly dueAt: number };

// もう取り下げてあれば、記録に入れた時刻（`?5`。入れていなければ、NULL）のほうが新しいときだけ、取り下げた時刻を、そこまで進める。
const DROP = `UPDATE records SET dropped_at = MAX(?3, COALESCE(returned_at, 0) + 1, published_at), due_at = COALESCE(due_at, ?4) WHERE id = ?1 AND (dropped_at IS NULL OR dropped_at < ?5) AND ${mine('records.id', '?2')} RETURNING dropped_at`;
const DROPPED = `SELECT r.dropped_at, r.due_at, r.returned_at, r.published_at FROM records AS r WHERE r.id = ?1 AND ${mine('r.id', '?2')}`;
type DroppedRow = { readonly dropped_at: number | null; readonly due_at: number | null; readonly returned_at: number | null; readonly published_at: number };

/**
 * 取り下げる（すぐに、見えなくなる）。もう取り下げてあれば、そのまま（消す時刻は、延びない）。取り下げた時刻は、時計が戻っていても、戻した時刻・掲載した
 * 時刻より前にしない（前だと、当て直しても、付かない。recovery/records.ts）。
 */
export async function dropRecord(env: CutBindings | undefined, db: SharedDb, account: Account, id: string, now: number): Promise<{ readonly dropped: Dropped } | Refused> {
  const self = selfOf(account);
  const before = await db.prepare(DROPPED).bind(id, self).first<DroppedRow>();
  if (before === null) return GONE;
  const noted = before.dropped_at === null ? Math.max(now, (before.returned_at ?? 0) + 1, before.published_at) : null;
  if (noted !== null) await noteCut(env, { kind: 'record-drop', id, at: noted, until: null });
  const [dropped, seen] = await db.batch([db.prepare(DROP).bind(id, self, now, now + DROP_WAIT_MS, noted), db.prepare(DROPPED).bind(id, self)]);
  // 見てから書くまでに、戻していた：入れた記録が、無いか、戻した記録より古い。
  const [changed] = rowsOf<{ dropped_at: number }>(dropped);
  if (changed !== undefined && changed.dropped_at !== noted) await noteCut(env, { kind: 'record-drop', id, at: changed.dropped_at, until: null });
  const [row] = rowsOf<{ dropped_at: number; due_at: number }>(seen);
  return row === undefined ? GONE : { dropped: { at: row.dropped_at, dueAt: row.due_at } };
}

const RETURN = `UPDATE records SET returned_at = MAX(?3, dropped_at + 1), dropped_at = NULL, due_at = NULL WHERE id = ?1 AND dropped_at IS NOT NULL AND erasing_at IS NULL AND ${mine('records.id', '?2')} RETURNING returned_at`;

/** 取り下げた記録を、戻す。取り下げてあって、戻したら、true（取り下げていない・もう消し始めた・自分の記録でないなら、何も変えずに、false）。 */
export async function returnRecord(env: CutBindings | undefined, db: SharedDb, account: Account, id: string, now: number): Promise<boolean> {
  const returned = await db.prepare(RETURN).bind(id, selfOf(account), now).first<{ returned_at: number }>();
  if (returned === null) return false;
  await noteCut(env, { kind: 'record-return', id, at: returned.returned_at, until: null });
  return true;
}
