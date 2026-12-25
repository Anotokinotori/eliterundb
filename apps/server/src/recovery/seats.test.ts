import { type RecordContent, recordContentSchema } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { cancelWithdrawal, requestWithdrawal, WITHDRAW_WAIT_MS } from '../account/withdrawal.ts';
import { invite, listMembers, refuse, revoke } from '../admin/admission.ts';
import { lift, listSuspensions } from '../admin/measures.ts';
import { attachNumber, detachNumber, listDetached } from '../admin/numbers.ts';
import { QUIET_WATCH } from '../catalog/fake-source.ts';
import { arrive } from '../login/accounts.ts';
import { type Account, readSession, startSession } from '../login/session.ts';
import { approve, bareLike, BY, contentLike, EPOCH, forgetRecords, nameLike, NOW, personOf, published, runnerPerson, sent } from '../records/fake-records.ts';
import { amendRequest, eraseRecord } from '../records/moderate.ts';
import { eraseSeat, listSeats, placeRecord } from '../records/place.ts';
import { listWaiting } from '../records/review.ts';
import { shownRecord } from '../records/shown.ts';
import { runScheduled } from '../scheduled.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { emptyShared, forgetBackups, watchedBackups } from './fake-backups.ts';
import { type CutKind, listCuts, refillCuts } from './cuts.ts';
import { forgetCuts, restore, snapshot } from './fake-cuts.ts';
import { beat } from './pulse.ts';
import { type Applied, reapplyCuts } from './reapply.ts';
import { lookAt, prepareRollback, restoreBackup, takeNow } from './restore.ts';

// 席と、代わりに置いた記録（DK-0153・DK-0154）・Discord の番号の付け替え（DK-0155）を、前の時点に戻す：操作する → 戻す → 当て直す、の通し。
// 戻し方は、4つ（巻き戻す・戻す前の写し無しで巻き戻す・週ごとの写しから・中身を失ったあとに写しから）。

const db: SharedDb = env.DB;
const HOUR = 60 * 60 * 1000;
const [SEAT, OTHER] = ['300000000000000001', '300000000000000002'];
/** 取り込む記録の、広い形：古い決まり・走った日なし・YouTube でない動画・編成なし。 */
const WIDE: RecordContent = recordContentSchema.parse({ ...bareLike().content, rules: { kind: 'legacy', label: 'NMG' }, gameVersion: null, date: null, video: { kind: 'link', url: 'https://clips.twitch.tv/one' } });
const OPEN = { DB: env.DB, USER: env.USER, CUTS: env.CUTS, BACKUPS: env.BACKUPS, ...QUIET_WATCH };
const HALTED = { ...OPEN, HALT: 'site' };
/** 覚えるとき・そのあとに操作するとき・戻す支度をするとき・当て直すとき。 */
const [THEN, LATER, READY, BACK] = [NOW + HOUR, NOW + 2 * HOUR, NOW + 5 * HOUR, NOW + 6 * HOUR];

const WAYS = ['rewind', 'rewind-bare', 'copy', 'copy-lost'] as const;
type Way = (typeof WAYS)[number];
/** 戻す前の姿（写し）が、あるか。 */
const knows = (way: Way): boolean => way === 'rewind' || way === 'copy';

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  for (const table of ['pulse', 'invitations']) await db.prepare(`DELETE FROM ${table}`).run();
  await forgetCuts();
  await forgetBackups();
  await invite(db, BY, SEAT, NOW);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await migrate(db);
});

/** いまの姿を覚え、`work` をして、覚えた姿に戻して、当て直す。 */
async function backAfter(way: Way, work: () => Promise<unknown>): Promise<Applied> {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  if (way === 'copy' || way === 'copy-lost') {
    await runScheduled(OPEN, THEN);
    await work();
    expect(await beat(OPEN, db, READY - 1, true)).toBe('level');
    if (way === 'copy-lost') await emptyShared(db);
    const done = await restoreBackup(HALTED, BY, { takenAt: THEN, anyway: way === 'copy-lost' }, BACK);
    if (done === null || !('applied' in done)) throw new Error(JSON.stringify(done));
    return done.applied;
  }
  expect(await beat(OPEN, db, THEN, true)).toBe('level');
  const then = await snapshot(db);
  await work();
  expect(await beat(OPEN, db, READY - 1, true)).toBe('level');
  if (way === 'rewind') expect(await prepareRollback(HALTED, BY, THEN, READY)).toStrictEqual({ noted: true, before: READY });
  await restore(db, then);
  const applied = await reapplyCuts(HALTED, BY, way === 'rewind-bare', BACK);
  if (applied === null || 'refused' in applied) throw new Error(`not applied: ${JSON.stringify(applied)}`);
  return applied;
}
async function placed(content: RecordContent = bareLike().content, now = NOW, discordId = SEAT) {
  const done = await placeRecord(db, BY, { discordId, name: nameLike('Aki'), content }, now);
  if (!('placed' in done)) throw new Error(done.refused);
  return done.placed;
}
const comes = (keyed: boolean, now: number, discordId = SEAT) => arrive(db, 'approval', { discordId, name: 'someone' }, { keyed, halted: false }, now);
/** 席を、もう1つ作る（別の人の、別の記録）。 */
async function besides() {
  await invite(db, BY, OTHER, NOW);
  return placed(bareLike({ video: 'video000002' }).content, NOW, OTHER);
}
const seats = async () => (await listSeats(db, BY)).seats.map((seat) => [seat.accountId, seat.discordId, seat.records, seat.requests]);
/** 控えのある番号（どの試験でも、`SEAT` の控えは、はじめから入れてある）。 */
const asked = async () => (await db.prepare(`SELECT discord_id FROM invitations ORDER BY discord_id`).all<{ discord_id: string }>()).results.map((one) => one.discord_id);
const invited = async () => (await asked()).length;

describe.each(WAYS)('席。戻し方：%s', (way) => {
  test('席と記録があった時点へ：席のまま。記録も、見えたまま。はじめてのログインには、鍵が要る', async () => {
    const one = await placed();
    await backAfter(way, () => Promise.resolve());
    expect(await seats()).toStrictEqual([[one.accountId, SEAT, 1, 0]]);
    expect(await shownRecord(db, one.id)).not.toBeNull();
    expect(await comes(false, BACK + 1)).toBe('key-needed');
    expect(await comes(true, BACK + 1)).toStrictEqual({ accountId: one.accountId });
  });

  test('席だった時点へ、本人が、ログインしたあとから：戻す前の写しがあれば、席でない（鍵なしで、入れる）。無ければ、席のまま（鍵を出せば、同じ番号で入れる）', async () => {
    const one = await placed();
    await backAfter(way, () => comes(true, LATER));
    expect(await seats()).toStrictEqual(knows(way) ? [] : [[one.accountId, SEAT, 1, 0]]);
    expect(await comes(false, BACK + 1)).toStrictEqual(knows(way) ? { accountId: one.accountId } : 'key-needed');
    expect(await comes(true, BACK + 1)).toStrictEqual({ accountId: one.accountId });
    expect(await shownRecord(db, one.id)).not.toBeNull();
  });

  test('席だった時点へ、2人が、ログインして、断られたあとから：戻す前の写しがあれば、どちらも、席に戻さない。無ければ、席のまま', async () => {
    const both = [[SEAT, await placed()], [OTHER, await besides()]] as const;
    await backAfter(way, async () => {
      for (const [discordId, { accountId }] of both) {
        await comes(true, LATER, discordId);
        expect(await refuse(db, BY, accountId, LATER)).toBe(true);
      }
    });
    expect(new Set(await seats())).toStrictEqual(new Set(knows(way) ? [] : both.map(([discordId, { accountId }]) => [accountId, discordId, 1, 0])));
    for (const [discordId, { accountId }] of both) expect(await comes(false, BACK + 1, discordId)).toStrictEqual(knows(way) ? { accountId } : 'key-needed');
  });

  test('席だった時点へ、2人が、入ったあとに、許可を取り消されてから：写しが無くても、どちらも、席に戻さない。鍵を出しても、許可は、付かない', async () => {
    const both = [[SEAT, await placed()], [OTHER, await besides()]] as const;
    const enters = (discordId: string, now: number) => arrive(db, 'token', { discordId, name: 'someone' }, { keyed: true, halted: false }, now);
    await backAfter(way, async () => {
      for (const [discordId, { accountId }] of both) {
        await enters(discordId, LATER);
        expect(await revoke(OPEN, db, BY, accountId, LATER + 1)).toBe(true);
      }
    });
    expect(await seats()).toStrictEqual([]);
    for (const [discordId, { accountId, id }] of both) {
      expect(await enters(discordId, BACK + 1)).toStrictEqual({ accountId });
      expect(await shownRecord(db, id)).not.toBeNull();
    }
    expect((await db.prepare(`SELECT admitted_at FROM accounts`).all()).results).toStrictEqual([{ admitted_at: null }, { admitted_at: null }]);
  });

  test('席だけの行に、許可の取り消しを押しても、何も変わらない。戻したあとも、席のまま（はじめてのログインには、鍵が要る）', async () => {
    const one = await placed();
    await backAfter(way, async () => expect(await revoke(OPEN, db, BY, one.accountId, LATER)).toBe(false));
    expect(await seats()).toStrictEqual([[one.accountId, SEAT, 1, 0]]);
    expect(await comes(false, BACK + 1)).toBe('key-needed');
  });

  test('席だった時点へ、本人が、ログインして、退会を選んだあとから：写しが無くても、席に戻さない。取り消したあとも、鍵なしで入れる', async () => {
    const one = await placed();
    const accountOf = async (now: number) => (await readSession(db, await startSession(db, one.accountId, EPOCH, now), EPOCH, now)) as Account;
    await backAfter(way, async () => {
      await comes(true, LATER);
      await requestWithdrawal(OPEN, db, await accountOf(LATER), LATER);
    });
    expect([await seats(), await comes(false, BACK)]).toStrictEqual([[], { accountId: one.accountId }]);
    expect(await cancelWithdrawal(OPEN, db, await accountOf(BACK), BACK)).toBe(true);
    expect([await seats(), await comes(false, BACK)]).toStrictEqual([[], { accountId: one.accountId }]);
    expect(await shownRecord(db, one.id)).not.toBeNull();
    // 取り消したあとの記録だけが残っていても、同じ。
    await db.prepare(`UPDATE accounts SET reserved_at = 1`).run();
    await db.prepare(`DELETE FROM applications`).run();
    expect(await seats()).toHaveLength(1);
    await reapplyCuts(HALTED, BY, false, BACK + 1);
    expect(await seats()).toStrictEqual([]);
  });

  test('置く前へ：戻す前の写しがあれば、席のまま、記録は、待っている申請で戻る（広い形の中身も）。一覧に出て、承認すると、同じ番号で見える', async () => {
    const made: Awaited<ReturnType<typeof placed>>[] = [];
    await backAfter(way, async () => {
      for (const content of [WIDE, contentLike({ conditions: { food: true }, team: null }).content]) made.push(await placed(content, LATER));
    });
    const [wide, known] = made;
    if (wide === undefined || known === undefined) throw new Error('not placed');
    if (!knows(way)) {
      expect([await seats(), await invited()]).toStrictEqual([[], 1]);
      return;
    }
    expect(await seats()).toStrictEqual([[wide.accountId, SEAT, 0, 2]]);
    expect(await eraseSeat(OPEN, db, BY, wide.accountId, BACK)).toStrictEqual({ refused: 'in-use' });
    expect(await comes(false, BACK)).toBe('key-needed');
    const { waiting } = await listWaiting(db, BY, null, BACK);
    expect(waiting.map((one) => one.id).sort()).toStrictEqual([wide.id, known.id].sort());
    // 編成の分からない申請も、分からないまま、直せる。
    const teamless = recordContentSchema.parse({ ...contentLike({ conditions: { food: true }, team: null }).content, gameVersion: '6.5' });
    const { revision } = waiting.find((one) => one.id === known.id) ?? { revision: 0 };
    expect(await amendRequest(db, BY, { id: known.id, revision }, teamless, BACK)).toStrictEqual({ amended: { revision: revision + 1 } });
    for (const one of (await listWaiting(db, BY, null, BACK)).waiting) expect(await approve(db, one.id, one.revision, BACK + 1), one.id).toBe(true);
    expect((await shownRecord(db, wide.id))?.content).toStrictEqual(WIDE);
    expect((await shownRecord(db, known.id))?.runners).toStrictEqual([wide.runner]);
    expect(await seats()).toStrictEqual([[wide.accountId, SEAT, 2, 0]]);
  });

  test('席があった時点へ、席を消して、作り直したあとから：前の席は、消え始める。作り直した席は、写しがあれば、戻る', async () => {
    const one = await placed();
    let again = '';
    await backAfter(way, async () => {
      await eraseRecord(OPEN, db, BY, one.id, LATER);
      expect(await eraseSeat(OPEN, db, BY, one.accountId, LATER)).toStrictEqual({ erased: true });
      again = (await placed(WIDE, LATER + 1)).accountId;
    });
    expect(again).not.toBe(one.accountId);
    expect(await shownRecord(db, one.id)).toBeNull();
    expect(await seats()).toStrictEqual(knows(way) ? [[again, SEAT, 0, 1]] : []);
    // 同じ番号に、もう1度、入れて、置ける（写しが無ければ、新しい席）。
    await invite(db, BY, SEAT, BACK);
    const next = await placed(contentLike().content, BACK);
    expect([next.accountId === again, next.accountId === one.accountId]).toStrictEqual([knows(way), false]);
    await runScheduled(OPEN, BACK + HOUR);
    expect((await db.prepare(`SELECT id, discord_id FROM accounts`).all()).results).toStrictEqual([{ id: next.accountId, discord_id: SEAT }]);
    expect(await shownRecord(db, next.id)).not.toBeNull();
  });

  test('席だった時点へ、本人が、ログインして、退会して消えたあとから：戻ってこない。控えも、残らない', async () => {
    const one = await placed();
    await backAfter(way, async () => {
      await comes(true, LATER);
      const account = (await readSession(db, await startSession(db, one.accountId, EPOCH, LATER), EPOCH, LATER)) as Account;
      await requestWithdrawal(OPEN, db, account, LATER - WITHDRAW_WAIT_MS);
      // この回に取る写しを、足し直しに使わせない（戻す前の写し無しで戻す組）。
      if (way === 'rewind-bare') await expect(runScheduled({ ...OPEN, BACKUPS: watchedBackups(env.BACKUPS, { visit: 'fails' }) }, LATER + 1)).rejects.toThrow();
      else await runScheduled(OPEN, LATER + 1);
      expect(await db.prepare(`SELECT id FROM accounts`).first()).toBeNull();
    });
    expect([await shownRecord(db, one.id), await seats(), await invited()]).toStrictEqual([null, [], 0]);
    expect(await comes(false, BACK)).toBe('key-needed');
    await runScheduled(OPEN, BACK + HOUR);
    expect(await db.prepare(`SELECT id FROM accounts`).first()).toBeNull();
  });
});

test('席を置く前へ、席があったときの写しから：そのあとに消した席は、足し直しても、番号が外れている。本人が来ても、消える行には入らず、同じ番号に、また置ける', async () => {
  expect(await beat(OPEN, db, THEN, true)).toBe('level');
  const then = await snapshot(db);
  const one = await placed(WIDE, LATER);
  expect(await takeNow(OPEN, BY, LATER + 1)).toHaveProperty('takenAt');
  await eraseRecord(OPEN, db, BY, one.id, LATER + 2);
  expect(await eraseSeat(OPEN, db, BY, one.accountId, LATER + 2)).toStrictEqual({ erased: true });
  await restore(db, then);
  expect(await reapplyCuts(HALTED, BY, false, BACK)).toMatchObject({ returned: 1, requests: 0 });
  expect([await comes(false, BACK), await seats(), await invited()]).toStrictEqual(['key-needed', [], 0]);
  await invite(db, BY, SEAT, BACK);
  const next = await placed(WIDE, BACK);
  await runScheduled(OPEN, BACK + HOUR);
  expect((await db.prepare(`SELECT id, discord_id FROM accounts`).all()).results).toStrictEqual([{ id: next.accountId, discord_id: SEAT }]);
});

test('席でない人が、退会して消えたあとから、いた時点へ：番号が外れ、その番号の控えも、消える。同じ番号の人は、消える行には入らない', async () => {
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('account-old', ?, ?, ?)`).bind(SEAT, NOW, NOW).run();
  expect(await beat(OPEN, db, THEN, true)).toBe('level');
  const then = await snapshot(db);
  await requestWithdrawal(OPEN, db, (await readSession(db, await startSession(db, 'account-old', EPOCH, NOW), EPOCH, NOW)) as Account, LATER - WITHDRAW_WAIT_MS);
  await runScheduled(OPEN, LATER);
  expect(await db.prepare(`SELECT id FROM accounts`).first()).toBeNull();
  await restore(db, then);
  expect(await reapplyCuts(HALTED, BY, true, BACK)).toMatchObject({ changed: { erase: 1 } });
  expect((await db.prepare(`SELECT id, discord_id FROM accounts`).all()).results).toStrictEqual([{ id: 'account-old', discord_id: 'seat:account-old' }]);
  expect([await invited(), await comes(false, BACK)]).toStrictEqual([0, 'key-needed']);
});

// ここから、番号の付け替え（DK-0155）。
const [ONE, TWO, THREE] = ['300000000000000003', '300000000000000004', '300000000000000005'];
async function detach(discordId: string, now: number, accountId = 'acc-1') {
  const done = await detachNumber(OPEN, db, BY, { accountId, discordId }, now);
  if (!('detached' in done)) throw new Error(done.refused);
  return done.detached.at;
}
async function attach(discordId: string, now: number, accountId = 'acc-1') {
  const done = await attachNumber(db, BY, { accountId, discordId }, now);
  if (!('attached' in done)) throw new Error(done.refused);
  return done.attached.at;
}
const arrives = (discordId: string, now: number, keyed = false) => arrive(db, 'approval', { discordId, name: 'someone' }, { keyed, halted: false }, now);
/** 覚えたあとに、来た人。 */
const joins = (id: string, discordId: string) => db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?1, ?2, ?3, ?3)`).bind(id, discordId, LATER).run();
const numbers = async () => Object.fromEntries((await db.prepare(`SELECT id, discord_id FROM accounts ORDER BY id`).all<{ id: string; discord_id: string }>()).results.map((one) => [one.id, one.discord_id]));
const off = async () => (await listDetached(db, BY)).detached.map((one) => one.accountId);
const stopped = async (now: number) => (await listSuspensions(db, BY, now)).suspensions.map((one) => one.discordId).sort();
const accountOf = async (id: string, now: number) => (await readSession(db, await startSession(db, id, EPOCH, now), EPOCH, now)) as Account;
const changedIn = (applied: Applied) => Object.fromEntries(Object.entries(applied.changed).filter(([, n]) => n > 0)) as Partial<Record<CutKind, number>>;
/** 復元の様子（操作盤が、写しと、今を、比べる口）の、番号の違い。写しが無い戻し方では、null。 */
const compared = async () => {
  const seen = await lookAt(HALTED, BY, undefined, BACK + 1);
  return seen.differences === null ? null : seen.differences.numbers;
};

test('居なかった時点へ、番号を外す前の写しから：足し直した人からも、番号が外れ、前の番号の控えも、残らない', async () => {
  for (const number of [ONE, TWO]) await invite(db, BY, number, NOW);
  expect(await beat(OPEN, db, THEN, true)).toBe('level');
  const then = await snapshot(db);
  await joins('acc-1', ONE);
  expect(await takeNow(OPEN, BY, LATER)).toHaveProperty('takenAt');
  await detach(ONE, LATER + 1);
  await restore(db, then);
  expect(await reapplyCuts(HALTED, BY, false, BACK)).toMatchObject({ returned: 1, changed: { 'number-detach': 1, suspend: 1 } });
  expect([await numbers(), await stopped(BACK), await asked()]).toStrictEqual([{ 'acc-1': 'moved:acc-1' }, [ONE], [SEAT, TWO]]);
});

describe.each(WAYS)('番号の付け替え。戻し方：%s', (way) => {
  test('外す前へ：外れる。前の番号の人は、入れない。記録は、見えたまま。待っている申請は、承認できない。付ければ、入れて、承認できる', async () => {
    const me = await runnerPerson(db, 'acc-1', ONE, 'Aki');
    const [shown, waiting] = [await published(db, me), await sent(db, me, bareLike({ video: 'video000002' }))];
    expect(changedIn(await backAfter(way, () => detach(ONE, LATER)))).toMatchObject({ 'number-detach': 1, suspend: 1 });
    expect([await numbers(), await stopped(BACK), await arrives(ONE, BACK, true)]).toStrictEqual([{ 'acc-1': 'moved:acc-1' }, [ONE], 'suspended']);
    expect(await shownRecord(db, shown)).not.toBeNull();
    expect((await listWaiting(db, BY, null, BACK)).total).toBe(0);
    const seen = (await db.prepare(`SELECT revision FROM record_requests WHERE id = ?`).bind(waiting).first<{ revision: number }>())?.revision ?? 0;
    expect(await approve(db, waiting, seen, BACK)).toBe(false);
    await attach(TWO, BACK + 1);
    expect(await arrives(TWO, BACK + 2)).toStrictEqual({ accountId: 'acc-1' });
    // 写しが無ければ、待っている申請は、空になっている（DK-0134）。
    expect(await approve(db, waiting, seen, BACK + 2)).toBe(knows(way));
  });

  test('外す前へ、付けたあとから：外れるまで。付けた番号の人も、前の番号の人も、このアカウントに入れない。写しがあれば、付いていた番号が分かる。付け直せば、もう1度当て直しても、外れない', async () => {
    await personOf(db, 'acc-1', ONE);
    await backAfter(way, async () => (await detach(ONE, LATER), attach(TWO, LATER + 1)));
    expect([await numbers(), await off(), await arrives(ONE, BACK, true), await arrives(TWO, BACK)]).toStrictEqual([{ 'acc-1': 'moved:acc-1' }, ['acc-1'], 'suspended', 'key-needed']);
    if (knows(way)) expect(await compared()).toStrictEqual({ changed: [{ accountId: 'acc-1', before: TWO, now: null }], total: 1 });
    const at = await attach(TWO, BACK + 2);
    expect(changedIn((await reapplyCuts(HALTED, BY, true, BACK + 3)) as Applied)).not.toHaveProperty('number-detach');
    expect(await numbers()).toStrictEqual({ 'acc-1': TWO });
    // 時刻で動く処理が、付けた時刻を、記録に足したあとでも、同じ。
    await refillCuts(env, db, BACK + 4);
    expect((await listCuts(env)).filter((cut) => cut.kind === 'number-detach').map((cut) => cut.at)).toStrictEqual([at]);
    expect(changedIn((await reapplyCuts(HALTED, BY, true, BACK + 5)) as Applied)).not.toHaveProperty('number-detach');
    expect(await numbers()).toStrictEqual({ 'acc-1': TWO });
  });

  test('外れていた時点へ、付けたあとから：外れたまま。付いたあとの時点へ：付いたまま。その時点へ、また外したあとから：外れる', async () => {
    for (const [id, number] of [['acc-1', ONE], ['acc-2', TWO], ['acc-3', THREE]] as const) await personOf(db, id, number);
    const next = (n: number) => `40000000000000000${n}`;
    await detach(ONE, NOW + 1, 'acc-1');
    for (const [id, number, to] of [['acc-2', TWO, next(2)], ['acc-3', THREE, next(3)]] as const) {
      await detach(number, NOW + 1, id);
      await attach(to, NOW + 2, id);
      await invite(db, BY, to, NOW + 3);
    }
    await backAfter(way, async () => {
      await attach(next(1), LATER, 'acc-1');
      await detach(next(3), LATER, 'acc-3');
    });
    expect(await numbers()).toStrictEqual({ 'acc-1': 'moved:acc-1', 'acc-2': next(2), 'acc-3': 'moved:acc-3' });
    expect(await stopped(BACK)).toStrictEqual([ONE, TWO, THREE, next(3)]);
    expect(await asked()).toStrictEqual([SEAT, next(2)]);
    if (knows(way)) expect(await compared()).toStrictEqual({ changed: [{ accountId: 'acc-1', before: next(1), now: null }], total: 1 });
  });

  test('まちがえて外し、止めを外して、前の番号を付け直したあとから：外す前へ戻すと、外れるが、前の番号は、止まっていない。付け直せる', async () => {
    await personOf(db, 'acc-1', ONE);
    await backAfter(way, async () => {
      await detach(ONE, LATER);
      await lift(OPEN, db, BY, ONE, LATER + 1);
      await attach(ONE, LATER + 2);
    });
    expect([await numbers(), await stopped(BACK), await arrives(ONE, BACK)]).toStrictEqual([{ 'acc-1': 'moved:acc-1' }, [], 'key-needed']);
    if (knows(way)) expect(await compared()).toStrictEqual({ changed: [{ accountId: 'acc-1', before: ONE, now: null }], total: 1 });
    await attach(ONE, BACK + 2);
    expect(await arrives(ONE, BACK + 3)).toStrictEqual({ accountId: 'acc-1' });
  });

  test('居なかった時点へ：戻す前の写しがあれば、足し直す。外れていた人は、外れたまま、付いていた人は、その番号で', async () => {
    const [off1, on] = ['acc-off', 'acc-on'];
    await backAfter(way, async () => {
      for (const [id, number] of [[off1, ONE], [on, TWO]] as const) await joins(id, number);
      await detach(ONE, LATER, off1);
      await detach(TWO, LATER, on);
      await attach(THREE, LATER + 1, on);
    });
    expect(await numbers()).toStrictEqual(knows(way) ? { [off1]: `moved:${off1}`, [on]: THREE } : {});
    expect(await stopped(BACK)).toStrictEqual([ONE, TWO]);
    if (!knows(way)) return;
    expect((await db.prepare(`SELECT id, renumbered_at FROM accounts ORDER BY id`).all()).results).toStrictEqual([{ id: off1, renumbered_at: LATER }, { id: on, renumbered_at: LATER + 1 }]);
    expect(await arrives(THREE, BACK)).toStrictEqual({ accountId: on });
    expect((await listMembers(db, BY)).total).toBe(0);
  });

  test('外したあとに、退会して消えた人の、いた時点へ：外れていて、待たずに消える。前の番号の止めは、そのまま、控えは、残らない', async () => {
    await personOf(db, 'acc-1', ONE);
    await invite(db, BY, ONE, NOW);
    await backAfter(way, async () => {
      await requestWithdrawal(OPEN, db, await accountOf('acc-1', NOW), LATER - WITHDRAW_WAIT_MS);
      await detach(ONE, LATER - 1);
      await runScheduled(OPEN, LATER);
      expect([await numbers(), await asked()]).toStrictEqual([{}, [SEAT]]);
    });
    expect(await off()).toStrictEqual([]);
    expect((await numbers())['acc-1'] ?? 'none').not.toBe(ONE);
    expect([await arrives(ONE, BACK, true), await stopped(BACK)]).toStrictEqual(['suspended', [ONE]]);
    await runScheduled(OPEN, BACK + HOUR);
    expect([await numbers(), await stopped(BACK + HOUR), await asked()]).toStrictEqual([{}, [ONE], [SEAT]]);
  });

  test('退会して消えた人の番号を、同じ人の新しいアカウント・付け替えた先のアカウントが、使っているとき：前のアカウントは、その番号を手放す', async () => {
    for (const [id, number] of [['acc-old', ONE], ['acc-gone', TWO], ['acc-1', THREE]] as const) await personOf(db, id, number);
    await backAfter(way, async () => {
      for (const id of ['acc-old', 'acc-gone']) await requestWithdrawal(OPEN, db, await accountOf(id, NOW), LATER - WITHDRAW_WAIT_MS);
      await runScheduled(OPEN, LATER);
      await joins('acc-new', ONE);
      await detach(THREE, LATER + 1);
      await attach(TWO, LATER + 2);
    });
    const left = await numbers();
    expect(Object.entries(left).filter(([id]) => id === 'acc-old' || id === 'acc-gone').map(([, number]) => number).filter((number) => !number.startsWith('seat:'))).toStrictEqual([]);
    expect([left['acc-1'], left['acc-new']]).toStrictEqual(['moved:acc-1', knows(way) ? ONE : undefined]);
    // 付け替えた先の番号は、待たずに、付け直せる。
    await attach(TWO, BACK + 1);
    expect(await arrives(TWO, BACK + 2)).toStrictEqual({ accountId: 'acc-1' });
    await runScheduled(OPEN, BACK + HOUR);
    expect(await numbers()).toStrictEqual({ 'acc-1': TWO, ...(knows(way) ? { 'acc-new': ONE } : {}) });
  });

  test('席だった時点へ、本人が、ログインして、番号を外したあとから：席に戻さない。付けたあとは、鍵なしで入れる', async () => {
    await invite(db, BY, ONE, NOW);
    const done = await placeRecord(db, BY, { discordId: ONE, name: nameLike('Aki'), content: bareLike().content }, NOW);
    if (!('placed' in done)) throw new Error(done.refused);
    const { accountId, id } = done.placed;
    await backAfter(way, async () => (await arrives(ONE, LATER, true), detach(ONE, LATER + 1, accountId)));
    expect([(await listSeats(db, BY)).total, await numbers(), await off()]).toStrictEqual([0, { [accountId]: `moved:${accountId}` }, [accountId]]);
    await attach(TWO, BACK, accountId);
    expect(await arrives(TWO, BACK + 1)).toStrictEqual({ accountId });
    expect(await shownRecord(db, id)).not.toBeNull();
  });

  test('断られた操作のあとから：どの行も、戻した時点のまま（席・外れている人・行の無い番号・違う番号）', async () => {
    await invite(db, BY, ONE, NOW);
    const seat = await placeRecord(db, BY, { discordId: ONE, name: nameLike('Aki'), content: bareLike().content }, NOW);
    if (!('placed' in seat)) throw new Error(seat.refused);
    for (const [id, number] of [['acc-off', TWO], ['acc-1', THREE]] as const) await personOf(db, id, number);
    await detach(TWO, NOW, 'acc-off');
    const before = await numbers();
    await backAfter(way, async () => {
      const refused = async (accountId: string, discordId: string) => detachNumber(OPEN, db, BY, { accountId, discordId }, LATER);
      expect([await refused(seat.placed.accountId, ONE), await refused('acc-off', TWO), await refused('acc-off', 'moved:acc-off'), await refused('acc-1', '400000000000000009'), await refused('acc-none', '400000000000000009')].map((one) => ('refused' in one ? one.refused : 'done'))).toStrictEqual(['seat', 'detached', 'detached', 'changed', 'gone']);
      // 入室の許可は、外れているアカウントからも、取り消せる。席からは、何も変わらない。
      expect([await revoke(OPEN, db, BY, 'acc-off', LATER), await revoke(OPEN, db, BY, 'acc-off', LATER + 1), await revoke(OPEN, db, BY, seat.placed.accountId, LATER)]).toStrictEqual([true, false, false]);
    });
    expect([await numbers(), await stopped(BACK), (await listSeats(db, BY)).total, await off()]).toStrictEqual([before, [TWO], 1, ['acc-off']]);
    expect((await listMembers(db, BY)).members.map((one) => one.accountId)).toStrictEqual(['acc-1']);
    expect(await arrives(ONE, BACK)).toBe('key-needed');
    await attach('400000000000000007', BACK, 'acc-off');
    expect((await listMembers(db, BY)).members.map((one) => one.accountId)).toStrictEqual(['acc-1']);
  });

  test('退会の予約があるまま外れて、付いた人が取り消したあとから、外す前へ：予約も、取り消しも、本人が置いたとおり', async () => {
    await personOf(db, 'acc-1', ONE);
    await requestWithdrawal(OPEN, db, await accountOf('acc-1', NOW), NOW);
    await backAfter(way, async () => {
      await detach(ONE, LATER);
      await attach(TWO, LATER + 1);
      expect(await cancelWithdrawal(OPEN, db, await accountOf('acc-1', LATER + 2), LATER + 2)).toBe(true);
    });
    expect((await listDetached(db, BY)).detached.map((one) => [one.accountId, one.withdrawing])).toStrictEqual([['acc-1', null]]);
  });
});
