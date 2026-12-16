// 自己ベストと、実走どうしの比べ方（DK-0050。UI-DEC-0029@r3・0032@r4・0044、MEAS-DEC-0003・0017・0025、TIME-DEC-0002・0004・0015・0030）。
//
// 画面と、AIとの接続（MCP）は、ここの同じ計算を使う。答えの中の実走には、編成が入っているので、AIとの接続へ出すときは、
// 答えを、`forAi.ts` の関数（`runForAi`・`routeStandingForAi`・`againstBestForAi`）に通す（DK-0051）。
// - 比べるのは、同じルートの、完走した実走どうし（版は、問わない。遊び方・条件でも、分けない）。ルート無しの実走は、ルート無しどうし。
// - タイムは、総タイム（ロード込み）。
// - 計測中の目安は、自己ベストの実走。区間ごとの目安は、自己ベストの実走が、ほかの版で走ったものなら、その版の、いちばん速い完走。
// - 丸めない。丸めるのは、出すときだけ。
import { has, hasNot, type Computed } from './basis.ts';
import { matchSegments, type MatchWhy } from './compute.ts';
import type { RouteId } from './id.ts';
import type { RouteVersion } from './route.ts';
import type { Run } from './run.ts';
import type { DurationMs } from './time.ts';

/** 「直近」に数える実走の数。 */
export const RECENT_RUNS = 5;

/**
 * 時の順（古い方が先）。日付、始めた時刻、の順に比べる。
 * 同じ日で、始めた時刻が分からない実走は、分かる実走のあとに置く。それでも決まらなければ、ID の順（意味は無い。答えを、1つにするため）。
 */
function byTime(a: Run, b: Run): number {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1;
  if (a.startedAt !== b.startedAt) {
    if (a.startedAt === null) return 1;
    if (b.startedAt === null) return -1;
    return a.startedAt - b.startedAt;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** `a` が、`b` より前だと、分かっているか。同じ日で、どちらかの始めた時刻が分からなければ、分からない（偽）。 */
function isKnownBefore(a: Run, b: Run): boolean {
  if (a.date !== b.date) return a.date < b.date;
  return a.startedAt !== null && b.startedAt !== null && a.startedAt < b.startedAt;
}

/** いちばん速い実走。同じタイムなら、並びの中で先のもの。 */
function fastest(first: Run, rest: readonly Run[]): Run {
  let best = first;
  for (const run of rest) if (run.timing.totalMs < best.timing.totalMs) best = run;
  return best;
}

/** 実走が使ったルート。ルート無しは null。 */
function routeOf(run: Run): RouteId | null {
  return run.route === null ? null : run.route.route;
}

/** 平均（丸めない）。 */
function averageMs(runs: readonly Run[]): number {
  return runs.reduce((sum, run) => sum + run.timing.totalMs, 0) / runs.length;
}

/**
 * そのルートの、完走した実走を、古い順に並べる。`route` が null なら、ルート無しの実走。
 * 比べる相手は、どれも、ここから取る（比べる範囲を、1か所で決める）。
 */
export function comparableRuns(runs: readonly Run[], route: RouteId | null): Run[] {
  return runs.filter((run) => run.outcome === 'finished' && routeOf(run) === route).sort(byTime);
}

/** 自己ベスト：そのルートの、完走した実走の、いちばん速いもの。同じタイムなら、古い方。 */
export function personalBest(runs: readonly Run[], route: RouteId | null): Computed<Run, 'no-run'> {
  const [first, ...rest] = comparableRuns(runs, route);
  return first === undefined ? hasNot('no-run') : has(fastest(first, rest));
}

/** 実走の数と、その平均（ミリ秒。丸めない）。 */
export interface RunAverage {
  readonly count: number;
  readonly averageMs: number;
}

/**
 * そのルートの、まとめ。
 * - `best`：自己ベスト。
 * - `last`：いちばん新しい、完走した実走（前回）。
 * - `recent`：直近の実走（`RECENT_RUNS` 走まで。足りなければ、ある分）の平均。
 * - `all`：完走した実走の、全部の平均。
 */
export interface RouteStanding {
  readonly best: Run;
  readonly last: Run;
  readonly recent: RunAverage;
  readonly all: RunAverage;
}

/** そのルートの、自己ベスト・前回・直近の平均・全部の平均。完走した実走が無ければ、出さない。 */
export function routeStanding(runs: readonly Run[], route: RouteId | null): Computed<RouteStanding, 'no-run'> {
  const ordered = comparableRuns(runs, route);
  const [first, ...rest] = ordered;
  if (first === undefined) return hasNot('no-run');
  const recent = ordered.slice(-RECENT_RUNS);
  return has({
    best: fastest(first, rest),
    last: rest.at(-1) ?? first,
    recent: { count: recent.length, averageMs: averageMs(recent) },
    all: { count: ordered.length, averageMs: averageMs(ordered) },
  });
}

/**
 * 当時の自己ベストとの、比べ方。
 * - `first`：それより前に、比べる実走が無い。
 * - `compared`：`best` は、当時の自己ベスト。`differenceMs` は、その実走のタイムから、当時の自己ベストを引いた値
 *   （負なら、自己ベストの更新）。
 */
export type AgainstBest = { readonly kind: 'first' } | { readonly kind: 'compared'; readonly best: Run; readonly differenceMs: number };

/**
 * その実走を、当時の自己ベスト（それより前だと分かっている、同じルートの、完走した実走の、いちばん速いもの）と比べる。
 * 中断した実走は、比べない（`not-finished`）。`runs` に、その実走が入っていても、いなくても、同じ答え（自分は、自分より前ではない）。
 */
export function againstBestAtTheTime(run: Run, runs: readonly Run[]): Computed<AgainstBest, 'not-finished'> {
  if (run.outcome !== 'finished') return hasNot('not-finished');
  const [first, ...rest] = comparableRuns(runs, routeOf(run)).filter((other) => isKnownBefore(other, run));
  if (first === undefined) return has({ kind: 'first' });
  const best = fastest(first, rest);
  return has({ kind: 'compared', best, differenceMs: run.timing.totalMs - best.timing.totalMs });
}

/** 区間ごとの目安。 */
export interface PaceSegments {
  /** 区間の目安にする実走。自己ベストの実走とは、限らない。 */
  readonly run: Run;
  /** 区間の終わりごとの、始めた時からの長さ（最後は、その実走の総タイム）。 */
  readonly at: readonly DurationMs[];
}

/**
 * 計測中の目安（目安は、選ばせない。UI-DEC-0044・MEAS-DEC-0025）。
 * - `run`：自己ベストの実走。総タイムの差は、いつも、これと比べる。
 * - `segments`：区間ごとの目安。どの実走にするかは、データで決まる。
 *   - 自己ベストの実走が、その版で走ったものなら、自己ベストの実走（`segments.run` は、`run` と同じ実走）。
 *   - ほかの版で走ったものなら、その版の、完走した実走の、いちばん速いもの（同じタイムなら、古い方）。このときの、区間ごとの差は、
 *     自己ベストとの差ではない（画面は、`segments.run` が `run` と違うことを、示せる）。
 *   - 区間ごとの目安を出せないときは、その理由。`other-version`：その版に、完走した実走が無い（自己ベストは、ほかの版の実走）。
 *     `no-splits`・`count-mismatch`：目安にする実走の区間を、その版に対応させられない（区切りを取っていない・区間の数が合わない）。
 *     そのときは、区間ごとの差を出さない（区切りのある、もっと遅い実走へは、替えない）。
 */
export interface PaceReference {
  readonly run: Run;
  readonly segments: Computed<PaceSegments, MatchWhy>;
}

/** その実走が、その版で走ったものか。 */
function ranOn(run: Run, version: RouteVersion): boolean {
  return run.route !== null && run.route.version === version.id;
}

/** その版で計測するときの目安。完走した実走が無ければ、出さない。 */
export function paceReference(runs: readonly Run[], version: RouteVersion): Computed<PaceReference, 'no-run'> {
  const candidates = comparableRuns(runs, version.route);
  const [first, ...rest] = candidates;
  if (first === undefined) return hasNot('no-run');
  const best = fastest(first, rest);
  // 区間の目安：その版の、いちばん速い完走（古い順に並んでいるので、同じタイムなら、古い方）。自己ベストが、その版の実走なら、
  // 自己ベストと、同じ実走になる。
  const [head, ...others] = candidates.filter((run) => ranOn(run, version));
  // その版に、完走が無い（自己ベストは、ほかの版の実走）：区間ごとの目安は、無い。
  if (head === undefined) return has({ run: best, segments: hasNot('other-version') });
  const guide = fastest(head, others);
  const matched = matchSegments(guide, version);
  if (!matched.has) return has({ run: best, segments: matched });
  let total = 0;
  const at = matched.value.map(({ ms }) => {
    total += ms;
    return total as DurationMs;
  });
  return has({ run: best, segments: has({ run: guide, at }) });
}
