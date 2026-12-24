import type { RecordListPage } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Insider } from '../login/admit.ts';
import { migrate, type SharedDb, type SharedStatement } from '../shared/db.ts';
import { contentLike, forgetRecords, NOW, published, racing, runnerPerson } from './fake-records.ts';
import type { PublicReply } from './showing.ts';
import { publicBody } from './shown.ts';
import { HELD_PAGES, PAGE_SIZE, shownList } from './shown-list.ts';
import { nextOf, readMark, tagOf } from './shown-mark.ts';

// 一覧の答え（DK-0144）：変わっていないときの答え・覚え・続きの値。共有のデータは、試験の実行環境の D1（手元の入れ物）。

const db: SharedDb = env.DB;
const COMMIT = 'c'.repeat(40);
let me: Insider;
let ids: string[];

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  me = await runnerPerson(db, 'acc-1', '100000000000000001', 'Aki');
  ids = [];
  for (let n = 0; n < 5; n++) {
    const id = await published(db, me, contentLike({ video: `video00000${n}` }));
    await db.prepare(`UPDATE records SET published_at = ? WHERE id = ?`).bind(NOW - n, id).run();
    ids.push(id);
  }
});

/** 印の1行だけを読んだのか、一覧の表も読んだのかを、数える。 */
function counting() {
  const seen = { marks: 0, lists: 0 };
  const wrapped: SharedDb = {
    prepare: (sql) => {
      if (/FROM records\b/.test(sql)) seen.lists++;
      if (sql === `SELECT mark FROM shown_mark`) seen.marks++;
      return db.prepare(sql);
    },
    batch: (statements: SharedStatement[]) => db.batch(statements),
  };
  const since = () => {
    const now = { ...seen };
    [seen.marks, seen.lists] = [0, 0];
    return [now.marks, now.lists];
  };
  return { db: wrapped, since };
}
/** 片方が知らせるまで、もう片方が待つ。 */
function signal() {
  let resolve: () => void = () => undefined;
  const sent = new Promise<void>((done) => (resolve = done));
  return { sent, send: () => resolve() };
}
type Reply = PublicReply<RecordListPage, 'changed'> | null;
const pageOf = (reply: Reply): RecordListPage => {
  if (reply === null || !('show' in reply)) throw new Error(JSON.stringify(reply));
  return JSON.parse(publicBody(reply.show)) as RecordListPage;
};
const tagIn = (reply: Reply) => (reply !== null && 'show' in reply ? reply.tag : undefined);
const ASK = { after: null, commit: COMMIT, held: null };
const change = () => db.prepare(`UPDATE records SET hidden_at = 1 WHERE id = ?`).bind(ids[0]).run();
const undo = () => db.prepare(`UPDATE records SET hidden_at = NULL`).run();

test('1回の件数と、覚える数の上限', () => {
  expect([PAGE_SIZE, HELD_PAGES]).toStrictEqual([500, 16]);
});

describe('変わっていないとき', () => {
  test('持っている ETag を送れば、印の1行だけを読んで、変わっていないと答える。変わっていれば、新しい答えと、新しい ETag', async () => {
    const [{ db: seen, since }, ask] = [counting(), shownList(2)];
    const first = await ask(seen, ASK);
    expect(since()).toStrictEqual([2, 1]);
    const tag = tagIn(first) ?? '';
    expect(tag).toBe(await tagOf(COMMIT, await readMark(db)));
    // ほかの実行環境（覚えが無い）でも、読むのは、印だけ。続きのページでも、同じ。
    for (const { after, on } of [{ after: null, on: ask }, { after: null, on: shownList(2) }, { after: pageOf(first).next, on: shownList(2) }]) {
      expect(await on(seen, { ...ASK, after, held: tag })).toStrictEqual({ unchanged: tag });
      expect(since()).toStrictEqual([1, 0]);
    }
    await change();
    const second = await ask(seen, { ...ASK, held: tag });
    expect(since()).toStrictEqual([2, 1]);
    expect(pageOf(second).records.map((one) => one.id)).toStrictEqual([ids[1], ids[2]]);
    expect(tagIn(second)).not.toBe(tag);
    // 中身がもとに戻っても、前の ETag は、合わない。
    await undo();
    expect(pageOf(await ask(seen, { ...ASK, held: tag }))).toStrictEqual({ ...pageOf(first), next: expect.any(String) });
  });

  test('載せた版が違えば、合わない。載せた版が分からなければ、ETag は付かず、送られてきても、見ない', async () => {
    const ask = shownList();
    const tag = tagIn(await ask(db, ASK)) ?? '';
    expect(await ask(db, { ...ASK, commit: 'd'.repeat(40), held: tag })).toMatchObject({ show: expect.anything(), tag: expect.not.stringContaining(tag) });
    expect(await ask(db, { ...ASK, commit: null, held: tag })).toMatchObject({ show: expect.anything(), tag: null });
  });

  test('覚えている答えは、一覧の表を読まずに、同じ文字・同じ ETag で返る。ほかの実行環境は、自分で読む', async () => {
    const [{ db: seen, since }, ask] = [counting(), shownList(2)];
    const first = await ask(seen, ASK);
    const next = pageOf(first).next;
    const second = await ask(seen, { ...ASK, after: next });
    since();
    for (const [after, was] of [[null, first], [next, second], [null, first]] as const) {
      const again = await ask(seen, { ...ASK, after });
      expect([pageOf(again), tagIn(again)]).toStrictEqual([pageOf(was), await tagOf(COMMIT, await readMark(db))]);
      expect(pageOf(again).after).toBe(after);
      expect(since()).toStrictEqual([1, 0]);
    }
    await shownList(2)(seen, ASK);
    expect(since()).toStrictEqual([2, 1]);
  });

  test('一覧に出るものが変わると、覚えを使わない', async () => {
    const ask = shownList();
    expect(pageOf(await ask(db, ASK)).records).toHaveLength(5);
    await change();
    expect(pageOf(await ask(db, ASK)).records).toHaveLength(4);
    await db.prepare(`INSERT INTO withdrawals VALUES ('acc-1', 1, 2, NULL)`).run();
    expect(pageOf(await ask(db, ASK)).records).toHaveLength(0);
    await db.prepare(`DELETE FROM withdrawals`).run();
    expect(pageOf(await ask(db, ASK)).records).toHaveLength(4);
  });

  test('印を読んだあと、一覧を読む前に変わったときは、新しい答えを、新しい印で覚え、新しい ETag を付ける', async () => {
    const ask = shownList();
    const old = await readMark(db);
    const reply = await ask(racing(db, change), ASK);
    const now = await readMark(db);
    expect(now).not.toBe(old);
    expect(pageOf(reply).records).toHaveLength(4);
    expect(tagIn(reply)).toBe(await tagOf(COMMIT, now));
    const { db: seen, since } = counting();
    expect(pageOf(await ask(seen, ASK)).records).toHaveLength(4);
    expect(since()).toStrictEqual([1, 0]);
  });

  test('遅れて読み終わった、前の答えが、あとから覚えられても、使われない', async () => {
    const ask = shownList();
    const [gate, read] = [signal(), signal()];
    const slow: SharedDb = {
      prepare: (sql) => db.prepare(sql),
      batch: async (statements) => {
        const results = await db.batch(statements);
        read.send();
        await gate.sent;
        return results;
      },
    };
    const late = ask(slow, ASK);
    await read.sent;
    await change();
    expect(pageOf(await ask(db, ASK)).records).toHaveLength(4);
    gate.send();
    expect(pageOf(await late).records).toHaveLength(5);
    expect(pageOf(await ask(db, ASK)).records).toHaveLength(4);
  });
});

describe('続きの値', () => {
  test('作り物の値・前の状態の値は、印の1行だけを読んで、`changed` で断る。形の違う値は、何も読まずに断る', async () => {
    const [{ db: seen, since }, ask] = [counting(), shownList(2)];
    const next = pageOf(await ask(seen, ASK)).next ?? '';
    const place = { publishedAt: NOW - 3, id: ids[3] ?? '' };
    since();
    const fakes = [next.replace(/.$/, (last) => (last === '0' ? '1' : '0')), `${NOW - 3}.${ids[3]}.${'0'.repeat(32)}`, `${NOW - 3}.${ids[3]}.`, await nextOf('0'.repeat(32), place), next.replace(ids[1] ?? '', ids[2] ?? '')];
    for (const after of fakes) {
      expect(await ask(seen, { ...ASK, after }), after).toStrictEqual({ refused: 'changed' });
      expect(since(), after).toStrictEqual([1, 0]);
    }
    for (const after of ['', 'x', `${next}0`]) {
      expect(await ask(seen, { ...ASK, after }), after).toBeNull();
      expect(since(), after).toStrictEqual([0, 0]);
    }
    await change();
    // ETag が合っていても（ほかの状態の ETag でも）、続きの値を先に見る。
    const tag = await tagOf(COMMIT, await readMark(db));
    expect(await ask(seen, { ...ASK, after: next, held: tag })).toStrictEqual({ refused: 'changed' });
    expect(since()).toStrictEqual([1, 0]);
  });

  test('印を読んだあと、一覧を読む前に変わったときは、続きを返さずに、`changed`', async () => {
    const ask = shownList(2);
    const { next } = pageOf(await ask(db, ASK));
    expect(await ask(racing(db, change), { ...ASK, after: next })).toStrictEqual({ refused: 'changed' });
  });

  test('覚える数は、上限まで。越えた分は、毎回読む', async () => {
    const [{ db: seen, since }, ask] = [counting(), shownList(1, 2)];
    const afters: (string | null)[] = [null];
    for (let after: string | null = null; ; ) {
      after = pageOf(await ask(seen, { ...ASK, after })).next;
      if (after === null) break;
      afters.push(after);
    }
    expect(afters).toHaveLength(5);
    since();
    const lists = [];
    for (const after of afters) {
      await ask(seen, { ...ASK, after });
      lists.push(since()[1]);
    }
    expect(lists).toStrictEqual([0, 0, 1, 1, 1]);
  });
});

test('印の行が無ければ、ETag を付けず、覚えず、毎回読む。続きは聞ける。印が戻ると、そのときの続きの値は、使えない', async () => {
  const [{ db: seen, since }, ask] = [counting(), shownList(2)];
  const mark = await readMark(db);
  const whole = pageOf(await shownList()(db, ASK)).records;
  await ask(db, ASK);
  await db.prepare(`DELETE FROM shown_mark`).run();
  for (let n = 0; n < 2; n++) {
    since();
    const first = await ask(seen, { ...ASK, held: await tagOf(COMMIT, mark) });
    expect([tagIn(first), since()]).toStrictEqual([null, [2, 1]]);
    const second = await ask(seen, { ...ASK, after: pageOf(first).next });
    expect([tagIn(second), since()]).toStrictEqual([null, [2, 1]]);
    expect([...pageOf(first).records, ...pageOf(second).records]).toStrictEqual(whole.slice(0, 4));
  }
  const { next } = pageOf(await ask(db, ASK));
  expect(await ask(db, { ...ASK, after: await nextOf(mark, { publishedAt: NOW - 1, id: ids[1] ?? '' }) })).toStrictEqual({ refused: 'changed' });
  await db.prepare(`INSERT INTO shown_mark VALUES (1, ?)`).bind(mark).run();
  expect(await ask(db, { ...ASK, after: next })).toStrictEqual({ refused: 'changed' });
});

test('印の表が読めなければ、投げる（決まった値で代えない）', async () => {
  const broken: SharedDb = { prepare: (sql) => db.prepare(sql.replace('shown_mark', 'no_such_table')), batch: (statements) => db.batch(statements) };
  await expect(shownList()(broken, ASK)).rejects.toThrow();
});
