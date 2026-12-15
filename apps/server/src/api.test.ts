import { exports } from 'cloudflare:workers';
import { expect, test } from 'vitest';
import { api } from './api.ts';
import { API_HEADERS, withApiHeaders } from './headers.ts';

// Worker の入口（wrangler.jsonc の main）を、Workers の実行環境の中で呼ぶ。
const worker = exports.default;

test('動いていることが分かる口は、決まった値を JSON で返す', async () => {
  const res = await worker.fetch('http://localhost/api/health');
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toMatch(/^application\/json/);
  // 手元と試験では、載せた版の番号は渡されない。
  expect(await res.json()).toEqual({ status: 'ok', commit: null });
});

test('載せた版の番号は、渡された 40桁の番号のときだけ返す', async () => {
  const sha = '0123456789abcdef0123456789abcdef01234567';
  const ask = async (env: { COMMIT?: string }) => (await api.fetch(new Request('http://localhost/api/health'), env)).json();
  expect(await ask({ COMMIT: sha })).toEqual({ status: 'ok', commit: sha });
  for (const bad of ['', 'main', sha.slice(1), `${sha}0`, sha.toUpperCase(), '<script>']) {
    expect(await ask({ COMMIT: bad }), bad).toEqual({ status: 'ok', commit: null });
  }
  expect(await ask({})).toEqual({ status: 'ok', commit: null });
});

test('API の下の無い道は、Worker が 404 を返す（画面の HTML を返さない）', async () => {
  for (const path of ['/api/nope', '/api/health/extra', '/api']) {
    const res = await worker.fetch(`http://localhost${path}`);
    expect(res.status, path).toBe(404);
    expect(res.headers.get('content-type') ?? '', path).not.toMatch(/text\/html/);
  }
});

test('動いていることが分かる口は、POST を受けない。HEAD には、GET と同じに答える', async () => {
  const post = await worker.fetch('http://localhost/api/health', { method: 'POST' });
  expect(post.status).toBe(404);
  // Hono は、GET の道に HEAD も答える（中身は返さない）。
  const head = await worker.fetch('http://localhost/api/health', { method: 'HEAD' });
  expect(head.status).toBe(200);
  expect(await head.text()).toBe('');
});

test('Worker が返す応答の全部に、決めたヘッダーが付く（答えた道・無い道・受けない方法）', async () => {
  // 決めた中身（変えるときは、DK-0034 と一緒に）。
  expect(API_HEADERS).toEqual({
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Strict-Transport-Security': 'max-age=31536000',
  });
  const asks: [string, RequestInit?][] = [['/api/health'], ['/api/health', { method: 'HEAD' }], ['/api/health', { method: 'POST' }], ['/api/nope'], ['/api'], ['/api/health/extra']];
  for (const [path, init] of asks) {
    const res = await worker.fetch(`http://localhost${path}`, init);
    for (const [name, value] of Object.entries(API_HEADERS)) expect(res.headers.get(name), `${init?.method ?? 'GET'} ${path} ${name}`).toBe(value);
    // API の答えは、途中で覚えさせない。
    expect(res.headers.get('cache-control'), path).toBe('no-store');
  }
});

test('ヘッダーの付け方：道が決めた覚えさせ方は残す。決めたヘッダーは、道が別の値を付けていても、決めた値にする。元の応答は書き換えない', async () => {
  const original = new Response('x', { status: 418, headers: { 'cache-control': 'private, max-age=60', 'x-frame-options': 'SAMEORIGIN', 'content-type': 'text/plain' } });
  const out = withApiHeaders(original);
  expect(out.status).toBe(418);
  expect(await out.text()).toBe('x');
  expect(out.headers.get('cache-control')).toBe('private, max-age=60');
  expect(out.headers.get('x-frame-options')).toBe('DENY');
  expect(out.headers.get('content-type')).toBe('text/plain');
  expect(original.headers.get('x-frame-options')).toBe('SAMEORIGIN');
  expect(original.headers.get('x-robots-tag')).toBeNull();
});
