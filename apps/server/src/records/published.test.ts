import { DAY_MS, RECORD_PARTS } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Insider } from '../login/admit.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { approve, bareLike, contentLike, everything, forgetRecords, freshKey, NOW, published, routeLike, runnerPerson } from './fake-records.ts';
import { listOwn, readOwn } from './own.ts';
import { addParts, dropRecord, DROP_WAIT_MS, narrowRecord, returnRecord } from './published.ts';
import { sendFix, sendRecord } from './requests.ts';
import { ADDS_PER_DAY } from './rules.ts';

// 掲載した記録への、本人の操作（DK-0126）。共有のデータは、試験の実行環境の D1（手元の入れ物）。

const db: SharedDb = env.DB;
let me: Insider;
let other: Insider;

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  me = await runnerPerson(db, 'acc-1', '1', 'Aki');
  other = await runnerPerson(db, 'acc-2', '2', 'Bun');
});

async function unchanged(work: () => Promise<unknown>, answer: unknown): Promise<void> {
  const before = await everything(db);
  expect(await work()).toStrictEqual(answer);
  expect(await everything(db)).toBe(before);
}
const contentNow = async (id: string) => (await readOwn(db, me, id))?.record?.content;
const added = async () => db.prepare(`SELECT added_on, added FROM runners WHERE account_id = 'acc-1'`).first();
const tsurumi = { cycle: 'C', layout: null };

describe('4項目を足す', () => {
  test('足した中身が、すぐに効き、`revision` が1つ進む。足した日と回数を数える', async () => {
    const id = await published(db, me, bareLike());
    const next = bareLike({ tsurumi });
    expect(await addParts(db, me, { id, revision: 1 }, next, NOW + 1)).toStrictEqual({ added: { revision: 2 } });
    expect((await readOwn(db, me, id))?.record).toMatchObject({ publishedAt: NOW, changedAt: NOW + 1, content: next.content });
    expect(await added()).toStrictEqual({ added_on: '2027-01-15', added: 1 });
    // 送り直し：もう足してあるので、changed（回数も、進まない）。
    await unchanged(() => addParts(db, me, { id, revision: 1 }, next, NOW + 1), { refused: 'changed' });
  });

  test('ルートを足すと、公開ルートの番号・見出し・版が、同じ取引でできる。番号が使えなければ、route', async () => {
    const id = await published(db, me, bareLike());
    const theirs = await published(db, other, bareLike());
    const route = routeLike();
    await db.prepare(`INSERT INTO public_route_ids SELECT ?, id FROM runners WHERE account_id = 'acc-2'`).bind(route.version.id).run();
    await unchanged(() => addParts(db, me, { id, revision: 1 }, bareLike({ route }), NOW), { refused: 'route' });
    expect(await addParts(db, other, { id: theirs, revision: 1 }, bareLike({ route }), NOW)).toStrictEqual({ added: { revision: 2 } });
    expect((await db.prepare(`SELECT o.name, v.published_at, n.account_id FROM public_route_versions AS v JOIN public_routes AS o ON o.id = v.route_id JOIN runners AS n ON n.id = o.runner_id`).all()).results).toStrictEqual([{ name: 'いつものルート', published_at: NOW, account_id: 'acc-2' }]);
    expect((await db.prepare(`SELECT route_version FROM records WHERE id = ?`).bind(theirs).first())).toStrictEqual({ route_version: route.version.id });
  });

  test('足すだけでない中身（同じ・ほかも変えた・引っ込めた・説明を足した・取り方の分からない区切り）は、受けない', async () => {
    const id = await published(db, me, bareLike({ tsurumi }));
    const splits = { timing: { kind: 'splits', totalMs: 600_000, splits: [] } };
    const bad = [bareLike({ tsurumi }), bareLike({ ...splits, measuredBy: 'video', tsurumi, gameVersion: '9.9' }), bareLike({ ...splits, measuredBy: 'video' }), bareLike({ tsurumi, description: 'x' }), bareLike({ tsurumi, loadExcludedMs: 1 }), bareLike({ ...splits, tsurumi })];
    for (const what of bad) await unchanged(() => addParts(db, me, { id, revision: 1 }, what, NOW), 'not-added');
    expect(await addParts(db, me, { id, revision: 1 }, bareLike({ ...splits, measuredBy: 'video', tsurumi }), NOW)).toHaveProperty('added');
  });

  test('ほかの人の記録・無い番号は gone。隠された・取り下げた・直す申請が待っているあいだは changed（断られたものは、待っていない）', async () => {
    const id = await published(db, me, bareLike());
    const add = (who: Insider = me, to = id) => addParts(db, who, { id: to, revision: 1 }, bareLike({ tsurumi }), NOW);
    await unchanged(() => add(other), { refused: 'gone' });
    await unchanged(() => add(me, '000000000000'), { refused: 'gone' });
    for (const [set, reset] of [['hidden_at = 1', 'hidden_at = NULL'], ['dropped_at = 1, due_at = 2', 'dropped_at = NULL, due_at = NULL']]) {
      await db.prepare(`UPDATE records SET ${set}`).run();
      await unchanged(add, { refused: 'changed' });
      await db.prepare(`UPDATE records SET ${reset}`).run();
    }
    await sendFix(db, me, freshKey(), { id, revision: 1 }, bareLike({ gameVersion: '9.9' }), NOW);
    await unchanged(add, { refused: 'changed' });
    await db.prepare(`UPDATE record_requests SET declined_at = 1`).run();
    expect(await add()).toHaveProperty('added');
  });

  test(`1日に ${ADDS_PER_DAY} 回まで。日（日本時間の朝5時から）が変われば、また足せる。ほかの人の分は、数えない`, async () => {
    const id = await published(db, me, bareLike());
    let revision = 1;
    const add = (now = NOW) => addParts(db, me, { id, revision }, bareLike({ tsurumi }), now);
    for (let n = 1; n <= ADDS_PER_DAY; n++) {
      expect(await add(), String(n)).toStrictEqual({ added: { revision: revision + 1 } });
      expect(await narrowRecord(env, db, me, id, ['tsurumi'], NOW)).toStrictEqual({ narrowed: { revision: revision + 2 } });
      revision += 2;
    }
    await unchanged(add, { refused: 'today' });
    const theirs = await published(db, other, bareLike());
    expect(await addParts(db, other, { id: theirs, revision: 1 }, bareLike({ tsurumi }), NOW)).toHaveProperty('added');
    expect(await add(NOW + DAY_MS)).toHaveProperty('added');
    expect(await added()).toStrictEqual({ added_on: '2027-01-16', added: 1 });
  });

  test('残り1回のときに、別の記録へ、同時に2つ来ても、効くのは1つ。効かなかったほうのルートは、公開されない', async () => {
    const ids = [await published(db, me, bareLike()), await published(db, me, bareLike({ video: 'video000001' }))];
    await db.prepare(`UPDATE runners SET added_on = '2027-01-15', added = ? WHERE account_id = 'acc-1'`).bind(ADDS_PER_DAY - 1).run();
    // 読んだあと、書く前に、もう片方が済む。
    let first: unknown;
    const racing: SharedDb = {
      prepare: (sql) => db.prepare(sql),
      batch: async (statements) => {
        first = await addParts(db, me, { id: ids[0] ?? '', revision: 1 }, bareLike({ route: routeLike() }), NOW);
        return db.batch(statements);
      },
    };
    expect(await addParts(racing, me, { id: ids[1] ?? '', revision: 1 }, bareLike({ video: 'video000001', route: routeLike({ route: 2, version: 2 }) }), NOW)).toStrictEqual({ refused: 'changed' });
    expect(first).toStrictEqual({ added: { revision: 2 } });
    expect((await readOwn(db, me, ids[1] ?? ''))?.record?.revision).toBe(1);
    expect((await db.prepare(`SELECT id FROM public_route_versions`).all()).results).toStrictEqual([{ id: routeLike().version.id }]);
    await unchanged(() => addParts(db, me, { id: ids[1] ?? '', revision: 1 }, bareLike({ video: 'video000001', tsurumi }), NOW), { refused: 'today' });
  });

  test('同時に2つ来ても、効くのは1つで、1回と数える。読んでから書くまでに変わっていれば、何も変えない', async () => {
    const id = await published(db, me, bareLike());
    const answers = await Promise.all([bareLike({ tsurumi }), bareLike({ tsurumi: { cycle: 'D', layout: null } })].map((what) => addParts(db, me, { id, revision: 1 }, what, NOW)));
    expect(answers.filter((answer) => typeof answer === 'object' && 'added' in answer)).toHaveLength(1);
    expect(await added()).toStrictEqual({ added_on: '2027-01-15', added: 1 });
    // 書く直前に、ほかの操作が入る。
    const cases: readonly [string, string][] = [
      ['中身が変わった', `UPDATE records SET revision = revision + 1`],
      ['隠された', `UPDATE records SET hidden_at = 1`],
      ['取り下げた', `UPDATE records SET dropped_at = 1, due_at = 2`],
      ['ほかの人がルートの番号を使った', `INSERT INTO public_route_ids SELECT '${routeLike().route.id}', id FROM runners WHERE account_id = 'acc-2'`],
      ['ほかの人のものになった', `UPDATE record_runners SET runner_id = (SELECT id FROM runners WHERE account_id = 'acc-2')`],
    ];
    const start = await everything(db);
    for (const [name, change] of cases) {
      await db.prepare(`UPDATE records SET hidden_at = NULL, dropped_at = NULL, due_at = NULL`).run();
      await db.prepare(`DELETE FROM public_route_ids`).run();
      const revision = (await readOwn(db, me, id))?.record?.revision ?? 0;
      let between = '';
      const racing: SharedDb = {
        prepare: (sql) => db.prepare(sql),
        batch: async (statements) => {
          await db.prepare(change).run();
          between = await everything(db);
          return db.batch(statements);
        },
      };
      const now = await contentNow(id);
      if (now === undefined) throw new Error('no record');
      const route = routeLike();
      expect(await addParts(racing, me, { id, revision }, { content: { ...now, route: { route: route.route.id, version: route.version.id } }, route }, NOW), name).toStrictEqual({ refused: 'changed' });
      expect(await everything(db), name).toBe(between);
      expect(between, name).not.toBe(start);
    }
  });
});

describe('出す範囲を狭める', () => {
  test('選んだ部分が、すぐに無くなり、狭めた時刻が残る。もう1度は、何も変えない。中身を見ていなくても（`revision` を言わずに）、効く', async () => {
    const route = routeLike();
    const id = await published(db, me, contentLike({ route }));
    expect(await narrowRecord(env, db, me, id, ['route', 'artifacts'], NOW + 5)).toStrictEqual({ narrowed: { revision: 2 } });
    const now = await contentNow(id);
    expect([now?.route, now?.team?.[0]?.artifacts, now?.team?.[0]?.level, now?.team?.[0]?.constellation, now?.timing.kind]).toStrictEqual([null, null, null, 0, 'splits']);
    expect(await db.prepare(`SELECT narrowed_at, changed_at, route_version FROM records`).first()).toStrictEqual({ narrowed_at: NOW + 5, changed_at: NOW + 5, route_version: null });
    await unchanged(() => narrowRecord(env, db, me, id, ['route', 'artifacts'], NOW + 9), { narrowed: { revision: 2 } });
    expect(await narrowRecord(env, db, me, id, RECORD_PARTS, NOW + 9)).toStrictEqual({ narrowed: { revision: 3 } });
    expect(await contentNow(id)).toStrictEqual(bareLike({ team: now?.team }).content);
  });

  test('狭めた時刻は、掲載した時刻より前にならず、前に狭めた時刻より、必ず大きい（時計が戻っても・同時に2つ来ても）', async () => {
    const id = await published(db, me);
    const at = async () => (await db.prepare(`SELECT narrowed_at FROM records`).first())?.['narrowed_at'];
    await narrowRecord(env, db, me, id, ['tsurumi'], NOW - 5);
    expect(await at()).toBe(NOW);
    // 見たあと、書く前に、もう片方（時刻は、あと）が済む。
    const racing: SharedDb = {
      prepare: (sql) => db.prepare(sql),
      batch: async (statements) => {
        await narrowRecord(env, db, me, id, ['splits'], NOW + 9);
        return db.batch(statements);
      },
    };
    await narrowRecord(env, racing, me, id, ['artifacts'], NOW + 5);
    expect(await at()).toBe(NOW + 10);
  });

  test('中身の変わった時刻は、時計が戻っても・同じ瞬間でも、必ず進む（足す・狭める）', async () => {
    const id = await published(db, me, bareLike());
    const at = async () => (await db.prepare(`SELECT changed_at FROM records`).first())?.['changed_at'];
    expect(await addParts(db, me, { id, revision: 1 }, bareLike({ tsurumi }), NOW - 5)).toHaveProperty('added');
    expect(await at()).toBe(NOW + 1);
    await narrowRecord(env, db, me, id, ['tsurumi'], NOW - 5);
    expect(await at()).toBe(NOW + 2);
    expect(await addParts(db, me, { id, revision: 3 }, bareLike({ tsurumi }), NOW + 9)).toHaveProperty('added');
    expect(await at()).toBe(NOW + 9);
  });

  test('隠された・取り下げた記録も、狭められる。ほかの人の記録・無い番号は gone（待っている直す申請も、変わらない）', async () => {
    const id = await published(db, me);
    await sendFix(db, me, freshKey(), { id, revision: 1 }, contentLike({ gameVersion: '9.9' }), NOW);
    await unchanged(() => narrowRecord(env, db, other, id, ['splits'], NOW), { refused: 'gone' });
    await unchanged(() => narrowRecord(env, db, me, '000000000000', ['splits'], NOW), { refused: 'gone' });
    await db.prepare(`UPDATE records SET hidden_at = 1, dropped_at = 1, due_at = 2`).run();
    expect(await narrowRecord(env, db, me, id, ['splits'], NOW)).toStrictEqual({ narrowed: { revision: 2 } });
  });
});

describe('取り下げる・戻す', () => {
  test('取り下げると、7日あとの、消す時刻が付く。もう1度は、延びない。戻すと、もとのとおり（戻した時刻だけが、残る）', async () => {
    const id = await published(db, me);
    const before = await everything(db);
    const dropped = { dropped: { at: NOW, dueAt: NOW + 7 * DAY_MS } };
    expect(DROP_WAIT_MS).toBe(7 * DAY_MS);
    expect(await dropRecord(env, db, me, id, NOW)).toStrictEqual(dropped);
    await unchanged(() => dropRecord(env, db, me, id, NOW + 1), dropped);
    expect((await readOwn(db, me, id))?.record?.dropped).toStrictEqual({ ...dropped.dropped, erasing: false });
    expect(await returnRecord(env, db, me, id, NOW)).toBe(true);
    await unchanged(() => returnRecord(env, db, me, id, NOW), false);
    expect(await db.prepare(`SELECT returned_at FROM records`).first()).toStrictEqual({ returned_at: NOW + 1 });
    await db.prepare(`UPDATE records SET returned_at = NULL`).run();
    expect(await everything(db)).toBe(before);
  });

  test('消す時刻を過ぎていても、消し始めるまでは、戻せる。消し始めたら、戻せない', async () => {
    const id = await published(db, me);
    await dropRecord(env, db, me, id, NOW - 30 * DAY_MS);
    expect(await returnRecord(env, db, me, id, NOW)).toBe(true);
    await dropRecord(env, db, me, id, NOW);
    await db.prepare(`UPDATE records SET erasing_at = 1`).run();
    await unchanged(() => returnRecord(env, db, me, id, NOW), false);
    expect((await readOwn(db, me, id))?.record?.dropped?.erasing).toBe(true);
  });

  test('ほかの人の記録・無い番号は、gone・false', async () => {
    const id = await published(db, me);
    await unchanged(() => dropRecord(env, db, other, id, NOW), { refused: 'gone' });
    await unchanged(() => dropRecord(env, db, me, '000000000000', NOW), { refused: 'gone' });
    await dropRecord(env, db, me, id, NOW);
    await unchanged(() => returnRecord(env, db, other, id, NOW), false);
  });

  test('席 0 でない人は、出した人ではない（足す・狭める・取り下げる・戻す・直す申請の、どれも）。一覧にも、同じ動画の数えにも、入らない', async () => {
    const id = await published(db, me, bareLike({ tsurumi }));
    await db.prepare(`INSERT INTO record_runners SELECT ?, 1, id FROM runners WHERE account_id = 'acc-2'`).bind(id).run();
    const gone = { refused: 'gone' };
    await unchanged(() => addParts(db, other, { id, revision: 1 }, contentLike(), NOW), gone);
    await unchanged(() => narrowRecord(env, db, other, id, ['tsurumi'], NOW), gone);
    await unchanged(() => dropRecord(env, db, other, id, NOW), gone);
    await unchanged(() => sendFix(db, other, freshKey(), { id, revision: 1 }, bareLike({ gameVersion: '9.9' }), NOW), gone);
    await unchanged(() => readOwn(db, other, id), null);
    expect((await listOwn(db, other, NOW)).records).toStrictEqual([]);
    expect(await sendRecord(db, other, freshKey(), bareLike(), NOW)).toHaveProperty('sent');
    await dropRecord(env, db, me, id, NOW);
    await unchanged(() => returnRecord(env, db, other, id, NOW), false);
  });

  test('取り下げた記録の直す申請を承認しても、取り下げたまま', async () => {
    const id = await published(db, me);
    await sendFix(db, me, freshKey(), { id, revision: 1 }, contentLike({ gameVersion: '9.9' }), NOW);
    await dropRecord(env, db, me, id, NOW);
    expect(await approve(db, id, NOW)).toBe(true);
    const record = (await readOwn(db, me, id))?.record;
    expect([record?.content.gameVersion, record?.dropped?.at]).toStrictEqual(['9.9', NOW]);
  });
});
