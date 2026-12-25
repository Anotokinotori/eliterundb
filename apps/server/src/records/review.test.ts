import { NO_EXTRAS } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import type { Insider } from '../login/admit.ts';
import { mustNote } from '../recovery/cuts.ts';
import { forgetCuts } from '../recovery/fake-cuts.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { approve, bareLike, BY, contentLike, everything, forgetRecords, freshKey, NOW, published, routeLike, runnerPerson, sent } from './fake-records.ts';
import { declineRequest, fixRecord, hideRecord } from './moderate.ts';
import { listOwn, readOwn } from './own.ts';
import { cancelRequest, sendFix } from './requests.ts';
import { type After, listWaiting, OTHERS_MAX, readForReview, WAITING_PER_PAGE } from './review.ts';

// 管理者が、申請と記録を見る（DK-0135）。共有のデータは、試験の実行環境の D1（手元の入れ物）。

const db: SharedDb = env.DB;
let me: Insider;
let other: Insider;

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  await forgetCuts();
  me = await runnerPerson(db, 'acc-1', '1', 'Aki');
  other = await runnerPerson(db, 'acc-2', '2', 'Bun');
});
afterEach(() => {
  vi.restoreAllMocks();
});

const list = (after: After | null = null, now = NOW) => listWaiting(db, BY, after, now);
const waitingIds = async (now = NOW) => (await list(null, now)).waiting.map(({ id }) => id);
const one = (id: string) => readForReview(env, db, BY, id);
const video = (n: number): string => `video${String(n).padStart(6, '0')}`;
const askedAt = (id: string, at: number) => db.prepare(`UPDATE record_requests SET asked_at = ? WHERE id = ?`).bind(at, id).run();

test('一覧：新しい記録の申請は、出した人・いつも出すもの・説明・どの部分が出ているか。引っ込められる部分の中身は、入らない。読むだけ', async () => {
  const id = await sent(db, me, contentLike({ route: routeLike() }));
  const runner = (await listOwn(db, me, NOW)).runner;
  const before = await everything(db);
  const { content } = contentLike({ route: routeLike() });
  const got = await list();
  expect(got).toStrictEqual({
    waiting: [
      {
        summary: {
          rules: content.rules,
          gameVersion: '6.2',
          date: '2026-12-15',
          totalMs: 600_000,
          video: content.video,
          team: [{ character: '10000002', constellation: 0, weapon: { weapon: '11501', refinement: 1 } }],
          shows: { splits: true, route: true, tsurumi: true, artifacts: true, loadExcluded: true, description: true },
        },
        description: content.description,
        link: null,
        id,
        fixes: false,
        revision: 1,
        askedAt: NOW,
        owner: { accountId: 'acc-1', runner },
        sameVideo: false,
        approvable: true,
        before: null,
      },
    ],
    total: 1,
    next: null,
  });
  for (const key of Object.keys(NO_EXTRAS)) expect(JSON.stringify(got), key).not.toContain(`"${key}":{`);
  expect(await everything(db)).toBe(before);
});

test('一覧：直す申請は、今の中身と、違う部分の名前。違わない部分・いつも出すものの違いは、名前に入らない', async () => {
  const id = await published(db, me);
  const { content } = contentLike();
  const after = { gameVersion: '9.9', description: '直した', tsurumi: null, timing: { ...content.timing, splits: [{ at: 1_000, by: 'load', loadMs: 1_200 }] } };
  expect(await sendFix(db, me, freshKey(), { id, revision: 1 }, contentLike(after), NOW)).toHaveProperty('sent');
  const [asked] = (await list()).waiting;
  expect(asked).toMatchObject({ id, fixes: true, description: '直した', summary: { gameVersion: '9.9', shows: { tsurumi: false } }, before: { summary: { gameVersion: '6.2', shows: { tsurumi: true } }, description: content.description, link: null, changed: ['splits', 'tsurumi', 'description'] } });
  // ほかの場所の動画も、出る。
  await db.prepare(`UPDATE records SET link = 'https://example.com/a'`).run();
  expect((await list()).waiting[0]?.before?.link).toBe('https://example.com/a');
});

test('一覧：送られた古い順（同じ時刻なら、番号の順）に、決まった数ずつ。続きの印で、抜けも重なりも無く、最後まで読める', async () => {
  const people = await Promise.all(Array.from({ length: 6 }, (_, i) => runnerPerson(db, `acc-p${i}`, `p${i}`, `Run ${'ABCDEF'[i]}`)));
  const ids: string[] = [];
  for (const [i, person] of people.entries()) {
    for (let n = 0; n < 10; n++) {
      if (ids.length === WAITING_PER_PAGE + 1) break;
      const id = await sent(db, person, bareLike({ video: video(i * 10 + n) }));
      await askedAt(id, NOW - (ids.length % 7));
      ids.push(id);
    }
  }
  const order = [...ids.keys()].sort((a, b) => (b % 7) - (a % 7) || ((ids[a] ?? '') < (ids[b] ?? '') ? -1 : 1)).map((i) => ids[i]);
  const first = await list();
  expect([first.waiting.map(({ id }) => id), first.total]).toStrictEqual([order.slice(0, WAITING_PER_PAGE), WAITING_PER_PAGE + 1]);
  const last = first.waiting.at(-1);
  expect(first.next).toBe(`${last?.askedAt}:${last?.id}`);
  const rest = await list({ at: last?.askedAt ?? 0, id: last?.id ?? '' });
  expect([rest.waiting.map(({ id }) => id), rest.total, rest.next]).toStrictEqual([order.slice(WAITING_PER_PAGE), WAITING_PER_PAGE + 1, null]);
  // ちょうど1回分なら、続きは無い。
  await declineRequest(db, BY, { id: order[0] ?? '', revision: 1 }, 'video', NOW);
  const exact = await list();
  expect([exact.waiting.length, exact.total, exact.next]).toStrictEqual([WAITING_PER_PAGE, WAITING_PER_PAGE, null]);
});

test('一覧に出ないのは、断った申請・退会を予約した人の申請・利用を止められている人の申請。取り消す・外す・期限が過ぎると、また出る', async () => {
  const [mine, theirs] = [await sent(db, me), await sent(db, other)];
  await askedAt(mine, NOW - 1);
  expect(await waitingIds()).toStrictEqual([mine, theirs]);
  await db.prepare(`INSERT INTO withdrawals VALUES ('acc-1', 1, 2, NULL)`).run();
  expect([await waitingIds(), (await list()).total]).toStrictEqual([[theirs], 1]);
  await db.prepare(`DELETE FROM withdrawals`).run();
  await db.prepare(`INSERT INTO suspensions VALUES ('2', 1, ?)`).bind(NOW + 1).run();
  expect([await waitingIds(), await waitingIds(NOW + 1)]).toStrictEqual([[mine], [mine, theirs]]);
  await declineRequest(db, BY, { id: mine, revision: 1 }, 'video', NOW);
  expect([await waitingIds(), await waitingIds(NOW + 1)]).toStrictEqual([[], [theirs]]);
});

test('ルートの番号が、ほかの人に使われた申請は、出したまま、承認できないと分かる', async () => {
  const id = await sent(db, me, contentLike({ route: routeLike() }));
  const theirs = await sent(db, other, contentLike({ video: 'video000001', route: routeLike({ version: 2 }) }));
  expect(await approve(db, theirs, 1)).toBe(true);
  expect((await list()).waiting).toMatchObject([{ id, approvable: false }]);
  expect(await approve(db, id, 1)).toBe(false);
});

test('同じ動画の、ほかの人の記録・申請があれば、印が付き、1件の全部には、番号が並ぶ。自分のものには、付かない', async () => {
  const id = await sent(db, me);
  await published(db, me, contentLike({ conditions: { food: true } }));
  expect((await list()).waiting.every(({ sameVideo }) => !sameVideo)).toBe(true);
  expect((await one(id))?.sameVideo).toStrictEqual([]);
  const record = await published(db, other);
  expect((await list()).waiting.find((row) => row.id === id)?.sameVideo).toBe(true);
  const request = await sent(db, other, contentLike({ conditions: { food: true } }));
  expect((await one(id))?.sameVideo).toStrictEqual([{ kind: 'record', id: record }, { kind: 'request', id: request }]);
  // 動画の番号の無い申請どうしは、同じにならない。
  await db.prepare(`UPDATE record_requests SET video = NULL`).run();
  await db.prepare(`UPDATE records SET video = NULL`).run();
  expect([(await list()).waiting.some(({ sameVideo }) => sameVideo), (await one(id))?.sameVideo]).toStrictEqual([false, []]);
  expect(OTHERS_MAX).toBe(20);
});

test('1件の全部：申請だけ・記録だけ・記録と、それを直す申請。出した人が付く。無い番号は、null。読むだけ', async () => {
  const route = routeLike();
  const id = await sent(db, me, contentLike({ route }));
  const owner = { accountId: 'acc-1', runner: (await listOwn(db, me, NOW)).runner };
  expect(await one(id)).toStrictEqual({ ...(await readOwn(db, me, id)), owner, source: null, sameVideo: [], outdated: false, nameOutdated: false });
  expect((await one(id))?.request?.route).toStrictEqual(route);
  await approve(db, id, 1);
  expect(await one(id)).toStrictEqual({ ...(await readOwn(db, me, id)), owner, source: null, sameVideo: [], outdated: false, nameOutdated: false });
  await sendFix(db, me, freshKey(), { id, revision: 1 }, contentLike({ gameVersion: '9.9', video: 'video000001' }), NOW);
  const theirs = await sent(db, other, contentLike({ video: 'video000001' }));
  const before = await everything(db);
  const both = await one(id);
  expect(await everything(db)).toBe(before);
  expect(both).toStrictEqual({ ...(await readOwn(db, me, id)), owner, source: null, sameVideo: [{ kind: 'request', id: theirs }], outdated: false, nameOutdated: false });
  expect([both?.record?.content.gameVersion, both?.request?.content.gameVersion]).toStrictEqual(['6.2', '9.9']);
  expect(await one('000000000000')).toBeNull();
  // アカウントの無い走者の記録。
  await db.prepare(`DELETE FROM record_requests`).run();
  await db.prepare(`UPDATE runners SET account_id = NULL WHERE account_id = 'acc-1'`).run();
  const alone = { accountId: null, runner: owner.runner };
  // 自分自身は、同じ動画の、ほかの記録に入らない。
  expect(await one(id)).toMatchObject({ owner: alone, sameVideo: [] });
  const twin = await sent(db, other);
  expect(await one(id)).toMatchObject({ owner: alone, sameVideo: [{ kind: 'request', id: twin }] });
  await approve(db, twin, 1);
  expect(await one(id)).toMatchObject({ owner: alone, sameVideo: [{ kind: 'record', id: twin }] });
  // だれにもつながらない記録。
  await db.prepare(`DELETE FROM record_runners WHERE record_id = ?`).bind(id).run();
  expect(await one(id)).toMatchObject({ owner: null, sameVideo: [{ kind: 'record', id: twin }] });
});

test('隠れている記録が、直した記録より前の中身のとき、そうと分かる。隠れていなければ、見に行かない。切ったものの記録が読めなければ、分からない（null）', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const id = await published(db, me);
  await hideRecord(env, db, BY, id, NOW + 1);
  expect((await one(id))?.outdated).toBe(false);
  await fixRecord(env, db, BY, { id, revision: 1 }, contentLike({ gameVersion: '9.9' }).content, NOW + 2);
  expect((await one(id))?.outdated).toBe(false);
  await mustNote(env, [{ kind: 'record-fix', id: '000000000000', at: NOW + 9, until: null }]);
  expect((await one(id))?.outdated).toBe(false);
  await mustNote(env, [{ kind: 'record-fix', id, at: NOW + 3, until: null }]);
  expect((await one(id))?.outdated).toBe(true);
  expect((await readForReview({}, db, BY, id))?.outdated).toBeNull();
  expect(error.mock.calls.map((call) => call[0] as string)).toStrictEqual(['cut log failed']);
  await db.prepare(`UPDATE records SET hidden_at = NULL`).run();
  expect((await readForReview({}, db, BY, id))?.outdated).toBe(false);
  // 直す申請があって、切ったものの記録を読むときも、見えている記録は、そうならない。
  await sendFix(db, me, freshKey(), { id, revision: 2 }, contentLike({ gameVersion: '9.8' }), NOW + 3);
  expect(await one(id)).toMatchObject({ request: { id }, outdated: false, nameOutdated: false });
});

test('出した人の名前が、直した記録より前のもののとき、隠れている記録と、申請では、そうと分かる。見えている記録だけなら、見に行かない', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const runner = (await listOwn(db, me, NOW)).runner?.id ?? '';
  const [id, waits, theirs] = [await published(db, me), await sent(db, me, contentLike({ video: 'video000001' })), await sent(db, other, contentLike({ video: 'video000002' }))];
  const seen = async (env_ = env as Parameters<typeof readForReview>[0]) => Promise.all([id, waits, theirs].map(async (which) => (await readForReview(env_, db, BY, which))?.nameOutdated));
  expect(await seen()).toStrictEqual([false, false, false]);
  await mustNote(env, [{ kind: 'runner-name', id: runner, at: NOW + 3, until: null }]);
  expect(await seen()).toStrictEqual([false, true, false]);
  await sendFix(db, me, freshKey(), { id, revision: 1 }, contentLike({ gameVersion: '9.9' }), NOW);
  expect(await one(id)).toMatchObject({ outdated: false, nameOutdated: true });
  await cancelRequest(db, me, id);
  await hideRecord(env, db, BY, id, NOW + 4);
  expect(await seen()).toStrictEqual([true, true, false]);
  expect(await seen({})).toStrictEqual([null, null, null]);
  expect(error).toHaveBeenCalledTimes(3);
  await db.prepare(`UPDATE runners SET renamed_at = ? WHERE id = ?`).bind(NOW + 3, runner).run();
  expect(await seen()).toStrictEqual([false, false, false]);
});
