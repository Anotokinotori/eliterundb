import { type CharacterKey, costsOf, recordListOf, type RecordListPage, recordSummary, splitContent, type WeaponKey } from '@eliterundb/domain';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { readCosts } from '../catalog/entries.ts';
import type { Insider } from '../login/admit.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { bareLike, contentLike, forgetRecords, freshKey, NOW, published, routeLike, runnerPerson, sent } from './fake-records.ts';
import { listOwn } from './own.ts';
import { dropRecord, narrowRecord, returnRecord } from './published.ts';
import { sendFix } from './requests.ts';
import { isShown, publicAnswer, publicBody, type Shown, shownPage, shownRecord, shownRoute, shownRunner } from './shown.ts';
import { type Place, placeOf } from './shown-mark.ts';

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
  expect(record).toStrictEqual({ id, content: what.content, runners: [runner], publishedAt: NOW, source: null, route: { ...route, runner } });
  expect(person).toStrictEqual({ ...runner, records: [{ id, summary: recordSummary(splitContent(what.content)), publishedAt: NOW, source: null }] });
  expect(shownVersion).toStrictEqual({ ...route, runner });
  expect(JSON.stringify([record, person, shownVersion])).not.toMatch(/acc-secret|0000777/);
});

test('1件の全部（記録・走者・ルート）は、1つの取引で読む', async () => {
  const id = await published(db, me, contentLike({ route }));
  const [asked, together]: [string[], number[]] = [[], []];
  const seenBy: SharedDb = { prepare: (sql) => (asked.push(sql), db.prepare(sql)), batch: (statements) => (together.push(statements.length), db.batch(statements)) };
  expect(await shownRecord(seenBy, id)).toStrictEqual(await shownRecord(db, id));
  expect([asked.length, together]).toStrictEqual([3, [3]]);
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
    expect(await shownRecord(db, id)).toMatchObject({ content: { route: null }, route: null });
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
    expect((await shownRecord(db, id))?.route, '予約した人のルート').toBeNull();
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

/** 一覧の全部の件（`size` 件ずつ、続きを聞いて、つなぐ）と、金数の表の付き方。 */
async function listed(size = 100) {
  const pages: RecordListPage[] = [];
  for (let after: Place | null = null; pages.length < 100; ) {
    const page = JSON.parse(publicBody((await shownPage(db, after, size)).page)) as RecordListPage;
    pages.push(page);
    if (page.next === null) break;
    after = placeOf(page.next);
  }
  return pages;
}

describe('一覧（DK-0143）', () => {
  test('1件は、番号・走者・掲載した時刻・ロード除外タイム・いつも出すものと、部分ごとの、出ているか。任意の部分が無い記録・古い決まりの記録も', async () => {
    const full = contentLike({ route, team: [2, 3].map((n) => ({ ...contentLike().content.team?.[0], character: `1000000${n}` })) });
    const bare = bareLike({ video: 'video000001', gameVersion: null });
    const old = bareLike({ video: 'video000002', date: null, rules: { kind: 'legacy', label: '"旧" \\ 規則' } });
    const link = bareLike({ video: 'video000003' });
    const ids: string[] = [];
    for (const [n, what] of [full, bare, old, link].entries()) {
      const id = await published(db, me, n === 2 ? bareLike({ video: 'video000002' }) : what);
      await db.prepare(`UPDATE records SET published_at = ? WHERE id = ?`).bind(NOW - n, id).run();
      ids.push(id);
    }
    // じかの申請では出せない形（古い決まり・ほかの場所の動画）は、置いてある行を、書き換えて作る。
    const parts = splitContent(old.content);
    await db.prepare(`UPDATE records SET core = ? WHERE id = ?`).bind(JSON.stringify(parts.core), ids[2]).run();
    const elsewhere = splitContent({ ...link.content, video: { kind: 'link', url: 'https://example.com/secret-link' } });
    await db.prepare(`UPDATE records SET core = ?, link = ? WHERE id = ?`).bind(JSON.stringify(elsewhere.core), elsewhere.link, ids[3]).run();
    const [page, ...more] = await listed();
    expect(more).toStrictEqual([]);
    expect(page?.next).toBeNull();
    expect(page?.records).toStrictEqual(
      [splitContent(full.content), splitContent(bare.content), parts, elsewhere].map((one, n) => ({ id: ids[n], runners: [runner], publishedAt: NOW - n, loadExcludedMs: one.extras.loadExcludedMs, source: null, summary: recordSummary(one) })),
    );
    expect(page?.records.map((one) => one.loadExcludedMs)).toStrictEqual([598_800, null, null, null]);
  });

  test('一覧の文は、並びの索引（版 12）で、続きの場所から読む（表の全部を読んで、並べ直さない）', async () => {
    const asked: string[] = [];
    await shownPage({ prepare: (sql) => (asked.push(sql), db.prepare(sql)), batch: (statements) => db.batch(statements) }, null, 2);
    const [list = ''] = asked.filter((sql) => sql.includes('FROM records AS r'));
    const { results } = await db.prepare(`EXPLAIN QUERY PLAN ${list}`).bind(1, '', 3).all<{ detail: string }>();
    const plan = results.map(({ detail }) => detail).join(' | ');
    expect(plan).toMatch(/(?:SEARCH|SCAN) r USING INDEX records_published/);
    expect(plan).not.toMatch(/B-TREE FOR (?:LAST TERM OF )?ORDER BY(?! \|)/);
  });

  test('並びは、掲載の新しい順（同じ時刻なら、番号の逆順）。何件ずつ聞いても、抜けも、重なりも無い。金数の表は、はじめの答えにだけ付く', async () => {
    const ids: string[] = [];
    for (let n = 0; n < 7; n++) ids.push(await published(db, me, contentLike({ video: `video00000${n}` })));
    // 同じ時刻の組が、ページの境目をまたぐ。
    for (const [n, id] of ids.entries()) await db.prepare(`UPDATE records SET published_at = ? WHERE id = ?`).bind(NOW + Math.floor(n / 3), id).run();
    const [whole] = await listed();
    const order = whole?.records.map((one) => one.id);
    const sorted = ids.map((id, n) => [NOW + Math.floor(n / 3), id] as const).sort(([a, x], [b, y]) => b - a || (x < y ? 1 : -1));
    expect(order).toStrictEqual(sorted.map(([, id]) => id));
    for (const size of [1, 2, 3, 6, 7, 8]) {
      const pages = await listed(size);
      expect(pages.flatMap((page) => page.records), String(size)).toStrictEqual(whole?.records);
      expect(pages.map((page) => page.records.length), String(size)).toStrictEqual(Array.from({ length: Math.ceil(7 / size) }, (_, at) => Math.min(size, 7 - at * size)));
      expect(pages.map((page) => page.costs !== null), String(size)).toStrictEqual(pages.map((_, at) => at === 0));
      expect(pages[0]?.costs, String(size)).toStrictEqual(whole?.costs);
      // そろえると、1つの一覧になる。どれか1つでも欠けていれば、ならない。
      expect(recordListOf(pages)?.records, String(size)).toStrictEqual(whole?.records);
      for (const [at] of pages.entries()) expect(recordListOf(pages.filter((_, n) => n !== at)), `${size} ${at}`).toBeNull();
    }
  });

  test('記録が1つも無ければ、空の並びと、金数の表', async () => {
    expect(await listed()).toStrictEqual([{ records: [], costs: expect.anything(), after: null, next: null }]);
  });

  test('走者は、席の順。退会の予約をした人は、出ない', async () => {
    const other = await runnerPerson(db, 'acc-secret-2', '100000000000000778', 'Bun');
    const third = await runnerPerson(db, 'acc-secret-3', '100000000000000779', 'Chi');
    const id = await published(db, me);
    // 席の順と、足した順を、違える。
    await db.prepare(`INSERT INTO record_runners SELECT ?, 2, id FROM runners WHERE account_id = ?`).bind(id, other.id).run();
    await db.prepare(`INSERT INTO record_runners SELECT ?, 1, id FROM runners WHERE account_id = ?`).bind(id, third.id).run();
    const names = async () => (await listed())[0]?.records.map((one) => one.runners.map((who) => who.name.romaji));
    expect(await names()).toStrictEqual([['Aki', 'Chi', 'Bun']]);
    await withdraw(third.id);
    expect(await names()).toStrictEqual([['Aki', 'Bun']]);
    await withdraw(me.id);
    await withdraw(other.id);
    expect(await names()).toStrictEqual([]);
  });

  test('金数の表は、サーバーの計算が引くもの（はじめの表に、承認した分を重ねたもの）と、どの名前でも同じ', async () => {
    const [entry] = CATALOG_BASE.filter((one) => one.kind === 'character' && one.cost === 'limited5');
    if (entry?.kind !== 'character') throw new Error('no entry');
    // はじめの表と違う分け・はじめの表に無いもの・まだ承認していないもの・読めない行。
    const put = (kind: string, key: string, text: string | null, found: string | null) => db.prepare(`INSERT INTO catalog_entries (kind, key, entry, found) VALUES (?, ?, ?, ?)`).bind(kind, key, text, found).run();
    await put('character', entry.key, JSON.stringify({ ...entry, cost: 'standard5' }), null);
    await put('character', '19999998', JSON.stringify({ ...entry, key: '19999998' }), null);
    await put('character', '19999999', null, JSON.stringify({ ...entry, key: '19999999' }));
    await put('weapon', '19999997', '{"kind":"weapon"', null);
    const table = (await listed())[0]?.costs;
    if (table === undefined || table === null) throw new Error('no costs');
    const [sent, own] = [costsOf(table), await readCosts(db)];
    const keys = (kind: string) => [...CATALOG_BASE.filter((one) => one.kind === kind).map((one) => one.key), '19999997', '19999998', '19999999', 'toString'];
    for (const key of keys('character')) expect(sent.character(key as CharacterKey), key).toBe(own.character(key as CharacterKey));
    for (const key of keys('weapon')) expect(sent.weapon(key as WeaponKey), key).toBe(own.weapon(key as WeaponKey));
    expect([entry.key, '19999998', '19999999'].map((key) => sent.character(key as CharacterKey))).toStrictEqual(['standard5', 'limited5', null]);
    expect(JSON.stringify(table)).not.toMatch(/UI_/);
    await db.prepare(`DELETE FROM catalog_entries`).run();
  });

  test('出してはいけないものは、1字も入らない（説明・動画の URL・引っ込められる部分の中身・時刻と版・アカウント）', async () => {
    const secret = { note: 'himitsu-setsumei', cycle: 'himitsu-yobikata', set: '19990001', link: 'https://example.com/himitsu-doga' };
    const member = { ...contentLike().content.team?.[0], level: 77, artifacts: { kind: 'sets', sets: [{ set: secret.set, count: 4 }] } };
    const what = contentLike({ route, team: [member], description: secret.note, tsurumi: { cycle: secret.cycle, layout: null }, timing: { kind: 'splits', totalMs: 600_000, splits: [{ at: 123_457, by: 'load', loadMs: 1_200 }] } });
    const id = await published(db, me, what);
    await db.prepare(`UPDATE records SET link = ?, revision = 987654, changed_at = 1111111111111, narrowed_at = 1222222222222, shown_at = 1333333333333, returned_at = 1444444444444`).bind(secret.link).run();
    await db.prepare(`UPDATE runners SET made_at = 1555555555555, added_on = '1999-01-01', added = 987653`).run();
    const text = publicBody((await shownPage(db, null, 10)).page);
    expect(text).toContain(id);
    for (const word of [...Object.values(secret), '"level"', '123457', 'loadMs', route.route.id, route.version.id, 'いつものルート', '987654', '1111111111111', '1222222222222', '1333333333333', '1444444444444', '1555555555555', '1999-01-01', '987653', 'acc-secret', '0000777', 'revision', 'account', 'description":"'])
      expect(text, word).not.toContain(word);
    // 1件の全部には、中身が入る（見分けられる字が、ほんとうに置いてある）。版・変わった時刻・アカウントは、こちらにも入らない。
    const one = publicBody((await shownRecord(db, id)) as Shown<object>);
    for (const word of [secret.note, secret.cycle, secret.set, '123457', route.version.id]) expect(one, word).toContain(word);
    for (const word of ['987654', '1111111111111', '1222222222222', '1333333333333', '1444444444444', '1555555555555', 'acc-secret', '0000777', 'revision', 'changed']) expect(one, word).not.toContain(word);
  });

  test('ロード除外タイムを引っ込めると、一覧から、その値が消える', async () => {
    const id = await published(db, me);
    const text = async () => publicBody((await shownPage(db, null, 10)).page);
    expect(await text()).toContain('598800');
    await narrowRecord(env, db, me, id, ['loadExcluded'], NOW);
    expect(await text()).not.toContain('598800');
    expect((await listed())[0]?.records[0]).toMatchObject({ loadExcludedMs: null, summary: { shows: { loadExcluded: false, splits: true } } });
  });

  test('いつも出すものの置き場所の、いちばん上の段に、知らない欄が混ざっていても、一覧には出ない', async () => {
    await published(db, me);
    await db.prepare(`UPDATE records SET core = json_set(core, '$.himitsu', 'himitsu')`).run();
    expect(publicBody((await shownPage(db, null, 10)).page)).not.toContain('himitsu');
  });
});

/** 中の値のうち、書き換えられるもの（道の名前）。 */
const loose = (value: unknown, at = ''): string[] => (typeof value !== 'object' || value === null ? [] : [...(Object.isFrozen(value) ? [] : [at]), ...Object.entries(value).flatMap(([key, one]) => loose(one, `${at}.${key}`))]);

test('答えに出せるのは、ここで読んだ値、そのものだけ（写した値・型を名乗らせた値は、投げる）', async () => {
  const id = await published(db, me, contentLike({ route }));
  for (const value of [await shownRecord(db, id), await shownRunner(db, runner.id), await shownRoute(db, route.version.id)]) {
    if (value === null) throw new Error('not shown');
    expect(isShown(value)).toBe(true);
    expect(publicAnswer(value as Shown<object>)).toBe(value);
    expect(publicBody(value as Shown<object>)).toBe(JSON.stringify(value));
    for (const fake of [{ ...value }, structuredClone(value), Object.create(value) as object]) {
      expect(isShown(fake)).toBe(false);
      expect(() => publicAnswer(fake as Shown<object>)).toThrow('not read as public');
      expect(() => publicBody(fake as Shown<object>)).toThrow('not read as public');
    }
    // 読んだあとに、欄を足す・替えることは、できない。中の値も。
    expect(() => Object.assign(value, { note: 'x' })).toThrow(TypeError);
    expect(() => Object.assign(value, { runner: null, runners: null, id: 'x' })).toThrow(TypeError);
    expect(loose(value)).toStrictEqual([]);
  }
  for (const value of [null, undefined, 'x', {}]) expect(isShown(value)).toBe(false);
  // 組み立てた文字も、その物だけ（文字そのもの・空の入れ物・一覧から取り出した1件は、投げる）。
  const { page } = await shownPage(db, null, 10);
  const [first] = (JSON.parse(publicBody(page)) as RecordListPage).records;
  for (const fake of [{ ...page }, {}, Object.freeze({}), publicBody(page), first]) expect(() => publicBody(fake as Shown<object>)).toThrow('not read as public');
});
