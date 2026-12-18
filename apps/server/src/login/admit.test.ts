import { ENTRANCE_MODES, type EntranceMode } from '@eliterundb/api-contract';
import { describe, expect, test } from 'vitest';
import { refusedAs, WHO, type Who } from './admit.ts';

// 入室の確かめ（DK-0070）。関所の形 × 道が通す相手 × 来た人。表は、決めたことから、ここで書き起こす。

type Visitor = 'nobody' | 'pending' | 'admitted';
const VISITORS = { nobody: null, pending: { admitted: false }, admitted: { admitted: true } } as const satisfies Record<Visitor, { admitted: boolean } | null>;

const P = null;
const S = 'signed-out';
const N = 'not-admitted';
type Verdict = typeof P | typeof S | typeof N;

/** [ログインしていない, ログインしたが、入室を許可されていない, 入室を許可された] の順。 */
const GATED: Readonly<Record<Who, readonly [Verdict, Verdict, Verdict]>> = {
  anyone: [P, P, P],
  'signed-in': [S, P, P],
  reader: [S, N, P],
  member: [S, N, P],
};
const TABLE: Readonly<Record<EntranceMode, Readonly<Record<Who, readonly [Verdict, Verdict, Verdict]>>>> = {
  approval: GATED,
  token: GATED,
  open: {
    anyone: [P, P, P],
    'signed-in': [S, P, P],
    reader: [P, P, P],
    member: [S, P, P],
  },
};

describe('入室の確かめ（refusedAs）', () => {
  test('通す相手は、4つ', () => {
    expect(WHO).toStrictEqual(['anyone', 'signed-in', 'reader', 'member']);
  });

  test('関所の形 × 通す相手 × 来た人の、全部の組み合わせが、表のとおり', () => {
    let seen = 0;
    for (const mode of ENTRANCE_MODES) {
      for (const who of WHO) {
        for (const [at, visitor] of (['nobody', 'pending', 'admitted'] as const).entries()) {
          expect(refusedAs(mode, who, VISITORS[visitor]), `${mode} ${who} ${visitor}`).toBe(TABLE[mode][who][at]);
          seen++;
        }
      }
    }
    expect(seen).toBe(3 * 4 * 3);
  });

  test('関所があるあいだは、中を読む道も、その人として動く道も、入室を許可された人だけ', () => {
    for (const mode of ['approval', 'token'] as const) {
      for (const who of ['reader', 'member'] as const) {
        expect(refusedAs(mode, who, null)).toBe('signed-out');
        expect(refusedAs(mode, who, { admitted: false })).toBe('not-admitted');
        expect(refusedAs(mode, who, { admitted: true })).toBeNull();
      }
    }
  });

  test('その人として動く道は、関所が無くても、ログインが要る', () => {
    for (const mode of ENTRANCE_MODES) expect(refusedAs(mode, 'member', null), mode).toBe('signed-out');
  });
});
