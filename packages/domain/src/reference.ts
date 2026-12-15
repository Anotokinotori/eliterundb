// 参考区間（DK-0048。TIME-DEC-0008・0013・0014）。
//
// - 参考区間は、あとで使いたい経路を、指して残したもの。ルートの版と、その点の列の範囲を指す。中身は、写さない。
//   （指した先が、消されたり、取り下げられたりしたら、開けない。）
// - 範囲は、ルートの区間（ワープからワープまで）より、細かくてよい。範囲に、タイムは付けない。
// - 指す先は、自分のルートの版か、公開ルートの版。
// - 取り込み（下書きへ、点を写す）は、別の行為。公開ルートからは、`reusableStops`（DK-0047）を通す。
import { z } from 'zod';
import { has, hasNot, type Computed } from './basis.ts';
import { referenceSegmentIdSchema, routeIdSchema, routeVersionIdSchema, type RouteId, type RouteVersionId } from './id.ts';
import { reusableStops, type PublicRoute, type PublicRouteVersion, type ReuseRefusal } from './publicRoute.ts';
import { ROUTE_LIMITS, routeStopsSchema, type RouteStop, type RouteVersion } from './route.ts';
import { noteSchema } from './text.ts';
import { epochMsSchema } from './time.ts';

export const REFERENCE_LIMITS = { noteLength: 1000 } as const;

/** 点の列の番号。 */
const stopIndexSchema = z
  .int()
  .min(0)
  .max(ROUTE_LIMITS.stops - 1);

const isStopIndex = (value: unknown) => stopIndexSchema.safeParse(value).success;

/**
 * 参考区間。
 * - `from`：指す先が、自分のルート（`own`）か、公開ルート（`public`）か。
 * - `route`・`version`：指すルートと版。
 * - `first`・`last`：版の点の列の、範囲（両端を含む番号。`routeSegments` の区間と、同じ書き方）。
 * - `note`：本人のメモ（なぜ残したか・どう使うか）。無ければ null。
 */
export const referenceSegmentSchema = z
  .strictObject({
    id: referenceSegmentIdSchema,
    from: z.enum(['own', 'public']),
    route: routeIdSchema,
    version: routeVersionIdSchema,
    first: stopIndexSchema,
    last: stopIndexSchema,
    note: noteSchema(REFERENCE_LIMITS.noteLength).nullable(),
    createdAt: epochMsSchema,
  })
  // 番号そのものが形に合わないときは、上で断っている。ここでは、もう1回は断らない。
  .refine((segment) => !isStopIndex(segment.first) || !isStopIndex(segment.last) || segment.first <= segment.last, { path: ['last'] });
export type ReferenceSegment = z.infer<typeof referenceSegmentSchema>;

/**
 * 参考区間が指す、点の列（見るため）。
 * - `other-version`：渡された版が、参考区間の指す版ではない。
 * - `out-of-range`：範囲が、その版の点の列に収まらない。
 */
export function referenceStops(
  segment: ReferenceSegment,
  version: { readonly id: RouteVersionId; readonly route: RouteId; readonly stops: readonly RouteStop[] },
): Computed<readonly RouteStop[], 'other-version' | 'out-of-range'> {
  if (version.id !== segment.version || version.route !== segment.route) return hasNot('other-version');
  if (segment.last >= version.stops.length) return hasNot('out-of-range');
  return has(version.stops.slice(segment.first, segment.last + 1));
}

/** 参考区間が指す先。自分のルートの版か、公開ルートと、その版。 */
export type ReferenceSource =
  | { readonly from: 'own'; readonly version: RouteVersion }
  | { readonly from: 'public'; readonly route: PublicRoute; readonly version: PublicRouteVersion };

/**
 * 参考区間が指す点を、下書きへ写すために、写して返す（取り込み）。見るだけなら `referenceStops`。
 * 自分のルートを指す参考区間は、そのまま写せる。公開ルートを指す参考区間は、複製と改造の許しを見る（`reusableStops`）。
 * どちらの道を通すかは、参考区間の `from` で決まる。呼ぶ側は、選ばない
 * （公開ルートは、本人のルートと同じ ID を使うので、ID だけでは、どちらの写しかを見分けられない）。
 * - `other-source`：渡された先が、参考区間の `from` と合わない。
 */
export function stopsToReuse(
  segment: ReferenceSegment,
  source: ReferenceSource,
): Computed<RouteStop[], 'other-source' | 'other-version' | 'out-of-range' | ReuseRefusal> {
  if (source.from !== segment.from) return hasNot('other-source');
  const shown = referenceStops(segment, source.version);
  if (!shown.has) return shown;
  if (source.from === 'public') return reusableStops(source.route, source.version, segment.first, segment.last);
  return has(routeStopsSchema.parse(shown.value));
}
