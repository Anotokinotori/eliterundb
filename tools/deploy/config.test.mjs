// 本体の Worker の設定（apps/server/wrangler.jsonc）の、大事な所を守る試験（DK-0031・DK-0032）。
// 設定を変えるときは、ここも一緒に変える（変えた理由を、決め事に書く）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { HOSTING_ACCOUNT, neighborOriginOf } from '../../packages/domain/src/neighbor.ts';
import { SERVER_PATHS } from '../../packages/domain/src/pages.ts';
import { deployArgs } from './publish.mjs';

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

// 画面の側（住所の表と、画面が使わない道。DK-0137）は、packages/domain/src/pages.ts の SERVER_PATHS を見る。
test('Worker が先に受けるのは、API の道だけ。無い道には、画面の最初の HTML を返す', () => {
  assert.deepEqual(config.assets.run_worker_first, SERVER_PATHS);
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

test('縛りは、Durable Object の4つ（利用者ごとの入れ物・切ったもの・消したものの記録・週ごとの写し・ゲームの表の取得元を見に行く所）と、数える先（Analytics Engine）と、続けて送られる要求の上限（Rate Limiting）と、共有のデータ（D1）だけ。ほかの縛り（秘密の置き場など）は、まだ無い（足すときは、ここに書き足す）', () => {
  const known = ['$schema', 'name', 'main', 'compatibility_date', 'workers_dev', 'preview_urls', 'assets', 'durable_objects', 'migrations', 'send_metrics', 'dependencies_instrumentation', 'observability', 'logpush', 'analytics_engine_datasets', 'ratelimits', 'd1_databases', 'triggers', 'keep_vars', 'upload_source_maps', 'dev'];
  assert.deepEqual(Object.keys(config).sort(), [...known].sort());
  // 利用者ごとの入れ物（DK-0009・DK-0056）と、切ったもの・消したものの記録（DK-0083）と、週ごとの写し（DK-0084）と、ゲームの表の取得元を見に行く所（DK-0101）。SQLite を持つ入れ物として作る（作ったあとでは、変えられない）。
  assert.deepEqual(config.durable_objects, {
    bindings: [
      { name: 'USER', class_name: 'UserStore' },
      { name: 'CUTS', class_name: 'CutLog' },
      { name: 'BACKUPS', class_name: 'BackupStore' },
      { name: 'CATALOG', class_name: 'CatalogWatch' },
    ],
  });
  // クラスの記録は、済んだ行を書き換えない。足すときは、行を足す。
  assert.deepEqual(config.migrations, [
    { tag: 'v1', new_sqlite_classes: ['UserStore'] },
    { tag: 'v2', new_sqlite_classes: ['CutLog'] },
    { tag: 'v3', new_sqlite_classes: ['BackupStore'] },
    { tag: 'v4', new_sqlite_classes: ['CatalogWatch'] },
  ]);
});

test('時刻で動く仕掛けは、1つだけ、1時間ごと（DK-0082）', () => {
  // 退会の予約の期限と、止める切り替えを、見に行く間隔。間を延ばすと、消えるのが遅れ、止めていたことに、気づきにくくなる。
  assert.deepEqual(config.triggers, { crons: ['23 * * * *'] });
});

test('機能ごとに数える先（Workers Analytics Engine）は、縛り USAGE・データセット api_usage の1つだけ（DK-0066）', () => {
  // 縛りの名前は、サーバーが読む名前（apps/server/src/usage.ts の USAGE）。データセットの名前は、数えた結果を読むときの名前。
  assert.deepEqual(config.analytics_engine_datasets, [{ binding: 'USAGE', dataset: 'api_usage' }]);
});

test('続けて送られる要求の上限（Workers の Rate Limiting）は、縛り LIMIT の1つだけ。60 秒に 1,000 回（DK-0096）', () => {
  // 縛りの名前は、サーバーが読む名前（apps/server/src/limit.ts の LIMIT）。この縛りが無くても、Worker は、上限を見ずに動くので、
  // 設定から消えたことに気づけるのは、ここ。数は、測った、ふつうの使い方より、多くしてある（DK-0096 の表。減らすときは、測り直す）。
  assert.deepEqual(config.ratelimits, [{ name: 'LIMIT', namespace_id: '1001', simple: { limit: 1000, period: 60 } }]);
  // 断ったときに待ってもらう秒数は、数える長さと、同じ。
  const source = readFileSync(join(root, 'apps/server/src/limit.ts'), 'utf8');
  assert.equal(Number(/^export const LIMIT_RETRY_SECONDS = (\d+);$/m.exec(source)?.[1]), config.ratelimits[0].simple.period);
});

test('共有のデータ（D1）は、縛り DB の1つだけ。データベースの名前も、番号も、書かない（DK-0068）', () => {
  // 縛りの名前は、サーバーが読む名前（apps/server/src/shared/db.ts の DB）。どのデータベースをつなぐかは、載せる先の Worker に付けた
  // 縛りが持ち、載せるたびに、引き継ぐ。名前（database_name）か、番号（database_id）を書くと、載せるときに、wrangler が、
  // D1 を読みに行き、載せる鍵に、D1 の権限が要るようになる。試しの番号（preview_database_id）や、表の直しの置き場所の欄も、
  // 書かない（表の直しは、Worker が当てる）。
  assert.deepEqual(config.d1_databases, [{ binding: 'DB' }]);
});

test('Worker に渡す、ふつうの値（vars）は、設定に書かない。載せた先の画面で入れた値は、載せ直しても消さない（DK-0065）', () => {
  // 止める切り替え（HALT）を、秘密でなく、ふつうの値として入れてしまっても、載せ直したときに、黙って解けない。
  assert.equal(config.vars, undefined);
  assert.equal(config.keep_vars, true);
});

test('載せる道具が渡す --var は、載せた版の番号（COMMIT）だけ（DK-0065）', () => {
  // 止める切り替え（HALT）は、載せた先の秘密。ふつうの値として載せると、載せた先の秘密が、消えて置き換わる。
  const sha = '0123456789abcdef0123456789abcdef01234567';
  for (const dryRun of [false, true]) {
    const args = deployArgs(sha, dryRun);
    // --var のすぐ後ろの値と、--var=… の形の、全部。
    const passed = args.flatMap((arg, i) => (arg === '--var' ? [args[i + 1]] : arg.startsWith('--var=') ? [arg.slice('--var='.length)] : []));
    assert.deepEqual(passed, [`COMMIT:${sha}`], String(dryRun));
    // ほかの形で値を渡す引数（--var=…・--vars・--keep-vars・--secrets-file・--define）も、無い。
    for (const arg of args) if (arg !== '--var') assert.doesNotMatch(arg, /^--(?:var|keep-var|secret|define)/, arg);
    assert.ok(!args.some((arg) => /HALT/i.test(arg)), String(dryRun));
  }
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
  // ワークフローの頭には、書かない（頭に書くと、実行の全部が1つの組になり、ジョブごとの待たせ方と別の動きになる）。
  assert.equal(text.match(/^ *concurrency:/gm).length, 2);
  assert.doesNotMatch(text, /^concurrency:/m);
  assert.ok(!text.includes('cancel-in-progress:'));
});

test('載せるワークフロー：鍵を持つジョブは、成果物を、リポジトリの外へ受け取り、道具が確かめてから置く（DK-0032）', () => {
  const text = readFileSync(join(root, '.github/workflows/deploy.yml'), 'utf8').replace(/\r\n/g, '\n');
  const TEMP_SITE = '${{ runner.temp }}/site';
  // 受け取る手順は、鍵を持つ2つのジョブに、1つずつ。
  const downloads = [...text.matchAll(/\n      - uses: actions\/download-artifact@[0-9a-f]{40} # v[\d.]+\n((?:        [^\n]*\n| {10}[^\n]*\n)+)/g)];
  assert.equal(downloads.length, 2);
  assert.equal(text.match(/download-artifact/g).length, 2);
  for (const m of downloads) {
    assert.ok(m[1].endsWith(`        with:\n          name: site\n          path: ${TEMP_SITE}\n`), m[1]);
    // すぐ次の手順が、形の確かめ。その次が、値の確かめ。載せるのは、そのあと。
    const after = text.slice(m.index + m[0].length);
    assert.match(
      after,
      /^      - name: [^\n]*\n(?:        if: [^\n]*\n)?        run: node tools\/deploy\/receive\.mjs --from "\$RUNNER_TEMP\/site"\n      - name: [^\n]*\n(?:        if: [^\n]*\n)?        env:\n          DIGEST: \$\{\{ needs\.build\.outputs\.digest \}\}\n        run: node tools\/deploy\/digest\.mjs --expect "\$DIGEST"\n      - name: 載せる/,
    );
  }
  // 場所（path）を書く所は、渡す側の1つ（組み立てたフォルダの並び）と、受け取る側の2つだけ。受け取る先に、リポジトリの中の場所を書かない。
  const paths = [...text.matchAll(/^ +path: ?([^\n]*)$/gm)].map((m) => m[1]);
  assert.deepEqual(paths, ['|', TEMP_SITE, TEMP_SITE]);
  // 渡す側は、決めた2つのフォルダだけ（受け取る道具の、決めた場所と同じ）。
  assert.match(text, /\n          path: \|\n            apps\/web\/dist\n            apps\/server\/dist\n          include-hidden-files: true\n/);
  // 載せるときの記録のファイルは、受け取るフォルダの外に置く。
  assert.equal(text.match(/WRANGLER_OUTPUT_FILE_PATH: \$\{\{ runner\.temp \}\}\/deploy\.ndjson\n/g).length, 2);
});

/** 静的なファイルの設定（_headers）を読む：道 → { ヘッダーの名前: 値 }。注釈と空の行は外す。`! 名前`（前の規則のものを外す）は、値の無い1つとして返す。 */
export function parseHeadersFile(text) {
  const out = {};
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim() === '' || raw.trim().startsWith('#')) continue;
    if (!/^\s/.test(raw)) {
      current = raw.trim();
      assert.equal(out[current], undefined, `同じ道が2回ある：${current}`);
      out[current] = {};
    } else {
      assert.ok(current, 'ヘッダーの行が、道より先にある');
      const unset = /^\s+(! [A-Za-z-]+)$/.exec(raw)?.[1];
      const at = unset === undefined ? raw.indexOf(':') : raw.length;
      assert.ok(at > 0, `ヘッダーの行の形でない：${raw}`);
      const name = unset ?? raw.slice(0, at).trim();
      assert.equal(out[current][name], undefined, `同じヘッダーが2回ある：${name}`);
      out[current][name] = raw.slice(at + 1).trim();
    }
  }
  return out;
}

/** 画面に付ける、読み込む先を絞るヘッダー。`pictures`：画像を読み込める、もう1つの所。`mapdata`：通信できる、もう1つの所。 */
const policy = (pictures = '', mapdata = '') =>
  `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self'${pictures}; font-src 'self'; connect-src 'self'${mapdata}; worker-src 'self'; manifest-src 'self'; frame-src https://www.youtube-nocookie.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`;

test('画面の静的なファイルに付ける、応答のヘッダー（DK-0034。変えるときは、決め事と一緒に）', () => {
  const text = readFileSync(join(root, 'apps/web/public/_headers'), 'utf8');
  // ゲームの画像の置き場所（DK-0103）と、地図のデータの置き場所（DK-0113）。足すのは、画像を読み込める所と、通信できる所の、1つずつだけ。
  // ホストは、そのまま書く（DK-0121）。アカウントの名前が、まだ無いあいだは、書かない。
  const site = HOSTING_ACCOUNT === null ? policy() : policy(` https://pictures.${HOSTING_ACCOUNT}.workers.dev`, ` https://mapdata.${HOSTING_ACCOUNT}.workers.dev`);
  assert.deepEqual(parseHeadersFile(text), {
    '/*': {
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': site,
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=(), midi=()',
      'Strict-Transport-Security': 'max-age=31536000',
    },
    'https://localhost/*': { '! Content-Security-Policy': '', 'Content-Security-Policy': policy(' http://localhost:8281', ' http://localhost:8282') },
  });
  // Cloudflare が読む長さの限り（1行 2,000 字）に収まっている。
  for (const line of text.split('\n')) assert.ok(line.length < 2000);
});

test('ヘッダーが開ける置き場所は、画面が作る住所・置き場所の Worker の名前とポートと、同じ（DK-0103・DK-0113・DK-0121）', () => {
  for (const [name, port] of [['pictures', 8281], ['mapdata', 8282]]) {
    for (const [host, place] of [['www.some-name.workers.dev', `https://${name}.example.workers.dev`], ['localhost', `http://localhost:${port}`]]) assert.equal(neighborOriginOf(host, name, 'example'), place);
    const worker = parseJsonc(readFileSync(join(root, `apps/${name}/wrangler.jsonc`), 'utf8'));
    assert.deepEqual([worker.name, worker.dev], [name, { ip: 'localhost', port }]);
  }
});

test('枠の中に出せる所は、動画の部品が開く所と、同じ', () => {
  assert.match(readFileSync(join(root, 'apps/web/src/video/talk.ts'), 'utf8'), /PLACE = 'https:\/\/www\.youtube-nocookie\.com'/);
});

test('_headers の読み方（注釈・空の行・同じ名前の重なり）', () => {
  assert.deepEqual(parseHeadersFile('# 注釈\n/*\n  A: 1\n\n  B: x: y\n/api/*\n  A: 2\n'), { '/*': { A: '1', B: 'x: y' }, '/api/*': { A: '2' } });
  assert.deepEqual(parseHeadersFile('/a\n  ! A\n  A: 1\n'), { '/a': { '! A': '', A: '1' } });
  assert.throws(() => parseHeadersFile('/*\n  A: 1\n  A: 2\n'), /同じヘッダー/);
  assert.throws(() => parseHeadersFile('/*\n  A: 1\n/*\n  B: 2\n'), /同じ道/);
  assert.throws(() => parseHeadersFile('  A: 1\n'), /道より先/);
});

test('検索に載せない設定：robots.txt と、最初の HTML の印', () => {
  // robots.txt と、最初の HTML は、そのまま、だれにでも返る。説明は、ここに書かず、DK-0034 に書く。
  // 2つの検索エンジンには、ページを読ませて、応答のヘッダーの印（noindex）を見せる。ほかのクローラーには、読ませない。
  const lines = readFileSync(join(root, 'apps/web/public/robots.txt'), 'utf8').split(/\r?\n/).filter((l) => l !== '');
  assert.deepEqual(lines, ['User-agent: Googlebot', 'User-agent: Bingbot', 'Disallow: /api/', 'User-agent: *', 'Disallow: /']);
  assert.match(readFileSync(join(root, 'apps/web/index.html'), 'utf8'), /<meta name="robots" content="noindex, nofollow, noarchive" \/>/);
});
