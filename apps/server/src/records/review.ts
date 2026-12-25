// 管理者が、申請と記録を見る（DK-0135。MOD-DEC-0002・MOD-DEC-0008）：確認待ちの一覧・1件の全部。どちらも、読むだけ。操作は、approve.ts と moderate.ts。
// 走者1人の記録の一覧は、runners.ts。
//
// - 一覧は、送られた古い順に、1回 `WAITING_PER_PAGE` 件まで。続きは、答えの `next` を渡して読む。退会を予約した人・利用を止められている人・
//   Discord の番号が外れている人の申請は、出さない（承認できない。取り消すか、外すか、番号を付けると、また出る）。
// - 一覧は、いつも出すもの・説明・動画の URL と、どの部分が出ているか・変わったかだけ。区切り・ルート・聖遺物の中身は、送らない
//   （1件で、数十 KB になる）。1件ずつ、全部を読んでから、承認する。
// - 時刻は、ほかの確認待ち（ゲームの表の `foundAt`・敵の種類）と同じ、ミリ秒。
import type { RecordPart, RecordSource, RecordSummary } from '@eliterundb/domain';
import { rowsOf } from '../admin/log.ts';
import type { Admin } from '../login/admin.ts';
import { type Cut, type CutBindings, type CutKind, listCuts } from '../recovery/cuts.ts';
import { reportFailure } from '../refuse.ts';
import type { SharedDb } from '../shared/db.ts';
import { inReach, SOUND } from './approve.ts';
import { type ContentRow, differenceColumns, type DifferenceRow, differencesIn, sourceJson, sourceOf, summaryColumns, summaryOf, type SummaryRow } from './content.ts';
import { type Runner, runnerOf } from './names.ts';
import { contentColumns, type OwnOne, RECORD_STATE, type RecordRow, REQUEST_STATE, type RequestRow, wholeOf } from './own.ts';
import { mine, type Twin } from './rules.ts';

/** 一覧の、1回の数の上限。 */
export const WAITING_PER_PAGE = 50;

/** 一覧で送る中身。 */
export type Outline = { readonly summary: RecordSummary; readonly description: string | null; readonly link: string | null };
/** 出した人：アカウントの番号（アカウントの無い走者なら、null）と、走者（名前を決めていなければ、null）。 */
export type Owner = { readonly accountId: string | null; readonly runner: Runner | null };
/**
 * 確認待ちの申請、1つ。`fixes`：載っている記録を直す申請（番号は、その記録と同じ）で、`before` が、今の中身と、違う部分。
 * `sameVideo`：同じ動画の、ほかの人の記録か申請がある。`approvable`：承認できる（だめなのは、添えたルートの番号が、もう使われているとき）。
 */
export type WaitingRequest = Outline & {
  readonly id: string;
  readonly fixes: boolean;
  readonly revision: number;
  readonly askedAt: number;
  readonly owner: Owner;
  readonly sameVideo: boolean;
  readonly approvable: boolean;
  readonly before: (Outline & { readonly changed: readonly RecordPart[] }) | null;
};
/** 確認待ちの一覧。`total` は、全部の数。`next` は、続きを読むときに渡す印（続きが無ければ、null）。 */
export type WaitingList = { readonly waiting: readonly WaitingRequest[]; readonly total: number; readonly next: string | null };

/** ほかの人の、同じ動画の、記録と申請。 */
const others = (video: string, account: string): string =>
  `SELECT 'record' AS kind, t.id AS id FROM records AS t WHERE t.video = ${video} AND NOT ${mine('t.id', account)} UNION ALL SELECT 'request', t.id FROM record_requests AS t WHERE t.video = ${video} AND t.account_id IS NOT ${account}`;
const OWNER = `p.id AS runner_id, p.ja, p.romaji`;
type OwnerRow = { readonly account_id: string | null; readonly runner_id: string | null; readonly ja: string; readonly romaji: string };
const ownerIn = (row: OwnerRow): Owner => ({ accountId: row.account_id, runner: row.runner_id === null ? null : runnerOf({ id: row.runner_id, ja: row.ja, romaji: row.romaji }) });

const OPEN = `q.declined_at IS NULL AND ${inReach('?1')}`;
const TOTAL = `SELECT COUNT(*) AS total FROM record_requests AS q WHERE ${OPEN}`;
// `?2`・`?3` は、前の回の最後の、送られた時刻と番号。続きがあるかを見るので、1つ多く引く。
const PAGE = `SELECT q.id FROM record_requests AS q WHERE ${OPEN} AND (q.asked_at, q.id) > (?2, ?3) ORDER BY q.asked_at, q.id LIMIT ${WAITING_PER_PAGE + 1}`;
const WAITING = `SELECT q.id, q.fixes, q.revision, q.asked_at, q.account_id, q.description, q.link, ${OWNER}, EXISTS (${others('q.video', 'q.account_id')}) AS same_video, ${SOUND} AS sound, ${summaryColumns('q')} FROM record_requests AS q LEFT JOIN runners AS p ON p.account_id = q.account_id WHERE q.id IN (${PAGE}) ORDER BY q.asked_at, q.id`;
const FIXING = `SELECT r.id, r.description, r.link, ${summaryColumns('r')}, ${differenceColumns('q', 'r')} FROM record_requests AS q JOIN records AS r ON r.id = q.fixes WHERE q.id IN (${PAGE})`;

export type OutlineRow = SummaryRow & { readonly id: string; readonly description: string | null; readonly link: string | null };
type WaitingRow = OutlineRow & OwnerRow & { readonly account_id: string; readonly fixes: string | null; readonly revision: number; readonly asked_at: number; readonly same_video: number; readonly sound: number };
export const outlineOf = (row: OutlineRow): Outline => ({ summary: summaryOf(row), description: row.description, link: row.link });

/** 続きの印：並べる時刻（この一覧では、送られた時刻）と、番号。 */
export type After = { readonly at: number; readonly id: string };
const markOf = ({ asked_at, id }: WaitingRow): string => `${asked_at}:${id}`;

/** 確認待ちの一覧の、`after` の続き（null なら、はじめから）。 */
export async function listWaiting(db: SharedDb, _by: Admin, after: After | null, now: number): Promise<WaitingList> {
  const from = [now, after?.at ?? 0, after?.id ?? ''];
  const [totals, waiting, fixing] = await db.batch([db.prepare(TOTAL).bind(now), db.prepare(WAITING).bind(...from), db.prepare(FIXING).bind(...from)]);
  const found = rowsOf<WaitingRow>(waiting);
  const before = new Map(rowsOf<OutlineRow & DifferenceRow>(fixing).map((row) => [row.id, { ...outlineOf(row), changed: differencesIn(row) }]));
  const rows = found.slice(0, WAITING_PER_PAGE);
  const last = rows.at(-1);
  return {
    waiting: rows.map((row) => ({
      ...outlineOf(row),
      id: row.id,
      fixes: row.fixes !== null,
      revision: row.revision,
      askedAt: row.asked_at,
      owner: ownerIn(row),
      sameVideo: row.same_video !== 0,
      approvable: row.sound !== 0,
      before: before.get(row.id) ?? null,
    })),
    total: rowsOf<{ total: number }>(totals)[0]?.total ?? 0,
    next: last === undefined || found.length <= WAITING_PER_PAGE ? null : markOf(last),
  };
}

/**
 * 記録か申請の、1件の全部（番号が同じなら、両方）。`owner`：出した人（だれにもつながらない記録なら、null）。`source`：載っている記録の、出どころ（ほかの場所から読んだ記録でなければ、null）。`sameVideo`：同じ動画の、ほかの人の
 * 記録と申請（`OTHERS_MAX` 件まで）。`outdated`：隠れている記録の中身が、直す前のものに戻っているか（分からなければ、null。隠れていなければ、false）。
 * `nameOutdated`：出した人の名前が、同じか（隠れている記録か、申請があるときだけ見る。どちらも、これから見せるもの）。
 */
export type ReviewedOne = OwnOne & { readonly owner: Owner | null; readonly source: RecordSource | null; readonly sameVideo: readonly Twin[]; readonly outdated: boolean | null; readonly nameOutdated: boolean | null };
export const OTHERS_MAX = 20;

const RECORD = `SELECT ${RECORD_STATE}, r.video, ${sourceJson('r')} AS source, p.account_id, ${OWNER}, p.renamed_at, ${contentColumns('r')} FROM records AS r LEFT JOIN record_runners AS s ON s.record_id = r.id AND s.seat = 0 LEFT JOIN runners AS p ON p.id = s.runner_id WHERE r.id = ?1`;
const REQUEST = `SELECT ${REQUEST_STATE}, q.video, q.account_id, ${OWNER}, p.renamed_at, ${contentColumns('q')}, q.route FROM record_requests AS q LEFT JOIN runners AS p ON p.account_id = q.account_id WHERE q.id = ?1`;
// 見ているもの自身（`?3`）は、除く：アカウントの無い走者の記録では、持ち主を見ても、除けない。
const OTHERS = `SELECT o.kind, o.id FROM (${others('?1', '?2')}) AS o WHERE o.id <> ?3 LIMIT ${OTHERS_MAX}`;
type Held = OwnerRow & { readonly video: string | null; readonly renamed_at: number | null };

/** 切ったものの記録に、直した記録（`kind`）が、行の時刻 `at` より新しくあるか、を答える関数（記録が読めなければ、いつも null）。前の時点に戻したあと、行が、直す前の姿のことがある。 */
export async function fixedAfter(env: CutBindings | undefined): Promise<(kind: CutKind, id: string, at: number | null) => boolean | null> {
  let cuts: readonly Cut[];
  try {
    cuts = await listCuts(env);
  } catch (error) {
    reportFailure(error, 'cut log failed');
    return () => null;
  }
  return (kind, id, at) => cuts.some((cut) => cut.kind === kind && cut.id === id && cut.at > (at ?? 0));
}

/** 記録か申請の、1件の全部。どちらも無ければ、null。 */
export async function readForReview(env: CutBindings | undefined, db: SharedDb, _by: Admin, id: string): Promise<ReviewedOne | null> {
  const [records, requests] = await db.batch([RECORD, REQUEST].map((sql) => db.prepare(sql).bind(id)));
  const [record] = rowsOf<RecordRow & ContentRow & Held & { source: string | null }>(records);
  const [request] = rowsOf<RequestRow & ContentRow & Held & { route: string | null }>(requests);
  const held = request ?? record;
  if (held === undefined) return null;
  const videos = [...new Set([record?.video, request?.video])].filter((video) => typeof video === 'string');
  const found = videos.length === 0 ? [] : await db.batch(videos.map((video) => db.prepare(OTHERS).bind(video, held.account_id, id)));
  const hidden = record !== undefined && record.hidden_at !== null;
  const isOld = hidden || request !== undefined ? await fixedAfter(env) : () => false;
  return {
    ...wholeOf(record, request),
    owner: held.account_id === null && held.runner_id === null ? null : ownerIn(held),
    source: sourceOf(record?.source ?? null),
    sameVideo: found.flatMap((rows) => rowsOf<Twin>(rows)).slice(0, OTHERS_MAX),
    outdated: hidden ? isOld('record-fix', record.id, record.changed_at) : false,
    nameOutdated: held.runner_id === null ? false : isOld('runner-name', held.runner_id, held.renamed_at),
  };
}
