import { ENTRANCE_MODES, type EntranceMode } from '@eliterundb/api-contract';
import { describe, expect, test } from 'vitest';
import type { AdminStanding } from './admin.ts';
import { forAdmin, refusedAs, WHO, type Who } from './admit.ts';
import type { Withdrawing } from './session.ts';

// 入室の確かめ（DK-0070）。関所の形 × 道が通す相手 × 来た人。表は、決めたことから、ここで書き起こす。
// 利用を止められている人の列（DK-0074）も、ここ。
// 管理の道の相手（DK-0072）は、下の「管理の道」。

type Visitor = 'nobody' | 'pending' | 'admitted' | 'stopped-pending' | 'stopped-admitted' | 'leaving-pending' | 'leaving-admitted' | 'leaving-stopped';
type Seen = { readonly admitted: boolean; readonly suspended: boolean; readonly withdrawing: Withdrawing | null };
/** 退会の予約（DK-0082）。 */
const LEAVING: Withdrawing = { requestedAt: 1, dueAt: 2 };
/** 来た人。`stopped-` は、利用を止められている人（DK-0074）。`leaving-` は、退会の予約がある人（`leaving-stopped` は、そのうえに、止められている人）。 */
const VISITORS = {
  nobody: null,
  pending: { admitted: false, suspended: false, withdrawing: null },
  admitted: { admitted: true, suspended: false, withdrawing: null },
  'stopped-pending': { admitted: false, suspended: true, withdrawing: null },
  'stopped-admitted': { admitted: true, suspended: true, withdrawing: null },
  'leaving-pending': { admitted: false, suspended: false, withdrawing: LEAVING },
  'leaving-admitted': { admitted: true, suspended: false, withdrawing: LEAVING },
  'leaving-stopped': { admitted: true, suspended: true, withdrawing: LEAVING },
} as const satisfies Record<Visitor, Seen | null>;
const ORDER = ['nobody', 'pending', 'admitted', 'stopped-pending', 'stopped-admitted', 'leaving-pending', 'leaving-admitted', 'leaving-stopped'] as const satisfies readonly Visitor[];

const P = null;
const S = 'signed-out';
const N = 'not-admitted';
const H = 'suspended';
const W = 'withdrawing';
type Verdict = typeof P | typeof S | typeof N | typeof H | typeof W;
type Row = readonly [Verdict, Verdict, Verdict, Verdict, Verdict, Verdict, Verdict, Verdict];

/** 管理の道のほかの、通す相手。 */
const PLAIN = ['anyone', 'signed-in', 'reader', 'member'] as const satisfies readonly Who[];
type Plain = (typeof PLAIN)[number];

/**
 * [ログインしていない, ログインしたが、入室を許可されていない, 入室を許可された, 止められている（入室の前）, 止められている（入室を許可された）,
 *  退会の予約がある（入室の前）, 退会の予約がある（入室を許可された）, 退会の予約があり、止められてもいる] の順。
 */
const GATED: Readonly<Record<Plain, Row>> = {
  anyone: [P, P, P, P, P, P, P, P],
  'signed-in': [S, P, P, P, P, P, P, P],
  reader: [S, N, P, H, H, W, W, H],
  member: [S, N, P, H, H, W, W, H],
};
const TABLE: Readonly<Record<EntranceMode, Readonly<Record<Plain, Row>>>> = {
  approval: GATED,
  token: GATED,
  open: {
    anyone: [P, P, P, P, P, P, P, P],
    'signed-in': [S, P, P, P, P, P, P, P],
    reader: [P, P, P, H, H, W, W, H],
    member: [S, P, P, H, H, W, W, H],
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
        for (const [at, visitor] of ORDER.entries()) {
          expect(refusedAs(mode, who, VISITORS[visitor]), `${mode} ${who} ${visitor}`).toBe(TABLE[mode][who][at]);
          // 管理の道でない道は、管理者としての立場を、見ない（管理者でも、入室の前なら・止められていれば、中には、通さない）。
          for (const standing of ['none', 'login', 'checked'] as const) expect(refusedAs(mode, who, VISITORS[visitor], standing), `${mode} ${who} ${visitor} ${standing}`).toBe(TABLE[mode][who][at]);
          seen++;
        }
      }
    }
    expect(seen).toBe(3 * 4 * 8);
  });

  test('関所があるあいだは、中を読む道も、その人として動く道も、入室を許可された人だけ', () => {
    for (const mode of ['approval', 'token'] as const) {
      for (const who of ['reader', 'member'] as const) {
        expect(refusedAs(mode, who, null)).toBe('signed-out');
        expect(refusedAs(mode, who, { admitted: false, suspended: false, withdrawing: null })).toBe('not-admitted');
        expect(refusedAs(mode, who, { admitted: true, suspended: false, withdrawing: null })).toBeNull();
      }
    }
  });

  test('その人として動く道は、関所が無くても、ログインが要る', () => {
    for (const mode of ENTRANCE_MODES) expect(refusedAs(mode, 'member', null), mode).toBe('signed-out');
  });

  test('止められている人は、関所の形によらず（関所が無くても・入室を許可されていても）、中を読む道も、その人として動く道も、suspended。入室の欄より、先に見る', () => {
    for (const mode of ENTRANCE_MODES) {
      for (const who of ['reader', 'member'] as const) {
        for (const admitted of [false, true]) expect(refusedAs(mode, who, { admitted, suspended: true, withdrawing: null }), `${mode} ${who} ${admitted}`).toBe('suspended');
      }
    }
  });

  test('退会の予約がある人は、関所の形によらず（関所が無くても・入室を許可されていても）、中を読む道も、その人として動く道も、withdrawing。止められてもいれば、suspended を先に言う', () => {
    for (const mode of ENTRANCE_MODES) {
      for (const who of ['reader', 'member'] as const) {
        for (const admitted of [false, true]) {
          expect(refusedAs(mode, who, { admitted, suspended: false, withdrawing: LEAVING }), `${mode} ${who} ${admitted}`).toBe('withdrawing');
          expect(refusedAs(mode, who, { admitted, suspended: true, withdrawing: LEAVING }), `${mode} ${who} ${admitted}`).toBe('suspended');
        }
      }
      // ログインし直して、取り消すための道は、開いている。
      for (const who of ['anyone', 'signed-in'] as const) expect(refusedAs(mode, who, { admitted: true, suspended: true, withdrawing: LEAVING }), `${mode} ${who}`).toBeNull();
    }
  });

  test('止められている人にも、ログインを問わない道と、ログインだけを見る道は、開いている（ログインの今・ログアウト・退会）', () => {
    for (const mode of ENTRANCE_MODES) {
      for (const who of ['anyone', 'signed-in'] as const) {
        for (const admitted of [false, true]) expect(refusedAs(mode, who, { admitted, suspended: true, withdrawing: null }), `${mode} ${who} ${admitted}`).toBeNull();
      }
    }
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

  test('関所の形 × 相手 × 来た人 × 立場の、全部の組み合わせが、表のとおり。関所の形と、入室の欄と、止めの欄と、退会の予約は、見ない', () => {
    let seen = 0;
    for (const mode of ENTRANCE_MODES) {
      for (const who of ['admin-login', 'admin'] as const) {
        for (const [at, standing] of STANDINGS.entries()) {
          // ログインしていなければ、立場が何でも（ありえない組み合わせでも）、signed-out。
          expect(refusedAs(mode, who, null, standing), `${mode} ${who} nobody ${standing}`).toBe(S);
          // 止められている管理者・退会の予約がある管理者も、同じ（管理の道は、止めの欄も、予約も、見ない）。
          for (const visitor of ['pending', 'admitted', 'stopped-pending', 'stopped-admitted', 'leaving-pending', 'leaving-admitted', 'leaving-stopped'] as const) {
            expect(refusedAs(mode, who, VISITORS[visitor], standing), `${mode} ${who} ${visitor} ${standing}`).toBe(SIGNED_IN[who][at]);
            seen++;
          }
        }
      }
    }
    expect(seen).toBe(3 * 2 * 3 * 7);
  });

  test('立場を渡さなければ、管理者でない（ログインしていても、入室を許可されていても）', () => {
    for (const mode of ENTRANCE_MODES) {
      for (const who of ['admin-login', 'admin'] as const) {
        expect(refusedAs(mode, who, null), `${mode} ${who}`).toBe(S);
        expect(refusedAs(mode, who, { admitted: true, suspended: false, withdrawing: null }), `${mode} ${who}`).toBe(A);
      }
    }
  });

  test('管理の操作の道は、パスキーの確かめが効いているときだけ', () => {
    for (const mode of ENTRANCE_MODES) {
      expect(refusedAs(mode, 'admin', { admitted: true, suspended: false, withdrawing: null }, 'login'), mode).toBe(K);
      expect(refusedAs(mode, 'admin', { admitted: false, suspended: false, withdrawing: null }, 'checked'), mode).toBeNull();
    }
  });
});
