import { REFUSALS } from '@eliterundb/api-contract';
import { type CatalogEntry, type CatalogFacts, catalogOf } from '@eliterundb/domain';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import { createExecutionContext } from 'cloudflare:test';
import { env as workerEnv } from 'cloudflare:workers';
import { hc, type InferResponseType } from 'hono/client';
import { afterEach, beforeAll, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import type { CatalogReview } from './admin/catalog.ts';
import type { Api, Bindings } from './api.ts';
import type { ApprovedCatalog } from './catalog/entries.ts';
import { fakeData, fakeSource, NEW_CHARACTER, NEW_SET } from './catalog/fake-source.ts';
import type { CatalogFailure } from './catalog/watch.ts';
import { API_HEADERS } from './headers.ts';
import entrypoint from './index.ts';
import { checkedLogin, FAKE_PASSKEYS } from './login/fake-admin.ts';
import { SESSION_COOKIE, startSession } from './login/session.ts';
import { shared, type SharedDb } from './shared/db.ts';

// ゲームの中のものの表の道（GET /api/catalog。DK-0099）と、管理者が確かめる道（/api/admin/catalog の下。DK-0101）を、Worker の入口（index.ts）から呼ぶ。
// 管理者でない人・ほかの出どころからの要求が、断られることは、api-admin.test.ts（管理の道の全部を回す）。操作の細かい所は、admin/catalog.test.ts。
// 共有のデータと、取得元を見に行く入れ物は、試験の実行環境の本物。取得元（fetch）と、パスキーの確かめは、作り物。

const db: SharedDb = workerEnv.DB;
const EPOCH = '2026-01-01';
const ADMIN_ID = '500000000000000001';
const HERE = 'http://localhost';
const OWN = { origin: HERE, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
const CATALOG = '/api/catalog';
const REVIEW = '/api/admin/catalog';
const tokens = { admin: '', member: '', pending: '' };

const envOf = (rest: Bindings = {}): Bindings => ({ DB: workerEnv.DB, CATALOG: workerEnv.CATALOG, SESSION_EPOCH: EPOCH, ADMIN_DISCORD_ID: ADMIN_ID, ADMIN_PASSKEYS: FAKE_PASSKEYS, ...rest });
const call = (path: string, token: string | null, init: { method?: string; headers?: Record<string, string>; body?: string } = {}, env = envOf()) =>
  entrypoint.fetch(new Request(`${HERE}${path}`, { ...init, headers: { ...init.headers, ...(token === null ? {} : { cookie: `${SESSION_COOKIE}=${token}` }) } }) as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
const post = (path: string, body?: unknown, env = envOf()) => call(path, tokens.admin, { method: 'POST', headers: OWN, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, env);
async function okOf<T>(res: Response): Promise<T> {
  expect(res.status).toBe(200);
  return (await res.json()) as T;
}
async function expectRefused(res: Response, code: keyof typeof REFUSALS, name = '') {
  expect(res.status, name).toBe(REFUSALS[code]);
  expect(await res.text(), name).toBe(`{"error":"${code}"}`);
}
const read = async () => okOf<ApprovedCatalog>(await call(CATALOG, tokens.member));
const review = async () => okOf<CatalogReview>(await call(REVIEW, tokens.admin));
/** 取得元を、作り物に差し替える（入れ物も、同じ所で動くので、差し替わる）。 */
function publish(...more: readonly CatalogFacts[]) {
  const source = fakeSource(fakeData(...more));
  vi.stubGlobal('fetch', source.get);
  return source;
}

beforeAll(async () => {
  await shared.check({ DB: db });
});
beforeEach(async () => {
  for (const table of ['accounts', 'admin_log', 'catalog_entries', 'catalog_state']) await db.prepare(`DELETE FROM ${table}`).run();
  const now = Date.now();
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-admin', ?1, 1, NULL), ('acc-member', 'd-member', 1, 1), ('acc-pending', 'd-pending', 1, NULL)`).bind(ADMIN_ID).run();
  tokens.admin = (await checkedLogin(db, { account: 'acc-admin', discordId: ADMIN_ID, epoch: EPOCH, now })).token;
  tokens.member = await startSession(db, 'acc-member', EPOCH, now);
  tokens.pending = await startSession(db, 'acc-pending', EPOCH, now);
  vi.stubGlobal('fetch', () => Promise.reject(new Error('no request expected')));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('表の道（GET /api/catalog）', () => {
  test('入室した人に、承認した分と、版を答える。外へは、何も送らない。決まったヘッダーが付く', async () => {
    const res = await call(CATALOG, tokens.member);
    for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), header).toBe(value);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await okOf(res)).toStrictEqual({ version: expect.stringMatching(/^[0-9a-f]{16}$/), entries: [] });
  });

  test('ログインしていない人・入室の前の人は、入口で断る', async () => {
    await expectRefused(await call(CATALOG, null), 'signed-out');
    await expectRefused(await call(CATALOG, tokens.pending), 'not-admitted');
  });

  test('止める・あとでよいものを休むあいだは、断る（画面は、覚えている表で動く）。ほかの機能を止めていれば、答える', async () => {
    for (const [HALT, code] of [['catalog', 'feature-stopped'], ['site', 'maintenance'], ['later', 'feature-resting']] as const) await expectRefused(await call(CATALOG, tokens.member, {}, envOf({ HALT })), code, HALT);
    expect((await call(CATALOG, tokens.member, {}, envOf({ HALT: 'sync,admin' }))).status).toBe(200);
  });

  test('窓口の型は、表の行の型', () => {
    const client = hc<Api>(HERE);
    expectTypeOf<InferResponseType<typeof client.api.catalog.$get, 200>['version']>().toEqualTypeOf<string>();
    expectTypeOf<InferResponseType<typeof client.api.catalog.$get, 200>['entries'][number]['key']>().toBeString();
  });
});

test('取る → 待つ → 承認 → 画面に届く → 外す、を、道から通す', async () => {
  const before = await read();
  const source = publish(NEW_CHARACTER, NEW_SET);
  expect(await okOf(await post(`${REVIEW}/check`))).toStrictEqual({ failure: null });
  expect(source.asked).toHaveLength(4);
  // 見つけただけでは、画面に届くものは、変わらない。
  expect(await read()).toStrictEqual(before);
  const { waiting, waitingTotal, declinedTotal, source: state } = await review();
  expect([waiting.map(({ found, current }) => [found, current]), waitingTotal, declinedTotal]).toStrictEqual([[[NEW_SET, null], [NEW_CHARACTER, null]], 2, 0]);
  expect(state).toMatchObject({ late: false, failure: null, missing: [], unreadable: [] });

  const [set, character] = waiting.map(({ found: { kind, key }, foundAt }) => ({ kind, key, foundAt }));
  // 見たときと違う時刻では、承認できない。
  expect(await okOf(await post(`${REVIEW}/approve`, { ...character, foundAt: (character?.foundAt ?? 0) + 1, cost: 'limited5' }))).toStrictEqual({ approved: false });
  expect(await okOf(await post(`${REVIEW}/approve`, { ...character, cost: 'limited5' }))).toStrictEqual({ approved: true });
  expect(await okOf(await post(`${REVIEW}/approve`, { ...character, cost: 'limited5' }))).toStrictEqual({ approved: false });
  expect(await okOf(await post(`${REVIEW}/decline`, set))).toStrictEqual({ declined: true });

  const after = await read();
  expect(after.entries).toStrictEqual([{ ...NEW_CHARACTER, cost: 'limited5' }]);
  expect(after.version).not.toBe(before.version);
  expect(catalogOf(CATALOG_BASE, after.entries).character(NEW_CHARACTER.key as never)?.name.ja).toBe('試験の人');
  expect(await review()).toMatchObject({ waitingTotal: 0, declinedTotal: 1, approved: [{ ...NEW_CHARACTER, cost: 'limited5' }], approvedTotal: 1 });

  expect(await okOf(await post(`${REVIEW}/cost`, { kind: 'character', key: NEW_CHARACTER.key, cost: 'standard5' }))).toStrictEqual({ changed: true });
  expect((await read()).entries).toStrictEqual([{ ...NEW_CHARACTER, cost: 'standard5' }]);
  expect(await okOf(await post(`${REVIEW}/withdraw`, { kind: 'character', key: NEW_CHARACTER.key }))).toStrictEqual({ withdrawn: true });
  // 外すと、中身も版も、はじめと同じ。確認待ちに戻る。
  expect(await read()).toStrictEqual(before);
  expect(await review()).toMatchObject({ waitingTotal: 1, declinedTotal: 1, approved: [], approvedTotal: 0 });

  const { results } = await db.prepare(`SELECT actor, action, account_id, discord_id, ends_at, subject FROM admin_log ORDER BY id`).all();
  const id = `character:${NEW_CHARACTER.key}`;
  expect(results).toStrictEqual(
    ([['catalog-approve', `${id}:limited5`], ['catalog-decline', `artifactSet:${NEW_SET.key}`], ['catalog-cost', `${id}:standard5`], ['catalog-withdraw', id]] as const).map(([action, subject]) => ({
      actor: 'acc-admin',
      action,
      account_id: null,
      discord_id: null,
      ends_at: null,
      subject,
    })),
  );
});

test('はじめの表のものの、分けを直すと、画面に届く。外すと、はじめの表に戻る', async () => {
  const before = await read();
  const jean = CATALOG_BASE.find((entry) => entry.key === '10000003') as CatalogEntry;
  expect(await okOf(await post(`${REVIEW}/cost`, { kind: 'character', key: jean.key, cost: 'other' }))).toStrictEqual({ changed: true });
  expect((await read()).entries).toStrictEqual([{ ...jean, cost: 'other' }]);
  expect(await okOf(await post(`${REVIEW}/withdraw`, { kind: 'character', key: jean.key }))).toStrictEqual({ withdrawn: true });
  expect(await read()).toStrictEqual(before);
});

describe('管理の道の断り', () => {
  test('形の合わない本文・分けの選び方が合わない本文は、bad-request。何も変わらない', async () => {
    publish(NEW_CHARACTER, NEW_SET);
    await post(`${REVIEW}/check`);
    const { waiting } = await review();
    const [set, character] = waiting.map(({ found: { kind, key }, foundAt }) => ({ kind, key, foundAt }));
    const bad: [string, unknown][] = [
      ['approve', character],
      ['approve', { ...character, cost: null }],
      ['approve', { ...character, cost: 'limited' }],
      ['approve', { ...set, cost: 'limited5' }],
      ['approve', set],
      ['approve', { ...character, kind: 'monster', cost: 'limited5' }],
      ['approve', { ...character, foundAt: 'x', cost: 'limited5' }],
      ['decline', { kind: 'character', key: NEW_CHARACTER.key }],
      ['withdraw', { kind: 'character' }],
      ['withdraw', { kind: 'character', key: 'x'.repeat(65) }],
      ['cost', { kind: 'character', key: '10000003', cost: null }],
      ['cost', { kind: 'artifactSet', key: '15001', cost: 'limited5' }],
    ];
    for (const [path, body] of bad) await expectRefused(await post(`${REVIEW}/${path}`, body), 'bad-request', `${path} ${JSON.stringify(body)}`);
    expect((await review()).waiting).toStrictEqual(waiting);
    expect((await read()).entries).toStrictEqual([]);
    expect((await db.prepare(`SELECT count(*) AS n FROM admin_log`).first<{ n: number }>())?.n).toBe(0);
  });

  test('表の道を止めているあいだも、管理者は、見て、直せる（サイトを止めているあいだも）', async () => {
    publish(NEW_SET);
    for (const HALT of ['catalog', 'site']) {
      const env = envOf({ HALT });
      expect(await okOf(await post(`${REVIEW}/check`, undefined, env))).toStrictEqual({ failure: null });
      expect((await okOf<CatalogReview>(await call(REVIEW, tokens.admin, {}, env))).waitingTotal).toBe(1);
    }
  });

  test('取得元が落ちていれば、訳を答える。入れ物が無ければ、failed', async () => {
    const down: CatalogFailure = 'unreachable';
    vi.stubGlobal('fetch', () => Promise.reject(new Error('down')));
    expect(await okOf(await post(`${REVIEW}/check`))).toStrictEqual({ failure: down });
    expect((await review()).source).toMatchObject({ checkedAt: null, late: true, failure: down, failedAt: expect.any(Number) });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { CATALOG: _watch, ...unbound } = envOf();
    await expectRefused(await post(`${REVIEW}/check`, undefined, unbound), 'failed');
  });
});
