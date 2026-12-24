import { readReply } from '@eliterundb/api-contract';
import { createExecutionContext } from 'cloudflare:test';
import { env as workerEnv } from 'cloudflare:workers';
import { hc, type InferResponseType } from 'hono/client';
import { afterEach, beforeAll, beforeEach, expect, expectTypeOf, test, vi } from 'vitest';
import type { Api, Bindings } from './api.ts';
import { API_HEADERS } from './headers.ts';
import entrypoint from './index.ts';
import { checkedLogin, FAKE_PASSKEYS } from './login/fake-admin.ts';
import { SESSION_COOKIE, startSession } from './login/session.ts';
import { RECORD_BODY_BYTES, RECORD_ID_BODY_BYTES } from './records/bodies.ts';
import { contentLike, EPOCH, everything, forgetRecords, freshKey, largeLike, published, routeLike, runnerPerson, sent } from './records/fake-records.ts';
import type { OwnList } from './records/own.ts';
import { sendFix } from './records/requests.ts';
import type { ReviewedOne, WaitingList } from './records/review.ts';
import { shownRecord } from './records/shown.ts';
import { forgetCuts } from './recovery/fake-cuts.ts';
import { migrate, type SharedDb } from './shared/db.ts';

// 公開する記録と申請の、管理者の道（DK-0135）と、本人への知らせ（DK-0136）を、Worker の入口（index.ts）から呼ぶ。操作ごとの中身は、
// records/ の下の試験。ここで見るのは、だれが通るか・本文の形と大きさ・答えの形・本人の一覧とのつながり。

const db: SharedDb = workerEnv.DB;
const HERE = 'http://localhost';
const OWN = { origin: HERE, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
const ADMIN_ID = '800000000000000009';

const bindings = (rest: Bindings = {}): Bindings => ({ DB: db, CUTS: workerEnv.CUTS, SESSION_EPOCH: EPOCH, ADMIN_DISCORD_ID: ADMIN_ID, ADMIN_PASSKEYS: FAKE_PASSKEYS, ...rest });
const call = (path: string, init: RequestInit, env: Bindings) => entrypoint.fetch(new Request(`${HERE}/api${path}`, init) as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
const cookieOf = (token: string | null): Record<string, string> => (token === null ? {} : { cookie: `${SESSION_COOKIE}=${token}` });
const get = (path: string, token: string | null, env = bindings()) => call(path, { headers: cookieOf(token) }, env);
const post = (path: string, token: string | null, body: unknown, env = bindings()) => call(`/admin/records${path}`, { method: 'POST', headers: { ...OWN, ...cookieOf(token) }, body: JSON.stringify(body) }, env);
const json = async (res: Response): Promise<unknown> => {
  expect(res.status).toBe(200);
  for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), header).toBe(value);
  return res.json();
};
const codeOf = async (res: Response) => {
  const reply = await readReply(res);
  return reply.type === 'refused' ? reply.code : reply.type;
};

const POSTS = ['/approve', '/decline', '/amend', '/fix', '/hide', '/show', '/erase'] as const;
let admin = '';
let runner = '';
let me: Awaited<ReturnType<typeof runnerPerson>>;

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  await forgetCuts();
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-admin', ?, 1, 1)`).bind(ADMIN_ID).run();
  admin = (await checkedLogin(db, { account: 'acc-admin', discordId: ADMIN_ID, epoch: EPOCH, now: Date.now() })).token;
  me = await runnerPerson(db, 'acc-1', '1', 'Aki');
  runner = await startSession(db, 'acc-1', EPOCH, Date.now());
});
afterEach(() => {
  vi.restoreAllMocks();
});

const own = async () => (await json(await get('/records/own', runner))) as OwnList;

test('通しで：一覧 → 1件 → 申請を直す → 承認 → 記録を直す → 隠す → 見せる → 断る → 消す。本人の一覧に、した操作が、新しい順に並ぶ', async () => {
  const what = contentLike({ route: routeLike() });
  const [id, refused] = [await sent(db, me, what), await sent(db, me, contentLike({ video: 'video000001' }))];
  const list = (await json(await get('/admin/records/waiting', admin))) as WaitingList;
  expect([list.total, list.next, list.waiting.map((one) => one.id).sort()]).toStrictEqual([2, null, [id, refused].sort()]);
  expect(await json(await get(`/admin/records/one?id=${id}`, admin))).toMatchObject({ record: null, request: { content: what.content, route: what.route, revision: 1 }, owner: { accountId: 'acc-1' }, sameVideo: [], outdated: false } satisfies { [K in keyof ReviewedOne]: unknown });
  const [first, second] = [contentLike({ gameVersion: '6.3' }).content, contentLike({ gameVersion: '6.4' }).content];
  expect(await json(await post('/amend', admin, { id, revision: 1, content: first }))).toStrictEqual({ amended: { revision: 2 } });
  expect(await json(await post('/approve', admin, { id, revision: 1 }))).toStrictEqual({ approved: false });
  expect(await json(await post('/approve', admin, { id, revision: 2 }))).toStrictEqual({ approved: true });
  expect((await shownRecord(db, id))?.content).toStrictEqual(first);
  expect(await json(await post('/fix', admin, { id, revision: 1, content: second }))).toStrictEqual({ fixed: { revision: 2 } });
  expect(await json(await post('/hide', admin, { id }))).toStrictEqual({ hidden: true });
  expect(await shownRecord(db, id)).toBeNull();
  expect(await json(await post('/show', admin, { id, revision: 1 }))).toStrictEqual({ refused: 'changed' });
  expect(await json(await post('/show', admin, { id, revision: 2 }))).toStrictEqual({ shown: true });
  expect((await shownRecord(db, id))?.content).toStrictEqual(second);
  expect(await json(await post('/decline', admin, { id: refused, revision: 1, why: 'time' }))).toStrictEqual({ declined: true });
  expect(await json(await post('/erase', admin, { id }))).toStrictEqual({ erased: true });
  const { records, requests, notices } = await own();
  expect([records, requests.map((one) => [one.id, one.declined?.for])]).toStrictEqual([[], [[refused, 'time']]]);
  expect(notices.map((one) => [one.id, one.what])).toStrictEqual([[id, 'erased'], [refused, 'declined'], [id, 'shown'], [id, 'hidden'], [id, 'fixed'], [id, 'approved'], [id, 'amended']]);
  // 本人の答えに、管理者のアカウントは、出ない。
  expect(JSON.stringify(notices)).not.toContain('acc-admin');
  const log = (await json(await get('/admin/log', admin))) as { entries: { action: string; subject: string }[] };
  expect(log.entries.map(({ action, subject }) => `${action} ${subject}`)).toStrictEqual(['erase', 'decline', 'show', 'hide', 'fix', 'approve', 'amend'].map((action) => `record-${action} record:${action === 'decline' ? refused : id}`));
});

test('ログインしていなければ signed-out、管理者でなければ not-admin。何も変わらない', async () => {
  const id = await published(db, me);
  const waits = await sent(db, me, contentLike({ video: 'video000001' }));
  const before = await everything(db);
  const next = contentLike({ gameVersion: '9.9' }).content;
  const bodies = { '/approve': { id: waits, revision: 1 }, '/decline': { id: waits, revision: 1, why: 'video' }, '/amend': { id: waits, revision: 1, content: next }, '/fix': { id, revision: 1, content: next }, '/hide': { id }, '/show': { id, revision: 1 }, '/erase': { id } };
  for (const [token, code] of [[null, 'signed-out'], [runner, 'not-admin']] as const) {
    for (const path of POSTS) expect(await codeOf(await post(path, token, bodies[path])), path).toBe(code);
    for (const path of ['/admin/records/waiting', `/admin/records/one?id=${id}`]) expect(await codeOf(await get(path, token)), path).toBe(code);
  }
  expect(await everything(db)).toBe(before);
});

test('形に合わない要求は bad-request、大きすぎる本文は too-large。何も変わらない', async () => {
  const route = routeLike();
  const id = await published(db, me, contentLike({ route }));
  const waits = await sent(db, me, contentLike({ video: 'video000001' }));
  const before = await everything(db);
  const { content } = contentLike({ gameVersion: '9.9' });
  const bad: readonly (readonly [string, unknown])[] = [
    ['/approve', { id: waits }],
    ['/approve', { id: waits, revision: 0 }],
    ['/decline', { id: waits, revision: 1 }],
    ['/decline', { id: waits, revision: 1, why: 'fixed' }],
    ['/decline', { id: waits, revision: 1, why: 'video', note: 'x' }],
    ['/amend', { id: waits, revision: 1 }],
    ['/amend', { id: waits, revision: 1, content, route: null }],
    ['/amend', { id: waits, revision: 1, content: { ...content, team: 'x' } }],
    // 直し方が、合わない：同じ中身・ルートを足した。
    ['/amend', { id: waits, revision: 1, content: contentLike({ video: 'video000001' }).content }],
    ['/amend', { id: waits, revision: 1, content: contentLike({ video: 'video000001', route }).content }],
    ['/fix', { id, revision: 1, content: contentLike({ route }).content }],
    ['/fix', { id, revision: 1, content: contentLike({ route: routeLike({ version: 2 }) }).content }],
    ['/hide', { id: 'x' }],
    ['/hide', { id, revision: 1 }],
    ['/show', { id }],
    ['/erase', {}],
  ];
  for (const [path, body] of bad) expect(await codeOf(await post(path, admin, body)), `${path} ${JSON.stringify(body).slice(0, 80)}`).toBe('bad-request');
  for (const query of ['?after=', '?after=x', `?after=${id}`, '?after=1:x', '?after=-1:000000000000', '?after=1.5:000000000000', '?after=1:000000000000&n=9', '?n=9']) expect(await codeOf(await get(`/admin/records/waiting${query}`, admin)), query).toBe('bad-request');
  for (const query of ['', '?id=', '?id=x', `?id=${id}&n=9`]) expect(await codeOf(await get(`/admin/records/one${query}`, admin)), query).toBe('bad-request');
  for (const path of POSTS) expect(await codeOf(await post(path, admin, { pad: 'x'.repeat(['/amend', '/fix'].includes(path) ? RECORD_BODY_BYTES : RECORD_ID_BODY_BYTES) })), path).toBe('too-large');
  expect(await everything(db)).toBe(before);
});

test('無い番号：1件・直す・隠す・見せる・消すは `gone`、承認・断るは false', async () => {
  const [id, content] = ['000000000000', contentLike({ gameVersion: '9.9' }).content];
  expect(await json(await get(`/admin/records/one?id=${id}`, admin))).toStrictEqual({ refused: 'gone' });
  for (const [path, body] of [['/amend', { id, revision: 1, content }], ['/fix', { id, revision: 1, content }], ['/hide', { id }], ['/show', { id, revision: 1 }], ['/erase', { id }]] as const) expect(await json(await post(path, admin, body)), path).toStrictEqual({ refused: 'gone' });
  expect(await json(await post('/approve', admin, { id, revision: 1 }))).toStrictEqual({ approved: false });
  expect(await json(await post('/decline', admin, { id, revision: 1, why: 'other' }))).toStrictEqual({ declined: false });
});

test('一覧の続きは、答えの印を、そのまま渡して読む', async () => {
  const [first, second] = [await sent(db, me), await sent(db, me, contentLike({ video: 'video000001' }))];
  await db.prepare(`UPDATE record_requests SET asked_at = asked_at + 1 WHERE id = ?`).bind(second).run();
  const { waiting } = (await json(await get('/admin/records/waiting', admin))) as WaitingList;
  expect(waiting.map(({ id }) => id)).toStrictEqual([first, second]);
  const rest = (await json(await get(`/admin/records/waiting?after=${waiting[0]?.askedAt}:${first}`, admin))) as WaitingList;
  expect(rest.waiting.map(({ id }) => id)).toStrictEqual([second]);
});

test('サイトを止めているあいだも、使える。`admin` を止めると、止まる。切ったものの記録に届かなければ、消すだけが落ち、何も消えない', async () => {
  const id = await published(db, me);
  expect(await json(await post('/hide', admin, { id }, bindings({ HALT: 'site' })))).toStrictEqual({ hidden: true });
  expect(await codeOf(await post('/hide', admin, { id }, bindings({ HALT: 'admin' })))).toBe('feature-stopped');
  const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const { CUTS: _none, ...without } = bindings();
  expect((await post('/erase', admin, { id }, without)).status).toBe(500);
  expect(await db.prepare(`SELECT id FROM records`).first()).toStrictEqual({ id });
  expect(await json(await post('/show', admin, { id, revision: 1 }, without))).toStrictEqual({ shown: true });
  expect(error).toHaveBeenCalled();
});

test('本物の大きさの申請も、読めて、直せる。一覧では、1件が 2 KB に収まる', async () => {
  const what = largeLike();
  const id = await sent(db, me, what);
  const whole = JSON.stringify(await json(await get(`/admin/records/one?id=${id}`, admin)));
  const outline = JSON.stringify(await json(await get('/admin/records/waiting', admin)));
  expect(whole.length).toBeGreaterThan(50_000);
  expect(outline.length).toBeLessThan(2_048);
  expect(await json(await post('/amend', admin, { id, revision: 1, content: { ...what.content, gameVersion: '9.9' } }))).toStrictEqual({ amended: { revision: 2 } });
  expect(await json(await post('/approve', admin, { id, revision: 2 }))).toStrictEqual({ approved: true });
  // 直す申請は、今の中身と、変わった部分の名前が、付く。
  expect(await sendFix(db, me, freshKey(), { id, revision: 1 }, contentLike(), Date.now())).toHaveProperty('sent');
  const [asked] = ((await json(await get('/admin/records/waiting', admin))) as WaitingList).waiting;
  expect(asked).toMatchObject({ id, fixes: true, before: { summary: { gameVersion: '9.9' } } });
  // 直す申請の `revision` は、時刻から始まる大きな数。一覧で見たまま、送り返せる。
  expect(await json(await post('/amend', admin, { id, revision: asked?.revision, content: contentLike({ gameVersion: '9.8' }).content }))).toStrictEqual({ amended: { revision: (asked?.revision ?? 0) + 1 } });
  expect(await json(await post('/approve', admin, { id, revision: (asked?.revision ?? 0) + 1 }))).toStrictEqual({ approved: true });
});

test('画面の窓口に見える型：受けたときの答えと、受けなかった訳', () => {
  const { records } = hc<Api>(HERE).api.admin;
  expectTypeOf<InferResponseType<(typeof records.waiting)['$get']>>().toHaveProperty('next');
  expectTypeOf<InferResponseType<(typeof records.approve)['$post']>>().toEqualTypeOf<{ approved: boolean }>();
  expectTypeOf<InferResponseType<(typeof records.hide)['$post']>>().toEqualTypeOf<{ readonly hidden: true } | { readonly refused: 'gone' }>();
  expectTypeOf<Extract<InferResponseType<(typeof records.show)['$post']>, { refused: 'waiting' }>>().toEqualTypeOf<{ readonly refused: 'waiting' }>();
  expectTypeOf<Extract<InferResponseType<(typeof records.fix)['$post']>, { fixed: unknown }>>().toEqualTypeOf<{ readonly fixed: { readonly revision: number } }>();
});
