// 本体の Worker の設定（apps/server/wrangler.jsonc）の、大事な所を守る試験（DK-0031・DK-0032）。
// 設定を変えるときは、ここも一緒に変える（変えた理由を、決め事に書く）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** コメントつきの JSON を読む（文字列の外の // から行末までを外す。この設定に、ブロックのコメントと余分なコンマは無い）。 */
export function parseJsonc(text) {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else {
      out += c;
    }
  }
  return JSON.parse(out);
}

const config = parseJsonc(readFileSync(join(root, 'apps/server/wrangler.jsonc'), 'utf8'));

test('コメントつきの JSON の読み方（文字列の中の // は、外さない）', () => {
  assert.deepEqual(parseJsonc('{\n  // 説明\n  "a": "http://x//y", // 後ろ\n  "b": "\\"//"\n}'), { a: 'http://x//y', b: '"//' });
});

test('Worker の名前と、URL の出し方', () => {
  assert.equal(config.name, 'www');
  assert.equal(config.workers_dev, true);
  // 本番に出す前の版に付く、公開の URL は切る。
  assert.equal(config.preview_urls, false);
  // 環境ごとの書き分けや、道・ドメインの割り当ては、書いていない（足すときは、載せる道と一緒に決める）。
  for (const key of ['env', 'routes', 'route', 'previews']) assert.equal(config[key], undefined, key);
});

test('Worker が先に受けるのは、API の道だけ。無い道には、画面の最初の HTML を返す', () => {
  assert.deepEqual(config.assets, { directory: '../web/dist', not_found_handling: 'single-page-application', run_worker_first: ['/api/*'] });
});

test('Cloudflare へ送るものを絞る（使い方の情報・部品の一覧・要求ごとの記録・ソースマップ）', () => {
  assert.equal(config.send_metrics, false);
  assert.deepEqual(config.dependencies_instrumentation, { enabled: false });
  assert.deepEqual(config.observability, { enabled: false });
  assert.equal(config.logpush, false);
  assert.equal(config.upload_source_maps, false);
});

test('手元で動かすときは、この PC の中だけで待ち受ける', () => {
  assert.deepEqual(config.dev, { ip: 'localhost', port: 8280 });
});

test('縛り（データベース・秘密の置き場など）と、時刻で動く仕掛けは、まだ無い（足すときは、ここに書き足す）', () => {
  const known = ['$schema', 'name', 'main', 'compatibility_date', 'workers_dev', 'preview_urls', 'assets', 'send_metrics', 'dependencies_instrumentation', 'observability', 'logpush', 'upload_source_maps', 'dev'];
  assert.deepEqual(Object.keys(config).sort(), [...known].sort());
});

test('載せるワークフロー：鍵を持つジョブは、1つずつ動かし、待っているものも、動いているものも、取り消さない（DK-0032）', () => {
  const text = readFileSync(join(root, '.github/workflows/deploy.yml'), 'utf8').replace(/\r\n/g, '\n');
  for (const [environment, group] of [['verification', 'deploy-verification'], ['production', 'deploy-production']]) {
    const at = text.indexOf(`\n    environment: ${environment}\n`);
    assert.ok(at > 0, environment);
    // 環境を付けた行のあと、手順が始まるまでに、組の名前と、待たせ方がある。
    const head = text.slice(at, text.indexOf('\n    steps:\n', at) + 1);
    assert.match(head, new RegExp(`\\n    concurrency:\\n      group: ${group}\\n      queue: max\\n`), environment);
  }
  assert.equal(text.match(/\n    concurrency:\n/g).length, 2);
  assert.ok(!text.includes('cancel-in-progress:'));
});
