// ルートの形（DK-0036。TIME-DEC-0006@r2・0007・0010・0020・0026、DATA-DEC-0007・0017）。
//
// - ルート（名前と、今の版）・ルートの版（中身。作ったら変えない）・下書き（変えられる。採用するまで、ルートに混ぜない）を、
//   別々の項目として持つ。実走は、版を指す。ルートを直しても、前の版と、その版で走った実走の意味は変わらない。
// - 中身は、進む順に並べた点の列。点は3種類：ワープ・敵群・通る所（道筋の曲がり目）。
// - ワープだけは、地図に実在する地点の名前を持つ。場所も一緒に写しておくので、地図のデータから名前が消えても、ルートは壊れない。
// - 敵群は、地図のどこにでも置ける。公式の敵の印は覚えない。予定敵数は、本人が入れた数。実際に倒した数とは別。
// - 計った区間は、ワープからワープまで。ルートの区間は、点の列を、ワープの所で切ったもの（`routeSegments`）。
import { z } from 'zod';
import { routeDraftIdSchema, routeIdSchema, routeVersionIdSchema } from './id.ts';
import { mapPositionSchema, warpPointIdSchema } from './map.ts';
import { labelSchema } from './text.ts';
import { epochMsSchema } from './time.ts';

/** 入れられる大きさの上限。壊れた値や、大きすぎる値を止めるための幅で、製品の決まりではない。 */
export const ROUTE_LIMITS = { stops: 2000, nameLength: 80, plannedCount: 999 } as const;

const nameSchema = labelSchema(ROUTE_LIMITS.nameLength);

/** ワープ：地図に実在するワープポイントへ飛ぶ。計測は、ここで区間が切れる。 */
export const warpStopSchema = z.strictObject({
  kind: z.literal('warp'),
  warp: warpPointIdSchema,
  at: mapPositionSchema,
});

/** 敵群：`name` が null なら、名前を付けていない（出すときに、並びの番号で呼ぶ）。`plannedCount` は予定敵数。 */
export const enemyGroupStopSchema = z.strictObject({
  kind: z.literal('enemyGroup'),
  at: mapPositionSchema,
  name: nameSchema.nullable(),
  plannedCount: z.int().min(0).max(ROUTE_LIMITS.plannedCount),
});

/** 通る所：道筋の曲がり目。敵群でもワープでもない。 */
export const viaStopSchema = z.strictObject({
  kind: z.literal('via'),
  at: mapPositionSchema,
});

export const routeStopSchema = z.discriminatedUnion('kind', [warpStopSchema, enemyGroupStopSchema, viaStopSchema]);
export type RouteStop = z.infer<typeof routeStopSchema>;

const routeStopsSchema = z.array(routeStopSchema).max(ROUTE_LIMITS.stops);

/** ルートと、その版を指す。 */
export const routeVersionRefSchema = z.strictObject({
  route: routeIdSchema,
  version: routeVersionIdSchema,
});
export type RouteVersionRef = z.infer<typeof routeVersionRefSchema>;

/** ルート。中身は版が持つ。`currentVersion` は、今のルートとして使う版。 */
export const routeSchema = z.strictObject({
  id: routeIdSchema,
  name: nameSchema,
  currentVersion: routeVersionIdSchema,
  createdAt: epochMsSchema,
});
export type Route = z.infer<typeof routeSchema>;

/** ルートの版。作ったら変えない。`parent` は、もとにした、同じルートの前の版（最初の版は null）。 */
export const routeVersionSchema = z
  .strictObject({
    id: routeVersionIdSchema,
    route: routeIdSchema,
    parent: routeVersionIdSchema.nullable(),
    createdAt: epochMsSchema,
    stops: routeStopsSchema,
  })
  .refine((version) => version.parent !== version.id, { path: ['parent'] });
export type RouteVersion = z.infer<typeof routeVersionSchema>;

/**
 * 下書き。`origin` は、本人が作ったか、AIが作ったか。`base` は、直そうとしている本人のルートと版（新しいルートの案なら null）。
 * ほかの人の公開ルートをもとにしても、もとのルートは残さない。
 */
export const routeDraftSchema = z.strictObject({
  id: routeDraftIdSchema,
  origin: z.enum(['own', 'ai']),
  base: routeVersionRefSchema.nullable(),
  name: nameSchema.nullable(),
  createdAt: epochMsSchema,
  stops: routeStopsSchema,
});
export type RouteDraft = z.infer<typeof routeDraftSchema>;

/** ルートの区間。`first` から `last` まで（両端を含む、点の列の番号）。`plannedCount` は、中の敵群の予定敵数の合計。 */
export interface RouteSegment {
  readonly first: number;
  readonly last: number;
  readonly plannedCount: number;
}

/**
 * 点の列を、区間に分ける。ワープの点が、次の区間の始まり。
 * 列の先頭がワープのときは、そこが走り出しの場所で、その前に区間は無い（タイマーは、飛んだあとに始まる）。
 * 点が1つも無ければ、区間も無い。
 */
export function routeSegments(stops: readonly RouteStop[]): RouteSegment[] {
  const segments: RouteSegment[] = [];
  let first = 0;
  let plannedCount = 0;
  stops.forEach((stop, index) => {
    if (stop.kind === 'warp' && index > 0) {
      segments.push({ first, last: index - 1, plannedCount });
      first = index;
      plannedCount = 0;
    }
    if (stop.kind === 'enemyGroup') plannedCount += stop.plannedCount;
  });
  if (stops.length > 0) segments.push({ first, last: stops.length - 1, plannedCount });
  return segments;
}

/** ルートの予定敵数の合計。 */
export function plannedTotal(stops: readonly RouteStop[]): number {
  let total = 0;
  for (const stop of stops) if (stop.kind === 'enemyGroup') total += stop.plannedCount;
  return total;
}
