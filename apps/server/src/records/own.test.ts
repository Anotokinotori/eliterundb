import { recordSummary, splitContent } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, expect, test } from 'vitest';
import type { Insider } from '../login/admit.ts';
import type { Account } from '../login/session.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { contentLike, everything, forgetRecords, freshKey, NOW, personOf, published, routeLike, runnerPerson, sent } from './fake-records.ts';
import { nameRunner } from './names.ts';
import { listOwn, readOwn } from './own.ts';
import { addParts, dropRecord, narrowRecord, returnRecord } from './published.ts';
import { cancelRequest, resend, sendFix, sendRecord } from './requests.ts';

// 走者の名前と、自分の記録と申請を見る所（DK-0126）。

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
  expect(await listOwn(db, me)).toStrictEqual({ runner: null, records: [], requests: [] });
  const first = await nameRunner(db, me, name('Aki'), NOW);
  expect(first).toStrictEqual({ id: expect.stringMatching(/^[0-9a-hjkmnp-tv-z]{12}$/), name: name('Aki') });
  expect(await nameRunner(db, me, name('Bun'), NOW + 1)).toStrictEqual({ id: first.id, name: name('Bun') });
  const other = await nameRunner(db, await personOf(db, 'acc-2', '2'), name('Bun'), NOW);
  expect(other.id).not.toBe(first.id);
  expect((await listOwn(db, me)).runner).toStrictEqual({ id: first.id, name: name('Bun') });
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
  const list = await listOwn(db, me);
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
    () => listOwn(db, fake),
    () => readOwn(db, fake, id),
  ];
  for (const work of works) await expect(work()).rejects.toThrow('not verified');
  expect(await everything(db)).toBe(before);
});
