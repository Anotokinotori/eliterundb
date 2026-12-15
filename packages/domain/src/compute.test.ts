import { describe, expect, it } from 'vitest';
import { bestSegments, loadExcludedMs, matchSegments, measuredSegments, secondsPerEnemy, segmentPaces, sumOfBestSegments } from './compute.ts';
import { runTimeBasis } from './run.ts';
import { run, version } from './testing.ts';

// 3区間のルート：予定敵数 5・0・4。
const route = version('W', 3, 2, 'W', '.', 'W', 4);

describe('計った区間', () => {
  it('区切りの差で出し、足すと総タイムになる', () => {
    const timing = run(route, 100_000, [[30_000, 4_000], [70_001, 5_000]]).timing;
    const lengths = measuredSegments(timing);
    expect(lengths).toEqual([30_000, 40_001, 29_999]);
    expect(lengths?.reduce((sum, ms) => sum + ms, 0)).toBe(100_000);
  });

  it('区切りが無ければ、総タイムが1つの区間。区切りを取っていなければ null', () => {
    expect(measuredSegments(run(null, 90_000, []).timing)).toEqual([90_000]);
    expect(measuredSegments(run(null, 90_000).timing)).toBeNull();
  });
});

describe('区間の対応と、秒/体', () => {
  it('数が合えば順番で対応させ、ロードの時間を含む実測を予定敵数で割る', () => {
    const paces = segmentPaces(run(route, 100_000, [[30_000, 4_000], [70_000, 5_000]]), route);
    expect(paces).toEqual({
      has: true,
      value: [{ has: true, value: 6 }, { has: false, why: 'planned-zero' }, { has: true, value: 7.5 }],
    });
  });

  it('手動の区切りも、区切りとして数える', () => {
    expect(matchSegments(run(route, 100_000, [[30_000, 'manual'], [70_000, 5_000]]), route).has).toBe(true);
  });

  it('数が合わない・区切りが無い・ルートが無い・別の版なら、どの区間の値も出さない', () => {
    expect(segmentPaces(run(route, 100_000, [[30_000, 4_000]]), route)).toEqual({ has: false, why: 'count-mismatch' });
    expect(segmentPaces(run(route, 100_000), route)).toEqual({ has: false, why: 'no-splits' });
    expect(segmentPaces(run(null, 100_000, [[30_000, 4_000]]), route)).toEqual({ has: false, why: 'no-route' });
    const other = version('W', 3, 2, 'W', '.', 'W', 4);
    expect(segmentPaces(run(other, 100_000, [[30_000, 4_000], [70_000, 5_000]]), route)).toEqual({ has: false, why: 'other-version' });
    expect(segmentPaces(run({ ...other, id: route.id }, 100_000, [[30_000, 4_000], [70_000, 5_000]]), route)).toEqual({
      has: false,
      why: 'other-version',
    });
  });

  it('予定敵数が0なら、0でも無限でもなく、出さない', () => {
    expect(secondsPerEnemy(run(null, 1_000).timing.totalMs, 0)).toEqual({ has: false, why: 'planned-zero' });
  });
});

describe('ロード除外タイム', () => {
  it('全部のロードが取れていて、区間の数が合うときだけ、総タイムからロードを引く', () => {
    expect(loadExcludedMs(run(route, 100_000, [[30_000, 4_000], [70_000, 5_500]]), route)).toEqual({ has: true, value: 90_500 });
  });

  it('取れなかったロードや、手動の区切りがあれば、出さない（0にしない）', () => {
    expect(loadExcludedMs(run(route, 100_000, [[30_000, 4_000], [70_000, null]]), route)).toEqual({ has: false, why: 'load-not-measured' });
    expect(loadExcludedMs(run(route, 100_000, [[30_000, 4_000], [70_000, 'manual']]), route)).toEqual({ has: false, why: 'load-not-measured' });
  });

  it('区切りを取っていない・区間の数が合わない・使った版が渡されていないなら、出さない', () => {
    expect(loadExcludedMs(run(route, 100_000), route)).toEqual({ has: false, why: 'no-splits' });
    expect(loadExcludedMs(run(route, 100_000, [[30_000, 4_000]]), route)).toEqual({ has: false, why: 'count-mismatch' });
    expect(loadExcludedMs(run(route, 100_000, [[30_000, 4_000], [70_000, 5_000]]), null)).toEqual({ has: false, why: 'other-version' });
    expect(loadExcludedMs(run(route, 100_000, [[30_000, 4_000], [70_000, 5_000]]), version('W', 1, 'W', 'W'))).toEqual({
      has: false,
      why: 'other-version',
    });
  });

  it('版は、ルートの ID も合っていなければ、使った版として扱わない', () => {
    const other = version('W', 3, 2, 'W', '.', 'W', 4);
    expect(loadExcludedMs(run({ ...other, id: route.id }, 100_000, [[30_000, 4_000], [70_000, 5_000]]), route)).toEqual({
      has: false,
      why: 'other-version',
    });
  });

  it('ルート無しの実走は、ロードが全部取れていれば出す。区切りが1つも無ければ、ロードを計っていたかが分からないので、出さない', () => {
    expect(loadExcludedMs(run(null, 100_000, [[30_000, 4_000]]), null)).toEqual({ has: true, value: 96_000 });
    expect(loadExcludedMs(run(null, 100_000, []), null)).toEqual({ has: false, why: 'load-not-measured' });
    expect(loadExcludedMs(run(null, 100_000, [[30_000, 4_000]]), route)).toEqual({ has: false, why: 'other-version' });
  });

  it('区間が1つのルートは、区切りが無くても出す（ロードの無いルート）', () => {
    const single = version('W', 3, 2);
    expect(loadExcludedMs(run(single, 100_000, []), single)).toEqual({ has: true, value: 100_000 });
  });
});

describe('区間ベストの合計', () => {
  const runs = [
    run(route, 100_000, [[30_000, 4_000], [70_000, 5_000]]),
    run(route, 98_000, [[33_000, 4_000], [66_000, 5_000]]),
    // 中断・数の合わない実走・総タイムだけの実走・別の版の実走は、入れない。
    run(route, 9_000, [[1_000, 500], [2_000, 500]], { outcome: 'interrupted' }),
    run(route, 50_000, [[10_000, 4_000]]),
    run(route, 40_000),
    run(version('W', 3, 2, 'W', '.', 'W', 4), 30_000, [[1_000, 500], [2_000, 500]]),
  ];

  it('同じ版で完走して、区間を対応させられた実走だけから、区間ごとのいちばん短い実測を取る', () => {
    expect(bestSegments(runs, route)).toEqual({ has: true, value: [30_000, 33_000, 30_000] });
    expect(sumOfBestSegments(runs, route)).toEqual({ has: true, value: 93_000 });
  });

  it('そういう実走が無ければ、出さない', () => {
    expect(sumOfBestSegments(runs.slice(2), route)).toEqual({ has: false, why: 'no-run' });
    expect(sumOfBestSegments([], route)).toEqual({ has: false, why: 'no-run' });
  });
});

describe('タイムの出どころ', () => {
  it('計って取れたものは実測、手で入れたものは登録', () => {
    expect(runTimeBasis(run(null, 1_000))).toBe('measured');
    expect(runTimeBasis(run(null, 1_000, undefined, { source: 'manual' }))).toBe('measured');
    expect(runTimeBasis(run(null, 1_000, undefined, { source: 'video', startedAt: null }))).toBe('measured');
    expect(runTimeBasis(run(null, 1_000, undefined, { source: 'entered', startedAt: null }))).toBe('registered');
  });
});
