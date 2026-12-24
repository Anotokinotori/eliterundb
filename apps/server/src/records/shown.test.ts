import { recordSummary, splitContent } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Insider } from '../login/admit.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { contentLike, forgetRecords, freshKey, NOW, published, routeLike, runnerPerson, sent } from './fake-records.ts';
import { listOwn } from './own.ts';
import { dropRecord, narrowRecord, returnRecord } from './published.ts';
import { sendFix } from './requests.ts';
import { isShown, publicAnswer, type Shown, shownRecord, shownRoute, shownRunner } from './shown.ts';

// 公開する記録・走者・ルートを読む所（DK-0125）。共有のデータは、試験の実行環境の D1（手元の入れ物）。

const db: SharedDb = env.DB;
const route = routeLike();
let me: Insider;
let runner: { readonly id: string; readonly name: { readonly ja: string; readonly romaji: string } };

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  me = await runnerPerson(db, 'acc-secret-1', '100000000000000777', 'Aki');
  const own = await listOwn(db, me, NOW);
  if (own.runner === null) throw new Error('no runner');
  runner = own.runner;
});

/** 記録・走者・ルートの、見え方（見えるなら true）。 */
const seen = async (id: string) => [await shownRecord(db, id), await shownRunner(db, runner.id), await shownRoute(db, route.version.id)].map((value) => value !== null);
const ALL = [true, true, true];
const NONE = [false, false, false];
const withdraw = (account: string) => db.prepare(`INSERT INTO withdrawals VALUES (?, 1, 2, NULL)`).bind(account).run();

test('掲載した記録・その走者・使っているルートの版が、見える。アカウントの番号と、Discord の番号は、どの答えにも入らない', async () => {
  const what = contentLike({ route });
  const id = await published(db, me, what);
  const [record, person, shownVersion] = [await shownRecord(db, id), await shownRunner(db, runner.id), await shownRoute(db, route.version.id)];
  expect(record).toStrictEqual({ id, content: what.content, runners: [runner], publishedAt: NOW, changedAt: NOW });
  expect(person).toStrictEqual({ ...runner, records: [{ id, summary: recordSummary(splitContent(what.content)), publishedAt: NOW }] });
  expect(shownVersion).toStrictEqual({ ...route, runner });
  expect(JSON.stringify([record, person, shownVersion])).not.toMatch(/acc-secret|777/);
});

describe('見せない', () => {
  test('申請のあいだ・名前を決めただけ・無い番号', async () => {
    const id = await sent(db, me, contentLike({ route }));
    expect(await seen(id)).toStrictEqual(NONE);
    expect(await seen('000000000000')).toStrictEqual(NONE);
    expect(await shownRunner(db, '000000000000')).toBeNull();
    expect(await shownRoute(db, route.route.id)).toBeNull();
  });

  test('隠した・取り下げた・退会の予約がある。戻すと、また見える', async () => {
    const id = await published(db, me, contentLike({ route }));
    expect(await seen(id)).toStrictEqual(ALL);
    await db.prepare(`UPDATE records SET hidden_at = 1`).run();
    expect(await seen(id)).toStrictEqual(NONE);
    await db.prepare(`UPDATE records SET hidden_at = NULL`).run();
    await dropRecord(env, db, me, id, NOW);
    expect(await seen(id)).toStrictEqual(NONE);
    await returnRecord(env, db, me, id, NOW);
    expect(await seen(id)).toStrictEqual(ALL);
    await withdraw(me.id);
    expect(await seen(id)).toStrictEqual(NONE);
    await db.prepare(`DELETE FROM withdrawals`).run();
    expect(await seen(id)).toStrictEqual(ALL);
  });

  test('つながる走者が、だれもいない記録（アカウントを消したあと）', async () => {
    const id = await published(db, me, contentLike({ route }));
    await db.prepare(`DELETE FROM accounts`).run();
    expect((await db.prepare(`SELECT id FROM records`).all()).results).toStrictEqual([{ id }]);
    expect(await seen(id)).toStrictEqual(NONE);
  });

  test('直す申請の中身は、承認まで、見えない', async () => {
    const id = await published(db, me);
    await sendFix(db, me, freshKey(), { id, revision: 1 }, contentLike({ gameVersion: '9.9', description: '新しい説明' }), NOW);
    expect(JSON.stringify([await shownRecord(db, id), await shownRunner(db, runner.id)])).not.toMatch(/9\.9|新しい説明/);
  });

  test('ルートを引っ込めると、記録は見えたまま、ルートの版が見えなくなる。ほかの記録が使っていれば、見える', async () => {
    const id = await published(db, me, contentLike({ route }));
    const second = await published(db, me, contentLike({ route, video: 'video000001' }));
    await narrowRecord(env, db, me, id, ['route'], NOW);
    expect(await seen(id)).toStrictEqual(ALL);
    await db.prepare(`UPDATE records SET hidden_at = 1 WHERE id = ?`).bind(second).run();
    expect(await seen(id)).toStrictEqual([true, true, false]);
    expect((await shownRecord(db, id))?.content.route).toBeNull();
  });
});

describe('走者が2人つながる記録', () => {
  test('1人が退会の予約をしていれば、その人だけが、記録からも、走者としても、見えない。2人ともなら、記録も見えない', async () => {
    const other = await runnerPerson(db, 'acc-secret-2', '100000000000000778', 'Bun');
    const id = await published(db, me, contentLike({ route }));
    await db.prepare(`INSERT INTO record_runners SELECT ?, 1, id FROM runners WHERE account_id = ?`).bind(id, other.id).run();
    const names = async () => (await shownRecord(db, id))?.runners.map((one) => one.name.romaji);
    expect(await names()).toStrictEqual(['Aki', 'Bun']);
    await withdraw(me.id);
    expect(await names()).toStrictEqual(['Bun']);
    expect(await shownRunner(db, runner.id)).toBeNull();
    expect(await shownRoute(db, route.version.id), '予約した人のルート').toBeNull();
    await withdraw(other.id);
    expect(await shownRecord(db, id)).toBeNull();
  });

  test('アカウントの無い走者の記録は、見える', async () => {
    const id = await published(db, me);
    await db.prepare(`UPDATE runners SET account_id = NULL`).run();
    expect((await shownRecord(db, id))?.runners).toStrictEqual([runner]);
  });
});

test('走者のページには、その人の、見せる記録だけが、掲載の新しい順に並ぶ', async () => {
  const other = await runnerPerson(db, 'acc-secret-2', '100000000000000778', 'Bun');
  const ids: string[] = [];
  for (let n = 0; n < 4; n++) ids.push(await published(db, me, contentLike({ video: `video00000${n}` })));
  await published(db, other);
  for (const [n, id] of ids.entries()) await db.prepare(`UPDATE records SET published_at = ? WHERE id = ?`).bind(n, id).run();
  await db.prepare(`UPDATE records SET hidden_at = 1 WHERE id = ?`).bind(ids[1]).run();
  await dropRecord(env, db, me, ids[2] ?? '', NOW);
  expect((await shownRunner(db, runner.id))?.records.map((record) => record.id)).toStrictEqual([ids[3], ids[0]]);
});

test('答えに出せるのは、ここで読んだ値、そのものだけ（写した値・型を名乗らせた値は、投げる）', async () => {
  const id = await published(db, me, contentLike({ route }));
  for (const value of [await shownRecord(db, id), await shownRunner(db, runner.id), await shownRoute(db, route.version.id)]) {
    if (value === null) throw new Error('not shown');
    expect(isShown(value)).toBe(true);
    expect(publicAnswer(value as Shown<object>)).toBe(value);
    for (const fake of [{ ...value }, structuredClone(value), Object.create(value) as object]) {
      expect(isShown(fake)).toBe(false);
      expect(() => publicAnswer(fake as Shown<object>)).toThrow('not read as public');
    }
  }
  for (const value of [null, undefined, 'x', {}]) expect(isShown(value)).toBe(false);
});
