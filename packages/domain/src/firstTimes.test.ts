import { describe, expect, it } from 'vitest';
import {
  NO_FIRST_TIMES,
  RUN_FINISHED_MARK,
  RUN_SAVED_MARK,
  firstTimesSchema,
  hasMark,
  mergeFirstTimes,
  onceMarkSchema,
  withMark,
  type FirstTimes,
} from './firstTimes.ts';

// 初めて済ませたことの印（DK-0063）。

const fits = (value: unknown): boolean => firstTimesSchema.safeParse(value).success;
const times = (...marks: string[]): FirstTimes => firstTimesSchema.parse({ marks });

/** 合わせた値（合わせられないことは無いので、無ければ、試験の誤り）。 */
function merged(a: FirstTimes, b: FirstTimes): FirstTimes {
  const result = mergeFirstTimes(a, b);
  if (!result.has) throw new Error('合わせられなかった');
  return result.value;
}

describe('印の名前', () => {
  it('英小文字で始まり、英小文字と数字を、. か - でつなぐ', () => {
    for (const mark of ['a', 'z', 'run.saved', 'a1', 'a0b9', 'a-b', 'a.b-c.d', 'a.1', 'a-0', 'route.edit.first', 'x9.y8-z7']) {
      expect(onceMarkSchema.safeParse(mark).success, mark).toBe(true);
    }
    const refused = [
      '',
      'A',
      'Run.saved',
      'run.Saved',
      'aB',
      'runSaved',
      'a.bC',
      'a-b1C',
      '1a',
      '9',
      '.a',
      '-a',
      'a.',
      'a-',
      'a..b',
      'a.-b',
      'a--b',
      'a_b',
      'a b',
      ' a',
      'a ',
      'a\n',
      'a/b',
      'a:b',
      'é',
      'ａ',
      'あ',
    ];
    for (const mark of refused) expect(onceMarkSchema.safeParse(mark).success, JSON.stringify(mark)).toBe(false);
    for (const mark of [1, null, undefined, ['a'], { mark: 'a' }, true]) expect(onceMarkSchema.safeParse(mark).success, JSON.stringify(mark)).toBe(false);
  });

  it('64 字まで（書き方に合っていても、65 字は、断る）', () => {
    const long = (length: number): string => `a.${'b'.repeat(length - 2)}`;
    expect(long(64)).toHaveLength(64);
    expect(onceMarkSchema.safeParse(long(64)).success).toBe(true);
    expect(onceMarkSchema.safeParse('a'.repeat(64)).success).toBe(true);
    expect(onceMarkSchema.safeParse(long(65)).success).toBe(false);
    expect(onceMarkSchema.safeParse('a'.repeat(65)).success).toBe(false);
    expect(onceMarkSchema.safeParse('a'.repeat(1000)).success).toBe(false);
  });

  it('実走を残した印・完走した実走を残した印は、書き方に合う。保存とサーバーに残る名前なので、変えない', () => {
    expect(onceMarkSchema.safeParse(RUN_SAVED_MARK).success).toBe(true);
    expect(RUN_SAVED_MARK).toBe('run.saved');
    expect(onceMarkSchema.safeParse(RUN_FINISHED_MARK).success).toBe(true);
    expect(RUN_FINISHED_MARK).toBe('run.finished');
  });
});

describe('印の集まりの形', () => {
  it('印の並びだけを持つ。並びは、文字の順（文字の符号の順）', () => {
    for (const marks of [[], ['a'], ['a', 'b'], ['a', 'a-b', 'a.b', 'a0', 'b'], ['run.saved', 'tour.done']]) {
      expect(fits({ marks }), JSON.stringify(marks)).toBe(true);
    }
    // 符号の順で、- は . より前、数字は英字より前。
    for (const marks of [
      ['b', 'a'],
      ['a.b', 'a-b'],
      ['b', 'a0'],
      ['tour.done', 'run.saved'],
      ['a', 'c', 'b'],
    ]) {
      expect(fits({ marks }), JSON.stringify(marks)).toBe(false);
    }
  });

  it('同じ印を、2つ持たない', () => {
    expect(fits({ marks: ['a', 'a'] })).toBe(false);
    expect(fits({ marks: ['a', 'b', 'b'] })).toBe(false);
    expect(fits({ marks: ['run.saved', 'run.saved'] })).toBe(false);
  });

  it('知らない欄・欄が無い・並びでない・書き方に合わない印は、断る', () => {
    for (const value of [
      {},
      { marks: ['a'], extra: 1 },
      { marks: [], at: 0 },
      { marks: 'a' },
      { marks: null },
      { marks: { 0: 'a' } },
      { marks: ['a', ''] },
      { marks: ['A'] },
      { marks: [1] },
      null,
      [],
      'a',
    ]) {
      expect(fits(value), JSON.stringify(value)).toBe(false);
    }
  });

  it('まだ何も済ませていない値は、空の並び。形に合う', () => {
    expect(NO_FIRST_TIMES).toEqual({ marks: [] });
    expect(fits(NO_FIRST_TIMES)).toBe(true);
  });
});

describe('印を見る・足す', () => {
  it('hasMark：付いている印だけ、真。値が無ければ、偽。名前の頭が同じだけの印は、別', () => {
    const value = times('a.b', 'run.saved');
    expect(hasMark(value, 'run.saved')).toBe(true);
    expect(hasMark(value, 'a.b')).toBe(true);
    expect(hasMark(value, 'run')).toBe(false);
    expect(hasMark(value, 'run.saved.more')).toBe(false);
    expect(hasMark(value, 'a')).toBe(false);
    expect(hasMark(undefined, 'run.saved')).toBe(false);
    expect(hasMark(NO_FIRST_TIMES, 'run.saved')).toBe(false);
  });

  it('withMark：もう付いていれば、渡した値を、そのまま返す（同じもの）', () => {
    const value = times('a', 'b');
    expect(withMark(value, 'a')).toBe(value);
    expect(withMark(value, 'b')).toBe(value);
  });

  it('withMark：無い印は、文字の順の所に入る。渡した値は、変えない', () => {
    const value = times('b', 'd');
    expect(withMark(value, 'a')).toEqual({ marks: ['a', 'b', 'd'] });
    expect(withMark(value, 'c')).toEqual({ marks: ['b', 'c', 'd'] });
    expect(withMark(value, 'e')).toEqual({ marks: ['b', 'd', 'e'] });
    expect(withMark(value, 'b-x')).toEqual({ marks: ['b', 'b-x', 'd'] });
    expect(value).toEqual({ marks: ['b', 'd'] });
    for (const mark of ['a', 'c', 'e', 'b-x', 'b.x', 'b0']) expect(fits(withMark(value, mark)), mark).toBe(true);
  });

  it('withMark：いくつかを、1度に足せる。全部が、もう付いているときだけ、渡した値を、そのまま返す', () => {
    const value = times('b', 'd');
    expect(withMark(value, 'e', 'a')).toEqual({ marks: ['a', 'b', 'd', 'e'] });
    expect(withMark(value, 'b', 'c')).toEqual({ marks: ['b', 'c', 'd'] });
    expect(withMark(value, 'c', 'c')).toEqual({ marks: ['b', 'c', 'd'] });
    expect(withMark(value, 'd', 'b')).toBe(value);
    expect(withMark(value)).toBe(value);
    expect(withMark(undefined, 'b', 'a')).toEqual({ marks: ['a', 'b'] });
    expect(fits(withMark(value, 'e', 'a', 'c'))).toBe(true);
    expect(value).toEqual({ marks: ['b', 'd'] });
  });

  it('withMark・mergeFirstTimes：凍らせていない値を渡しても、渡した値は、変えない', () => {
    const loose: FirstTimes = { marks: ['b', 'd'] };
    const other: FirstTimes = { marks: ['a'] };
    expect(Object.isFrozen(loose.marks)).toBe(false);
    expect(withMark(loose, 'a')).toEqual({ marks: ['a', 'b', 'd'] });
    expect(withMark(loose, 'e', 'c')).toEqual({ marks: ['b', 'c', 'd', 'e'] });
    expect(merged(loose, other)).toEqual({ marks: ['a', 'b', 'd'] });
    expect(merged(other, loose)).toEqual({ marks: ['a', 'b', 'd'] });
    expect(loose).toEqual({ marks: ['b', 'd'] });
    expect(other).toEqual({ marks: ['a'] });
  });

  it('withMark：値が無い（undefined）・空なら、その印だけ。まだ何も済ませていない値は、変えない', () => {
    expect(withMark(undefined, RUN_SAVED_MARK)).toEqual({ marks: [RUN_SAVED_MARK] });
    expect(withMark(NO_FIRST_TIMES, 'a')).toEqual({ marks: ['a'] });
    expect(withMark(NO_FIRST_TIMES, 'a')).not.toBe(NO_FIRST_TIMES);
    expect(NO_FIRST_TIMES).toEqual({ marks: [] });
    // 共有の空の値は、凍らせてある（呼んだ側が、書き換えようとしたら、投げる）。
    expect(Object.isFrozen(NO_FIRST_TIMES)).toBe(true);
    expect(Object.isFrozen(NO_FIRST_TIMES.marks)).toBe(true);
    expect(() => (NO_FIRST_TIMES.marks as string[]).push('a')).toThrow(TypeError);
    expect(hasMark(withMark(undefined, 'a'), 'a')).toBe(true);
  });
});

/** 種を決めた、小さな乱数（mulberry32）。 */
function seeded(seed: number): { int: (min: number, max: number) => number; chance: (probability: number) => boolean } {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  return { int: (min, max) => min + Math.floor(next() * (max - min + 1)), chance: (probability) => next() < probability };
}

// でたらめな印の集まりを作る、印の名前（重なりやすいように、少なくしてある。符号の順が、近い名前を混ぜる）。
const POOL = ['a', 'a-b', 'a.b', 'a0', 'b', 'run.saved', 'run-saved', 'tour.done', 'z9', 'x.y-z'];
const SEED = 0x5eed_2026;
const ROUNDS = 500;

function randomTimes(random: ReturnType<typeof seeded>): FirstTimes {
  // 印を、でたらめな順で、足す（足す順によらず、同じ形になる）。
  let value: FirstTimes | undefined;
  for (let count = random.int(0, 6); count > 0; count--) value = withMark(value, POOL[random.int(0, POOL.length - 1)] as string);
  return value ?? (random.chance(0.5) ? NO_FIRST_TIMES : times());
}

describe('2つの端末の印を合わせる（mergeFirstTimes）', () => {
  it('両方の印を、文字の順で、重ならずに持つ。合わせられないことは、無い', () => {
    expect(mergeFirstTimes(times('a', 'c'), times('b', 'c'))).toEqual({ has: true, value: { marks: ['a', 'b', 'c'] } });
    expect(merged(NO_FIRST_TIMES, NO_FIRST_TIMES)).toEqual({ marks: [] });
    expect(merged(times('a'), NO_FIRST_TIMES)).toEqual({ marks: ['a'] });
    expect(merged(NO_FIRST_TIMES, times('a'))).toEqual({ marks: ['a'] });
    expect(merged(times('a.b'), times('a-b'))).toEqual({ marks: ['a-b', 'a.b'] });
  });

  it('渡した値は、変えない', () => {
    const a = times('a', 'c');
    const b = times('b');
    merged(a, b);
    expect(a).toEqual({ marks: ['a', 'c'] });
    expect(b).toEqual({ marks: ['b'] });
    expect(NO_FIRST_TIMES).toEqual({ marks: [] });
  });

  it('でたらめな値でも、どちらが先でも同じ・3つを、どの順で合わせても同じ・自分と合わせても同じ。結果は、形の確かめを通り、両方の印を、ちょうど持つ', () => {
    const random = seeded(SEED);
    let overlapped = 0;
    for (let round = 0; round < ROUNDS; round++) {
      const label = `種 ${SEED}・${round} 回め`;
      const [a, b, c] = [randomTimes(random), randomTimes(random), randomTimes(random)];
      for (const value of [a, b, c]) expect(fits(value), label).toBe(true);
      const ab = merged(a, b);
      expect(fits(ab), label).toBe(true);
      expect(ab, label).toEqual(merged(b, a));
      expect(merged(ab, c), label).toEqual(merged(a, merged(b, c)));
      expect(merged(ab, c), label).toEqual(merged(merged(c, a), b));
      expect(merged(a, a), label).toEqual(a);
      expect(merged(ab, a), label).toEqual(ab);
      expect(merged(ab, NO_FIRST_TIMES), label).toEqual(ab);
      // 持つのは、どちらかにある印だけ。どちらの印も、落とさない。
      expect(new Set(ab.marks), label).toEqual(new Set([...a.marks, ...b.marks]));
      if (a.marks.some((mark) => b.marks.includes(mark))) overlapped += 1;
    }
    // 重なりのある組も、ほどほどに試している。
    expect(overlapped).toBeGreaterThan(ROUNDS / 5);
  });

  it('でたらめな順で、1つずつ足していっても、合わせても、同じ値になる', () => {
    const random = seeded(SEED + 1);
    for (let round = 0; round < ROUNDS; round++) {
      const label = `種 ${SEED + 1}・${round} 回め`;
      const marks = POOL.filter(() => random.chance(0.4));
      // 2つの端末に、でたらめに分けて足す。
      let left: FirstTimes | undefined;
      let right: FirstTimes | undefined;
      for (const mark of [...marks].reverse()) {
        if (random.chance(0.5)) left = withMark(left, mark);
        else right = withMark(right, mark);
      }
      const all = merged(left ?? NO_FIRST_TIMES, right ?? NO_FIRST_TIMES);
      expect(all, label).toEqual({ marks: [...marks].sort((x, y) => (x < y ? -1 : 1)) });
      expect(fits(all), label).toBe(true);
    }
  });
});
