import { describe, expect, test } from 'vitest';
import type { SharedCopy } from './backup-format.ts';
import { differencesOf, peopleOf, settledIn, WHO_MAX } from './compare.ts';

// 共有のデータの、2つの時点の姿を比べる（DK-0092）。姿は、じかに作る（共有のデータは、使わない）。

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
    const person = (id: string, createdAt: number, name: string | null, appliedAt: number, admitted: boolean) => ({ id, discordId: `d-${id}`, createdAt, reservedAt: null, renumberedAt: null, name, appliedAt, admitted });
    expect(people).toStrictEqual([
      person('new', AFTER + 1, null, AFTER + 1, false),
      person('new-in', AFTER + 1, '', AFTER + 2, true),
      person('let-in', 1, '', AFTER + 3, true),
      person('asked', 1, '名前', AFTER + 4, false),
      person('new-asked', AFTER + 1, 'n', AFTER + 5, false),
      person('edge-in', AFTER - DAY + 1, null, AFTER - DAY + 1, false),
    ]);
  });

  test('席だけの人は、席を作った時刻も（前の版の写しには、列が無い）。もう席でない人は、全員、選ぶ（settledIn）', () => {
    const reserved = (id: string, at: number | null) => ({ ...account(id, AFTER + 1), reserved_at: at });
    const taken = copy({ accounts: [reserved('seat', AFTER + 1), reserved('came', null), account('old', 1, 2)] });
    expect(peopleOf(taken, AFTER).map((one) => [one.id, one.reservedAt, one.name])).toStrictEqual([['seat', AFTER + 1, null], ['came', null, null]]);
    expect(settledIn(taken)).toStrictEqual(['came', 'old']);
    expect(settledIn(copy({}))).toStrictEqual([]);
  });

  test('番号を替えた人は、替えた時刻も', () => {
    const taken = copy({ accounts: [{ ...account('a', AFTER + 1), discord_id: 'moved:a', renumbered_at: AFTER + 2 }] });
    expect(peopleOf(taken, AFTER).map((one) => [one.id, one.discordId, one.renumberedAt])).toStrictEqual([['a', 'moved:a', AFTER + 2]]);
  });

  test('表が無い写し（前の版）でも、落ちない', () => {
    expect(peopleOf(copy({}), 0)).toStrictEqual([]);
    expect(peopleOf(copy({ accounts: [account('a', AFTER + 1)] }), AFTER)).toHaveLength(1);
  });
});

describe('違いの一覧（differencesOf）', () => {
  test('消し始めた席（DK-0153）は、Discord の番号が、空で出る', () => {
    const left = { ...account('left', 1), discord_id: 'seat:left', reserved_at: 1 };
    expect(differencesOf(copy({ accounts: [left] }), copy({}), { takenAt: 1, at: 2 }).accounts.gone).toStrictEqual([expect.objectContaining({ accountId: 'left', discordId: null })]);
  });
  const none = { gone: [], goneTotal: 0, back: [], backTotal: 0 };
  const SAME = { accounts: none, numbers: { changed: [], total: 0 }, members: none, applications: none, invitations: none, suspensions: none, withdrawals: none, records: none, hidden: none, links: none, logGone: 0 };
  const NOW = { takenAt: AFTER, at: AFTER };
  const who = (accountId: string) => ({ accountId, discordId: `d-${accountId}` });
  const change = (gone: readonly unknown[], back: readonly unknown[]) => ({ gone, goneTotal: gone.length, back, backTotal: back.length });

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
    expect(differencesOf(before, now, NOW)).toStrictEqual({
      accounts: change([who('c')], [who('x')]),
      numbers: { changed: [], total: 0 },
      members: change([who('a')], [who('x')]),
      applications: change([who('c')], []),
      invitations: change([{ accountId: null, discordId: 'i1' }], [{ accountId: null, discordId: 'i2' }]),
      suspensions: change([{ accountId: null, discordId: 's1' }], [{ accountId: null, discordId: 's2' }]),
      withdrawals: change([who('a')], [who('b')]),
      records: none,
      hidden: none,
      links: none,
      logGone: 1,
    });
    expect(differencesOf(before, before, NOW)).toStrictEqual(SAME);
  });

  test('写しより後の、ふつうの操作は、数えない：新しい人・申請・控え・止め・退会の予約と、管理者が取り消した入室・外した控え。写しの時刻までのものは、数える', () => {
    // `late`：前からいて、あとで入室した人。`lost`：取り消しでなく、入室が無くなった人（ほかの操作の行は、ある）。
    const before = copy({ accounts: [account('cut', 1, 1), account('stay', 1, 1), account('late', 1), account('lost', 1, 1)], invitations: [{ discord_id: 'off', invited_at: 1 }] });
    const nowWith = (time: number) =>
      copy({
        accounts: [account('cut', 1), account('stay', 1, 1), account('new', time, time), account('late', 1, time), account('lost', 1)],
        applications: [{ account_id: 'cut', applied_at: time }],
        invitations: [{ discord_id: 'on', invited_at: time }],
        suspensions: [{ discord_id: 's', suspended_at: time, ends_at: null }],
        withdrawals: [{ account_id: 'stay', requested_at: time, erasing_at: null }],
        admin_log: [
          { id: 1, at: time, action: 'revoke', account_id: 'cut', discord_id: null },
          { id: 2, at: time, action: 'uninvite', account_id: null, discord_id: 'off' },
          { id: 3, at: time, action: 'grant', account_id: 'lost', discord_id: null },
        ],
      });
    expect(differencesOf(before, nowWith(AFTER + 1), { takenAt: AFTER, at: AFTER + DAY })).toStrictEqual({ ...SAME, members: change([who('lost')], []) });
    const of = (discordId: string) => ({ accountId: null, discordId });
    expect(differencesOf(before, nowWith(AFTER), { takenAt: AFTER, at: AFTER + DAY })).toStrictEqual({
      accounts: change([], [who('new')]),
      numbers: { changed: [], total: 0 },
      members: change([who('cut'), who('lost')], [who('new'), who('late')]),
      applications: change([], [who('cut')]),
      invitations: change([of('off')], [of('on')]),
      suspensions: change([], [of('s')]),
      withdrawals: change([], [who('stay')]),
      records: none,
      hidden: none,
      links: none,
      logGone: 0,
    });
  });

  test('番号が変わったアカウント：前の番号と、今の番号（外れていれば、null）。写しより後に、替えたものと、消し始めた席・人は、数えない', () => {
    const numbered = (id: string, discordId: string, at: number | null = null) => ({ ...account(id, 1), discord_id: discordId, renumbered_at: at });
    const before = copy({ accounts: [numbered('same', '1'), numbered('off', '2'), numbered('on', 'moved:on', 5), numbered('other', '4'), numbered('late', '5'), numbered('left', '6'), numbered('still', 'moved:still', 5), numbered('gone', '8')] });
    const now = copy({ accounts: [numbered('same', '1'), numbered('off', 'moved:off', 9), numbered('on', '3'), numbered('other', '44', AFTER), numbered('late', 'moved:late', AFTER + 1), numbered('left', 'seat:left'), numbered('still', 'moved:still', 5), numbered('new', '9', 9)] });
    expect(differencesOf(before, now, NOW).numbers).toStrictEqual({ changed: [{ accountId: 'off', before: '2', now: null }, { accountId: 'on', before: null, now: '3' }, { accountId: 'other', before: '4', now: '44' }], total: 3 });
    // 番号を替えた時刻の列が無い写し（前の版）でも、落ちない。
    expect(differencesOf(copy({ accounts: [account('a', 1)] }), copy({ accounts: [{ ...account('a', 1), discord_id: 'moved:a' }] }), NOW).numbers).toStrictEqual({ changed: [{ accountId: 'a', before: 'd-a', now: null }], total: 1 });
    // 外れている人は、ほかの一覧でも、番号が、空で出る。
    expect(differencesOf(copy({ accounts: [{ ...account('m', 1, 1), discord_id: 'moved:m' }] }), copy({}), NOW).members.gone).toStrictEqual([{ accountId: 'm', discordId: null }]);
  });

  test('写しより後に、番号を付けて、控えが要らなくなった番号と、外した番号は、無くなった控えに、数えない', () => {
    const before = copy({ accounts: [account('a', 1)], invitations: ['1', '2', '3', '4'].map((number) => ({ discord_id: number, invited_at: 1 })) });
    const log = (id: number, at: number, action: string, number: string) => ({ id, at, action, account_id: 'a', discord_id: number });
    const now = copy({ accounts: [account('a', 1)], admin_log: [log(1, AFTER, 'number-detach', '4'), log(2, AFTER + 1, 'number-detach', '3'), log(3, AFTER + 2, 'number-attach', '1')] });
    expect(differencesOf(before, now, { takenAt: AFTER, at: AFTER + DAY }).invitations).toStrictEqual(change([{ accountId: null, discordId: '2' }, { accountId: null, discordId: '4' }], []));
  });

  test('入室して、控えが要らなくなった人は、無くなった控えに、数えない', () => {
    const before = copy({ accounts: [account('a', 1), account('b', 1)], invitations: [{ discord_id: 'd-a', invited_at: 1 }, { discord_id: 'd-b', invited_at: 1 }] });
    const now = copy({ accounts: [account('a', 1, 1), account('b', 1)] });
    expect(differencesOf(before, now, NOW).invitations).toStrictEqual(change([{ accountId: null, discordId: 'd-b' }], []));
  });

  test('消し始めた人は、退会の予約に、数えない', () => {
    const before = copy({ accounts: [account('a', 1)] });
    const now = copy({ accounts: [account('a', 1)], withdrawals: [{ account_id: 'a', requested_at: 1, erasing_at: 2 }] });
    expect(differencesOf(before, now, NOW)).toStrictEqual(SAME);
  });

  describe('公開する記録', () => {
    const record = (id: string, more: Record<string, unknown> = {}) => ({ id, dropped_at: null, hidden_at: null, published_at: 1, ...more });
    /** 記録の行から、姿を作る。記録 `x:名前` は、アカウント `x` の走者につながる（`-` なら、走者に、アカウントが無い。`none` なら、つながらない）。 */
    const recordsWith = (accounts: readonly string[], rows: readonly { readonly id: string; readonly [column: string]: unknown }[]) => {
      const ownerOf = (id: string) => id.split(':')[0] ?? '';
      const owners = [...new Set(rows.map(({ id }) => ownerOf(id)))].filter((owner) => owner !== 'none');
      return copy({
        accounts: accounts.map((id) => account(id, 1)),
        runners: owners.map((owner) => ({ id: `r-${owner}`, account_id: owner === '-' ? null : owner })),
        record_runners: rows.filter(({ id }) => ownerOf(id) !== 'none').map(({ id }) => ({ record_id: id, seat: 0, runner_id: `r-${ownerOf(id)}` })),
        records: rows,
      });
    };
    const of = (recordId: string) => ({ ...who(recordId.split(':')[0] ?? ''), recordId });

    test('無くなった：前にあって、今は無いもの（アカウントの無い走者の記録も）。取り下げてあったもの・出した人が、もういないもの・だれにもつながらない行は、数えない', () => {
      const source = JSON.stringify({ site: 'src', id: 'abcd1234', low: false, mavuika: true });
      const before = recordsWith(['a', 'left'], [record('a:gone'), record('a:hidden', { hidden_at: 2 }), record('a:dropped', { dropped_at: 2 }), record('left:one'), record('-:one', { source }), record('none:two', { source }), record('a:stays')]);
      const now = recordsWith(['a'], [record('a:stays')]);
      expect(differencesOf(before, now, NOW)).toStrictEqual({ ...SAME, accounts: change([who('left')], []), records: change([of('a:gone'), of('a:hidden'), { accountId: null, discordId: null, recordId: '-:one', run: 'abcd1234' }], []) });
      expect(differencesOf(before, before, NOW)).toStrictEqual(SAME);
    });

    test('戻ってきた：前に無くて、今はあるもの（アカウントの無い走者の記録も）。写しより後に掲載したもの・だれにもつながらない行は、数えない', () => {
      const before = recordsWith(['a'], []);
      const now = recordsWith(['a'], [record('a:back', { published_at: AFTER }), record('a:new', { published_at: AFTER + 1 }), record('none:one'), record('-:back')]);
      expect(differencesOf(before, now, NOW)).toStrictEqual({ ...SAME, records: change([], [of('a:back'), { accountId: null, discordId: null, recordId: '-:back' }]) });
    });

    test('隠してあるもの：前は隠れていて、今は出ている（gone）・前は出ていて、今は隠れている（back）。どちらにも無いもの・写しより後に隠したものは、数えない', () => {
      const before = recordsWith(['a'], [record('a:open', { hidden_at: 2 }), record('a:shut'), record('a:both', { hidden_at: 2 }), record('a:later')]);
      const now = recordsWith(['a'], [record('a:open'), record('a:shut', { hidden_at: AFTER }), record('a:both', { hidden_at: 3 }), record('a:later', { hidden_at: AFTER + 1 })]);
      expect(differencesOf(before, now, NOW)).toStrictEqual({ ...SAME, hidden: change([of('a:open')], [of('a:shut')]) });
    });

    test('写しより後に、管理者が消した記録は、無くなったものに、見せた記録は、見えるようになったものに、数えない。写しの時刻までの操作・ほかの記録への操作は、数え方を変えない', () => {
      const before = recordsWith(['a'], [record('a:erased'), record('a:gone'), record('a:shown', { hidden_at: 2 }), record('a:open', { hidden_at: 2 })]);
      const line = (id: number, action: string, recordId: string, at = AFTER + 1) => ({ id, at, action, account_id: 'a', discord_id: null, subject: `record:${recordId}` });
      const now = recordsWith(['a'], [record('a:shown'), record('a:open')]);
      const after = (...log: readonly ReturnType<typeof line>[]) => {
        const { records, hidden } = differencesOf(before, { ...now, tables: [...now.tables, ...copy({ admin_log: log }).tables] }, NOW);
        return [records.gone, hidden.gone].map((list) => list.map(({ recordId }) => recordId));
      };
      expect(after()).toStrictEqual([['a:erased', 'a:gone'], ['a:shown', 'a:open']]);
      expect(after(line(1, 'record-erase', 'a:erased'), line(2, 'record-show', 'a:shown'))).toStrictEqual([['a:gone'], ['a:open']]);
      expect(after(line(1, 'record-erase', 'a:erased', AFTER), line(2, 'record-show', 'a:shown', AFTER), line(3, 'record-hide', 'a:erased'), line(4, 'record-erase', 'a:open'))).toStrictEqual([['a:erased', 'a:gone'], ['a:shown', 'a:open']]);
    });
  });

  test('speedrun.com の走者の結び付き：無くなった・ほかの先に変わった（前の先が gone、今の先が back）。写しより後の結び付け・外しと、その先のアカウントが、もういないもの・行の無い列（前の版の写し）は、数えない', () => {
    const runner = (id: string, to: string | null, linkedAt = 1) => ({ id, account_id: null, linked_to: to, linked_at: linkedAt });
    const people = ['a', 'b'].map((id) => account(id, 1));
    const of = (runnerId: string, accountId: string) => ({ ...who(accountId), runnerId });
    const before = copy({ accounts: [...people, account('left', 1)], runners: [runner('same', 'a'), runner('lost', 'a'), runner('moved', 'a'), runner('gone', 'b'), runner('of-left', 'left'), runner('never', null), { id: 'r-a', account_id: 'a', linked_to: null, linked_at: null }] });
    const after = [runner('same', 'a'), runner('lost', null, 2), runner('moved', 'b', AFTER), runner('of-left', null), runner('never', 'b', AFTER)];
    const now = copy({ accounts: people, runners: after });
    expect(differencesOf(before, now, NOW)).toStrictEqual({ ...SAME, accounts: change([who('left')], []), links: change([of('lost', 'a'), of('moved', 'a'), of('gone', 'b')], [of('moved', 'b'), of('never', 'b')]) });
    // 写しより後に結び付けたもの（時刻で）と、管理者が、写しより後に結び付けたか外したもの（履歴で）。
    const late = copy({ accounts: people, runners: after.map((row) => (row.id === 'never' ? { ...row, linked_at: AFTER + 1 } : row)), admin_log: [{ id: 1, at: AFTER + 1, action: 'runner-part', account_id: 'a', subject: 'runner:lost' }, { id: 2, at: AFTER + 1, action: 'runner-link', account_id: 'b', subject: 'runner:moved' }, { id: 3, at: AFTER, action: 'runner-part', account_id: 'b', subject: 'runner:gone' }] });
    expect(differencesOf(before, late, NOW).links).toStrictEqual(change([of('gone', 'b')], []));
    expect(differencesOf(copy({ accounts: people, runners: [{ id: 'lost', account_id: null }] }), copy({ accounts: people, runners: [runner('lost', null)] }), NOW).links).toStrictEqual(none);
  });

  test(`並べるのは、${WHO_MAX} 件まで。数は、全部`, () => {
    const many = copy({ accounts: Array.from({ length: WHO_MAX + 5 }, (_, i) => account(`a${i}`, 1)) });
    const { accounts } = differencesOf(many, copy({ accounts: [] }), NOW);
    expect([accounts.gone.length, accounts.goneTotal]).toStrictEqual([WHO_MAX, WHO_MAX + 5]);
    const linked = Array.from({ length: WHO_MAX + 5 }, (_, i) => ({ id: `p${i}`, account_id: null, linked_to: 'a', linked_at: 1 }));
    const { links } = differencesOf(copy({ accounts: [account('a', 1)], runners: linked }), copy({ accounts: [account('a', 1)] }), NOW);
    expect([links.gone.length, links.goneTotal]).toStrictEqual([WHO_MAX, WHO_MAX + 5]);
  });
});
