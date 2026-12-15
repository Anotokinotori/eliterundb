// 共通の計算（DK-0038。TIME-DEC-0007・0011・0012・0021、MEAS-DEC-0004・0009・0017、AI-DEC-0004@r2）。
//
// 画面と、AIとの接続（MCP）は、ここの同じ計算を使う。
// - 出せない値は、0 や仮の値にせず、出せない理由を返す（`Computed`）。
// - 区間の計算が受けるのは、1つの版と、その版を指す実走だけ。
// - 計った区間と、ルートの区間は、順番で対応させる。区間の数が合わないときは、区間の値を出さない。
// - 丸めない。丸めるのは、出すときだけ。
import { has, hasNot, type Computed } from './basis.ts';
import { routeSegments, type RouteSegment, type RouteVersion } from './route.ts';
import type { Run, RunTiming } from './run.ts';
import type { DurationMs } from './time.ts';

/**
 * 計った区間の長さ（ロードの時間を含む）。区切りを取っていないタイムは null。
 * 最初の区間は、タイマーを始めた時から、最初の区切りまで。最後の区間は、最後の区切りから、止めた時まで。
 * 足すと、総タイムになる。
 */
export function measuredSegments(timing: RunTiming): DurationMs[] | null {
  if (timing.kind !== 'splits') return null;
  const lengths: number[] = [];
  let previous = 0;
  for (const split of timing.splits) {
    lengths.push(split.at - previous);
    previous = split.at;
  }
  lengths.push(timing.totalMs - previous);
  return lengths as DurationMs[];
}

/** 計った区間と、ルートの区間の組。 */
export interface MatchedSegment {
  readonly ms: DurationMs;
  readonly segment: RouteSegment;
}

/**
 * 区間を対応させられない理由。
 * - `no-route`：ルート無しの実走。
 * - `other-version`：渡された版が、実走が使った版ではない。
 * - `no-splits`：区切りを取っていない。
 * - `count-mismatch`：計った区間の数と、ルートの区間の数が違う。
 */
export type MatchWhy = 'no-route' | 'other-version' | 'no-splits' | 'count-mismatch';

/** 実走の計った区間を、その実走が使ったルートの版の区間に、順番で対応させる。 */
export function matchSegments(run: Run, version: RouteVersion): Computed<readonly MatchedSegment[], MatchWhy> {
  if (run.route === null) return hasNot('no-route');
  if (run.route.version !== version.id || run.route.route !== version.route) return hasNot('other-version');
  const measured = measuredSegments(run.timing);
  if (measured === null) return hasNot('no-splits');
  const segments = routeSegments(version.stops);
  if (measured.length !== segments.length) return hasNot('count-mismatch');
  return has(segments.map((segment, index) => ({ ms: measured[index] as DurationMs, segment })));
}

/** 秒/体：区間の、ロードの時間を含む実測の秒数を、予定敵数で割ったもの。予定敵数が0なら、出さない。 */
export function secondsPerEnemy(ms: DurationMs, plannedCount: number): Computed<number, 'planned-zero'> {
  if (plannedCount <= 0) return hasNot('planned-zero');
  return has(ms / 1000 / plannedCount);
}

/** 実走の区間ごとの、秒/体。区間を対応させられないときは、どの区間の値も出さない。 */
export function segmentPaces(
  run: Run,
  version: RouteVersion,
): Computed<readonly Computed<number, 'planned-zero'>[], MatchWhy> {
  const matched = matchSegments(run, version);
  if (!matched.has) return matched;
  return has(matched.value.map(({ ms, segment }) => secondsPerEnemy(ms, segment.plannedCount)));
}

/**
 * ロード除外タイムを出せない理由。
 * - `no-splits`：区切りを取っていない。
 * - `load-not-measured`：ロードの長さが取れていない区切りがある（手動の区切りを含む）。ルート無しの実走で、区切りが1つも無い
 *   （ロードを計っていたかが、分からない）。
 * - `other-version`：渡された版が、実走が使った版ではない（ルートを使った実走に版が無い・ルート無しの実走に版がある、を含む）。
 * - `count-mismatch`：計った区間の数と、ルートの区間の数が違う（ロードの取りこぼしか、取りすぎ）。
 */
export type LoadExcludedWhy = 'no-splits' | 'load-not-measured' | 'other-version' | 'count-mismatch';

/**
 * ロード除外タイム：総タイムから、計ったロードの時間を引いた、参考の値（MEAS-DEC-0004）。
 * この値を製品で出すかは、計測の確かめの結果で決まる。出さないと決まったら、この計算は外す（DK-0038）。
 * 全部のロードが取れているときだけ、出す。ルートを使った実走は、使った版（`version`）を渡して、区間の数も合っているときだけ。
 * ルート無しの実走は、`version` に null を渡す。区切りが1つも無ければ、出さない。
 */
export function loadExcludedMs(run: Run, version: RouteVersion | null): Computed<DurationMs, LoadExcludedWhy> {
  const { timing } = run;
  if (timing.kind !== 'splits') return hasNot('no-splits');
  let loads = 0;
  for (const split of timing.splits) {
    if (split.by !== 'load' || split.loadMs === null) return hasNot('load-not-measured');
    loads += split.loadMs;
  }
  if (run.route === null) {
    if (version !== null) return hasNot('other-version');
    if (timing.splits.length === 0) return hasNot('load-not-measured');
  } else {
    if (version === null || run.route.version !== version.id || run.route.route !== version.route) {
      return hasNot('other-version');
    }
    if (timing.splits.length + 1 !== routeSegments(version.stops).length) return hasNot('count-mismatch');
  }
  return has((timing.totalMs - loads) as DurationMs);
}

/**
 * 区間ごとの、いちばん短い実測。その版で完走して、区間を対応させられた実走だけから取る（中断した実走は、入れない）。
 * そういう実走が1つも無ければ、出さない。
 */
export function bestSegments(runs: readonly Run[], version: RouteVersion): Computed<readonly DurationMs[], 'no-run'> {
  let best: DurationMs[] | null = null;
  for (const run of runs) {
    if (run.outcome !== 'finished') continue;
    const matched = matchSegments(run, version);
    if (!matched.has) continue;
    const lengths = matched.value.map(({ ms }) => ms);
    best = best === null ? lengths : best.map((ms, index) => Math.min(ms, lengths[index] as DurationMs) as DurationMs);
  }
  return best === null ? hasNot('no-run') : has(best);
}

/** 区間ベストの合計。同じ版の中だけで出す。 */
export function sumOfBestSegments(runs: readonly Run[], version: RouteVersion): Computed<DurationMs, 'no-run'> {
  const best = bestSegments(runs, version);
  if (!best.has) return best;
  return has(best.value.reduce((sum, ms) => sum + ms, 0) as DurationMs);
}
