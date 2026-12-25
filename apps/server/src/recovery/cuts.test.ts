import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { cancelWithdrawal, requestWithdrawal, WITHDRAW_WAIT_MS } from '../account/withdrawal.ts';
import { grant, revoke } from '../admin/admission.ts';
import { lift, suspend } from '../admin/measures.ts';
import { cancelWithdrawalOf } from '../admin/withdrawals.ts';
import { stopsBy } from '../fake-stops.ts';
import type { Admin } from '../login/admin.ts';
import type { Insider } from '../login/admit.ts';
import { readSession, startSession } from '../login/session.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { userStore, type UserStores } from '../user/stores.ts';
import { type Cut, CUT_KEEP_MS, type CutBindings, type CutKind, dropCut, listCuts, mustNote, NOTE_WAIT_MS, noteCut, refillCuts, sweepCuts } from './cuts.ts';
import { restore, snapshot, watchedCuts } from './fake-cuts.ts';

// 切ったもの・消したものの記録（DK-0083）への道と、書く所。記録の入れ物も、共有のデータも、試験の実行環境の、本物。
// 当て直しは、reapply.test.ts と restore.test.ts。

const real: SharedDb = env.DB;
const BY = { account: 'acc-admin' } as Admin;
const EPOCH = '2026-01-01';
const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
const ONE = '700000000000000001';
const cut = (kind: CutKind, id: string, at: number, until: number | null = null): Cut => ({ kind, id, at, until });
const cuts = async (): Promise<Cut[]> => [...(await listCuts(env))];
const account = (id: string, discordId: string, admittedAt: number | null) => real.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, ?, 1, ?)`).bind(id, discordId, admittedAt).run();
const applied = (id: string) => real.prepare(`INSERT INTO applications (account_id, discord_name, applied_at) VALUES (?, '', 1)`).bind(id).run();
const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => undefined);
/** ログインした人（ログインの確かめが作った値）。 */
async function signedIn(id: string, now: number): Promise<Insider> {
  const seen = await readSession(real, await startSession(real, id, EPOCH, now), EPOCH, now);
  if (seen === null) throw new Error('not signed in');
  return seen as Insider;
}
/** 共有のデータを変えるたびに、`happened` に書き留める。`fails` なら、変えずに落ちる。 */
function watchedDb(happened: string[], fails = false): SharedDb {
  const change = <T>(run: () => Promise<T>): Promise<T> => {
    happened.push('data');
    return fails ? Promise.reject(new Error('data failed')) : run();
  };
  return {
    prepare: (sql) => {
      const statement = real.prepare(sql);
      if (!/^\s*DELETE FROM withdrawals/.test(sql)) return statement;
      return { ...statement, bind: (...values) => {
        const bound = statement.bind(...values);
        // 取引に入れる文は、そのまま。じかに呼ぶ文（本人の取り消し）だけを、書き留める。
        const first = bound.first.bind(bound);
        bound.first = (() => change(() => first())) as typeof bound.first;
        return bound;
      } };
    },
    batch: (statements) => change(() => real.batch(statements)),
  };
}

beforeAll(async () => {
  await migrate(real);
});

beforeEach(async () => {
  for (const table of ['accounts', 'suspensions', 'admin_log']) await real.prepare(`DELETE FROM ${table}`).run();
  await env.CUTS.get(env.CUTS.idFromName('cuts')).sweep(Number.MAX_SAFE_INTEGER, 0);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('残す長さは、42日。共有のデータの巻き戻し（7日）・利用者ごとの入れ物の巻き戻し（30日）・週ごとの写し（35日）の、どれよりも長い', () => {
  expect(CUT_KEEP_MS).toBe(42 * DAY);
  expect(CUT_KEEP_MS).toBeGreaterThan(Math.max(7, 30, 35) * DAY);
});

describe('書けないとき', () => {
  test('落ちたら、引き直して、1回だけ、やり直す。答えだけが失われたときも、2度入って、同じ', async () => {
    const seen = watchedCuts(env.CUTS, { note: 'late' });
    const error = quiet();
    await noteCut(seen, cut('revoke', 'a', NOW));
    expect(seen.happened).toStrictEqual(['cuts note', 'cuts note']);
    expect(await cuts()).toStrictEqual([cut('revoke', 'a', NOW)]);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]?.[0]).toBe('cut log failed');
  });

  test('止める操作の側（noteCut・dropCut）は、投げない。縛りが無くても。落ちたことは、決まった語で、記録に出す', async () => {
    const error = quiet();
    const seen = watchedCuts(env.CUTS, { note: 'fails', drop: 'fails' });
    for (const bindings of [seen, {}, undefined]) {
      await expect(noteCut(bindings, cut('revoke', 'a', NOW))).resolves.toBeUndefined();
      await expect(dropCut(bindings, 'admission', 'a', NOW)).resolves.toBeUndefined();
    }
    expect(error).toHaveBeenCalledTimes(6);
    expect(new Set(error.mock.calls.map((call) => call[0] as string))).toStrictEqual(new Set(['cut log failed']));
  });

  test('止める操作の側は、答えが返らなくても、決めた時間で、先へ進む。間に合ったときは、待たない', async () => {
    const error = quiet();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let done = false;
    const waiting = noteCut(watchedCuts(env.CUTS, { note: 'hangs' }), cut('revoke', 'a', NOW)).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(NOTE_WAIT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await waiting;
    expect(done).toBe(true);
    expect(error).toHaveBeenCalledTimes(1);
    await noteCut(env, cut('revoke', 'b', NOW));
    expect(vi.getTimerCount()).toBe(0);
    expect(NOTE_WAIT_MS).toBe(3000);
  });

  test('消す側（mustNote）は、投げる。読む・掃除も、投げる。入れるものが無ければ、呼ばない', async () => {
    const seen = watchedCuts(env.CUTS, { note: 'fails', list: 'fails', sweep: 'fails' });
    await mustNote(seen, []);
    expect(seen.happened).toStrictEqual([]);
    for (const bindings of [seen, {}, undefined]) {
      await expect(mustNote(bindings, [cut('erase', 'a', NOW)])).rejects.toThrow();
      await expect(listCuts(bindings)).rejects.toThrow();
      await expect(sweepCuts(bindings, NOW)).rejects.toThrow();
    }
  });
});

/** 操作ごとの、書く順と、残る記録。`before` は、操作の前の様子を作る。 */
type Case = { readonly name: string; readonly before?: () => Promise<unknown>; readonly run: (bindings: CutBindings, db: SharedDb) => Promise<unknown>; readonly order: 'log first' | 'data first'; readonly left: readonly Cut[]; readonly kept: readonly Cut[] };
const CASES: readonly Case[] = [
  { name: '入室の許可を取り消す', before: () => account('a', ONE, 1), run: (c, db) => revoke(c, db, BY, 'a', NOW), order: 'log first', left: [cut('revoke', 'a', NOW)], kept: [] },
  {
    name: '申請を通す',
    before: async () => {
      await account('a', ONE, null);
      await applied('a');
      await mustNote(env, [cut('revoke', 'a', NOW - 5)]);
    },
    run: (c, db) => grant(c, db, BY, 'a', NOW),
    order: 'data first',
    left: [],
    kept: [cut('revoke', 'a', NOW - 5)],
  },
  { name: '利用を止める', run: (c, db) => suspend(c, db, BY, ONE, NOW + 9, NOW), order: 'log first', left: [cut('suspend', ONE, NOW, NOW + 9)], kept: [] },
  { name: '止めを外す', before: () => suspend(env, real, BY, ONE, null, NOW - 5), run: (c, db) => lift(c, db, BY, ONE, NOW), order: 'data first', left: [], kept: [cut('suspend', ONE, NOW - 5)] },
  { name: '退会の予約を置く', before: () => account('a', ONE, 1), run: async (c, db) => requestWithdrawal(c, db, await signedIn('a', NOW), NOW), order: 'log first', left: [cut('withdraw', 'a', NOW, NOW + WITHDRAW_WAIT_MS)], kept: [] },
  {
    name: '退会の予約を取り消す（本人）',
    before: async () => {
      await account('a', ONE, 1);
      await requestWithdrawal(env, real, await signedIn('a', NOW - 5), NOW - 5);
    },
    run: async (c, db) => cancelWithdrawal(c, db, await signedIn('a', NOW), NOW),
    order: 'data first',
    left: [cut('stay', 'a', NOW)],
    kept: [cut('withdraw', 'a', NOW - 5, NOW - 5 + WITHDRAW_WAIT_MS)],
  },
  {
    name: '退会の予約を取り消す（管理者）',
    before: async () => {
      await account('a', ONE, 1);
      await requestWithdrawal(env, real, await signedIn('a', NOW - 5), NOW - 5);
    },
    run: (c, db) => cancelWithdrawalOf(c, db, BY, 'a', NOW),
    order: 'data first',
    left: [cut('stay', 'a', NOW)],
    kept: [cut('withdraw', 'a', NOW - 5, NOW - 5 + WITHDRAW_WAIT_MS)],
  },
];

describe('書く順：切る操作は、記録が先。戻す操作は、記録が後', () => {
  test.each(CASES)('$name：順と、残る記録', async ({ before, run, order, left }) => {
    await before?.();
    const seen = watchedCuts(env.CUTS);
    expect(await run(seen, watchedDb(seen.happened))).not.toBe(false);
    const first = seen.happened.findIndex((what) => what.startsWith('cuts'));
    expect(seen.happened.filter((what) => what === 'data')).toHaveLength(1);
    expect(first < seen.happened.indexOf('data') ? 'log first' : 'data first').toBe(order);
    expect(await cuts()).toStrictEqual(left);
  });

  test.each(CASES)('$name：共有のデータを変える所で落ちたら、投げる。切る操作は、記録が残り、戻す操作は、前の記録が残る', async ({ before, run, order, left, kept }) => {
    await before?.();
    await expect(run(watchedCuts(env.CUTS), watchedDb([], true))).rejects.toThrow('data failed');
    expect(await cuts()).toStrictEqual(order === 'log first' ? left : kept);
  });

  test.each(CASES)('$name：記録に書けなくても、操作は、そのとおりに効く（切れる・戻る）', async ({ before, run, kept }) => {
    const error = quiet();
    await before?.();
    const fine = await snapshot(real);
    await run(env, real);
    const wanted = await snapshot(real);
    await env.CUTS.get(env.CUTS.idFromName('cuts')).sweep(Number.MAX_SAFE_INTEGER, 0);
    await mustNote(env, kept);
    await restore(real, fine);
    await run(watchedCuts(env.CUTS, { note: 'fails', drop: 'fails' }), real);
    const got = await snapshot(real);
    // ログインの行（合言葉が、毎回違う）と、履歴の行の番号と、一覧の印（変わるたびに、でたらめな値になる）のほかは、同じ。
    const shape = (taken: typeof got) => taken.map(([name, rows]) => [name, name === 'sessions' || name === 'shown_mark' ? rows.length : rows.map(({ id, ...rest }) => (name === 'admin_log' ? rest : { id, ...rest }))]);
    expect(shape(got)).toStrictEqual(shape(wanted));
    expect(await cuts()).toStrictEqual(kept);
    expect(error).toHaveBeenCalledTimes(1);
  });
});

describe('書く所の、細かい所', () => {
  test('何も戻さなかった操作（申請が無い・止めていない・予約が無い）は、前の記録を、変えない', async () => {
    await account('a', ONE, null);
    const before = [cut('revoke', 'a', NOW), cut('suspend', ONE, NOW), cut('withdraw', 'a', NOW, NOW + 9)];
    await mustNote(env, before);
    expect(await grant(env, real, BY, 'a', NOW + 1)).toBe(false);
    expect(await lift(env, real, BY, ONE, NOW + 1)).toBe(false);
    expect(await cancelWithdrawal(env, real, await signedIn('a', NOW), NOW + 1)).toBe(false);
    expect(await cancelWithdrawalOf(env, real, BY, 'a', NOW + 1)).toBe(false);
    expect(await cuts()).toHaveLength(3);
    expect(await cuts()).toStrictEqual(expect.arrayContaining(before));
  });

  test('期限が、今より先でない止めは、記録にも入れない。ログインの確かめが作った値でない人の退会も、入れない', async () => {
    expect(await suspend(env, real, BY, ONE, NOW, NOW)).toBe(false);
    await expect(requestWithdrawal(env, real, { id: 'a', admitted: true, suspended: false, withdrawing: null } as Insider, NOW)).rejects.toThrow('account is not verified');
    expect(await cuts()).toStrictEqual([]);
  });

  test('外すのと、止め直すのが重なって、止め直した記録が先に入っても、外す操作は、それを消さない（消すのは、外した止めまで）', async () => {
    await suspend(env, real, BY, ONE, null, NOW);
    // 止め直す操作が、記録を入れたところで、外す操作が、始まって、終わる。
    await mustNote(env, [cut('suspend', ONE, NOW + 1, NOW + 9)]);
    expect(await lift(env, real, BY, ONE, NOW + 2)).toBe(true);
    expect(await cuts()).toStrictEqual([cut('suspend', ONE, NOW + 1, NOW + 9)]);
  });

  test('通すのと、取り消すのが重なって、あとの取り消しの記録が先に入っても、通す操作は、それを消さない（消すのは、通した時刻まで）', async () => {
    await account('a', ONE, null);
    await applied('a');
    await mustNote(env, [cut('revoke', 'a', NOW + 1)]);
    expect(await grant(env, real, BY, 'a', NOW)).toBe(true);
    expect(await cuts()).toStrictEqual([cut('revoke', 'a', NOW + 1)]);
  });

  test('いくつも重なった操作でも、共有のデータで切れている人の記録が、無いままにならない（入れ直しのあとに、見る）', async () => {
    for (let i = 0; i < 8; i++) {
      const [suspends, lifts] = [suspend(env, real, BY, ONE, null, NOW + i * 2), lift(env, real, BY, ONE, NOW + i * 2 + 1)];
      await Promise.all(i % 2 === 0 ? [suspends, lifts] : [lifts, suspends]);
      await refillCuts(env, real, NOW + i * 2 + 1);
      const stopped = (await real.prepare(`SELECT discord_id FROM suspensions`).all()).results.length > 0;
      if (stopped) expect(await cuts(), String(i)).toHaveLength(1);
    }
  });
});

describe('サーバーの写しを消す予約（user/stores.ts）', () => {
  let run = 0;
  const insider = async (): Promise<Insider> => {
    run += 1;
    await account(`copy-${run}`, ONE, 1);
    return signedIn(`copy-${run}`, Date.now());
  };

  test('置く：記録が、先。取り消す：予約を取り消したあとに、記録を消す', async () => {
    const me = await insider();
    const store = userStore(env, me, stopsBy());
    const { requestedAt } = await store.eraseCopy();
    const [noted, ...rest] = await cuts();
    expect(rest).toStrictEqual([]);
    expect(noted).toStrictEqual(cut('copy-erase', me.id, noted?.at ?? 0));
    expect(noted?.at).toBeLessThanOrEqual(requestedAt);
    expect(await store.keepCopy()).toBe(true);
    expect(await cuts()).toStrictEqual([]);
    expect(await store.keepCopy()).toBe(false);
  });

  test('もう予約があるときに、もう1度置いても、記録は、その予約の時刻。取り消せば、残らない', async () => {
    const me = await insider();
    const store = userStore(env, me, stopsBy());
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    const first = await store.eraseCopy();
    clock.mockReturnValue(start + 60_000);
    expect(await store.eraseCopy()).toStrictEqual(first);
    expect(await cuts()).toStrictEqual([cut('copy-erase', me.id, start)]);
    expect(await store.keepCopy()).toBe(true);
    expect(await cuts()).toStrictEqual([]);
  });

  test('予約を読んでから置くまでのあいだに、別の所から置かれた・取り消された：記録は、出来た予約の時刻までで、無くならない', async () => {
    const me = await insider();
    const start = Date.now();
    const clock = vi.spyOn(Date, 'now');
    /** 読んだときの答えと、置いたときの答えを、別にした入れ物。読むあいだに、時計が 50 進む。 */
    const between = (seen: number | null, placed: number, meanwhile: () => Promise<void>) => {
      clock.mockReturnValue(start);
      const reservation = (at: number) => ({ requestedAt: at, dueAt: at + 1 });
      const stub = {
        listDevices: () => {
          clock.mockReturnValue(start + 50);
          return Promise.resolve({ devices: [], limit: 0, erasing: seen === null ? null : reservation(seen), heldSince: null });
        },
        eraseCopy: async () => {
          await meanwhile();
          return reservation(placed);
        },
      };
      return userStore({ ...env, USER: { idFromName: (name: string) => name, get: () => stub as unknown as ReturnType<UserStores['get']> } }, me, stopsBy());
    };
    // 無いのを見たあとに、別の所から、20 に置かれていた。
    expect((await between(null, start + 20, () => Promise.resolve()).eraseCopy()).requestedAt).toBe(start + 20);
    expect(await cuts()).toStrictEqual([cut('copy-erase', me.id, start)]);
    // あるのを見たあとに、別の所から取り消されて（その記録も、消えて）、新しい予約になった。
    expect((await between(start, start + 30, () => dropCut(env, 'copy', me.id, start)).eraseCopy()).requestedAt).toBe(start + 30);
    expect(await cuts()).toStrictEqual([cut('copy-erase', me.id, start + 30)]);
  });

  test('記録に書けなければ、投げて、予約を置かない。書けるようになったら、置ける', async () => {
    const me = await insider();
    await expect(userStore({ ...env, ...watchedCuts(env.CUTS, { note: 'fails' }) }, me, stopsBy()).eraseCopy()).rejects.toThrow();
    expect((await userStore(env, me, stopsBy()).listDevices()).erasing).toBeNull();
    expect((await userStore(env, me, stopsBy()).eraseCopy()).dueAt).toBeGreaterThan(Date.now());
  });

  test('取り消しは、記録を消せなくても、効く（記録は、残る）。別の所から置き直した予約の記録は、消さない', async () => {
    const error = quiet();
    const me = await insider();
    await userStore(env, me, stopsBy()).eraseCopy();
    expect(await userStore({ ...env, ...watchedCuts(env.CUTS, { drop: 'fails' }) }, me, stopsBy()).keepCopy()).toBe(true);
    expect(error).toHaveBeenCalledTimes(1);
    expect((await userStore(env, me, stopsBy()).listDevices()).erasing).toBeNull();
    expect(await cuts()).toHaveLength(1);
    await userStore(env, me, stopsBy()).eraseCopy();
    const later = cut('copy-erase', me.id, Date.now() + 60_000);
    await mustNote(env, [later]);
    expect(await userStore(env, me, stopsBy()).keepCopy()).toBe(true);
    expect(await cuts()).toStrictEqual([later]);
  });

  test('予約の時刻を読んだあとに、期限が来て、取り消せなかったら（写しは、消えた）、記録は、残る', async () => {
    const me = await insider();
    const noted = cut('copy-erase', me.id, NOW);
    await mustNote(env, [noted]);
    const erasing = { requestedAt: NOW, dueAt: NOW + 1 };
    const USER = { idFromName: (name: string) => name, get: () => ({ listDevices: () => Promise.resolve({ devices: [], limit: 0, erasing, heldSince: null }), keepCopy: () => Promise.resolve(false) }) as unknown as ReturnType<UserStores['get']> };
    expect(await userStore({ ...env, USER }, me, stopsBy()).keepCopy()).toBe(false);
    expect(await cuts()).toStrictEqual([noted]);
  });

  test('取り消して消す記録は、取り消した予約の時刻まで。それより新しいものは、取り消したときより前でも、残る', async () => {
    const me = await insider();
    const requestedAt = Date.now() - 1000;
    const erasing = { requestedAt, dueAt: requestedAt + 1 };
    const USER = { idFromName: (name: string) => name, get: () => ({ listDevices: () => Promise.resolve({ devices: [], limit: 0, erasing, heldSince: null }), keepCopy: () => Promise.resolve(true) }) as unknown as ReturnType<UserStores['get']> };
    for (const [at, left] of [[requestedAt, 0], [requestedAt + 1, 1]] as const) {
      await mustNote(env, [cut('copy-erase', me.id, at)]);
      expect(await userStore({ ...env, USER }, me, stopsBy()).keepCopy()).toBe(true);
      expect(await cuts()).toHaveLength(left);
    }
  });
});

describe('入れ直す（refillCuts）', () => {
  test('共有のデータに跡があって、記録に無いものを、足す（入室の取り消し・効いている止め・退会の予約）', async () => {
    await account('a', ONE, 1);
    await account('b', '700000000000000002', 1);
    const broken = watchedCuts(env.CUTS, { note: 'fails' });
    quiet();
    await revoke(broken, real, BY, 'a', NOW);
    await suspend(broken, real, BY, ONE, null, NOW + 1);
    await suspend(broken, real, BY, '700000000000000003', NOW + 9, NOW + 2);
    await requestWithdrawal(broken, real, await signedIn('b', NOW), NOW + 3);
    expect(await cuts()).toStrictEqual([]);
    const wanted = [cut('revoke', 'a', NOW), cut('suspend', ONE, NOW + 1), cut('suspend', '700000000000000003', NOW + 2, NOW + 9), cut('withdraw', 'b', NOW + 3, NOW + 3 + WITHDRAW_WAIT_MS)];
    await refillCuts(env, real, NOW + 4);
    expect(await cuts()).toStrictEqual(wanted);
    await refillCuts(env, real, NOW + 5);
    expect(await cuts()).toStrictEqual(wanted);
  });

  test('取り消したあとに、通し直した人・期限の過ぎた止め・残す長さより前のものは、入れない', async () => {
    await account('a', ONE, 1);
    await revoke(env, real, BY, 'a', NOW);
    await applied('a');
    await grant(env, real, BY, 'a', NOW + 1);
    await real.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES ('1', ?1, ?2), ('2', ?3, NULL)`).bind(NOW, NOW + 2, NOW + 2 - CUT_KEEP_MS).run();
    await account('b', '2', 1);
    await real.prepare(`INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) VALUES ('b', ?, ?, NULL)`).bind(NOW + 2 - CUT_KEEP_MS, NOW + 9).run();
    await real.prepare(`INSERT INTO admin_log (at, actor, action, account_id, discord_id, ends_at) VALUES (?, 'x', 'revoke', 'old', NULL, NULL)`).bind(NOW + 2 - CUT_KEEP_MS).run();
    await refillCuts(env, real, NOW + 2);
    expect(await cuts()).toStrictEqual([]);
    // もう1度、取り消せば、入る（1人に、1行。時刻は、あとのほう）。
    await revoke(env, real, BY, 'a', NOW + 3);
    await env.CUTS.get(env.CUTS.idFromName('cuts')).sweep(Number.MAX_SAFE_INTEGER, 0);
    await refillCuts(env, real, NOW + 4);
    expect(await cuts()).toStrictEqual([cut('revoke', 'a', NOW + 3)]);
  });

  test('番号を外した・付けた跡も、足す（その時刻で）。先に入っている、新しい記録は、変えない。残す長さより前のものは、入れない', async () => {
    for (const [id, number] of [['a', ONE], ['b', '2'], ['c', '3'], ['d', '4']] as const) await account(id, number, 1);
    for (const [id, at] of [['a', NOW], ['b', NOW + 1], ['c', NOW + 4 - CUT_KEEP_MS]] as const) await real.prepare(`UPDATE accounts SET renumbered_at = ? WHERE id = ?`).bind(at, id).run();
    await mustNote(env, [cut('number-detach', 'b', NOW + 2)]);
    await refillCuts(env, real, NOW + 4);
    expect(await cuts()).toStrictEqual([cut('number-detach', 'a', NOW), cut('number-detach', 'b', NOW + 2)]);
  });

  test('ほかの人を通しても、取り消した人の分は、入る。取り消した跡が、2つあれば、あとの時刻で、1行', async () => {
    await account('a', ONE, 1);
    await account('b', '2', null);
    await revoke(env, real, BY, 'a', NOW);
    await applied('b');
    await grant(env, real, BY, 'b', NOW + 1);
    await env.CUTS.get(env.CUTS.idFromName('cuts')).sweep(Number.MAX_SAFE_INTEGER, 0);
    await refillCuts(env, real, NOW + 2);
    expect(await cuts()).toStrictEqual([cut('revoke', 'a', NOW)]);
    await real.prepare(`INSERT INTO admin_log (at, actor, action, account_id, discord_id, ends_at) VALUES (?, 'x', 'revoke', 'a', NULL, NULL)`).bind(NOW + 3).run();
    await refillCuts(env, real, NOW + 4);
    expect(await cuts()).toStrictEqual([cut('revoke', 'a', NOW + 3)]);
  });

  test('共有のデータが、前の時点に戻っていても、記録を、消さず、弱めない（跡が無い・古い跡だけがある）', async () => {
    await account('a', ONE, 1);
    await requestWithdrawal(env, real, await signedIn('a', NOW), NOW);
    const reserved = await snapshot(real);
    await cancelWithdrawalOf(env, real, BY, 'a', NOW + 1);
    await revoke(env, real, BY, 'a', NOW + 2);
    await suspend(env, real, BY, ONE, null, NOW + 3);
    const before = await cuts();
    await restore(real, reserved);
    await refillCuts(env, real, NOW + 4);
    expect(await cuts()).toStrictEqual(before);
    expect(before.map((one) => one.kind)).toStrictEqual(['stay', 'revoke', 'suspend']);
    await mustNote(env, [cut('erase', 'a', NOW + 5)]);
    await refillCuts(env, real, NOW + 6);
    expect((await cuts()).map((one) => one.kind)).toStrictEqual(['revoke', 'suspend', 'erase']);
  });

  test('書けない・読めないときは、投げる', async () => {
    await suspend(env, real, BY, ONE, null, NOW);
    await expect(refillCuts(watchedCuts(env.CUTS, { note: 'fails' }), real, NOW + 1)).rejects.toThrow();
    await expect(refillCuts(env, { prepare: () => { throw new Error('data failed'); }, batch: () => Promise.reject(new Error('data failed')) }, NOW)).rejects.toThrow('data failed');
  });
});

test('掃除（sweepCuts）：残す長さの過ぎたものと、期限の過ぎた止めだけを、消す', async () => {
  await mustNote(env, [cut('revoke', 'old', NOW - CUT_KEEP_MS), cut('revoke', 'new', NOW - CUT_KEEP_MS + 1), cut('suspend', 'ended', NOW - 1, NOW), cut('suspend', 'going', NOW - 1, NOW + 1)]);
  await sweepCuts(env, NOW);
  expect((await cuts()).map((one) => one.id)).toStrictEqual(['new', 'going']);
});
