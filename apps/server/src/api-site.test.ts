import { type Notice, NOTICE_LENGTH, readReply, STOP_NAMES } from '@eliterundb/api-contract';
import { createExecutionContext } from 'cloudflare:test';
import { env as workerEnv } from 'cloudflare:workers';
import { hc, type InferResponseType } from 'hono/client';
import { afterEach, beforeAll, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import type { SiteNow } from './admin/site.ts';
import { type Api, api, type Bindings } from './api.ts';
import { entryOf } from './entry.ts';
import { API_HEADERS } from './headers.ts';
import entrypoint from './index.ts';
import { checkedLogin, FAKE_PASSKEYS } from './login/fake-admin.ts';
import { SESSION_COOKIE, startSession } from './login/session.ts';
import { EPOCH, forgetRecords, nameLike, runnerPerson } from './records/fake-records.ts';
import { listCuts } from './recovery/cuts.ts';
import { forgetCuts, snapshot } from './recovery/fake-cuts.ts';
import { migrate, type SharedDb } from './shared/db.ts';

// サイトと機能をボタンで止める・戻す道と、全体への知らせの道（DK-0156・DK-0157）、ログインの今の名前と管理者か（DK-0158）を、Worker の入口（index.ts）
// から呼ぶ。操作ごとの中身は、admin/site.test.ts。止める物の読み方と、入口の順は、stops.test.ts。

const db: SharedDb = workerEnv.DB;
const HERE = 'http://localhost';
const OWN = { origin: HERE, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
const [ADMIN, ONE] = ['800000000000000009', '800000000000000001'];
const [SITE, STOP, RESUME, NOTICE] = ['/admin/site', '/admin/site/stop', '/admin/site/resume', '/admin/site/notice'];
const NO_HALT = { all: false, site: false, later: false, features: [], readable: true };

const bindings = (rest: Bindings = {}): Bindings => ({ DB: db, CUTS: workerEnv.CUTS, USER: workerEnv.USER, CATALOG: workerEnv.CATALOG, SESSION_EPOCH: EPOCH, ADMIN_DISCORD_ID: ADMIN, ADMIN_PASSKEYS: FAKE_PASSKEYS, ...rest });
const call = (path: string, init: RequestInit, env: Bindings) => entrypoint.fetch(new Request(`${HERE}/api${path}`, init) as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
const cookieOf = (token: string | null): Record<string, string> => (token === null ? {} : { cookie: `${SESSION_COOKIE}=${token}` });
const get = (path: string, token: string | null = null, env = bindings()) => call(path, { headers: cookieOf(token) }, env);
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
const health = async (env = bindings()) => (await json(await get('/health', null, env))) as { halt: unknown; stopped: unknown; notices: readonly Notice[] | null };
let [admin, member] = ['', ''];

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  await forgetCuts();
  for (const table of ['site_stops', 'site_notices', 'admin_log']) await db.prepare(`DELETE FROM ${table}`).run();
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-admin', ?, 1, 1)`).bind(ADMIN).run();
  admin = (await checkedLogin(db, { account: 'acc-admin', discordId: ADMIN, epoch: EPOCH, now: Date.now() })).token;
  await runnerPerson(db, 'acc-1', ONE, 'Aki');
  member = await startSession(db, 'acc-1', EPOCH, Date.now());
  // どの道からも、外へ、要求を出さない。
  vi.stubGlobal('fetch', () => Promise.reject(new Error('the tests do not reach the network')));
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  // ほかの試験が、同じ共有のデータを使う。
  await db.prepare(`DELETE FROM site_stops`).run();
});

describe('止める・戻す', () => {
  test('通しで：サイトを止める → 次の要求から断る・管理の道とログインの今は動く・health の stopped に出る（halt には出ない）→ 戻す → 次の要求から答える', async () => {
    expect((await get('/records/own', member)).status).toBe(200);
    const before = Date.now();
    const { stoppedAt } = (await json(await act(STOP, admin, { name: 'site' }))) as { stoppedAt: number };
    expect(Math.abs(stoppedAt - before)).toBeLessThan(60_000);
    expect(await codeOf(await get('/records/own', member))).toBe('maintenance');
    expect(await codeOf(await get('/catalog', member))).toBe('maintenance');
    expect((await get('/session', member)).status).toBe(200);
    expect(await health()).toMatchObject({ halt: NO_HALT, stopped: { all: false, site: true, features: [] } });
    expect(await json(await get(SITE, admin))).toStrictEqual({ halt: NO_HALT, stops: [{ name: 'site', stoppedAt }], notices: [] });
    expect(await listCuts(workerEnv)).toMatchObject([{ kind: 'site-stop', id: 'site', at: stoppedAt, until: null }]);

    expect(await json(await act(RESUME, admin, { name: 'site' }))).toStrictEqual({ resumed: true });
    expect((await get('/records/own', member)).status).toBe(200);
    expect(await health()).toMatchObject({ halt: NO_HALT, stopped: { all: false, site: false, features: [] } });
    expect(await json(await act(RESUME, admin, { name: 'site' }))).toStrictEqual({ resumed: false });
    expect(await listCuts(workerEnv)).toStrictEqual([]);
    expect((await json(await get('/admin/log', admin))) as { entries: unknown[] }).toMatchObject({ entries: [{ action: 'site-resume', subject: 'site', actor: 'acc-admin' }, { action: 'site-stop', subject: 'site', actor: 'acc-admin' }] });
  });

  test('止められる名前の、どれを押しても、API の全部の道のうち、止まるのは、決めた道だけ（サイトなら、open を名乗らない道の全部。機能なら、その機能の、open を名乗らない道）', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const routes = new Map<string, NonNullable<ReturnType<typeof entryOf>>>();
    for (const route of api.routes) {
      const found = entryOf(route.handler);
      if (found !== undefined && !routes.has(`${route.method} ${route.path}`)) routes.set(`${route.method} ${route.path}`, found);
    }
    expect(routes.size).toBeGreaterThan(90);
    for (const name of [null, ...STOP_NAMES]) {
      await db.prepare(`DELETE FROM site_stops`).run();
      if (name !== null) await db.prepare(`INSERT INTO site_stops (name, stopped_at) VALUES (?, 1)`).bind(name).run();
      const halted: string[] = [];
      for (const [key, { feature, open }] of routes) {
        const [method = '', path = ''] = key.split(' ');
        // だれでもない人の要求。止まっていなければ、道か、ログインの確かめが答える（503 には、ならない）。
        const res = await call(path.slice('/api'.length), { method, headers: OWN }, bindings());
        await res.arrayBuffer();
        if (res.status === 503) halted.push(key);
        const expected = open === undefined && (name === 'site' || name === feature);
        expect(res.status === 503, `${String(name)} ${key}`).toBe(expected);
      }
      if (name === null) expect(halted).toStrictEqual([]);
      else expect(halted.length, name).toBeGreaterThan(0);
    }
  });

  test('HALT とボタンは、どちらかが止めていれば、止まる。ボタンで戻しても、HALT の分は、残る。サイトを HALT で止めていても、ボタンは押せる。all では、押せない', async () => {
    const halted = bindings({ HALT: 'records' });
    expect(await json(await act(STOP, admin, { name: 'records' }, halted))).toHaveProperty('stoppedAt');
    expect(await json(await act(RESUME, admin, { name: 'records' }, halted))).toStrictEqual({ resumed: true });
    expect(await codeOf(await act('/records/name', member, {}, halted))).toBe('feature-stopped');
    expect(await json(await get(SITE, admin, halted))).toStrictEqual({ halt: { ...NO_HALT, features: ['records'] }, stops: [], notices: [] });
    await json(await act(STOP, admin, { name: 'map' }, bindings({ HALT: 'site' })));
    expect(await health(bindings({ HALT: 'site records' }))).toMatchObject({ halt: { site: true, features: ['records'] }, stopped: { all: false, site: true, features: ['map', 'records'] } });
    for (const HALT of ['all', 'nope']) expect(await codeOf(await act(STOP, admin, { name: 'site' }, bindings({ HALT })))).toBe('maintenance');
    expect(await codeOf(await act(RESUME, admin, { name: 'map' }, bindings({ HALT: 'admin' })))).toBe('feature-stopped');
  });

  test('だれが通るか・要求の形：断るときは、何も変えない', async () => {
    const before = await snapshot(db);
    for (const [path, body] of [[STOP, { name: 'site' }], [RESUME, { name: 'site' }], [NOTICE, { kind: 'accident', text: 'x' }]] as const) {
      expect(await codeOf(await act(path, null, body)), path).toBe('signed-out');
      expect(await codeOf(await act(path, member, body)), path).toBe('not-admin');
      expect(await codeOf(await act(path, await startSession(db, 'acc-admin', EPOCH, Date.now()), body)), path).toBe('passkey-needed');
      expect(await codeOf(await call(path, { method: 'POST', headers: { ...OWN, ...cookieOf(admin), origin: 'https://other.example' }, body: JSON.stringify(body) }, bindings())), path).toBe('cross-origin');
    }
    expect(await codeOf(await get(SITE))).toBe('signed-out');
    expect(await codeOf(await get(SITE, member))).toBe('not-admin');
    // 止められない名前・知らない名前・欄の過不足。
    for (const body of [{}, { name: '' }, { name: 'nope' }, { name: 'all' }, { name: 'later' }, { name: 'off' }, { name: 'admin' }, { name: 'login' }, { name: 'session' }, { name: 'health' }, { name: 'SITE' }, { name: ['site'] }, { name: 'site', at: 1 }, { feature: 'sync' }, []]) {
      expect(await codeOf(await act(STOP, admin, body)), JSON.stringify(body)).toBe('bad-request');
    }
    for (const body of [{}, { name: '' }, { name: 'x'.repeat(65) }, { name: 5 }, { name: 'site', more: 1 }]) expect(await codeOf(await act(RESUME, admin, body)), JSON.stringify(body)).toBe('bad-request');
    const { results } = await db.prepare(`SELECT (SELECT COUNT(*) FROM site_stops) AS stops, (SELECT COUNT(*) FROM site_notices) AS notices, (SELECT COUNT(*) FROM admin_log) AS log`).all();
    expect(results).toStrictEqual([{ stops: 0, notices: 0, log: 0 }]);
    expect((await snapshot(db)).filter(([name]) => name !== 'sessions')).toStrictEqual(before.filter(([name]) => name !== 'sessions'));
  });
});

describe('全体への知らせ', () => {
  test('出すと、だれにでも、health で見える（サイトを止めていても）。替える・消す', async () => {
    const at = expect.any(Number) as number;
    expect(await json(await act(NOTICE, admin, { kind: 'closing', text: '3月末で、終わります。' }))).toStrictEqual({ notices: [{ kind: 'closing', text: '3月末で、終わります。', at }] });
    expect(await json(await act(NOTICE, admin, { kind: 'accident', text: 'The sync is slow.' }))).toStrictEqual({ notices: [{ kind: 'accident', text: 'The sync is slow.', at }, { kind: 'closing', text: '3月末で、終わります。', at }] });
    for (const env of [bindings(), bindings({ HALT: 'site' }), bindings({ HALT: 'all' })]) expect((await health(env)).notices).toStrictEqual([{ kind: 'accident', text: 'The sync is slow.', at }, { kind: 'closing', text: '3月末で、終わります。', at }]);
    expect(await json(await get(SITE, admin))).toMatchObject({ notices: [{ kind: 'accident' }, { kind: 'closing' }] });
    expect(await json(await act(NOTICE, admin, { kind: 'accident', text: null }))).toStrictEqual({ notices: [{ kind: 'closing', text: '3月末で、終わります。', at }] });
    expect((await health()).notices).toHaveLength(1);
    // 操作の履歴に出るのは、種類だけ。
    const log = JSON.stringify(await json(await get('/admin/log', admin)));
    expect(log).toContain('notice-set');
    expect(log).not.toMatch(/slow|終わり/);
  });

  test('文の形：1行の、見える字が、200 字（符号位置）まで。欄を省いた本文は、受けない（消すときは、null と書く）', async () => {
    expect(NOTICE_LENGTH).toBe(200);
    for (const text of ['a', '🚀'.repeat(200), 'あ'.repeat(200), '<b>x</b> https://example.com']) expect(await json(await act(NOTICE, admin, { kind: 'accident', text })), text.slice(0, 9)).toMatchObject({ notices: [{ text }] });
    const kept = (await health()).notices;
    for (const text of ['', ' ', ' a', 'a ', 'a\nb', 'a\tb', 'a\u0000b', '\u200b', 'a\u202eb', 'あ'.repeat(201), 5, ['a'], undefined]) expect(await codeOf(await act(NOTICE, admin, { kind: 'accident', text })), JSON.stringify(text)?.slice(0, 12)).toBe('bad-request');
    for (const body of [{ text: 'a' }, { kind: 'other', text: 'a' }, { kind: 'accident', text: 'a', at: 1 }]) expect(await codeOf(await act(NOTICE, admin, body)), JSON.stringify(body)).toBe('bad-request');
    expect((await health()).notices).toStrictEqual(kept);
  });
});

describe('ログインの今（GET /api/session）の、名前と、管理者か', () => {
  test('名前は、決めていれば、その走者の名前。管理者かは、設定の番号の人だけ（パスキーの確かめの前でも・設定が無ければ、だれも）。止めている間も、同じ', async () => {
    const plain = await startSession(db, 'acc-admin', EPOCH, Date.now());
    const seen = async (token: string, env = bindings()) => {
      const { name, admin: is } = (await json(await get('/session', token, env))) as { name: unknown; admin: unknown };
      return [name, is];
    };
    for (const env of [bindings(), bindings({ HALT: 'site' })]) {
      expect(await seen(member, env)).toStrictEqual([nameLike('Aki'), false]);
      for (const token of [admin, plain]) expect(await seen(token, env)).toStrictEqual([null, true]);
    }
    for (const ADMIN_DISCORD_ID of [undefined, '', 'nope', ONE.slice(1)]) expect(await seen(admin, bindings({ ADMIN_DISCORD_ID } as Bindings)), String(ADMIN_DISCORD_ID)).toStrictEqual([null, false]);
    expect(await seen(member, bindings({ ADMIN_DISCORD_ID: ONE }))).toStrictEqual([nameLike('Aki'), true]);
    // Discord の番号は、答えに出ない。
    expect(await (await get('/session', admin)).text()).not.toContain(ADMIN);
  });
});

test('画面が使う、答えの型', () => {
  const client = hc<Api>(HERE);
  expectTypeOf<InferResponseType<typeof client.api.admin.site.$get>>().toEqualTypeOf<SiteNow>();
  expectTypeOf<InferResponseType<typeof client.api.admin.site.stop.$post>>().toEqualTypeOf<{ readonly stoppedAt: number }>();
  expectTypeOf<InferResponseType<typeof client.api.admin.site.resume.$post>>().toEqualTypeOf<{ readonly resumed: boolean }>();
  expectTypeOf<InferResponseType<typeof client.api.health.$get>['notices']>().toEqualTypeOf<readonly Notice[] | null>();
});
