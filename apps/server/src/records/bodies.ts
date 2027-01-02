// 記録の道（本人の道は DK-0126、管理者の道は DK-0135）の、本文の形と、大きさの上限。
import { DECLINE_REASONS } from '@eliterundb/api-contract';
import { publicRouteSchema, publicRouteVersionSchema, RECORD_PARTS, recordContentSchema, recordIdSchema, runnerIdSchema, runnerNameSchema, srcRunIdSchema, submittedRecordSchema } from '@eliterundb/domain';
import { z } from 'zod';
import { RECORD_STATES } from './runners.ts';
import { SRC_PAGE } from './src-read.ts';

/**
 * 記録の中身を送る道の、本文の上限（バイト）。区切り 300・点 700 の、聖遺物つきの申請が、余裕をもって入る大きさ（実際の大きさは、DK-0126）。
 * 形の上限（区切り 1,000・点 2,000）の、いちばん大きい中身は、入らない。
 */
export const RECORD_BODY_BYTES = 256_000;
/** そのほかの、記録の道の、本文の上限（バイト）。入るのは、番号と、短い語だけ。 */
export const RECORD_ID_BODY_BYTES = 1024;

const REVISION = z.int().min(1);
/** 送り直しを見分ける値。端末が、申請を作るときに、1つ作る。 */
const KEY = z.uuidv4();
/** 中身が使うルートの、公開する形。使っていなければ、null（欄を省いた本文は、受けない）。 */
const ROUTE = z.strictObject({ route: publicRouteSchema, version: publicRouteVersionSchema }).nullable();

/** 添えたルートの番号が、中身の `route` と、合っている。 */
function routeMatches({ content, route }: { readonly content: z.infer<typeof recordContentSchema>; readonly route: z.infer<typeof ROUTE> }): boolean {
  const used = content.route;
  if (used === null || route === null) return used === route;
  return route.route.id === used.route && route.version.route === used.route && route.version.id === used.version;
}

const SUBMITTED = { content: submittedRecordSchema, route: ROUTE };
export const NAME_BODY = z.strictObject({ name: runnerNameSchema });
export const SEND_BODY = z.strictObject({ key: KEY, ...SUBMITTED }).refine(routeMatches);
export const RESEND_BODY = z.strictObject({ id: recordIdSchema, revision: REVISION, ...SUBMITTED }).refine(routeMatches);
export const FIX_BODY = z.strictObject({ key: KEY, id: recordIdSchema, revision: REVISION, ...SUBMITTED }).refine(routeMatches);
export const ADD_BODY = z.strictObject({ id: recordIdSchema, revision: REVISION, content: recordContentSchema, route: ROUTE }).refine(routeMatches);
export const NARROW_BODY = z.strictObject({ id: recordIdSchema, parts: z.array(z.enum(RECORD_PARTS)).min(1).max(RECORD_PARTS.length) });
export const ID_BODY = z.strictObject({ id: recordIdSchema });

const SEEN = { id: recordIdSchema, revision: REVISION };
export const SEEN_BODY = z.strictObject(SEEN);
export const DECLINE_BODY = z.strictObject({ ...SEEN, why: z.enum(DECLINE_REASONS) });
/** 管理者が直す中身。ルートは、外すか、そのままなので、添えない（records/moderate.ts）。 */
export const REWRITE_BODY = z.strictObject({ ...SEEN, content: recordContentSchema });
/** 管理者の一覧の、続きの印（`<並べる時刻>:<番号>`。records/review.ts と records/runners.ts の `next`）。 */
const AFTER = z
  .string()
  .regex(/^\d{1,15}:/)
  .transform((text) => ({ at: Number(text.slice(0, text.indexOf(':'))), id: text.slice(text.indexOf(':') + 1) }))
  .pipe(z.object({ at: z.int(), id: recordIdSchema }))
  .optional();
export const WAITING_QUERY = z.strictObject({ after: AFTER });

const DISCORD = z.string().regex(/^\d{15,20}$/);
const ACCOUNT = z.string().min(1).max(64);
/** 記録を、代わりに置く。`name` は、走者の名前が、まだ無いときに使う（渡さないときは、null と書く）。中身に、ルートは、付けられない。 */
export const PLACE_BODY = z.strictObject({ discordId: DISCORD, name: runnerNameSchema.nullable(), content: recordContentSchema.refine(({ route }) => route === null) });

export const RUNNER_BODY = z.strictObject({ id: runnerIdSchema });
export const RUNNER_QUERY = z.strictObject({ id: runnerIdSchema, state: z.enum(RECORD_STATES), after: AFTER });
/** 走者の名前を、管理者が直す。`seen` は、見た名前。今の名前と同じかを見るだけなので、名前の決まりは、求めない（合わない名前こそ、直せるように）。 */
export const RENAME_BODY = z.strictObject({ id: runnerIdSchema, seen: z.strictObject({ ja: z.string(), romaji: z.string() }), name: runnerNameSchema });
/** 1日1投稿を、効かせる（true）・外す（false）。 */
export const DAILY_BODY = z.strictObject({ on: z.boolean() });
/** だれにでも見せる一覧の、続きの値（形は、records/shown-mark.ts の `placeOf` が見る）。 */
export const SHOWN_QUERY = z.strictObject({ after: z.string().max(64).optional() });

/**
 * speedrun.com の走者（`id`）を、アカウントに結び付ける。相手は、アカウントの番号か、Discord の番号。`name` は、その人の走者の名前が、まだ無いときに使う
 * （渡さないときは、null と書く）。`confirmed` は、管理者が、本人に確かめたと答えたこと。
 */
export const LINK_BODY = z.strictObject({ id: runnerIdSchema, to: z.union([z.strictObject({ accountId: ACCOUNT }), z.strictObject({ discordId: DISCORD })]), name: runnerNameSchema.nullable(), confirmed: z.literal(true) });
/** 外す。`accountId` は、見た、結び付いている先。 */
export const PART_BODY = z.strictObject({ id: runnerIdSchema, accountId: ACCOUNT });
/** 走者の一覧。`account` は、そのアカウントに結び付いた分だけ。`after` は、前の答えの `next`。 */
export const SRC_RUNNERS_QUERY = z.strictObject({ account: ACCOUNT.optional(), after: runnerIdSchema.optional() });

/** speedrun.com の走りを見たときの印（records/src-place.ts の `stamp`）。 */
const SRC_STAMP = z.string().regex(/^[0-9a-f]{32}$/);
/** 見た走りのうち、選んだものを載せる。`place` は、もとの場所の番号（1つも選ばなければ、空の並び）。 */
export const SRC_TAKE_BODY = z.strictObject({ stamp: SRC_STAMP, place: z.array(srcRunIdSchema).max(SRC_PAGE) });
export const SRC_LOOK_BODY = z.strictObject({ id: srcRunIdSchema });
/** 番号を指して載せる。`confirmed` は、管理者が、本人に確かめたと答えたこと。 */
export const SRC_PLACE_BODY = z.strictObject({ id: srcRunIdSchema, stamp: SRC_STAMP, confirmed: z.literal(true) });
