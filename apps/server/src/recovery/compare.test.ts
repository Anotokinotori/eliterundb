import { describe, expect, test } from 'vitest';
import type { SharedCopy } from './backup-format.ts';
import { differencesOf, peopleOf, WHO_MAX } from './compare.ts';

// 共有のデータの、2つの時点の姿を比べる（DK-0088）。姿は、じかに作る（共有のデータは、使わない）。

const DAY = 24 * 60 * 60 * 1000;
const AFTER = 100 * DAY;
type Rows = Readonly<Record<string, readonly Record<string, unknown>[]>>;
const copy = (tables: Rows): SharedCopy => ({ version: 6, tables: Object.entries(tables).map(([name, rows]) => ({ name, rows })) });
const account = (id: string, createdAt: number, admittedAt: number | null = null) => ({ id, discord_id: `d-${id}`, created_at: createdAt, admitted_at: admittedAt });

describe('足し直す人（peopleOf）', () => {
  test('戻した先より後に、出来た・入室した・申請した人。1日前から選ぶ。申請は、申請のある人（そのまま）と、入室していた人（ユーザー名は、空）', () => {
    const people = peopleOf(
      copy({
        accounts: [account('old', 1, 2), account('new', AFTER + 1), account('new-in', AFTER + 1, AFTER + 2), account('let-in', 1, AFTER + 3), account('asked', 1), account('new-asked', AFTER + 1), account('edge', AFTER - DAY), account('edge-in', AFTER - DAY + 1)],
        applications: [
          { account_id: 'asked', discord_name: '名前', applied_at: AFTER + 4 },
          { account_id: 'new-asked', discord_name: 'n', applied_at: AFTER + 5 },
        ],
      }),
      AFTER,
    );
    const person = (id: string, createdAt: number, name: string | null, appliedAt: number, admitted: boolean) => ({ id, discordId: `d-${id}`, createdAt, name, appliedAt, admitted });
    expect(people).toStrictEqual([
      person('new', AFTER + 1, null, AFTER + 1, false),
      person('new-in', AFTER + 1, '', AFTER + 2, true),
      person('let-in', 1, '', AFTER + 3, true),
      person('asked', 1, '名前', AFTER + 4, false),
      person('new-asked', AFTER + 1, 'n', AFTER + 5, false),
      person('edge-in', AFTER - DAY + 1, null, AFTER - DAY + 1, false),
    ]);
  });

  test('表が無い写し（前の版）でも、落ちない', () => {
    expect(peopleOf(copy({}), 0)).toStrictEqual([]);
    expect(peopleOf(copy({ accounts: [account('a', AFTER + 1)] }), AFTER)).toHaveLength(1);
  });
});

describe('違いの一覧（differencesOf）', () => {
  const none = { gone: [], goneTotal: 0, back: [], backTotal: 0 };

  test('いなくなった・戻ってきた、を、表ごとに。同じなら、どれも空', () => {
    const before = copy({
      accounts: [account('a', 1, 1), account('b', 1, 1), account('c', 1)],
      applications: [{ account_id: 'c' }],
      invitations: [{ discord_id: 'i1' }],
      suspensions: [{ discord_id: 's1', ends_at: null }, { discord_id: 'over', ends_at: AFTER }],
      withdrawals: [{ account_id: 'a' }],
      admin_log: [{ id: 1, at: 1, action: 'grant' }, { id: 2, at: 2, action: 'grant' }],
    });
    const now = copy({
      accounts: [account('a', 1), account('b', 1, 1), account('x', 1, 1)],
      invitations: [{ discord_id: 'i2' }],
      suspensions: [{ discord_id: 's2', ends_at: AFTER + 1 }],
      withdrawals: [{ account_id: 'b' }],
      // 番号は同じでも、別の行。
      admin_log: [{ id: 1, at: 1, action: 'grant' }, { id: 2, at: 9, action: 'recovery-apply' }],
    });
    const who = (accountId: string) => ({ accountId, discordId: `d-${accountId}` });
    const change = (gone: readonly unknown[], back: readonly unknown[]) => ({ gone, goneTotal: gone.length, back, backTotal: back.length });
    expect(differencesOf(before, now, AFTER)).toStrictEqual({
      accounts: change([who('c')], [who('x')]),
      members: change([who('a')], [who('x')]),
      applications: change([who('c')], []),
      invitations: change([{ accountId: null, discordId: 'i1' }], [{ accountId: null, discordId: 'i2' }]),
      suspensions: change([{ accountId: null, discordId: 's1' }], [{ accountId: null, discordId: 's2' }]),
      withdrawals: change([who('a')], [who('b')]),
      logGone: 1,
    });
    expect(differencesOf(before, before, AFTER)).toStrictEqual({ accounts: none, members: none, applications: none, invitations: none, suspensions: none, withdrawals: none, logGone: 0 });
  });

  test(`並べるのは、${WHO_MAX} 件まで。数は、全部`, () => {
    const many = copy({ accounts: Array.from({ length: WHO_MAX + 5 }, (_, i) => account(`a${i}`, 1)) });
    const { accounts } = differencesOf(many, copy({ accounts: [] }), AFTER);
    expect([accounts.gone.length, accounts.goneTotal]).toStrictEqual([WHO_MAX, WHO_MAX + 5]);
  });
});
