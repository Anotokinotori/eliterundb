import { artifactSetCounts, type PartsListPage, partsListOf, type RecordContent, type RecordListPage, recordListOf } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Insider } from '../login/admit.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { bareLike, contentLike, forgetRecords, freshKey, largeLike, NOW, published, racing, routeLike, runnerPerson, sent, VIDEO } from './fake-records.ts';
import { dropRecord, narrowRecord, returnRecord } from './published.ts';
import { sendFix } from './requests.ts';
import type { SentRoute } from './rules.ts';
import type { PublicReply } from './showing.ts';
import { partsPage, publicBody, shownPage } from './shown.ts';
import { PARTS_PAGE_SIZE, shownParts } from './shown-list.ts';
import { type Place, placeOf } from './shown-mark.ts';

// 集計に使う分（DK-0171）：一覧に無い、聖遺物のセットの数・鶴観の配置・ルートの点。共有のデータは、試験の実行環境の D1（手元の入れ物）。

const db: SharedDb = env.DB;
const route = routeLike();
let me: Insider;

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  me = await runnerPerson(db, 'acc-secret-1', '100000000000000777', 'Aki');
});

/** 全部の件（`size` 件ずつ、続きを聞く）。`read` は、1回分を読む所。 */
async function paged<Page extends { readonly next: string | null }>(read: (at: Place | null) => Promise<{ readonly page: Parameters<typeof publicBody>[0] }>): Promise<Page[]> {
  const pages: Page[] = [];
  for (let after: Place | null = null; pages.length < 100; ) {
    const page = JSON.parse(publicBody((await read(after)).page)) as Page;
    pages.push(page);
    if (page.next === null) break;
    after = placeOf(page.next);
  }
  return pages;
}
const partsIn = (size = 100) => paged<PartsListPage>((after) => partsPage(db, after, size));
const listIn = (size = 100) => paged<RecordListPage>((after) => shownPage(db, after, size));
/** 1回で聞いた、全部。 */
async function whole(): Promise<PartsListPage> {
  const [page, ...more] = await partsIn();
  if (page === undefined || more.length > 0) throw new Error('not one page');
  return page;
}
const NOTHING = { records: [], routes: [], after: null, next: null };
const LAYOUT = 'CBCCCBCCCB';
const [MEMBER] = contentLike().content.team ?? [];
/** `route` の、集計に使う点。 */
const marksOf = ({ version }: SentRoute) => ({
  id: version.id,
  warps: version.stops.flatMap((stop) => (stop.kind === 'warp' ? [[stop.at.map, stop.warp]] : [])),
  groups: version.stops.flatMap((stop) => (stop.kind === 'enemyGroup' ? [[stop.at.map, stop.at.floor, Math.round(stop.at.x), Math.round(stop.at.y)]] : [])),
});
const setsOf = ({ team }: RecordContent) => team?.map((member) => (member.artifacts === null ? null : artifactSetCounts(member.artifacts).sort((a, b) => (a.set < b.set ? -1 : 1)))) ?? null;

describe('中身', () => {
  test('記録ごとに、セットの数（編成の順）・鶴観の配置・ルートの版。版ごとに、ワープと敵群の場所。どれも出していない記録は、入らない', async () => {
    const full = contentLike({ route });
    const id = await published(db, me, full);
    await published(db, me, bareLike({ video: 'video000001' }));
    expect(await whole()).toStrictEqual({
      records: [{ id, sets: [[{ set: '14001', count: 4 }]], tsurumi: LAYOUT, route: route.version.id }],
      routes: [{ id: route.version.id, warps: [['teyvat', 'warp-1']], groups: [['teyvat', null, 1, -3], ['teyvat', null, 2, -3]] }],
      after: null,
      next: null,
    });
  });

  test('1つだけ出している記録も、入る。ほかの2つは null。能力値だけを出している人の分は、null', async () => {
    const [sets, tsurumi, used] = [
      bareLike({ video: 'video000001', team: [{ ...MEMBER, artifacts: null }, MEMBER] }),
      bareLike({ video: 'video000002', tsurumi: { cycle: null, layout: LAYOUT } }),
      bareLike({ video: 'video000003', route }),
    ];
    const ids: string[] = [];
    for (const what of [sets, tsurumi, used]) ids.push(await published(db, me, what));
    // 配置の無い鶴観は、出していないのと同じ。
    await published(db, me, bareLike({ video: 'video000004', tsurumi: { cycle: '呼び方', layout: null } }));
    const found = new Map((await whole()).records.map((one) => [one.id, one]));
    expect(ids.map((id) => found.get(id))).toStrictEqual([
      { id: ids[0], sets: [null, [{ set: '14001', count: 4 }]], tsurumi: null, route: null },
      { id: ids[1], sets: null, tsurumi: LAYOUT, route: null },
      { id: ids[2], sets: null, tsurumi: null, route: route.version.id },
    ]);
    expect(found.size).toBe(3);
  });

  test('聖遺物は、部位ごとに置いたものも、セットの数で置いたものも、domain の数え方と同じ。編成の順のまま', async () => {
    const [large] = largeLike().content.team ?? [];
    if (large?.artifacts?.kind !== 'pieces') throw new Error('no pieces');
    const { pieces } = large.artifacts;
    const from = (...sets: readonly string[]) => ({ ...large, artifacts: { kind: 'pieces', pieces: pieces.slice(0, sets.length).map((piece, n) => ({ ...piece, set: sets[n] })) } });
    const summed = (...sets: readonly (readonly [string, number])[]) => ({ ...large, artifacts: { kind: 'sets', sets: sets.map(([set, count]) => ({ set, count })) } });
    const teams = [
      [from('14002', '14001', '14002', '14001', '14002'), from('14001'), { ...large, artifacts: null }, summed(['14003', 2], ['14001', 2])],
      [summed(['14001', 4]), from('14001', '14001', '14001', '14001', '14001'), from()],
    ];
    for (const [n, team] of teams.entries()) {
      const what = bareLike({ video: `video00000${n}`, team });
      const id = await published(db, me, what);
      expect((await whole()).records.find((one) => one.id === id), String(n)).toStrictEqual({ id, sets: setsOf(what.content), tsurumi: null, route: null });
    }
    expect((await whole()).records.find((one) => one.sets?.length === 4 && one.sets[2] === null)?.sets?.[0]).toStrictEqual([{ set: '14001', count: 2 }, { set: '14002', count: 3 }]);
  });

  test('ルートの点は、ワープと、敵群の場所だけ。場所は、整数に丸める。階も出る。通るだけの点は、出ない', async () => {
    const at = (x: number, y: number, floor: string | null = null, map = '2') => ({ map, floor, x, y });
    const used = {
      ...route,
      version: { ...route.version, stops: [{ kind: 'warp', warp: '10', at: at(1, 2), name: '名' }, { kind: 'via', at: at(3, 4) }, { kind: 'enemyGroup', at: at(-4_321.6, 87.6), name: '名', plannedCount: 3 }, { kind: 'enemyGroup', at: at(0.2, -0.2, '372', '7'), name: null, plannedCount: null }, { kind: 'warp', warp: '10', at: at(1, 2, null, '7'), name: null }] },
    } as unknown as SentRoute;
    await published(db, me, contentLike({ route: used }));
    expect((await whole()).routes).toStrictEqual([{ id: route.version.id, warps: [['2', '10'], ['7', '10']], groups: [['2', null, -4_322, 88], ['7', '372', 0, 0]] }]);
  });

  test('同じ版を使った記録がいくつあっても、版は、1回の中に1つ。版が違えば、別', async () => {
    const other = routeLike({ route: 2, version: 2, count: 5 });
    for (const [n, used] of [route, route, other, route].entries()) await published(db, me, contentLike({ route: used, video: `video00000${n}` }));
    const page = await whole();
    expect(page.records.map((one) => String(one.route)).sort()).toStrictEqual([route, route, route, other].map(({ version }) => version.id));
    expect(page.routes).toStrictEqual([marksOf(route), marksOf(other)]);
  });

  test('出してはいけないものは、1字も入らない（名前・呼び方・数・部位・能力値・説明・アカウント）', async () => {
    const what = largeLike();
    const used = { ...route, route: { ...route.route, name: 'himitsu-route' }, version: { ...route.version, stops: route.version.stops.map((stop) => (stop.kind === 'enemyGroup' ? { ...stop, name: 'himitsu-ten', plannedCount: 98_765 } : stop)) } } as SentRoute;
    const id = await published(db, me, contentLike({ ...what.content, video: VIDEO, route: used, tsurumi: { cycle: 'himitsu-yobikata', layout: LAYOUT }, description: 'himitsu-setsumei' }));
    const text = publicBody((await partsPage(db, null, 10)).page);
    expect(Object.keys(JSON.parse(text) as object)).toStrictEqual(['records', 'routes', 'after', 'next']);
    for (const word of [id, LAYOUT, used.version.id, '"count":5']) expect(text, word).toContain(word);
    for (const word of ['himitsu', '入口', used.route.id, '98765', 'flower', 'critRate', 'level', 'stats', 'talents', 'Aki', 'acc-secret', '0000777', VIDEO, '600000', '598800', 'hidden', 'revision']) expect(text, word).not.toContain(word);
  });
});

describe('見せない', () => {
  test('申請のあいだ・直す申請の中身は、入らない', async () => {
    await sent(db, me, contentLike({ route }));
    expect(await whole()).toStrictEqual(NOTHING);
    const id = await published(db, me, bareLike({ video: 'video000001' }));
    await sendFix(db, me, freshKey(), { id, revision: 1 }, contentLike({ video: 'video000001', route }), NOW);
    expect(await whole()).toStrictEqual(NOTHING);
  });

  test('引っ込めた部分は、すぐ消える。ほかの部分は、残る。全部を引っ込めると、記録ごと消える', async () => {
    const id = await published(db, me, contentLike({ route }));
    const [record] = (await whole()).records;
    await narrowRecord(env, db, me, id, ['splits', 'loadExcluded', 'description'], NOW);
    expect(await whole()).toStrictEqual({ ...NOTHING, records: [record], routes: [marksOf(route)] });
    await narrowRecord(env, db, me, id, ['route'], NOW);
    expect(await whole()).toStrictEqual({ ...NOTHING, records: [{ ...record, route: null }] });
    await narrowRecord(env, db, me, id, ['artifacts'], NOW);
    expect(await whole()).toStrictEqual({ ...NOTHING, records: [{ ...record, route: null, sets: null }] });
    await narrowRecord(env, db, me, id, ['tsurumi'], NOW);
    expect(await whole()).toStrictEqual(NOTHING);
  });

  test('隠した・取り下げた・退会の予約がある・アカウントを消した記録は、ルートの点も一緒に、入らない。戻すと、また入る', async () => {
    const id = await published(db, me, contentLike({ route }));
    const before = await whole();
    expect([before.records.length, before.routes.length]).toStrictEqual([1, 1]);
    const steps: readonly (readonly [string, () => Promise<unknown>, (() => Promise<unknown>) | null])[] = [
      ['隠した', () => db.prepare(`UPDATE records SET hidden_at = 1`).run(), () => db.prepare(`UPDATE records SET hidden_at = NULL`).run()],
      ['取り下げた', () => dropRecord(env, db, me, id, NOW), () => returnRecord(env, db, me, id, NOW)],
      ['退会の予約', () => db.prepare(`INSERT INTO withdrawals VALUES (?, 1, 2, NULL)`).bind(me.id).run(), () => db.prepare(`DELETE FROM withdrawals`).run()],
      ['消した', () => db.prepare(`DELETE FROM accounts`).run(), null],
    ];
    for (const [name, work, undo] of steps) {
      await work();
      expect(await whole(), name).toStrictEqual(NOTHING);
      if (undo === null) continue;
      await undo();
      expect(await whole(), name).toStrictEqual(before);
    }
  });

  test('2人の記録で、ルートの持ち主だけが退会の予約をしていれば、記録は残り、ルートの点は、入らない', async () => {
    const other = await runnerPerson(db, 'acc-secret-2', '100000000000000778', 'Bun');
    const id = await published(db, me, contentLike({ route }));
    await db.prepare(`INSERT INTO record_runners SELECT ?, 1, id FROM runners WHERE account_id = ?`).bind(id, other.id).run();
    await db.prepare(`INSERT INTO withdrawals VALUES (?, 1, 2, NULL)`).bind(me.id).run();
    expect(await whole()).toMatchObject({ records: [{ id }], routes: [] });
  });
});

describe('1回分ずつ', () => {
  test('一覧と同じ並び・同じ切れ目。何も出していない記録も、件数に数える。そろえると、1つになる', async () => {
    const other = routeLike({ route: 2, version: 2 });
    // 並び：出している・いない・いない・いない・出している・いる・いる。
    const made = [{ route }, null, null, null, { route: other }, { route }, {}];
    const ids: string[] = [];
    for (const [n, more] of made.entries()) {
      const video = `video00000${n}`;
      const id = await published(db, me, more === null ? bareLike({ video }) : contentLike({ video, ...more }));
      // 同じ時刻の組が、切れ目をまたぐ。
      await db.prepare(`UPDATE records SET published_at = ? WHERE id = ?`).bind(NOW - Math.floor(n / 2), id).run();
      ids.push(id);
    }
    const all = await whole();
    expect(all.records).toHaveLength(4);
    const order = (await listIn()).flatMap(({ records }) => records.map(({ id }) => id));
    expect(all.records.map(({ id }) => id)).toStrictEqual(order.filter((id) => [0, 4, 5, 6].some((n) => ids[n] === id)));
    let empty = 0;
    for (const size of [1, 2, 3, 6, 7, 8]) {
      const [pages, lists] = [await partsIn(size), await listIn(size)];
      expect(pages.map(({ after, next }) => [after, next]), String(size)).toStrictEqual(lists.map(({ after, next }) => [after, next]));
      expect(pages.flatMap(({ records }) => records), String(size)).toStrictEqual(all.records);
      empty += pages.filter(({ records, next }) => records.length === 0 && next !== null).length;
      for (const { records, routes } of pages) expect(routes.map(({ id }) => id), String(size)).toStrictEqual([...new Set(records.flatMap((one) => one.route ?? []))].sort());
      const parts = partsListOf(pages);
      expect([parts?.records.size, parts?.routes.size, recordListOf(lists)?.records.length], String(size)).toStrictEqual([4, 2, 7]);
      for (const [at] of pages.entries()) expect(partsListOf(pages.filter((_, n) => n !== at)), `${size} ${at}`).toBeNull();
    }
    expect(empty).toBeGreaterThan(0);
  });

  test('印・記録・ルートは、1つの取引で読む。どちらの文も、並びの索引で、続きの場所から読む', async () => {
    const [asked, together]: [string[], number[]] = [[], []];
    await partsPage({ prepare: (sql) => (asked.push(sql), db.prepare(sql)), batch: (statements) => (together.push(statements.length), db.batch(statements)) }, null, 2);
    expect([asked.length, together]).toStrictEqual([3, [3]]);
    const reading = asked.filter((sql) => sql.includes('FROM records AS r'));
    expect(reading).toHaveLength(2);
    for (const sql of reading) {
      const { results } = await db.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(1, '', 3).all<{ detail: string }>();
      expect(results.map(({ detail }) => detail).join(' | ')).toMatch(/(?:SEARCH|SCAN) r USING INDEX records_published/);
    }
  });
});

describe('答え', () => {
  const ASK = { after: null, commit: 'c'.repeat(40), held: null };
  const shownIn = (reply: PublicReply<PartsListPage, 'changed'> | null) => {
    if (reply === null || !('show' in reply)) throw new Error(JSON.stringify(reply));
    return { page: JSON.parse(publicBody(reply.show)) as PartsListPage, tag: reply.tag ?? '' };
  };

  test('変わっていなければ、変わっていないと答え、変われば、新しい答えと ETag。前の続きの値は、`changed`。続きの途中で変わっても、同じ', async () => {
    expect(PARTS_PAGE_SIZE).toBe(200);
    const ids: string[] = [];
    for (let n = 0; n < 3; n++) ids.push(await published(db, me, contentLike({ route, video: `video00000${n}` })));
    const ask = shownParts(2);
    const first = shownIn(await ask(db, ASK));
    expect([first.page.records.length, first.tag]).toStrictEqual([2, expect.stringMatching(/^W\/"[0-9a-f]{32}"$/)]);
    expect(await ask(db, { ...ASK, held: first.tag })).toStrictEqual({ unchanged: first.tag });
    expect(shownIn(await ask(db, { ...ASK, after: first.page.next })).page).toMatchObject({ records: [expect.anything()], after: first.page.next, next: null });
    const change = () => narrowRecord(env, db, me, ids[0] ?? '', ['route'], NOW);
    expect(await shownParts(2)(racing(db, change), { ...ASK, after: first.page.next })).toStrictEqual({ refused: 'changed' });
    expect(await ask(db, { ...ASK, after: first.page.next })).toStrictEqual({ refused: 'changed' });
    const second = shownIn(await ask(db, { ...ASK, held: first.tag }));
    expect(second.tag).not.toBe(first.tag);
    expect(await ask(db, { ...ASK, after: 'x' })).toBeNull();
  });
});
