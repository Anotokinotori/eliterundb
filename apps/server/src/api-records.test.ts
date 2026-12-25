import { API_FEATURES, readReply } from '@eliterundb/api-contract';
import { createExecutionContext } from 'cloudflare:test';
import { env as workerEnv } from 'cloudflare:workers';
import { hc, type InferResponseType } from 'hono/client';
import { beforeAll, beforeEach, describe, expect, expectTypeOf, test } from 'vitest';
import { api, type Api, type Bindings } from './api.ts';
import { entryOf } from './entry.ts';
import { stopsBy } from './fake-stops.ts';
import { haltedAs } from './halt.ts';
import { API_HEADERS } from './headers.ts';
import entrypoint from './index.ts';
import { SESSION_COOKIE, startSession } from './login/session.ts';
import { RECORD_BODY_BYTES, RECORD_ID_BODY_BYTES } from './records/bodies.ts';
import { CONTENT_COLUMNS, CONTENT_VALUES, contentValues } from './records/content.ts';
import { returningHalted } from './records/erase.ts';
import { approve, bareLike, contentLike, EPOCH, everything, forgetRecords, freshKey, largeLike, routeLike } from './records/fake-records.ts';
import type { OwnList } from './records/own.ts';
import { migrate, type SharedDb } from './shared/db.ts';

// 公開する記録の、本人の道（DK-0126）を、Worker の入口（index.ts）から呼ぶ。操作ごとの中身は、records/ の下の試験。
// ここで見るのは、だれが通るか・本文の形と大きさ・答えの形・止める切り替え・ほかの人の番号。

const db: SharedDb = workerEnv.DB;
const HERE = 'http://localhost';
const OWN = { origin: HERE, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };

type Point = { indexes: string[]; blobs: string[]; doubles: number[] };
function watching(rest: Bindings = {}) {
  const points: Point[] = [];
  const env = { DB: db, SESSION_EPOCH: EPOCH, USAGE: { writeDataPoint: (point) => void points.push(structuredClone(point)) }, ...rest } satisfies Bindings as Bindings;
  return { env, points };
}
const call = (path: string, env: Bindings, init: RequestInit = {}) => entrypoint.fetch(new Request(`${HERE}/api/records${path}`, init) as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
const cookieOf = (token: string | null): Record<string, string> => (token === null ? {} : { cookie: `${SESSION_COOKIE}=${token}` });
const get = (path: string, token: string | null, env = watching().env) => call(path, env, { headers: cookieOf(token) });
const post = (path: string, token: string | null, body: unknown, env = watching().env) => call(path, env, { method: 'POST', headers: { ...OWN, ...cookieOf(token) }, body: JSON.stringify(body) });
const json = async (res: Response): Promise<unknown> => {
  expect(res.status).toBe(200);
  return res.json();
};
const codeOf = async (res: Response) => {
  const reply = await readReply(res);
  return reply.type === 'refused' ? reply.code : reply.type;
};

const addAccount = (id: string, discordId: string, admittedAt: number | null = 1) => db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, ?, 1, ?)`).bind(id, discordId, admittedAt).run();
const login = (id: string) => startSession(db, id, EPOCH, Date.now());
const NAME = { name: { ja: '秋', romaji: 'Aki' } };
let token = '';
let other = '';

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  await addAccount('acc-1', '1');
  await addAccount('acc-2', '2');
  [token, other] = [await login('acc-1'), await login('acc-2')];
});

/** 申請して、番号を返す。 */
async function send(who: string, what = contentLike()): Promise<string> {
  const answer = (await json(await post('/send', who, { key: freshKey(), ...what }))) as { sent?: { id: string } };
  if (answer.sent === undefined) throw new Error(JSON.stringify(answer));
  return answer.sent.id;
}
/** 申請して、承認する。 */
async function publish(who: string, what = contentLike()): Promise<string> {
  const id = await send(who, what);
  expect(await approve(db, id, 1, Date.now())).toBe(true);
  return id;
}

test('通しで：名前を決める → 申請 → 出し直す → 承認 → 足す → 直す申請 → 狭める → 取り消す → 取り下げる → 戻す。どの道も、数えるのは1点', async () => {
  const { env, points } = watching();
  const res = await post('/name', token, NAME, env);
  for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), header).toBe(value);
  expect(await json(res)).toStrictEqual({ runner: { id: expect.stringMatching(/^[0-9a-z]{12}$/), ...NAME } });
  const what = bareLike();
  const { sent } = (await json(await post('/send', token, { key: freshKey(), ...what }, env))) as { sent: { id: string; revision: number } };
  const { id } = sent;
  expect(await json(await post('/resend', token, { id, revision: 1, ...bareLike({ gameVersion: '6.3' }) }, env))).toStrictEqual({ sent: { id, revision: 2 } });
  expect(await approve(db, id, 2, Date.now())).toBe(true);
  const route = routeLike();
  expect(await json(await post('/add', token, { id, revision: 1, ...bareLike({ gameVersion: '6.3', route }) }, env))).toStrictEqual({ added: { revision: 2 } });
  expect(await json(await post('/fix', token, { key: freshKey(), id, revision: 2, ...bareLike({ gameVersion: '6.4', route }) }, env))).toStrictEqual({ sent: { id, revision: expect.any(Number) } });
  expect(await json(await post('/narrow', token, { id, parts: ['route'] }, env))).toStrictEqual({ narrowed: { revision: 3 } });
  const one = (await json(await get(`/own/one?id=${id}`, token, env))) as { record: { content: unknown }; request: { content: unknown; route: unknown } };
  expect(one.record.content).toStrictEqual(bareLike({ gameVersion: '6.3' }).content);
  expect([one.request.content, one.request.route]).toStrictEqual([bareLike({ gameVersion: '6.4' }).content, null]);
  expect(await json(await post('/cancel', token, { id }, env))).toStrictEqual({ cancelled: true });
  expect(await json(await post('/drop', token, { id }, env))).toStrictEqual({ dropped: { at: expect.any(Number), dueAt: expect.any(Number) } });
  const list = (await json(await get('/own', token, env))) as OwnList;
  expect([list.runner?.name, list.records.map((record) => [record.id, record.dropped !== null]), list.requests]).toStrictEqual([NAME.name, [[id, true]], []]);
  expect(await json(await post('/return', token, { id }, env))).toStrictEqual({ returned: true });
  const counted = points.map(({ indexes, blobs }) => [indexes[0], ...blobs].join(' '));
  expect(counted).toStrictEqual([...Array.from({ length: 5 }, () => 'records ok 200'), ...Array.from({ length: 6 }, () => 'own-records ok 200')]);
});

/** 道と、うまくいく本文（`id` は、自分の、掲載した記録か、待っている申請）。 */
const ASKING = ['/name', '/send', '/resend', '/fix', '/add'] as const;
const CUTTING = ['/cancel', '/narrow', '/drop', '/return'] as const;

describe('だれが通るか', () => {
  test('ログインしていなければ、どの道も signed-out', async () => {
    for (const path of [...ASKING, ...CUTTING]) expect(await codeOf(await post(path, null, {})), path).toBe('signed-out');
    for (const path of ['/own', '/own/one?id=000000000000']) expect(await codeOf(await get(path, null)), path).toBe('signed-out');
  });

  const states: readonly [string, string, readonly string[]][] = [
    ['入室を取り消された人', 'not-admitted', [`UPDATE accounts SET admitted_at = NULL WHERE id = 'acc-1'`]],
    ['利用を止められた人', 'suspended', [`INSERT INTO suspensions VALUES ('1', 1, NULL)`]],
    ['退会の予約がある人', 'withdrawing', [`INSERT INTO withdrawals VALUES ('acc-1', 1, 9999999999999, NULL)`]],
  ];
  test.each(states)('%s：出す側の道は、どれも %s。自分の分を見る・取り消す・狭める・取り下げる・戻すは、できる', async (_name, code, changes) => {
    await json(await post('/name', token, NAME));
    const id = await publish(token);
    const waiting = await send(token, contentLike({ video: 'video000001' }));
    for (const change of changes) await db.prepare(change).run();
    const before = await everything(db);
    const next = contentLike({ gameVersion: '9.9' });
    const bodies = { '/name': NAME, '/send': { key: freshKey(), ...contentLike({ video: 'video000002' }) }, '/resend': { id: waiting, revision: 1, ...next }, '/fix': { key: freshKey(), id, revision: 1, ...next }, '/add': { id, revision: 1, ...next } };
    for (const path of ASKING) expect(await codeOf(await post(path, token, bodies[path])), path).toBe(code);
    expect(await everything(db)).toBe(before);
    expect(((await json(await get('/own', token))) as OwnList).records).toHaveLength(1);
    expect(await json(await get(`/own/one?id=${id}`, token))).toMatchObject({ record: { id } });
    expect(await json(await post('/cancel', token, { id: waiting }))).toStrictEqual({ cancelled: true });
    expect(await json(await post('/narrow', token, { id, parts: ['splits'] }))).toStrictEqual({ narrowed: { revision: 2 } });
    expect(await json(await post('/drop', token, { id }))).toHaveProperty('dropped');
    expect(await json(await post('/return', token, { id }))).toStrictEqual({ returned: true });
  });

  test('ほかの人の番号は、どの道でも、無い番号と、同じ答え。何も変わらない', async () => {
    for (const who of [token, other]) await json(await post('/name', who, NAME));
    const id = await publish(token);
    const waiting = await send(token, contentLike({ video: 'video000001' }));
    const before = await everything(db);
    const next = contentLike({ gameVersion: '9.9' });
    const works: Readonly<Record<string, (id: string) => Promise<Response>>> = {
      resend: (to) => post('/resend', other, { id: to, revision: 1, ...next }),
      fix: (to) => post('/fix', other, { key: freshKey(), id: to, revision: 1, ...next }),
      add: (to) => post('/add', other, { id: to, revision: 1, ...next }),
      cancel: (to) => post('/cancel', other, { id: to }),
      narrow: (to) => post('/narrow', other, { id: to, parts: ['splits'] }),
      drop: (to) => post('/drop', other, { id: to }),
      return: (to) => post('/return', other, { id: to }),
      one: (to) => get(`/own/one?id=${to}`, other),
    };
    for (const [name, work] of Object.entries(works)) {
      const none = await json(await work('000000000000'));
      expect(['cancel', 'return'].includes(name) ? Object.values(none as object) : none, name).toStrictEqual(['cancel', 'return'].includes(name) ? [false] : { refused: 'gone' });
      for (const theirs of [id, waiting]) expect(await json(await work(theirs)), name).toStrictEqual(none);
    }
    expect(await everything(db)).toBe(before);
    expect(await json(await get('/own', other))).toMatchObject({ records: [], requests: [] });
  });

  test('ほかの出どころからの要求は、cross-origin', async () => {
    const init = { method: 'POST', headers: { ...OWN, ...cookieOf(token), origin: 'https://example.com', 'sec-fetch-site': 'cross-site' }, body: '{}' };
    for (const path of [...ASKING, ...CUTTING]) expect(await codeOf(await call(path, watching().env, init)), path).toBe('cross-origin');
  });
});

describe('本文の形と大きさ', () => {
  test('形に合わない本文は bad-request。何も書かない', async () => {
    await json(await post('/name', token, NAME));
    const id = await publish(token);
    const route = routeLike();
    const what = contentLike({ route });
    const key = freshKey();
    const before = await everything(db);
    const { content } = what;
    const bad: readonly [string, unknown][] = [
      ['/name', { name: { ja: '', romaji: 'Aki' } }],
      ['/name', { ...NAME, account: 'acc-2' }],
      ['/send', { ...what }],
      ['/send', { key: 'x', ...what }],
      ['/send', { key, content }],
      ['/send', { key, content, route: null }],
      ['/send', { key, content: contentLike().content, route }],
      ['/send', { key, content, route: routeLike({ version: 2 }) }],
      ['/send', { key, content, route: { ...route, version: { ...route.version, route: routeLike({ route: 2 }).route.id } } }],
      ['/send', { key, content, route: { ...route, route: routeLike({ route: 2 }).route } }],
      ['/send', { key, content, route: { ...route, version: { ...route.version, stops: [] } } }],
      ['/send', { key, ...what, runner: 'x' }],
      // じかの申請には、日付と、YouTube の動画と、今の決まりが要る。
      ['/send', { key, ...contentLike({ date: null }) }],
      ['/send', { key, content: { ...contentLike().content, video: { kind: 'link', url: 'https://www.twitch.tv/videos/1' } }, route: null }],
      ['/send', { key, ...contentLike({ rules: { kind: 'legacy', label: 'Cost 16' } }) }],
      ['/resend', { id: 'x', revision: 1, ...what }],
      ['/resend', { id, revision: 0, ...what }],
      ['/fix', { id, revision: 1, ...what }],
      // 直す申請にならない中身・足すだけでない中身。
      ['/fix', { key, id, revision: 1, ...contentLike() }],
      ['/add', { id, revision: 1, ...contentLike({ gameVersion: '9.9' }) }],
      ['/narrow', { id, parts: [] }],
      ['/narrow', { id, parts: ['core'] }],
      ['/drop', { id: id.toUpperCase() }],
      ['/cancel', {}],
      ['/return', { id, account: 'acc-1' }],
    ];
    for (const [path, body] of bad) expect(await codeOf(await post(path, token, body)), `${path} ${JSON.stringify(body).slice(0, 80)}`).toBe('bad-request');
    for (const query of ['', '?id=', '?id=x', `?id=${id}&account=acc-2`]) expect(await codeOf(await get(`/own/one${query}`, token)), query).toBe('bad-request');
    expect(await everything(db)).toBe(before);
  });

  test('取り込んだ記録の形（日付が無い・今の決まりでない・YouTube のほかの動画）にも、足せる', async () => {
    await json(await post('/name', token, NAME));
    const id = await publish(token, bareLike());
    const { content } = bareLike({ date: null, rules: { kind: 'legacy', label: 'Cost 16' } });
    const old: typeof content = { ...content, video: { kind: 'link', url: 'https://www.twitch.tv/videos/1' } };
    await db.prepare(`UPDATE records SET (${CONTENT_COLUMNS}) = (${CONTENT_VALUES}) WHERE id = ?9`).bind(...contentValues(old), id).run();
    const next = { ...old, tsurumi: { cycle: 'C', layout: null } };
    expect(await json(await post('/add', token, { id, revision: 1, content: next, route: null }))).toStrictEqual({ added: { revision: 2 } });
    expect(await json(await get(`/own/one?id=${id}`, token))).toMatchObject({ record: { content: next } });
  });

  test('本物の大きさの申請（区切り 300・点 700・聖遺物つき）が、上限の中で通る。上限を越えた本文は too-large', async () => {
    await json(await post('/name', token, NAME));
    const what = largeLike();
    const bytes = new TextEncoder().encode(JSON.stringify({ key: freshKey(), ...what })).length;
    expect(bytes).toBeGreaterThan(50_000);
    expect(bytes).toBeLessThan(RECORD_BODY_BYTES * 0.6);
    const id = await send(token, what);
    expect(await json(await get(`/own/one?id=${id}`, token))).toMatchObject({ request: { content: what.content, route: what.route } });
    for (const path of ['/send', '/resend', '/fix', '/add']) expect(await codeOf(await post(path, token, { pad: 'x'.repeat(RECORD_BODY_BYTES) })), path).toBe('too-large');
    for (const path of ['/name', ...CUTTING]) expect(await codeOf(await post(path, token, { pad: 'x'.repeat(RECORD_ID_BODY_BYTES) })), path).toBe('too-large');
  });
});

describe('止める切り替え（DK-0065）', () => {
  test('`records` を止めると、出す側だけが止まる。`own-records` を止めると、見る・引っ込める側だけが止まる', async () => {
    expect(API_FEATURES).toEqual(expect.arrayContaining(['records', 'own-records']));
    await json(await post('/name', token, NAME));
    for (const [halt, asking, cutting] of [['records', 'feature-stopped', false], ['own-records', false, 'feature-stopped'], ['site', 'maintenance', 'maintenance']] as const) {
      const { env } = watching({ HALT: halt });
      for (const path of ASKING) expect(await codeOf(await post(path, token, {}, env)), `${halt} ${path}`).toBe(asking === false ? 'bad-request' : asking);
      for (const path of CUTTING) expect(await codeOf(await post(path, token, {}, env)), `${halt} ${path}`).toBe(cutting === false ? 'bad-request' : cutting);
      expect(await codeOf(await get('/own', token, env)), halt).toBe(cutting === false ? 'ok' : cutting);
    }
  });

  test('消さずにずらす値（returningHalted）は、本人が、取り下げた記録を戻すのに通る道の、どれかが断る値と、同じ', () => {
    // ログインは、切れていることがあるので、ログインし直す道も。番号と、戻せる期限は、一覧で見る。
    const needed = ['POST /api/records/return', 'GET /api/records/own', 'POST /api/login/discord', 'GET /api/login/discord/callback', 'GET /api/session'];
    const entries = needed.map((name) => {
      const found = api.routes.flatMap((route) => (`${route.method} ${route.path}` === name ? [entryOf(route.handler)] : [])).find((one) => one !== undefined);
      if (found === undefined) throw new Error(name);
      return found;
    });
    const seen: string[] = [];
    // ボタンで止めた名前（知らない名前・止められない名前も）を足しても、同じ。
    for (const name of [null, 'site', 'nope', ...API_FEATURES]) {
      for (const HALT of [undefined, 'off', 'all', 'site', 'later', 'nope', ...API_FEATURES, ...API_FEATURES.map((name) => `later, ${name}`)]) {
        const stops = stopsBy(HALT, name === null ? [] : [name]);
        const halted = entries.some((one) => haltedAs(stops, one) !== null) ? 'halted' : 'running';
        expect(returningHalted(stops), `${String(HALT)} + ${String(name)}`).toBe(halted);
        seen.push(halted);
      }
    }
    expect(new Set(seen).size).toBe(2);
  });

  test('要求が続きすぎて断っているあいだも、取り消す・狭める・取り下げるは、通る（DK-0096）', () => {
    const unlimited = api.routes.filter((route) => route.path.startsWith('/api/records/') && entryOf(route.handler)?.unlimited === true).map((route) => route.path);
    expect(unlimited).toStrictEqual(['/api/records/cancel', '/api/records/narrow', '/api/records/drop']);
  });
});

test('画面の窓口に見える型：受けたときの答えと、受けなかった訳', () => {
  const client = hc<Api>(HERE);
  type Sent = InferResponseType<(typeof client.api.records.send)['$post']>;
  expectTypeOf<Extract<Sent, { sent: unknown }>>().toEqualTypeOf<{ readonly sent: { readonly id: string; readonly revision: number } }>();
  expectTypeOf<Extract<Sent, { refused: 'twice' }>>().toEqualTypeOf<{ readonly refused: 'twice'; readonly other: { readonly kind: 'record' | 'request'; readonly id: string } }>();
  expectTypeOf<InferResponseType<(typeof client.api.records.cancel)['$post']>>().toEqualTypeOf<{ cancelled: boolean }>();
});
