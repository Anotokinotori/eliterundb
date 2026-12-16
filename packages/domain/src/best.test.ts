import { describe, expect, it } from 'vitest';
import { RECENT_RUNS, againstBestAtTheTime, comparableRuns, paceReference, personalBest, routeStanding } from './best.ts';
import { newId, type RouteVersionId } from './id.ts';
import { routeVersionSchema, type RouteVersion } from './route.ts';
import type { Run } from './run.ts';
import { jst, run, stops, version, type SplitMark } from './testing.ts';
import { runDateOf } from './time.ts';

// 自己ベストと、実走どうしの比べ方（DK-0050）。
const v1 = version('W', 3, 'W', 4);
// 同じルートの、次の版（区間が、1つ多い）。
const v2 = routeVersionSchema.parse({ ...v1, id: newId<RouteVersionId>(), parent: v1.id, stops: stops('W', 3, 'W', 4, 'W', 5) });
const elsewhere = version('W', 1);

/** その時刻に始めた、タイマーで計った実走。 */
function at(text: string, totalMs: number, on: RouteVersion | null = v1, splits?: readonly SplitMark[], more: Record<string, unknown> = {}): Run {
  const startedAt = jst(text);
  return run(on, totalMs, splits, { startedAt, date: runDateOf(startedAt), ...more });
}
/** 手で入れた実走（日付だけが分かる）。 */
const entered = (date: string, totalMs: number, on: RouteVersion | null = v1): Run => run(on, totalMs, undefined, { source: 'entered', startedAt: null, date });
const made = <T, W extends string>(result: { readonly has: true; readonly value: T } | { readonly has: false; readonly why: W }): T => {
  if (!result.has) throw new Error(result.why);
  return result.value;
};

const day1 = at('2026-12-10T21:00:00', 100_000);
const day2 = at('2026-12-11T21:00:00', 95_000, v2);
const day3 = at('2026-12-12T21:00:00', 97_000);
const stopped = at('2026-12-13T21:00:00', 50_000, v1, undefined, { outcome: 'interrupted' });
const other = at('2026-12-13T22:00:00', 60_000, elsewhere);
const free = at('2026-12-14T21:00:00', 70_000, null);
const all = [day3, other, stopped, day1, free, day2];

describe('比べる範囲', () => {
  it('同じルートの、完走した実走だけ。版は、問わない。古い順', () => {
    expect(comparableRuns(all, v1.route)).toEqual([day1, day2, day3]);
    expect(comparableRuns(all, elsewhere.route)).toEqual([other]);
    expect(comparableRuns([...all].reverse(), v1.route)).toEqual([day1, day2, day3]);
  });

  it('ルート無しの実走は、ルート無しどうし', () => {
    const free2 = at('2026-12-09T21:00:00', 80_000, null);
    expect(comparableRuns([...all, free2], null)).toEqual([free2, free]);
    expect(comparableRuns(all, v1.route)).not.toContain(free);
  });

  it('同じ日は、始めた時刻の順。時刻の分からない実走は、分かる実走のあと', () => {
    const early = at('2026-12-10T05:00:00', 90_000);
    const noon = at('2026-12-10T12:00:00', 91_000);
    const unknown = entered('2026-12-10', 92_000);
    const nextDay = entered('2026-12-11', 93_000);
    for (const order of [[unknown, nextDay, noon, early], [nextDay, early, unknown, noon], [noon, unknown, early, nextDay]]) {
      expect(comparableRuns(order, v1.route)).toEqual([early, noon, unknown, nextDay]);
    }
    // 朝5時より前は、前の日の実走。
    const beforeFive = at('2026-12-11T04:59:00', 94_000);
    expect(comparableRuns([nextDay, beforeFive, unknown, early], v1.route)).toEqual([early, beforeFive, unknown, nextDay]);
  });

  it('時刻まで同じなら、ID の順（渡した順で、答えが変わらない）', () => {
    const a = entered('2026-12-10', 90_000);
    const b = entered('2026-12-10', 91_000);
    const [first, second] = a.id < b.id ? [a, b] : [b, a];
    expect(comparableRuns([a, b], v1.route)).toEqual([first, second]);
    expect(comparableRuns([b, a], v1.route)).toEqual([first, second]);
  });

  it('渡した並びを、書き換えない', () => {
    const given = [day3, day1, day2];
    comparableRuns(given, v1.route);
    expect(given).toEqual([day3, day1, day2]);
  });
});

describe('自己ベスト', () => {
  it('そのルートの、完走した実走の、いちばん速いもの', () => {
    expect(personalBest(all, v1.route)).toEqual({ has: true, value: day2 });
    expect(personalBest(all, elsewhere.route)).toEqual({ has: true, value: other });
    expect(personalBest(all, null)).toEqual({ has: true, value: free });
    // 中断した実走と、ほかのルートの実走は、速くても、入れない。
    expect(made(personalBest(all, v1.route)).timing.totalMs).toBe(95_000);
  });

  it('同じタイムなら、古い方', () => {
    const tie = at('2026-12-13T21:00:00', 95_000);
    expect(personalBest([tie, ...all], v1.route)).toEqual({ has: true, value: day2 });
    const earlierTie = at('2026-12-09T21:00:00', 95_000);
    expect(personalBest([...all, earlierTie], v1.route)).toEqual({ has: true, value: earlierTie });
  });

  it('完走した実走が無ければ、出さない', () => {
    expect(personalBest([], v1.route)).toEqual({ has: false, why: 'no-run' });
    expect(personalBest([stopped], v1.route)).toEqual({ has: false, why: 'no-run' });
    expect(personalBest([other, free], v1.route)).toEqual({ has: false, why: 'no-run' });
  });
});

describe('ルートの、まとめ', () => {
  it('自己ベスト・前回・直近の平均・全部の平均', () => {
    expect(RECENT_RUNS).toBe(5);
    const seven = [100_000, 99_000, 98_000, 97_001, 96_000, 95_000, 96_500].map((ms, index) => at(`2026-12-${String(index + 1).padStart(2, '0')}T21:00:00`, ms));
    const standing = made(routeStanding([...seven].reverse(), v1.route));
    expect(standing.best).toBe(seven[5]);
    expect(standing.last).toBe(seven[6]);
    // 直近の5走：98,000・97,001・96,000・95,000・96,500。丸めない。
    expect(standing.recent).toEqual({ count: 5, averageMs: 96_500.2 });
    expect(standing.all).toEqual({ count: 7, averageMs: 681_501 / 7 });
  });

  it('自己ベストは、直近の走に入っていなくても、全部の完走から選ぶ', () => {
    const eight = [90_000, 99_000, 98_000, 97_000, 96_000, 95_500, 95_000, 96_500].map((ms, index) => at(`2026-12-${String(index + 1).padStart(2, '0')}T21:00:00`, ms));
    const standing = made(routeStanding(eight, v1.route));
    expect(standing.best).toBe(eight[0]);
    expect(standing.last).toBe(eight[7]);
    expect(standing.recent.count).toBe(5);
  });

  it('5走に足りなければ、ある分の平均', () => {
    const standing = made(routeStanding(all, v1.route));
    expect(standing).toEqual({ best: day2, last: day3, recent: { count: 3, averageMs: 292_000 / 3 }, all: { count: 3, averageMs: 292_000 / 3 } });
    expect(made(routeStanding([day1], v1.route))).toEqual({ best: day1, last: day1, recent: { count: 1, averageMs: 100_000 }, all: { count: 1, averageMs: 100_000 } });
  });

  it('完走した実走が無ければ、出さない', () => {
    expect(routeStanding([stopped, other], v1.route)).toEqual({ has: false, why: 'no-run' });
  });
});

describe('当時の自己ベストとの差', () => {
  it('それより前の、いちばん速い実走と比べる。あとの実走は、数えない', () => {
    expect(againstBestAtTheTime(day1, all)).toEqual({ has: true, value: { kind: 'first' } });
    // 更新：95,000 − 100,000。
    expect(againstBestAtTheTime(day2, all)).toEqual({ has: true, value: { kind: 'compared', best: day1, differenceMs: -5_000 } });
    expect(againstBestAtTheTime(day3, all)).toEqual({ has: true, value: { kind: 'compared', best: day2, differenceMs: 2_000 } });
    const same = at('2026-12-13T21:00:00', 95_000);
    expect(againstBestAtTheTime(same, all)).toEqual({ has: true, value: { kind: 'compared', best: day2, differenceMs: 0 } });
    // 当時の自己ベストが、同じタイムで2つあれば、古い方。
    const tied = at('2026-12-11T22:00:00', 95_000);
    for (const list of [[tied, ...all], [...all, tied]]) {
      const against = made(againstBestAtTheTime(day3, list));
      expect(against.kind === 'compared' && against.best).toBe(day2);
    }
  });

  it('その実走が、渡した並びに入っていても、いなくても、同じ答え', () => {
    const others = all.filter((one) => one !== day3);
    expect(againstBestAtTheTime(day3, others)).toEqual(againstBestAtTheTime(day3, all));
    expect(againstBestAtTheTime(day1, [day1])).toEqual({ has: true, value: { kind: 'first' } });
  });

  it('ほかのルートの実走・中断した実走とは、比べない。中断した実走は、比べる側にもならない', () => {
    const early = at('2026-12-01T21:00:00', 40_000, elsewhere);
    const earlyStopped = at('2026-12-02T21:00:00', 30_000, v1, undefined, { outcome: 'interrupted' });
    expect(againstBestAtTheTime(day1, [early, earlyStopped, ...all])).toEqual({ has: true, value: { kind: 'first' } });
    expect(againstBestAtTheTime(stopped, all)).toEqual({ has: false, why: 'not-finished' });
    expect(againstBestAtTheTime(free, all)).toEqual({ has: true, value: { kind: 'first' } });
  });

  it('同じ日は、始めた時刻が、両方分かるときだけ、前後を決める', () => {
    const morning = at('2026-12-20T08:00:00', 90_000);
    const night = at('2026-12-20T22:00:00', 91_000);
    const unknown = entered('2026-12-20', 80_000);
    expect(againstBestAtTheTime(night, [morning, night, unknown])).toEqual({ has: true, value: { kind: 'compared', best: morning, differenceMs: 1_000 } });
    expect(againstBestAtTheTime(morning, [morning, night, unknown])).toEqual({ has: true, value: { kind: 'first' } });
    // 時刻の分からない実走は、同じ日の実走の、前にも、あとにも、数えない。
    expect(againstBestAtTheTime(unknown, [morning, night, unknown])).toEqual({ has: true, value: { kind: 'first' } });
    // 次の日の実走からは、前の日の実走は、どれも、前。
    const nextDay = entered('2026-12-21', 85_000);
    expect(againstBestAtTheTime(nextDay, [morning, night, unknown, nextDay])).toEqual({ has: true, value: { kind: 'compared', best: unknown, differenceMs: 5_000 } });
  });
});

describe('計測中の目安', () => {
  const slow = at('2026-12-10T21:00:00', 100_000, v1, [[40_000, 2_000]]);
  const fast = at('2026-12-11T21:00:00', 90_000, v1, [[35_000, 2_000]]);
  const noSplits = at('2026-12-12T21:00:00', 80_000, v1);
  const newer = at('2026-12-13T21:00:00', 70_000, v2, [[30_000, 1_000], [50_000, 1_000]]);
  const tooMany = at('2026-12-14T21:00:00', 60_000, v1, [[20_000, 1_000], [40_000, 1_000]]);
  const runs = [slow, fast, noSplits, newer, tooMany];

  const segments = (guide: Run, ...at: number[]): unknown => ({ has: true, value: { run: guide, at } });

  it('目安は、自己ベストの実走。その版で走ったものなら、区間ごとの目安も、その実走', () => {
    const onV1 = { has: true, value: { run: fast, segments: segments(fast, 35_000, 90_000) } };
    expect(paceReference([slow, fast], v1)).toEqual(onV1);
    expect(paceReference([fast, slow], v1)).toEqual(onV1);
    expect(paceReference([slow, fast, newer], v2)).toEqual({ has: true, value: { run: newer, segments: segments(newer, 30_000, 50_000, 70_000) } });
  });

  it('自己ベストが、ほかの版の実走なら、区間ごとの目安は、その版の、いちばん速い完走（総タイムの目安は、自己ベストのまま）', () => {
    // 自己ベストは、次の版の実走（70 秒）。前の版で計るときの、区間の目安は、前の版でいちばん速い実走（90 秒）。
    expect(paceReference([slow, fast, newer], v1)).toEqual({ has: true, value: { run: newer, segments: segments(fast, 35_000, 90_000) } });
    expect(paceReference([newer, fast, slow], v1)).toEqual({ has: true, value: { run: newer, segments: segments(fast, 35_000, 90_000) } });
    // 逆向き：自己ベストは、前の版の実走（60 秒）。次の版で計るときの、区間の目安は、次の版の実走。
    expect(paceReference(runs, v2)).toEqual({ has: true, value: { run: tooMany, segments: segments(newer, 30_000, 50_000, 70_000) } });
    // その版の、同じタイムの実走は、古い方。
    const sameAsFast = at('2026-12-10T22:00:00', 90_000, v1, [[36_000, 2_000]]);
    expect(made(paceReference([sameAsFast, fast, newer], v1)).segments).toEqual(segments(sameAsFast, 36_000, 90_000));
    const laterSame = at('2026-12-11T22:00:00', 90_000, v1, [[36_000, 2_000]]);
    expect(made(paceReference([laterSame, fast, newer], v1)).segments).toEqual(segments(fast, 35_000, 90_000));
    // その版の、途中でやめた実走は、目安にならない。
    const stoppedFaster = at('2026-12-12T22:00:00', 50_000, v1, [[20_000, 1_000]], { outcome: 'interrupted' });
    expect(made(paceReference([slow, fast, newer, stoppedFaster], v1)).segments).toEqual(segments(fast, 35_000, 90_000));
  });

  it('区間の目安にする実走の区間を、その版に対応させられないなら、区間ごとの目安は出さない（もっと遅い実走へは、替えない）', () => {
    // 自己ベストは、ほかの版の実走で、その版には、完走が無い。
    expect(paceReference([newer], v1)).toEqual({ has: true, value: { run: newer, segments: { has: false, why: 'other-version' } } });
    const stoppedOnV1 = at('2026-12-12T22:00:00', 50_000, v1, [[20_000, 1_000]], { outcome: 'interrupted' });
    expect(paceReference([newer, stoppedOnV1], v1)).toEqual({ has: true, value: { run: newer, segments: { has: false, why: 'other-version' } } });
    // 自己ベストは、その版の実走で、区切りを取っていない・区間の数が合わない（これまでどおり、出さない）。
    expect(paceReference([slow, fast, noSplits], v1)).toEqual({ has: true, value: { run: noSplits, segments: { has: false, why: 'no-splits' } } });
    expect(paceReference([slow, fast, tooMany], v1)).toEqual({ has: true, value: { run: tooMany, segments: { has: false, why: 'count-mismatch' } } });
    // 自己ベストは、ほかの版の実走で、その版の、いちばん速い完走が、区切りを取っていない・区間の数が合わない。
    expect(paceReference([slow, fast, noSplits, newer], v1)).toEqual({ has: true, value: { run: newer, segments: { has: false, why: 'no-splits' } } });
    const fastest2 = at('2026-12-15T21:00:00', 55_000, v2, [[25_000, 1_000], [40_000, 1_000]]);
    expect(paceReference([slow, fast, tooMany, fastest2], v1)).toEqual({ has: true, value: { run: fastest2, segments: { has: false, why: 'count-mismatch' } } });
  });

  it('自己ベストと、計測する版のいちばん速い完走が、同じタイムでも、総タイムの目安は、自己ベストの実走（古い方）', () => {
    const onV2 = [[30_000, 1_000], [60_000, 1_000]] as const;
    // 自己ベストは、次の版の、古い実走（90 秒）。前の版のいちばん速い完走（`fast`）も 90 秒で、あとから走った。
    const olderElsewhere = at('2026-12-09T21:00:00', 90_000, v2, onV2);
    for (const list of [[slow, fast, olderElsewhere], [olderElsewhere, fast, slow]]) {
      const pace = made(paceReference(list, v1));
      expect(pace.run).toBe(olderElsewhere);
      expect(pace.run).toBe(made(personalBest(list, v1.route)));
      // 区間ごとの差は、自己ベストとの差ではない（目安は、別の実走）。
      expect(pace.segments).toEqual(segments(fast, 35_000, 90_000));
    }
    // 逆：計測する版の実走の方が古ければ、それが自己ベストで、区間の目安も、同じ実走。
    const newerElsewhere = at('2026-12-12T21:00:00', 90_000, v2, onV2);
    const pace = made(paceReference([newerElsewhere, slow, fast], v1));
    expect(pace.run).toBe(fast);
    expect(pace.segments).toEqual(segments(fast, 35_000, 90_000));
  });

  it('総タイムの目安の実走は、いつも、自己ベストと同じ実走', () => {
    for (const on of [v1, v2]) expect(made(paceReference(runs, on)).run).toBe(made(personalBest(runs, on.route)));
    // 同じタイムなら、古い方。
    const tie = at('2026-12-15T21:00:00', 60_000, v1, [[21_000, 1_000]]);
    expect(made(paceReference([tie, ...runs], v1)).run).toBe(tooMany);
    const earlierTie = at('2026-12-09T21:00:00', 60_000, v1, [[21_000, 1_000]]);
    expect(made(paceReference([...runs, earlierTie], v1))).toEqual({ run: earlierTie, segments: segments(earlierTie, 21_000, 60_000) });
  });

  it('完走した実走が無ければ、出さない', () => {
    const stoppedWithSplits = at('2026-12-16T21:00:00', 50_000, v1, [[20_000, 1_000]], { outcome: 'interrupted' });
    expect(paceReference([stoppedWithSplits], v1)).toEqual({ has: false, why: 'no-run' });
    expect(paceReference([], v1)).toEqual({ has: false, why: 'no-run' });
    expect(paceReference(runs, elsewhere)).toEqual({ has: false, why: 'no-run' });
  });
});
