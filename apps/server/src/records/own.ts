// 自分の記録と申請を見る（DK-0126）。本人にだけ返すので、隠された・取り下げた・断られたものも、そのとおりに入る。
//
// - 一覧は、いつも出すものと、どの部分が出ているかだけ（`RecordSummary`）。中身の全部は、1件ずつ読む。
// - 自分の記録は、自分が出した人（席 0）のもの。
// - 知らせ（`notices`）は、自分の記録と申請と名前への、管理者の操作（操作の履歴の、自分が相手の行。DK-0136）。消した記録の分も、出る。だれが操作したかは、
//   返さない。訳は、断った申請の `declined` にだけある。
import type { AdminAction } from '@eliterundb/api-contract';
import { DAY_MS, type RecordContent, type RecordSource, type RecordSummary } from '@eliterundb/domain';
import { rowsOf } from '../admin/log.ts';
import type { Account } from '../login/session.ts';
import type { SharedDb } from '../shared/db.ts';
import { contentOf, type ContentRow, sourceJson, sourceOf, summaryColumns, summaryOf, type SummaryRow } from './content.ts';
import { type Runner, runnerOf, type RunnerRow } from './names.ts';
import type { Dropped } from './published.ts';
import { mine, selfOf, type SentRoute } from './rules.ts';

/** 記録の、今の様子。`hidden`：管理者が隠している。`dropped`：取り下げてある（`erasing`：消し始めたので、戻せない）。 */
export type OwnRecordState = {
  readonly id: string;
  readonly revision: number;
  readonly publishedAt: number;
  readonly changedAt: number;
  readonly hidden: boolean;
  readonly dropped: (Dropped & { readonly erasing: boolean }) | null;
};
/** 申請の、今の様子。`fixes`：掲載した記録を直す申請（番号は、その記録と同じ）。`declined`：断られた時刻と、訳。 */
export type OwnRequestState = {
  readonly id: string;
  readonly fixes: boolean;
  readonly revision: number;
  readonly askedAt: number;
  readonly declined: { readonly at: number; readonly for: string | null } | null;
};
/**
 * 管理者がしたこと：承認した・断った・申請の中身を直した・載っている記録を直した・隠した・見せた・消した（`id` は、記録か申請の番号）・
 * 載っている記録を全部隠した（`all-hidden`）・走者の名前を直した（`renamed`。どちらも、`id` は、走者の番号）・代わりに置いたか、speedrun.com から
 * 載せた（`placed`）・speedrun.com の走者を結び付けた（`linked`）・外した（`parted`。どちらも、`id` は、その走者の番号。src-link.ts）。
 */
export type Notice = { readonly id: string; readonly what: (typeof NOTICES)[keyof typeof NOTICES]; readonly at: number };
/** 自分の走者（名前を決めていなければ null）と、記録（掲載の新しい順。`source` は、出どころ。ほかの場所から読んだ記録でなければ、null）と、申請（送った順）と、知らせ（新しい順）。 */
export type OwnList = {
  readonly runner: Runner | null;
  readonly records: readonly (OwnRecordState & { readonly source: RecordSource | null; readonly summary: RecordSummary })[];
  readonly requests: readonly (OwnRequestState & { readonly summary: RecordSummary })[];
  readonly notices: readonly Notice[];
};

/** 知らせに出す長さと、数の上限（履歴の行は、そのあとも、残る）。 */
export const NOTICE_MS = 90 * DAY_MS;
export const NOTICE_MAX = 100;
const NOTICES = {
  'record-approve': 'approved',
  'record-decline': 'declined',
  'record-amend': 'amended',
  'record-fix': 'fixed',
  'record-hide': 'hidden',
  'record-show': 'shown',
  'record-erase': 'erased',
  'runner-hide': 'all-hidden',
  'runner-rename': 'renamed',
  'record-place': 'placed',
  'src-place': 'placed',
  'runner-link': 'linked',
  'runner-part': 'parted',
} as const satisfies Partial<Record<AdminAction, string>>;

export type RecordRow = { id: string; revision: number; published_at: number; changed_at: number; hidden_at: number | null; dropped_at: number | null; due_at: number | null; erasing_at: number | null };
export type RequestRow = { id: string; fixes: string | null; revision: number; asked_at: number; declined_at: number | null; declined_for: string | null };
export const RECORD_STATE = `r.id, r.revision, r.published_at, r.changed_at, r.hidden_at, r.dropped_at, r.due_at, r.erasing_at`;
export const REQUEST_STATE = `q.id, q.fixes, q.revision, q.asked_at, q.declined_at, q.declined_for`;
export const recordState = (row: RecordRow): OwnRecordState => ({
  id: row.id,
  revision: row.revision,
  publishedAt: row.published_at,
  changedAt: row.changed_at,
  hidden: row.hidden_at !== null,
  dropped: row.dropped_at === null || row.due_at === null ? null : { at: row.dropped_at, dueAt: row.due_at, erasing: row.erasing_at !== null },
});
export const requestState = (row: RequestRow): OwnRequestState => ({
  id: row.id,
  fixes: row.fixes !== null,
  revision: row.revision,
  askedAt: row.asked_at,
  declined: row.declined_at === null ? null : { at: row.declined_at, for: row.declined_for },
});

const RUNNER = `SELECT id, ja, romaji FROM runners WHERE account_id = ?1`;
const RECORDS = `SELECT ${RECORD_STATE}, ${sourceJson('r')} AS source, ${summaryColumns('r')} FROM records AS r JOIN record_runners AS s ON s.record_id = r.id AND s.seat = 0 JOIN runners AS p ON p.id = s.runner_id WHERE p.account_id = ?1 ORDER BY r.published_at DESC, r.id`;
const REQUESTS = `SELECT ${REQUEST_STATE}, ${summaryColumns('q')} FROM record_requests AS q WHERE q.account_id = ?1 ORDER BY q.asked_at, q.id`;

const TOLD = `SELECT action, subject, at FROM admin_log WHERE account_id = ?1 AND subject IS NOT NULL AND action IN (${Object.keys(NOTICES).map((action) => `'${action}'`).join(', ')}) AND at > ?2 ORDER BY id DESC LIMIT ${NOTICE_MAX}`;

/** 自分の記録と申請の、一覧。 */
export async function listOwn(db: SharedDb, account: Account, now: number): Promise<OwnList> {
  const self = selfOf(account);
  const [runner, records, requests, told] = await db.batch([...[RUNNER, RECORDS, REQUESTS].map((sql) => db.prepare(sql).bind(self)), db.prepare(TOLD).bind(self, now - NOTICE_MS)]);
  const [named] = rowsOf<RunnerRow>(runner);
  return {
    runner: named === undefined ? null : runnerOf(named),
    records: rowsOf<RecordRow & SummaryRow & { source: string | null }>(records).map((row) => ({ ...recordState(row), source: sourceOf(row.source), summary: summaryOf(row) })),
    requests: rowsOf<RequestRow & SummaryRow>(requests).map((row) => ({ ...requestState(row), summary: summaryOf(row) })),
    notices: rowsOf<{ action: keyof typeof NOTICES; subject: string; at: number }>(told).map(({ action, subject, at }) => ({ id: subject.slice(subject.indexOf(':') + 1), what: NOTICES[action], at })),
  };
}

/** 自分の記録か申請の、1件の全部。記録と、それを直す申請は、同じ番号なので、両方あれば、両方。どちらも無ければ、null。`source`：その記録の、出どころ（ほかの場所から読んだ記録でなければ、null）。 */
export type OwnOne = {
  readonly source: RecordSource | null;
  readonly record: (OwnRecordState & { readonly content: RecordContent }) | null;
  readonly request: (OwnRequestState & { readonly content: RecordContent; readonly route: SentRoute | null }) | null;
};

export const contentColumns = (row: string): string => `${row}.core, ${row}.extras, ${row}.description, ${row}.link`;
/** 行から、1件の全部を作る。 */
export const wholeOf = (record: (RecordRow & ContentRow & { readonly source: string | null }) | undefined, request: (RequestRow & ContentRow & { readonly route: string | null }) | undefined): OwnOne => ({
  source: sourceOf(record?.source ?? null),
  record: record === undefined ? null : { ...recordState(record), content: contentOf(record) },
  request: request === undefined ? null : { ...requestState(request), content: contentOf(request), route: request.route === null ? null : (JSON.parse(request.route) as SentRoute) },
});
const RECORD = `SELECT ${RECORD_STATE}, ${sourceJson('r')} AS source, ${contentColumns('r')} FROM records AS r WHERE r.id = ?1 AND ${mine('r.id', '?2')}`;
const REQUEST = `SELECT ${REQUEST_STATE}, ${contentColumns('q')}, q.route FROM record_requests AS q WHERE q.id = ?1 AND q.account_id = ?2`;

export async function readOwn(db: SharedDb, account: Account, id: string): Promise<OwnOne | null> {
  const self = selfOf(account);
  const [records, requests] = await db.batch([RECORD, REQUEST].map((sql) => db.prepare(sql).bind(id, self)));
  const [record] = rowsOf<RecordRow & ContentRow & { source: string | null }>(records);
  const [request] = rowsOf<RequestRow & ContentRow & { route: string | null }>(requests);
  return record === undefined && request === undefined ? null : wholeOf(record, request);
}
