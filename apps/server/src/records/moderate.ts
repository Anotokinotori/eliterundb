// 公開する記録と申請への、管理者の操作（DK-0135・DK-0136。MOD-DEC-0006）：断る・申請の中身を直す・載っている記録を直す・隠す・見せる・消す。
// 承認は、approve.ts。見るのは、review.ts。道は、api.ts。
//
// - どの操作も、パスキーの確かめが効いている管理者（`Admin`）として、入口が通した道からだけ、呼ぶ。何かを変えるときは、同じ取引・同じ条件で、
//   操作の履歴に、1行入れる（admin/log.ts。入るのは、番号だけ）。本人は、自分の記録と申請への操作を、一覧で見る（own.ts）。
// - 中身を直すのは、見た `revision` と同じときだけ。本人が出していない部分は、足せない。ルートは、外せるが、替えられない。
// - 切ったものの記録（recovery/cuts.ts。DK-0133）にも、入れる：直す・隠すは、することがあると見てから、書き換える前に。見せるのは、
//   書き換えたあとに、その隠しの記録を消す。消すのは、記録に書けるまで、行を消さない。
// - 1つの記録の、隠した時刻・見せた時刻・中身の変わった時刻は、行った順に、必ず大きくなる（時計が戻っても・同時に来ても。文の中で決める）。
//   本人の、取り下げる・戻す（published.ts）と、同じ形。
// - 見せると、中身の変わった時刻も、見せた時刻まで進む：管理者が、その中身でよいと見た時刻なので、直した記録（`record-fix`）より、新しくなる。
//   隠れているあいだに狭めた記録も、見せたあとは、前と違う時刻になる。
import { recordChange, type RecordContent, submittedRecordSchema } from '@eliterundb/domain';
import { logRecordSql, rowsOf } from '../admin/log.ts';
import type { Admin } from '../login/admin.ts';
import { type CutBindings, dropCut, mustNote, noteCut } from '../recovery/cuts.ts';
import type { SharedDb } from '../shared/db.ts';
import { CAUGHT_UP, type Seen } from './approve.ts';
import { CONTENT_COLUMNS, CONTENT_VALUES, contentOf, type ContentRow, contentValues, partsIn, sizeOf } from './content.ts';
import { unfitFor } from './requests.ts';
import { ownerOf, type Refused, type Twin, twins } from './rules.ts';

/**
 * 断る訳。
 * - `video`：動画が見られない・走りの全部が映っていない。`time`：タイムが、動画と合わない。`rules`：区分か決まりに、合わない。
 * - `team`：編成が、動画と合わない。`text`：説明か、ルートの言葉に、出せないものがある。`other`：そのほか。
 */
export const DECLINE_REASONS = ['video', 'time', 'rules', 'team', 'text', 'other'] as const;
export type DeclineReason = (typeof DECLINE_REASONS)[number];
/** 待っている直す申請を、管理者が、載っている記録のほうを直したので、断った訳。 */
export const FIXED_INSTEAD = 'fixed';

/** 受けなかった訳。`waiting`：直す申請が待っているので、先に、承認するか、断る。ほかは、本人の道と同じ。 */
export type Unmoderated = Refused | { readonly refused: 'waiting' };

const GONE = { refused: 'gone' } as const;
const CHANGED = { refused: 'changed' } as const;

const DECLINE_LOG = logRecordSql('record-decline', 'q.account_id', `FROM record_requests AS q WHERE q.id = ?3 AND q.revision = ?4 AND q.declined_at IS NULL`);
const DECLINE = `UPDATE record_requests SET declined_at = ?3, declined_for = ?4 WHERE id = ?1 AND revision = ?2 AND declined_at IS NULL RETURNING id`;

/** 申請を断る。見たあとに変わった・もう断ってある、なら、何も変えずに false。断った申請は、本人が、出し直せる。 */
export async function declineRequest(db: SharedDb, by: Admin, { id, revision }: Seen, why: DeclineReason, now: number): Promise<boolean> {
  const [, declined] = await db.batch([db.prepare(DECLINE_LOG).bind(now, by.account, id, revision), db.prepare(DECLINE).bind(id, revision, now, why)]);
  return rowsOf(declined).length === 1;
}

/**
 * 管理者が、前の中身を、あとの中身に直してよいか。だめなのは：同じ中身・前に出していない部分を足した・ルートを替えた・
 * 本人がじかに申請できる形だったものを、そうでない形にした。
 */
export function mayRewrite(before: RecordContent, after: RecordContent): boolean {
  const had = partsIn(before);
  const [was, now] = [before.route, after.route];
  return (
    recordChange(before, after).kind !== 'same' &&
    partsIn(after).every((part) => had.includes(part)) &&
    (now === null || (now.route === was?.route && now.version === was.version)) &&
    (submittedRecordSchema.safeParse(after).success || !submittedRecordSchema.safeParse(before).success)
  );
}

/** 同じ人の、同じ区分・同じ動画の、ほかの記録か申請。 */
async function twinOf(db: SharedDb, account: string | null, id: string, [, , , , board, , video]: ReturnType<typeof contentValues>): Promise<Refused | null> {
  const other = await db.prepare(`${twins({ account: '?1', board: '?2', video: '?3', except: '?4' })} LIMIT 1`).bind(account, board, video, id).first<Twin>();
  return other === null ? null : { refused: 'twice', other: { kind: other.kind, id: other.id } };
}

type Places = Readonly<Record<'id' | 'seen' | 'board' | 'video', string>>;
// 直せる申請（`q`）と、直せる記録（`r`）。
const amendable = ({ id, seen, board, video }: Places): string => `q.id = ${id} AND q.revision = ${seen} AND q.declined_at IS NULL AND NOT EXISTS (${twins({ account: 'q.account_id', board, video, except: 'q.id' })})`;
const fixable = ({ id, seen, board, video }: Places): string => `r.id = ${id} AND r.revision = ${seen} AND NOT EXISTS (${twins({ account: ownerOf('r.id'), board, video, except: 'r.id' })})`;
const WRITTEN: Places = { id: '?10', seen: '?11', board: '?5', video: '?7' };
const LOGGED: Places = { id: '?3', seen: '?4', board: '?5', video: '?6' };

const ASKED = `SELECT q.core, q.extras, q.description, q.link, q.route, q.fixes, q.revision, q.account_id, q.declined_at FROM record_requests AS q WHERE q.id = ?1`;
const RECORD = `SELECT r.core, r.extras, r.description, r.link, r.revision, r.changed_at, ${ownerOf('r.id')} AS account_id FROM records AS r WHERE r.id = ?1`;
const AMEND_LOG = logRecordSql('record-amend', 'q.account_id', `FROM record_requests AS q WHERE ${amendable(LOGGED)}`);
const AMEND = `UPDATE record_requests AS q SET (${CONTENT_COLUMNS}) = (${CONTENT_VALUES}), route = CASE WHEN ?8 IS NULL THEN NULL ELSE q.route END, bytes = ?9, revision = q.revision + 1 WHERE ${amendable(WRITTEN)} RETURNING revision`;

/**
 * 待っている申請の中身を、直す（送られた時刻は、変わらない。承認は、別にする）。返すのは、新しい `revision`。
 * 直し方が合わなければ（`mayRewrite`。直す申請なら、載っている記録と同じ中身・出す範囲だけの違いになるものも）、`unfit`。
 */
export async function amendRequest(db: SharedDb, by: Admin, { id, revision }: Seen, content: RecordContent, now: number): Promise<{ readonly amended: { readonly revision: number } } | Refused | 'unfit'> {
  const row = await db.prepare(ASKED).bind(id).first<ContentRow & { route: string | null; fixes: string | null; revision: number; account_id: string; declined_at: number | null }>();
  if (row === null) return GONE;
  if (row.revision !== revision || row.declined_at !== null) return CHANGED;
  if (!mayRewrite(contentOf(row), content)) return 'unfit';
  const shown = row.fixes === null ? null : await db.prepare(RECORD).bind(row.fixes).first<ContentRow>();
  if (shown !== null && recordChange(contentOf(shown), content).kind !== 'revision') return 'unfit';
  const values = contentValues(content);
  const refused = (await unfitFor(db, content, now, contentOf(row))) ?? (await twinOf(db, row.account_id, id, values));
  if (refused !== null) return refused;
  const [, , , , board, , video, version] = values;
  const [, amended] = await db.batch([
    db.prepare(AMEND_LOG).bind(now, by.account, id, revision, board, video),
    db.prepare(AMEND).bind(...values, sizeOf(values, version === null ? null : row.route), id, revision),
  ]);
  const [done] = rowsOf<{ revision: number }>(amended);
  return done === undefined ? CHANGED : { amended: { revision: done.revision } };
}

const FIX_LOG = logRecordSql('record-fix', ownerOf('r.id'), `FROM records AS r WHERE ${fixable(LOGGED)}`);
const FIX_INSTEAD = `UPDATE record_requests SET declined_at = ?5, declined_for = '${FIXED_INSTEAD}' WHERE fixes = ?1 AND declined_at IS NULL AND EXISTS (SELECT 1 FROM records AS r WHERE ${fixable({ id: '?1', seen: '?2', board: '?3', video: '?4' })})`;
const FIX = `UPDATE records AS r SET (${CONTENT_COLUMNS}) = (${CONTENT_VALUES}), revision = r.revision + 1, changed_at = MAX(?9, r.changed_at + 1) WHERE ${fixable(WRITTEN)} RETURNING revision, changed_at`;

/** 載っている記録の中身を、直す（隠れているものも。隠れたまま）。待っている直す申請は、断る（`FIXED_INSTEAD`）。返すのは、新しい `revision`。 */
export async function fixRecord(env: CutBindings | undefined, db: SharedDb, by: Admin, { id, revision }: Seen, content: RecordContent, now: number): Promise<{ readonly fixed: { readonly revision: number } } | Refused | 'unfit'> {
  const row = await db.prepare(RECORD).bind(id).first<ContentRow & { revision: number; changed_at: number; account_id: string | null }>();
  if (row === null) return GONE;
  if (row.revision !== revision) return CHANGED;
  if (!mayRewrite(contentOf(row), content)) return 'unfit';
  const values = contentValues(content);
  const refused = (await unfitFor(db, content, now, contentOf(row))) ?? (await twinOf(db, row.account_id, id, values));
  if (refused !== null) return refused;
  const noted = Math.max(now, row.changed_at + 1);
  await noteCut(env, { kind: 'record-fix', id, at: noted, until: null });
  const [, , , , board, , video] = values;
  const [, , fixed] = await db.batch([
    db.prepare(FIX_LOG).bind(now, by.account, id, revision, board, video),
    db.prepare(FIX_INSTEAD).bind(id, revision, board, video, now),
    db.prepare(FIX).bind(...values, now, id, revision),
    db.prepare(CAUGHT_UP).bind(id, row.changed_at, noted),
  ]);
  const [done] = rowsOf<{ revision: number; changed_at: number }>(fixed);
  if (done === undefined) return CHANGED;
  if (done.changed_at !== noted) await noteCut(env, { kind: 'record-fix', id, at: done.changed_at, until: null });
  return { fixed: { revision: done.revision } };
}

const STATE = `SELECT r.hidden_at, r.shown_at, r.revision FROM records AS r WHERE r.id = ?1`;
type StateRow = { readonly hidden_at: number | null; readonly shown_at: number | null; readonly revision: number };
const HIDE_LOG = logRecordSql('record-hide', ownerOf('r.id'), `FROM records AS r WHERE r.id = ?3 AND r.hidden_at IS NULL`);
// もう隠してあれば、記録に入れた時刻（`?3`。入れていなければ、NULL）のほうが新しいときだけ、隠した時刻を、そこまで進める。
const HIDE = `UPDATE records SET hidden_at = MAX(?2, COALESCE(shown_at, 0) + 1) WHERE id = ?1 AND (hidden_at IS NULL OR hidden_at < ?3) RETURNING hidden_at`;

/** 記録を隠す（すぐに、だれにも見えなくなる。本人の一覧には、残る）。もう隠してあれば、そのまま。 */
export async function hideRecord(env: CutBindings | undefined, db: SharedDb, by: Admin, id: string, now: number): Promise<{ readonly hidden: true } | typeof GONE> {
  const before = await db.prepare(STATE).bind(id).first<StateRow>();
  if (before === null) return GONE;
  const noted = before.hidden_at === null ? Math.max(now, (before.shown_at ?? 0) + 1) : null;
  if (noted !== null) await noteCut(env, { kind: 'record-hide', id, at: noted, until: null });
  const [, hidden, after] = await db.batch([db.prepare(HIDE_LOG).bind(now, by.account, id), db.prepare(HIDE).bind(id, now, noted), db.prepare(STATE).bind(id)]);
  // 見てから書くまでに、見せていた：入れた記録が、無いか、見せた時刻より古い。
  const [row] = rowsOf<{ hidden_at: number }>(hidden);
  if (row !== undefined && row.hidden_at !== noted) await noteCut(env, { kind: 'record-hide', id, at: row.hidden_at, until: null });
  return rowsOf(after).length === 0 ? GONE : { hidden: true };
}

const showable = (id: string, seen: string): string => `r.id = ${id} AND r.revision = ${seen} AND r.hidden_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM record_requests AS q WHERE q.fixes = r.id AND q.declined_at IS NULL)`;
const SHOW_LOG = logRecordSql('record-show', ownerOf('r.id'), `FROM records AS r WHERE ${showable('?3', '?4')}`);
const SHOW = `UPDATE records AS r SET shown_at = MAX(?3, r.hidden_at + 1), changed_at = MAX(?3, r.hidden_at + 1, r.changed_at + 1), hidden_at = NULL WHERE ${showable('?1', '?2')} RETURNING shown_at`;

/**
 * 隠した記録を、見せる（見た `revision` と同じときだけ。もう見せてあれば、そのまま）。直す申請が待っているあいだは、見せない（`waiting`）：
 * 前の時点に戻したあとは、直したあとの中身が、その申請にある（recovery/records.ts）。
 */
export async function showRecord(env: CutBindings | undefined, db: SharedDb, by: Admin, { id, revision }: Seen, now: number): Promise<{ readonly shown: true } | Unmoderated> {
  const [states, , shown] = await db.batch([db.prepare(STATE).bind(id), db.prepare(SHOW_LOG).bind(now, by.account, id, revision), db.prepare(SHOW).bind(id, revision, now)]);
  const [before] = rowsOf<StateRow>(states);
  if (before === undefined) return GONE;
  if (before.hidden_at === null) return { shown: true };
  if (rowsOf(shown).length === 0) return before.revision === revision ? { refused: 'waiting' } : CHANGED;
  await dropCut(env, 'record-shown', id, before.hidden_at);
  return { shown: true };
}

const ERASE_LOG = logRecordSql('record-erase', ownerOf('r.id'), `FROM records AS r WHERE r.id = ?3`);
const ERASE = `DELETE FROM records WHERE id = ?1 RETURNING id`;

/** 記録を消す（戻せない）。切ったもの・消したものの記録に書けなければ、投げる（何も変わっていない）。 */
export async function eraseRecord(env: CutBindings | undefined, db: SharedDb, by: Admin, id: string, now: number): Promise<{ readonly erased: true } | typeof GONE> {
  if ((await db.prepare(STATE).bind(id).first()) === null) return GONE;
  await mustNote(env, [{ kind: 'record-erase', id, at: now, until: null }]);
  const [, erased] = await db.batch([db.prepare(ERASE_LOG).bind(now, by.account, id), db.prepare(ERASE).bind(id)]);
  return rowsOf(erased).length === 0 ? GONE : { erased: true };
}
