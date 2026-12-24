import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { LIST_MAX } from '../admin/log.ts';
import { QUIET_WATCH } from '../catalog/fake-source.ts';
import type { Insider } from '../login/admit.ts';
import { CUT_KEEP_MS, type Cut, type CutKind, listCuts, mustNote, refillCuts } from '../recovery/cuts.ts';
import { forgetCuts, watchedCuts } from '../recovery/fake-cuts.ts';
import { reapplyCuts } from '../recovery/reapply.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { approve, breaking, BY, contentLike, everything, forgetRecords, freshKey, named, nameLike, NOW, published, racing, runnerPerson, sent } from './fake-records.ts';
import { hideRecord, showRecord } from './moderate.ts';
import { listOwn, readOwn } from './own.ts';
import { dropRecord, returnRecord } from './published.ts';
import { sendFix } from './requests.ts';
import { readForReview } from './review.ts';
import { hideRecordsOf, listHiddenRunners, listRecordsOf, RECORDS_PER_PAGE, renameRunner, type RecordState } from './runners.ts';
import { shownRecord } from './shown.ts';

// 走者1人への、管理者の操作（DK-0146・DK-0147）。共有のデータと、切ったものの記録は、試験の実行環境の D1 と Durable Object（手元の入れ物）。

const db: SharedDb = env.DB;
const HALTED = { DB: env.DB, USER: env.USER, CUTS: env.CUTS, BACKUPS: env.BACKUPS, HALT: 'site', ...QUIET_WATCH };
const LATE = NOW + 1000;
const cut = (kind: CutKind, id: string, at: number): Cut => ({ kind, id, at, until: null });
const rows = async (sql: string) => (await db.prepare(sql).all()).results;
const actions = async () => (await rows(`SELECT action, account_id, subject FROM admin_log WHERE action LIKE 'runner-%' ORDER BY id`)).map((row) => Object.values(row).join(' '));
/** 記録の番号の順に。 */
const cuts = async () => (await listCuts(env)).toSorted((a, b) => (a.id < b.id ? -1 : 1));

let me: Insider;
let other: Insider;
/** 走者の番号。 */
let mine: string;
let theirs: string;
const NONE = '000000000000';

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  await forgetCuts();
  me = await runnerPerson(db, 'acc-1', '1', 'Aki');
  other = await runnerPerson(db, 'acc-2', '2', 'Bun');
  [mine = '', theirs = ''] = (await rows(`SELECT id FROM runners ORDER BY account_id`)).map((row) => String(row['id']));
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** `account` の、`n` 件の記録（動画は、どれも別）。番号の順に返す。 */
async function publish(n: number, account = me, head = 'video'): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) ids.push(await published(db, account, contentLike({ video: `${head}${String(i).padStart(6, '0')}` })));
  return ids.sort();
}
/** `work` の答えが `answer` で、記録の表も、履歴も、切ったものの記録も、変わらない。 */
async function unchanged(work: () => Promise<unknown>, answer: unknown): Promise<void> {
  const before = [await everything(db), await listCuts(env)];
  expect(await work()).toStrictEqual(answer);
  expect([await everything(db), await listCuts(env)]).toStrictEqual(before);
}
/** 当て直しても、何も変わらない（切ったものの記録と、行の時刻が、そろっている）。 */
async function settled(): Promise<void> {
  const before = await everything(db, 'admin_log');
  const applied = await reapplyCuts(HALTED, BY, false, NOW + 1_000_000);
  expect(applied !== null && 'changed' in applied && Object.values(applied.changed).every((n) => n === 0)).toBe(true);
  expect(await everything(db, 'admin_log')).toBe(before);
}
const showAgain = async (id: string, at: number) => {
  const { revision = 0 } = (await db.prepare(`SELECT revision FROM records WHERE id = ?`).bind(id).first<{ revision: number }>()) ?? {};
  expect(await showRecord(env, db, BY, { id, revision }, at)).toStrictEqual({ shown: true });
};
const visible = async (ids: readonly string[]) => Promise.all(ids.map(async (id) => (await shownRecord(db, id)) !== null));
/** `work` が、D1 で読む行の数。 */
async function readBy(work: (counted: SharedDb) => Promise<unknown>): Promise<number> {
  let total = 0;
  const batch = async <T>(statements: D1PreparedStatement[]) => {
    const all = await env.DB.batch<T>(statements);
    for (const { meta } of all) total += meta.rows_read;
    return all;
  };
  await work({ prepare: (sql) => db.prepare(sql), batch });
  return total;
}
/** `who` の、見せている記録を、`n` 件、足す（中身は、空）。 */
const fill = (n: number, who: string) =>
  db.batch([
    db.prepare(`WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1) INSERT INTO records (id, core, extras, total_ms, revision, published_at, changed_at) SELECT printf('%012d', i), '{}', '{}', 1, 1, 1, 1 FROM n`).bind(n),
    db.prepare(`INSERT INTO record_runners SELECT id, 0, ?1 FROM records WHERE id NOT IN (SELECT record_id FROM record_runners)`).bind(who),
  ]);

describe('記録の一覧', () => {
  const list = async (state: RecordState, id = mine, bindings: typeof env | object = env) => {
    const answer = await listRecordsOf(bindings, db, BY, { id, state, after: null });
    if ('refused' in answer) throw new Error(answer.refused);
    return answer;
  };

  test('見せている・隠してある・取り下げてある（隠してあるものも）に、1件が1つずつ入る。数は、いつも3つとも。ほかの人の分は、入らない。読むだけ', async () => {
    const [shown = '', hidden = '', dropped = '', both = ''] = await publish(4);
    await publish(1, other);
    await hideRecord(env, db, BY, hidden, NOW + 5);
    await dropRecord(env, db, me, dropped, NOW + 6);
    await hideRecord(env, db, BY, both, NOW + 7);
    await dropRecord(env, db, me, both, NOW + 8);
    await sendFix(db, me, freshKey(), { id: hidden, revision: 1 }, contentLike({ video: 'video000009', gameVersion: '9.9' }), NOW + 9);
    // ほかの席に、つながっているだけの記録は、入らない。
    const [joined = ''] = await publish(1, other, 'joint');
    await db.prepare(`INSERT INTO record_runners VALUES (?, 1, ?)`).bind(joined, mine).run();
    const before = await everything(db);
    const seen = Object.fromEntries(await Promise.all((['shown', 'hidden', 'dropped'] as const).map(async (state) => [state, await list(state)] as const)));
    expect(await everything(db)).toBe(before);
    for (const answer of Object.values(seen)) expect(answer).toMatchObject({ runner: { id: mine, name: nameLike('Aki') }, accountId: 'acc-1', nameOutdated: false, totals: { shown: 1, hidden: 1, dropped: 2 }, next: null });
    const picked = (state: RecordState) => seen[state]?.records.map(({ id, hidden: isHidden, hiddenAt, dropped: isDropped, fixing }) => ({ id, isHidden, hiddenAt, dropped: isDropped?.at ?? null, fixing }));
    expect(picked('shown')).toStrictEqual([{ id: shown, isHidden: false, hiddenAt: null, dropped: null, fixing: false }]);
    expect(picked('hidden')).toStrictEqual([{ id: hidden, isHidden: true, hiddenAt: NOW + 5, dropped: null, fixing: true }]);
    expect(picked('dropped')).toStrictEqual([dropped, both].sort().reverse().map((id) => (id === both ? { id, isHidden: true, hiddenAt: NOW + 7, dropped: NOW + 8, fixing: false } : { id, isHidden: false, hiddenAt: null, dropped: NOW + 6, fixing: false })));
  });

  test('1件は、いつも出すもの・説明・リンク・どの部分が出ているか・様子。引っ込められる部分の中身は、入らない', async () => {
    const [id = ''] = await publish(1);
    const { records } = await list('shown');
    const { content } = contentLike({ video: 'video000000' });
    expect(records).toStrictEqual([{ id, revision: 1, publishedAt: NOW, changedAt: NOW, hidden: false, hiddenAt: null, dropped: null, fixing: false, summary: expect.objectContaining({ gameVersion: content.gameVersion, date: content.date }), description: content.description, link: null }]);
    const text = JSON.stringify(records);
    for (const secret of ['loadMs', 'elementalMastery', '呼び方']) expect(text, secret).not.toContain(secret);
  });

  test('断られた直す申請は、待っていることにならない', async () => {
    const [id = ''] = await publish(1);
    await sendFix(db, me, freshKey(), { id, revision: 1 }, contentLike({ video: 'video000000', gameVersion: '9.9' }), NOW);
    expect((await list('shown')).records[0]?.fixing).toBe(true);
    await db.prepare(`UPDATE record_requests SET declined_at = 1, declined_for = 'other'`).run();
    expect((await list('shown')).records[0]?.fixing).toBe(false);
  });

  test('掲載の新しい順（同じ時刻なら、番号の大きい順）に、決まった数ずつ。続きの印で、抜けも重なりも無く、最後まで読める。ちょうどなら、続きは無い', async () => {
    const [id = ''] = await publish(1);
    // 同じ時刻のものが、続きの境目をまたぐ。
    const copies = (n: number, from: number) =>
      db.batch([
        db.prepare(`WITH RECURSIVE n (i) AS (SELECT ?2 UNION ALL SELECT i + 1 FROM n WHERE i < ?3) INSERT INTO records (id, core, extras, total_ms, revision, published_at, changed_at) SELECT printf('%012d', i), core, extras, total_ms, 1, published_at + CAST(i AS INTEGER) / 40, changed_at FROM n, records WHERE id = ?1`).bind(id, from, from + n - 1),
        db.prepare(`INSERT INTO record_runners SELECT id, 0, ?1 FROM records WHERE id NOT IN (SELECT record_id FROM record_runners)`).bind(mine),
      ]);
    await copies(RECORDS_PER_PAGE - 1, 1);
    const exact = await list('shown');
    expect([exact.records.length, exact.next]).toStrictEqual([RECORDS_PER_PAGE, null]);
    await copies(75, RECORDS_PER_PAGE);
    const read: { id: string; publishedAt: number }[] = [];
    const sizes: number[] = [];
    for (let after: { at: number; id: string } | null = null; ; ) {
      const answer = await listRecordsOf(env, db, BY, { id: mine, state: 'shown', after });
      if ('refused' in answer) throw new Error(answer.refused);
      expect(answer.totals.shown).toBe(125);
      sizes.push(answer.records.length);
      read.push(...answer.records);
      if (answer.next === null) break;
      const [at = '', last = ''] = answer.next.split(':');
      after = { at: Number(at), id: last };
    }
    expect(sizes).toStrictEqual([50, 50, 25]);
    expect(new Set(read.map((record) => record.id)).size).toBe(125);
    expect(read).toStrictEqual(read.toSorted((a, b) => b.publishedAt - a.publishedAt || (a.id < b.id ? 1 : -1)));
  });

  test('アカウントの無い走者・記録の無い走者も、読める。無い番号は、`gone`', async () => {
    await publish(1);
    await db.prepare(`UPDATE runners SET account_id = NULL WHERE id = ?`).bind(mine).run();
    expect(await list('shown')).toMatchObject({ accountId: null, runner: { id: mine }, totals: { shown: 1 }, records: [{}] });
    expect(await list('shown', theirs)).toMatchObject({ accountId: 'acc-2', totals: { shown: 0, hidden: 0, dropped: 0 }, records: [], next: null });
    expect(await listRecordsOf(env, db, BY, { id: NONE, state: 'shown', after: null })).toStrictEqual({ refused: 'gone' });
  });

  test('名前が、直した記録より前のもののとき、そうと分かる。隠してある記録が無ければ、見に行かない。切ったものの記録が読めなければ、null', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const [id = ''] = await publish(2);
    await mustNote(env, [cut('runner-name', mine, LATE), cut('runner-name', NONE, LATE + 9)]);
    const { CUTS, happened } = watchedCuts(env.CUTS);
    expect((await list('shown', mine, { CUTS })).nameOutdated).toBe(false);
    expect(happened).toStrictEqual([]);
    await hideRecord(env, db, BY, id, LATE);
    for (const state of ['shown', 'hidden', 'dropped'] as const) expect((await list(state)).nameOutdated, state).toBe(true);
    expect((await readForReview(env, db, BY, id))?.nameOutdated).toBe(true);
    expect((await list('hidden', mine, watchedCuts(env.CUTS, { list: 'fails' }))).nameOutdated).toBeNull();
    expect(await renameRunner(env, db, BY, { id: mine, seen: nameLike('Aki'), name: nameLike('Fixed') }, LATE + 5)).toHaveProperty('renamed');
    expect((await list('hidden')).nameOutdated).toBe(false);
    expect((await readForReview(env, db, BY, id))?.nameOutdated).toBe(false);
  });

  test('その走者の記録だけを、索引で引く：ほかの人の記録が増えても、読む行は、増えない', async () => {
    await publish(2);
    // 索引の、すぐ次の行（ほかの人の1件め）は、読むことがある。
    await publish(1, other);
    const read = () => readBy((counted) => listRecordsOf(env, counted, BY, { id: mine, state: 'shown', after: null }));
    const few = await read();
    await fill(500, theirs);
    expect(await read()).toBe(few);
  });
});

describe('隠してある記録のある人の一覧', () => {
  const brief = async (bindings: typeof env | object = env) => {
    const { runners, total } = await listHiddenRunners(bindings, db, BY);
    return { total, rows: runners.map(({ runner, accountId, hidden, latest, nameOutdated }) => [runner.name.romaji, accountId, hidden, latest, nameOutdated]) };
  };

  test('1人が1行ずつ、最後に隠したのが新しい順に。数えるのは、その人が出した、隠してある記録だけ。見せれば、外れる。アカウントの無い走者も入る。読むだけ', async () => {
    const { CUTS, happened } = watchedCuts(env.CUTS);
    expect(await brief({ CUTS })).toStrictEqual({ total: 0, rows: [] });
    // 隠した記録が無ければ、切ったものの記録は、見に行かない。
    expect(happened).toStrictEqual([]);
    const [one = '', two = '', dropped = ''] = await publish(4);
    const [bun = ''] = await publish(1, other, 'their');
    // ほかの席に、つながっているだけの人の数には、入らない。
    await db.prepare(`INSERT INTO record_runners VALUES (?, 1, ?)`).bind(bun, mine).run();
    await hideRecord(env, db, BY, one, NOW + 5);
    await hideRecord(env, db, BY, two, NOW + 7);
    await hideRecord(env, db, BY, dropped, NOW + 9);
    await dropRecord(env, db, me, dropped, NOW + 9);
    await hideRecord(env, db, BY, bun, NOW + 8);
    await db.prepare(`UPDATE runners SET account_id = NULL WHERE id = ?`).bind(theirs).run();
    const before = await everything(db);
    expect(await brief()).toStrictEqual({ total: 2, rows: [['Bun', null, 1, NOW + 8, false], ['Aki', 'acc-1', 2, NOW + 7, false]] });
    expect(await everything(db)).toBe(before);
    await showAgain(bun, LATE);
    await showAgain(two, LATE);
    expect(await brief()).toStrictEqual({ total: 1, rows: [['Aki', 'acc-1', 1, NOW + 5, false]] });
  });

  test('名前が、直した記録より前のものに戻っている人は、そうと分かる。切ったものの記録が読めなければ、null', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const id of [...(await publish(1)), ...(await publish(1, other, 'their'))]) await hideRecord(env, db, BY, id, LATE);
    await mustNote(env, [cut('runner-name', mine, LATE)]);
    expect((await brief()).rows).toStrictEqual(expect.arrayContaining([['Aki', 'acc-1', 1, LATE, true], ['Bun', 'acc-2', 1, LATE, false]]));
    expect((await brief(watchedCuts(env.CUTS, { list: 'fails' }))).rows.map((row) => row[4])).toStrictEqual([null, null]);
    expect(await renameRunner(env, db, BY, { id: mine, seen: nameLike('Aki'), name: nameLike('Fixed') }, LATE + 5)).toHaveProperty('renamed');
    expect((await brief()).rows.map((row) => row[4])).toStrictEqual([false, false]);
  });

  test('決まった人数まで。全部の数も付く。見せている記録が増えても、読む行は、増えない', async () => {
    const [id = ''] = await publish(1);
    await hideRecord(env, db, BY, id, LATE);
    const read = () => readBy((counted) => listHiddenRunners(env, counted, BY));
    const few = await read();
    await fill(LIST_MAX, theirs);
    expect(await read()).toBe(few);
    // 1件ずつ、別の人のものにして、全部を隠す。
    await db.batch([
      db.prepare(`INSERT INTO runners (id, account_id, ja, romaji, made_at, added_on, added) SELECT id, NULL, '人', 'Hito', 1, NULL, 0 FROM records WHERE id <> ?`).bind(id),
      db.prepare(`UPDATE record_runners SET runner_id = record_id WHERE record_id <> ?`).bind(id),
      db.prepare(`UPDATE records SET hidden_at = 1 WHERE id <> ?`).bind(id),
    ]);
    const { runners, total } = await listHiddenRunners(env, db, BY);
    expect([runners.length, total, runners[0]?.runner.id]).toStrictEqual([LIST_MAX, LIST_MAX + 1, mine]);
  });
});

describe('まとめて隠す', () => {
  test('今ある記録が、どれも隠れる（取り下げてあるものも）。もう隠してあるもの・ほかの人の記録・待っている申請は、そのまま。履歴は1行、知らせも1つ', async () => {
    const [first = '', before = '', dropped = ''] = await publish(3);
    const [untouched = ''] = await publish(1, other);
    const waits = await sent(db, me, contentLike({ video: 'video000008' }));
    await hideRecord(env, db, BY, before, NOW + 5);
    await dropRecord(env, db, me, dropped, NOW + 6);
    const { CUTS, happened } = watchedCuts(env.CUTS);
    expect(await hideRecordsOf({ CUTS }, db, BY, mine, LATE)).toStrictEqual({ hidden: 2 });
    // 記録ごとに入れるが、呼ぶのは、1回。
    expect(happened).toStrictEqual(['cuts note']);
    expect(await visible([first, before, dropped, untouched])).toStrictEqual([false, false, false, true]);
    expect(await rows(`SELECT id, hidden_at FROM records WHERE hidden_at IS NOT NULL ORDER BY id`)).toStrictEqual([{ id: first, hidden_at: LATE }, { id: before, hidden_at: NOW + 5 }, { id: dropped, hidden_at: LATE }]);
    expect((await listCuts(env)).filter(({ kind, at }) => kind === 'record-hide' && at === LATE).map(({ id }) => id).sort()).toStrictEqual([first, dropped]);
    expect(await actions()).toStrictEqual([`runner-hide acc-1 runner:${mine}`]);
    const own = await listOwn(db, me, LATE);
    expect(own.records.every((record) => record.hidden)).toBe(true);
    expect(own.requests.map(({ id }) => id)).toStrictEqual([waits]);
    expect(own.notices.filter(({ at }) => at === LATE)).toStrictEqual([{ id: mine, what: 'all-hidden', at: LATE }]);
    expect((await listOwn(db, other, LATE)).notices.filter(({ at }) => at === LATE)).toStrictEqual([]);
  });

  test('隠すものが無ければ、何も書かず、切ったものの記録も、呼ばない。無い番号は、`gone`', async () => {
    const [id = ''] = await publish(1);
    await hideRecord(env, db, BY, id, NOW + 5);
    const { CUTS, happened } = watchedCuts(env.CUTS);
    for (const who of [mine, theirs]) await unchanged(() => hideRecordsOf({ CUTS }, db, BY, who, LATE), { hidden: 0 });
    await unchanged(() => hideRecordsOf({ CUTS }, db, BY, NONE, LATE), { refused: 'gone' });
    expect(happened).toStrictEqual([]);
  });

  test('ほかの人の記録の、ほかの席に、つながっているだけなら、その記録は隠さず、履歴にも入らない', async () => {
    const [joined = ''] = await publish(1, other);
    await db.prepare(`INSERT INTO record_runners VALUES (?, 1, ?)`).bind(joined, mine).run();
    await unchanged(() => hideRecordsOf(env, db, BY, mine, LATE), { hidden: 0 });
    expect(await visible([joined])).toStrictEqual([true]);
  });

  test('あとで掲載した記録には、効かない。1件ずつ、見せられる：見せた記録は、当て直しても、見えたまま', async () => {
    const ids = await publish(2);
    await hideRecordsOf(env, db, BY, mine, LATE);
    const [later = ''] = await publish(1, me, 'later');
    expect(await visible([later, ...ids])).toStrictEqual([true, false, false]);
    await showAgain(ids[0] ?? '', LATE + 1);
    expect(await cuts()).toStrictEqual([cut('record-hide', ids[1] ?? '', LATE)]);
    await settled();
    expect(await visible([later, ...ids])).toStrictEqual([true, true, false]);
    // 取り下げてあった記録も、戻したあと、隠れたまま。
    await dropRecord(env, db, me, later, LATE + 2);
    await hideRecordsOf(env, db, BY, mine, LATE + 3);
    expect(await returnRecord(env, db, me, later, LATE + 4)).toBe(true);
    expect((await readOwn(db, me, later))?.record?.hidden).toBe(true);
    await settled();
  });

  test('アカウントの無い走者の記録も、隠せる（履歴の相手は、走者の番号だけ）', async () => {
    const ids = await publish(2);
    await db.prepare(`UPDATE runners SET account_id = NULL WHERE id = ?`).bind(mine).run();
    expect(await hideRecordsOf(env, db, BY, mine, LATE)).toStrictEqual({ hidden: 2 });
    expect(await visible(ids)).toStrictEqual([false, false]);
    expect(await actions()).toStrictEqual([`runner-hide  runner:${mine}`]);
  });

  test('見てから書くまでに、掲載した・見せた記録も、隠れて、切ったものの記録にも入る（呼ぶのは、あと1回だけ）', async () => {
    const [shown = '', hidden = ''] = await publish(2);
    await hideRecord(env, db, BY, hidden, NOW + 5);
    const waits = await sent(db, me, contentLike({ video: 'video000008' }));
    const work = async () => {
      await approve(db, waits, 1);
      await showAgain(hidden, LATE + 50);
    };
    const { CUTS, happened } = watchedCuts(env.CUTS);
    // はじめの batch は、見るだけ。書くのは、2つめ。
    let turn = 0;
    const between: SharedDb = { prepare: (sql) => db.prepare(sql), batch: async (statements) => { if ((turn += 1) === 2) await work(); return db.batch(statements); } };
    expect(await hideRecordsOf({ CUTS }, between, BY, mine, LATE)).toStrictEqual({ hidden: 3 });
    expect(happened).toStrictEqual(['cuts note', 'cuts note']);
    expect(await rows(`SELECT id, hidden_at FROM records ORDER BY id`)).toStrictEqual([{ id: shown, hidden_at: LATE }, { id: hidden, hidden_at: LATE + 51 }, { id: waits, hidden_at: LATE }].toSorted((a, b) => (a.id < b.id ? -1 : 1)));
    expect(await cuts()).toStrictEqual([cut('record-hide', shown, LATE), cut('record-hide', hidden, LATE + 51), cut('record-hide', waits, LATE)].toSorted((a, b) => (a.id < b.id ? -1 : 1)));
    await settled();
  });

  test('見てから書くまでに、1件を隠して、あとの時刻で見せた：隠れて、行の時刻を、切ったものの記録に入れ直す', async () => {
    const [id = '', next = ''] = await publish(2);
    const work = async () => {
      await hideRecord(env, db, BY, id, LATE + 20);
      await showAgain(id, LATE + 30);
    };
    let turn = 0;
    const between: SharedDb = { prepare: (sql) => db.prepare(sql), batch: async (statements) => { if ((turn += 1) === 2) await work(); return db.batch(statements); } };
    expect(await hideRecordsOf(env, between, BY, mine, LATE)).toStrictEqual({ hidden: 2 });
    expect(await rows(`SELECT hidden_at FROM records WHERE id = '${id}'`)).toStrictEqual([{ hidden_at: LATE + 31 }]);
    expect(await cuts()).toStrictEqual([cut('record-hide', id, LATE + 31), cut('record-hide', next, LATE)]);
    await settled();
  });

  test.each([[6, 18], [18, 6]])('同時に、1件を隠しても（先に効くのが %i、あとが %i）：行の時刻は、記録の新しいほうに、そろう。見せれば、当て直しても、見えたまま', async (first, second) => {
    const [id = '', next = ''] = await publish(2);
    let turn = 0;
    const between: SharedDb = { prepare: (sql) => db.prepare(sql), batch: async (statements) => { if ((turn += 1) === 2) await hideRecord(env, db, BY, id, NOW + first); return db.batch(statements); } };
    await hideRecordsOf(env, between, BY, mine, NOW + second);
    expect(await rows(`SELECT hidden_at FROM records WHERE id = '${id}'`)).toStrictEqual([{ hidden_at: NOW + 18 }]);
    expect(await cuts()).toStrictEqual([cut('record-hide', id, NOW + 18), cut('record-hide', next, NOW + second)]);
    await settled();
    await showAgain(id, NOW + 7);
    await settled();
    expect(await visible([id, next])).toStrictEqual([true, false]);
  });

  test('時計が戻っても、隠した時刻は、見せた時刻より大きい', async () => {
    const [id = '', next = ''] = await publish(2);
    await hideRecord(env, db, BY, id, LATE);
    await showAgain(id, LATE + 5);
    const { CUTS, happened } = watchedCuts(env.CUTS);
    expect(await hideRecordsOf({ CUTS }, db, BY, mine, NOW)).toStrictEqual({ hidden: 2 });
    expect(happened).toStrictEqual(['cuts note']);
    expect(await cuts()).toStrictEqual([cut('record-hide', id, LATE + 6), cut('record-hide', next, LATE + 6)]);
    await settled();
  });

  test('切ったものの記録が、先。書けなくても、隠れて、時刻で動く処理が入れ直す。書く取引が落ちたら、投げて、どれも隠れない', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ids = await publish(2);
    for (const n of [0, 1]) {
      await forgetCuts();
      const before = await everything(db);
      const broken: SharedDb = { prepare: (sql) => db.prepare(sql), batch: (statements) => (statements.length === 2 && happened.length > 0 ? breaking(db, n).batch(statements) : db.batch(statements)) };
      const { CUTS, happened } = watchedCuts(env.CUTS);
      await expect(hideRecordsOf({ CUTS }, broken, BY, mine, LATE)).rejects.toThrow();
      expect([await everything(db), (await listCuts(env)).length]).toStrictEqual([before, 2]);
    }
    await forgetCuts();
    expect(await hideRecordsOf(watchedCuts(env.CUTS, { note: 'fails' }), db, BY, mine, LATE)).toStrictEqual({ hidden: 2 });
    expect([await visible(ids), await listCuts(env)]).toStrictEqual([[false, false], []]);
    await refillCuts(env, db, LATE + 1);
    expect(await cuts()).toStrictEqual(ids.map((id) => cut('record-hide', id, LATE)));
  });
});

describe('名前を直す', () => {
  const fix = (name: string, at: number, { seen = 'Aki', id = mine, to = db, bindings = env as object } = {}) => renameRunner(bindings, to, BY, { id, seen: nameLike(seen), name: nameLike(name) }, at);
  const state = async () => (await rows(`SELECT romaji, renamed_at FROM runners WHERE id = '${mine}'`))[0];

  test('すぐ、直した名前で出る。番号は、同じ。履歴と切ったものの記録に、名前は入らない。本人の知らせになり、本人は、また変えられる', async () => {
    const [id = ''] = await publish(1);
    expect(await fix('Fixed', LATE)).toStrictEqual({ renamed: { id: mine, name: nameLike('Fixed') } });
    expect((await shownRecord(db, id))?.runners).toStrictEqual([{ id: mine, name: nameLike('Fixed') }]);
    expect(await listCuts(env)).toStrictEqual([cut('runner-name', mine, LATE)]);
    expect(await actions()).toStrictEqual([`runner-rename acc-1 runner:${mine}`]);
    const told = JSON.stringify([await rows(`SELECT * FROM admin_log`), await listCuts(env)]);
    for (const word of ['Aki', 'Fixed', 'の名']) expect(told).not.toContain(word);
    const own = await listOwn(db, me, LATE);
    expect(own.runner).toStrictEqual({ id: mine, name: nameLike('Fixed') });
    expect(own.notices[0]).toStrictEqual({ id: mine, what: 'renamed', at: LATE });
    expect((await listOwn(db, other, LATE)).notices).toStrictEqual([]);
    // 本人が変えても、管理者が直した時刻は、そのまま。
    expect(await named(db, me, nameLike('Mine'), LATE + 1)).toStrictEqual({ id: mine, name: nameLike('Mine') });
    expect(await state()).toStrictEqual({ romaji: 'Mine', renamed_at: LATE });
    await settled();
  });

  test('見た名前と違えば（日本語名だけ・ローマ字だけでも）`changed`、無い番号は `gone`、今と同じ名前なら、そのまま。どれも、何も書かない', async () => {
    const seen = nameLike('Aki');
    for (const wrong of [{ ...seen, ja: seen.ja + '2' }, { ...seen, romaji: 'Aki2' as typeof seen.romaji }, nameLike('Bun')]) await unchanged(() => renameRunner(env, db, BY, { id: mine, seen: wrong as typeof seen, name: nameLike('Fixed') }, LATE), { refused: 'changed' });
    await unchanged(() => fix('Fixed', LATE, { id: NONE }), { refused: 'gone' });
    await unchanged(() => fix('Aki', LATE), { renamed: { id: mine, name: seen } });
    // 日本語名だけ・ローマ字だけの直しも、効く。
    const ja = { ...seen, ja: nameLike('Fixed').ja };
    expect(await renameRunner(env, db, BY, { id: mine, seen, name: ja }, LATE)).toStrictEqual({ renamed: { id: mine, name: ja } });
    expect(await renameRunner(env, db, BY, { id: mine, seen: ja, name: nameLike('Fixed') }, LATE)).toStrictEqual({ renamed: { id: mine, name: nameLike('Fixed') } });
  });

  test('アカウントの無い走者の名前も、直せる。ほかの人の名前は、変わらない（同じ名前の人でも）', async () => {
    await db.prepare(`UPDATE runners SET account_id = NULL WHERE id = ?`).bind(mine).run();
    await named(db, other, nameLike('Aki'));
    expect(await fix('Fixed', LATE)).toHaveProperty('renamed');
    expect((await listOwn(db, other, LATE)).runner?.name).toStrictEqual(nameLike('Aki'));
    expect(await actions()).toStrictEqual([`runner-rename  runner:${mine}`]);
  });

  test('時計が戻っても、続けて直しても、直した時刻は、大きくなる。入れるのは、1回で済む', async () => {
    await fix('Fixed', LATE);
    const { CUTS, happened } = watchedCuts(env.CUTS);
    await fix('Again', NOW, { seen: 'Fixed', bindings: { CUTS } });
    expect(happened).toStrictEqual(['cuts note']);
    expect(await state()).toStrictEqual({ romaji: 'Again', renamed_at: LATE + 1 });
    expect(await listCuts(env)).toStrictEqual([cut('runner-name', mine, LATE + 1)]);
    await settled();
  });

  test.each([['両方', nameLike('Mine')], ['日本語名だけ', nameLike('Aki', '別')], ['ローマ字だけ', { ...nameLike('Aki'), romaji: 'Mine' }]])('見てから書くまでに、本人が変えた（%s）：何も直さずに、`changed`。履歴も、増えない。直した時刻は、入れた記録まで進んでいる', async (_what, theirs_) => {
    await publish(1);
    expect(await fix('Fixed', LATE, { to: racing(db, () => named(db, me, theirs_, LATE)) })).toStrictEqual({ refused: 'changed' });
    expect(await rows(`SELECT ja, romaji, renamed_at FROM runners WHERE id = '${mine}'`)).toStrictEqual([{ ...theirs_, renamed_at: LATE }]);
    expect(await actions()).toStrictEqual([]);
    await settled();
  });

  test.each([[6, 18], [18, 6]])('2人が、同時に直した（先に効くのが %i、あとが %i）：効くのは1つ。行の時刻は、記録の新しいほうに、そろう', async (first, second) => {
    await publish(1);
    expect(await fix('Later', NOW + second, { to: racing(db, () => fix('First', NOW + first)) })).toStrictEqual({ refused: 'changed' });
    expect(await state()).toStrictEqual({ romaji: 'First', renamed_at: NOW + 18 });
    expect(await listCuts(env)).toStrictEqual([cut('runner-name', mine, NOW + 18)]);
    expect(await actions()).toHaveLength(1);
    await settled();
  });

  test('見てから書くまでに、直して、また同じ名前に戻った：直して、行の時刻を、記録に入れ直す', async () => {
    await publish(1);
    const work = async () => {
      await fix('First', NOW + 20);
      await fix('Aki', NOW + 21, { seen: 'First' });
    };
    expect(await fix('Later', NOW + 5, { to: racing(db, work) })).toHaveProperty('renamed');
    expect(await state()).toStrictEqual({ romaji: 'Later', renamed_at: NOW + 22 });
    expect(await listCuts(env)).toStrictEqual([cut('runner-name', mine, NOW + 22)]);
    await settled();
  });

  test('切ったものの記録が、先。書けなくても、直って、時刻で動く処理が入れ直す（残す長さのあいだ）。書く取引が落ちたら、投げて、直らない', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const n of [0, 1, 2]) {
      await forgetCuts();
      const before = await everything(db);
      await expect(fix('Fixed', LATE, { to: breaking(db, n) })).rejects.toThrow();
      expect([await everything(db), await listCuts(env)]).toStrictEqual([before, [cut('runner-name', mine, LATE)]]);
    }
    await forgetCuts();
    expect(await fix('Fixed', LATE, { bindings: watchedCuts(env.CUTS, { note: 'fails' }) })).toHaveProperty('renamed');
    expect(await listCuts(env)).toStrictEqual([]);
    await refillCuts(env, db, LATE + CUT_KEEP_MS);
    expect(await listCuts(env)).toStrictEqual([]);
    await refillCuts(env, db, LATE + CUT_KEEP_MS - 1);
    expect(await listCuts(env)).toStrictEqual([cut('runner-name', mine, LATE)]);
  });
});
