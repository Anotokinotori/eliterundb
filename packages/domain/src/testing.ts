// 試験で使う、データの作り方。どれも、本物と同じ確かめ（`parse`）を通す。
import { newId, type RouteId, type RouteVersionId, type RunId } from './id.ts';
import { routeVersionSchema, type RouteStop, type RouteVersion } from './route.ts';
import { runSchema, type Run } from './run.ts';
import { epochMsSchema, runDateOf, type EpochMs } from './time.ts';

/** 日本時間の時刻（`2026-12-15T04:59:59.999` の形）を、時刻にする。 */
export function jst(text: string): EpochMs {
  return epochMsSchema.parse(Date.parse(`${text}+09:00`));
}

const AT = { map: 'teyvat', floor: null, x: 0, y: 0 };

/** 点の列を、短い書き方から作る。`W` はワープ、数は敵群の予定敵数、`.` は通る所。 */
export function stops(...marks: readonly ('W' | '.' | number)[]): RouteStop[] {
  return marks.map((mark, index) => {
    if (mark === 'W') return { kind: 'warp', warp: `warp-${index}`, at: AT, name: null };
    if (mark === '.') return { kind: 'via', at: AT };
    return { kind: 'enemyGroup', at: AT, name: null, plannedCount: mark };
  }) as RouteStop[];
}

export function version(...marks: readonly ('W' | '.' | number)[]): RouteVersion {
  return routeVersionSchema.parse({
    id: newId<RouteVersionId>(),
    route: newId<RouteId>(),
    parent: null,
    createdAt: jst('2026-12-01T12:00:00'),
    stops: stops(...marks),
  });
}

/** 区切りの書き方：`[始めた時からの長さ, ロードの長さ]`。ロードの長さが `'manual'` なら手動、null なら取れなかったロード。 */
export type SplitMark = readonly [at: number, load: number | null | 'manual'];

/** 完走した、タイマーで計った実走を作る。`splits` を渡さなければ、総タイムだけ。 */
export function run(
  on: RouteVersion | null,
  totalMs: number,
  splits?: readonly SplitMark[],
  more: Record<string, unknown> = {},
): Run {
  const startedAt = jst('2026-12-15T21:00:00');
  return runSchema.parse({
    id: newId<RunId>(),
    date: runDateOf(startedAt),
    startedAt,
    route: on === null ? null : { route: on.route, version: on.id },
    outcome: 'finished',
    source: 'desktop',
    timing:
      splits === undefined
        ? { kind: 'total', totalMs }
        : {
            kind: 'splits',
            totalMs,
            splits: splits.map(([at, load]) => ({
              at,
              by: load === 'manual' ? 'manual' : 'load',
              loadMs: load === 'manual' ? null : load,
            })),
          },
    kills: null,
    tsurumi: { cycle: null, entered: null, fullRound: null },
    team: null,
    ...more,
  });
}
