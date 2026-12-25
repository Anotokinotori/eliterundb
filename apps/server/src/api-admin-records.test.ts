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
import { contentLike, EPOCH, everything, forgetRecords, freshKey, largeLike, nameLike, published, routeLike, runnerPerson, sent } from './records/fake-records.ts';
import type { OwnList } from './records/own.ts';
import { sendFix } from './records/requests.ts';
import type { ReviewedOne, WaitingList } from './records/review.ts';
import type { Refused } from './records/rules.ts';
import type { HiddenRunner, RunnerRecords } from './records/runners.ts';
import { shownRecord } from './records/shown.ts';
import { forgetCuts } from './recovery/fake-cuts.ts';
import { migrate, type SharedDb } from './shared/db.ts';

// 公開する記録と申請と走者の、管理者の道（DK-0135・DK-0146〜DK-0148）と、本人への知らせ（DK-0136）を、Worker の入口（index.ts）から呼ぶ。操作ごとの中身は、
// records/ の下の試験。ここで見るのは、だれが通るか・本文の形と大きさ・答えの形・本人の一覧とのつながり。

const db: SharedDb = workerEnv.DB;
const HERE = 'http://localhost';
const OWN = { origin: HERE, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
const ADMIN_ID = '800000000000000009';

const bindings = (rest: Bindings = {}): Bindings => ({ DB: db, CUTS: workerEnv.CUTS, SESSION_EPOCH: EPOCH, ADMIN_DISCORD_ID: ADMIN_ID, ADMIN_PASSKEYS: FAKE_PASSKEYS, ...rest });
const call = (path: string, init: RequestInit, env: Bindings) => entrypoint.fetch(new Request(`${HERE}/api${path}`, init) as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
const cookieOf = (token: string | null): Record<string, string> => (token === null ? {} : { cookie: `${SESSION_COOKIE}=${token}` });
const get = (path: string, token: string | null, env = bindings()) => call(path, { headers: cookieOf(token) }, env);
const act = (path: string, token: string | null, body: unknown, env = bindings()) => call(path, { method: 'POST', headers: { ...OWN, ...cookieOf(token) }, body: JSON.stringify(body) }, env);
const post = (path: string, token: string | null, body: unknown, env = bindings()) => act(`/admin/records${path}`, token, body, env);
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
  expect(await json(await get(`/admin/records/one?id=${id}`, admin))).toMatchObject({ record: null, request: { content: what.content, route: what.route, revision: 1 }, owner: { accountId: 'acc-1' }, source: null, sameVideo: [], outdated: false, nameOutdated: false } satisfies { [K in keyof ReviewedOne]: unknown });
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

const RUNNERS = '/admin/runners';
const runnerIdOf = async (account: string) => (await db.prepare(`SELECT id FROM runners WHERE account_id = ?`).bind(account).first<{ id: string }>())?.id ?? '';

test('走者1人の道を、通しで：名前を直す → 記録の一覧 → まとめて隠す → 隠してある人の一覧 → 1件見せる。本人の一覧と履歴に、1行ずつ', async () => {
  const [id, other] = [await published(db, me), await published(db, me, contentLike({ video: 'video000001' }))];
  const who = await runnerIdOf('acc-1');
  const list = async (state: string) => (await json(await get(`${RUNNERS}/records?id=${who}&state=${state}`, admin))) as RunnerRecords;
  expect(await json(await act(`${RUNNERS}/name`, admin, { id: who, seen: nameLike('Bun'), name: nameLike('Fixed') }))).toStrictEqual({ refused: 'changed' });
  expect(await json(await act(`${RUNNERS}/name`, admin, { id: who, seen: nameLike('Aki'), name: nameLike('Fixed') }))).toStrictEqual({ renamed: { id: who, name: nameLike('Fixed') } });
  expect(await list('shown')).toMatchObject({ runner: { id: who, name: nameLike('Fixed') }, accountId: 'acc-1', nameOutdated: false, totals: { shown: 2, hidden: 0, dropped: 0 }, next: null } satisfies { [K in keyof RunnerRecords]?: unknown });
  expect(await json(await act(`${RUNNERS}/hide`, admin, { id: who }))).toStrictEqual({ hidden: 2 });
  expect([await shownRecord(db, id), await shownRecord(db, other)]).toStrictEqual([null, null]);
  const people = (await json(await get(`${RUNNERS}/hidden`, admin))) as { runners: HiddenRunner[]; total: number };
  expect(people).toStrictEqual({ runners: [{ runner: { id: who, name: nameLike('Fixed') }, accountId: 'acc-1', hidden: 2, latest: expect.any(Number), nameOutdated: false }], total: 1 });
  const hidden = await list('hidden');
  expect([hidden.records.map((record) => record.id).sort(), new Set(hidden.records.map((record) => record.hiddenAt)).size]).toStrictEqual([[id, other].sort(), 1]);
  expect(await json(await post('/show', admin, { id, revision: 1 }))).toStrictEqual({ shown: true });
  expect((await list('hidden')).totals).toStrictEqual({ shown: 1, hidden: 1, dropped: 0 });
  // 続きの印を、そのまま渡して読む。
  await db.prepare(`UPDATE records SET hidden_at = NULL`).run();
  const [first] = (await list('shown')).records;
  expect(((await json(await get(`${RUNNERS}/records?id=${who}&state=shown&after=${first?.publishedAt}:${first?.id}`, admin))) as RunnerRecords).records.map((record) => record.id)).toStrictEqual([id, other].filter((one) => one !== first?.id));
  expect((await own()).notices.slice(0, 3).map((one) => [one.id, one.what])).toStrictEqual([[id, 'shown'], [who, 'all-hidden'], [who, 'renamed']]);
  const log = (await json(await get('/admin/log', admin))) as { entries: { action: string; accountId: string; subject: string }[] };
  expect(log.entries.slice(1, 3).map(({ action, accountId, subject }) => [action, accountId, subject])).toStrictEqual([['runner-hide', 'acc-1', `runner:${who}`], ['runner-rename', 'acc-1', `runner:${who}`]]);
});

test('1日1投稿の道を、通しで：外してある → 効かせる → 2つめの申請は `today` → 外す', async () => {
  const send = (video: string) => act('/records/send', runner, { key: freshKey(), ...contentLike({ video }) });
  expect(await json(await get('/admin/records/daily', admin))).toStrictEqual({ since: null });
  expect(await json(await post('/daily', admin, { on: true }))).toStrictEqual({ since: expect.any(Number) });
  expect(await json(await get('/admin/records/daily', admin))).toStrictEqual({ since: expect.any(Number) });
  expect(await json(await send('video000001'))).toHaveProperty('sent');
  expect(await json(await send('video000002'))).toStrictEqual({ refused: 'today' });
  expect(await json(await post('/daily', admin, { on: false }))).toStrictEqual({ since: null });
  expect(await json(await send('video000002'))).toHaveProperty('sent');
});

const [SEATS, SEAT] = ['/admin/seats', '800000000000000001'];
const inviteSeat = () => db.prepare(`INSERT INTO invitations (discord_id, invited_at) VALUES (?, 1) ON CONFLICT DO NOTHING`).bind(SEAT).run();

test('代わりに置く道と、席の道を、通しで：置く → もう1度送る → 席の一覧 → 1人の記録の一覧 → 消せない → 記録を消す → 席を消す', async () => {
  await inviteSeat();
  const body = { discordId: SEAT, name: nameLike('Seat'), content: contentLike().content };
  const { placed } = (await json(await post('/place', admin, body))) as { placed: { id: string; accountId: string; runner: { id: string } } };
  expect(placed).toStrictEqual({ id: expect.any(String), accountId: expect.any(String), runner: { id: expect.any(String), name: nameLike('Seat') }, seat: true });
  expect((await shownRecord(db, placed.id))?.content).toStrictEqual(body.content);
  expect(await json(await post('/place', admin, body))).toStrictEqual({ refused: 'twice', other: { kind: 'record', id: placed.id } });
  expect(await json(await get(SEATS, admin))).toStrictEqual({ seats: [{ accountId: placed.accountId, discordId: SEAT, runner: placed.runner, reservedAt: expect.any(Number), records: 1, requests: 0 }], total: 1 });
  expect(await json(await get(`${RUNNERS}/records?id=${placed.runner.id}&state=shown`, admin))).toMatchObject({ seat: true, totals: { shown: 1 } });
  expect(await json(await act(`${SEATS}/erase`, admin, { accountId: placed.accountId }))).toStrictEqual({ refused: 'in-use' });
  expect(await json(await post('/erase', admin, { id: placed.id }))).toStrictEqual({ erased: true });
  expect(await json(await act(`${SEATS}/erase`, admin, { accountId: placed.accountId }))).toStrictEqual({ erased: true });
  expect(await json(await get(SEATS, admin))).toStrictEqual({ seats: [], total: 0 });
  // アカウントのある人に置くと、本人の一覧と、知らせに出る。
  await db.prepare(`UPDATE accounts SET discord_id = '800000000000000002' WHERE id = 'acc-1'`).run();
  const mine = (await json(await post('/place', admin, { ...body, discordId: '800000000000000002', name: null }))) as { placed: { id: string } };
  expect(mine).toMatchObject({ placed: { accountId: 'acc-1', seat: false } });
  expect((await own()).records.map((one) => one.id)).toStrictEqual([mine.placed.id]);
  expect((await own()).notices.map((one) => [one.id, one.what])).toStrictEqual([[mine.placed.id, 'placed']]);
});

test('代わりに置く道・席の道：だれが通るか・要求の形・止めているあいだ・本物の大きさの記録', async () => {
  await inviteSeat();
  const good = { discordId: SEAT, name: nameLike('Seat'), content: contentLike().content };
  const before = await everything(db);
  for (const [token, code] of [[null, 'signed-out'], [runner, 'not-admin']] as const) {
    expect(await codeOf(await post('/place', token, good))).toBe(code);
    expect(await codeOf(await act(`${SEATS}/erase`, token, { accountId: 'acc-1' }))).toBe(code);
    expect(await codeOf(await get(SEATS, token))).toBe(code);
  }
  const { name: _name, ...nameless } = good;
  const bad: readonly unknown[] = [nameless, { ...good, discordId: 'x' }, { ...good, discordId: 8e17 }, { ...good, discordId: `${SEAT}0000` }, { ...good, name: { ja: '', romaji: 'x' } }, { ...good, content: null }, { ...good, content: { ...good.content, team: 'x' } }, { ...good, content: contentLike({ route: routeLike() }).content }, { ...good, why: 'x' }];
  for (const body of bad) expect(await codeOf(await post('/place', admin, body)), JSON.stringify(body).slice(0, 120)).toBe('bad-request');
  for (const body of [{}, { accountId: '' }, { accountId: 1 }]) expect(await codeOf(await act(`${SEATS}/erase`, admin, body)), JSON.stringify(body)).toBe('bad-request');
  expect(await codeOf(await post('/place', admin, { pad: 'x'.repeat(RECORD_BODY_BYTES) }))).toBe('too-large');
  expect(await json(await act(`${SEATS}/erase`, admin, { accountId: 'acc-1' }))).toStrictEqual({ refused: 'gone' });
  expect(await codeOf(await post('/place', admin, good, bindings({ HALT: 'admin' })))).toBe('feature-stopped');
  expect(await json(await post('/place', admin, { ...good, discordId: '800000000000000003' }))).toStrictEqual({ refused: 'not-invited' });
  expect(await everything(db)).toBe(before);
  // サイトを止めているあいだ・切ったものの記録に届かないときも、使える。
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const { CUTS: _none, ...without } = bindings({ HALT: 'site' });
  const large = (await json(await post('/place', admin, { ...good, content: { ...largeLike().content, route: null } }, without))) as { placed: { id: string; accountId: string } };
  expect(large).toHaveProperty('placed');
  await db.prepare(`DELETE FROM records`).run();
  expect(await json(await act(`${SEATS}/erase`, admin, { accountId: large.placed.accountId }, without))).toStrictEqual({ erased: true });
  expect((await get(SEATS, admin, without)).status).toBe(200);
});

test('走者の道・切り替えの道：だれが通るか・要求の形・無い番号・止めているあいだ', async () => {
  const id = await published(db, me);
  const who = await runnerIdOf('acc-1');
  const before = await everything(db);
  const [seen, name] = [nameLike('Aki'), nameLike('Fixed')];
  const good: readonly (readonly [string, unknown])[] = [[`${RUNNERS}/name`, { id: who, seen, name }], [`${RUNNERS}/hide`, { id: who }], ['/admin/records/daily', { on: true }]];
  const reads = [`${RUNNERS}/hidden`, `${RUNNERS}/records?id=${who}&state=shown`, '/admin/records/daily'];
  for (const [token, code] of [[null, 'signed-out'], [runner, 'not-admin']] as const) {
    for (const [path, body] of good) expect(await codeOf(await act(path, token, body)), path).toBe(code);
    for (const path of reads) expect(await codeOf(await get(path, token)), path).toBe(code);
  }
  const bad: readonly (readonly [string, unknown])[] = [
    [`${RUNNERS}/name`, { id: who, name }],
    [`${RUNNERS}/name`, { id: who, seen, name: { ...name, romaji: '名' } }],
    [`${RUNNERS}/name`, { id: who, seen, name: { ...name, ja: '' } }],
    [`${RUNNERS}/name`, { id: who, seen, name, why: 'x' }],
    [`${RUNNERS}/hide`, { id: 'x' }],
    [`${RUNNERS}/hide`, { id: who, state: 'shown' }],
    ['/admin/records/daily', {}],
    ['/admin/records/daily', { on: 1 }],
  ];
  for (const [path, body] of bad) expect(await codeOf(await act(path, admin, body)), `${path} ${JSON.stringify(body)}`).toBe('bad-request');
  for (const query of ['', `?id=${who}`, '?state=shown', '?id=x&state=shown', `?id=${who}&state=all`, `?id=${who}&state=shown&after=x`, `?id=${who}&state=shown&n=9`]) expect(await codeOf(await get(`${RUNNERS}/records${query}`, admin)), query).toBe('bad-request');
  for (const [path] of good) expect(await codeOf(await act(path, admin, { pad: 'x'.repeat(RECORD_ID_BODY_BYTES) })), path).toBe('too-large');
  const none = '000000000000';
  expect(await json(await get(`${RUNNERS}/records?id=${none}&state=shown`, admin))).toStrictEqual({ refused: 'gone' });
  for (const [path, body] of [[`${RUNNERS}/name`, { id: none, seen, name }], [`${RUNNERS}/hide`, { id: none }]] as const) expect(await json(await act(path, admin, body)), path).toStrictEqual({ refused: 'gone' });
  for (const [path, body] of good) expect(await codeOf(await act(path, admin, body, bindings({ HALT: 'admin' }))), path).toBe('feature-stopped');
  expect(await everything(db)).toBe(before);
  // サイトを止めているあいだ・切ったものの記録に届かないときも、使える。
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const { CUTS: _none, ...without } = bindings({ HALT: 'site' });
  for (const path of reads) expect((await get(path, admin, without)).status, path).toBe(200);
  for (const [path, body] of good) expect((await act(path, admin, body, without)).status, path).toBe(200);
  expect(await shownRecord(db, id)).toBeNull();
  expect(await db.prepare(`SELECT romaji FROM runners WHERE id = ?`).bind(who).first()).toStrictEqual({ romaji: 'Fixed' });
});

test('名前の決まりに合わない名前（前からあるもの）も、見たとおりに送れば、直せる。直したあとの名前は、決まりのとおり', async () => {
  const who = await runnerIdOf('acc-1');
  const old = { ja: 'とても長い名前の、前からある走者', romaji: '' };
  await db.prepare(`UPDATE runners SET ja = ?2, romaji = ?3 WHERE id = ?1`).bind(who, old.ja, old.romaji).run();
  expect(await codeOf(await act(`${RUNNERS}/name`, admin, { id: who, seen: old, name: old }))).toBe('bad-request');
  expect(await json(await act(`${RUNNERS}/name`, admin, { id: who, seen: { ...old, ja: 'とても長い名前' }, name: nameLike('Fixed') }))).toStrictEqual({ refused: 'changed' });
  expect(await json(await act(`${RUNNERS}/name`, admin, { id: who, seen: old, name: nameLike('Fixed') }))).toStrictEqual({ renamed: { id: who, name: nameLike('Fixed') } });
});

test('走者1人の一覧は、本物の大きさの記録でも、1件が 2 KB に収まる', async () => {
  await published(db, me, largeLike());
  expect(JSON.stringify(await json(await get(`${RUNNERS}/records?id=${await runnerIdOf('acc-1')}&state=shown`, admin))).length).toBeLessThan(2_048);
});

test('画面の窓口に見える型：受けたときの答えと、受けなかった訳', () => {
  const { records, runners, seats } = hc<Api>(HERE).api.admin;
  type Placed = InferResponseType<(typeof records.place)['$post']>;
  expectTypeOf<Extract<Placed, { refused: unknown }>['refused']>().toEqualTypeOf<Refused['refused'] | 'not-invited' | 'suspended' | 'withdrawing'>();
  expectTypeOf<Extract<Placed, { placed: unknown }>['placed']['seat']>().toEqualTypeOf<boolean>();
  expectTypeOf<InferResponseType<(typeof seats.erase)['$post']>>().toEqualTypeOf<{ readonly erased: true } | { readonly refused: 'gone' | 'in-use' }>();
  expectTypeOf<InferResponseType<typeof seats.$get>['seats'][number]['discordId']>().toEqualTypeOf<string | null>();
  expectTypeOf<InferResponseType<(typeof records.waiting)['$get']>>().toHaveProperty('next');
  expectTypeOf<InferResponseType<(typeof records.approve)['$post']>>().toEqualTypeOf<{ approved: boolean }>();
  expectTypeOf<InferResponseType<(typeof records.hide)['$post']>>().toEqualTypeOf<{ readonly hidden: true } | { readonly refused: 'gone' }>();
  expectTypeOf<Extract<InferResponseType<(typeof records.show)['$post']>, { refused: 'waiting' }>>().toEqualTypeOf<{ readonly refused: 'waiting' }>();
  expectTypeOf<InferResponseType<(typeof records.daily)['$post']>>().toEqualTypeOf<{ readonly since: number | null }>();
  expectTypeOf<Exclude<InferResponseType<(typeof runners.records)['$get']>, { refused: unknown }>['totals']>().toEqualTypeOf<{ readonly shown: number; readonly hidden: number; readonly dropped: number }>();
  expectTypeOf<InferResponseType<(typeof runners.hidden)['$get']>['runners'][number]['nameOutdated']>().toEqualTypeOf<boolean | null>();
  expectTypeOf<InferResponseType<(typeof runners.hide)['$post']>>().toEqualTypeOf<{ readonly hidden: number } | { readonly refused: 'gone' }>();
  expectTypeOf<Extract<InferResponseType<(typeof runners.name)['$post']>, { refused: unknown }>['refused']>().toEqualTypeOf<'gone' | 'changed'>();
  expectTypeOf<Extract<InferResponseType<(typeof records.fix)['$post']>, { fixed: unknown }>>().toEqualTypeOf<{ readonly fixed: { readonly revision: number } }>();
});
