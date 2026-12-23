import { REFUSALS } from '@eliterundb/api-contract';
import { approvedKindsSchema } from '@eliterundb/domain';
import { ENEMY_PROPOSALS } from '@eliterundb/domain/enemyProposals';
import { createExecutionContext } from 'cloudflare:test';
import { env as workerEnv } from 'cloudflare:workers';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { EnemyKindReview } from './admin/enemyKinds.ts';
import type { Bindings } from './api.ts';
import entrypoint from './index.ts';
import { checkedLogin, FAKE_PASSKEYS } from './login/fake-admin.ts';
import { SESSION_COOKIE } from './login/session.ts';
import { shared, type SharedDb } from './shared/db.ts';

// 地図の敵の種類の、追加の分類の道（GET /api/map/kinds・/api/admin/map/kinds。DK-0112・DK-0116）を、Worker の入口から呼ぶ。
// 決め方の中身は、admin/enemyKinds.test.ts。管理者でない人・ほかの出どころからの要求が、断られることは、api-admin.test.ts。

const db: SharedDb = workerEnv.DB;
const EPOCH = '2026-01-01';
const ADMIN_ID = '500000000000000001';
const HERE = 'http://localhost';
const REVIEW = '/api/admin/map/kinds';
let admin = '';

const envOf = (rest: Bindings = {}): Bindings => ({ DB: workerEnv.DB, SESSION_EPOCH: EPOCH, ADMIN_DISCORD_ID: ADMIN_ID, ADMIN_PASSKEYS: FAKE_PASSKEYS, ...rest });
const call = (path: string, { token = null, env = envOf(), body }: { token?: string | null; env?: Bindings; body?: unknown } = {}) =>
  entrypoint.fetch(
    new Request(`${HERE}${path}`, {
      headers: { ...(token === null ? {} : { cookie: `${SESSION_COOKIE}=${token}` }), ...(body === undefined ? {} : { origin: HERE, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    }) as Parameters<typeof entrypoint.fetch>[0],
    env,
    createExecutionContext(),
  );
const kinds = async (env?: Bindings) => (await call('/api/map/kinds', env === undefined ? {} : { env })).json();
const review = async () => (await (await call(REVIEW, { token: admin })).json()) as EnemyKindReview;
async function expectRefused(res: Response, code: keyof typeof REFUSALS, name = '') {
  expect(res.status, name).toBe(REFUSALS[code]);
  expect(await res.text(), name).toBe(`{"error":"${code}"}`);
}

beforeAll(async () => {
  await shared.check({ DB: db });
});
beforeEach(async () => {
  for (const table of ['accounts', 'admin_log', 'enemy_kind_sets']) await db.prepare(`DELETE FROM ${table}`).run();
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-admin', ?1, 1, NULL)`).bind(ADMIN_ID).run();
  admin = (await checkedLogin(db, { account: 'acc-admin', discordId: ADMIN_ID, epoch: EPOCH, now: Date.now() })).token;
});

test('案があっても、管理者が決めるまでは、だれにも、何も答えない。決めた分だけが、だれにでも答えられる', async () => {
  expect(await kinds()).toStrictEqual({ at: null, kinds: {} });
  const seen = await review();
  expect([seen.items.length, seen.waitingTotal, seen.at]).toStrictEqual([ENEMY_PROPOSALS.length, ENEMY_PROPOSALS.length, null]);
  const classes = Object.fromEntries(seen.items.map(({ id, proposed }) => [id, proposed]));
  const begun = Date.now();
  expect(await (await call(REVIEW, { token: admin, body: { stamp: seen.stamp, classes: { ...classes, 493: null } } })).json()).toStrictEqual({ decided: true });
  const answer = approvedKindsSchema.parse(await kinds());
  expect(answer.at).toBeGreaterThanOrEqual(begun);
  expect(answer.kinds).toStrictEqual(Object.fromEntries(ENEMY_PROPOSALS.flatMap(({ id, name, class: said }) => (said === null || id === '493' ? [] : [[id, { name, class: said }]]))));
  // 2度押し。
  expect(await (await call(REVIEW, { token: admin, body: { stamp: seen.stamp, classes } })).json()).toStrictEqual({ decided: false });
  expect(approvedKindsSchema.parse(await kinds())).toStrictEqual(answer);
  expect((await review()).waitingTotal).toBe(0);
  const log = (await (await call('/api/admin/log', { token: admin })).json()) as { entries: { action: string; subject: string }[] };
  expect(log.entries.map(({ action, subject }) => [action, subject])).toStrictEqual([['map-kinds', '1']]);
});

test('合わない本文は、断る：印の形・知らない区分・番号でない名前・足りない種類・大きすぎる', async () => {
  const { stamp, items } = await review();
  const classes = Object.fromEntries(items.map(({ id, proposed }) => [id, proposed]));
  for (const body of [{ classes }, { stamp }, { stamp: 'x', classes }, { stamp, classes: { ...classes, 493: 'giant' } }, { stamp, classes: { ...classes, 493: undefined } }, { stamp, classes: { ...classes, __proto__x: 'elite' } }, { stamp, classes: {} }]) {
    await expectRefused(await call(REVIEW, { token: admin, body }), 'bad-request', JSON.stringify(body).slice(0, 80));
  }
  await expectRefused(await call(REVIEW, { token: admin, body: { stamp, classes, pad: 'x'.repeat(33_000) } }), 'too-large');
  expect(await kinds()).toStrictEqual({ at: null, kinds: {} });
});

describe('止める切り替え', () => {
  test('地図を止めていれば、断る（載せ直す道具が、休む）。画像だけを止めていても、答える', async () => {
    for (const HALT of ['', 'later', 'pictures']) expect((await call('/api/map/kinds', { env: envOf({ HALT }) })).status, HALT).toBe(200);
    for (const [HALT, code] of [['map', 'feature-stopped'], ['all', 'maintenance'], ['site', 'maintenance'], ['nope', 'maintenance']] as const) await expectRefused(await call('/api/map/kinds', { env: envOf({ HALT }) }), code, HALT);
  });

  test('地図を止めていても、サイトを止めていても、管理者は、見て、決められる', async () => {
    for (const HALT of ['map', 'site']) {
      const env = envOf({ HALT });
      const seen = (await (await call(REVIEW, { token: admin, env })).json()) as EnemyKindReview;
      const classes = Object.fromEntries(seen.items.map(({ id, proposed }) => [id, proposed]));
      expect(await (await call(REVIEW, { token: admin, env, body: { stamp: seen.stamp, classes } })).json(), HALT).toStrictEqual({ decided: true });
    }
  });
});
