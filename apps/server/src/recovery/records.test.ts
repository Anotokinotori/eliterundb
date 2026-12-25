import { DAY_MS, RECORD_PARTS } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { requestWithdrawal, WITHDRAW_WAIT_MS } from '../account/withdrawal.ts';
import { QUIET_WATCH } from '../catalog/fake-source.ts';
import type { Insider } from '../login/admit.ts';
import { approve, bareLike, BY, contentLike, forgetRecords, freshKey, named, nameLike, NOW, personOf, published, racing, routeLike, runnerPerson, sent, VIDEO } from '../records/fake-records.ts';
import { eraseRecord, fixRecord, hideRecord, showRecord } from '../records/moderate.ts';
import { nameRunner } from '../records/names.ts';
import { listOwn, readOwn } from '../records/own.ts';
import { dailyLimit, setDailyLimit } from '../records/daily.ts';
import { addParts, DROP_WAIT_MS, dropRecord, narrowRecord, returnRecord } from '../records/published.ts';
import { cancelRequest, resend, type SentContent, sendFix, sendRecord } from '../records/requests.ts';
import { readForReview } from '../records/review.ts';
import { hideRecordsOf, listHiddenRunners, listRecordsOf, renameRunner } from '../records/runners.ts';
import { shownRecord, shownRoute, shownRunner } from '../records/shown.ts';
import { runScheduled } from '../scheduled.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { type Cut, type CutKind, listCuts, mustNote } from './cuts.ts';
import { forgetBackups } from './fake-backups.ts';
import { forgetCuts, restore, snapshot, type Snapshot, watchedCuts } from './fake-cuts.ts';
import { beat } from './pulse.ts';
import { type Applied, reapplyCuts } from './reapply.ts';
import { lookAt, prepareRollback, restoreBackup, takeNow } from './restore.ts';

// 公開する記録を、前の時点に戻す（DK-0134）：操作する → 前の時点に戻す → 当て直す、の通しを、記録の種類ごとに。操作は、本人のものも、管理者の
// ものも、本物の口。

const db: SharedDb = env.DB;
const HOUR = 60 * 60 * 1000;
const OPEN = { DB: env.DB, USER: env.USER, CUTS: env.CUTS, BACKUPS: env.BACKUPS, ...QUIET_WATCH };
const HALTED = { ...OPEN, HALT: 'site' };
/** 戻す先（印）・そのあとの操作・支度・当て直しの時刻。 */
const [THEN, LATER, READY, BACK] = [NOW + HOUR, NOW + 2 * HOUR, NOW + 5 * HOUR, NOW + 6 * HOUR];
const DUE = BACK + DROP_WAIT_MS;
const cut = (kind: CutKind, id: string, at: number): Cut => ({ kind, id, at, until: null });

let me: Insider;
let other: Insider;

beforeAll(async () => {
  await migrate(db);
});

beforeEach(async () => {
  await forgetRecords(db);
  for (const table of ['admin_log', 'pulse']) await db.prepare(`DELETE FROM ${table}`).run();
  await forgetCuts();
  await forgetBackups();
  me = await runnerPerson(db, 'acc-me', 'discord-me', 'Me');
  other = await runnerPerson(db, 'acc-other', 'discord-other', 'Other');
});

afterEach(() => {
  vi.restoreAllMocks();
});

type Applying = { readonly to?: () => Promise<unknown>; readonly prepared?: boolean; readonly anyway?: boolean };
/** いまの姿へ戻る：`work` をして、支度をして（`prepared`）、いまの姿に戻して、当て直す。 */
async function backAfter(work: () => Promise<unknown>, { prepared = true, anyway = false }: Applying = {}): Promise<Applied> {
  expect(await beat(OPEN, db, THEN, true)).toBe('level');
  const then = await snapshot(db);
  await work();
  expect(await beat(OPEN, db, READY - 1, true)).toBe('level');
  if (prepared) expect(await prepareRollback(HALTED, BY, THEN, READY)).toStrictEqual({ noted: true, before: READY });
  await restore(db, then);
  const applied = await reapplyCuts(HALTED, BY, anyway, BACK);
  if (applied === null || 'refused' in applied) throw new Error(`not applied: ${JSON.stringify(applied)}`);
  return applied;
}
/** 任意の部分を、全部引っ込めたあとの中身（だれを使ったか・何凸かと、武器は、任意の部分でないので、残る）。 */
const outlineOf = (video?: string) => ({
  ...bareLike(video === undefined ? {} : { video }).content,
  team: [{ character: '10000002', level: null, constellation: 0, talents: { normal: null, skill: null, burst: null }, weapon: { weapon: '11501', level: null, refinement: 1 }, stats: null, artifacts: null }],
});
/** 0 でない、変わった数。 */
const changedIn = ({ changed }: Applied) => Object.fromEntries(Object.entries(changed).filter(([, n]) => n > 0));
const contentOf = async (id: string) => (await shownRecord(db, id))?.content ?? null;
const requests = async (account: Insider) => (await listOwn(db, account, NOW)).requests.map(({ id }) => id).sort();
const requested = async (account: Insider, id: string) => (await readOwn(db, account, id))?.request ?? null;
const rows = async (sql: string) => (await db.prepare(sql).all()).results;
const revisionOf = async (id: string): Promise<number> => (await db.prepare(`SELECT revision FROM records WHERE id = ?`).bind(id).first<{ revision: number }>())?.revision ?? 0;
/** 管理者が、隠す・見せる。 */
const hide = async (id: string, at: number) => expect(await hideRecord(env, db, BY, id, at)).toStrictEqual({ hidden: true });
const show = async (id: string, at: number) => expect(await showRecord(env, db, BY, { id, revision: await revisionOf(id) }, at)).toStrictEqual({ shown: true });
/** 本人の直す申請を、承認する。 */
async function fix(account: Insider, id: string, revision: number, content: SentContent, at: number): Promise<void> {
  expect(await sendFix(db, account, freshKey(), { id, revision }, content, at)).toMatchObject({ sent: { id } });
  expect(await approve(db, id, at, at)).toBe(true);
}

describe('種類ごとの、前の時点へ戻す筋書き', () => {
  test('取り下げた（record-drop）：戻しても、見えない。消す時刻は、当て直した時から7日あと。本人は、戻せる', async () => {
    const id = await published(db, me);
    expect(changedIn(await backAfter(() => dropRecord(env, db, me, id, LATER)))).toStrictEqual({ 'record-drop': 1 });
    expect(await shownRecord(db, id)).toBeNull();
    expect((await listOwn(db, me, NOW)).records[0]?.dropped).toStrictEqual({ at: LATER, dueAt: DUE, erasing: false });
    expect(await returnRecord(env, db, me, id, BACK + 1)).toBe(true);
    expect(await contentOf(id)).toStrictEqual(contentLike().content);
  });

  test('戻した（record-return）：取り下げていた時点に戻しても、見える', async () => {
    const id = await published(db, me);
    await dropRecord(env, db, me, id, NOW);
    expect(changedIn(await backAfter(() => returnRecord(env, db, me, id, LATER)))).toStrictEqual({ 'record-return': 1 });
    expect(await contentOf(id)).toStrictEqual(contentLike().content);
    expect(await rows(`SELECT dropped_at, due_at, returned_at FROM records`)).toStrictEqual([{ dropped_at: null, due_at: null, returned_at: LATER }]);
  });

  test('期限で消した（record-erase）：取り下げる前の時点に戻しても、行ごと消える。つながり・申請も、残らない', async () => {
    const id = await published(db, me);
    const work = async () => {
      await dropRecord(env, db, me, id, LATER);
      await db.prepare(`UPDATE records SET due_at = ?`).bind(LATER + 1).run();
      await runScheduled(OPEN, LATER + 1);
      expect(await rows(`SELECT id FROM records`)).toStrictEqual([]);
    };
    expect(changedIn(await backAfter(work))).toStrictEqual({ 'record-erase': 1 });
    expect([await rows(`SELECT id FROM records`), await rows(`SELECT record_id FROM record_runners`), await rows(`SELECT id FROM record_requests`)]).toStrictEqual([[], [], []]);
  });

  test('隠した（record-hide）：戻しても、見えない。本人には、隠れていると見える', async () => {
    const id = await published(db, me);
    expect(changedIn(await backAfter(() => hide(id, LATER)))).toStrictEqual({ 'record-hide': 1 });
    expect([await shownRecord(db, id), (await listOwn(db, me, NOW)).records[0]?.hidden]).toStrictEqual([null, true]);
  });

  test('狭めた（record-narrow）：狭める前の時点に戻すと、任意の部分が、全部外れる。記録は、見えたまま。本人は、任意の4項目なら、承認なしで、足し直せる。足したあとに当て直しても、もう外れない', async () => {
    const route = routeLike();
    const content = contentLike({ route });
    const id = await published(db, me, content);
    expect(await shownRoute(db, route.version.id)).not.toBeNull();
    expect(changedIn(await backAfter(() => narrowRecord(env, db, me, id, ['splits', 'route'], LATER)))).toStrictEqual({ 'record-narrow': 1 });
    expect(await contentOf(id)).toStrictEqual(outlineOf());
    expect(await shownRoute(db, route.version.id)).toBeNull();
    const revision = (await listOwn(db, me, NOW)).records[0]?.revision ?? 0;
    expect(revision).toBe(2);
    const again: SentContent = { content: { ...outlineOf(), tsurumi: content.content.tsurumi } as SentContent['content'], route: null };
    expect(await addParts(db, me, { id, revision }, again, BACK + 1)).toStrictEqual({ added: { revision: 3 } });
    expect(changedIn((await reapplyCuts(HALTED, BY, false, BACK + 2)) as Applied)).toStrictEqual({});
    expect(await contentOf(id)).toStrictEqual(again.content);
  });

  test('狭めたあとの時点に戻しても、外れるのは、狭めた部分だけのまま。続けて2回狭めて、その間に戻すと、全部外れる', async () => {
    const id = await published(db, me);
    await narrowRecord(env, db, me, id, ['splits'], NOW + 1);
    const once = await contentOf(id);
    expect(changedIn(await backAfter(async () => undefined))).toStrictEqual({});
    expect(await contentOf(id)).toStrictEqual(once);
    await forgetCuts();
    await forgetBackups();
    await db.prepare(`DELETE FROM pulse`).run();
    // 時計が、前に狭めた時刻より戻っていても、あとの操作として残る。
    expect(changedIn(await backAfter(() => narrowRecord(env, db, me, id, ['tsurumi'], NOW)))).toStrictEqual({ 'record-narrow': 1 });
    expect(await contentOf(id)).toStrictEqual(outlineOf());
  });

  test('直した（record-fix）：直す前の時点に戻すと、隠れる。直したあとの中身が、待っている申請になる。承認して、隠すのを外すと、直したあとの中身が見える。直したあとの時点に戻したときは、隠れない', async () => {
    const id = await published(db, me);
    const fixed = contentLike({ timing: { kind: 'total', totalMs: 599_000 }, measuredBy: null, loadExcludedMs: null });
    const applied = await backAfter(() => fix(me, id, 1, fixed, LATER));
    expect([changedIn(applied), applied.requests]).toStrictEqual([{ 'record-fix': 1 }, 1]);
    expect(await shownRecord(db, id)).toBeNull();
    expect((await requested(me, id))?.content).toStrictEqual(fixed.content);
    // 戻す前の、もう承認した申請（`LATER` のもの）とは、見分ける。
    expect([await approve(db, id, LATER, BACK + 1), await approve(db, id, BACK, BACK + 1)]).toStrictEqual([false, true]);
    expect(await shownRecord(db, id)).toBeNull();
    await show(id, BACK + 2);
    expect(await contentOf(id)).toStrictEqual(fixed.content);
    // もう直したあとの姿なので、当て直しても、隠れない。
    expect(changedIn((await reapplyCuts(HALTED, BY, false, BACK + 2)) as Applied)).toStrictEqual({});
    expect(await contentOf(id)).toStrictEqual(fixed.content);
  });

  test('退会で消した（runner-erase）：戻しても、名前も、記録も、ルートも、見えない。サイトを開けたあとの処理で、アカウントも、記録も消え、使ったルートの番号は、だれも使えないまま残る', async () => {
    const route = routeLike();
    const id = await published(db, me, contentLike({ route }));
    const runner = (await listOwn(db, me, NOW)).runner?.id ?? '';
    expect(await shownRunner(db, runner)).not.toBeNull();
    const work = async () => {
      await requestWithdrawal(OPEN, db, me, LATER);
      await db.prepare(`UPDATE withdrawals SET due_at = ?`).bind(LATER + 1).run();
      await runScheduled(OPEN, LATER + 1);
      expect(await rows(`SELECT id FROM accounts ORDER BY id`)).toStrictEqual([{ id: 'acc-other' }]);
      expect([await rows(`SELECT id FROM records`), await rows(`SELECT account_id FROM runners`)]).toStrictEqual([[], [{ account_id: 'acc-other' }]]);
    };
    expect(changedIn(await backAfter(work))).toStrictEqual({ erase: 1, 'runner-erase': 1 });
    const unseen = async () => [await shownRunner(db, runner), await shownRecord(db, id), await shownRoute(db, route.version.id)];
    expect(await unseen()).toStrictEqual([null, null, null]);
    const free = [{ id: route.route.id, runner_id: null }, { id: route.version.id, runner_id: null }];
    expect(await rows(`SELECT * FROM public_route_ids ORDER BY id`)).toStrictEqual(free);
    // 1日分。だれにもつながらなくなった記録も、消える。
    for (let hour = 1; hour <= 24; hour++) await runScheduled(OPEN, BACK + hour * HOUR);
    expect([await rows(`SELECT id FROM accounts`), await rows(`SELECT id FROM records`), await rows(`SELECT * FROM public_route_ids ORDER BY id`)]).toStrictEqual([[{ id: 'acc-other' }], [], free]);
    expect(await sendRecord(db, other, freshKey(), contentLike({ route }), BACK)).toStrictEqual({ refused: 'route' });
  });
});

describe('管理者の操作（DK-0135）を、前の時点へ戻す', () => {
  // 隠す → 直す → 見せる、の、どこへ戻すか。直したあとの中身は、どこからでも、失われない。
  const next = contentLike({ gameVersion: '9.9' });
  const revise = async (id: string, at: number) => expect(await fixRecord(env, db, BY, { id, revision: await revisionOf(id) }, next.content, at)).toHaveProperty('fixed');
  const review = (id: string) => readForReview(env, db, BY, id);

  test('隠す前・隠したあとへ：隠れていて、直したあとの中身は、申請で待っている。承認するまで、見せられない。承認して、見せると、直したあとの中身', async () => {
    for (const hiddenFirst of [false, true]) {
      const id = await published(db, me);
      if (hiddenFirst) await hide(id, NOW + 1);
      const work = async () => {
        if (!hiddenFirst) await hide(id, LATER);
        await revise(id, LATER + 1);
        await show(id, LATER + 2);
        expect(await contentOf(id)).toStrictEqual(next.content);
      };
      expect(await backAfter(work)).toMatchObject({ requests: 1 });
      expect(await shownRecord(db, id)).toBeNull();
      expect(await review(id)).toMatchObject({ record: { hidden: true, content: contentLike().content }, request: { content: next.content, declined: null }, outdated: true });
      expect(await showRecord(env, db, BY, { id, revision: 1 }, BACK + 1)).toStrictEqual({ refused: 'waiting' });
      expect(await approve(db, id, BACK, BACK + 2)).toBe(true);
      expect(await review(id)).toMatchObject({ request: null, outdated: false });
      await show(id, BACK + 3);
      expect(await contentOf(id)).toStrictEqual(next.content);
      expect(changedIn((await reapplyCuts(HALTED, BY, false, BACK + 4)) as Applied)).toStrictEqual({});
      expect(await contentOf(id)).toStrictEqual(next.content);
      await eraseRecord(env, db, BY, id, BACK + 5);
      await forgetCuts();
      await forgetBackups();
      await db.prepare(`DELETE FROM pulse`).run();
    }
  });

  test('直したあとへ：隠れているだけで、申請は出来ない。そのまま、見せられる', async () => {
    const id = await published(db, me);
    await hide(id, NOW + 1);
    await revise(id, NOW + 2);
    expect(await backAfter(() => show(id, LATER))).toMatchObject({ requests: 0 });
    expect(await review(id)).toMatchObject({ record: { hidden: true, content: next.content }, request: null, outdated: false });
    await show(id, BACK + 1);
    expect(await contentOf(id)).toStrictEqual(next.content);
  });

  test('隠して、見せた記録：隠す前へ戻しても、見えたまま。隠しの記録を、消せずに残していても、見せたあとの姿は、隠れない', async () => {
    const id = await published(db, me);
    expect(changedIn(await backAfter(async () => { await hide(id, LATER); await show(id, LATER + 1); }))).toStrictEqual({});
    expect(await contentOf(id)).toStrictEqual(contentLike().content);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await hide(id, BACK + 1);
    await showRecord({}, db, BY, { id, revision: 1 }, BACK + 2);
    expect(await listCuts(env)).toContainEqual(cut('record-hide', id, BACK + 1));
    expect(changedIn((await reapplyCuts(HALTED, BY, false, BACK + 3)) as Applied)).toStrictEqual({});
    expect(await shownRecord(db, id)).not.toBeNull();
  });

  test('消した記録：戻しても、行ごと消える。写しからも、申請に戻らない。違いの一覧にも、出ない', async () => {
    const id = await published(db, me);
    const later: string[] = [];
    const work = async () => {
      const made = await sent(db, me, contentLike({ video: 'aaaaaaaaaaa' }));
      expect(await approve(db, made, 1, LATER)).toBe(true);
      later.push(made);
      for (const one of [id, made]) expect(await eraseRecord(env, db, BY, one, LATER + 1)).toStrictEqual({ erased: true });
    };
    expect(await backAfter(work)).toMatchObject({ requests: 0, changed: { 'record-erase': 1 } });
    expect([await rows(`SELECT id FROM records`), await requests(me)]).toStrictEqual([[], []]);
    expect(later).toHaveLength(1);
  });

  test('写しのあとに、管理者が消した・見せた記録は、違いの一覧に、出ない（DK-0092）', async () => {
    const [erased, shown] = [await published(db, me), await published(db, me, contentLike({ video: 'aaaaaaaaaaa' }))];
    await hide(shown, NOW + 1);
    expect(await takeNow(HALTED, BY, THEN)).toMatchObject({ takenAt: THEN });
    await eraseRecord(env, db, BY, erased, LATER);
    const look = async () => (await lookAt(HALTED, BY, THEN, LATER + 1)).differences;
    // 見せた操作の行が、無ければ、出る。
    await db.prepare(`UPDATE records SET hidden_at = NULL WHERE id = ?`).bind(shown).run();
    expect(await look()).toMatchObject({ records: { goneTotal: 0, backTotal: 0 }, hidden: { goneTotal: 1, backTotal: 0 } });
    await hide(shown, LATER);
    await show(shown, LATER);
    expect(await look()).toMatchObject({ records: { goneTotal: 0, backTotal: 0 }, hidden: { goneTotal: 0, backTotal: 0 } });
  });
});

describe('走者1人への、管理者の操作（DK-0146・DK-0147）を、前の時点へ戻す', () => {
  const runnerId = async (account: Insider) => (await listOwn(db, account, NOW)).runner?.id ?? '';
  const names = async (id: string) => (await shownRecord(db, id))?.runners.map(({ name }) => name) ?? null;
  const correct = async (at: number, seen = 'Me', name = 'Fixed') => expect(await renameRunner(env, db, BY, { id: await runnerId(me), seen: nameLike(seen), name: nameLike(name) }, at)).toHaveProperty('renamed');
  const outdated = async () => {
    const answer = await listRecordsOf(env, db, BY, { id: await runnerId(me), state: 'hidden', after: null });
    return 'refused' in answer ? answer : answer.nameOutdated;
  };
  const again = async (at: number) => changedIn((await reapplyCuts(HALTED, BY, false, at)) as Applied);

  test('まとめて隠した：隠す前へ戻しても、どれも見えない。そのあとで見せた1件と、あとで掲載した記録（申請に戻る）には、効かない', async () => {
    const [one, two] = [await published(db, me), await published(db, me, contentLike({ video: 'aaaaaaaaaaa' }))];
    const theirs = await published(db, other);
    let later = '';
    const applied = await backAfter(async () => {
      expect(await hideRecordsOf(env, db, BY, await runnerId(me), LATER)).toStrictEqual({ hidden: 2 });
      await show(two, LATER + 1);
      later = await sent(db, me, contentLike({ video: 'bbbbbbbbbbb' }));
      expect(await approve(db, later, 1, LATER + 2)).toBe(true);
    });
    expect([changedIn(applied), applied.requests]).toStrictEqual([{ 'record-hide': 1 }, 1]);
    expect(await Promise.all([one, two, theirs].map(async (id) => (await shownRecord(db, id)) !== null))).toStrictEqual([false, true, true]);
    expect(await requests(me)).toStrictEqual([later]);
    expect(await approve(db, later, (await requested(me, later))?.revision ?? 0, BACK + 1)).toBe(true);
    expect(await again(BACK + 2)).toStrictEqual({});
    expect(await contentOf(later)).not.toBeNull();
  });

  test('名前を直した：直す前へ戻しても、支度の写しがあれば、直した名前で出る（隠れない）。そのあとに本人が変えていれば、その名前', async () => {
    const id = await published(db, me);
    const work = async () => {
      await correct(LATER);
      await named(db, me, nameLike('Mine'), LATER + 1);
    };
    expect(changedIn(await backAfter(() => correct(LATER)))).toStrictEqual({});
    expect(await names(id)).toStrictEqual([nameLike('Fixed')]);
    expect(await again(BACK + 1)).toStrictEqual({});
    await forgetCuts();
    await forgetBackups();
    await db.prepare(`DELETE FROM pulse`).run();
    await db.prepare(`UPDATE runners SET ja = ?, romaji = ?, renamed_at = NULL WHERE account_id = 'acc-me'`).bind(nameLike('Me').ja, 'Me').run();
    expect(changedIn(await backAfter(work))).toStrictEqual({});
    expect(await names(id)).toStrictEqual([nameLike('Mine')]);
  });

  test.each([['掲載した', null, NOW], ['見せた', NOW + 7, NOW + 8]])('時計が戻っていても、名前を直した時刻は、その人の記録を%s時刻より前にならない：写しが無いまま戻しても、直す前の名前では、見えない', async (_name, shown, renamed) => {
    const id = await published(db, me);
    await published(db, other, contentLike({ video: 'aaaaaaaaaaa' }));
    if (shown !== null) {
      await hide(id, shown - 1);
      await show(id, shown);
    }
    // ほかの人の記録の時刻は、見ない。
    await db.prepare(`UPDATE records SET shown_at = ? WHERE id <> ?`).bind(LATER, id).run();
    const applied = await backAfter(() => correct(NOW - 5), { prepared: false, anyway: true });
    expect((await listCuts(env)).filter(({ kind }) => kind === 'runner-name')).toStrictEqual([cut('runner-name', await runnerId(me), renamed)]);
    expect([changedIn(applied), await names(id)]).toStrictEqual([{ 'runner-name': 1 }, null]);
  });

  // 直す前の写しから足し直すとき・写しが無いまま進めるとき。
  test.each([['直す前の写し', false], ['写しが無い', true]])('名前を直した：%sなら、その人の記録が、全部隠れて、名前が古いと分かる。直して、1件ずつ見せると、当て直しても、見えたまま', async (_name, anyway) => {
    const [one, two] = [await published(db, me), await published(db, me, contentLike({ video: 'aaaaaaaaaaa' }))];
    const theirs = await published(db, other);
    // ほかの人の記録に、つながっているときも、隠れる。
    const joined = await published(db, other, contentLike({ video: 'bbbbbbbbbbb' }));
    await db.prepare(`INSERT INTO record_runners VALUES (?, 1, ?)`).bind(joined, await runnerId(me)).run();
    const work = async () => {
      if (!anyway) expect(await takeNow(OPEN, BY, LATER)).toMatchObject({ takenAt: LATER });
      await correct(LATER + 1);
    };
    const applied = await backAfter(work, { prepared: false, anyway });
    expect(changedIn(applied)).toStrictEqual({ 'runner-name': 3 });
    expect(applied.returned === null).toBe(anyway);
    for (const id of [one, two, joined]) expect(await shownRecord(db, id)).toBeNull();
    expect(await contentOf(theirs)).not.toBeNull();
    expect(await outdated()).toBe(true);
    // だれの名前かは、隠してある記録のある人の一覧で分かる（番号を、知らなくてよい）。
    const { runners } = await listHiddenRunners(HALTED, db, BY);
    expect(runners.filter(({ nameOutdated }) => nameOutdated === true).map(({ runner, accountId, hidden }) => [runner.id, accountId, hidden])).toStrictEqual([[await runnerId(me), 'acc-me', 2]]);
    // 当て直すたびに、同じ姿。
    expect(await again(BACK + 1)).toStrictEqual({});
    await correct(BACK + 2);
    expect(await outdated()).toBe(false);
    await show(one, BACK + 3);
    expect(await names(one)).toStrictEqual([nameLike('Fixed')]);
    expect(await again(BACK + 4)).toStrictEqual({});
    expect([await names(one), await shownRecord(db, two)]).toStrictEqual([[nameLike('Fixed')], null]);
  });

  test('直した時刻より後に、掲載した・見せた記録は、名前の行が古いままでも、隠さない。ちょうど同じ時刻に掲載したものは、隠す', async () => {
    const ids = await Promise.all(['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd'].map((video) => published(db, me, contentLike({ video }))));
    const [before = '', same = '', after = '', reshown = ''] = ids;
    await db.prepare(`UPDATE records SET published_at = ?1 WHERE id = ?2`).bind(LATER, same).run();
    await db.prepare(`UPDATE records SET published_at = ?1 WHERE id = ?2`).bind(LATER + 1, after).run();
    await db.prepare(`UPDATE records SET shown_at = ?1 WHERE id = ?2`).bind(LATER + 1, reshown).run();
    await mustNote(env, [cut('runner-name', await runnerId(me), LATER), cut('runner-name', '000000000000', LATER)]);
    expect(await again(BACK)).toStrictEqual({ 'runner-name': 2 });
    expect(await Promise.all([before, same, after, reshown].map(async (id) => (await shownRecord(db, id)) === null))).toStrictEqual([true, true, false, false]);
    expect(await rows(`SELECT DISTINCT hidden_at FROM records WHERE hidden_at IS NOT NULL`)).toStrictEqual([{ hidden_at: LATER }]);
  });

  test('直したことを、記録に書けていなくても、時刻で動く処理が入れ直したあとなら、戻しても、前の名前では出ない', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const id = await published(db, me);
    const work = async () => {
      expect(await renameRunner(watchedCuts(env.CUTS, { note: 'fails' }), db, BY, { id: await runnerId(me), seen: nameLike('Me'), name: nameLike('Fixed') }, LATER)).toHaveProperty('renamed');
      expect(await listCuts(env)).toStrictEqual([]);
      await runScheduled(OPEN, LATER + 1);
      expect(await listCuts(env)).toStrictEqual([cut('runner-name', await runnerId(me), LATER)]);
      await forgetBackups();
    };
    expect(changedIn(await backAfter(work, { prepared: false, anyway: true }))).toStrictEqual({ 'runner-name': 1 });
    expect(await shownRecord(db, id)).toBeNull();
  });
});

describe('1日の数と、1日1投稿の切り替え（DK-0148・DK-0149）を、前の時点へ戻す', () => {
  test('切り替えは、戻した先の姿に戻る。その日に申請した・名前を変えた回数は、支度の写しから、足し直す', async () => {
    await setDailyLimit(db, BY, true, NOW);
    await backAfter(async () => {
      await sent(db, me);
      for (const name of ['A', 'B']) await named(db, me, nameLike(name));
      await setDailyLimit(db, BY, false, LATER);
    });
    expect(await dailyLimit(db, BY)).toStrictEqual({ since: NOW });
    expect(await rows(`SELECT sent_on, named_on, named FROM runners WHERE account_id = 'acc-me'`)).toStrictEqual([{ sent_on: '2027-01-15', named_on: '2027-01-15', named: 2 }]);
    expect(await sendRecord(db, me, freshKey(), contentLike({ video: 'aaaaaaaaaaa' }), NOW)).toStrictEqual({ refused: 'today' });
    for (const name of ['C', 'D', 'E']) await named(db, me, nameLike(name));
    expect(await nameRunner(db, me, nameLike('F'), NOW)).toStrictEqual({ refused: 'today' });
  });

  test('効かせる前へ戻すと、外れている（管理者が、もう1度、効かせる）', async () => {
    await backAfter(() => setDailyLimit(db, BY, true, LATER));
    expect(await dailyLimit(db, BY)).toStrictEqual({ since: null });
    expect(await setDailyLimit(db, BY, true, BACK + 1)).toStrictEqual({ since: BACK + 1 });
  });
});

describe('戻す前の写しから、足し直すもの', () => {
  test('申請：取り消したものは、戻らず、承認できない。出し直したものは、出し直したあとの中身。待っていたものは、そのまま。断ったものは、残らない', async () => {
    const [waits, cancelled, resent, declined] = [await sent(db, me), await sent(db, me, contentLike({ video: 'aaaaaaaaaaa' })), await sent(db, me, contentLike({ video: 'bbbbbbbbbbb' })), await sent(db, other)];
    const again = contentLike({ video: 'bbbbbbbbbbb', description: '出し直し' });
    let after: Record<string, unknown>[] = [];
    const work = async () => {
      expect(await cancelRequest(db, me, cancelled)).toBe(true);
      expect(await resend(db, me, { id: resent, revision: 1 }, again, LATER)).toStrictEqual({ sent: { id: resent, revision: 2 } });
      await db.prepare(`UPDATE record_requests SET declined_at = 1, declined_for = 'x' WHERE id = ?`).bind(declined).run();
      after = await rows(`SELECT * FROM record_requests WHERE declined_at IS NULL ORDER BY id`);
    };
    expect(await backAfter(work)).toMatchObject({ requests: 2, returned: 0 });
    // `revision` のほかは、どの欄も、写しのとおり（大きさは、数え直しても、同じ）。
    expect(await rows(`SELECT * FROM record_requests ORDER BY id`)).toStrictEqual(after.map((row) => ({ ...row, revision: BACK })));
    expect(await requests(me)).toStrictEqual([waits, resent].sort());
    expect((await requested(me, resent))?.content).toStrictEqual(again.content);
    // 戻す前の `revision` とは、見分ける。
    for (const revision of [1, BACK]) expect(await approve(db, cancelled, revision, BACK)).toBe(false);
    expect([await approve(db, resent, 1, BACK), await approve(db, resent, 2, BACK), await approve(db, resent, BACK, BACK)]).toStrictEqual([false, false, true]);
    expect(await contentOf(resent)).toStrictEqual(again.content);
  });

  test('戻した先より後に承認した記録：同じ番号の、新しい申請になり、すぐには見えない。承認すると、同じ中身で見える（ルートも）。申請を出した人・名前を決めた人が、あとから来た人でも、同じ', async () => {
    const route = routeLike();
    const content = contentLike({ route });
    let [mine, theirs, runner] = ['', '', ''];
    const work = async () => {
      mine = await sent(db, me, content);
      expect(await approve(db, mine, 1, LATER)).toBe(true);
      const newcomer = await runnerPerson(db, 'acc-new', 'discord-new', 'New');
      await db.prepare(`UPDATE accounts SET created_at = ?1, admitted_at = ?1 WHERE id = 'acc-new'`).bind(LATER).run();
      theirs = await published(db, newcomer);
      runner = (await listOwn(db, newcomer, NOW)).runner?.id ?? '';
    };
    expect(await backAfter(work)).toMatchObject({ requests: 2, returned: 1 });
    expect([await shownRecord(db, mine), await shownRecord(db, theirs), await shownRoute(db, route.version.id)]).toStrictEqual([null, null, null]);
    for (const id of [mine, theirs]) expect([await approve(db, id, 1, BACK + 1), await approve(db, id, BACK, BACK + 1)]).toStrictEqual([false, true]);
    expect(await contentOf(mine)).toStrictEqual(content.content);
    expect((await shownRoute(db, route.version.id))?.version.stops).toStrictEqual(route.version.stops);
    expect(await shownRunner(db, runner)).toMatchObject({ id: runner, name: { ja: 'Newの名', romaji: 'New' }, records: [{ id: theirs }] });
  });

  test('戻した先より後に承認した記録でも、取り下げた・隠した・消したものは、申請に戻らない。戻したものは、戻る（戻した記録が、書けていなくても）', async () => {
    const ids: Record<string, string> = {};
    const work = async () => {
      for (const [i, name] of ['dropped', 'hidden', 'erased', 'returned', 'unnoted'].entries()) {
        const id = await sent(db, me, contentLike({ video: `video${String(i).padStart(6, '0')}` }));
        await approve(db, id, 1, LATER);
        ids[name] = id;
      }
      await dropRecord(env, db, me, ids['dropped'] ?? '', LATER + 1);
      await hide(ids['hidden'] ?? '', LATER + 1);
      await mustNote(env, [cut('record-erase', ids['erased'] ?? '', LATER + 1)]);
      await dropRecord(env, db, me, ids['returned'] ?? '', LATER + 1);
      await returnRecord(env, db, me, ids['returned'] ?? '', LATER + 2);
      await dropRecord(env, db, me, ids['unnoted'] ?? '', LATER + 1);
      await returnRecord(watchedCuts(env.CUTS, { note: 'fails' }), db, me, ids['unnoted'] ?? '', LATER + 2);
    };
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await backAfter(work)).toMatchObject({ requests: 2 });
    expect(await requests(me)).toStrictEqual([ids['returned'] ?? '', ids['unnoted'] ?? ''].sort());
    expect(await rows(`SELECT id FROM records`)).toStrictEqual([]);
  });

  test('切ったものの記録に、書けていなくても、写しの行が、取り下げた・隠したものなら、申請に戻らない', async () => {
    let plain = '';
    const work = async () => {
      const ids: string[] = [];
      for (const i of [0, 1, 2]) {
        const id = await sent(db, me, contentLike({ video: `video${String(i).padStart(6, '0')}` }));
        await approve(db, id, 1, LATER);
        ids.push(id);
      }
      await db.prepare(`UPDATE records SET dropped_at = ?1, due_at = ?1 WHERE id = ?2`).bind(LATER + 1, ids[0] ?? '').run();
      await db.prepare(`UPDATE records SET hidden_at = ?1 WHERE id = ?2`).bind(LATER + 1, ids[1] ?? '').run();
      plain = ids[2] ?? '';
      expect(await takeNow(OPEN, BY, LATER + 2)).toMatchObject({ takenAt: LATER + 2 });
    };
    expect(await backAfter(work, { prepared: false })).toMatchObject({ records: 0, requests: 1 });
    expect(await requests(me)).toStrictEqual([plain]);
  });

  test('名前：変える前の時点に戻しても、変えたあとの名前が出る。番号は、同じ。はじめて名前を決めた人も、同じ番号で戻る', async () => {
    const id = await published(db, me);
    const newcomer = await personOf(db, 'acc-late', 'discord-late');
    let late = '';
    await backAfter(async () => {
      await named(db, me, nameLike('Newer', '新しい名'), LATER);
      late = (await named(db, newcomer, nameLike('Late', 'あと'), LATER)).id;
    });
    expect((await shownRecord(db, id))?.runners.map(({ name }) => name)).toStrictEqual([{ ja: '新しい名', romaji: 'Newer' }]);
    expect((await listOwn(db, newcomer, NOW)).runner).toStrictEqual({ id: late, name: { ja: 'あと', romaji: 'Late' } });
  });

  test('当て直す前に、別の番号で名前を決めていた人は、その番号のまま。落ちずに、進む', async () => {
    const late = await personOf(db, 'acc-late', 'discord-late');
    const name = nameLike('Late', 'あと');
    await beat(OPEN, db, THEN, true);
    const then = await snapshot(db);
    await named(db, late, name, LATER);
    await beat(OPEN, db, READY - 1, true);
    await prepareRollback(HALTED, BY, THEN, READY);
    await restore(db, then);
    const { id } = await named(db, late, name, READY + 1);
    expect(await reapplyCuts(HALTED, BY, false, BACK)).toMatchObject({ returned: 0 });
    expect((await listOwn(db, late, NOW)).runner?.id).toBe(id);
  });

  test('公開に使ったルートの番号：戻した先より後に使って、記録ごと取り下げた・退会した人のものも、残る。ほかの人は、使えない', async () => {
    const [kept, left] = [routeLike(), routeLike({ route: 2, version: 2 })];
    const work = async () => {
      const id = await sent(db, me, contentLike({ route: kept }));
      await approve(db, id, 1, LATER);
      await dropRecord(env, db, me, id, LATER + 1);
      await published(db, other, contentLike({ route: left }));
      await requestWithdrawal(OPEN, db, other, LATER);
      await db.prepare(`UPDATE withdrawals SET due_at = ?`).bind(LATER + 1).run();
      await runScheduled(OPEN, LATER + 1);
    };
    await backAfter(work);
    const runner = (await listOwn(db, me, NOW)).runner?.id;
    expect(await rows(`SELECT * FROM public_route_ids ORDER BY id`)).toStrictEqual([
      { id: kept.route.id, runner_id: runner },
      { id: left.route.id, runner_id: null },
      { id: kept.version.id, runner_id: runner },
      { id: left.version.id, runner_id: null },
    ]);
    const third = await runnerPerson(db, 'acc-third', 'discord-third', 'Third');
    for (const route of [kept, left]) expect(await sendRecord(db, third, freshKey(), contentLike({ route }), BACK)).toStrictEqual({ refused: 'route' });
  });

  test('戻した先より前から使っているルートの番号は、本人のもののまま（続けて、使える）', async () => {
    const route = routeLike();
    await published(db, me, contentLike({ route }));
    const before = await rows(`SELECT * FROM public_route_ids ORDER BY id`);
    await backAfter(() => named(db, me, nameLike('Newer', '新しい名'), LATER));
    expect(await rows(`SELECT * FROM public_route_ids ORDER BY id`)).toStrictEqual(before);
    expect(await sendRecord(db, me, freshKey(), contentLike({ route, video: 'video000001' }), BACK)).toHaveProperty('sent');
  });

  test('写しが無いまま進めると：申請は、空。取り下げた・狭めた記録は、見えない・外れたまま', async () => {
    const [dropped, narrow] = [await published(db, me), await published(db, me, contentLike({ video: 'aaaaaaaaaaa' }))];
    await sent(db, other);
    const work = async () => {
      await dropRecord(env, db, me, dropped, LATER);
      await narrowRecord(env, db, me, narrow, ['splits'], LATER);
    };
    expect(await backAfter(work, { prepared: false, anyway: true })).toMatchObject({ returned: null, requests: null, changed: { 'record-drop': 1, 'record-narrow': 1 } });
    expect(await rows(`SELECT id FROM record_requests`)).toStrictEqual([]);
    expect([await shownRecord(db, dropped), await contentOf(narrow)]).toStrictEqual([null, outlineOf('aaaaaaaaaaa')]);
  });

  test('支度をせずに戻して、開けていたあいだの写しから足し直すとき：待っていた申請は、戻らない（取り消したものが、入りうる）。写しのあとに狭めた・直した記録は、申請に戻らない。ほかの承認した記録は、戻る', async () => {
    const asked = await sent(db, other);
    const ids: string[] = [];
    const work = async () => {
      for (const video of ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc']) {
        const id = await sent(db, me, contentLike({ video }));
        await approve(db, id, 1, LATER);
        ids.push(id);
      }
      expect(await takeNow(OPEN, BY, LATER + 1)).toStrictEqual({ takenAt: LATER + 1 });
      await cancelRequest(db, other, asked);
      await narrowRecord(env, db, me, ids[0] ?? '', ['splits'], LATER + 2);
      await fix(me, ids[1] ?? '', 1, contentLike({ video: 'bbbbbbbbbbb', date: '2026-12-14' }), LATER + 2);
    };
    expect(await backAfter(work, { prepared: false })).toMatchObject({ requests: 1 });
    expect([await requests(other), await requests(me)]).toStrictEqual([[], [ids[2]]]);
  });

  test('開けていたあいだの写しから足し直すとき：写しのあとに隠した記録は、申請に戻らない。写しの前に見せた記録は、隠しの記録が残っていても、戻る', async () => {
    const ids: string[] = [];
    const work = async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      for (const video of ['aaaaaaaaaaa', 'bbbbbbbbbbb']) {
        const id = await sent(db, me, contentLike({ video }));
        await approve(db, id, 1, LATER);
        ids.push(id);
      }
      const [later, back] = ids as [string, string];
      await hide(back, LATER + 1);
      expect(await showRecord({}, db, BY, { id: back, revision: 1 }, LATER + 2)).toStrictEqual({ shown: true });
      expect(await takeNow(OPEN, BY, LATER + 3)).toStrictEqual({ takenAt: LATER + 3 });
      await hide(later, LATER + 4);
      expect((await listCuts(env)).map(({ kind, id }) => [kind, id])).toStrictEqual([['record-hide', back], ['record-hide', later]]);
    };
    expect(await backAfter(work, { prepared: false })).toMatchObject({ requests: 1 });
    expect(await requests(me)).toStrictEqual([ids[1]]);
  });

  test('サイトを開けたまま取った写しは、そのあとに、開けているのを見ていなくても、戻す直前の姿ではない：写しのあとに取り消した申請は、戻らない（手で取ったもの・週ごとのもの）', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const unseen = { ...OPEN, CUTS: watchedCuts(env.CUTS, { saw: 'fails' }).CUTS };
    // 週ごとの写しは、開けているのを見たことを、記録の入れ物に書けなかった回に取ったもの。
    const takes = [() => takeNow(OPEN, BY, LATER), () => runScheduled(unseen, LATER)];
    for (const take of takes) {
      await forgetCuts();
      await forgetBackups();
      await db.prepare(`DELETE FROM pulse`).run();
      const asked = await sent(db, me);
      await beat(OPEN, db, THEN - 1, true);
      const then = await snapshot(db);
      await beat(OPEN, db, THEN, true);
      await take().catch(() => undefined);
      expect((await lookAt(HALTED, BY, undefined, LATER + 1)).backups).toMatchObject([{ takenAt: LATER }]);
      expect(await cancelRequest(db, me, asked)).toBe(true);
      await restore(db, then);
      expect(await reapplyCuts(HALTED, BY, false, BACK)).toMatchObject({ requests: 0 });
      expect(await requests(me)).toStrictEqual([]);
    }
  });

  test('戻したことを、記録に書けず、足し込みも無いまま戻しても、写しの行に、戻した時刻があるので、取り下げたものとは見ない', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ids: string[] = [];
    const work = async () => {
      for (const video of ['aaaaaaaaaaa', 'bbbbbbbbbbb']) {
        const id = await sent(db, me, contentLike({ video }));
        await approve(db, id, 1, LATER);
        await dropRecord(env, db, me, id, LATER + 1);
        await returnRecord(watchedCuts(env.CUTS, { note: 'fails' }), db, me, id, LATER + 2);
        ids.push(id);
      }
      expect(await takeNow(OPEN, BY, LATER + 3)).toStrictEqual({ takenAt: LATER + 3 });
      // 写しのあとの取り下げは、戻した時刻より後なので、効く。
      await dropRecord(env, db, me, ids[1] ?? '', LATER + 4);
    };
    expect(await backAfter(work, { prepared: false })).toMatchObject({ requests: 1 });
    expect(await requests(me)).toStrictEqual([ids[0]]);
  });

  test('承認し直した記録は、その前に狭めた記録があっても、申請に戻る。写しのあとに狭めたものは（承認と同じ時刻でも）、戻らない', async () => {
    const ids: string[] = [];
    const work = async () => {
      for (const video of ['aaaaaaaaaaa', 'bbbbbbbbbbb']) {
        const id = await sent(db, me, contentLike({ video }));
        await approve(db, id, 1, LATER);
        ids.push(id);
      }
      expect(await takeNow(OPEN, BY, LATER + 1)).toStrictEqual({ takenAt: LATER + 1 });
      await mustNote(env, [cut('record-narrow', ids[0] ?? '', LATER - 1), cut('record-narrow', ids[1] ?? '', LATER)]);
    };
    expect(await backAfter(work, { prepared: false })).toMatchObject({ requests: 1 });
    expect(await requests(me)).toStrictEqual([ids[0]]);
  });

  test('承認なしで足した回数は、戻す前のまま（1日の上限を、戻してやり直せない）', async () => {
    const id = await published(db, me, bareLike());
    await backAfter(() => addParts(db, me, { id, revision: 1 }, bareLike({ tsurumi: { cycle: 'C', layout: null } }), LATER));
    expect(await rows(`SELECT added_on, added FROM runners WHERE account_id = 'acc-me'`)).toStrictEqual([{ added_on: '2027-01-15', added: 1 }]);
  });

  test('直した記録に、待っている直す申請もあったとき：待っている申請には、直したあとの中身が残る（1つだけ）', async () => {
    const id = await published(db, me);
    const fixed = contentLike({ date: '2026-12-14' });
    await backAfter(async () => {
      await fix(me, id, 1, fixed, LATER);
      expect(await sendFix(db, me, freshKey(), { id, revision: 2 }, contentLike({ date: '2026-12-13' }), LATER + 1)).toMatchObject({ sent: { id } });
    });
    expect(await rows(`SELECT id, fixes FROM record_requests`)).toStrictEqual([{ id, fixes: id }]);
    expect((await requested(me, id))?.content).toStrictEqual(fixed.content);
  });
});

describe('時刻を比べる・ほかの行に触らない', () => {
  test('戻っていなければ、記録だけを当て、申請には触らない。直した時刻・狭めた時刻より後の行は、変えない。ほかの記録も、変えない', async () => {
    const [drop, keep] = [await published(db, me), await published(db, me, contentLike({ video: 'aaaaaaaaaaa' }))];
    const asked = await sent(db, other);
    const before = await rows(`SELECT * FROM records WHERE id = '${keep}'`);
    // 掲載・直した時刻は、NOW。ちょうど同じ時刻の記録は、もう済んだ姿。
    await mustNote(env, [cut('record-drop', drop, NOW + 3), cut('record-fix', keep, NOW), cut('record-narrow', keep, NOW - 1), cut('record-return', keep, NOW), cut('record-erase', 'none', NOW), cut('runner-erase', 'none', NOW)]);
    expect(await reapplyCuts(HALTED, BY, false, BACK)).toMatchObject({ records: 6, returned: null, requests: null, changed: { 'record-drop': 1, 'record-fix': 0, 'record-narrow': 0, 'record-return': 0, 'record-erase': 0, 'runner-erase': 0 } });
    expect(await rows(`SELECT * FROM records WHERE id = '${keep}'`)).toStrictEqual(before);
    expect(await requests(other)).toStrictEqual([asked]);
  });

  test('取り下げの消す時刻は、当て直すたびに、今から7日あとより前にしない（戻って来た取り下げも）。消し始めた印のあるものは、そのまま', async () => {
    const [near, erasing] = [await published(db, me), await published(db, me, contentLike({ video: 'aaaaaaaaaaa' }))];
    await db.prepare(`UPDATE records SET dropped_at = 1, due_at = ?1`).bind(BACK + 5).run();
    await db.prepare(`UPDATE records SET erasing_at = 2 WHERE id = ?1`).bind(erasing).run();
    await mustNote(env, [cut('record-return', erasing, NOW)]);
    await reapplyCuts(HALTED, BY, false, BACK);
    const due = new Map((await rows(`SELECT id, due_at FROM records`)).map((row) => [row['id'], row['due_at']]));
    expect([due.get(near), due.get(erasing)]).toStrictEqual([DUE, BACK + 5]);
  });

  test('戻した記録（record-return）は、それより前の取り下げだけを、外す。取り下げた記録（record-drop）は、それより前に戻した行だけに、付ける', async () => {
    const [same, before, late, early] = [await published(db, me), await published(db, me, contentLike({ video: 'aaaaaaaaaaa' })), await published(db, me, contentLike({ video: 'bbbbbbbbbbb' })), await published(db, me, contentLike({ video: 'ccccccccccc' }))];
    await db.prepare(`UPDATE records SET dropped_at = ?1, due_at = ?1 WHERE id IN (?2, ?3)`).bind(NOW + 5, same, before).run();
    await db.prepare(`UPDATE records SET returned_at = ?1 WHERE id IN (?2, ?3)`).bind(NOW + 5, late, early).run();
    await mustNote(env, [cut('record-return', same, NOW + 5), cut('record-return', before, NOW + 6), cut('record-drop', late, NOW + 6), cut('record-drop', early, NOW + 5)]);
    expect(changedIn((await reapplyCuts(HALTED, BY, false, BACK)) as Applied)).toStrictEqual({ 'record-drop': 1, 'record-return': 1 });
    const now = new Map((await rows(`SELECT id, dropped_at, returned_at FROM records`)).map((row) => [row['id'], [row['dropped_at'], row['returned_at']]]));
    expect([same, before, late, early].map((id) => now.get(id))).toStrictEqual([[NOW + 5, null], [null, NOW + 6], [NOW + 6, NOW + 5], [null, NOW + 5]]);
  });
});

describe('切ったものの記録に、入れる（操作の側）', () => {
  test('自分の記録で、することがあるときだけ。ほかの人の番号・無い番号・もう取り下げたもの・引っ込めるものが無いときは、入れない', async () => {
    const id = await published(db, me, contentLike({ tsurumi: null }));
    for (const work of [() => dropRecord(env, db, other, id, NOW), () => dropRecord(env, db, me, 'none', NOW), () => narrowRecord(env, db, other, id, ['splits'], NOW), () => narrowRecord(env, db, me, id, ['tsurumi'], NOW), () => returnRecord(env, db, me, id, NOW)]) await work();
    expect(await listCuts(env)).toStrictEqual([]);
    await narrowRecord(env, db, me, id, ['splits', 'tsurumi'], NOW + 1);
    await dropRecord(env, db, me, id, NOW + 2);
    await dropRecord(env, db, me, id, NOW + 3);
    await returnRecord(env, db, other, id, NOW + 4);
    expect(await listCuts(env)).toStrictEqual([cut('record-narrow', id, NOW + 1), cut('record-drop', id, NOW + 2)]);
    // 時計が戻っていても、戻した時刻は、取り下げた時刻より、あと。
    expect(await returnRecord(env, db, me, id, NOW)).toBe(true);
    expect(await listCuts(env)).toStrictEqual([cut('record-narrow', id, NOW + 1), cut('record-return', id, NOW + 3)]);
    // 取り下げ直しも、戻した時刻より、あと（書く前に入れるときから、その時刻。入れるのは、1回で済む）。
    const { CUTS, happened } = watchedCuts(env.CUTS);
    expect(await dropRecord({ CUTS }, db, me, id, NOW)).toMatchObject({ dropped: { at: NOW + 4 } });
    expect(happened).toStrictEqual(['cuts note']);
    expect(await listCuts(env)).toStrictEqual([cut('record-narrow', id, NOW + 1), cut('record-drop', id, NOW + 4)]);
    await reapplyCuts(HALTED, BY, false, BACK);
    expect(await shownRecord(db, id)).toBeNull();
  });

  test('時計が戻っていても、取り下げた時刻は、掲載した時刻より前にしない（書く前に入れるときから）：前の時点に戻しても、見えない', async () => {
    const id = await published(db, me);
    const { CUTS, happened } = watchedCuts(env.CUTS);
    const applied = await backAfter(async () => {
      expect(await dropRecord({ CUTS }, db, me, id, NOW - 5)).toMatchObject({ dropped: { at: NOW } });
      expect([happened, await listCuts(env)]).toStrictEqual([['cuts note'], [cut('record-drop', id, NOW)]]);
    });
    expect([changedIn(applied), await shownRecord(db, id)]).toStrictEqual([{ 'record-drop': 1 }, null]);
  });

  test('取り下げる途中で、同じ人が、ほかの画面から戻しても：行が、取り下げたままなら、記録も、取り下げたほう', async () => {
    const id = await published(db, me);
    // 取り下げてあるのを見たあとに、戻った（記録には、まだ何も入れていない）。
    await dropRecord(env, db, me, id, NOW);
    expect(await dropRecord(env, racing(db, () => returnRecord(env, db, me, id, NOW + 9)), me, id, NOW + 5)).toMatchObject({ dropped: { at: NOW + 10 } });
    expect(await listCuts(env)).toStrictEqual([cut('record-drop', id, NOW + 10)]);
    // 出ているのを見て、記録に入れたあとに、もう1つの取り下げと、戻したのが、入った。
    await returnRecord(env, db, me, id, NOW + 11);
    const work = async () => {
      await dropRecord(env, db, me, id, NOW + 20);
      await returnRecord(env, db, me, id, NOW + 21);
    };
    expect(await dropRecord(env, racing(db, work), me, id, NOW + 12)).toMatchObject({ dropped: { at: NOW + 22 } });
    expect(await listCuts(env)).toStrictEqual([cut('record-drop', id, NOW + 22)]);
    expect(changedIn((await reapplyCuts(HALTED, BY, false, BACK)) as Applied)).toStrictEqual({});
    expect(await shownRecord(db, id)).toBeNull();
  });

  test.each([[6, 18], [18, 6]])('同じ取り下げが、同時に2つ来ても（先に効くのが %i、あとが %i）：行の時刻は、記録の新しいほうに、そろう（消す時刻は、延びない）。そのあと戻せば、当て直しても、戻ったまま', async (first, second) => {
    const id = await published(db, me);
    const twice = racing(db, () => dropRecord(env, db, me, id, NOW + first));
    expect(await dropRecord(env, twice, me, id, NOW + second)).toStrictEqual({ dropped: { at: NOW + 18, dueAt: NOW + first + DROP_WAIT_MS } });
    expect(await listCuts(env)).toStrictEqual([cut('record-drop', id, NOW + 18)]);
    expect(await returnRecord(env, db, me, id, NOW + 10)).toBe(true);
    expect(await listCuts(env)).toStrictEqual([cut('record-return', id, NOW + 19)]);
    expect(changedIn((await reapplyCuts(HALTED, BY, false, BACK)) as Applied)).toStrictEqual({});
    expect(await shownRecord(db, id)).not.toBeNull();
  });

  test.each([[5, 9], [9, 5]])('同じ狭める操作が、同時に2つ来ても（先に効くのが %i、あとが %i）：行の時刻は、記録の新しいほうに、そろう。当て直しても、選んでいない部分は、外れない', async (first, second) => {
    const id = await published(db, me);
    const twice = racing(db, () => narrowRecord(env, db, me, id, ['splits'], NOW + first));
    expect(await narrowRecord(env, twice, me, id, ['splits'], NOW + second)).toStrictEqual({ narrowed: { revision: 2 } });
    expect(await rows(`SELECT narrowed_at, revision, changed_at FROM records`)).toStrictEqual([{ narrowed_at: NOW + 9, revision: 2, changed_at: NOW + first }]);
    expect(await listCuts(env)).toStrictEqual([cut('record-narrow', id, NOW + 9)]);
    const before = await contentOf(id);
    expect(changedIn((await reapplyCuts(HALTED, BY, false, BACK)) as Applied)).toStrictEqual({});
    expect(await contentOf(id)).toStrictEqual(before);
    expect(before?.description).not.toBeNull();
  });

  test.each([[5, 5], [5, 9], [9, 5]])('別の部分を狭めるのが、2つ重なっても（先に効くのが %i、あとが %i）：2つのあいだの時点へ戻したとき、あとに狭めた部分も、外れたまま', async (first, second) => {
    const id = await published(db, me);
    const between: Snapshot[] = [];
    const work = async () => {
      await narrowRecord(env, db, me, id, ['splits'], NOW + first);
      between.push(await snapshot(db));
    };
    expect(await narrowRecord(env, racing(db, work), me, id, ['tsurumi'], NOW + second)).toStrictEqual({ narrowed: { revision: 3 } });
    const { narrowed_at: at } = (await rows(`SELECT narrowed_at FROM records`))[0] ?? {};
    expect(at).toBeGreaterThan(NOW + first);
    expect(await listCuts(env)).toStrictEqual([cut('record-narrow', id, Number(at))]);
    for (const then of between) await restore(db, then);
    expect((await contentOf(id))?.tsurumi).not.toBeNull();
    expect(changedIn((await reapplyCuts(HALTED, BY, false, BACK)) as Applied)).toStrictEqual({ 'record-narrow': 1 });
    expect((await contentOf(id))?.tsurumi).toBeNull();
  });

  test('狭める途中で、その部分が足されていた：足された分も外れ、切ったものの記録にも入る', async () => {
    const id = await published(db, me, bareLike());
    const tsurumi = { cycle: 'C', layout: null };
    const work = async () => expect(await addParts(db, me, { id, revision: 1 }, bareLike({ tsurumi }), NOW + 1)).toHaveProperty('added');
    expect(await narrowRecord(env, racing(db, work), me, id, ['tsurumi'], NOW + 2)).toStrictEqual({ narrowed: { revision: 3 } });
    expect((await contentOf(id))?.tsurumi).toBeNull();
    expect(await listCuts(env)).toStrictEqual([cut('record-narrow', id, NOW + 2)]);
  });

  test('順：引っ込めるのは、記録が先。戻すのは、記録が後。記録に書けなくても、操作は効き、時刻で動く処理が、入れ直す（取り下げ・戻した・狭めた・隠した）', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const id = await published(db, me);
    const seen: unknown[] = [];
    const real = watchedCuts(env.CUTS).CUTS.get(undefined as never);
    const peeking = { CUTS: { idFromName: () => null, get: () => ({ ...real, note: async (cuts: readonly Cut[]) => { seen.push(cuts[0]?.kind, (await rows(`SELECT dropped_at IS NULL AS on_view, narrowed_at IS NULL AS whole FROM records`))[0]); } }) } };
    await narrowRecord(peeking, db, me, id, ['splits'], NOW + 1);
    await dropRecord(peeking, db, me, id, NOW + 2);
    await returnRecord(peeking, db, me, id, NOW + 3);
    expect(seen).toStrictEqual(['record-narrow', { on_view: 1, whole: 1 }, 'record-drop', { on_view: 1, whole: 0 }, 'record-return', { on_view: 1, whole: 0 }]);
    const failing = watchedCuts(env.CUTS, { note: 'fails' });
    expect(await narrowRecord(failing, db, me, id, ['tsurumi'], NOW + 4)).toMatchObject({ narrowed: { revision: 3 } });
    expect(await dropRecord(failing, db, me, id, NOW + 5)).toMatchObject({ dropped: { at: NOW + 5 } });
    expect(error.mock.calls.map((call) => call[0] as string)).toStrictEqual(['cut log failed', 'cut log failed']);
    await db.prepare(`UPDATE records SET hidden_at = ?`).bind(NOW + 6).run();
    expect(await listCuts(env)).toStrictEqual([]);
    await runScheduled(HALTED, NOW + 7);
    expect(await listCuts(env)).toStrictEqual([cut('record-narrow', id, NOW + 4), cut('record-drop', id, NOW + 5), cut('record-hide', id, NOW + 6)]);
    expect(await returnRecord(failing, db, me, id, NOW + 8)).toBe(true);
    // 入れ直す前でも、行は、戻したことを覚えている：残っている取り下げの記録を当てても、また取り下げない。
    expect(changedIn((await reapplyCuts(HALTED, BY, false, BACK)) as Applied)).toStrictEqual({});
    await runScheduled(HALTED, NOW + 9);
    expect(await listCuts(env)).toStrictEqual([cut('record-narrow', id, NOW + 4), cut('record-hide', id, NOW + 6), cut('record-return', id, NOW + 8)]);
  });
});

describe('写しから戻す（DK-0091）・違いを見る（DK-0092）', () => {
  test('週ごとの写しから戻しても、同じ：取り下げた・狭めた・退会した人の記録は、見えない。あとで承認したものは、申請に。違いには、無くなった記録と、隠れた記録が出る', async () => {
    const [dropped, narrow, fixed, gone, stays] = [await published(db, me), await published(db, me, contentLike({ video: 'aaaaaaaaaaa' })), await published(db, me, contentLike({ video: 'bbbbbbbbbbb' })), await published(db, other), await published(db, me, contentLike({ video: 'ccccccccccc' }))];
    await runScheduled(OPEN, THEN);
    const before = await contentOf(stays);
    await dropRecord(env, db, me, dropped, LATER);
    await narrowRecord(env, db, me, narrow, RECORD_PARTS, LATER);
    await fix(me, fixed, 1, contentLike({ video: 'bbbbbbbbbbb', date: '2026-12-14' }), LATER);
    await requestWithdrawal(OPEN, db, other, LATER);
    const id = await sent(db, me, contentLike({ video: 'ddddddddddd' }));
    await approve(db, id, 1, LATER);
    const end = LATER + WITHDRAW_WAIT_MS;
    await runScheduled(OPEN, end);
    // 退会した人は消え、取り下げた記録も、期限が来て、消えた。
    expect(new Set((await rows(`SELECT id FROM records`)).map((row) => row['id']))).toStrictEqual(new Set([narrow, fixed, stays, id]));
    const restored = await restoreBackup(HALTED, BY, { takenAt: THEN, anyway: false }, end + HOUR);
    expect(restored).toMatchObject({ prepared: { noted: true, before: end + HOUR }, applied: { requests: 2, changed: { 'record-erase': 1, 'record-narrow': 1, 'record-fix': 1, 'runner-erase': 1, erase: 1 } } });
    expect(await Promise.all([dropped, fixed, gone, id].map((one) => shownRecord(db, one)))).toStrictEqual([null, null, null, null]);
    expect([await contentOf(narrow), await contentOf(stays)]).toStrictEqual([outlineOf('aaaaaaaaaaa'), before]);
    expect(await requests(me)).toStrictEqual([id, fixed].sort());
    const who = (recordId: string) => ({ accountId: 'acc-me', discordId: 'discord-me', recordId });
    expect((await lookAt(HALTED, BY, undefined, end + 2 * HOUR)).differences).toMatchObject({ records: { gone: [who(id)], goneTotal: 1, back: [], backTotal: 0 }, hidden: { gone: [], goneTotal: 0, back: [who(fixed)], backTotal: 1 } });
    // 開けて、1週間たっても、戻ってこない。
    for (const hour of [3, 24, 8 * 24]) await runScheduled(OPEN, end + hour * HOUR);
    expect(await Promise.all([dropped, gone].map((one) => shownRecord(db, one)))).toStrictEqual([null, null]);
  });

  test('直したあとの中身が、申請で待っているあいだに、もう1度戻しても、直したあとの中身のまま待っている（隠した中身に、替わらない）', async () => {
    const id = await published(db, me);
    const fixed = contentLike({ date: '2026-12-14' });
    await backAfter(() => fix(me, id, 1, fixed, LATER));
    await runScheduled(OPEN, BACK + HOUR);
    const then = await snapshot(db);
    await runScheduled(OPEN, BACK + 2 * HOUR);
    await prepareRollback(HALTED, BY, BACK + HOUR, BACK + 3 * HOUR);
    await restore(db, then);
    expect(await reapplyCuts(HALTED, BY, false, BACK + 4 * HOUR)).toMatchObject({ requests: 1 });
    expect((await requested(me, id))?.content).toStrictEqual(fixed.content);
    expect(await shownRecord(db, id)).toBeNull();
  });

  test('直す前の中身のまま隠れている記録を、本人が狭めてから、もう1度戻しても、隠した中身は、申請にならない（待っている直す申請は、そのまま。取り消してあれば、無いまま）', async () => {
    const [waits, cancelled] = [await published(db, me), await published(db, me, contentLike({ video: 'aaaaaaaaaaa' }))];
    await backAfter(async () => {
      await fix(me, waits, 1, contentLike({ date: '2026-12-14' }), LATER);
      await fix(me, cancelled, 1, contentLike({ video: 'aaaaaaaaaaa', date: '2026-12-14' }), LATER);
    });
    await runScheduled(OPEN, BACK + HOUR);
    const then = await snapshot(db);
    expect(await cancelRequest(db, me, cancelled)).toBe(true);
    for (const id of [waits, cancelled]) expect(await narrowRecord(env, db, me, id, ['description'], BACK + 2 * HOUR)).toHaveProperty('narrowed');
    await runScheduled(OPEN, BACK + 3 * HOUR);
    await prepareRollback(HALTED, BY, BACK + HOUR, BACK + 4 * HOUR);
    await restore(db, then);
    expect(await reapplyCuts(HALTED, BY, false, BACK + 5 * HOUR)).toMatchObject({ requests: 1 });
    expect([await requests(me), (await requested(me, waits))?.content.date]).toStrictEqual([[waits], '2026-12-14']);
    expect([await shownRecord(db, waits), await shownRecord(db, cancelled)]).toStrictEqual([null, null]);
  });

  test('続けて2度、戻す：1度めのあとに取り下げたものも、前に取り下げたものも、戻らない。1度めで申請になった記録は、待っている申請のまま', async () => {
    const [first, second] = [await published(db, me), await published(db, me, contentLike({ video: 'aaaaaaaaaaa' }))];
    let late = '';
    await backAfter(async () => {
      await dropRecord(env, db, me, first, LATER);
      late = await sent(db, me, contentLike({ video: 'bbbbbbbbbbb' }));
      await approve(db, late, 1, LATER);
    });
    await runScheduled(OPEN, BACK + HOUR);
    const then = await snapshot(db);
    await dropRecord(env, db, me, second, BACK + 2 * HOUR);
    await runScheduled(OPEN, BACK + 3 * HOUR);
    await prepareRollback(HALTED, BY, BACK + HOUR, BACK + 4 * HOUR);
    await restore(db, then);
    expect(await reapplyCuts(HALTED, BY, false, BACK + 5 * HOUR)).toMatchObject({ requests: 1, changed: { 'record-drop': 1 } });
    expect([await shownRecord(db, first), await shownRecord(db, second), await requests(me)]).toStrictEqual([null, null, [late]]);
  });
});

test('動画の番号は、作り物の見本と同じ（組の中で、重ねない）', () => {
  expect(VIDEO).not.toMatch(/^(a+|b+|c+|d+)$/);
  expect(DAY_MS).toBe(24 * HOUR);
});
