import { recordSummary, splitContent } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Insider } from '../login/admit.ts';
import type { Account } from '../login/session.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { approve, BY, contentLike, everything, forgetRecords, freshKey, NOW, personOf, published, routeLike, runnerPerson, sent } from './fake-records.ts';
import { amendRequest, declineRequest, eraseRecord, fixRecord, hideRecord, showRecord } from './moderate.ts';
import { nameRunner } from './names.ts';
import { listOwn, NOTICE_MAX, NOTICE_MS, readOwn } from './own.ts';
import { addParts, dropRecord, narrowRecord, returnRecord } from './published.ts';
import { cancelRequest, resend, sendFix, sendRecord } from './requests.ts';

// 走者の名前と、自分の記録と申請を見る所（DK-0126）と、管理者の操作の知らせ（DK-0136）。

const db: SharedDb = env.DB;
let me: Insider;

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  me = await personOf(db, 'acc-1', '1');
});

const name = (romaji: string) => ({ ja: `${romaji}の名`, romaji }) as Parameters<typeof nameRunner>[2];

test('名前：決めると走者ができ、変えると、番号はそのままで、名前だけが替わる。ほかの人と、同じ名前でもよい', async () => {
  expect(await listOwn(db, me, NOW)).toStrictEqual({ runner: null, records: [], requests: [], notices: [] });
  const first = await nameRunner(db, me, name('Aki'), NOW);
  expect(first).toStrictEqual({ id: expect.stringMatching(/^[0-9a-hjkmnp-tv-z]{12}$/), name: name('Aki') });
  expect(await nameRunner(db, me, name('Bun'), NOW + 1)).toStrictEqual({ id: first.id, name: name('Bun') });
  const other = await nameRunner(db, await personOf(db, 'acc-2', '2'), name('Bun'), NOW);
  expect(other.id).not.toBe(first.id);
  expect((await listOwn(db, me, NOW)).runner).toStrictEqual({ id: first.id, name: name('Bun') });
  const answers = await Promise.all(['A', 'B', 'C'].map((one) => nameRunner(db, me, name(one), NOW)));
  expect(new Set(answers.map(({ id }) => id))).toStrictEqual(new Set([first.id]));
});

test('一覧：隠された・取り下げた・断られたものも、そのとおりに入る。ほかの人の分は、入らない。中身は、一覧の形', async () => {
  await nameRunner(db, me, name('Aki'), NOW);
  const other = await runnerPerson(db, 'acc-2', '2', 'Bun');
  await published(db, other);
  await sent(db, other, contentLike({ video: 'video000009' }));
  const what = (n: number) => contentLike({ video: `video00000${n}`, route: routeLike() });
  const [hidden, dropped, plain] = [await published(db, me, what(1)), await published(db, me, what(2)), await published(db, me, what(3))];
  const [declined, waiting] = [await sent(db, me, what(4)), await sent(db, me, what(5))];
  for (const [n, id] of [hidden, dropped, plain].entries()) await db.prepare(`UPDATE records SET published_at = ? WHERE id = ?`).bind(NOW + n, id).run();
  for (const [n, id] of [declined, waiting].entries()) await db.prepare(`UPDATE record_requests SET asked_at = ? WHERE id = ?`).bind(NOW + n, id).run();
  await db.prepare(`UPDATE records SET hidden_at = 1 WHERE id = ?`).bind(hidden).run();
  await dropRecord(env, db, me, dropped, NOW);
  await db.prepare(`UPDATE record_requests SET declined_at = 7, declined_for = 'video' WHERE id = ?`).bind(declined).run();
  const list = await listOwn(db, me, NOW);
  const state = { revision: 1, changedAt: NOW, hidden: false, dropped: null };
  const summary = (n: number) => recordSummary(splitContent(what(n).content));
  expect(list.records).toStrictEqual([
    { ...state, id: plain, publishedAt: NOW + 2, summary: summary(3) },
    { ...state, id: dropped, publishedAt: NOW + 1, dropped: { at: NOW, dueAt: NOW + 7 * 86_400_000, erasing: false }, summary: summary(2) },
    { ...state, id: hidden, publishedAt: NOW, hidden: true, summary: summary(1) },
  ]);
  expect(list.requests).toStrictEqual([
    { id: declined, fixes: false, revision: 1, askedAt: NOW, declined: { at: 7, for: 'video' }, summary: summary(4) },
    { id: waiting, fixes: false, revision: 1, askedAt: NOW + 1, declined: null, summary: summary(5) },
  ]);
  // 説明・ルートの点・区切りは、一覧に入らない。
  expect(JSON.stringify(list)).not.toMatch(/2行目|warp-1|loadMs/);
});

describe('知らせ（DK-0136）', () => {
  const notices = async (account = me, now = NOW) => (await listOwn(db, account, now)).notices;

  test('自分の記録と申請への、管理者の操作だけが、新しい順に並ぶ。だれが・訳は、出ない。ほかの人の分・記録でない操作は、出ない。消した記録の分も、残る', async () => {
    await nameRunner(db, me, name('Aki'), NOW);
    const other = await runnerPerson(db, 'acc-2', '2', 'Bun');
    const [id, refused] = [await sent(db, me), await sent(db, me, contentLike({ video: 'video000001' }))];
    const theirs = await sent(db, other);
    await declineRequest(db, BY, { id: refused, revision: 1 }, 'video', NOW + 1);
    await declineRequest(db, BY, { id: theirs, revision: 1 }, 'video', NOW + 2);
    await amendRequest(db, BY, { id, revision: 1 }, contentLike({ gameVersion: '6.3' }).content, NOW + 3);
    await approve(db, id, 2, NOW + 4);
    await fixRecord(env, db, BY, { id, revision: 1 }, contentLike({ gameVersion: '6.4' }).content, NOW + 5);
    await hideRecord(env, db, BY, id, NOW + 6);
    await showRecord(env, db, BY, { id, revision: 2 }, NOW + 7);
    await db.prepare(`INSERT INTO admin_log (at, actor, action, account_id, discord_id) VALUES (?, 'acc-admin', 'grant', 'acc-1', '1')`).bind(NOW + 8).run();
    await eraseRecord(env, db, BY, id, NOW + 9);
    expect(await notices()).toStrictEqual([
      { id, what: 'erased', at: NOW + 9 },
      { id, what: 'shown', at: NOW + 7 },
      { id, what: 'hidden', at: NOW + 6 },
      { id, what: 'fixed', at: NOW + 5 },
      { id, what: 'approved', at: NOW + 4 },
      { id, what: 'amended', at: NOW + 3 },
      { id: refused, what: 'declined', at: NOW + 1 },
    ]);
    expect(await notices(other)).toStrictEqual([{ id: theirs, what: 'declined', at: NOW + 2 }]);
  });

  test('本人の操作（取り下げる・戻す・狭める・足す・取り消す）は、知らせにならない', async () => {
    await nameRunner(db, me, name('Aki'), NOW);
    const id = await published(db, me);
    const waits = await sent(db, me, contentLike({ video: 'video000001' }));
    await dropRecord(env, db, me, id, NOW);
    await returnRecord(env, db, me, id, NOW);
    await narrowRecord(env, db, me, id, ['description'], NOW);
    await cancelRequest(db, me, waits);
    expect((await notices()).map(({ what }) => what)).toStrictEqual(['approved']);
  });

  test('90日のあいだ、新しい 100 件まで（履歴の行は、残る）', async () => {
    const line = db.prepare(`INSERT INTO admin_log (at, actor, action, account_id, subject) VALUES (?, 'acc-admin', 'record-hide', 'acc-1', ?)`);
    await db.batch(Array.from({ length: NOTICE_MAX + 5 }, (_, i) => line.bind(NOW + i, `record:r${i}`)));
    const all = await notices();
    expect([all.length, all[0], all.at(-1)]).toStrictEqual([100, { id: 'r104', what: 'hidden', at: NOW + 104 }, { id: 'r5', what: 'hidden', at: NOW + 5 }]);
    expect(await notices(me, NOW + 103 + NOTICE_MS)).toStrictEqual([{ id: 'r104', what: 'hidden', at: NOW + 104 }]);
    expect(await notices(me, NOW + 104 + NOTICE_MS)).toStrictEqual([]);
    expect(await db.prepare(`SELECT COUNT(*) AS n FROM admin_log`).first()).toStrictEqual({ n: 105 });
    expect(NOTICE_MS).toBe(90 * 86_400_000);
  });
});

test('ログインの確かめが作った値でなければ、どの操作も、投げて、何も変えない', async () => {
  await nameRunner(db, me, name('Aki'), NOW);
  const id = await published(db, me);
  const before = await everything(db);
  const fake = structuredClone(me) as unknown as Insider & Account;
  const what = contentLike({ gameVersion: '9.9' });
  const works = [
    () => nameRunner(db, fake, name('Bun'), NOW),
    () => sendRecord(db, fake, freshKey(), what, NOW),
    () => sendFix(db, fake, freshKey(), { id, revision: 1 }, what, NOW),
    () => resend(db, fake, { id, revision: 1 }, what, NOW),
    () => addParts(db, fake, { id, revision: 1 }, what, NOW),
    () => cancelRequest(db, fake, id),
    () => narrowRecord(env, db, fake, id, ['splits'], NOW),
    () => dropRecord(env, db, fake, id, NOW),
    () => returnRecord(env, db, fake, id, NOW),
    () => listOwn(db, fake, NOW),
    () => readOwn(db, fake, id),
  ];
  for (const work of works) await expect(work()).rejects.toThrow('not verified');
  expect(await everything(db)).toBe(before);
});
