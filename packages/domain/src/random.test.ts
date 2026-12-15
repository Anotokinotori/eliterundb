// でたらめな入力で、計算と確かめの決まりが崩れないことを見る（DK-0035〜DK-0038）。
// 乱数は、種を固定した小さなもの（mulberry32）。落ちたら、種と回の番号で、同じ入力（ID のほか）をもう一度作れる。
// ID は newId で作るので、回ごとに違う。ここで見る決まりは、ID の値によらない。
import { describe, expect, it } from 'vitest';
import { bestSegments, loadExcludedMs, matchSegments, measuredSegments, segmentPaces, sumOfBestSegments } from './compute.ts';
import { newId, type RunId } from './id.ts';
import { plannedTotal, routeSegments, routeVersionSchema, type RouteVersion } from './route.ts';
import { runSchema, type Run } from './run.ts';
import { stops, version } from './testing.ts';
import {
  DAY_MS,
  epochMsSchema,
  MAX_RUN_DATE,
  MIN_RUN_DATE,
  runDateLast,
  runDateOf,
  runDateSchema,
  runDateStart,
  type EpochMs,
} from './time.ts';

const SEED = 0x5eed_2026;
/** 2026-12-15 の、日本時間の21時。 */
const STARTED_AT = Date.parse('2026-12-15T21:00:00+09:00');
const ROUNDS = 1000;

interface Random {
  /** min 以上 max 以下の整数（幅は 2^32 まで）。 */
  int(min: number, max: number): number;
  chance(probability: number): boolean;
  pick<T>(list: readonly T[]): T;
}

function seeded(seed: number): Random {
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

/** 回ごとに、種と回の番号を添えて走らせる。 */
function rounds(seed: number, body: (random: Random, round: string) => void): void {
  const random = seeded(seed);
  for (let index = 0; index < ROUNDS; index++) body(random, `種 ${seed}・${index} 回め`);
}

type Mark = 'W' | '.' | number;

function randomMarks(random: Random, maxLength: number): Mark[] {
  return Array.from({ length: random.int(0, maxLength) }, (): Mark => {
    const roll = random.int(0, 9);
    if (roll < 3) return 'W';
    if (roll < 5) return '.';
    return random.chance(0.15) ? 0 : random.int(1, 999);
  });
}

/** 区切りつきのタイムの入力。区切りは、時の順で、ロードは次の区切りまでに終わる。 */
function randomTiming(random: Random, count = random.int(0, 40)) {
  // 総タイムは、区切りが全部入る長さ（区切りは、始めた時と止めた時のあいだに、重ならずに並ぶ）。
  const drawn = random.chance(0.1) ? random.pick([1, 2, DAY_MS - 1]) : random.int(1, DAY_MS - 1);
  const totalMs = Math.max(drawn, count + 1);
  const ats = new Set<number>();
  while (ats.size < count) ats.add(random.chance(0.05) ? random.pick([1, totalMs - 1]) : random.int(1, totalMs - 1));
  const sorted = [...ats].toSorted((a, b) => a - b);
  const splits = sorted.map((at, index) => {
    const room = (sorted[index + 1] ?? totalMs) - at;
    if (random.chance(0.15)) return { at, by: 'manual' as const, loadMs: null };
    const loadMs = random.chance(0.1) ? null : random.chance(0.2) ? random.pick([0, room]) : random.int(0, room);
    return { at, by: 'load' as const, loadMs };
  });
  return { kind: 'splits' as const, totalMs, splits };
}

/** 実走の入力（外から来た形のまま。確かめは、まだ通していない）。 */
function runInput(timing: object, on: RouteVersion | null) {
  return {
    id: newId<RunId>(),
    date: '2026-12-15',
    startedAt: STARTED_AT,
    route: on === null ? null : { route: on.route, version: on.id },
    outcome: 'finished',
    source: 'desktop',
    timing,
    kills: null,
    tsurumi: { cycle: null, layout: null, entered: null, fullRound: null },
    team: null,
  };
}

/** 区間の数が `count` になる、でたらめな版。先頭は、ワープ（走り出しの場所）か、ほかの点。そのあとは、区間ごとにワープで切る。 */
function versionWithSegments(random: Random, count: number): RouteVersion {
  if (count === 0) return version();
  const marks: Mark[] = [random.chance(0.5) ? 'W' : '.'];
  for (let index = 0; index < count; index++) {
    if (index > 0) marks.push('W');
    marks.push(...randomMarks(random, 4).filter((mark) => mark !== 'W'));
  }
  return version(...marks);
}

describe('でたらめな区切り', () => {
  it('通った値は、入れた値と同じで、JSON にして戻しても同じ', () => {
    rounds(SEED, (random, round) => {
      const input = runInput(randomTiming(random), null);
      const parsed = runSchema.parse(input);
      expect(parsed, round).toStrictEqual(input);
      expect(runSchema.parse(JSON.parse(JSON.stringify(parsed))), round).toStrictEqual(parsed);
    });
  });

  it('計った区間は 1 以上の整数で、足すと必ず総タイムになる', () => {
    rounds(SEED + 1, (random, round) => {
      const run = runSchema.parse(runInput(randomTiming(random), null));
      const lengths = measuredSegments(run.timing);
      if (run.timing.kind !== 'splits' || lengths === null) throw new Error(round);
      expect(lengths.length, round).toBe(run.timing.splits.length + 1);
      for (const ms of lengths) expect(Number.isInteger(ms) && ms >= 1, `${round}：${ms}`).toBe(true);
      expect(lengths.reduce((sum, ms) => sum + ms, 0), round).toBe(run.timing.totalMs);
    });
  });

  it('ロード除外タイムは、出るとき 0 以上で総タイム以下。出るのは、全部のロードが取れているときだけ', () => {
    rounds(SEED + 2, (random, round) => {
      const timing = randomTiming(random);
      const allMeasured = timing.splits.every((split) => split.by === 'load' && split.loadMs !== null);
      const loads = timing.splits.reduce((sum, split) => sum + (split.loadMs ?? 0), 0);
      const fits = versionWithSegments(random, timing.splits.length + 1);
      const misfit = versionWithSegments(random, timing.splits.length + random.pick([0, 2, 3]));
      // ルート無しの実走は、区切りが1つも無ければ、出さない（ロードを計っていたかが、分からない）。
      const cases: [RouteVersion | null, boolean][] = [
        [null, allMeasured && timing.splits.length > 0],
        [fits, allMeasured],
        [misfit, false],
      ];
      for (const [on, shows] of cases) {
        const run = runSchema.parse(runInput(timing, on));
        const result = loadExcludedMs(run, on);
        expect(result.has, round).toBe(shows);
        if (result.has) {
          expect(result.value, round).toBe(timing.totalMs - loads);
          expect(result.value >= 0 && result.value <= timing.totalMs, `${round}：${result.value}`).toBe(true);
        } else if (!allMeasured || on === null) {
          expect(result.why, round).toBe('load-not-measured');
        } else {
          expect(result.why, round).toBe('count-mismatch');
        }
      }
    });
  });

  it('区間を対応させられたら、秒/体は 0 より大きい。区間ベストの合計は、どの完走の総タイムも越えない', () => {
    rounds(SEED + 3, (random, round) => {
      const count = random.int(0, 8);
      const on = versionWithSegments(random, count + 1);
      const runs: Run[] = Array.from({ length: random.int(1, 5) }, () =>
        runSchema.parse({ ...runInput(randomTiming(random, count), on), outcome: random.chance(0.8) ? 'finished' : 'interrupted' }),
      );
      const counted = runs.filter((run) => run.outcome === 'finished' && matchSegments(run, on).has);
      for (const run of runs) {
        const paces = segmentPaces(run, on);
        if (!paces.has) continue;
        for (const pace of paces.value) if (pace.has) expect(pace.value > 0, round).toBe(true);
      }
      const best = bestSegments(runs, on);
      const sum = sumOfBestSegments(runs, on);
      expect(best.has, round).toBe(counted.length > 0);
      if (!best.has || !sum.has) return;
      expect(best.value.length, round).toBe(routeSegments(on.stops).length);
      for (const run of counted) {
        const lengths = measuredSegments(run.timing) ?? [];
        best.value.forEach((ms, index) => expect(ms <= (lengths[index] ?? -1), round).toBe(true));
        expect(sum.value <= run.timing.totalMs, round).toBe(true);
      }
    });
  });

  it('1か所だけ崩すと、断る', () => {
    rounds(SEED + 4, (random, round) => {
      const timing = randomTiming(random, random.int(1, 20));
      const index = random.int(0, timing.splits.length - 1);
      const split = timing.splits[index];
      if (split === undefined) throw new Error(round);
      const next = timing.splits[index + 1]?.at ?? timing.totalMs;
      const previous = timing.splits[index - 1]?.at;
      const changes: ({ at: number } | { loadMs: number })[] = [];
      // 手動の区切りにロードの長さ・次の区切りに重なるロード・前の区切り（最初は、始めた時）と同じ時・止めた時と同じ時と、その後。
      if (split.by === 'manual') changes.push({ loadMs: 0 });
      else if (next - split.at + 1 < DAY_MS) changes.push({ loadMs: next - split.at + 1 });
      changes.push({ at: previous ?? 0 });
      if (index === timing.splits.length - 1) {
        changes.push({ at: timing.totalMs });
        if (timing.totalMs < DAY_MS - 1) changes.push({ at: timing.totalMs + 1 });
      }
      expect(changes.length, round).toBeGreaterThan(0);
      for (const change of changes) {
        const splits = timing.splits.map((item, at) => (at === index ? { ...item, ...change } : item));
        const result = runSchema.safeParse(runInput({ ...timing, splits }, null));
        expect(result.success, `${round}：${index}・${JSON.stringify(change)}`).toBe(false);
      }
    });
  });
});

describe('でたらめな点の列', () => {
  it('区間は、重なりも抜けも無く分け、予定敵数の合計は plannedTotal と同じ', () => {
    rounds(SEED + 5, (random, round) => {
      const list = stops(...randomMarks(random, 60));
      const segments = routeSegments(list);
      const warps = list.filter((stop, index) => stop.kind === 'warp' && index > 0).length;
      expect(segments.length, round).toBe(list.length === 0 ? 0 : warps + 1);
      let next = 0;
      for (const segment of segments) {
        expect(segment.first, round).toBe(next);
        expect(segment.last >= segment.first, round).toBe(true);
        // 区間の中のワープは、区間の始まり（列の先頭の区間は、ワープで始まらなくてもよい）だけ。
        list.slice(segment.first, segment.last + 1).forEach((stop, offset) => {
          if (stop.kind === 'warp') expect(offset, round).toBe(0);
        });
        if (segment.first > 0) expect(list[segment.first]?.kind, round).toBe('warp');
        expect(segment.plannedCount, round).toBe(plannedTotal(list.slice(segment.first, segment.last + 1)));
        next = segment.last + 1;
      }
      expect(next, round).toBe(list.length);
      expect(segments.reduce((sum, segment) => sum + segment.plannedCount, 0), round).toBe(plannedTotal(list));
    });
  });

  it('点の列を持つ版は、書き換えずに通り、JSON にして戻しても同じ', () => {
    rounds(SEED + 6, (random, round) => {
      const input = {
        id: newId(),
        route: newId(),
        parent: random.chance(0.5) ? null : newId(),
        createdAt: runDateStart(runDateSchema.parse('2026-12-15')),
        stops: stops(...randomMarks(random, 30)),
      };
      const parsed = routeVersionSchema.parse(input);
      expect(parsed, round).toStrictEqual(input);
      expect(routeVersionSchema.parse(JSON.parse(JSON.stringify(parsed))), round).toStrictEqual(parsed);
    });
  });
});

describe('でたらめな時刻', () => {
  const firstDay = Date.UTC(2000, 0, 1);
  const days = (Date.UTC(3000, 0, 1) - firstDay) / DAY_MS;
  const first = runDateStart(runDateSchema.parse(MIN_RUN_DATE));
  const last = runDateLast(runDateSchema.parse(MAX_RUN_DATE));
  /** `day` 日めの、実走の日付（暦の計算で、別に出す）。 */
  const dateOf = (day: number) => new Date(firstDay + day * DAY_MS).toISOString().slice(0, 10);

  it('時刻から出した日付・その日の始まり・その日の終わりが、食い違わない', () => {
    rounds(SEED + 7, (random, round) => {
      const day = random.int(0, days - 1);
      const offset = random.chance(0.3) ? random.pick([0, 1, DAY_MS - 2, DAY_MS - 1]) : random.int(0, DAY_MS - 1);
      const at = epochMsSchema.parse(first + day * DAY_MS + offset);
      const date = runDateOf(at);
      expect(date, round).toBe(dateOf(day));
      expect(runDateSchema.safeParse(date).success, round).toBe(true);
      const start = runDateStart(date);
      const end = runDateLast(date);
      expect(start <= at && at <= end, round).toBe(true);
      expect(end - start, round).toBe(DAY_MS - 1);
      expect(at - start, round).toBe(offset);
      for (const edge of [start, end]) {
        expect(epochMsSchema.safeParse(edge).success, round).toBe(true);
        expect(runDateOf(edge), round).toBe(date);
      }
      if (start > first) expect(runDateOf((start - 1) as EpochMs), round).toBe(dateOf(day - 1));
      if (end < last) expect(runDateOf((end + 1) as EpochMs), round).toBe(dateOf(day + 1));
    });
  });

  it('実走の時刻と日付が食い違えば、必ず断る', () => {
    rounds(SEED + 9, (random, round) => {
      const day = random.int(1, days - 2);
      const offset = random.chance(0.3) ? random.pick([0, DAY_MS - 1]) : random.int(0, DAY_MS - 1);
      const run = { ...runInput({ kind: 'total', totalMs: 60_000 }, null), startedAt: first + day * DAY_MS + offset };
      expect(runSchema.safeParse({ ...run, date: dateOf(day) }).success, round).toBe(true);
      for (const other of [day - 1, day + 1]) {
        expect(runSchema.safeParse({ ...run, date: dateOf(other) }).success, `${round}：${dateOf(other)}`).toBe(false);
      }
    });
  });

  it('でたらめな `YYYY-MM-DD` は、暦にある日付だけを通し、通った日付は、その日の始まりから同じ日付に戻る', () => {
    rounds(SEED + 8, (random, round) => {
      const [year, month, day] = [random.int(1990, 3010), random.int(0, 13), random.int(0, 32)];
      const text = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const calendar = new Date(Date.UTC(year, month - 1, day));
      const exists = calendar.getUTCFullYear() === year && calendar.getUTCMonth() === month - 1 && calendar.getUTCDate() === day;
      const inRange = text >= MIN_RUN_DATE && text <= MAX_RUN_DATE;
      const result = runDateSchema.safeParse(text);
      expect(result.success, `${round}：${text}`).toBe(exists && inRange);
      if (result.success) {
        expect(runDateOf(runDateStart(result.data)), round).toBe(text);
        expect(runDateOf(runDateLast(result.data)), round).toBe(text);
      }
    });
  });
});
