import { describe, expect, it } from 'vitest';
import { newId, type ReferenceSegmentId, type RouteId, type RouteVersionId } from './id.ts';
import { publicRouteOf } from './publicRoute.ts';
import { REFERENCE_LIMITS, referenceSegmentSchema, referenceStops } from './reference.ts';
import { ROUTE_LIMITS, routeSchema } from './route.ts';
import { jst, version } from './testing.ts';

// 参考区間（DK-0048）。
const NOW = jst('2026-12-15T22:00:00');
const own = version('W', 3, '.', 'W', 4, 'W', 5);
const sample = {
  id: newId<ReferenceSegmentId>(),
  from: 'public',
  route: own.route,
  version: own.id,
  first: 3,
  last: 4,
  note: '北の崖を、先に回る形。\n自分のルートの3区間目と、入れ替えられそう。',
  createdAt: NOW,
};
const segment = referenceSegmentSchema.parse(sample);
const paths = (value: unknown) => referenceSegmentSchema.safeParse(value).error?.issues.map((issue) => issue.path.join('.'));

describe('参考区間の形', () => {
  it('ルートの版と、点の列の範囲を指す。指す先は、自分のルートか、公開ルート', () => {
    expect(segment).toEqual(sample);
    expect(referenceSegmentSchema.safeParse({ ...sample, from: 'own' }).success).toBe(true);
    for (const from of ['run', 'record', '', null]) expect(paths({ ...sample, from }), String(from)).toEqual(['from']);
    // 点の列は、持たない。
    expect(referenceSegmentSchema.safeParse({ ...sample, stops: [] }).success).toBe(false);
  });

  it('範囲は、0 から、ルートの上限まで。始めは、終わりを越えない', () => {
    const last = ROUTE_LIMITS.stops - 1;
    for (const [first, end] of [[0, 0], [0, last], [last, last], [3, 3]] as const) {
      expect(referenceSegmentSchema.safeParse({ ...sample, first, last: end }).success, `${first}-${end}`).toBe(true);
    }
    expect(paths({ ...sample, first: 5, last: 4 })).toEqual(['last']);
    expect(paths({ ...sample, first: -1 })).toEqual(['first']);
    expect(paths({ ...sample, last: last + 1 })).toEqual(['last']);
    expect(paths({ ...sample, first: 1.5 })).toEqual(['first']);
    expect(paths({ ...sample, last: 4.5 })).toEqual(['last']);
  });

  it('番号そのものが形に合わないときは、始めと終わりを比べない（同じ所を、2回断らない）', () => {
    expect(paths({ ...sample, first: ROUTE_LIMITS.stops, last: 4 })).toEqual(['first']);
    expect(paths({ ...sample, first: 5.5, last: 4 })).toEqual(['first']);
    expect(paths({ ...sample, first: 3, last: -1 })).toEqual(['last']);
    expect(paths({ ...sample, first: 3, last: 2.5 })).toEqual(['last']);
  });

  it(`メモは、複数行で書ける。${REFERENCE_LIMITS.noteLength} 字まで。無ければ null`, () => {
    expect(REFERENCE_LIMITS).toEqual({ noteLength: 1000 });
    expect(referenceSegmentSchema.safeParse({ ...sample, note: null }).success).toBe(true);
    expect(referenceSegmentSchema.safeParse({ ...sample, note: 'あ'.repeat(1000) }).success).toBe(true);
    expect(paths({ ...sample, note: 'あ'.repeat(1001) })).toEqual(['note']);
    for (const note of ['', ' ', '\n', 'メモ\n', 'a\r\nb', 'a\tb']) expect(paths({ ...sample, note }), JSON.stringify(note)).toEqual(['note']);
  });
});

describe('参考区間が指す、点の列', () => {
  it('版の点を、範囲のとおりに返す', () => {
    const got = referenceStops(segment, own);
    expect(got).toEqual({ has: true, value: own.stops.slice(3, 5) });
    const one = referenceSegmentSchema.parse({ ...sample, first: 6, last: 6 });
    expect(referenceStops(one, own)).toEqual({ has: true, value: own.stops.slice(6) });
    const whole = referenceSegmentSchema.parse({ ...sample, first: 0, last: 6 });
    expect(referenceStops(whole, own)).toEqual({ has: true, value: own.stops });
  });

  it('指している版でなければ、返さない', () => {
    expect(referenceStops(segment, version('W', 1, 2, 3, 4))).toEqual({ has: false, why: 'other-version' });
    expect(referenceStops(segment, { ...own, id: newId<RouteVersionId>() })).toEqual({ has: false, why: 'other-version' });
    expect(referenceStops(segment, { ...own, route: newId<RouteId>() })).toEqual({ has: false, why: 'other-version' });
  });

  it('範囲が、その版の点の列に収まらなければ、返さない', () => {
    expect(referenceStops(segment, { ...own, stops: own.stops.slice(0, 4) })).toEqual({ has: false, why: 'out-of-range' });
    expect(referenceStops(segment, { ...own, stops: own.stops.slice(0, 5) })).toEqual({ has: true, value: own.stops.slice(3, 5) });
    expect(referenceStops(segment, { ...own, stops: [] })).toEqual({ has: false, why: 'out-of-range' });
  });

  it('公開ルートの版も、指せる。複製と改造を許していないルートでも、見るだけなら、返す', () => {
    const route = routeSchema.parse({ id: own.route, name: '朝の周回', currentVersion: own.id, createdAt: NOW });
    const closed = publicRouteOf(route, own, false);
    if (!closed.has) throw new Error(closed.why);
    expect(referenceStops(segment, closed.value.version)).toEqual({ has: true, value: own.stops.slice(3, 5) });
  });
});
