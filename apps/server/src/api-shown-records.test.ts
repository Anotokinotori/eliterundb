import { API_FEATURES, readReply } from '@eliterundb/api-contract';
import { type PartsListPage, recordCost, recordListOf, type RecordListPage, rankingOf, recordSummary, splitContent, topOf } from '@eliterundb/domain';
import { createExecutionContext } from 'cloudflare:test';
import { env as workerEnv } from 'cloudflare:workers';
import { Hono } from 'hono';
import { hc, type InferResponseType } from 'hono/client';
import { afterEach, beforeAll, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { api, type Api, type Bindings } from './api.ts';
import { readCosts } from './catalog/entries.ts';
import { entryOf } from './entry.ts';
import { API_HEADERS } from './headers.ts';
import entrypoint from './index.ts';
import type { Insider } from './login/admit.ts';
import { SESSION_COOKIE, startSession } from './login/session.ts';
import { contentLike, EPOCH, forgetRecords, NOW, personOf, published, routeLike, runnerPerson } from './records/fake-records.ts';
import { dropRecord } from './records/published.ts';
import { type RecordDetail, type Shown, shownRecord } from './records/shown.ts';
import { isShowing, type PublicReply, showing } from './records/showing.ts';
import { migrate, type SharedDb } from './shared/db.ts';

// だれにでも見せる記録の道（DK-0143・DK-0144）を、Worker の入口（index.ts）から呼ぶ。読む所の中身は、records/ の下の試験。
// ここで見るのは、だれが通るか・答えとヘッダーの形・人と時計で変わらないこと・道の作り方。

const db: SharedDb = workerEnv.DB;
const HERE = 'http://localhost';
const COMMIT = 'a'.repeat(40);
const LIST = '/api/records/shown';
const PARTS = `${LIST}/parts`;
const ONE = `${LIST}/one`;
let me: Insider;
const tokens = { me: '', other: '', pending: '' };

function watching(rest: Bindings = {}) {
  const points: string[] = [];
  const env = { DB: db, SESSION_EPOCH: EPOCH, COMMIT, USAGE: { writeDataPoint: ({ indexes, blobs }) => void points.push([...indexes, ...blobs].join(' ')) }, ...rest } satisfies Bindings as Bindings;
  return { env, points };
}
const get = (path: string, token: string | null, { env = watching().env, headers = {}, method = 'GET' }: { env?: Bindings; headers?: Record<string, string>; method?: string } = {}) =>
  entrypoint.fetch(new Request(`${HERE}${path}`, { method, headers: { ...headers, ...(token === null ? {} : { cookie: `${SESSION_COOKIE}=${token}` }) } }) as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
const codeOf = async (res: Response) => {
  const reply = await readReply(res);
  return reply.type === 'refused' ? reply.code : reply.type;
};
const pageOf = async (res: Response) => {
  expect(res.status).toBe(200);
  return (await res.json()) as RecordListPage;
};

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  me = await runnerPerson(db, 'acc-1', '1', 'Aki');
  await personOf(db, 'acc-2', '2');
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at) VALUES ('acc-3', '3', 1)`).run();
  [tokens.me, tokens.other, tokens.pending] = [await startSession(db, 'acc-1', EPOCH, Date.now()), await startSession(db, 'acc-2', EPOCH, Date.now()), await startSession(db, 'acc-3', EPOCH, Date.now())];
});
afterEach(() => {
  vi.useRealTimers();
});

describe('一覧（GET /api/records/shown）', () => {
  test('入室した人に答える。ETag と、聞き直させるヘッダーと、API のヘッダーが付く。同じ ETag で聞くと、中身の無い 304', async () => {
    const what = contentLike();
    const id = await published(db, me, what);
    const { env, points } = watching();
    const res = await get(LIST, tokens.other, { env });
    for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), header).toBe(value);
    const tag = res.headers.get('etag') ?? '';
    expect([tag, res.headers.get('cache-control'), res.headers.get('content-type')]).toStrictEqual([expect.stringMatching(/^W\/"[0-9a-f]{32}"$/), 'private, no-cache', 'application/json']);
    expect(await pageOf(res)).toStrictEqual({ records: [{ id, runners: [{ id: expect.any(String), name: { ja: 'Akiの名', romaji: 'Aki' } }], publishedAt: NOW, loadExcludedMs: 598_800, source: null, summary: recordSummary(splitContent(what.content)) }], costs: expect.any(Object), after: null, next: null });
    const again = await get(LIST, tokens.other, { env, headers: { 'if-none-match': tag } });
    expect([again.status, await again.text(), again.headers.get('etag'), again.headers.get('cache-control')]).toStrictEqual([304, '', tag, 'private, no-cache']);
    for (const [header, value] of Object.entries(API_HEADERS)) expect(again.headers.get(header), header).toBe(value);
    expect(points).toStrictEqual(['shown-records ok 200', 'shown-records ok 304']);
    // 印の生の値は、答えにも、見出しにも、出ない。
    const mark = (await db.prepare(`SELECT mark FROM shown_mark`).first<{ mark: string }>())?.mark ?? '';
    const fresh = await get(LIST, tokens.other);
    expect(mark).toMatch(/^[0-9A-F]{32}$/);
    expect(`${JSON.stringify([...fresh.headers])}${await fresh.text()}`.toUpperCase()).not.toContain(mark);
  });

  test('載せた版が分からないとき（手元）は、ETag が付かず、端末に置かせない', async () => {
    await published(db, me);
    for (const commit of [undefined, 'dev']) {
      const env = { ...watching().env };
      if (commit === undefined) delete env.COMMIT;
      else env.COMMIT = commit;
      const res = await get(LIST, tokens.me, { env, headers: { 'if-none-match': '*' } });
      expect([res.status, res.headers.get('etag'), res.headers.get('cache-control')]).toStrictEqual([200, null, 'no-store']);
    }
  });

  test('前の状態の続きの値には、200 の `changed`（ETag は付かず、端末に置かせない）。形の違う値・知らない欄は、bad-request', async () => {
    await published(db, me);
    const res = await get(`${LIST}?after=${NOW}.000000000000.${'0'.repeat(32)}`, tokens.me);
    expect([res.status, await res.json(), res.headers.get('etag'), res.headers.get('cache-control')]).toStrictEqual([200, { refused: 'changed' }, null, 'no-store']);
    for (const query of ['after=', 'after=x', `after=${'1'.repeat(65)}`, 'page=2', `id=000000000000`]) expect(await codeOf(await get(`${LIST}?${query}`, tokens.me)), query).toBe('bad-request');
  });

  test('受け取った答えだけから、順位と TOP が出せる。金数は、サーバーの計算と同じ', async () => {
    const what = contentLike();
    const id = await published(db, me, what);
    const list = recordListOf([await pageOf(await get(LIST, tokens.me))]);
    const { rules } = what.content;
    if (list === null || rules.kind !== 'current' || rules.category.mode !== 'solo') throw new Error('no list');
    const cost = recordCost(what.content, await readCosts(db), null);
    expect(rankingOf(list, rules.category, 'unlimited').map((one) => [one.rank, one.record.id, one.cost])).toStrictEqual([[1, id, cost]]);
    expect(topOf(list, { ...rules.category, mode: 'solo' })[cost.divisions[0] ?? 'unlimited']?.record.id).toBe(id);
  });
});

describe('集計に使う分（GET /api/records/shown/parts）', () => {
  test('入室した人に答える。ETag・聞き直させるヘッダー・304・`changed`・bad-request は、一覧と同じ形', async () => {
    const route = routeLike();
    const id = await published(db, me, contentLike({ route }));
    const { env, points } = watching();
    const res = await get(PARTS, tokens.other, { env });
    for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), header).toBe(value);
    const tag = res.headers.get('etag') ?? '';
    expect([res.status, tag, res.headers.get('cache-control'), res.headers.get('content-type')]).toStrictEqual([200, expect.stringMatching(/^W\/"[0-9a-f]{32}"$/), 'private, no-cache', 'application/json']);
    expect(await res.json()).toMatchObject({ records: [{ id, tsurumi: 'CBCCCBCCCB', route: route.version.id }], routes: [{ id: route.version.id }], after: null, next: null });
    const again = await get(PARTS, tokens.me, { env, headers: { 'if-none-match': tag } });
    expect([again.status, await again.text(), again.headers.get('etag'), again.headers.get('cache-control')]).toStrictEqual([304, '', tag, 'private, no-cache']);
    expect(points).toStrictEqual(['shown-records ok 200', 'shown-records ok 304']);
    const old = await get(`${PARTS}?after=${NOW}.000000000000.${'0'.repeat(32)}`, tokens.me);
    expect([old.status, await old.json(), old.headers.get('etag'), old.headers.get('cache-control')]).toStrictEqual([200, { refused: 'changed' }, null, 'no-store']);
    for (const query of ['after=', 'after=x', `after=${'1'.repeat(65)}`, `id=${id}`]) expect(await codeOf(await get(`${PARTS}?${query}`, tokens.me)), query).toBe('bad-request');
  });
});

describe('1件の全部（GET /api/records/shown/one）', () => {
  test('中身・走者・掲載した時刻・使ったルートの版。端末に置かせない', async () => {
    const route = routeLike();
    const what = contentLike({ route });
    const id = await published(db, me, what);
    const res = await get(`${ONE}?id=${id}`, tokens.other);
    expect([res.headers.get('etag'), res.headers.get('cache-control')]).toStrictEqual([null, 'no-store']);
    const runner = { id: expect.any(String), name: { ja: 'Akiの名', romaji: 'Aki' } };
    expect(await res.json()).toStrictEqual({ id, content: what.content, runners: [runner], publishedAt: NOW, source: null, route: { ...route, runner } });
  });

  test('見せない記録は、訳にかかわらず、無い番号と、同じ答え（状態・見出し・文字）', async () => {
    const id = await published(db, me);
    const answerOf = async (which: string) => {
      const res = await get(`${ONE}?id=${which}`, tokens.other);
      return JSON.stringify([res.status, [...res.headers], await res.text()]);
    };
    const none = await answerOf('000000000000');
    expect(none).toContain('{\\"refused\\":\\"gone\\"}');
    expect(await answerOf(id)).not.toBe(none);
    const undo = `UPDATE records SET hidden_at = NULL, dropped_at = NULL`;
    for (const work of [
      () => db.prepare(`UPDATE records SET hidden_at = 1`).run(),
      () => dropRecord(workerEnv, db, me, id, NOW),
      () => db.prepare(`INSERT INTO withdrawals VALUES ('acc-1', 1, 2, NULL)`).run(),
      () => db.prepare(`DELETE FROM accounts WHERE id = 'acc-1'`).run(),
    ]) {
      await db.prepare(undo).run();
      await work();
      expect(await answerOf(id)).toBe(none);
    }
    for (const query of ['', '?id=', '?id=x', '?id=000000000000&x=1']) expect(await codeOf(await get(`${ONE}${query}`, tokens.other)), query).toBe('bad-request');
  });
});

describe('だれが聞いても・いつ聞いても、同じ答え', () => {
  test('本人・ほかの人・ちがう時刻で、一覧も、集計に使う分も、1件も、文字まで同じ', async () => {
    const id = await published(db, me, contentLike({ route: routeLike() }));
    const answers = async () => {
      const seen = new Set<string>();
      for (const token of [tokens.me, tokens.other]) for (const path of [LIST, PARTS, `${ONE}?id=${id}`]) seen.add(`${path} ${await (await get(path, token)).text()}`);
      return seen;
    };
    const now = await answers();
    expect(now.size).toBe(3);
    // ログインが切れない範囲で、時計だけを進める・戻す。
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 5 * 86_400_000 });
    expect(await answers()).toStrictEqual(now);
  });

  test('ログインしていない人・入室の前の人は、入口で断る（関所のあるあいだ）', async () => {
    for (const path of [LIST, PARTS, `${ONE}?id=000000000000`]) {
      expect(await codeOf(await get(path, null)), path).toBe('signed-out');
      expect(await codeOf(await get(path, tokens.pending)), path).toBe('not-admitted');
      expect(await codeOf(await get(path, tokens.me, { headers: { 'sec-fetch-site': 'cross-site' } })), path).toBe('cross-origin');
    }
  });

  test('`shown-records` を止めると、どれも止まる。あとでよいものを休んでいるあいだも・申請の側を止めても、答える', async () => {
    expect(API_FEATURES).toContain('shown-records');
    for (const path of [LIST, PARTS, `${ONE}?id=000000000000`]) {
      for (const [HALT, code] of [['shown-records', 'feature-stopped'], ['site', 'maintenance'], ['all', 'maintenance']] as const) expect(await codeOf(await get(path, tokens.me, { env: watching({ HALT }).env })), `${HALT} ${path}`).toBe(code);
      expect((await get(path, tokens.me, { env: watching({ HALT: 'later, records, own-records, catalog' }).env })).status, path).toBe(200);
    }
  });
});

describe('道の作り方（DK-0143）', () => {
  /** だれにでも返す道のうち、公開する記録を返さないもの。足すときは、記録・走者・ルートを、返さないことを見てから。 */
  const OTHERS = ['/api/health', '/api/health/data', '/api/session/sign-out', '/api/catalog', '/api/pictures', '/api/pictures/icons', '/api/map/kinds', '/api/login/key', '/api/login/discord', '/api/login/discord/callback'];

  test('だれにでも返す道（`who` が `reader`・`anyone`）の中身は、`showing` で作ってあるか、記録を返さないと決めた道', () => {
    const paths = new Map<string, unknown[]>();
    for (const { method, path, handler } of api.routes) paths.set(`${method} ${path}`, [...(paths.get(`${method} ${path}`) ?? []), handler]);
    const open = [...paths].filter(([, handlers]) => handlers.some((handler) => ['reader', 'anyone'].includes(entryOf(handler)?.who ?? '')));
    const made = open.filter(([, handlers]) => isShowing(handlers.at(-1))).map(([name]) => name);
    expect(made).toStrictEqual([`GET ${LIST}`, `GET ${PARTS}`, `GET ${ONE}`]);
    expect(open.map(([name]) => name).filter((name) => !made.includes(name)).map((name) => name.split(' ')[1])).toStrictEqual(OTHERS);
    // 記録を見せる機能の道は、どれも、`showing` で作ってある。入口と、中身のほかに、はさまるものは無い。
    for (const [name, handlers] of paths) if (handlers.some((handler) => entryOf(handler)?.feature === 'shown-records')) expect([name, handlers.length, isShowing(handlers.at(-1))]).toStrictEqual([name, 2, true]);
    expect(isShowing(() => undefined)).toBe(false);
  });

  test('読む所が作った値でないもの・決まっていない断りを返すと、落ちる（答えには、中身が出ない）', async () => {
    const id = await published(db, me);
    const env = watching().env;
    const answer = async (read: () => Promise<unknown>) => {
      const app = new Hono<{ Bindings: Bindings }>().get('/', showing(read as () => Promise<PublicReply<object, 'gone'>>)).onError((error) => new Response(`thrown: ${error.message}`, { status: 500 }));
      const res = await app.request('/', {}, env);
      return `${res.status} ${await res.text()}`;
    };
    const one = await shownRecord(db, id);
    expect(await answer(() => Promise.resolve({ show: one, tag: null }))).toBe(`200 ${JSON.stringify(one)}`);
    for (const show of [{ ...one }, structuredClone(one), one?.content, one?.runners, {}, JSON.stringify(one)]) expect(await answer(() => Promise.resolve({ show, tag: null }))).toBe('500 thrown: the value was not read as public');
    expect(await answer(() => Promise.resolve({ refused: 'hidden' }))).toBe('500 thrown: the refusal is not public');
    expect(await answer(() => Promise.resolve({ refused: 'gone', why: 'hidden' }))).toBe('200 {"refused":"gone"}');
    // 見出しに出る `ETag` も、決めた形（要約だけ）でなければ、落ちる。
    const tag = `W/"${'0a'.repeat(16)}"`;
    expect(await answer(() => Promise.resolve({ show: one, tag }))).toBe(`200 ${JSON.stringify(one)}`);
    for (const bad of ['', id, `"${'0a'.repeat(16)}"`, `${tag} ${id}`, `W/"${'0A'.repeat(16)}"`]) {
      expect(await answer(() => Promise.resolve({ show: one, tag: bad })), bad).toBe('500 thrown: the tag is not public');
      expect(await answer(() => Promise.resolve({ unchanged: bad })), bad).toBe('500 thrown: the tag is not public');
    }
  });

  test('型：読む所の値でないものは、渡せない。窓口には、答えの形と、断りが見える', () => {
    type Read = Parameters<typeof showing<{ readonly id: string }, 'gone'>>[0];
    expectTypeOf<() => Promise<{ show: Shown<{ readonly id: string }>; tag: null }>>().toExtend<Read>();
    expectTypeOf<() => Promise<{ show: { readonly id: string }; tag: null }>>().not.toExtend<Read>();
    expectTypeOf<() => Promise<{ refused: 'hidden' }>>().not.toExtend<Read>();
    const client = hc<Api>(HERE);
    type List = InferResponseType<typeof client.api.records.shown.$get>;
    expectTypeOf<Extract<List, { records: unknown }>>().toEqualTypeOf<RecordListPage>();
    expectTypeOf<Extract<List, { refused: unknown }>['refused']>().toEqualTypeOf<'changed'>();
    type Parts = InferResponseType<typeof client.api.records.shown.parts.$get>;
    expectTypeOf<Extract<Parts, { records: unknown }>>().toEqualTypeOf<PartsListPage>();
    expectTypeOf<Extract<Parts, { refused: unknown }>['refused']>().toEqualTypeOf<'changed'>();
    type One = InferResponseType<typeof client.api.records.shown.one.$get>;
    expectTypeOf<Extract<One, { content: unknown }>>().toEqualTypeOf<RecordDetail>();
    expectTypeOf<Extract<One, { refused: unknown }>['refused']>().toEqualTypeOf<'gone'>();
  });
});
