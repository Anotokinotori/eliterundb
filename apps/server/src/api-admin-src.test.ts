import { readReply } from '@eliterundb/api-contract';
import { NAME_LIMITS, runnerNameSchema } from '@eliterundb/domain';
import { createExecutionContext } from 'cloudflare:test';
import { env as workerEnv } from 'cloudflare:workers';
import { hc, type InferResponseType } from 'hono/client';
import { afterEach, beforeAll, beforeEach, expect, expectTypeOf, test, vi } from 'vitest';
import type { Api, Bindings } from './api.ts';
import { API_HEADERS } from './headers.ts';
import entrypoint from './index.ts';
import { checkedLogin, FAKE_PASSKEYS } from './login/fake-admin.ts';
import { SESSION_COOKIE, startSession } from './login/session.ts';
import { RECORD_ID_BODY_BYTES } from './records/bodies.ts';
import { EPOCH, everything, forgetRecords, runnerPerson } from './records/fake-records.ts';
import { fakeSrc, runLike } from './records/fake-src.ts';
import type { RecordDetail } from './records/shown.ts';
import type { Linked, Parted, SrcRunners, Unlinkable, Unparted } from './records/src-link.ts';
import type { LookedAtRun, Looked, SrcPlaced, Taken } from './records/src-place.ts';
import { SRC_PAGE, SRC_RUNS_URL, type SrcFailure } from './records/src-read.ts';
import { forgetCuts } from './recovery/fake-cuts.ts';
import { migrate, type SharedDb } from './shared/db.ts';

// speedrun.com の走りを見て、載せる管理者の道（DK-0163）と、走者を、アカウントに結び付ける・外す道（DK-0166）を、Worker の入口（index.ts）から呼ぶ。
// 操作ごとの中身は、records/src-place.test.ts・records/src-link.test.ts。
// ここで見るのは、だれが通るか・本文の形と大きさ・答えの形・読みに行く先。

const db: SharedDb = workerEnv.DB;
const HERE = 'http://localhost';
const OWN = { origin: HERE, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
const ADMIN_ID = '800000000000000009';
const HOUR = 60 * 60 * 1000;

const bindings = (rest: Bindings = {}): Bindings => ({ DB: db, CUTS: workerEnv.CUTS, SESSION_EPOCH: EPOCH, ADMIN_DISCORD_ID: ADMIN_ID, ADMIN_PASSKEYS: FAKE_PASSKEYS, ...rest });
const call = (path: string, init: RequestInit, env: Bindings) => entrypoint.fetch(new Request(`${HERE}/api${path}`, init) as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
const cookieOf = (token: string | null): Record<string, string> => (token === null ? {} : { cookie: `${SESSION_COOKIE}=${token}` });
const post = (path: string, token: string | null, body?: unknown, env = bindings()) => call(`/admin/src${path}`, { method: 'POST', headers: { ...OWN, ...cookieOf(token) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, env);
const json = async (res: Response): Promise<unknown> => {
  expect(res.status).toBe(200);
  for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), header).toBe(value);
  return res.json();
};
const codeOf = async (res: Response) => {
  const reply = await readReply(res);
  return reply.type === 'refused' ? reply.code : reply.type;
};

const RUNS = [1, 2, 3].map((n) => runLike(n, Math.floor(Date.now() / 1000) * 1000 - 5 * HOUR + n * 1000));
const [ONE, TWO] = [RUNS[0]?.id ?? '', RUNS[1]?.id ?? ''];
let site: ReturnType<typeof fakeSrc>;
let admin = '';
let runner = '';

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  await forgetCuts();
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-admin', ?, 1, 1)`).bind(ADMIN_ID).run();
  admin = (await checkedLogin(db, { account: 'acc-admin', discordId: ADMIN_ID, epoch: EPOCH, now: Date.now() })).token;
  await runnerPerson(db, 'acc-1', 'discord-1', 'Aki');
  runner = await startSession(db, 'acc-1', EPOCH, Date.now());
  site = fakeSrc([...RUNS]);
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => site.get(typeof input === 'string' ? input : '', init as never));
});
afterEach(() => {
  vi.restoreAllMocks();
});

test('通しで：続きを見る → 選んだものを載せる → 見送ったものを、番号を指して載せる。だれにでも見える', async () => {
  const looked = (await json(await post('/next', admin))) as Looked;
  expect([looked.runs.map((run) => run.id), looked.seenUntil, looked.more]).toStrictEqual([RUNS.map((run) => run.id), null, false]);
  const taken = (await json(await post('/take', admin, { stamp: looked.stamp, place: [ONE] }))) as Taken;
  expect(taken).toStrictEqual({ placed: [{ id: ONE, record: expect.any(String) }], left: [] });
  expect(await json(await post('/next', admin))).toMatchObject({ runs: [] });
  const one = (await json(await post('/look', admin, { id: TWO }))) as LookedAtRun;
  const { placed } = (await json(await post('/place', admin, { id: TWO, stamp: one.stamp, confirmed: true }))) as { placed: SrcPlaced };
  const shown = (await json(await call(`/records/shown/one?id=${placed.record}`, { headers: cookieOf(runner) }, bindings()))) as RecordDetail;
  expect(shown).toMatchObject({ id: placed.record, source: { site: 'src', id: TWO } });
  // 行き先は、いつも、speedrun.com の決まった口。
  expect(site.asked.length).toBe(5);
  for (const { url } of site.asked) expect(url.startsWith(`${SRC_RUNS_URL}?`) || url.startsWith(`${SRC_RUNS_URL}/`), url).toBe(true);
});

/** 走者の一覧。`query` は、`?` のあと。 */
const runners = (query = '', token: string | null = admin, env = bindings()) => call(`/admin/src/runners${query}`, { headers: { ...OWN, ...cookieOf(token) } }, env);
/** 走りを1つ載せて、その走者の番号を返す。 */
async function placed(): Promise<string> {
  const { stamp } = (await json(await post('/next', admin))) as Looked;
  await json(await post('/take', admin, { stamp, place: [ONE] }));
  return ((await json(await runners())) as SrcRunners).runners[0]?.runner.id ?? '';
}

test('通しで：走者の一覧 → 結び付ける → その人の一覧に入る → 外す', async () => {
  const id = await placed();
  expect(await json(await runners())).toMatchObject({ runners: [{ runner: { id }, records: 1, latest: { site: 'src', id: ONE }, linked: null, linkedBefore: null }], next: null, cutsRead: true });
  expect(await json(await post('/runners/link', admin, { id, to: { accountId: 'acc-1' }, name: null, confirmed: true }))).toMatchObject({ linked: { accountId: 'acc-1', records: 1, seat: false } });
  expect(await json(await runners('?account=acc-1'))).toMatchObject({ runners: [{ linked: { accountId: 'acc-1' } }] });
  expect(await json(await runners(`?after=${id}`))).toMatchObject({ runners: [] });
  const own = (await json(await call('/records/own', { headers: cookieOf(runner) }, bindings()))) as { records: { source: unknown }[]; notices: { what: string }[] };
  expect([own.records.map(({ source }) => source), own.notices[0]?.what]).toMatchObject([[{ site: 'src', id: ONE }], 'linked']);
  expect(await json(await post('/runners/part', admin, { id, accountId: 'acc-1' }))).toMatchObject({ parted: { records: 1, returned: [], altered: [], requests: 0, withdrawing: false } });
  expect(await json(await post('/runners/part', admin, { id, accountId: 'acc-1' }))).toStrictEqual({ refused: 'not-linked' });
  expect(await json(await post('/runners/link', admin, { id, to: { accountId: 'acc-none' }, name: null, confirmed: true }))).toStrictEqual({ refused: 'no-account' });
  expect(await json(await post('/runners/link', admin, { id, to: { discordId: '800000000000000001' }, name: { ja: 'アキ', romaji: 'Aki' }, confirmed: true }))).toStrictEqual({ refused: 'not-invited' });
});

test('走者の道も、管理者だけ・形の合わない本文と問い合わせは断る・機能を止めれば使えない・サイトを止めているあいだは使える。何も変わらない', async () => {
  const id = await placed();
  const good: readonly (readonly [string, unknown])[] = [['/runners/link', { id, to: { accountId: 'acc-1' }, name: null, confirmed: true }], ['/runners/part', { id, accountId: 'acc-1' }]];
  const before = await everything(db);
  for (const [token, code] of [[null, 'signed-out'], [runner, 'not-admin']] as const) {
    for (const [path, body] of good) expect(await codeOf(await post(path, token, body)), path).toBe(code);
    expect(await codeOf(await runners('', token))).toBe(code);
  }
  const bad: readonly (readonly [string, unknown])[] = [
    ...[{ confirmed: false }, { confirmed: undefined }, { name: undefined }, { name: { ja: '', romaji: '' } }, { id: 'x' }, { to: undefined }, { to: {} }, { to: { accountId: '' } }, { to: { accountId: 'x'.repeat(65) } }, { to: { discordId: '12' } }, { to: { discordId: 'discord-1' } }, { to: { accountId: 'acc-1', discordId: '800000000000000001' } }, { more: 1 }].map((more) => ['/runners/link', { ...(good[0]?.[1] as object), ...more }] as const),
    ...[{ id: 'x' }, { accountId: undefined }, { accountId: '' }, { more: 1 }].map((more) => ['/runners/part', { ...(good[1]?.[1] as object), ...more }] as const),
  ];
  for (const [path, body] of bad) expect(await codeOf(await post(path, admin, body)), `${path} ${JSON.stringify(body)}`).toBe('bad-request');
  for (const query of ['?after=x', '?account=', `?account=${'x'.repeat(65)}`, '?more=1']) expect(await codeOf(await runners(query)), query).toBe('bad-request');
  for (const [path] of good) expect(await codeOf(await post(path, admin, { pad: 'x'.repeat(RECORD_ID_BODY_BYTES) })), path).toBe('too-large');
  for (const [path, body] of good) expect(await codeOf(await post(path, admin, body, bindings({ HALT: 'admin' }))), path).toBe('feature-stopped');
  expect(await codeOf(await runners('', admin, bindings({ HALT: 'admin' })))).toBe('feature-stopped');
  expect(await everything(db)).toBe(before);
  const halted = bindings({ HALT: 'site' });
  expect(await json(await post('/runners/link', admin, good[0]?.[1], halted))).toHaveProperty('linked');
  expect(await json(await runners('', admin, halted))).toMatchObject({ runners: [{ linked: { accountId: 'acc-1' } }] });
  // 名前が、いちばん長い本文も、大きさの上限に入る。
  const long = runnerNameSchema.parse({ ja: 'あ'.repeat(NAME_LIMITS.ja), romaji: 'x'.repeat(NAME_LIMITS.romaji) });
  expect(new TextEncoder().encode(JSON.stringify({ id, to: { discordId: '9'.repeat(20) }, name: long, confirmed: true })).length).toBeLessThan(RECORD_ID_BODY_BYTES);
});

test('答えの形（画面が読む型）', () => {
  const client = hc<Api>(HERE);
  expectTypeOf<InferResponseType<(typeof client.api.admin.src.next)['$post'], 200>>().toExtend<{ failure: SrcFailure } | { stamp: string; seenUntil: number | null; more: boolean }>();
  expectTypeOf<InferResponseType<(typeof client.api.admin.src.take)['$post'], 200>>().toExtend<{ failure: SrcFailure } | { refused: 'changed' } | { placed: readonly { id: string; record: string }[] }>();
  expectTypeOf<InferResponseType<(typeof client.api.admin.src.look)['$post'], 200>>().toExtend<{ failure: SrcFailure } | { refused: 'gone' } | { stamp: string }>();
  expectTypeOf<InferResponseType<(typeof client.api.admin.src.place)['$post'], 200>>().toExtend<{ failure: SrcFailure } | { refused: string } | { placed: { id: string; record: string } }>();
  expectTypeOf<InferResponseType<(typeof client.api.admin.src.runners)['$get'], 200>>().toExtend<SrcRunners>();
  expectTypeOf<InferResponseType<(typeof client.api.admin.src.runners.link)['$post'], 200>>().toExtend<Linked | Unlinkable>();
  expectTypeOf<InferResponseType<(typeof client.api.admin.src.runners.part)['$post'], 200>>().toExtend<Parted | Unparted>();
});

test('管理者でない人・形の合わない本文・大きすぎる本文は、断る（読みに行かず、何も変わらない）', async () => {
  const stamp = 'a'.repeat(32);
  const good: readonly (readonly [string, unknown])[] = [['/next', undefined], ['/take', { stamp, place: [ONE] }], ['/look', { id: ONE }], ['/place', { id: ONE, stamp, confirmed: true }]];
  const before = await everything(db);
  for (const [token, code] of [[null, 'signed-out'], [runner, 'not-admin']] as const) for (const [path, body] of good) expect(await codeOf(await post(path, token, body)), path).toBe(code);
  const bad: readonly (readonly [string, unknown])[] = [
    ['/take', { place: [ONE] }],
    ['/take', { stamp: 'x', place: [ONE] }],
    ['/take', { stamp, place: ['../x'] }],
    ['/take', { stamp, place: Array.from({ length: SRC_PAGE + 1 }, () => ONE) }],
    ['/take', { stamp, place: [ONE], runs: [] }],
    ['/look', { id: `${ONE}?x` }],
    ['/look', { id: 'https://example.com' }],
    ['/place', { id: ONE, stamp }],
    ['/place', { id: ONE, stamp, confirmed: false }],
  ];
  for (const [path, body] of bad) expect(await codeOf(await post(path, admin, body)), `${path} ${JSON.stringify(body).slice(0, 60)}`).toBe('bad-request');
  for (const [path, body] of good) if (body !== undefined) expect(await codeOf(await post(path, admin, { pad: 'x'.repeat(RECORD_ID_BODY_BYTES) })), path).toBe('too-large');
  for (const [path, body] of good) expect(await codeOf(await post(path, admin, body, bindings({ HALT: 'admin' }))), path).toBe('feature-stopped');
  expect(site.asked).toStrictEqual([]);
  expect(await everything(db)).toBe(before);
  // 上限いっぱいに選んだ本文は、大きさの上限に入る。
  expect(await json(await post('/take', admin, { stamp, place: Array.from({ length: SRC_PAGE }, (_, i) => runLike(i, 0).id) }))).toStrictEqual({ refused: 'changed' });
});

test('サイトを止めているあいだも、使える。もとの場所が読めないことは、答えに訳が入る。切ったものの記録が読めなければ、500', async () => {
  const halted = bindings({ HALT: 'site' });
  expect(await json(await post('/next', admin, undefined, halted))).toMatchObject({ more: false });
  site = fakeSrc([], () => new Response('', { status: 429 }));
  for (const [path, body] of [['/next', undefined], ['/look', { id: ONE }]] as const) expect(await json(await post(path, admin, body))).toStrictEqual({ failure: 'busy' });
  site = fakeSrc([...RUNS]);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const { CUTS: _none, ...without } = bindings();
  expect((await post('/next', admin, undefined, without)).status).toBe(500);
});
