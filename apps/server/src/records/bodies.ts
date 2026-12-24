// 記録の道（DK-0126）の、本文の形と、大きさの上限。
import { publicRouteSchema, publicRouteVersionSchema, RECORD_PARTS, recordContentSchema, recordIdSchema, runnerNameSchema, submittedRecordSchema } from '@eliterundb/domain';
import { z } from 'zod';

/**
 * 記録の中身を送る道の、本文の上限（バイト）。区切り 300・点 700 の、聖遺物つきの申請が、余裕をもって入る大きさ（実際の大きさは、DK-0126）。
 * 形の上限（区切り 1,000・点 2,000）の、いちばん大きい中身は、入らない。
 */
export const RECORD_BODY_BYTES = 256_000;
/** そのほかの、記録の道の、本文の上限（バイト）。入るのは、番号と、短い語だけ。 */
export const RECORD_ID_BODY_BYTES = 1024;

const REVISION = z.int().min(1).max(1_000_000_000);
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
