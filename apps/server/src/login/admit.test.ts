import { ENTRANCE_MODES, type EntranceMode } from '@eliterundb/api-contract';
import { describe, expect, test } from 'vitest';
import type { AdminStanding } from './admin.ts';
import { forAdmin, refusedAs, WHO, type Who } from './admit.ts';

// 入室の確かめ（DK-0070）。関所の形 × 道が通す相手 × 来た人。表は、決めたことから、ここで書き起こす。
// 管理の道の相手（DK-0072）は、下の「管理の道」。

type Visitor = 'nobody' | 'pending' | 'admitted';
const VISITORS = { nobody: null, pending: { admitted: false }, admitted: { admitted: true } } as const satisfies Record<Visitor, { admitted: boolean } | null>;

const P = null;
const S = 'signed-out';
const N = 'not-admitted';
type Verdict = typeof P | typeof S | typeof N;

/** 管理の道のほかの、通す相手。 */
const PLAIN = ['anyone', 'signed-in', 'reader', 'member'] as const satisfies readonly Who[];
type Plain = (typeof PLAIN)[number];

/** [ログインしていない, ログインしたが、入室を許可されていない, 入室を許可された] の順。 */
const GATED: Readonly<Record<Plain, readonly [Verdict, Verdict, Verdict]>> = {
  anyone: [P, P, P],
  'signed-in': [S, P, P],
  reader: [S, N, P],
  member: [S, N, P],
};
const TABLE: Readonly<Record<EntranceMode, Readonly<Record<Plain, readonly [Verdict, Verdict, Verdict]>>>> = {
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
  test('通す相手は、6つ（管理の道の相手が、2つ）', () => {
    expect(WHO).toStrictEqual(['anyone', 'signed-in', 'reader', 'member', 'admin-login', 'admin']);
    expect(WHO.filter((who) => !forAdmin(who))).toStrictEqual(PLAIN);
    expect(WHO.filter(forAdmin)).toStrictEqual(['admin-login', 'admin']);
  });

  test('関所の形 × 通す相手 × 来た人の、全部の組み合わせが、表のとおり（管理者としての立場が、何でも）', () => {
    let seen = 0;
    for (const mode of ENTRANCE_MODES) {
      for (const who of PLAIN) {
        for (const [at, visitor] of (['nobody', 'pending', 'admitted'] as const).entries()) {
          expect(refusedAs(mode, who, VISITORS[visitor]), `${mode} ${who} ${visitor}`).toBe(TABLE[mode][who][at]);
          // 管理の道でない道は、管理者としての立場を、見ない（管理者でも、入室の前なら、中には、通さない）。
          for (const standing of ['none', 'login', 'checked'] as const) expect(refusedAs(mode, who, VISITORS[visitor], standing), `${mode} ${who} ${visitor} ${standing}`).toBe(TABLE[mode][who][at]);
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

describe('管理の道（admin-login・admin。DK-0072）', () => {
  const A = 'not-admin';
  const K = 'passkey-needed';
  type AdminVerdict = typeof P | typeof S | typeof A | typeof K;
  /** [管理者でない, 管理者として、ログインしている, パスキーの確かめが、効いている] の順（ログインしている人）。 */
  const SIGNED_IN: Readonly<Record<'admin-login' | 'admin', readonly [AdminVerdict, AdminVerdict, AdminVerdict]>> = {
    'admin-login': [A, P, P],
    admin: [A, K, P],
  };
  const STANDINGS = ['none', 'login', 'checked'] as const satisfies readonly AdminStanding[];

  test('関所の形 × 相手 × 来た人 × 立場の、全部の組み合わせが、表のとおり。関所の形と、入室の欄は、見ない', () => {
    let seen = 0;
    for (const mode of ENTRANCE_MODES) {
      for (const who of ['admin-login', 'admin'] as const) {
        for (const [at, standing] of STANDINGS.entries()) {
          // ログインしていなければ、立場が何でも（ありえない組み合わせでも）、signed-out。
          expect(refusedAs(mode, who, null, standing), `${mode} ${who} nobody ${standing}`).toBe(S);
          for (const visitor of ['pending', 'admitted'] as const) {
            expect(refusedAs(mode, who, VISITORS[visitor], standing), `${mode} ${who} ${visitor} ${standing}`).toBe(SIGNED_IN[who][at]);
            seen++;
          }
        }
      }
    }
    expect(seen).toBe(3 * 2 * 3 * 2);
  });

  test('立場を渡さなければ、管理者でない（ログインしていても、入室を許可されていても）', () => {
    for (const mode of ENTRANCE_MODES) {
      for (const who of ['admin-login', 'admin'] as const) {
        expect(refusedAs(mode, who, null), `${mode} ${who}`).toBe(S);
        expect(refusedAs(mode, who, { admitted: true }), `${mode} ${who}`).toBe(A);
      }
    }
  });

  test('管理の操作の道は、パスキーの確かめが効いているときだけ', () => {
    for (const mode of ENTRANCE_MODES) {
      expect(refusedAs(mode, 'admin', { admitted: true }, 'login'), mode).toBe(K);
      expect(refusedAs(mode, 'admin', { admitted: false }, 'checked'), mode).toBeNull();
    }
  });
});
