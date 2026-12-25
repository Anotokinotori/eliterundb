import { createExecutionContext } from 'cloudflare:test';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { api, type Bindings } from './api.ts';
import { entry, passedEntry } from './entry.ts';
import { QUIET } from './fake-stops.ts';
import { API_HEADERS } from './headers.ts';
import entrypoint from './index.ts';

// 数える（DK-0066）：入口を通った要求が、だれにも答えられずに、無い道の受け止めへ落ちる形。
// API の振り分け（api.ts）に、試しの道を足して、本物の受け止め（無い道・落ちたとき）と、Worker の入口を、そのまま通す。
// 試験のファイルは、ファイルごとに、別々に読み込まれる（手元で確かめた）ので、足した道は、このファイルの中だけにある
// （ほかのファイルが、先に振り分けを使っていたら、道を足すところで投げて、このファイルが落ちる）。
// 今の API の道（GET /api/health）は、この形ではない。道を足す作業が、この形を作っても、1点のままであることを見る。

/** 書かれた1点。 */
type Point = { indexes: string[]; blobs: string[]; doubles: number[] };

// 道の中で not-found を返す・入口だけの道・終わりの関数が next を呼ぶ・use で入口を置き、合う道が無い。
api
  .basePath('/probe')
  .get('/not-found', entry({ feature: 'health', who: 'anyone' }), (c) => c.notFound())
  .get('/only', entry({ feature: 'health', who: 'anyone' }))
  .get('/next', entry({ feature: 'health', who: 'anyone' }), async (_c, next) => {
    await next();
  })
  .use('/use/*', entry({ feature: 'health', who: 'anyone' }));

const SHAPES = ['/api/probe/not-found', '/api/probe/only', '/api/probe/next', '/api/probe/use/x'] as const;
const OWN = { origin: 'http://localhost', 'sec-fetch-site': 'same-origin' };

afterEach(() => {
  vi.restoreAllMocks();
});

/** 渡す値に、点をためる数える先を足す。 */
function recording(rest: Bindings = {}) {
  const points: Point[] = [];
  const base: Bindings = { ...QUIET, ...rest };
  base.USAGE = {
    writeDataPoint(point) {
      points.push(structuredClone(point));
    },
  };
  return { points, env: base };
}

/** Worker の入口（index.ts）を呼ぶ。要求も返す（入口を通ったかを見る）。 */
async function call(path: string, env: Bindings, init: RequestInit = {}) {
  const request = new Request(`http://localhost${path}`, init);
  const res = await entrypoint.fetch(request as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
  return { request, res };
}

const point = (feature: string, result: string, status: number, waited = 0): Point => ({ indexes: [feature], blobs: [result, String(status)], doubles: [waited] });

describe('入口を通ったあと、無い道の受け止めへ落ちる形', () => {
  test('試しの道が、振り分けに足されている（空振りしていない）', () => {
    const keys = api.routes.map((route) => `${route.method} ${route.path}`);
    for (const key of ['GET /api/probe/not-found', 'GET /api/probe/only', 'GET /api/probe/next', 'ALL /api/probe/use/*']) expect(keys).toContain(key);
  });

  test('4つの形は、どれも、入口の1点（health・refused・404）だけ。答えは、無い道と同じ（404・not-found・決めたヘッダー）', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    const missing = await call('/api/nope', {});
    const expected = [missing.res.status, missing.res.headers.get('content-type'), await missing.res.text()];
    expect(expected).toStrictEqual([404, 'application/json', '{"error":"not-found"}']);
    for (const path of SHAPES) {
      for (const method of ['GET', 'HEAD']) {
        const { points, env } = recording();
        const { request, res } = await call(path, env, { method });
        const name = `${method} ${path}`;
        expect([res.status, res.headers.get('content-type'), await res.text()], name).toStrictEqual(method === 'HEAD' ? [404, 'application/json', ''] : expected);
        for (const [header, value] of Object.entries(API_HEADERS)) expect(res.headers.get(header), `${name} ${header}`).toBe(value);
        expect(passedEntry(request), name).toBe(true);
        expect(points, name).toStrictEqual([point('health', 'refused', 404)]);
      }
    }
  });

  test('振り分け（api.fetch）を直に呼んでも、同じ1点', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    for (const path of SHAPES) {
      const { points, env } = recording();
      const res = await api.fetch(new Request(`http://localhost${path}`), env);
      expect(res.status, path).toBe(404);
      expect(points, path).toStrictEqual([point('health', 'refused', 404)]);
    }
  });

  test('止めていれば halted・503、ほかの出どころなら refused・403 の1点（無い道の受け止めへは、落ちない）', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    const cases: [string, RequestInit, Bindings, Point][] = [
      ['止めた', {}, { HALT: 'all' }, point('health', 'halted', 503)],
      ['止めた（機能）', {}, { HALT: 'health' }, point('health', 'halted', 503)],
      ['ほかの出どころ', { headers: { 'sec-fetch-site': 'cross-site' } }, {}, point('health', 'refused', 403)],
    ];
    for (const path of SHAPES) {
      for (const [name, init, base, expected] of cases) {
        const { points, env } = recording(base);
        const { res } = await call(path, env, init);
        expect(res.status, `${name} ${path}`).toBe(Number(expected.blobs[1]));
        expect(points, `${name} ${path}`).toStrictEqual([expected]);
      }
    }
    // use の入口は、方法を問わない。送り元を言わない POST は、送り元で断る。自分の画面からの POST は、落ちて 404。
    for (const [init, expected] of [
      [{ method: 'POST' }, point('health', 'refused', 403)],
      [{ method: 'POST', headers: OWN }, point('health', 'refused', 404)],
    ] as const) {
      const { points, env } = recording();
      const { res } = await call('/api/probe/use/x', env, init);
      expect(res.status).toBe(Number(expected.blobs[1]));
      expect(points).toStrictEqual([expected]);
    }
  });

  test('入口を通っていない、試しの道の近くの無い道は、今までどおり、_none・refused・404 の1点', async () => {
    for (const [method, path] of [
      ['GET', '/api/probe'],
      ['GET', '/api/probe/nope'],
      ['POST', '/api/probe/only'],
      ['GET', '/api/probe/only/extra'],
    ] as const) {
      const { points, env } = recording();
      const { request, res } = await call(path, env, { method, headers: OWN });
      const name = `${method} ${path}`;
      expect(res.status, name).toBe(404);
      expect(passedEntry(request), name).toBe(false);
      expect(points, name).toStrictEqual([point('_none', 'refused', 404)]);
    }
  });
});
