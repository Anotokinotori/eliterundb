import { MAP_INDEX_PATH, NEIGHBOR_PORTS, neighborOriginOf } from '@eliterundb/domain';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// 置き場所の Worker の設定と、応答のヘッダーの、大事な所（DK-0113）。変えるときは、決め事と一緒に。

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('Worker の設定：プログラムを持たず、名前の合ったファイルだけを返す。Cloudflare へ余分なものを送らず、要求ごとの記録も取らない', () => {
  // 注釈（行の頭の //）だけを外せば、JSON として読める書き方に、しておく。
  const config: unknown = JSON.parse(read('wrangler.jsonc').replaceAll(/^\s*\/\/.*$/gm, ''));
  expect(config).toStrictEqual({
    $schema: '../../node_modules/wrangler/config-schema.json',
    name: 'mapdata',
    compatibility_date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    workers_dev: true,
    preview_urls: false,
    assets: { directory: 'dist', html_handling: 'none', not_found_handling: 'none' },
    send_metrics: false,
    dependencies_instrumentation: { enabled: false },
    observability: { enabled: false },
    logpush: false,
    dev: { ip: 'localhost', port: NEIGHBOR_PORTS.mapdata },
  });
  // 名前は、画面が作る住所と、同じ。
  expect(neighborOriginOf('www.some-name.workers.dev', 'mapdata')).toBe(`https://${(config as { name: string }).name}.some-name.workers.dev`);
});

test('応答のヘッダー：中身の印の入った名前は1年控えてよく、一覧と記録は毎回確かめる。中身を読めるのは、同じアカウントのサイトの画面だけ', () => {
  const lines = read('_headers').split('\n').filter((line) => line !== '' && !line.startsWith('#'));
  expect(lines).toStrictEqual([
    '/*',
    '  Cache-Control: public, max-age=31536000, immutable',
    "  Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; sandbox",
    '  Cross-Origin-Resource-Policy: same-site',
    '  Referrer-Policy: no-referrer',
    '  Strict-Transport-Security: max-age=31536000',
    '  X-Content-Type-Options: nosniff',
    '  X-Frame-Options: DENY',
    '  X-Robots-Tag: noindex, nofollow, noarchive',
    MAP_INDEX_PATH,
    '  ! Cache-Control',
    '  Cache-Control: no-cache',
    '/make.json',
    '  ! Cache-Control',
    '  Cache-Control: no-cache',
    'https://mapdata.:account.workers.dev/*',
    '  Access-Control-Allow-Origin: https://www.:account.workers.dev',
    'https://localhost/*',
    '  Access-Control-Allow-Origin: *',
  ]);
});

test('公式の絵を、リポジトリに入れない：作る所（dist）は、Git が見ない。ここに、画像のファイルは無い', () => {
  expect(readFileSync(new URL('../../../.gitignore', import.meta.url), 'utf8').split(/\r?\n/)).toContain('dist/');
  const root = fileURLToPath(new URL('../', import.meta.url));
  const held = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((path) => !/^(?:dist|node_modules|\.wrangler)(?:[\\/]|$)/.test(path));
  expect(held.filter((path) => /\.(?:png|webp|avif|jpe?g|gif|svg)$/i.test(path))).toStrictEqual([]);
});
