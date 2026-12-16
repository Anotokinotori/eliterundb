import { API_FEATURES } from '@eliterundb/api-contract';
import { afterEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import type { Bindings } from './api.ts';
import { HALT_WORDS } from './halt.ts';
import { count, NO_ROUTE, resultOf, USAGE_RESULTS, type UsageBindings, type UsageResult, type UsageSink } from './usage.ts';

// 機能ごとに数える（DK-0066）。期待は、決めたことから、ここで別に書き起こす（本体の式を写さない）。

afterEach(() => {
  vi.restoreAllMocks();
});

/** 書かれた点を、ためる数える先。 */
function recorder() {
  const points: unknown[] = [];
  const sink: UsageSink = {
    writeDataPoint(point) {
      points.push(structuredClone(point));
    },
  };
  const env: UsageBindings = { USAGE: sink };
  return { points, env };
}

describe('状態の番号から、結果を決める（resultOf）', () => {
  // 399 まで ok・400 番台 refused・500 番台 failed。
  const TABLE: readonly [number, UsageResult][] = [
    [100, 'ok'],
    [101, 'ok'],
    [200, 'ok'],
    [201, 'ok'],
    [204, 'ok'],
    [301, 'ok'],
    [302, 'ok'],
    [304, 'ok'],
    [398, 'ok'],
    [399, 'ok'],
    [400, 'refused'],
    [401, 'refused'],
    [403, 'refused'],
    [404, 'refused'],
    [413, 'refused'],
    [498, 'refused'],
    [499, 'refused'],
    [500, 'failed'],
    [501, 'failed'],
    [503, 'failed'],
    [598, 'failed'],
    [599, 'failed'],
  ];

  test('境目（399・400・499・500 と、その前後）と、よく使う番号', () => {
    for (const [status, expected] of TABLE) expect(resultOf(status), String(status)).toBe(expected);
  });

  test('100 から 599 までで、結果が変わるのは、400 と 500 の2か所だけ。どれも、決めた種類で、halted にはならない（止めたかは、入口が決める）', () => {
    const changes: number[] = [];
    for (let status = 100; status <= 599; status++) {
      const result = resultOf(status);
      expect(USAGE_RESULTS, String(status)).toContain(result);
      expect(result, String(status)).not.toBe('halted');
      if (status > 100 && result !== resultOf(status - 1)) changes.push(status);
    }
    expect(changes).toStrictEqual([400, 500]);
  });
});

describe('1点を書く（count）', () => {
  test('点の並び：indexes に機能の名前、blobs に結果と状態の番号（文字）、doubles に待った時間。ほかの欄は無い。1回で、ちょうど1点', () => {
    const { points, env } = recorder();
    count(env, 'health', 'ok', 200, 12);
    count(env, NO_ROUTE, 'refused', 404, 0);
    count(env, 'health', 'halted', 503, 0);
    count(env, 'health', 'failed', 500, 1234);
    count(env, 'health', 'refused', 413, 7);
    expect(points).toStrictEqual([
      { indexes: ['health'], blobs: ['ok', '200'], doubles: [12] },
      { indexes: ['_none'], blobs: ['refused', '404'], doubles: [0] },
      { indexes: ['health'], blobs: ['halted', '503'], doubles: [0] },
      { indexes: ['health'], blobs: ['failed', '500'], doubles: [1234] },
      { indexes: ['health'], blobs: ['refused', '413'], doubles: [7] },
    ]);
  });

  test('数える先が無ければ、何もしない（Worker に渡される値が無いときも）。投げない', () => {
    const envs: (UsageBindings | undefined)[] = [undefined, {}, { USAGE: undefined }, { HALT: 'all' } as UsageBindings];
    for (const env of envs) expect(count(env, 'health', 'ok', 200, 0), JSON.stringify(env)).toBeUndefined();
  });

  test('Worker に渡される値からは、数える先（USAGE）だけを読む', () => {
    const read: PropertyKey[] = [];
    const watched = (target: UsageBindings) =>
      new Proxy(target, {
        get(object, key, receiver) {
          read.push(key);
          return Reflect.get(object, key, receiver);
        },
      });
    count(watched({}), 'health', 'ok', 200, 0);
    const { points, env } = recorder();
    count(watched(env), 'health', 'ok', 200, 0);
    expect(new Set(read)).toStrictEqual(new Set(['USAGE']));
    expect(points).toHaveLength(1);
  });

  test('数える先が投げても、投げない（Error でない値も）。記録（console）にも、出さない', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    for (const [i, thrown] of [new Error('x'), new TypeError('x'), 'x', undefined, null, { error: 'x' }].entries()) {
      let calls = 0;
      const env: UsageBindings = {
        USAGE: {
          writeDataPoint() {
            calls++;
            throw thrown;
          },
        },
      };
      expect(() => count(env, 'health', 'ok', 200, 0), String(i)).not.toThrow();
      expect(calls, String(i)).toBe(1);
    }
    // 数える先が、関数でない（壊れている）ときも。
    for (const broken of [null, {}, { writeDataPoint: 'x' }]) {
      expect(() => count({ USAGE: broken } as unknown as UsageBindings, 'health', 'ok', 200, 0), JSON.stringify(broken)).not.toThrow();
    }
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  test('Worker に渡される値の、数える先（USAGE）を読むと投げても、投げない（Error でない値も）。記録（console）にも、出さない', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const [i, thrown] of [new Error('x'), new TypeError('x'), 'x', undefined, null].entries()) {
      let reads = 0;
      const env = Object.defineProperty({}, 'USAGE', {
        get() {
          reads++;
          throw thrown;
        },
      }) as UsageBindings;
      expect(() => count(env, 'health', 'ok', 200, 0), String(i)).not.toThrow();
      expect(reads, String(i)).toBe(1);
    }
    // 何を読んでも投げる値（Proxy）でも。
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error('x');
        },
        has() {
          throw new Error('x');
        },
      },
    ) as UsageBindings;
    expect(() => count(hostile, NO_ROUTE, 'failed', 500, 0)).not.toThrow();
    expect(error).not.toHaveBeenCalled();
  });
});

describe('決めた値', () => {
  test('結果の種類は、ok・refused・halted・failed の4つ', () => {
    expect(USAGE_RESULTS).toStrictEqual(['ok', 'refused', 'halted', 'failed']);
  });

  test('道の無い要求の名前は _none。機能の名前の形（英小文字の語を - でつなぐ）でなく、機能の一覧にも、止める切り替えの名前にも無い', () => {
    expect(NO_ROUTE).toBe('_none');
    expect(NO_ROUTE).not.toMatch(/^[a-z]+(?:-[a-z]+)*$/);
    expect(API_FEATURES).not.toContain(NO_ROUTE);
    expect(HALT_WORDS).not.toContain(NO_ROUTE);
  });

  test('Workers の数える先の型（Analytics Engine）は、数える先の型に収まる。Worker に渡される値の型は、数える先を、無くてもよいものとして持つ', () => {
    expectTypeOf<AnalyticsEngineDataset>().toExtend<UsageSink>();
    expectTypeOf<{ USAGE: AnalyticsEngineDataset }>().toExtend<Bindings>();
    expectTypeOf<Bindings['USAGE']>().toEqualTypeOf<UsageSink | undefined>();
  });
});
