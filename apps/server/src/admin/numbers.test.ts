import { ENTRANCE_MODES } from '@eliterundb/api-contract';
import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { requestWithdrawal, WITHDRAW_WAIT_MS } from '../account/withdrawal.ts';
import { arrive, createAccount, detached, isDetached, movedNumber, numberIn } from '../login/accounts.ts';
import { readSession, startSession } from '../login/session.ts';
import { approve, bareLike, breaking, BY, EPOCH, forgetRecords, nameLike, NOW, personOf, published, racing, runnerPerson, sent } from '../records/fake-records.ts';
import { placeRecord } from '../records/place.ts';
import { listWaiting } from '../records/review.ts';
import { shownRecord } from '../records/shown.ts';
import { type Cut, type CutKind, listCuts, refillCuts } from '../recovery/cuts.ts';
import { type Broken, forgetCuts, snapshot, watchedCuts } from '../recovery/fake-cuts.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { grant, invite, listApplications, listInvitations, listMembers, refuse, revoke } from './admission.ts';
import { lift, listSuspensions, suspend } from './measures.ts';
import { beat } from '../recovery/pulse.ts';
import { attachNumber, detachNumber, listDetached } from './numbers.ts';
import { cancelWithdrawalOf, listWithdrawals } from './withdrawals.ts';

// アカウントの Discord の番号を、外す・付ける（DK-0155）。共有のデータも、記録の入れ物も、試験の実行環境の、本物。前の時点に戻したあとは、
// recovery/seats.test.ts。

const db: SharedDb = env.DB;
const HOUR = 60 * 60 * 1000;
const [ONE, TWO, THREE, ADMIN] = ['500000000000000001', '500000000000000002', '500000000000000003', '500000000000000009'];
const ENV = { CUTS: env.CUTS, ADMIN_DISCORD_ID: ADMIN, ADMIN_PASSKEYS: `es256.${'c'.repeat(22)}.${'k'.repeat(120)}` };
const cut = (kind: CutKind, id: string, at: number, until: number | null = null): Cut => ({ kind, id, at, until });
const cuts = async () => [...(await listCuts(env))];
/** 外した記録（アカウントと、止めた番号）。 */
const cutOff = (at: number, id = 'acc-1', discordId = ONE) => [cut('number-detach', id, at), cut('suspend', discordId, at)];
const detach = (now: number, accountId = 'acc-1', discordId = ONE, on = db) => detachNumber(ENV, on, BY, { accountId, discordId }, now);
const attach = (now: number, discordId = TWO, accountId = 'acc-1', on = db) => attachNumber(on, BY, { accountId, discordId }, now);
const row = (id = 'acc-1') => db.prepare(`SELECT discord_id, admitted_at, renumbered_at FROM accounts WHERE id = ?`).bind(id).first<{ discord_id: string; admitted_at: number | null; renumbered_at: number | null }>();
const all = async (sql: string) => (await db.prepare(sql).all()).results;
const count = async (table: string) => (await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())?.n;
const comes = (discordId: string, now: number, { mode = 'approval', keyed = false }: { mode?: (typeof ENTRANCE_MODES)[number]; keyed?: boolean } = {}, on = db) => arrive(on, mode, { discordId, name: 'someone' }, { keyed, halted: false }, now);
const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => undefined);
/** 消し始めた印の付いた、退会の予約。 */
const erasing = (id = 'acc-1') => db.prepare(`INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) VALUES (?1, 1, 1, 1) ON CONFLICT (account_id) DO UPDATE SET erasing_at = 1`).bind(id).run();
const seatOf = async (discordId: string, now = NOW) => {
  await invite(db, BY, discordId, now);
  const done = await placeRecord(db, BY, { discordId, name: nameLike('Seat'), content: bareLike().content }, now);
  if (!('placed' in done)) throw new Error(done.refused);
  return done.placed;
};
/** `work` が、共有のデータも、切ったものの記録も、変えないこと。 */
async function changesNothing(work: () => Promise<unknown>) {
  const [data, noted] = [await snapshot(db), await cuts()];
  await work();
  expect(await snapshot(db)).toStrictEqual(data);
  expect(await cuts()).toStrictEqual(noted);
}

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  await db.prepare(`DELETE FROM invitations`).run();
  await forgetCuts();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('外す（detachNumber）', () => {
  test('番号が外れ、ログインが全部切れ、前の番号は、期限なしで止まり、控えからも消える。アカウント・入室の許可・名前・記録は、そのまま。履歴に1行、切ったものの記録に2つ', async () => {
    const me = await runnerPerson(db, 'acc-1', ONE, 'Aki');
    for (const number of [ONE, THREE]) await invite(db, BY, number, NOW);
    const other = await personOf(db, 'acc-2', TWO);
    const record = await published(db, me);
    const token = await startSession(db, 'acc-1', EPOCH, NOW);
    expect(await detach(NOW + 5)).toStrictEqual({ detached: { at: NOW + 5, withdrawing: null } });
    expect(await row()).toStrictEqual({ discord_id: 'moved:acc-1', admitted_at: 1, renumbered_at: NOW + 5 });
    expect(await readSession(db, token, EPOCH, NOW + 6)).toBeNull();
    expect(await all(`SELECT account_id FROM sessions`)).toStrictEqual([{ account_id: other.id }]);
    expect(await all(`SELECT * FROM suspensions`)).toStrictEqual([{ discord_id: ONE, suspended_at: NOW + 5, ends_at: null }]);
    expect((await listInvitations(db, BY)).invitations.map((one) => one.discordId)).toStrictEqual([THREE]);
    expect(await cuts()).toStrictEqual(cutOff(NOW + 5));
    expect(await all(`SELECT at, actor, action, account_id, discord_id, ends_at FROM admin_log WHERE action = 'number-detach'`)).toStrictEqual([{ at: NOW + 5, actor: BY.account, action: 'number-detach', account_id: 'acc-1', discord_id: ONE, ends_at: null }]);
    expect((await shownRecord(db, record))?.runners.map((one) => one.name.romaji)).toStrictEqual(['Aki']);
  });

  test('前の番号の人は、どの関所の形でも・鍵を出しても、アカウントに入れず、新しくも作れない', async () => {
    await personOf(db, 'acc-1', ONE);
    await detach(NOW);
    for (const mode of ENTRANCE_MODES) for (const keyed of [true, false]) expect(await comes(ONE, NOW + 1, { mode, keyed }), `${mode} ${keyed}`).toBe('suspended');
    // 外れているあいだの値そのものを名乗っても、数字ではないので、入口（identify）が受けない。ここまで来ても、止めの外で、アカウントは変わらない。
    expect(await count('accounts')).toBe(1);
  });

  test('退会の予約がある人も、外せる。答えに、予約が出る。予約は残り、管理者が、取り消せる', async () => {
    const me = await personOf(db, 'acc-1', ONE);
    await requestWithdrawal(ENV, db, me, NOW);
    const withdrawing = { requestedAt: NOW, dueAt: NOW + WITHDRAW_WAIT_MS };
    expect(await detach(NOW + 1)).toStrictEqual({ detached: { at: NOW + 1, withdrawing } });
    expect((await listDetached(db, BY)).detached).toStrictEqual([{ accountId: 'acc-1', runner: null, detachedAt: NOW + 1, withdrawing }]);
    expect((await listWithdrawals(db, BY)).withdrawals).toStrictEqual([{ accountId: 'acc-1', discordId: null, detached: true, ...withdrawing, erasing: false }]);
    expect(await cancelWithdrawalOf(ENV, db, BY, 'acc-1', NOW + 2)).toBe(true);
    expect((await listDetached(db, BY)).detached[0]?.withdrawing).toBeNull();
  });

  test('前から、期限のある止めがあれば、期限なしに替える（記録も）。止めた時刻が、今より先でも、それより後の時刻で', async () => {
    await personOf(db, 'acc-1', ONE);
    await suspend(ENV, db, BY, ONE, NOW + HOUR, NOW + 7);
    expect(await detach(NOW)).toStrictEqual({ detached: { at: NOW + 8, withdrawing: null } });
    expect(await all(`SELECT * FROM suspensions`)).toStrictEqual([{ discord_id: ONE, suspended_at: NOW + 8, ends_at: null }]);
    expect(await cuts()).toStrictEqual(cutOff(NOW + 8));
  });

  test('見てから書くまでに、ほかの操作が、その番号を、期限つきで、後の時刻で止めても、期限なしになる。止めた時刻は、そのあと（時刻で動く処理が、記録も、そろえる）', async () => {
    await personOf(db, 'acc-1', ONE);
    const on = racing(db, () => suspend(ENV, db, BY, ONE, NOW + HOUR, NOW + 7));
    expect(await detach(NOW, 'acc-1', ONE, on)).toStrictEqual({ detached: { at: NOW, withdrawing: null } });
    expect(await all(`SELECT * FROM suspensions`)).toStrictEqual([{ discord_id: ONE, suspended_at: NOW + 8, ends_at: null }]);
    await refillCuts(env, db, NOW + 9);
    expect(await cuts()).toStrictEqual([cut('number-detach', 'acc-1', NOW), cut('suspend', ONE, NOW + 8)]);
  });

  test('期限つきで止める操作が、記録に書いてから、共有のデータに書くまでに、外しても：期限は、あとから書いたほうになり、記録も、足し込みで、そろう', async () => {
    await personOf(db, 'acc-1', ONE);
    await suspend(ENV, racing(db, () => detach(NOW + 2)), BY, ONE, NOW + HOUR, NOW + 1);
    expect([(await row())?.discord_id, await all(`SELECT * FROM suspensions`)]).toStrictEqual(['moved:acc-1', [{ discord_id: ONE, suspended_at: NOW + 3, ends_at: NOW + HOUR }]]);
    await refillCuts(env, db, NOW + 9);
    expect(await cuts()).toStrictEqual([cut('number-detach', 'acc-1', NOW + 2), cut('suspend', ONE, NOW + 3, NOW + HOUR)]);
  });

  const REFUSED: readonly { readonly why: string; readonly before: () => Promise<unknown>; readonly accountId?: string; readonly discordId?: string }[] = [
    { why: 'gone', before: () => Promise.resolve(), accountId: 'acc-none' },
    { why: 'changed', before: () => Promise.resolve(), discordId: TWO },
    { why: 'erasing', before: () => erasing() },
    { why: 'detached', before: () => detach(NOW - 5) },
    // 外れているアカウントの、置いてある値そのものを渡しても、同じ。
    { why: 'detached', before: () => detach(NOW - 5), discordId: 'moved:acc-1' },
    { why: 'admin', before: () => personOf(db, 'acc-admin', ADMIN), accountId: 'acc-admin', discordId: ADMIN },
  ];
  test.each(REFUSED)('$why：訳を返す。共有のデータ（控えも）も、記録（前から効いている止めの分も）も、変えない', async ({ why, before, accountId = 'acc-1', discordId = ONE }) => {
    await personOf(db, 'acc-1', ONE);
    for (const number of [ONE, TWO, ADMIN]) await suspend(ENV, db, BY, number, NOW + HOUR, NOW - 9);
    for (const number of [ONE, TWO, ADMIN]) await invite(db, BY, number, NOW - 9);
    await before();
    await changesNothing(async () => expect(await detach(NOW, accountId, discordId)).toStrictEqual({ refused: why }));
  });

  test('席だけの人（本人が、まだログインしていない）は、外せない。席も、記録も、そのまま', async () => {
    const { accountId } = await seatOf(THREE);
    await changesNothing(async () => expect(await detach(NOW, accountId, THREE)).toStrictEqual({ refused: 'seat' }));
  });

  test('管理者の設定の番号でなければ、外せる（設定が、そろっていないときも）', async () => {
    await personOf(db, 'acc-admin', ADMIN);
    expect(await detachNumber({ CUTS: env.CUTS }, db, BY, { accountId: 'acc-admin', discordId: ADMIN }, NOW)).toHaveProperty('detached');
  });

  describe('切ったものの記録と、共有のデータの、片方だけが変わるとき', () => {
    /** 前の様子：前に1度、付け替えてあり（`renumbered_at` と、その記録）、今の番号に、期限のある止めが効いている。 */
    const TOLD = [cut('number-detach', 'acc-1', NOW - 100), cut('suspend', THREE, NOW - 100), cut('suspend', ONE, NOW - 50, NOW + HOUR)];
    async function before() {
      quiet();
      await personOf(db, 'acc-1', THREE);
      await detach(NOW - 100, 'acc-1', THREE);
      await attach(NOW - 80, ONE);
      await suspend(ENV, db, BY, ONE, NOW + HOUR, NOW - 50);
      await invite(db, BY, ONE, NOW - 50);
      expect(await cuts()).toStrictEqual(TOLD);
    }
    /** 番号を替えた跡（付けた時刻）で、入れ直した記録。前の記録と、当て直しの効き方は、同じ。 */
    const MATCHED = [cut('suspend', THREE, NOW - 100), cut('number-detach', 'acc-1', NOW - 80), cut('suspend', ONE, NOW - 50, NOW + HOUR)];
    const off = (broken: Broken, on = db) => detachNumber({ ...ENV, ...watchedCuts(env.CUTS, broken) }, on, BY, { accountId: 'acc-1', discordId: ONE }, NOW);

    test('記録に書けなければ・記録の入れ物が、全部落ちていれば、投げて、何も変えない。記録も、前のまま', async () => {
      await before();
      await changesNothing(() => expect(off({ note: 'fails' })).rejects.toThrow());
      await changesNothing(() => expect(off({ note: 'fails', drop: 'fails', list: 'fails' })).rejects.toThrow());
    });

    test('記録に書けたのに、答えが返らなければ、投げて、共有のデータを変えない。書けた記録は、残さない', async () => {
      await before();
      const data = await snapshot(db);
      await expect(off({ note: 'late' })).rejects.toThrow();
      expect(await snapshot(db)).toStrictEqual(data);
      expect(await cuts()).toStrictEqual(MATCHED);
    });

    test('共有のデータの、どの文が落ちても、投げて、何も変わらない。書いた記録は、残さない', async () => {
      await before();
      const data = await snapshot(db);
      for (let n = 0; n < 6; n++) {
        await expect(off({}, breaking(db, n))).rejects.toThrow();
        expect(await snapshot(db), String(n)).toStrictEqual(data);
        expect(await cuts(), String(n)).toStrictEqual(MATCHED);
      }
      expect(await detach(NOW)).toHaveProperty('detached');
    });

    test('共有のデータは変わったのに、答えが返らなければ、投げる。外れていて、記録も、残る', async () => {
      await before();
      const lost: SharedDb = { prepare: (sql) => db.prepare(sql), batch: async (statements) => (await db.batch(statements), Promise.reject(new Error('data lost'))) };
      await expect(off({}, lost)).rejects.toThrow('data lost');
      expect([(await row())?.discord_id, await cuts()]).toStrictEqual(['moved:acc-1', [cut('suspend', THREE, NOW - 100), ...cutOff(NOW)]]);
      expect(await detach(NOW + 1)).toStrictEqual({ refused: 'detached' });
    });

    test('共有のデータは変わったのに、答えが返らず、そのあと、記録にも書けなくなっても、外した記録は、残る', async () => {
      await before();
      const { CUTS, broken } = watchedCuts(env.CUTS);
      const lost: SharedDb = { prepare: (sql) => db.prepare(sql), batch: async (statements) => (await db.batch(statements), (broken.note = 'fails'), Promise.reject(new Error('data lost'))) };
      await expect(detachNumber({ ...ENV, CUTS }, lost, BY, { accountId: 'acc-1', discordId: ONE }, NOW)).rejects.toThrow('data lost');
      expect([(await row())?.discord_id, await cuts()]).toStrictEqual(['moved:acc-1', [cut('suspend', THREE, NOW - 100), ...cutOff(NOW)]]);
    });

    const MEANWHILE: readonly { readonly name: string; readonly work: () => Promise<unknown>; readonly why: string; readonly left: readonly Cut[] }[] = [
      { name: 'ほかの操作が、もう外していた', work: () => detach(NOW - 9), why: 'detached', left: [cut('suspend', THREE, NOW - 100), ...cutOff(NOW - 9)] },
      { name: 'ほかの操作が、外して、別の番号を付けていた', work: async () => (await detach(NOW - 9), attach(NOW - 8)), why: 'changed', left: [cut('suspend', THREE, NOW - 100), cut('suspend', ONE, NOW - 9), cut('number-detach', 'acc-1', NOW - 8)] },
      { name: 'ほかの操作が、外して、止めを外し、もっと後の時刻で、同じ番号を付け直していた', work: async () => (await detach(NOW - 9), await lift(ENV, db, BY, ONE, NOW), attach(NOW + 5, ONE)), why: 'changed', left: [cut('suspend', THREE, NOW - 100), cut('number-detach', 'acc-1', NOW + 5)] },
      { name: '席だけになっていた', work: () => db.prepare(`UPDATE accounts SET reserved_at = 1, admitted_at = NULL`).run(), why: 'seat', left: MATCHED },
      { name: '消し始めた', work: () => erasing(), why: 'erasing', left: MATCHED },
      { name: '同じ時刻に、別の期限で止めて、消し始めた', work: async () => (await suspend(ENV, db, BY, ONE, NOW + 2 * HOUR, NOW), erasing()), why: 'erasing', left: [...MATCHED.slice(0, 2), cut('suspend', ONE, NOW, NOW + 2 * HOUR)] },
      { name: '消し始めて、止めの期限も過ぎた', work: async () => (await erasing(), db.prepare(`UPDATE suspensions SET ends_at = ? WHERE discord_id = ?`).bind(NOW - 1, ONE).run()), why: 'erasing', left: MATCHED.slice(0, 2) },
      { name: 'アカウントが、消えていた', work: () => db.prepare(`DELETE FROM accounts`).run(), why: 'gone', left: [cut('suspend', THREE, NOW - 100), cut('suspend', ONE, NOW - 50, NOW + HOUR)] },
      { name: '止めが、外れて、アカウントも消えていた', work: async () => (await lift(ENV, db, BY, ONE, NOW), db.prepare(`DELETE FROM accounts`).run()), why: 'gone', left: [cut('suspend', THREE, NOW - 100)] },
    ];
    test.each(MEANWHILE)('見てから書くまでに、$name：$why。書いた記録は残さず、共有のデータにある跡の分だけになる。そのあとに置いた控えも、消さない', async ({ work, why, left }) => {
      await before();
      expect(await off({}, racing(db, async () => (await work(), invite(db, BY, ONE, NOW))))).toStrictEqual({ refused: why });
      expect(await cuts()).toStrictEqual(left);
      expect((await listInvitations(db, BY)).invitations.map((one) => one.discordId)).toStrictEqual([ONE]);
    });

    // いま書いた記録が、前からの記録を書き換えていて、共有のデータには、その跡が、もう無いことがある。
    test.each<{ readonly name: string; readonly sql: string; readonly broken: Broken }>([
      { name: '前の時点に戻っている', sql: `UPDATE pulse SET at = at - 1`, broken: {} },
      { name: '中身を失っている', sql: `DELETE FROM pulse`, broken: {} },
      { name: '戻っているかを、読めない', sql: `SELECT 1`, broken: { seen: 'fails' } },
    ])('$name：外せなくても、書いた記録を、消さない（当て直すと、外れる）', async ({ sql, broken }) => {
      await before();
      await beat(ENV, db, NOW - 10, false);
      await db.prepare(sql).run();
      await expect(off(broken, breaking(db, 0))).rejects.toThrow();
      expect(await cuts()).toStrictEqual([cut('suspend', THREE, NOW - 100), ...cutOff(NOW)]);
    });

    test('外せなかったあと、記録を合わせ直せなくても、訳を返す（残った記録は、外した向き）', async () => {
      await before();
      for (const broken of [{ drop: 'fails' }, { list: 'fails' }] as const) {
        expect(await off(broken, racing(db, () => erasing()))).toStrictEqual({ refused: 'erasing' });
        expect(await cuts()).toStrictEqual([cut('suspend', THREE, NOW - 100), ...cutOff(NOW)]);
        await db.prepare(`DELETE FROM withdrawals`).run();
      }
    });
  });

  test('同時に、いくつ来ても、外すのは1つ。記録の時刻は、行の時刻と、同じ', async () => {
    await personOf(db, 'acc-1', ONE);
    const got = await Promise.all(Array.from({ length: 5 }, (_, i) => detach(NOW + i)));
    expect(got.filter((one) => 'detached' in one)).toHaveLength(1);
    const at = (await row())?.renumbered_at ?? 0;
    expect(await cuts()).toStrictEqual(cutOff(at));
    expect(await count('admin_log')).toBe(1);
  });

  test('外す → 付ける → 外す、のくり返し：番号を替えた時刻は、必ず大きくなる（同じ時刻・前の時刻で押しても）。記録は、最後に外した時刻', async () => {
    await personOf(db, 'acc-1', ONE);
    const times: number[] = [];
    for (const [now, number, next] of [[NOW, ONE, TWO], [NOW, TWO, THREE], [NOW - 9, THREE, '500000000000000004']] as const) {
      const off = await detach(now, 'acc-1', number);
      const on = await attach(now, next);
      if (!('detached' in off) || !('attached' in on)) throw new Error('not renumbered');
      times.push(off.detached.at, on.attached.at);
    }
    expect(times).toStrictEqual([NOW, NOW + 1, NOW + 2, NOW + 3, NOW + 4, NOW + 5]);
    expect(await row()).toMatchObject({ discord_id: '500000000000000004', renumbered_at: NOW + 5 });
    expect((await cuts()).filter((one) => one.kind === 'number-detach')).toStrictEqual([cut('number-detach', 'acc-1', NOW + 4)]);
  });
});

describe('付ける（attachNumber）', () => {
  beforeEach(async () => {
    await runnerPerson(db, 'acc-1', ONE, 'Aki');
    await detach(NOW);
  });

  test('その番号の人は、鍵なしで、前からのアカウントに入る。その番号の控えだけが消える。履歴に1行。切ったものの記録は、そのまま', async () => {
    for (const number of [TWO, THREE]) await invite(db, BY, number, NOW);
    expect(await attach(NOW + 1)).toStrictEqual({ attached: { at: NOW + 1, withdrawing: null } });
    expect(await row()).toStrictEqual({ discord_id: TWO, admitted_at: 1, renumbered_at: NOW + 1 });
    expect(await comes(TWO, NOW + 2)).toStrictEqual({ accountId: 'acc-1' });
    expect(await comes(ONE, NOW + 2, { keyed: true })).toBe('suspended');
    expect((await listInvitations(db, BY)).invitations.map((one) => one.discordId)).toStrictEqual([THREE]);
    expect(await all(`SELECT at, actor, account_id, discord_id FROM admin_log WHERE action = 'number-attach'`)).toStrictEqual([{ at: NOW + 1, actor: BY.account, account_id: 'acc-1', discord_id: TWO }]);
    expect(await cuts()).toStrictEqual(cutOff(NOW));
    expect((await listDetached(db, BY)).total).toBe(0);
  });

  test('退会の予約があれば、答えに出る。付いた人が、ログインして、取り消せる', async () => {
    await db.prepare(`INSERT INTO withdrawals (account_id, requested_at, due_at) VALUES ('acc-1', 1, 2)`).run();
    expect(await attach(NOW + 1)).toStrictEqual({ attached: { at: NOW + 1, withdrawing: { requestedAt: 1, dueAt: 2 } } });
  });

  test('前の番号：止めを外すまで、付けられない。外せば、付け直せる', async () => {
    await changesNothing(async () => expect(await attach(NOW + 1, ONE)).toStrictEqual({ refused: 'suspended' }));
    expect(await lift(ENV, db, BY, ONE, NOW + 2)).toBe(true);
    expect(await attach(NOW + 3, ONE)).toHaveProperty('attached');
    expect(await comes(ONE, NOW + 4)).toStrictEqual({ accountId: 'acc-1' });
  });

  const REFUSED: readonly { readonly why: string; readonly before: () => Promise<unknown>; readonly accountId?: string }[] = [
    { why: 'gone', before: () => Promise.resolve(), accountId: 'acc-none' },
    { why: 'erasing', before: () => erasing() },
    { why: 'not-detached', before: () => personOf(db, 'acc-3', THREE), accountId: 'acc-3' },
    { why: 'taken', before: () => personOf(db, 'acc-2', TWO) },
    { why: 'seat', before: () => seatOf(TWO) },
    { why: 'suspended', before: () => suspend(ENV, db, BY, TWO, NOW + HOUR, NOW) },
  ];
  test.each(REFUSED)('$why：訳を返す。何も変えない（その番号の控えも、残る）', async ({ why, before, accountId = 'acc-1' }) => {
    await invite(db, BY, TWO, NOW);
    await before();
    await changesNothing(async () => expect(await attach(NOW + 1, TWO, accountId)).toStrictEqual({ refused: why }));
  });

  test('期限の過ぎた止めは、付けるのを、止めない', async () => {
    await suspend(ENV, db, BY, TWO, NOW + 5, NOW);
    expect(await attach(NOW + 4)).toStrictEqual({ refused: 'suspended' });
    expect(await attach(NOW + 5)).toHaveProperty('attached');
  });

  test('どの文が落ちても、何も変わらない', async () => {
    await invite(db, BY, TWO, NOW);
    for (let n = 0; n < 4; n++) await changesNothing(() => expect(attach(NOW + 1, TWO, 'acc-1', breaking(db, n))).rejects.toThrow());
  });

  describe('新しい番号の人の、はじめてのログインと、重なるとき', () => {
    test.each(ENTRANCE_MODES)('%s：先にログインした人のアカウントがあれば、付けない（taken）。先に付いていれば、その人は、付いたアカウントに入り、もう1つは出来ない', async (mode) => {
      expect(await attach(NOW + 1, TWO, 'acc-1', racing(db, () => comes(TWO, NOW + 1, { mode, keyed: true })))).toStrictEqual({ refused: 'taken' });
      expect([(await row())?.discord_id, await count('accounts')]).toStrictEqual(['moved:acc-1', 2]);
      await db.prepare(`DELETE FROM accounts WHERE id <> 'acc-1'`).run();
      // 「アカウントが無い」と見てから、作るまでに、付いた。
      expect(await comes(TWO, NOW + 2, { mode, keyed: true }, racing(db, () => attach(NOW + 2)))).toStrictEqual({ accountId: 'acc-1' });
      expect(await createAccount(db, mode, { discordId: TWO, name: 'someone' }, true, NOW + 3)).toBe('acc-1');
      expect([await count('accounts'), await count('applications'), (await row())?.admitted_at]).toStrictEqual([1, 0, 1]);
    });
  });
});

describe('外れているあいだ', () => {
  test('入室の申請は、通らない（一覧には、印つきで出る）。断ることは、できる。付ければ、通る', async () => {
    const id = await createAccount(db, 'approval', { discordId: ONE, name: 'runner.one' }, true, NOW);
    await invite(db, BY, ONE, NOW);
    await detach(NOW + 1, id);
    expect(await listApplications(db, BY)).toStrictEqual({ applications: [{ accountId: id, discordId: null, detached: true, discordName: 'runner.one', appliedAt: NOW, invited: false }], total: 1 });
    await changesNothing(async () => expect(await grant(ENV, db, BY, id, NOW + 2)).toBe(false));
    await attach(NOW + 3, TWO, id);
    expect(await grant(ENV, db, BY, id, NOW + 4)).toBe(true);
    expect((await listMembers(db, BY)).members).toStrictEqual([{ accountId: id, discordId: TWO, detached: false, admittedAt: NOW + 4 }]);
    await detach(NOW + 5, id, TWO);
    expect((await listMembers(db, BY)).members).toStrictEqual([{ accountId: id, discordId: null, detached: true, admittedAt: NOW + 4 }]);
    expect(await revoke(ENV, db, BY, id, NOW + 6)).toBe(true);
    await db.prepare(`INSERT INTO applications (account_id, discord_name, applied_at) VALUES (?, '', 1)`).bind(id).run();
    expect(await refuse(db, BY, id, NOW + 7)).toBe(true);
  });

  test('待っている記録の申請は、確認待ちに出ず、承認できない。付ければ、また出て、承認できる', async () => {
    const me = await runnerPerson(db, 'acc-1', ONE, 'Aki');
    const id = await sent(db, me);
    await detach(NOW + 1);
    // 前の番号の止めを外しても、同じ。
    await lift(ENV, db, BY, ONE, NOW + 1);
    expect((await listWaiting(db, BY, null, NOW + 2)).total).toBe(0);
    expect(await approve(db, id, 1, NOW + 2)).toBe(false);
    await attach(NOW + 3);
    expect((await listWaiting(db, BY, null, NOW + 4)).waiting.map((one) => one.id)).toStrictEqual([id]);
    expect(await approve(db, id, 1, NOW + 4)).toBe(true);
  });

  test('代わりに置く相手にならない：前の番号は、止まっている。止めを外して、控えに入れれば、別の席になる', async () => {
    await runnerPerson(db, 'acc-1', ONE, 'Aki');
    await detach(NOW);
    const place = (discordId: string, now: number) => placeRecord(db, BY, { discordId, name: nameLike('Other'), content: bareLike().content }, now);
    await invite(db, BY, ONE, NOW);
    expect(await place(ONE, NOW + 1)).toStrictEqual({ refused: 'suspended' });
    await lift(ENV, db, BY, ONE, NOW + 2);
    const done = await place(ONE, NOW + 3);
    expect('placed' in done && [done.placed.seat, done.placed.accountId === 'acc-1']).toStrictEqual([true, false]);
  });

  test('止めている番号の一覧では、前の番号に、アカウントが付かない', async () => {
    await personOf(db, 'acc-1', ONE);
    await detach(NOW);
    expect((await listSuspensions(db, BY, NOW + 1)).suspensions).toStrictEqual([{ discordId: ONE, suspendedAt: NOW, endsAt: null, accountId: null }]);
  });

  test('一覧（listDetached）：外した順に、走者（無ければ、null）と、外した時刻。消し始めたものは、出ない', async () => {
    expect(await listDetached(db, BY)).toStrictEqual({ detached: [], total: 0 });
    await runnerPerson(db, 'acc-1', ONE, 'Aki');
    await personOf(db, 'acc-2', TWO);
    await runnerPerson(db, 'acc-3', THREE, 'Ume');
    await detach(NOW + 2);
    await detach(NOW + 1, 'acc-2', TWO);
    await detach(NOW + 3, 'acc-3', THREE);
    await erasing('acc-3');
    const { detached: found, total } = await listDetached(db, BY);
    expect(found.map((one) => [one.accountId, one.runner?.name.romaji ?? null, one.detachedAt])).toStrictEqual([['acc-2', null, NOW + 1], ['acc-1', 'Aki', NOW + 2]]);
    expect(total).toBe(2);
  });

  test('外す前に見た値で、続けて来た要求：申請は入り直らず、退会の予約は入る（一覧に出て、管理者が、取り消せる）', async () => {
    const id = await createAccount(db, 'approval', { discordId: ONE, name: 'runner.one' }, true, NOW);
    await refuse(db, BY, id, NOW);
    const me = await readSession(db, await startSession(db, id, EPOCH, NOW), EPOCH, NOW);
    if (me === null) throw new Error('not signed in');
    // 「アカウントがある」と見たあと、申請を入れ直す前に、外れた（前の番号の止めを、外したあとでも）。
    let once = false;
    const between: SharedDb = { batch: (statements) => db.batch(statements), prepare: (sql) => (sql.startsWith('INSERT INTO applications') ? { ...db.prepare(sql), bind: (...values: unknown[]) => ({ run: async () => (once ||= (await detach(NOW + 1, id), await lift(ENV, db, BY, ONE, NOW + 1)), db.prepare(sql).bind(...values).run()) }) } as unknown as ReturnType<SharedDb['prepare']> : db.prepare(sql)) };
    expect(await comes(ONE, NOW + 1, { keyed: true }, between)).toStrictEqual({ accountId: id });
    expect([once, isDetached((await row(id))?.discord_id ?? ''), await count('applications')]).toStrictEqual([true, true, 0]);
    // 引いたアカウントの番号だけでは、ログインは出来ない。
    await expect(startSession(db, id, EPOCH, NOW + 2, ONE)).rejects.toThrow('the session was not started');
    expect(await count('sessions')).toBe(0);
    await requestWithdrawal(ENV, db, me, NOW + 2);
    expect((await listDetached(db, BY)).detached[0]?.withdrawing).not.toBeNull();
    expect(await cancelWithdrawalOf(ENV, db, BY, id, NOW + 3)).toBe(true);
  });
});

test('外れているアカウントの `discord_id`：Discord の番号には、ならない（numberIn は、null）。式と、読む側は、同じ答え', async () => {
  await personOf(db, 'acc-1', ONE);
  await personOf(db, 'acc-2', TWO);
  await db.prepare(`UPDATE accounts SET discord_id = ${movedNumber('id')} WHERE id = 'acc-1'`).run();
  const rows = (await all(`SELECT id, discord_id, ${detached('a')} AS off FROM accounts AS a ORDER BY id`)) as { discord_id: string; off: number }[];
  expect(rows.map((one) => [one.off === 1, isDetached(one.discord_id), numberIn(one.discord_id)])).toStrictEqual([[true, true, null], [false, false, TWO]]);
  expect(rows[0]?.discord_id).not.toMatch(/^\d/);
});

test('記録が無くても、共有のデータの跡から、入れ直せる（refillCuts）：外した時刻で。付けたあとなら、付けた時刻で', async () => {
  await personOf(db, 'acc-1', ONE);
  await detach(NOW);
  await forgetCuts();
  await refillCuts(env, db, NOW + 1);
  expect(await cuts()).toStrictEqual(cutOff(NOW));
  await attach(NOW + 2);
  await refillCuts(env, db, NOW + 3);
  expect(await cuts()).toStrictEqual([cut('suspend', ONE, NOW), cut('number-detach', 'acc-1', NOW + 2)]);
});
