import { type RecordContent, recordContentSchema } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { cancelWithdrawal, requestWithdrawal, WITHDRAW_WAIT_MS } from '../account/withdrawal.ts';
import { invite, refuse, revoke } from '../admin/admission.ts';
import { QUIET_WATCH } from '../catalog/fake-source.ts';
import { arrive } from '../login/accounts.ts';
import type { Account } from '../login/session.ts';
import { readSession, startSession } from '../login/session.ts';
import { approve, bareLike, BY, contentLike, EPOCH, forgetRecords, nameLike, NOW } from '../records/fake-records.ts';
import { amendRequest, eraseRecord } from '../records/moderate.ts';
import { eraseSeat, listSeats, placeRecord } from '../records/place.ts';
import { listWaiting } from '../records/review.ts';
import { shownRecord } from '../records/shown.ts';
import { runScheduled } from '../scheduled.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { emptyShared, forgetBackups, watchedBackups } from './fake-backups.ts';
import { forgetCuts, restore, snapshot } from './fake-cuts.ts';
import { beat } from './pulse.ts';
import { type Applied, reapplyCuts } from './reapply.ts';
import { prepareRollback, restoreBackup, takeNow } from './restore.ts';

// 席と、代わりに置いた記録（DK-0150・DK-0151）を、前の時点に戻す：操作する → 戻す → 当て直す、の通し。戻し方は、4つ
// （巻き戻す・戻す前の写し無しで巻き戻す・週ごとの写しから・中身を失ったあとに写しから）。

const db: SharedDb = env.DB;
const HOUR = 60 * 60 * 1000;
const OPEN = { DB: env.DB, USER: env.USER, CUTS: env.CUTS, BACKUPS: env.BACKUPS, ...QUIET_WATCH };
const HALTED = { ...OPEN, HALT: 'site' };
const [THEN, LATER, READY, BACK] = [NOW + HOUR, NOW + 2 * HOUR, NOW + 5 * HOUR, NOW + 6 * HOUR];
const [SEAT, OTHER] = ['300000000000000001', '300000000000000002'];
/** 取り込む記録の、広い形：古い決まり・走った日なし・YouTube でない動画・編成なし。 */
const WIDE: RecordContent = recordContentSchema.parse({ ...bareLike().content, rules: { kind: 'legacy', label: 'NMG' }, gameVersion: null, date: null, video: { kind: 'link', url: 'https://clips.twitch.tv/one' } });

const WAYS = ['rewind', 'rewind-bare', 'copy', 'copy-lost'] as const;
type Way = (typeof WAYS)[number];
/** 戻す前の姿（写し）が、あるか。 */
const knows = (way: Way) => way === 'rewind' || way === 'copy';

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
const invited = async () => (await db.prepare(`SELECT discord_id FROM invitations`).all()).results.length;

describe.each(WAYS)('戻し方：%s', (way) => {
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

test('席でない人が、退会して消えたあとから、いた時点へ：番号は、外さない。その番号の控えも、残る', async () => {
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('account-old', ?, ?, ?)`).bind(SEAT, NOW, NOW).run();
  expect(await beat(OPEN, db, THEN, true)).toBe('level');
  const then = await snapshot(db);
  await requestWithdrawal(OPEN, db, (await readSession(db, await startSession(db, 'account-old', EPOCH, NOW), EPOCH, NOW)) as Account, LATER - WITHDRAW_WAIT_MS);
  await runScheduled(OPEN, LATER);
  expect(await db.prepare(`SELECT id FROM accounts`).first()).toBeNull();
  await restore(db, then);
  expect(await reapplyCuts(HALTED, BY, true, BACK)).toMatchObject({ changed: { erase: 1 } });
  expect((await db.prepare(`SELECT id, discord_id FROM accounts`).all()).results).toStrictEqual([{ id: 'account-old', discord_id: SEAT }]);
  expect(await invited()).toBe(1);
});
