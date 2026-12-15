// 公開ルート（DK-0047。DATA-DEC-0017、TIME-DEC-0013・0029）。
//
// - 公開ルートは、本人のルートから、公開する分だけを写したもの。見出し（名前・複製と改造を許すか）と、版（点の列）に分かれる。
//   記録は、版を指す（DK-0046）。
// - ID は、公開した本人の、ルートと版の ID を、そのまま使う（対応表を持たない）。
// - 版の中身は、点の列だけ。もとにした版（`parent`）と、作った時刻は、入れない。
// - 取り込むと、新しい ID の、取り込んだ人のルート（または下書き）になる。取り込んだ物に、もとの ID は入らない。
//   取り込めるのは、`reuse` がオンのときだけ。見るだけ・参考区間に指すだけ（DK-0048）なら、`reuse` を見ない。
// - 公開した人・公開した時刻・取り下げは、ここに無い（サーバーの側が持つ）。
import { z } from 'zod';
import { has, hasNot, type Computed } from './basis.ts';
import { newId, routeIdSchema, routeVersionIdSchema, type RouteDraftId, type RouteId, type RouteVersionId } from './id.ts';
import {
  ROUTE_LIMITS,
  routeDraftSchema,
  routeSchema,
  routeStopsSchema,
  routeVersionSchema,
  type Route,
  type RouteDraft,
  type RouteStop,
  type RouteVersion,
} from './route.ts';
import { labelSchema } from './text.ts';
import type { EpochMs } from './time.ts';

/** 公開ルートの見出し。`reuse` は、ほかの人が、複製・改造してよいか。 */
export const publicRouteSchema = z.strictObject({
  id: routeIdSchema,
  name: labelSchema(ROUTE_LIMITS.nameLength),
  reuse: z.boolean(),
});
export type PublicRoute = z.infer<typeof publicRouteSchema>;

/** 複製・改造を許すかの、初めの値：許す。 */
export const DEFAULT_ROUTE_REUSE = true;

/** 公開ルートの版。作ったら変えない。点が1つも無いルートは、公開しない。 */
export const publicRouteVersionSchema = z.strictObject({
  id: routeVersionIdSchema,
  route: routeIdSchema,
  stops: routeStopsSchema.min(1),
});
export type PublicRouteVersion = z.infer<typeof publicRouteVersionSchema>;

/** 点の列を、写す（写しを書き換えても、もとは変わらない）。 */
function copyStops(stops: readonly RouteStop[]): RouteStop[] {
  return routeStopsSchema.parse(stops);
}

/**
 * 本人のルートと版から、公開する形を作る。
 * - `other-route`：版が、そのルートの版ではない。
 * - `empty`：点が1つも無い。
 */
export function publicRouteOf(
  route: Route,
  version: RouteVersion,
  reuse: boolean,
): Computed<{ readonly route: PublicRoute; readonly version: PublicRouteVersion }, 'other-route' | 'empty'> {
  if (version.route !== route.id) return hasNot('other-route');
  if (version.stops.length === 0) return hasNot('empty');
  return has({
    route: { id: route.id, name: route.name, reuse },
    version: { id: version.id, route: route.id, stops: copyStops(version.stops) },
  });
}

/**
 * 複製・改造のために、写してよいか。写せないときは、その理由。
 * 複製・改造のための写しは、どれも、ここを通す（`reuse` を見る所を、1か所にする）。
 * - `other-route`：版が、そのルートの版ではない。
 * - `not-allowed`：公開した人が、複製・改造を許していない。
 */
export type ReuseRefusal = 'other-route' | 'not-allowed';

function reuseRefusal(route: PublicRoute, version: PublicRouteVersion): ReuseRefusal | null {
  if (version.route !== route.id) return 'other-route';
  return route.reuse ? null : 'not-allowed';
}

/**
 * 公開ルートの版の、点の列の一部（`first` から `last` まで。両端を含む番号）を、写して返す。下書きへ、点を足すときに使う。
 * - `out-of-range`：範囲が、点の列に収まらない。
 */
export function reusableStops(
  route: PublicRoute,
  version: PublicRouteVersion,
  first: number,
  last: number,
): Computed<RouteStop[], ReuseRefusal | 'out-of-range'> {
  const refusal = reuseRefusal(route, version);
  if (refusal !== null) return hasNot(refusal);
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 0 || last < first || last >= version.stops.length) return hasNot('out-of-range');
  return has(copyStops(version.stops.slice(first, last + 1)));
}

/**
 * 公開ルートを、自分のルートとして取り込む（そのまま走れる）。新しい ID の、ルートと、最初の版を返す。
 * 返す物は、ふつうの自分のルートと、同じ形（もとのルートを、指さない）。
 */
export function importPublicRoute(
  route: PublicRoute,
  version: PublicRouteVersion,
  now: EpochMs,
): Computed<{ readonly route: Route; readonly version: RouteVersion }, ReuseRefusal> {
  const refusal = reuseRefusal(route, version);
  if (refusal !== null) return hasNot(refusal);
  const id = newId<RouteId>();
  const versionId = newId<RouteVersionId>();
  return has({
    route: routeSchema.parse({ id, name: route.name, currentVersion: versionId, createdAt: now }),
    version: routeVersionSchema.parse({ id: versionId, route: id, parent: null, createdAt: now, stops: version.stops }),
  });
}

/**
 * 公開ルートを、改良のための下書きとして取り込む。新しいルートの案（`base` は null）になる。
 * `origin` は、だれが下書きを作ったか（本人が取り込んだなら `own`、AIが取り込んだなら `ai`）。
 */
export function draftFromPublicRoute(
  route: PublicRoute,
  version: PublicRouteVersion,
  origin: RouteDraft['origin'],
  now: EpochMs,
): Computed<RouteDraft, ReuseRefusal> {
  const refusal = reuseRefusal(route, version);
  if (refusal !== null) return hasNot(refusal);
  return has(routeDraftSchema.parse({ id: newId<RouteDraftId>(), origin, base: null, name: route.name, createdAt: now, stops: version.stops }));
}
