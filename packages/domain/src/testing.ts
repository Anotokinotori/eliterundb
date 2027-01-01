// 試験で使う、データの作り方。どれも、本物と同じ確かめ（`parse`）を通す。
import { teamSchema, type Team } from './build.ts';
import type { CostCatalog, CostClass } from './cost.ts';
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

// 点の名前 → 場所の x（名前ごとに、1つずつ、離れた所）と、その逆引き。
const spots = new Map<string, number>();
const spotNames = new Map<number, string>();

/**
 * 点の列を、名前の並びから作る。名前ごとに、いつも同じ、離れた場所。大文字で始まればワープ（名前が、地点の番号）、`.` で始まれば通る所、
 * 小文字で始まれば敵群（`a:5` は、予定敵数 5。書かなければ 1）。
 */
export function lay(text: string): RouteStop[] {
  return text.split(' ').filter((word) => word !== '').map((word): RouteStop => {
    const [name = '', count = '1'] = word.split(':');
    const x = spots.get(name) ?? spots.size * 1000;
    spots.set(name, x);
    spotNames.set(x, name);
    const at = { ...AT, x };
    if (name.startsWith('.')) return { kind: 'via', at } as RouteStop;
    if (/^[A-Z]/.test(name)) return { kind: 'warp', warp: name, at, name: null } as RouteStop;
    return { kind: 'enemyGroup', at, name: null, plannedCount: Number(count) } as RouteStop;
  });
}

/** 点の列を、`lay` の名前の並びに戻す（予定敵数は、書かない）。 */
export function names(list: readonly RouteStop[]): string {
  return list.map(({ at }) => spotNames.get(at.x) ?? '?').join(' ');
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

// 名前の頭で、分けを決める表（L：限定の★5、S：恒常の★5、F：そのほか、X：表に無い）。
const classOf = (key: string): CostClass | null => (key.startsWith('L') ? 'limited5' : key.startsWith('S') ? 'standard5' : key.startsWith('F') ? 'other' : null);
export const costCatalog: CostCatalog = { character: classOf, weapon: classOf };

/** 編成を、短い書き方から作る。`L2/L1`：限定の★5 の2凸が、限定の★5 の精錬1 を持つ。`?` は、分からない。武器の `-` は、武器を残していない。 */
export function teamOf(...marks: string[]): Team {
  return teamSchema.parse(
    marks.map((mark, index) => {
      const [character = '', weapon = ''] = mark.split('/');
      const value = (text: string) => (text.endsWith('?') ? null : Number(text.slice(1)));
      return {
        character: `${character[0]}-char-${index}`,
        level: null,
        constellation: value(character),
        talents: { normal: null, skill: null, burst: null },
        weapon: weapon === '-' ? null : { weapon: `${weapon[0]}-weapon-${index}`, level: null, refinement: value(weapon) },
        stats: null,
        artifacts: null,
      };
    }),
  );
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
    tsurumi: { cycle: null, layout: null, entered: null, fullRound: null },
    team: null,
    ...more,
  });
}

/** 種から決まる、でたらめな選び。同じ種なら、同じ順に、同じ答え。 */
export interface Random {
  /** min 以上 max 以下の整数（幅は 2^32 まで）。 */
  int(min: number, max: number): number;
  chance(probability: number): boolean;
  pick<T>(list: readonly T[]): T;
}

export function seeded(seed: number): Random {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  return {
    int,
    chance: (probability) => next() < probability,
    pick: <T,>(list: readonly T[]) => list[int(0, list.length - 1)] as T,
  };
}
