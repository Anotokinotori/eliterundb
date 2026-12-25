import { DAY_MS, type EpochMs, runDateOf } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Insider } from '../login/admit.ts';
import { migrate, type SharedDb, type SharedStatement } from '../shared/db.ts';
import { approve, bareLike, contentLike, everything, forgetRecords, freshKey, NOW, personOf, published, routeLike, runnerPerson, sent } from './fake-records.ts';
import { readOwn } from './own.ts';
import { dropRecord, narrowRecord } from './published.ts';
import { cancelRequest, DECLINED_KEEP_MS, resend, sendFix, sendRecord, sweepDeclined } from './requests.ts';
import { WAITING_BYTES, WAITING_MAX } from './rules.ts';

// 記録の申請（DK-0126）。共有のデータは、試験の実行環境の D1（手元の入れ物）。道を通した確かめは、api-records.test.ts。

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

const video = (n: number) => `video${String(n).padStart(6, '0')}`;
const count = async () => (await db.prepare(`SELECT COUNT(*) AS n FROM record_requests`).first<{ n: number }>())?.n;
const decline = (id: string, at = NOW) => db.prepare(`UPDATE record_requests SET declined_at = ?, declined_for = 'video' WHERE id = ?`).bind(at, id).run();
/** 書く文を送る直前に、1度だけ、`change` をはさむ（読んでから書くまでに、ほかの操作が済む）。 */
function between(change: () => Promise<unknown>): SharedDb {
  let done = false;
  const once = async () => {
    if (done) return;
    done = true;
    await change();
  };
  const late = (statement: SharedStatement): SharedStatement => ({ ...statement, bind: (...values) => late(statement.bind(...values)), first: async <T>() => (await once(), statement.first<T>()) });
  return {
    prepare: (sql) => (sql.startsWith('UPDATE record_requests') ? late(db.prepare(sql)) : db.prepare(sql)),
    batch: async (statements) => (await once(), db.batch(statements)),
  };
}
/** 何も変わらずに、その答えになる。 */
async function unchanged(work: () => Promise<unknown>, answer: unknown): Promise<void> {
  const before = await everything(db);
  expect(await work()).toStrictEqual(answer);
  expect(await everything(db)).toBe(before);
}

describe('申請する', () => {
  test('1行できて、本人が、送ったとおりの中身とルートを読める。ほかの人からは、無いのと同じ', async () => {
    const what = contentLike({ route: routeLike() });
    const id = await sent(db, me, what);
    expect(id).toMatch(/^[0-9a-hjkmnp-tv-z]{12}$/);
    expect(await readOwn(db, me, id)).toStrictEqual({ source: null, record: null, request: { id, fixes: false, revision: 1, askedAt: NOW, declined: null, ...what } });
    expect(await readOwn(db, other, id)).toBeNull();
  });

  test('同じ `key` で、もう1度・同時に送っても、1つだけで、同じ番号が返る（中身が違っても、はじめのまま）。`key` は、人ごと', async () => {
    const key = freshKey();
    const answers = await Promise.all([1, 2, 3].map(() => sendRecord(db, me, key, contentLike(), NOW)));
    expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
    await unchanged(() => sendRecord(db, me, key, contentLike({ video: video(2), gameVersion: '9.9' }), NOW + 5), answers[0]);
    expect(await count()).toBe(1);
    const theirs = await sendRecord(db, other, key, contentLike(), NOW);
    if (!('sent' in theirs)) throw new Error(theirs.refused);
    expect(theirs).not.toStrictEqual(answers[0]);
    expect((await readOwn(db, other, theirs.sent.id))?.request?.id).toBe(theirs.sent.id);
    expect(await count()).toBe(2);
  });

  test('名前を決めていなければ、no-name', async () => {
    const nameless = await personOf(db, 'acc-3', '3');
    await unchanged(() => sendRecord(db, nameless, freshKey(), contentLike({ route: routeLike() }), NOW), { refused: 'no-name' });
  });

  test('日付は、明日まで（日の替わり目は、日本時間の5時）', async () => {
    const [tomorrow, later] = [1, 2].map((days) => runDateOf((NOW + days * DAY_MS) as EpochMs));
    await unchanged(() => sendRecord(db, me, freshKey(), contentLike({ date: later }), NOW), { refused: 'date' });
    expect(await sendRecord(db, me, freshKey(), contentLike({ date: tomorrow }), NOW)).toHaveProperty('sent');
  });

  test('編成が区分に合わない・決められない（表に無いキャラ・編成が無い）なら、category。「飯あり」のほかの区分では、見ない', async () => {
    const food = { food: true };
    const member = contentLike().content.team?.[0];
    const teams = [[{ ...member, constellation: 6 }], [{ ...member, character: 'nobody' }], null];
    for (const team of teams) await unchanged(() => sendRecord(db, me, freshKey(), contentLike({ conditions: food, team }), NOW), { refused: 'category' });
    expect(await sendRecord(db, me, freshKey(), contentLike({ conditions: food }), NOW)).toHaveProperty('sent');
    for (const [n, team] of teams.entries()) expect(await sendRecord(db, me, freshKey(), contentLike({ team, video: video(n) }), NOW)).toHaveProperty('sent');
  });

  test('同じ区分・同じ動画の、自分の申請・断られた申請・記録・取り下げた記録があれば、twice と、その番号。区分か動画が違えば、通る', async () => {
    const id = await sent(db, me);
    const again = () => sendRecord(db, me, freshKey(), bareLike(), NOW);
    await unchanged(again, { refused: 'twice', other: { kind: 'request', id } });
    await decline(id);
    await unchanged(again, { refused: 'twice', other: { kind: 'request', id } });
    const done = await sendRecord(db, other, freshKey(), contentLike(), NOW);
    expect(done, 'ほかの人の、同じ動画').toHaveProperty('sent');
    const mine = await published(db, me, contentLike({ video: video(1) }));
    const same = () => sendRecord(db, me, freshKey(), bareLike({ video: video(1) }), NOW);
    await unchanged(same, { refused: 'twice', other: { kind: 'record', id: mine } });
    await dropRecord(env, db, me, mine, NOW);
    await unchanged(same, { refused: 'twice', other: { kind: 'record', id: mine } });
    expect(await sendRecord(db, me, freshKey(), bareLike({ video: video(1), conditions: { wl8: true } }), NOW)).toHaveProperty('sent');
  });

  test('待っている申請は、10 件まで。断られたものは、数えない。ほかの人の分も、数えない', async () => {
    const ids: string[] = [];
    for (let n = 0; n < WAITING_MAX; n++) ids.push(await sent(db, me, bareLike({ video: video(n) })));
    const more = () => sendRecord(db, me, freshKey(), bareLike({ video: video(99) }), NOW);
    await unchanged(more, { refused: 'full' });
    expect(await sendRecord(db, other, freshKey(), bareLike(), NOW)).toHaveProperty('sent');
    await decline(ids[0] ?? '');
    expect(await more()).toHaveProperty('sent');
    // 断られたものを、出し直すと、また数える。
    await unchanged(() => resend(db, me, { id: ids[0] ?? '', revision: 1 }, bareLike({ video: video(0) }), NOW), { refused: 'full' });
    // 待っているものの出し直しは、自分の分を、2つに数えない。
    expect(await resend(db, me, { id: ids[1] ?? '', revision: 1 }, contentLike({ video: video(1) }), NOW)).toHaveProperty('sent');
  });

  test('待っている申請の、大きさの合計にも、上限がある（ちょうどまで、受ける）', async () => {
    const id = await sent(db, me, bareLike({ video: video(1) }));
    const small = bareLike({ video: video(2) });
    await sent(db, me, small);
    const bytes = (await db.prepare(`SELECT bytes FROM record_requests WHERE video = ?`).bind(video(2)).first<{ bytes: number }>())?.bytes ?? 0;
    await db.prepare(`DELETE FROM record_requests WHERE video = ?`).bind(video(2)).run();
    await db.prepare(`UPDATE record_requests SET bytes = ? WHERE id = ?`).bind(WAITING_BYTES - bytes + 1, id).run();
    await unchanged(() => sendRecord(db, me, freshKey(), small, NOW), { refused: 'full' });
    await db.prepare(`UPDATE record_requests SET bytes = ? WHERE id = ?`).bind(WAITING_BYTES - bytes, id).run();
    expect(await sendRecord(db, me, freshKey(), small, NOW)).toHaveProperty('sent');
  });
});

describe('ルートの番号（DK-0047）', () => {
  test('ほかの人が公開に使ったルートの番号・版の番号は、route。自分の番号と、だれも使っていない番号は、通る', async () => {
    await published(db, other, contentLike({ route: routeLike() }));
    await unchanged(() => sendRecord(db, me, freshKey(), contentLike({ route: routeLike({ version: 2 }) }), NOW), { refused: 'route' });
    await unchanged(() => sendRecord(db, me, freshKey(), contentLike({ route: routeLike({ route: 2 }) }), NOW), { refused: 'route' });
    expect(await sendRecord(db, me, freshKey(), contentLike({ route: routeLike({ route: 2, version: 2 }) }), NOW)).toHaveProperty('sent');
    expect(await sendRecord(db, other, freshKey(), contentLike({ route: routeLike(), video: video(1) }), NOW)).toHaveProperty('sent');
  });

  test('持ち主のいなくなった番号も、使えない', async () => {
    const { route, version } = routeLike();
    for (const id of [route.id, version.id]) {
      await db.prepare(`DELETE FROM public_route_ids`).run();
      await db.prepare(`INSERT INTO public_route_ids VALUES (?, NULL)`).bind(id).run();
      await unchanged(() => sendRecord(db, me, freshKey(), contentLike({ route: routeLike() }), NOW), { refused: 'route' });
    }
  });

  test('自分が公開した版でも、中身か、ルートが違えば、route。同じなら、見出しが違っても通り、見出しは、はじめのまま', async () => {
    await published(db, me, contentLike({ route: routeLike({ reuse: false }) }));
    const send = (route: ReturnType<typeof routeLike>) => sendRecord(db, me, freshKey(), contentLike({ route, video: video(1) }), NOW);
    await unchanged(() => send(routeLike({ mark: 2 })), { refused: 'route' });
    await unchanged(() => send(routeLike({ count: 4 })), { refused: 'route' });
    await unchanged(() => send(routeLike({ route: 2 })), { refused: 'route' });
    const done = await send(routeLike({ reuse: true, name: '別の名' }));
    if (!('sent' in done)) throw new Error(done.refused);
    expect(await approve(db, done.sent.id, 1)).toBe(true);
    expect((await db.prepare(`SELECT name, reuse FROM public_routes`).all()).results).toStrictEqual([{ name: 'いつものルート', reuse: 0 }]);
    expect((await db.prepare(`SELECT COUNT(*) AS n FROM public_route_versions`).first<{ n: number }>())?.n).toBe(1);
  });
});

describe('出し直す', () => {
  test('中身が替わり、`revision` が1つ進み、断りが消える。番号は、同じ', async () => {
    const id = await sent(db, me);
    await decline(id);
    expect((await readOwn(db, me, id))?.request?.declined).toStrictEqual({ at: NOW, for: 'video' });
    const next = bareLike({ gameVersion: '9.9' });
    expect(await resend(db, me, { id, revision: 1 }, next, NOW + 9)).toStrictEqual({ sent: { id, revision: 2 } });
    expect(await readOwn(db, me, id)).toStrictEqual({ source: null, record: null, request: { id, fixes: false, revision: 2, askedAt: NOW + 9, declined: null, ...next } });
    expect(await db.prepare(`SELECT declined_at, declined_for FROM record_requests`).first()).toStrictEqual({ declined_at: null, declined_for: null });
  });

  test('見た `revision` と違えば、changed。同時に2つ来ても、効くのは1つ', async () => {
    const id = await sent(db, me);
    const answers = await Promise.all([1, 2].map((n) => resend(db, me, { id, revision: 1 }, contentLike({ gameVersion: `${n}.0` }), NOW)));
    expect(answers.filter((answer) => typeof answer === 'object' && 'sent' in answer)).toHaveLength(1);
    expect(answers).toContainEqual({ refused: 'changed' });
    await unchanged(() => resend(db, me, { id, revision: 1 }, contentLike(), NOW), { refused: 'changed' });
    await unchanged(() => resend(db, me, { id, revision: 3 }, contentLike(), NOW), { refused: 'changed' });
  });

  test('読んでから書くまでに、申請が変わった・無くなった・ほかの人のものになったら、changed で、何も書かない', async () => {
    for (const change of [`UPDATE record_requests SET revision = revision + 1`, `DELETE FROM record_requests`, `UPDATE record_requests SET account_id = 'acc-2'`]) {
      await db.prepare(`DELETE FROM record_requests`).run();
      const id = await sent(db, me);
      let after = '';
      const racing = between(async () => {
        await db.prepare(change).run();
        after = await everything(db);
      });
      expect(await resend(racing, me, { id, revision: 1 }, contentLike({ gameVersion: '9.9' }), NOW + 9), change).toStrictEqual({ refused: 'changed' });
      expect(await everything(db), change).toBe(after);
    }
  });

  test('ほかの人の申請・無い番号・取り消した申請・承認された申請は、どれも gone。送るときと、同じ確かめを通す', async () => {
    const id = await sent(db, me);
    await unchanged(() => resend(db, other, { id, revision: 1 }, contentLike(), NOW), { refused: 'gone' });
    await unchanged(() => resend(db, me, { id: '000000000000', revision: 1 }, contentLike(), NOW), { refused: 'gone' });
    await unchanged(() => resend(db, me, { id, revision: 1 }, contentLike({ date: '2030-01-01' }), NOW), { refused: 'date' });
    const second = await sent(db, me, contentLike({ video: video(1) }));
    await unchanged(() => resend(db, me, { id: second, revision: 1 }, contentLike(), NOW), { refused: 'twice', other: { kind: 'request', id } });
    await approve(db, id, 1);
    await unchanged(() => resend(db, me, { id, revision: 1 }, contentLike(), NOW), { refused: 'gone' });
    await cancelRequest(db, me, second);
    await unchanged(() => resend(db, me, { id: second, revision: 1 }, contentLike(), NOW), { refused: 'gone' });
  });
});

describe('直す申請', () => {
  test('承認までは、前の中身のまま。承認すると、替わる。番号は、同じ', async () => {
    const id = await published(db, me);
    const next = contentLike({ gameVersion: '9.9' });
    expect(await sendFix(db, me, freshKey(), { id, revision: 1 }, next, NOW)).toStrictEqual({ sent: { id, revision: NOW } });
    const one = await readOwn(db, me, id);
    expect([one?.record?.content.gameVersion, one?.request?.content.gameVersion, one?.request?.fixes]).toStrictEqual(['6.2', '9.9', true]);
    expect(await approve(db, id, NOW, NOW + 7)).toBe(true);
    expect(await readOwn(db, me, id)).toStrictEqual({ source: null, record: { id, revision: 2, publishedAt: NOW, changedAt: NOW + 7, hidden: false, dropped: null, content: next.content }, request: null });
  });

  test('ほかの人の記録・無い番号は gone。見た `revision` と違う・取り下げてあるは changed。待っているものがあれば twice（同じ `key` なら、同じ申請）', async () => {
    const id = await published(db, me);
    const next = contentLike({ gameVersion: '9.9' });
    const fix = (who: Insider, revision = 1, key = freshKey(), to = id) => sendFix(db, who, key, { id: to, revision }, next, NOW);
    await unchanged(() => fix(other), { refused: 'gone' });
    await unchanged(() => fix(me, 1, freshKey(), '000000000000'), { refused: 'gone' });
    await unchanged(() => fix(me, 2), { refused: 'changed' });
    const key = freshKey();
    const answers = await Promise.all([fix(me, 1, key), fix(me, 1, key)]);
    expect(answers).toStrictEqual([{ sent: { id, revision: NOW } }, { sent: { id, revision: NOW } }]);
    await unchanged(() => fix(me), { refused: 'twice', other: { kind: 'request', id } });
    await decline(id);
    await unchanged(() => fix(me), { refused: 'twice', other: { kind: 'request', id } });
    await cancelRequest(db, me, id);
    await dropRecord(env, db, me, id, NOW);
    await unchanged(() => fix(me), { refused: 'changed' });
  });

  test('送り直し（同じ `key`）は、前に受けた申請を返し、何も変えない。そのあとで、記録が変わっていれば、changed（申請は、残る）', async () => {
    const id = await published(db, me);
    const key = freshKey();
    const again = () => sendFix(db, me, key, { id, revision: 1 }, contentLike({ gameVersion: '9.9' }), NOW);
    const answer = { sent: { id, revision: NOW } };
    expect(await again()).toStrictEqual(answer);
    await unchanged(again, answer);
    await narrowRecord(env, db, me, id, ['splits'], NOW);
    await unchanged(again, { refused: 'changed' });
    expect((await readOwn(db, me, id))?.request).toMatchObject({ revision: NOW + 1, content: { gameVersion: '9.9' } });
  });

  test('読んでから書くまでに、記録が変わった・取り下げた・ほかの人のものになった・別の直す申請が入ったら、changed で、何も書かない', async () => {
    const id = await published(db, me);
    const fix = (to: SharedDb, gameVersion: string) => sendFix(to, me, freshKey(), { id, revision: 1 }, contentLike({ gameVersion }), NOW);
    const [mine, theirs] = ['acc-1', 'acc-2'].map((account) => `UPDATE record_runners SET runner_id = (SELECT id FROM runners WHERE account_id = '${account}')`);
    const changes: readonly [string, () => Promise<unknown>, string][] = [
      ['変わった', () => db.prepare(`UPDATE records SET revision = 2`).run(), `UPDATE records SET revision = 1`],
      ['取り下げた', () => db.prepare(`UPDATE records SET dropped_at = 1, due_at = 2`).run(), `UPDATE records SET dropped_at = NULL, due_at = NULL`],
      ['ほかの人のもの', () => db.prepare(theirs ?? '').run(), mine ?? ''],
      ['別の直す申請', () => fix(db, '8.8'), `DELETE FROM record_requests`],
    ];
    for (const [name, change, back] of changes) {
      let after = '';
      const racing = between(async () => {
        await change();
        after = await everything(db);
      });
      expect(await fix(racing, '9.9'), name).toStrictEqual({ refused: 'changed' });
      expect(await everything(db), name).toBe(after);
      await db.prepare(back).run();
    }
    expect(await fix(db, '9.9')).toHaveProperty('sent');
  });

  test('同じ中身・出す範囲だけを変えた中身は、直す申請ではない（出し直しでも）', async () => {
    const id = await published(db, me);
    for (const same of [contentLike(), contentLike({ description: null }), contentLike({ timing: { kind: 'total', totalMs: 600_000 }, measuredBy: null })]) {
      await unchanged(() => sendFix(db, me, freshKey(), { id, revision: 1 }, same, NOW), 'not-a-fix');
    }
    await sendFix(db, me, freshKey(), { id, revision: 1 }, contentLike({ gameVersion: '9.9' }), NOW);
    await unchanged(() => resend(db, me, { id, revision: NOW }, contentLike(), NOW), 'not-a-fix');
  });

  test('別の自分の記録と、同じ区分・同じ動画になる直しは、twice。自分自身は、数えない', async () => {
    const id = await published(db, me);
    const second = await published(db, me, contentLike({ video: video(1) }));
    await unchanged(() => sendFix(db, me, freshKey(), { id: second, revision: 1 }, contentLike(), NOW), { refused: 'twice', other: { kind: 'record', id } });
    expect(await sendFix(db, me, freshKey(), { id: second, revision: 1 }, contentLike({ video: video(1), gameVersion: '9.9' }), NOW)).toHaveProperty('sent');
  });

  test('狭めると、待っている直す申請の中身からも、同じ部分が無くなり、`revision` が進む（見た人は、もう承認できない）', async () => {
    const route = routeLike();
    const id = await published(db, me, contentLike({ route }));
    await sendFix(db, me, freshKey(), { id, revision: 1 }, contentLike({ route, gameVersion: '9.9' }), NOW);
    expect(await narrowRecord(env, db, me, id, ['splits', 'route', 'description'], NOW)).toStrictEqual({ narrowed: { revision: 2 } });
    const request = (await readOwn(db, me, id))?.request;
    expect([request?.revision, request?.content.timing.kind, request?.content.route, request?.route, request?.content.description, request?.content.gameVersion]).toStrictEqual([NOW + 1, 'total', null, null, null, '9.9']);
    const row = await db.prepare(`SELECT route_version, bytes, LENGTH(CAST(core AS BLOB)) + LENGTH(CAST(extras AS BLOB)) AS size FROM record_requests`).first<{ route_version: string | null; bytes: number; size: number }>();
    expect([row?.route_version, row?.bytes]).toStrictEqual([null, row?.size]);
    expect(await approve(db, id, NOW)).toBe(false);
    expect(await approve(db, id, NOW + 1)).toBe(true);
    const record = (await readOwn(db, me, id))?.record;
    expect([record?.content.timing.kind, record?.content.route, record?.content.description, record?.content.gameVersion]).toStrictEqual(['total', null, null, '9.9']);
  });
});

describe('記録を狭めたあとの、前の画面からの出し直し', () => {
  test('引っ込めた部分が、記録にだけあっても、待っている直す申請の `revision` が進み、前に見た `revision` での出し直しは、changed', async () => {
    const id = await published(db, me);
    // 同じ部分を出している、別の記録は、関わらない。
    await published(db, me, contentLike({ video: video(1) }));
    await sendFix(db, me, freshKey(), { id, revision: 1 }, contentLike({ gameVersion: '9.9', tsurumi: null }), NOW);
    expect(await narrowRecord(env, db, me, id, ['tsurumi'], NOW)).toStrictEqual({ narrowed: { revision: 2 } });
    await unchanged(() => resend(db, me, { id, revision: NOW }, contentLike({ gameVersion: '9.9' }), NOW), { refused: 'changed' });
    // もう引っ込めてある部分を、もう1度狭めても、記録も、申請も、変わらない。
    await unchanged(() => narrowRecord(env, db, me, id, ['tsurumi'], NOW), { narrowed: { revision: 2 } });
    expect(await resend(db, me, { id, revision: NOW + 1 }, contentLike({ gameVersion: '9.8', tsurumi: null }), NOW)).toStrictEqual({ sent: { id, revision: NOW + 2 } });
  });

  test('引っ込める部分が、待っている直す申請にだけあれば、申請から無くなる。前に見た `revision` では、承認できない', async () => {
    const id = await published(db, me, contentLike({ tsurumi: null }));
    await sendFix(db, me, freshKey(), { id, revision: 1 }, contentLike({ gameVersion: '9.9' }), NOW);
    // 記録は変わらないので、記録の `revision` は、そのまま。
    expect(await narrowRecord(env, db, me, id, ['tsurumi'], NOW)).toStrictEqual({ narrowed: { revision: 1 } });
    const request = (await readOwn(db, me, id))?.request;
    expect([request?.revision, request?.content.tsurumi, request?.content.gameVersion]).toStrictEqual([NOW + 1, null, '9.9']);
    expect(await approve(db, id, NOW)).toBe(false);
    expect(await approve(db, id, NOW + 1)).toBe(true);
    const record = (await readOwn(db, me, id))?.record;
    expect([record?.content.tsurumi, record?.content.gameVersion]).toStrictEqual([null, '9.9']);
  });
});

describe('取り消す・片付ける', () => {
  test('取り消すと、行が無くなり、もう承認できない。2度めは false。ほかの人の申請は、消えない', async () => {
    const id = await sent(db, me);
    await unchanged(() => cancelRequest(db, other, id), false);
    expect(await cancelRequest(db, me, id)).toBe(true);
    expect(await cancelRequest(db, me, id)).toBe(false);
    expect(await count()).toBe(0);
    await unchanged(() => approve(db, id, 1), false);
  });

  test('直す申請を取り消しても、掲載した記録は、そのまま', async () => {
    const id = await published(db, me);
    await sendFix(db, me, freshKey(), { id, revision: 1 }, contentLike({ gameVersion: '9.9' }), NOW);
    expect(await cancelRequest(db, me, id)).toBe(true);
    expect((await readOwn(db, me, id))?.record?.content.gameVersion).toBe('6.2');
  });

  test('断られてから 30 日を過ぎた申請だけが、消える', async () => {
    const ids = [await sent(db, me), await sent(db, me, contentLike({ video: video(1) })), await sent(db, me, contentLike({ video: video(2) }))];
    await decline(ids[0] ?? '', NOW - DECLINED_KEEP_MS);
    await decline(ids[1] ?? '', NOW - DECLINED_KEEP_MS + 1);
    await sweepDeclined(db, NOW);
    expect((await db.prepare(`SELECT id FROM record_requests ORDER BY video`).all<{ id: string }>()).results.map((row) => row.id).sort()).toStrictEqual(ids.slice(1).sort());
  });
});
