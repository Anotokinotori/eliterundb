import { API_FEATURES, REFUSALS } from '@eliterundb/api-contract';
import type { CatalogFacts } from '@eliterundb/domain';
import { createExecutionContext } from 'cloudflare:test';
import { env as workerEnv } from 'cloudflare:workers';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { CatalogReview } from './admin/catalog.ts';
import type { Bindings } from './api.ts';
import { fakeData, fakeSource, NEW_CHARACTER, NEW_SET, NEW_WEAPON } from './catalog/fake-source.ts';
import { QUIET, stoppedDb } from './fake-stops.ts';
import { API_HEADERS } from './headers.ts';
import entrypoint from './index.ts';
import { checkedLogin, FAKE_PASSKEYS } from './login/fake-admin.ts';
import { SESSION_COOKIE } from './login/session.ts';
import { shared, type SharedDb } from './shared/db.ts';

// ゲームの中のものの画像の道（GET /api/pictures・/api/pictures/icons・/api/admin/catalog/picture。DK-0104・DK-0105・DK-0106）と、地図の止まりの
// 道（GET /api/pictures の `map`。DK-0115）を、Worker の入口から呼ぶ。敵の種類の分類の道は、api-map-kinds.test.ts。
// 管理者でない人・ほかの出どころからの要求が、断られることは、api-admin.test.ts。共有のデータは本物、取得元（fetch）は作り物。

const db: SharedDb = workerEnv.DB;
const EPOCH = '2026-01-01';
const ADMIN_ID = '500000000000000001';
const HERE = 'http://localhost';
const REVIEW = '/api/admin/catalog';
let admin = '';

const envOf = (rest: Bindings = {}): Bindings => ({ DB: workerEnv.DB, CATALOG: workerEnv.CATALOG, SESSION_EPOCH: EPOCH, ADMIN_DISCORD_ID: ADMIN_ID, ADMIN_PASSKEYS: FAKE_PASSKEYS, ...rest });
const call = (path: string, { token = null, env = envOf(), body }: { token?: string | null; env?: Bindings; body?: unknown } = {}) =>
  entrypoint.fetch(
    new Request(`${HERE}${path}`, {
      headers: { ...(token === null ? {} : { cookie: `${SESSION_COOKIE}=${token}` }), ...(body === undefined ? {} : { origin: HERE, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    }) as Parameters<typeof entrypoint.fetch>[0],
    env,
    createExecutionContext(),
  );
async function expectRefused(res: Response, code: keyof typeof REFUSALS, name = '') {
  expect(res.status, name).toBe(REFUSALS[code]);
  expect(await res.text(), name).toBe(`{"error":"${code}"}`);
}
/** 取得元に、確認待ちのものを並べさせて、その一覧を読む。 */
async function find(...more: readonly CatalogFacts[]) {
  vi.stubGlobal('fetch', fakeSource(fakeData(...more)).get);
  expect((await call(`${REVIEW}/check`, { token: admin, body: {} })).status).toBe(200);
  vi.stubGlobal('fetch', () => Promise.reject(new Error('no request expected')));
  return ((await (await call(REVIEW, { token: admin })).json()) as CatalogReview).waiting;
}
const icons = async () => ((await (await call('/api/pictures/icons')).json()) as { icons: string[] }).icons;

beforeAll(async () => {
  await shared.check({ DB: db });
});
beforeEach(async () => {
  for (const table of ['accounts', 'admin_log', 'catalog_entries', 'catalog_state']) await db.prepare(`DELETE FROM ${table}`).run();
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-admin', ?1, 1, NULL)`).bind(ADMIN_ID).run();
  admin = (await checkedLogin(db, { account: 'acc-admin', discordId: ADMIN_ID, epoch: EPOCH, now: Date.now() })).token;
  vi.stubGlobal('fetch', () => Promise.reject(new Error('no request expected')));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('画像と地図を出してよいか（GET /api/pictures）', () => {
  test('だれにでも、いつでも、200 で答える。止まるのは、自分の名前・all・読めない値だけ（片方を止めても、もう片方は、出る）。HALT で止めても・ボタンで止めても、同じ', async () => {
    const others = API_FEATURES.filter((name) => name !== 'pictures' && name !== 'map');
    expect(others).toHaveLength(API_FEATURES.length - 2);
    const cases: readonly [HALT: string | undefined, on: boolean, map: boolean][] = [
      [undefined, true, true], ['', true, true], ['off', true, true], ['site', true, true], ['later', true, true], ...others.map((name): [string, boolean, boolean] => [name, true, true]),
      ['pictures', false, true], ['Pictures', false, true], ['catalog、pictures', false, true], ['map', true, false], ['ＭＡＰ', true, false], ['later map', true, false], ['site・map', true, false],
      ['pictures,map', false, false], ['map pictures', false, false], ['all', false, false], ['picture', false, false], ['maps', false, false], ['off map', false, false],
    ];
    for (const [HALT, on, map] of cases) {
      const res = await call('/api/pictures', { env: { ...QUIET, ...(HALT === undefined ? {} : { HALT }) } });
      expect(res.status, HALT).toBe(200);
      expect(await res.json(), HALT).toStrictEqual({ on, map });
      // 答えを、途中で覚えさせない（止めたことが、遅れて届かないように）。
      expect(res.headers.get('cache-control'), HALT).toBe('no-store');
      for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), header).toBe(value);
    }
    // ボタンで止めた分（`site` と、`site` として読む知らない名前では、止まらない）。
    const buttons: readonly [HALT: string, names: readonly string[], on: boolean, map: boolean][] = [
      ['', ['pictures'], false, true], ['', ['map'], true, false], ['map', ['pictures'], false, false], ['', ['site'], true, true], ['', ['records', 'later'], true, true], ['', ['nope'], true, true], ['all', ['pictures'], false, false],
    ];
    for (const [HALT, names, on, map] of buttons) {
      const res = await call('/api/pictures', { env: { HALT, DB: stoppedDb(db, { answer: names }).DB } });
      expect([res.status, await res.json()], names.join()).toStrictEqual([200, { on, map }]);
    }
  });

  test('止めている物が分からなければ、落ちたときの断り（出してよいとも、止めたとも、答えない）。HALT だけで両方が決まるときは、答える', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const down = stoppedDb(db, { answer: 'fails' }).DB;
    for (const env of [{}, { DB: down }] as Bindings[]) {
      for (const HALT of [undefined, 'site', 'pictures', 'map']) await expectRefused(await call('/api/pictures', { env: { ...env, ...(HALT === undefined ? {} : { HALT }) } }), 'failed', String(HALT));
      for (const HALT of ['all', 'nope', 'map pictures']) expect(await (await call('/api/pictures', { env: { ...env, HALT } })).json(), HALT).toStrictEqual({ on: false, map: false });
    }
  });
});

describe('承認した分の、絵の名前（GET /api/pictures/icons）', () => {
  test('確認待ち・載せないと決めたもの・外したものの名前は、出ない。承認したものだけが、出る', async () => {
    expect(await icons()).toStrictEqual([]);
    const waiting = await find(NEW_CHARACTER, NEW_WEAPON, NEW_SET);
    expect(waiting).toHaveLength(3);
    expect(await icons()).toStrictEqual([]);
    const at = (kind: string) => {
      const one = waiting.find(({ found }) => found.kind === kind);
      if (one === undefined) throw new Error(kind);
      return { kind, key: one.found.key, foundAt: one.foundAt };
    };
    await call(`${REVIEW}/approve`, { token: admin, body: { ...at('character'), cost: 'limited5' } });
    await call(`${REVIEW}/approve`, { token: admin, body: { ...at('artifactSet'), cost: null } });
    await call(`${REVIEW}/decline`, { token: admin, body: at('weapon') });
    expect((await icons()).toSorted()).toStrictEqual([NEW_CHARACTER.icon, NEW_SET.icon].toSorted());
    await call(`${REVIEW}/withdraw`, { token: admin, body: { kind: 'character', key: NEW_CHARACTER.key } });
    expect(await icons()).toStrictEqual([NEW_SET.icon]);
  });

  test('画像を止めていれば、断る（載せ直す道具が、休む）。サイトを止めているあいだも、断る。ほかの機能・later では、答える', async () => {
    for (const [HALT, code] of [['pictures', 'feature-stopped'], ['all', 'maintenance'], ['site', 'maintenance'], ['nope', 'maintenance']] as const) await expectRefused(await call('/api/pictures/icons', { env: envOf({ HALT }) }), code, HALT);
    for (const HALT of ['', 'later', 'catalog,admin']) expect((await call('/api/pictures/icons', { env: envOf({ HALT }) })).status, HALT).toBe(200);
  });
});

describe('確認待ちのものの絵（GET /api/admin/catalog/picture）', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const png = () => new Response(PNG, { headers: { 'content-type': 'image/png' } });
  const pathOf = ({ kind, key }: { kind: string; key: string }) => `${REVIEW}/picture?kind=${kind}&key=${key}`;
  /** 取得元の答えを決める（住所 → 答え）。返すのは、送られた要求。 */
  function serve(answer: (url: string) => Response | Promise<Response>) {
    const asked: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      asked.push({ url, init });
      return answer(url);
    });
    return asked;
  }

  test('取得元から、その場で取って、PNG で返す。覚えさせず、履歴にも残さない。送るのは、決まった住所と User-Agent だけ', async () => {
    await find(NEW_WEAPON);
    const asked = serve(png);
    const res = await call(pathOf(NEW_WEAPON), { token: admin });
    expect(res.status).toBe(200);
    expect([res.headers.get('content-type'), res.headers.get('cache-control')]).toStrictEqual(['image/png', 'no-store']);
    for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), header).toBe(value);
    expect(new Uint8Array(await res.arrayBuffer())).toStrictEqual(PNG);
    expect(asked.map(({ url }) => url)).toStrictEqual([`https://enka.network/ui/${NEW_WEAPON.icon}.png`]);
    expect(asked[0]?.init).toMatchObject({ headers: { Accept: 'image/png', 'User-Agent': 'game-picture-check/1.0' }, redirect: 'manual' });
    expect((await db.prepare(`SELECT COUNT(*) AS n FROM admin_log`).first<{ n: number }>())?.n).toBe(0);
    // 画像を止めていても、管理者は、確かめられる（配信とは、別の道）。
    expect((await call(pathOf(NEW_WEAPON), { token: admin, env: envOf({ HALT: 'site pictures' }) })).status).toBe(200);
  });

  test('1つめの取得元に無ければ、予備から取る。どちらも、だめなら、not-found（おかしな答え・大きすぎる・よそへ移す答えも、渡さない）', async () => {
    await find(NEW_SET);
    const spare = serve((url) => (url.startsWith('https://enka.network/') ? new Response(null, { status: 404 }) : png()));
    expect((await call(pathOf(NEW_SET), { token: admin })).status).toBe(200);
    expect(spare.map(({ url }) => url)).toStrictEqual([`https://enka.network/ui/${NEW_SET.icon}.png`, `https://gi.yatta.moe/assets/UI/reliquary/${NEW_SET.icon}.png`]);
    const large = new Uint8Array(1_000_001);
    large.set(PNG);
    for (const [name, answer] of Object.entries({
      無い: () => new Response(null, { status: 404 }),
      届かない: () => Promise.reject(new TypeError('Network failure')),
      落ちている: () => new Response(PNG, { status: 500, headers: { 'content-type': 'image/png' } }),
      画像でない: () => new Response('<!doctype html>', { headers: { 'content-type': 'image/png' } }),
      大きすぎる: () => new Response(large),
      よそへ移す: () => new Response(null, { status: 302, headers: { location: 'https://evil.example/' } }),
    })) {
      const asked = serve(answer);
      await expectRefused(await call(pathOf(NEW_SET), { token: admin }), 'not-found', name);
      expect(asked, name).toHaveLength(2);
    }
  });

  test('並んでいないもの・形の違うものは、取得元に聞かずに、断る', async () => {
    await find(NEW_WEAPON);
    const asked = serve(png);
    await expectRefused(await call(pathOf({ kind: 'weapon', key: '11998' }), { token: admin }), 'not-found');
    await expectRefused(await call(pathOf({ kind: 'character', key: NEW_WEAPON.key }), { token: admin }), 'not-found');
    for (const query of ['', '?kind=weapon', '?kind=other&key=11999', '?kind=weapon&key=']) await expectRefused(await call(`${REVIEW}/picture${query}`, { token: admin }), 'bad-request', query);
    expect(asked).toStrictEqual([]);
  });
});
