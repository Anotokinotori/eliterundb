// スキーマごとの、通す・断るの表（DK-0035〜DK-0037。複数行の文章は DK-0046、鶴観の配置は DK-0045）。
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { floorIdSchema, mapIdSchema, mapPositionSchema, warpPointIdSchema } from './map.ts';
import { ROUTE_LIMITS, routeDraftSchema, routeSchema, routeStopSchema, routeVersionSchema } from './route.ts';
import { RUN_LIMITS, runSchema, runTimingSchema, splitSchema, tsurumiCheckSchema } from './run.ts';
import { jst } from './testing.ts';
import { labelSchema, noteSchema } from './text.ts';
import {
  DAY_MS,
  durationMsSchema,
  epochMsSchema,
  MAX_RUN_DATE,
  MIN_RUN_DATE,
  runDateLast,
  runDateSchema,
  runDateStart,
} from './time.ts';

/** 断られたときの、問題の場所（`.` でつないだもの）の一覧。通ったら null。 */
function failedAt(schema: z.ZodType, value: unknown): string[] | null {
  const result = schema.safeParse(value);
  return result.success ? null : result.error.issues.map((issue) => issue.path.join('.'));
}

function expectPasses(schema: z.ZodType, values: readonly unknown[]): void {
  for (const value of values) expect(failedAt(schema, value), shown(value)).toBeNull();
}

function expectFails(schema: z.ZodType, values: readonly unknown[]): void {
  for (const value of values) expect(failedAt(schema, value), shown(value)).not.toBeNull();
}

function shown(value: unknown): string {
  if (typeof value === 'bigint') return `${value}n`;
  if (typeof value === 'number' || value === undefined) return String(value);
  return JSON.stringify(value);
}

const ID = {
  a: '0f8fad5b-d9cb-469f-a165-70867728950e',
  b: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  c: '16fd2706-8baf-433b-82eb-8c7fada847da',
};
const AT = { map: 'teyvat', floor: null, x: 0, y: 0 };
const CREATED = jst('2026-12-01T12:00:00');

describe('時刻と長さ', () => {
  const first = runDateStart(runDateSchema.parse(MIN_RUN_DATE));
  const last = runDateLast(runDateSchema.parse(MAX_RUN_DATE));

  it('時刻は、扱う幅の中の整数だけ', () => {
    expectPasses(epochMsSchema, [first, last, jst('2026-12-15T21:00:00')]);
    expectFails(epochMsSchema, [first - 1, last + 1, 0, -1, first + 0.5, NaN, Infinity, -Infinity, String(first), null, undefined, BigInt(first)]);
  });

  it('長さは、0 以上で1日より短い整数だけ', () => {
    expectPasses(durationMsSchema, [0, 1, 59_999, DAY_MS - 1]);
    expectFails(durationMsSchema, [-1, DAY_MS, DAY_MS + 1, 0.5, 1.5, -0.5, NaN, Infinity, '0', null, undefined]);
  });

  it('実走の日付は、`YYYY-MM-DD` の、暦にある日付だけ', () => {
    expectPasses(runDateSchema, [MIN_RUN_DATE, MAX_RUN_DATE, '2000-02-29', '2400-02-29', '2026-12-31']);
    expectFails(runDateSchema, [
      '2100-02-29',
      '2026-04-31',
      '2026-00-10',
      '2026-12-00',
      '2026-12-32',
      ' 2026-12-15',
      '2026-12-15 ',
      '2026-12-15\n',
      '2026/12/15',
      '20261215',
      '2026-12-1',
      '+02026-12-15',
      '２０２６-12-15',
      '',
      20261215,
      null,
    ]);
  });
});

describe('短い名前', () => {
  const label = labelSchema(5);

  it('1文字以上・上限ちょうどまでで、前後に空白の無い文字列', () => {
    expectPasses(label, ['a', 'abcde', 'ルート', 'a b', 'a　b', 'abc😀']);
    expectFails(label, ['', 'abcdef', 'あいうえおか', null, undefined, 1]);
  });

  it('長さは、符号位置で数える（絵文字の1つは、1文字）', () => {
    expectPasses(label, ['abcd😀', '😀'.repeat(5), '👨\u200D👩\u200D👧']);
    expectFails(label, ['abcde😀', '😀'.repeat(6), '👨\u200D👩\u200D👧\u200D👦']);
  });

  it('行と段落の区切り・対になっていないサロゲートを断る', () => {
    expectFails(label, ['a\u2028b', 'a\u2029b', 'a\uD800', '\uDC00a', 'a\uD83Db']);
  });

  it('見える文字が1つも無い名前と、見えない書式の文字（絵文字をつなぐ印のほか）を断る', () => {
    expectFails(label, ['\u200B', '\u200D', '\u202Eab', 'a\u200Bb', 'a\u2066b', 'a\uFEFFb', 'a\u00ADb']);
    // 字や記号の仲間に入っているが、何も見えない文字。
    expectFails(label, ['\u3164', 'a\u3164b', '\u115F', '\u1160', '\uFFA0', '\u2800']);
    expectPasses(label, ['a\u200Db', '!', '1', '〜', '🗡']);
  });

  it('切る印・つなぐ印・異体字を選ぶ印・旗の絵文字のタグ文字は、通す。それだけの名前と、旗の外のタグ文字は、断る', () => {
    const wide = labelSchema(10);
    const england = '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}';
    expectPasses(wide, ['a\u200Cb', '\u2764\uFE0F', '1\uFE0F\u20E3', england, `a${england}`, 'e\u0301']);
    expectFails(wide, ['\u200C', '\uFE0F', '\u0301', '\u200D\uFE0F \u0301']);
    expectFails(wide, ['a\u{E0061}', '\u{1F3F4}\u{E0067}', '\u{1F3F4}\u{E007F}', 'a\u{E0001}', 'a\u034Fb', 'a\uFFF9b', 'a\uFFFF', 'a\u{1FFFE}']);
  });

  it('前の文字に付く文字（結合する印・切る印・つなぐ印）で始まる名前を、断る', () => {
    expectFails(label, ['\u0301a', '\u200Da', '\u200Ca', '\uFE0Fa', '\u3099か']);
    expectPasses(label, ['e\u0301', 'か\u3099', 'a\u200Db']);
  });

  it('実行環境がまだ知らない文字だけの名前も、通す（端末とサーバーで、答えが分かれないように）', () => {
    expectPasses(label, ['\u{1FAEA}', '\u{3FFF0}', '\uE000']);
  });

  it('前後の空白と、制御文字を断る', () => {
    expectFails(label, [' ', ' a', 'a ', '　a', 'a　', '﻿a', '\ta', 'a\nb', 'a\r\nb', 'a\u0000b', 'a\u001Fb', 'a\u007Fb', 'a\u0085b']);
  });
});

describe('地図の上の場所', () => {
  it.each([
    ['地図', mapIdSchema],
    ['階', floorIdSchema],
    ['ワープポイント', warpPointIdSchema],
  ] as const)('%s の名前は、英数字と `_`・`-` の、64文字まで', (_, schema) => {
    expectPasses(schema, ['a', 'teyvat', 'A-z_09', 'a'.repeat(64)]);
    expectFails(schema, ['', 'a'.repeat(65), 'tey vat', 'テイワット', 'a.b', 'a/b', 'a\n', null, 1]);
  });

  it('階は、名前か null。座標は、幅の中の数（小数も）', () => {
    expectPasses(mapPositionSchema, [
      AT,
      { ...AT, floor: 'F1' },
      { ...AT, x: 10_000_000, y: -10_000_000 },
      { ...AT, x: 1.25, y: -3.5 },
    ]);
    expectFails(mapPositionSchema, [
      { ...AT, floor: '' },
      { ...AT, floor: undefined },
      { map: 'teyvat', x: 0, y: 0 },
      { ...AT, map: null },
      { ...AT, x: 10_000_001 },
      { ...AT, y: -10_000_001 },
      { ...AT, x: NaN },
      { ...AT, x: Infinity },
      { ...AT, x: '0' },
      { ...AT, y: null },
      { map: 'teyvat', floor: null, x: 0 },
    ]);
  });
});

describe('ルートの点', () => {
  const warp = { kind: 'warp', warp: 'warp-1', at: AT, name: null };
  const enemy = { kind: 'enemyGroup', at: AT, name: null, plannedCount: 3 };
  const via = { kind: 'via', at: AT };
  const name = (length: number) => 'あ'.repeat(length);

  it('3種類の点を通す', () => {
    expectPasses(routeStopSchema, [warp, enemy, via]);
  });

  it('敵群：名前は null か短い名前（上限ちょうどまで）。予定敵数は 0 から上限ちょうどまでの整数', () => {
    expectPasses(routeStopSchema, [
      { ...enemy, name: 'ボス前' },
      { ...enemy, name: name(ROUTE_LIMITS.nameLength) },
      { ...enemy, plannedCount: 0 },
      { ...enemy, plannedCount: ROUTE_LIMITS.plannedCount },
    ]);
    expectFails(routeStopSchema, [
      { ...enemy, name: '' },
      { ...enemy, name: ' ボス前' },
      { ...enemy, name: name(ROUTE_LIMITS.nameLength + 1) },
      { kind: 'enemyGroup', at: AT, plannedCount: 3 },
      { ...enemy, plannedCount: ROUTE_LIMITS.plannedCount + 1 },
      { ...enemy, plannedCount: -1 },
      { ...enemy, plannedCount: 1.5 },
      { ...enemy, plannedCount: '3' },
      { ...enemy, plannedCount: null },
    ]);
  });

  it('ワープ：出すための名前は、null か短い名前', () => {
    expectPasses(routeStopSchema, [warp, { ...warp, name: '出発' }, { ...warp, name: 'あ'.repeat(ROUTE_LIMITS.nameLength) }]);
    expectFails(routeStopSchema, [{ ...warp, name: 'あ'.repeat(ROUTE_LIMITS.nameLength + 1) }, { ...warp, name: ' 出発' }]);
  });

  it('ワープ：ワープポイントの名前と、場所の両方が要る', () => {
    expectFails(routeStopSchema, [
      { kind: 'warp', at: AT, name: null },
      { kind: 'warp', warp: 'warp-1', name: null },
      { kind: 'warp', warp: 'warp-1', at: AT },
      { kind: 'warp', warp: 'warp-1', at: AT, name: '' },
      { ...warp, warp: 'warp 1' },
      { ...warp, warp: null },
    ]);
  });

  it('種類の違う点の項目と、知らない種類を断る', () => {
    expectFails(routeStopSchema, [
      { ...via, name: null },
      { ...via, plannedCount: 0 },
      { ...warp, plannedCount: 0 },
      { ...enemy, warp: 'warp-1' },
      { ...via, kind: 'boss' },
      { at: AT },
      null,
    ]);
  });
});

describe('ルート・版・下書き', () => {
  const stops = [
    { kind: 'warp', warp: 'warp-1', at: AT, name: '出発' },
    { kind: 'enemyGroup', at: AT, name: null, plannedCount: 3 },
    { kind: 'via', at: AT },
  ];
  const many = (count: number) => Array.from({ length: count }, () => ({ kind: 'via', at: AT }));
  const version = { id: ID.a, route: ID.b, parent: null, createdAt: CREATED, stops };
  const route = { id: ID.b, name: 'いつものルート', currentVersion: ID.a, createdAt: CREATED };
  const draft = { id: ID.c, origin: 'own', base: { route: ID.b, version: ID.a }, name: null, createdAt: CREATED, stops };

  it('版：前の版は null か ID。点は 0 個から上限ちょうどまで', () => {
    expectPasses(routeVersionSchema, [
      version,
      { ...version, parent: ID.c },
      { ...version, stops: [] },
      { ...version, stops: many(ROUTE_LIMITS.stops) },
    ]);
    expect(failedAt(routeVersionSchema, { ...version, stops: many(ROUTE_LIMITS.stops + 1) })).toEqual(['stops']);
    expectFails(routeVersionSchema, [
      { id: ID.a, route: ID.b, createdAt: CREATED, stops },
      { ...version, parent: 'x' },
      // 自分を、前の版にしない。
      { ...version, parent: ID.a },
      { ...version, route: null },
      { ...version, createdAt: 0 },
      { ...version, stops: null },
    ]);
  });

  it('ルート：名前は必ず持ち、上限ちょうどまで。今の版を指す', () => {
    expectPasses(routeSchema, [route, { ...route, name: 'あ'.repeat(ROUTE_LIMITS.nameLength) }]);
    expectFails(routeSchema, [
      { ...route, name: null },
      { ...route, name: '' },
      { ...route, name: 'あ'.repeat(ROUTE_LIMITS.nameLength + 1) },
      { ...route, currentVersion: null },
      { id: ID.b, name: 'いつものルート', currentVersion: ID.a },
    ]);
  });

  it('下書き：作り手は本人か AI。もとの版と名前は null を通す。点は上限ちょうどまで', () => {
    expectPasses(routeDraftSchema, [
      draft,
      { ...draft, origin: 'ai' },
      { ...draft, base: null },
      { ...draft, name: '案' },
      { ...draft, stops: [] },
      { ...draft, stops: many(ROUTE_LIMITS.stops) },
    ]);
    expectFails(routeDraftSchema, [
      { ...draft, origin: 'other' },
      { ...draft, origin: null },
      { ...draft, base: { route: ID.b } },
      { ...draft, base: { route: ID.b, version: null } },
      { ...draft, name: '' },
      { ...draft, stops: many(ROUTE_LIMITS.stops + 1) },
      { id: ID.c, origin: 'own', name: null, createdAt: CREATED, stops },
    ]);
  });
});

/** タイムの入力。区切りは `[at, ロードの長さ]`。`'manual'` は手動の区切り。 */
function timing(totalMs: number, ...splits: (readonly [number, number | null | 'manual'])[]) {
  return {
    kind: 'splits',
    totalMs,
    splits: splits.map(([at, load]) => ({
      at,
      by: load === 'manual' ? 'manual' : 'load',
      loadMs: load === 'manual' ? null : load,
    })),
  };
}

describe('区切り', () => {
  it('ロードの長さは、検出の区切りだけが持つ（取れなかったときは null）', () => {
    expectPasses(splitSchema, [
      { at: 0, by: 'load', loadMs: 0 },
      { at: 10, by: 'load', loadMs: null },
      { at: DAY_MS - 1, by: 'load', loadMs: DAY_MS - 1 },
      { at: 10, by: 'manual', loadMs: null },
    ]);
    expect(failedAt(splitSchema, { at: 10, by: 'manual', loadMs: 0 })).toEqual(['loadMs']);
    expectFails(splitSchema, [
      { at: 10, by: 'auto', loadMs: null },
      { at: -1, by: 'load', loadMs: null },
      { at: DAY_MS, by: 'load', loadMs: null },
      { at: 10, by: 'load', loadMs: DAY_MS },
      { at: 10, by: 'load', loadMs: 0.5 },
      { at: 10, by: 'load' },
    ]);
  });
});

describe('タイム', () => {
  it('総タイムだけと、区切りつき（0個も）を通す', () => {
    expectPasses(runTimingSchema, [
      { kind: 'total', totalMs: 1 },
      { kind: 'total', totalMs: DAY_MS - 1 },
      timing(1),
      timing(100_000),
      timing(100_000, [30_000, 4_000], [70_000, 'manual'], [90_000, null]),
    ]);
    expectFails(runTimingSchema, [
      { kind: 'total', totalMs: 100_000, splits: [] },
      { kind: 'splits', totalMs: 100_000 },
      { kind: 'lap', totalMs: 100_000 },
      { kind: 'total', totalMs: DAY_MS },
      { kind: 'total', totalMs: 0 },
      timing(0),
    ]);
  });

  it('区切りは時の順で、始めた時と止めた時のあいだ（両端と、同じ時の2つを断る。どの区間も1ミリ秒以上）', () => {
    expectPasses(runTimingSchema, [timing(100_000, [1, null], [2, null], [50_000, null], [99_999, null])]);
    expect(failedAt(runTimingSchema, timing(100_000, [0, null], [50_000, null]))).toEqual(['splits.0.at']);
    expect(failedAt(runTimingSchema, timing(100_000, [50_000, null], [100_000, null]))).toEqual(['splits.1.at']);
    expect(failedAt(runTimingSchema, timing(100_000, [50_000, null], [50_000, 'manual']))).toEqual(['splits.1.at']);
    expect(failedAt(runTimingSchema, timing(1, [1, null]))).toEqual(['splits.0.at']);
    expect(failedAt(runTimingSchema, timing(100_000, [50_000, null], [49_999, null]))).toEqual(['splits.1.at']);
    expect(failedAt(runTimingSchema, timing(100_000, [10_000, null], [60_000, null], [20_000, null]))).toEqual(['splits.2.at']);
    expect(failedAt(runTimingSchema, timing(100_000, [50_000, null], [100_001, null]))).toEqual(['splits.1.at']);
    expect(failedAt(runTimingSchema, timing(100_000, [100_001, 'manual']))).toEqual(['splits.0.at']);
  });

  it('ロードは、次の区切り（最後は止めた時）までに終わる', () => {
    expectPasses(runTimingSchema, [
      timing(100_000, [30_000, 40_000], [70_000, 30_000]),
      timing(100_000, [30_000, 0], [70_000, 0]),
    ]);
    expect(failedAt(runTimingSchema, timing(100_000, [30_000, 40_001], [70_000, 5_000]))).toEqual(['splits.0.loadMs']);
    expect(failedAt(runTimingSchema, timing(100_000, [30_000, 4_000], [70_000, 30_001]))).toEqual(['splits.1.loadMs']);
    // 次が手動の区切りでも、そこまでに終わる。
    expect(failedAt(runTimingSchema, timing(100_000, [30_000, 40_001], [70_000, 'manual']))).toEqual(['splits.0.loadMs']);
  });

  it('区切りは、上限ちょうどまで', () => {
    const marks = (count: number) => Array.from({ length: count }, (_, index) => [index + 1, null] as const);
    expectPasses(runTimingSchema, [timing(RUN_LIMITS.splits + 1, ...marks(RUN_LIMITS.splits))]);
    expect(failedAt(runTimingSchema, timing(RUN_LIMITS.splits + 2, ...marks(RUN_LIMITS.splits + 1)))).toEqual(['splits']);
  });
});

describe('複数行の文章', () => {
  const note = noteSchema(8);

  it('行の区切り（LF）を通す。長さは、行の区切りも入れて、符号位置で数える', () => {
    expectPasses(note, ['a', 'a\nb', 'a\n\nb', 'あ\nい\nう\nえお', '😀\n😀\n😀\n😀😀', 'a \n b']);
    expectFails(note, ['', 'あ\nい\nう\nえおか', 'a\nb\nc\nd\ne', null, 1]);
  });

  it('前後の行の区切りと、LF のほかの区切り・タブを断る', () => {
    expectFails(note, ['\n', '\na', 'a\n', ' a', 'a ', 'a\r\nb', 'a\rb', 'a\tb', 'a\u2028b', 'a\u2029b', 'a\u0085b', 'a\u000Bb', 'a\u000Cb']);
  });

  it('ほかは、短い名前と同じ決まり（どの入力でも、行の区切りを空白に替えた名前と、同じ答え）', () => {
    const label = labelSchema(8);
    const samples = ['a\u200Bb', '\u202Eab', '\u200D', '\u0301a', 'e\u0301', 'a\u{E0061}', '\u3164', '\uD800', 'a\uFEFFb', '👨\u200D👩\u200D👧', '1\uFE0F\u20E3', ' ', 'ok'];
    for (const text of samples) {
      for (const made of [text, `${text}\nx`, `x\n${text}`, `x\n${text}\nx`]) {
        expect(note.safeParse(made).success, JSON.stringify(made)).toBe(label.safeParse(made.replaceAll('\n', ' ')).success);
      }
    }
    // 行の区切りだけ・空白だけの文章は、何も見えない。
    expectFails(note, ['\n\n', ' \n ', '\u200D\n\u200D']);
    // 行の頭の、前の文字に付く文字は、文章の頭でなければ、通す（名前の中の、空白のあとと同じ）。
    expectPasses(note, ['a\n\u0301b']);
  });
});

describe('鶴観の状態', () => {
  const answers = [true, false, null] as const;

  it.each(answers.flatMap((entered) => answers.map((fullRound) => [entered, fullRound] as const)))(
    '入った：%s・全部回った：%s',
    (entered, fullRound) => {
      const check = { cycle: null, layout: null, entered, fullRound };
      if (fullRound === true && entered !== true) expect(failedAt(tsurumiCheckSchema, check)).toEqual(['fullRound']);
      else expect(failedAt(tsurumiCheckSchema, check)).toBeNull();
    },
  );

  it('周期の呼び方は、null か、上限ちょうどまでの短い名前', () => {
    const check = { cycle: null, layout: null, entered: true, fullRound: true };
    expectPasses(tsurumiCheckSchema, [
      check,
      { ...check, cycle: '1' },
      { ...check, cycle: 'あ'.repeat(RUN_LIMITS.cycleLength) },
    ]);
    expectFails(tsurumiCheckSchema, [
      { ...check, cycle: 'あ'.repeat(RUN_LIMITS.cycleLength + 1) },
      { ...check, cycle: '' },
      { ...check, cycle: ' 1' },
      { ...check, cycle: '1\n2' },
      { ...check, entered: 'yes' },
      { cycle: null, entered: true },
    ]);
  });

  it('配置は、null か、10 地点の種類を並べた 10 文字。呼び方や、入ったかとは、別々に持つ', () => {
    const check = { cycle: null, layout: null, entered: null, fullRound: null };
    expectPasses(tsurumiCheckSchema, [
      { ...check, layout: 'CBCCCBCCCB' },
      { ...check, layout: 'AAAAAAAAAA', cycle: 'C' },
      { ...check, layout: 'ABCABCABCA', entered: false },
    ]);
    expect(failedAt(tsurumiCheckSchema, { ...check, layout: 'CBCCCBCCC' })).toEqual(['layout']);
    expect(failedAt(tsurumiCheckSchema, { ...check, layout: 'C' })).toEqual(['layout']);
    expect(failedAt(tsurumiCheckSchema, { ...check, layout: ['C'] })).toEqual(['layout']);
    expect(failedAt(tsurumiCheckSchema, { cycle: null, entered: null, fullRound: null })).toEqual(['layout']);
  });
});

describe('実走', () => {
  const run = {
    id: ID.a,
    date: '2026-12-15',
    startedAt: jst('2026-12-15T21:00:00'),
    route: { route: ID.b, version: ID.c },
    outcome: 'finished',
    source: 'desktop',
    timing: timing(100_000, [30_000, 4_000], [70_000, 5_000]),
    kills: null,
    tsurumi: { cycle: null, layout: null, entered: null, fullRound: null },
    team: null,
  };

  it('ルートは null か、ルートと版の両方。完走か中断。取り方は4つ', () => {
    expectPasses(runSchema, [
      run,
      { ...run, route: null },
      { ...run, outcome: 'interrupted' },
      { ...run, source: 'manual' },
      { ...run, source: 'video', startedAt: null },
      { ...run, tsurumi: { cycle: '1', layout: 'CBCCCBCCCB', entered: true, fullRound: false } },
    ]);
    expectFails(runSchema, [
      { ...run, route: { route: ID.b } },
      { ...run, route: { route: ID.b, version: null } },
      { ...run, outcome: 'abandoned' },
      { ...run, outcome: null },
      { ...run, source: 'auto' },
      { ...run, source: 'timer' },
      { ...run, source: 'live' },
      { ...run, source: null },
      { ...run, tsurumi: { cycle: null, layout: null, entered: false, fullRound: true } },
    ]);
  });

  it('撃破数は、null か、0 から上限ちょうどまでの整数。鶴観の状態は、必ず持つ（確かめていなければ、中が null）', () => {
    expectPasses(runSchema, [{ ...run, kills: 0 }, { ...run, kills: 402 }, { ...run, kills: RUN_LIMITS.kills }]);
    for (const kills of [-1, 1.5, RUN_LIMITS.kills + 1, '400', undefined]) {
      expect(failedAt(runSchema, { ...run, kills }), String(kills)).toEqual(['kills']);
    }
    expect(failedAt(runSchema, { ...run, tsurumi: null })).toEqual(['tsurumi']);
  });

  it('時刻を持つのは、タイマーで計った実走だけ（動画の取り込みと、手で入れた実走は、持たない）', () => {
    const total = { kind: 'total', totalMs: 100_000 };
    expectPasses(runSchema, [
      run,
      { ...run, source: 'manual' },
      { ...run, source: 'video', startedAt: null },
      { ...run, source: 'entered', startedAt: null, timing: total },
    ]);
    expect(failedAt(runSchema, { ...run, startedAt: null })).toEqual(['startedAt']);
    expect(failedAt(runSchema, { ...run, source: 'manual', startedAt: null })).toEqual(['startedAt']);
    expect(failedAt(runSchema, { ...run, source: 'video' })).toEqual(['startedAt']);
    expect(failedAt(runSchema, { ...run, source: 'entered', timing: total })).toEqual(['startedAt']);
  });

  it('幅の外の時刻は、投げずに断る', () => {
    for (const startedAt of [Number.MAX_SAFE_INTEGER, 9e15, -9e15, 1e300, 8.64e15, -1, 0]) {
      // 問題は、時刻の項目にだけ出る（1つの値に、2つ出ることもある）。
      expect([...new Set(failedAt(runSchema, { ...run, startedAt }))], String(startedAt)).toEqual(['startedAt']);
    }
  });

  it('時刻があれば、日付はその時刻から決まる日付と同じ。時刻が無ければ、日付だけで通す', () => {
    const early = jst('2026-12-15T04:59:59.999');
    const morning = jst('2026-12-15T05:00:00.000');
    expectPasses(runSchema, [
      { ...run, startedAt: early, date: '2026-12-14' },
      { ...run, startedAt: morning, date: '2026-12-15' },
      { ...run, source: 'video', startedAt: null, date: '2026-12-14' },
      { ...run, source: 'video', startedAt: null, date: MIN_RUN_DATE },
    ]);
    expect(failedAt(runSchema, { ...run, startedAt: early, date: '2026-12-15' })).toEqual(['date']);
    expect(failedAt(runSchema, { ...run, startedAt: morning, date: '2026-12-14' })).toEqual(['date']);
    expect(failedAt(runSchema, { ...run, date: '2026-12-16' })).toEqual(['date']);
  });

  it('手で入れた実走は、総タイムだけ（区切りを持たない）', () => {
    const entered = { ...run, source: 'entered', startedAt: null };
    expectPasses(runSchema, [{ ...entered, timing: { kind: 'total', totalMs: 100_000 } }]);
    expect(failedAt(runSchema, entered)).toEqual(['timing']);
    expect(failedAt(runSchema, { ...entered, timing: timing(100_000) })).toEqual(['timing']);
    expectPasses(runSchema, [{ ...run, source: 'manual' }, { ...run, source: 'video', startedAt: null }]);
  });

  it('タイムの決まりは、実走の中でも効く', () => {
    expect(failedAt(runSchema, { ...run, timing: timing(100_000, [70_000, null], [30_000, null]) })).toEqual(['timing.splits.1.at']);
    expect(failedAt(runSchema, { ...run, timing: timing(100_000, [30_000, 40_001], [70_000, null]) })).toEqual([
      'timing.splits.0.loadMs',
    ]);
  });
});
