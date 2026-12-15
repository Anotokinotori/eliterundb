// データの ID（DK-0035）。
//
// 端末が、つながっていなくても作れるように、でたらめな値（UUID の v4）にする。順番や時刻の意味は、持たせない。
// 種類ごとに型を分けて、別の種類の ID を取り違えると、型の確かめで止まるようにする。
import { z } from 'zod';

function idSchema<Kind extends string>() {
  return z.uuid({ version: 'v4' }).brand<Kind>();
}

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

/** 新しい ID を作る。種類は、受け取る側の型で決まる。 */
export function newId<Id extends RouteId | RouteVersionId | RouteDraftId | RunId>(): Id {
  return crypto.randomUUID() as Id;
}
