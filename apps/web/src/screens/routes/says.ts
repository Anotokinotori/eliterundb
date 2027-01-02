// ルートの画面の言葉と、行の中身（DK-0217）。ただの関数。
import { type MapEntry, ROUTE_LIMITS, type RouteId, type Route, routeSchema, type RouteStop } from '@eliterundb/domain';
import { clipped } from '../../map/route-shape.ts';
import type { MapLook } from '../../map/stage.ts';
import type { RouteRow } from '../../workspace/route-pick.ts';
import type { Stuck } from './use-routes.ts';

/** 行程の1行に出すもの。 */
export interface Leg {
  readonly segment: number;
  /** ワープの名前（無ければ「区間1」）。 */
  readonly name: string;
  readonly plannedCount: number;
  /** 敵地点ごとの予定数を、走る順に。 */
  readonly counts: readonly number[];
  /** 前の区間と、地図が替わったとき、その地図。 */
  readonly map: string | null;
  readonly stops: readonly LegStop[];
}
export interface LegStop {
  readonly at: number;
  readonly kind: RouteStop['kind'];
  /** 何番目の敵地点か（1から）。ワープと曲がり目は null。 */
  readonly nth: number | null;
  readonly name: string;
  readonly count: number | null;
  /** 読み上げの名前（地図の地点と同じ）。 */
  readonly said: string;
}
export function legsOf(rows: readonly RouteRow[], stops: readonly RouteStop[]): Leg[] {
  const mapOf = (row: RouteRow | undefined): string | null => stops[row?.stops[0]?.at ?? -1]?.at.map ?? null;
  return rows.map((row, i) => {
    let nth = 0;
    const own = row.stops.map(({ at, kind, name: said }): LegStop => {
      const stop = stops[at];
      const count = stop?.kind === 'enemyGroup' ? stop.plannedCount : null;
      const number = count === null ? null : (nth += 1);
      const plain = number !== null ? `敵地点${number}` : kind === 'warp' ? 'ワープ' : '曲がり目';
      return { at, kind, nth: number, name: (stop && stop.kind !== 'via' ? stop.name : null) ?? plain, count, said };
    });
    const warp = own[0]?.kind === 'warp' ? stops[own[0].at] : undefined;
    const map = mapOf(row);
    return {
      segment: row.segment,
      name: (warp?.kind === 'warp' ? warp.name : null) ?? row.name,
      plannedCount: row.plannedCount,
      counts: own.flatMap(({ count }) => (count === null ? [] : [count])),
      map: i > 0 && map !== mapOf(rows[i - 1]) ? map : null,
      stops: own,
    };
  });
}

/** 通る地図と階（2つ以上のときだけ。1つなら null）。地図の名前は、一覧が届いていれば。 */
export function spreadWord(stops: readonly RouteStop[], names: readonly Pick<MapEntry, 'id' | 'name'>[]): string | null {
  const maps = [...new Set(stops.map(({ at }) => at.map as string))];
  const floors = new Set(stops.map(({ at }) => `${at.map} ${at.floor}`)).size;
  const named = maps.map((id) => names.find((map) => map.id === id)?.name);
  const where = maps.length < 2 ? null : named.every((name) => name !== undefined) ? named.join('・') : `${maps.length}つの地図`;
  const deep = floors > maps.length ? `${floors}つの階` : null;
  return [where, deep].filter((word) => word !== null).join(' · ') || null;
}

/** 受け取れない訳から：いつ、ここに出るか。 */
export function whenHere(stuck: Stuck): string {
  if (stuck === 'signed-out') return 'ログインすると、ここに出ます。';
  return stuck === 'offline' || stuck === 'busy' || stuck === 'stalled' ? 'つながると、ここに出ます。' : '訳は、アカウントの画面で分かります。';
}

/** 名前の、直す所。無ければ null。`typed` は、前後の空白を取ったもの。 */
export function nameTrouble(typed: string): string | null {
  if (typed === '') return '名前を入れてください';
  if (Array.from(typed).length > ROUTE_LIMITS.nameLength) return `${ROUTE_LIMITS.nameLength}文字までにしてください`;
  return routeSchema.shape.name.safeParse(typed).success ? null : '使えない文字が入っています';
}
/** ほかの、同じ名前のルートがあるか。 */
export const isTaken = (routes: readonly Route[], id: RouteId, name: string): boolean => routes.some((route) => route.id !== id && route.name === name);

/** 点か線のどこかが、いま見えている所（板に隠れていない範囲）にあるか。 */
export function isInSight(stops: readonly RouteStop[], { map, box }: Pick<MapLook, 'map' | 'box'>): boolean {
  return stops.some(({ at }, i) => {
    const next = stops[i + 1]?.at;
    return at.map === map && clipped(at, next?.map === map ? next : at, box) !== null;
  });
}
