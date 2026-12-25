import { readReply } from '@eliterundb/api-contract';
import { createExecutionContext } from 'cloudflare:test';
import { env as workerEnv } from 'cloudflare:workers';
import { hc, type InferResponseType } from 'hono/client';
import { afterEach, beforeAll, beforeEach, expect, expectTypeOf, test, vi } from 'vitest';
import type { NotAttached, NotDetached, Renumbered } from './admin/numbers.ts';
import type { Api, Bindings } from './api.ts';
import { API_HEADERS } from './headers.ts';
import entrypoint from './index.ts';
import { arrive } from './login/accounts.ts';
import { checkedLogin, FAKE_PASSKEYS } from './login/fake-admin.ts';
import { SESSION_COOKIE, startSession } from './login/session.ts';
import { EPOCH, forgetRecords, nameLike, runnerPerson } from './records/fake-records.ts';
import { listCuts } from './recovery/cuts.ts';
import { forgetCuts, snapshot } from './recovery/fake-cuts.ts';
import { migrate, type SharedDb } from './shared/db.ts';

// アカウントの Discord の番号を付け替える道（DK-0155）を、Worker の入口（index.ts）から呼ぶ。操作ごとの中身は、admin/numbers.test.ts。

const db: SharedDb = workerEnv.DB;
const HERE = 'http://localhost';
const OWN = { origin: HERE, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
const [ADMIN, ONE, TWO] = ['800000000000000009', '800000000000000001', '800000000000000002'];
const [DETACHED, DETACH, ATTACH] = ['/admin/numbers/detached', '/admin/numbers/detach', '/admin/numbers/attach'];

const bindings = (rest: Bindings = {}): Bindings => ({ DB: db, CUTS: workerEnv.CUTS, SESSION_EPOCH: EPOCH, ADMIN_DISCORD_ID: ADMIN, ADMIN_PASSKEYS: FAKE_PASSKEYS, ...rest });
const call = (path: string, init: RequestInit, env: Bindings) => entrypoint.fetch(new Request(`${HERE}/api${path}`, init) as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
const cookieOf = (token: string | null): Record<string, string> => (token === null ? {} : { cookie: `${SESSION_COOKIE}=${token}` });
const get = (path: string, token: string | null, env = bindings()) => call(path, { headers: cookieOf(token) }, env);
const act = (path: string, token: string | null, body: unknown, env = bindings()) => call(path, { method: 'POST', headers: { ...OWN, ...cookieOf(token) }, body: JSON.stringify(body) }, env);
const json = async (res: Response): Promise<unknown> => {
  expect(res.status).toBe(200);
  for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), header).toBe(value);
  return res.json();
};
const codeOf = async (res: Response) => {
  const reply = await readReply(res);
  return reply.type === 'refused' ? reply.code : reply.type;
};
let [admin, runner] = ['', ''];

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  await forgetCuts();
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-admin', ?, 1, 1)`).bind(ADMIN).run();
  admin = (await checkedLogin(db, { account: 'acc-admin', discordId: ADMIN, epoch: EPOCH, now: Date.now() })).token;
  await runnerPerson(db, 'acc-1', ONE, 'Aki');
  runner = await startSession(db, 'acc-1', EPOCH, Date.now());
});
afterEach(() => {
  vi.restoreAllMocks();
});

test('通しで：外す → 前の人のログインは切れる → 一覧に出る → 付ける → 新しい番号の人が、同じアカウントに入る', async () => {
  expect((await get('/records/own', runner)).status).toBe(200);
  const before = Date.now();
  const { detached } = (await json(await act(DETACH, admin, { accountId: 'acc-1', discordId: ONE }))) as { detached: Renumbered };
  expect(detached).toStrictEqual({ at: expect.any(Number), withdrawing: null });
  expect(Math.abs(detached.at - before)).toBeLessThan(60_000);
  expect(await codeOf(await get('/records/own', runner))).toBe('signed-out');
  expect(await json(await act(DETACH, admin, { accountId: 'acc-1', discordId: ONE }))).toStrictEqual({ refused: 'detached' });
  expect(await json(await get(DETACHED, admin))).toStrictEqual({ detached: [{ accountId: 'acc-1', runner: { id: expect.any(String), name: nameLike('Aki') }, detachedAt: detached.at, withdrawing: null }], total: 1 });
  expect(await json(await act(ATTACH, admin, { accountId: 'acc-1', discordId: ONE }))).toStrictEqual({ refused: 'suspended' });
  expect(await json(await act(ATTACH, admin, { accountId: 'acc-1', discordId: TWO }))).toStrictEqual({ attached: { at: expect.any(Number), withdrawing: null } });
  expect(await arrive(db, 'approval', { discordId: TWO, name: 'x' }, { keyed: false, halted: false }, Date.now())).toStrictEqual({ accountId: 'acc-1' });
  expect((await get('/records/own', await startSession(db, 'acc-1', EPOCH, Date.now(), TWO))).status).toBe(200);
  expect(await json(await get(DETACHED, admin))).toStrictEqual({ detached: [], total: 0 });
  // 管理者のログインは、切れない。自分の番号は、外せない。
  expect(await json(await act(DETACH, admin, { accountId: 'acc-admin', discordId: ADMIN }))).toStrictEqual({ refused: 'admin' });
});

test('だれが通るか・要求の形・管理の機能を止めているあいだ：どれも、何も変えない', async () => {
  const good = { accountId: 'acc-1', discordId: ONE };
  const before = await snapshot(db);
  for (const [token, code] of [[null, 'signed-out'], [runner, 'not-admin']] as const) {
    for (const path of [DETACH, ATTACH]) expect(await codeOf(await act(path, token, good)), path).toBe(code);
    expect(await codeOf(await get(DETACHED, token))).toBe(code);
  }
  for (const path of [DETACH, ATTACH]) {
    for (const body of [{}, { accountId: 'acc-1' }, { discordId: ONE }, { ...good, accountId: '' }, { ...good, discordId: 8e17 }, { ...good, discordId: 'moved:acc-1' }, { ...good, discordId: ` ${ONE}` }, { ...good, discordId: '１'.repeat(18) }]) expect(await codeOf(await act(path, admin, body)), `${path} ${JSON.stringify(body)}`).toBe('bad-request');
    expect(await codeOf(await act(path, admin, { ...good, pad: 'x'.repeat(100_000) }))).toBe('too-large');
    expect(await codeOf(await act(path, admin, good, bindings({ HALT: 'admin' })))).toBe('feature-stopped');
  }
  expect(await snapshot(db)).toStrictEqual(before);
  expect(await listCuts(workerEnv)).toStrictEqual([]);
});

test('サイトを止めているあいだも、使える。切ったものの記録に届かなければ、外すのは、落ちて、何も変えない（付けるのは、使える）', async () => {
  const halted = bindings({ HALT: 'site' });
  const { CUTS: _none, ...without } = halted;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const before = await snapshot(db);
  expect((await act(DETACH, admin, { accountId: 'acc-1', discordId: ONE }, without)).status).toBe(500);
  expect(await snapshot(db)).toStrictEqual(before);
  expect(await json(await act(DETACH, admin, { accountId: 'acc-1', discordId: ONE }, halted))).toHaveProperty('detached');
  expect(await json(await get(DETACHED, admin, without))).toMatchObject({ total: 1 });
  expect(await json(await act(ATTACH, admin, { accountId: 'acc-1', discordId: TWO }, without))).toHaveProperty('attached');
});

test('画面の窓口に見える型：受けたときの答えと、受けなかった訳', () => {
  const { numbers } = hc<Api>(HERE).api.admin;
  expectTypeOf<InferResponseType<(typeof numbers.detach)['$post']>>().toEqualTypeOf<{ readonly detached: Renumbered } | NotDetached>();
  expectTypeOf<InferResponseType<(typeof numbers.attach)['$post']>>().toEqualTypeOf<{ readonly attached: Renumbered } | NotAttached>();
  expectTypeOf<InferResponseType<(typeof numbers.detached)['$get']>['detached'][number]['runner']>().toEqualTypeOf<{ readonly id: string; readonly name: { readonly ja: string; readonly romaji: string } } | null>();
});
