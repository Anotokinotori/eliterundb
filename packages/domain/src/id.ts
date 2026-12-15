// データの ID（DK-0035）。
//
// 端末が、つながっていなくても作れるように、でたらめな値（UUID の v4）にする。順番や時刻の意味は、持たせない。
// 書き方は、小文字の1通りだけ。ID は文字のまま比べるので、同じ ID に2つの書き方があると、別の物に見える。
// 種類ごとに型を分けて、別の種類の ID を取り違えると、型の確かめで止まるようにする。
import { z } from 'zod';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function idSchema<Kind extends string>() {
  return z.string().regex(UUID_V4).brand<Kind>();
}

// ブラウザ・Workers・Node.js のどれにもある、でたらめなバイトを作る口。型の環境に頼らずに読む（DK-0035）。
// UUID を作る口（randomUUID）は、ブラウザでは、安全な接続（HTTPS か localhost）でしか使えないので、使わない。
const { crypto } = globalThis as unknown as {
  readonly crypto: { getRandomValues(bytes: Uint8Array): Uint8Array };
};

/** ルートの ID。版が変わっても、同じルートなら同じ。 */
export const routeIdSchema = idSchema<'RouteId'>();
export type RouteId = z.infer<typeof routeIdSchema>;

/** ルートの版の ID。 */
export const routeVersionIdSchema = idSchema<'RouteVersionId'>();
export type RouteVersionId = z.infer<typeof routeVersionIdSchema>;

/** ルートの下書きの ID。 */
export const routeDraftIdSchema = idSchema<'RouteDraftId'>();
export type RouteDraftId = z.infer<typeof routeDraftIdSchema>;

/** 実走の ID。 */
export const runIdSchema = idSchema<'RunId'>();
export type RunId = z.infer<typeof runIdSchema>;

/** 手で入れた聖遺物の ID。 */
export const enteredArtifactIdSchema = idSchema<'EnteredArtifactId'>();
export type EnteredArtifactId = z.infer<typeof enteredArtifactIdSchema>;

/** 参考区間の ID。 */
export const referenceSegmentIdSchema = idSchema<'ReferenceSegmentId'>();
export type ReferenceSegmentId = z.infer<typeof referenceSegmentIdSchema>;

/** 新しい ID を作る。種類は、受け取る側の型で決まる。 */
export function newId<Id extends RouteId | RouteVersionId | RouteDraftId | RunId | EnteredArtifactId | ReferenceSegmentId>(): Id {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  // v4 の印（13桁目が 4、17桁目が 8・9・a・b）を付ける。
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` as Id;
}
