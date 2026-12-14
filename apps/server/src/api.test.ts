import { exports } from 'cloudflare:workers';
import { expect, test } from 'vitest';
import { api } from './api.ts';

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
