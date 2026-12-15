import { describe, expect, it } from 'vitest';
import { newId, type RouteId } from './id.ts';
import {
  DEFAULT_ROUTE_REUSE,
  draftFromPublicRoute,
  importPublicRoute,
  publicRouteOf,
  publicRouteSchema,
  publicRouteVersionSchema,
  reusableStops,
} from './publicRoute.ts';
import { ROUTE_LIMITS, routeDraftSchema, routeSchema, routeVersionSchema } from './route.ts';
import { jst, stops, version } from './testing.ts';

// 公開ルート（DK-0047）。
const NOW = jst('2026-12-15T22:00:00');
const own = version('W', 3, '.', 'W', 4, 'W', 5);
const route = routeSchema.parse({ id: own.route, name: '朝の周回', currentVersion: own.id, createdAt: jst('2026-12-01T12:00:00') });
const made = <T, W extends string>(result: { readonly has: true; readonly value: T } | { readonly has: false; readonly why: W }): T => {
  if (!result.has) throw new Error(result.why);
  return result.value;
};
const published = made(publicRouteOf(route, own, true));
const closed = made(publicRouteOf(route, own, false));
const elsewhere = { ...published.route, id: newId<RouteId>() };

describe('本人のルートから、公開する形を作る', () => {
  it('ルートと版の ID は、そのまま。中身は、名前・複製と改造を許すか・点の列だけ', () => {
    expect(published.route).toEqual({ id: route.id, name: '朝の周回', reuse: true });
    expect(published.version).toEqual({ id: own.id, route: route.id, stops: own.stops });
    expect(closed.route).toEqual({ id: route.id, name: '朝の周回', reuse: false });
    expect(publicRouteSchema.safeParse(published.route).success).toBe(true);
    expect(publicRouteVersionSchema.safeParse(published.version).success).toBe(true);
    expect(DEFAULT_ROUTE_REUSE).toBe(true);
  });

  it('今の版でない版を出すと、出るのは、渡した版の ID と中身（ルートの「今の版」ではない）', () => {
    const older = routeVersionSchema.parse({ ...version('W', 1, 'W', 2), route: route.id });
    expect(older.id).not.toBe(route.currentVersion);
    const past = made(publicRouteOf(route, older, true));
    expect(past.version).toEqual({ id: older.id, route: route.id, stops: older.stops });
    expect(past.route).toEqual(published.route);
  });

  it('もとにした版と、作った時刻は、形に無い', () => {
    expect(publicRouteVersionSchema.safeParse({ ...published.version, parent: null }).success).toBe(false);
    expect(publicRouteVersionSchema.safeParse({ ...published.version, createdAt: NOW }).success).toBe(false);
    expect(publicRouteSchema.safeParse({ ...published.route, createdAt: NOW }).success).toBe(false);
    expect(publicRouteSchema.safeParse({ ...published.route, currentVersion: own.id }).success).toBe(false);
  });

  it('点の列は、写し（もとの版と、入れ物を分け合わない）', () => {
    expect(published.version.stops).not.toBe(own.stops);
    published.version.stops.forEach((stop, index) => {
      expect(stop).not.toBe(own.stops[index]);
      expect(stop.at).not.toBe(own.stops[index]?.at);
    });
  });

  it('ほかのルートの版・点の無い版からは、作らない', () => {
    expect(publicRouteOf({ ...route, id: newId<RouteId>() }, own, true)).toEqual({ has: false, why: 'other-route' });
    expect(publicRouteOf(route, { ...own, stops: [] }, true)).toEqual({ has: false, why: 'empty' });
    expect(publicRouteOf({ ...route, id: newId<RouteId>() }, { ...own, stops: [] }, true)).toEqual({ has: false, why: 'other-route' });
  });

  it('形：点は、1つ以上で、ルートの上限まで。名前は、短い名前の決まり', () => {
    expect(publicRouteVersionSchema.safeParse({ ...published.version, stops: [] }).success).toBe(false);
    expect(publicRouteVersionSchema.safeParse({ ...published.version, stops: stops('W') }).success).toBe(true);
    const many = (count: number) => stops(...Array.from({ length: count }, () => '.' as const));
    expect(publicRouteVersionSchema.safeParse({ ...published.version, stops: many(ROUTE_LIMITS.stops) }).success).toBe(true);
    expect(publicRouteVersionSchema.safeParse({ ...published.version, stops: many(ROUTE_LIMITS.stops + 1) }).success).toBe(false);
    for (const name of ['', ' 朝', '朝 ', '朝\n夜', 'あ'.repeat(ROUTE_LIMITS.nameLength + 1), null]) {
      expect(publicRouteSchema.safeParse({ ...published.route, name }).success, JSON.stringify(name)).toBe(false);
    }
    expect(publicRouteSchema.safeParse({ ...published.route, name: 'あ'.repeat(ROUTE_LIMITS.nameLength) }).success).toBe(true);
    for (const reuse of ['yes', 1, null]) expect(publicRouteSchema.safeParse({ ...published.route, reuse }).success).toBe(false);
  });
});

describe('取り込む', () => {
  it('自分のルートとして取り込むと、新しい ID の、ルートと最初の版になる', () => {
    const mine = made(importPublicRoute(published.route, published.version, NOW));
    expect(routeSchema.safeParse(mine.route).success).toBe(true);
    expect(routeVersionSchema.safeParse(mine.version).success).toBe(true);
    expect(mine.route).toEqual({ id: mine.route.id, name: '朝の周回', currentVersion: mine.version.id, createdAt: NOW });
    expect(mine.version).toEqual({ id: mine.version.id, route: mine.route.id, parent: null, createdAt: NOW, stops: own.stops });
    expect(mine.route.id).not.toBe(route.id);
    expect(mine.version.id).not.toBe(own.id);
    expect(mine.route.id).not.toBe(mine.version.id);
    const again = made(importPublicRoute(published.route, published.version, NOW));
    expect(again.route.id).not.toBe(mine.route.id);
    expect(again.version.id).not.toBe(mine.version.id);
  });

  it('改良の下書きとして取り込むと、新しいルートの案になる', () => {
    for (const origin of ['own', 'ai'] as const) {
      const draft = made(draftFromPublicRoute(published.route, published.version, origin, NOW));
      expect(routeDraftSchema.safeParse(draft).success).toBe(true);
      expect(draft).toEqual({ id: draft.id, origin, base: null, name: '朝の周回', createdAt: NOW, stops: own.stops });
      expect([route.id, own.id]).not.toContain(draft.id);
    }
  });

  it('取り込んだ物に、もとの ID は入らない。点の列は、写し', () => {
    const mine = made(importPublicRoute(published.route, published.version, NOW));
    const draft = made(draftFromPublicRoute(published.route, published.version, 'own', NOW));
    for (const taken of [mine, draft]) {
      expect(JSON.stringify(taken)).not.toContain(route.id);
      expect(JSON.stringify(taken)).not.toContain(own.id);
    }
    for (const copied of [mine.version.stops, draft.stops]) {
      expect(copied).not.toBe(published.version.stops);
      copied.forEach((stop, index) => expect(stop).not.toBe(published.version.stops[index]));
    }
  });

  it('複製と改造を許していないルートは、取り込めない', () => {
    expect(importPublicRoute(closed.route, closed.version, NOW)).toEqual({ has: false, why: 'not-allowed' });
    expect(draftFromPublicRoute(closed.route, closed.version, 'own', NOW)).toEqual({ has: false, why: 'not-allowed' });
    expect(draftFromPublicRoute(closed.route, closed.version, 'ai', NOW)).toEqual({ has: false, why: 'not-allowed' });
    expect(reusableStops(closed.route, closed.version, 0, 0)).toEqual({ has: false, why: 'not-allowed' });
    // 範囲が収まらなくても、先に、許しを見る。
    expect(reusableStops(closed.route, closed.version, 0, 99)).toEqual({ has: false, why: 'not-allowed' });
  });

  it('見出しと版が、別のルートのものなら、取り込まない', () => {
    expect(importPublicRoute(elsewhere, published.version, NOW)).toEqual({ has: false, why: 'other-route' });
    expect(draftFromPublicRoute(elsewhere, published.version, 'own', NOW)).toEqual({ has: false, why: 'other-route' });
    expect(reusableStops(elsewhere, published.version, 0, 0)).toEqual({ has: false, why: 'other-route' });
    expect(reusableStops({ ...elsewhere, reuse: false }, published.version, 0, 0)).toEqual({ has: false, why: 'other-route' });
  });
});

describe('一部だけを写す', () => {
  it('範囲は、両端を含む番号。写しを返す', () => {
    expect(made(reusableStops(published.route, published.version, 1, 2))).toEqual(own.stops.slice(1, 3));
    expect(made(reusableStops(published.route, published.version, 0, 0))).toEqual(own.stops.slice(0, 1));
    expect(made(reusableStops(published.route, published.version, 6, 6))).toEqual(own.stops.slice(6));
    expect(made(reusableStops(published.route, published.version, 0, 6))).toEqual(own.stops);
    const part = made(reusableStops(published.route, published.version, 1, 2));
    part.forEach((stop, index) => expect(stop).not.toBe(published.version.stops[index + 1]));
  });

  it('範囲が、点の列に収まらなければ、写さない', () => {
    for (const [first, last] of [[-1, 0], [2, 1], [0, 7], [7, 7], [0.5, 1], [0, 1.5], [0, Number.NaN], [Number.NaN, 1], [0, Number.POSITIVE_INFINITY]] as const) {
      expect(reusableStops(published.route, published.version, first, last), `${first}-${last}`).toEqual({ has: false, why: 'out-of-range' });
    }
  });
});
