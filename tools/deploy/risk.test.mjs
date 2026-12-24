import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { actionPins, AUTH_PATHS, cargoPackages, diffPackages, isMechanism, judge, npmDirect, npmPackages, PRODUCTION_JOB_PREFIX, ROUTES_FILE, routeTable, shown } from './risk.mjs';

const lock = (packages) => JSON.stringify({ lockfileVersion: 3, packages });

test('ふだんの変更は、0行', () => {
  const r = judge({ paths: ['apps/web/src/App.tsx', 'apps/server/src/api.ts', 'Dev_knowledge/log.md', 'crates/load-detect/src/lib.rs'] });
  assert.deepEqual(r.lines, []);
  assert.equal(r.title, '本番へ載せる｜危ない種類の変更：なし');
});

test('1：載せる仕組みの場所に触れたら、行が出る（似た名前の場所では出ない）', () => {
  for (const p of ['.github/workflows/deploy.yml', '.github/workflows/ci.yml', 'tools/deploy/risk.mjs', 'tools/ci/workflow.mjs', 'tools/deps/lockfile.mjs', '.npmrc', 'apps/server/wrangler.jsonc', 'apps/server/scripts/wrangler.mjs', 'apps/server/.wrangler/deploy/config.json', 'apps/pictures/wrangler.jsonc', 'apps/pictures/src/make.ts', 'apps/mapdata/_headers', 'apps/mapdata/src/main.ts', 'packages/domain/src/neighbor.ts']) {
    const r = judge({ paths: [p] });
    assert.deepEqual(r.kinds, ['仕組み'], p);
    assert.match(r.lines[0], /^1 本番に出す仕組みを変えた/, p);
  }
  // 部品の入れ方を変えるファイルは、どのフォルダにあっても。wrangler が読む .env は、動かす場所のものを。
  for (const p of ['npm-shrinkwrap.json', 'apps/web/npm-shrinkwrap.json', 'apps/web/.npmrc', 'packages/x/.npmrc', 'apps/server/.env', 'apps/server/.env.local', 'apps/server/.env.production']) {
    assert.ok(isMechanism(p), p);
    assert.deepEqual(judge({ paths: [p] }).kinds, ['仕組み'], p);
  }
  // Git に入れた部品（node_modules の段を持つ場所）は、どのフォルダにあっても（大文字と小文字を分けずに）。
  for (const p of ['apps/node_modules/wrangler/package.json', 'node_modules/x/index.js', 'apps/server/src/node_modules/hono/index.js', 'tools/guard/node_modules/y.mjs', 'apps/Node_Modules/x.js', 'apps/node_modules']) {
    assert.ok(isMechanism(p), p);
    assert.deepEqual(judge({ paths: [p] }).kinds, ['仕組み'], p);
  }
  for (const p of ['tools/deployment/x.mjs', 'apps/server/wrangler.jsonc.bak', 'docs/.github/x.yml', 'apps/server/src/scripts/x.ts', 'tools/guard/scan.mjs', 'apps/server/release.txt', 'docs/npm-shrinkwrap.json.md', 'apps/web/npmrc', 'apps/server/src/.env.ts', 'apps/web/.env', 'docs/node_modules.md', 'apps/web/src/node_modules_list.ts', 'apps/web/.wrangler/x', 'apps/server/.wranglerrc', 'apps/picture/x.ts', 'apps/mapdata.md', 'apps/web/src/sync/pictures.ts', 'packages/domain/src/neighbor.test.ts', 'packages/domain/src/mapData.ts']) {
    assert.deepEqual(judge({ paths: [p] }).lines, [], p);
  }
});

test('3・4：ログイン・権限・管理者の場所と、PC のアプリの場所', () => {
  assert.deepEqual(judge({ paths: ['apps/server/src/login/session.ts'] }).kinds, ['ログイン権限']);
  assert.deepEqual(judge({ paths: ['apps/web/src/admin/Page.tsx'] }).kinds, ['ログイン権限']);
  for (const p of ['apps/server/src/login/x.ts', 'apps/server/src/account/x.ts', 'apps/server/src/admin/x.ts', 'apps/server/src/recovery/x.ts', 'apps/server/src/entry.ts', 'apps/server/src/user/stores.ts', 'packages/api-contract/src/entrance.ts', 'apps/web/src/auth/x.tsx', 'apps/web/src/admin/x.tsx', 'tools/admin/x-console.js']) assert.deepEqual(judge({ paths: [p] }).kinds, ['ログイン権限'], p);
  for (const p of ['apps/server/src/index.ts', 'apps/server/src/halt.ts', 'apps/server/src/headers.ts', 'apps/server/src/shared/db.ts', 'apps/server/src/user/user-store.ts', 'apps/web/public/_headers']) assert.deepEqual(judge({ paths: [p] }).kinds, ['ログイン権限'], p);
  assert.deepEqual(judge({ paths: ['apps/desktop/src-tauri/src/main.rs'] }).kinds, ['PCアプリ']);
  assert.deepEqual(judge({ paths: ['apps/server/src/logins.ts', 'apps/server/src/accounts/list.ts', 'apps/server/src/entry.test.ts', 'apps/server/src/user/devices.ts', 'apps/web/src/administer.ts', 'tools/admin.mjs', 'tools/administer/x.mjs'] }).kinds, []);
});

test('3：管理者が貼る道具は、行の例に、先に出る（ほかの変更に、隠れない）', () => {
  const paths = ['apps/server/src/account/a.ts', 'apps/server/src/login/a.ts', 'apps/server/src/login/b.ts', 'tools/admin/a-console.test.mjs', 'tools/admin/z-console.js'];
  assert.deepEqual(judge({ paths }).lines, ['3 ログイン・権限・管理者の画面に触れた（5 ファイル。tools/admin/z-console.js・apps/server/src/account/a.ts・apps/server/src/login/a.ts ほか 2）']);
});

test('3 の場所は、今のリポジトリにある（画面の側の2つは、まだ無い。作ったら、下の一覧から外す）', () => {
  // 一覧の場所と、コードを書いた場所が、食い違ったままだと、行が、ずっと出ない。
  const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
  const notYet = ['apps/web/src/auth/', 'apps/web/src/admin/'];
  assert.deepEqual(AUTH_PATHS.filter((p) => !existsSync(join(root, p))), notYet);
});

test('3：前からある道の、通す相手か止め方が変わったら、行が出る。道を足した・消した・中身を変えただけでは、出ない', () => {
  const table = (...rows) => routeTable(['export const api = new Hono()', "  .basePath('/api')", ...rows.map(([method, path, said, rest = '(c) => c.json(1)']) => `  .${method}('${path}', entry({ ${said} }), ${rest})`), '  .notFound((c) => 0);'].join('\n'));
  const own = ['get', '/records', "feature: 'records', who: 'member'"];
  const all = ['post', '/admin/all', "feature: 'admin', who: 'admin', open: 'maintenance'"];
  const base = table(own, all);
  assert.deepEqual([...base.routes], [['GET /records', "feature: 'records', who: 'member'"], ['POST /admin/all', "feature: 'admin', who: 'admin', open: 'maintenance'"]]);
  assert.equal(base.odd, 0);
  const lines = (head) => judge({ paths: [ROUTES_FILE], routes: { base, head } }).lines;
  assert.deepEqual(lines(base), []);
  assert.deepEqual(lines(table(own, all, ['get', '/new', "feature: 'new', who: 'anyone'"])), []);
  assert.deepEqual(lines(table(all)), []);
  assert.deepEqual(lines(table([...own, 'body(B), async (c) => 2'], all)), []);
  // 同じ道でも、方法が違えば、別の道。
  assert.deepEqual(lines(table(own, all, ['post', '/records', "feature: 'records', who: 'anyone'"])), []);
  assert.deepEqual(lines(table(['get', '/records', "feature: 'records', who: 'anyone'"], all)), ['3 ログイン・権限・管理者の画面に触れた（前からある道の、通す相手か止め方を変えた 1（GET /records））']);
  assert.deepEqual(lines(table(own, ['post', '/admin/all', "feature: 'admin', who: 'admin'"])), ['3 ログイン・権限・管理者の画面に触れた（前からある道の、通す相手か止め方を変えた 1（POST /admin/all））']);
  // 同じ名前の道が2つ変わっても、方法で見分けられる。
  const pair = (who) => table(['get', '/records', `feature: 'records', who: '${who}'`], ['post', '/records', `feature: 'records', who: '${who}'`]);
  assert.match(judge({ paths: [ROUTES_FILE], routes: { base: pair('member'), head: pair('anyone') } }).lines[0], /を変えた 2（GET \/records・POST \/records））$/);
  // 場所の行と、一緒になる。種類は、1つ。
  const both = judge({ paths: ['apps/server/src/entry.ts', ROUTES_FILE], routes: { base, head: table(['get', '/records', "feature: 'records', who: 'anyone'"], all) } });
  assert.deepEqual(both.kinds, ['ログイン権限']);
  assert.deepEqual(both.lines, ['3 ログイン・権限・管理者の画面に触れた（1 ファイル。apps/server/src/entry.ts｜前からある道の、通す相手か止め方を変えた 1（GET /records））']);
  // 名前と、通す相手を、一緒に変えたら、消した道と足した道で出る。
  assert.deepEqual(lines(table(own, ['post', '/admin/some', "feature: 'admin', who: 'anyone'"])), ['3 ログイン・権限・管理者の画面に触れた（道を消して、別の道を足した。消した 1（POST /admin/all）・足した 1（POST /admin/some））']);
  // 今の書き方のほかの道は、読まずに、数える。前の版にあっても・今の版にあっても、比べられていないと、行で分かる。
  const unread = ['3 ログイン・権限・管理者の画面に触れた（道の表に、この道具が読めない所がある）'];
  const loose = "entry({ feature: 'admin', who: 'anyone' })";
  for (const row of [
    ...['get', 'post', 'put', 'patch', 'delete', 'options', 'query', 'all', 'on', 'use', 'route', 'mount'].flatMap((method) => [`  .${method}(PATH, other)`, `  }).${method}('/x', other)`]),
    // まとめて足す3つは、行の途中で、定数や、道の無い形で書いても、数える。
    ...['route', 'use', 'mount'].flatMap((method) => [`  .basePath('/api').${method}(ROOT, other)`, `  }).${method}(other)`]),
    // 道の字の、ほかの書き方（行の途中）。
    ...["['/x', '/y']", "[ '/x' ]", "'*'", '"/x"', '`/x`', " '/x'"].map((path) => `  }).get(${path}, other)`),
    "  }). get('/x', other)",
    'api.get(PATH, (c) => 0);',
    "  .get('/x', entry(SAID), (c) => 0)",
    "  .get('/x', entry({ ...SAID }), (c) => 0)",
    "  .get('/x', entry({ ...SAID, who: 'member' }), (c) => 0)",
    "  .get('/x', entry({ feature: 'x', who: WHO }), (c) => 0)",
    "  .get('/x', entry({ feature: 'x', who: 'member', ...REST }), (c) => 0)",
    `  .get('/x', ${loose}, ${loose}, (c) => 0)`,
    `  .get(PATH, ${loose}, (c) => 0)`,
    `  .get("/x", ${loose}, (c) => 0)`,
    `  .get<'/x'>('/x', ${loose}, (c) => 0)`,
    `  .get(\n    '/x',\n    ${loose},\n  )`,
    `  .get('/x/*', ${loose}, (c) => 0)`,
    `  .get('/x/:id', ${loose}, (c) => 0)`,
    `  .get('/:rest{.+}', ${loose}, (c) => 0)`,
    `  .all('/x', ${loose}, (c) => 0)`,
    `  .use('/x', ${loose})`,
    `  .on(['GET'], ['/x'], ${loose}, (c) => 0)`,
    "  .route('/x', other)",
    `  }).get('/x', ${loose}, (c) => 0)`,
    "early.get('/api/x', (c) => 0);",
  ]) {
    const odd = routeTable(`${row}\n`);
    assert.ok(odd.odd > 0, row);
    for (const [from, to] of [[base, { routes: base.routes, odd: odd.odd }], [{ routes: base.routes, odd: odd.odd }, base]]) assert.deepEqual(judge({ paths: [ROUTES_FILE], routes: { base: from, head: to } }).lines, unread, row);
  }
  // どちらかの版で、表が丸ごと無い（ファイルを移した、など）ときも、同じ。
  assert.deepEqual(lines(routeTable(null)), unread);
  assert.deepEqual(judge({ paths: [ROUTES_FILE], routes: { base: routeTable(null), head: base } }).lines, unread);
  // 注釈に書いた道は、道ではない（前の道を注釈に残して、下に、相手を変えた道を書いても、見落とさない）。
  const row = (who) => `  .get('/records', entry({ feature: 'records', who: '${who}' }), (c) => 0)\n`;
  for (const note of [`  //${row('member')}`, `  /*\n${row('member')}  */\n`]) assert.deepEqual([[...routeTable(note + row('anyone')).routes], routeTable(note + row('anyone')).odd], [[['GET /records', "feature: 'records', who: 'anyone'"]], 0], note);
  // 同じ道が2度あれば、先に書いたほうが走る。あとのほうが前と同じでも、前からある道は、変わっている。
  assert.equal(table(['get', '/records', "feature: 'records', who: 'anyone'"], own, all).odd, 1);
  assert.deepEqual(lines(table(['get', '/records', "feature: 'records', who: 'anyone'"], own, all)), ['3 ログイン・権限・管理者の画面に触れた（前からある道の、通す相手か止め方を変えた 1（GET /records）｜道の表に、この道具が読めない所がある）']);
});

test('3：今の道の表を、全部読める（書き方を変えたら、読む側も一緒に直す）', () => {
  const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
  const text = readFileSync(join(root, ROUTES_FILE), 'utf8');
  const { routes, odd } = routeTable(text);
  assert.equal(odd, 0);
  // 入口を呼ぶ所の数と、読めた道の数が、同じ（読み落としが無い）。どの道も、通す相手を名乗る。
  assert.equal(routes.size, text.match(/\bentry\(\{/g).length);
  assert.ok(routes.size >= 50, `${routes.size}`);
  for (const [key, said] of routes) assert.match(said, /\bwho: '[a-z-]+'/, key);
});

test('2：部品を足した・版が変わったら、行が出る。消しただけ・ワークスペースだけでは出ない', () => {
  const base = npmPackages(lock({ '': { name: 'root' }, 'node_modules/a': { version: '1.0.0' }, 'node_modules/gone': { version: '1.0.0' } }));
  const same = npmPackages(lock({ '': { name: 'root' }, 'node_modules/a': { version: '1.0.0' }, 'apps/web': { name: '@x/web', version: '0.0.0' }, 'node_modules/@x/web': { link: true, resolved: 'apps/web' } }));
  assert.deepEqual(judge({ paths: ['package-lock.json'], npm: { base, head: same } }).lines, []);

  const head = npmPackages(lock({ 'node_modules/a': { version: '1.0.1' }, 'node_modules/@s/b': { version: '2.0.0' }, 'node_modules/x/node_modules/a': { version: '1.0.1' } }));
  const r = judge({ paths: ['package-lock.json'], npm: { base, head } });
  assert.deepEqual(r.kinds, ['部品']);
  assert.match(r.lines[0], /^2 外の部品を足した・上げた（npm：足した 1・版が変わった 1（@s\/b・a））$/);

  // 同じ名前の2つめの版が増えたのも、版が変わったと数える。下げたのも数える。
  const two = npmPackages(lock({ 'node_modules/a': { version: '1.0.0' }, 'node_modules/x/node_modules/a': { version: '2.0.0' }, 'node_modules/gone': { version: '1.0.0' } }));
  assert.deepEqual(diffPackages(base, two), { added: [], changed: ['a'] });
  const down = npmPackages(lock({ 'node_modules/a': { version: '0.9.0' }, 'node_modules/gone': { version: '1.0.0' } }));
  assert.deepEqual(diffPackages(base, down), { added: [], changed: ['a'] });
  // 2つあった版の片方が消えたのも、版が変わったと数える。
  assert.deepEqual(diffPackages(two, base), { added: [], changed: ['a'] });
  // 別名で置いた部品は、本当の名前で数える（置かれた名前が同じでも、中身が別の部品に替わったら、足したと出る）。
  const alias = npmPackages(lock({ 'node_modules/a': { name: 'other', version: '1.0.0' }, 'node_modules/gone': { version: '1.0.0' } }));
  assert.deepEqual([...alias.keys()].sort(), ['gone', 'other']);
  assert.deepEqual(diffPackages(base, alias), { added: ['other'], changed: [] });
});

test('2：登録所の部品が、同じ名前のリポジトリの中の物（ワークスペース）に入れ替わったら、行が出る', () => {
  const base = npmPackages(lock({ '': { name: 'root' }, 'node_modules/wrangler': { version: '4.169.1' }, 'apps/server': { name: '@eliterundb/server' }, 'node_modules/@eliterundb/server': { link: true, resolved: 'apps/server' } }));
  const swapped = npmPackages(lock({ '': { name: 'root' }, 'packages/wrangler': { name: 'wrangler', version: '4.169.1' }, 'node_modules/wrangler': { link: true, resolved: 'packages/wrangler' }, 'apps/server': { name: '@eliterundb/server' }, 'node_modules/@eliterundb/server': { link: true, resolved: 'apps/server' } }));
  assert.deepEqual(diffPackages(base, swapped), { added: [], changed: ['wrangler'] });
  assert.match(judge({ paths: ['package-lock.json'], npm: { base, head: swapped } }).lines[0], /^2 外の部品を足した・上げた（npm：版が変わった 1（wrangler））$/);
  // 逆（リポジトリの中の物が、同じ名前の登録所の部品に替わった）も、リンクの先が変わったのも、数える。
  assert.deepEqual(diffPackages(swapped, base), { added: [], changed: ['wrangler'] });
  const moved = npmPackages(lock({ 'node_modules/wrangler': { version: '4.169.1' }, 'node_modules/@eliterundb/server': { link: true, resolved: 'packages/server' } }));
  assert.deepEqual(diffPackages(base, moved), { added: [], changed: ['@eliterundb/server'] });
  // ワークスペースを新しく足しただけ・消しただけでは、出ない。
  const more = npmPackages(lock({ 'node_modules/wrangler': { version: '4.169.1' }, 'node_modules/@eliterundb/server': { link: true, resolved: 'apps/server' }, 'packages/core': { name: '@eliterundb/core' }, 'node_modules/@eliterundb/core': { link: true, resolved: 'packages/core' } }));
  assert.deepEqual(diffPackages(base, more), { added: [], changed: [] });
  assert.deepEqual(diffPackages(more, base), { added: [], changed: [] });
});

test('2：直に頼る部品を、例の先に出す', () => {
  const base = npmPackages(lock({}));
  const text = lock({ '': { name: 'root' }, 'apps/server': { name: 's', dependencies: { zeta: '1.0.0' } }, 'node_modules/alpha': { version: '1.0.0' }, 'node_modules/beta': { version: '1.0.0' }, 'node_modules/gamma': { version: '1.0.0' }, 'node_modules/zeta': { version: '1.0.0' } });
  const r = judge({ paths: [], npm: { base, head: npmPackages(text) }, direct: npmDirect(text) });
  assert.match(r.lines[0], /（zeta・alpha・beta ほか 1）/);
  // 直に頼る、と数えるのは、根とワークスペースの package.json が頼る部品だけ（部品が頼る部品は、数えない）。
  const nested = lock({ '': { name: 'root', dependencies: { zeta: '1.0.0' } }, 'node_modules/zeta': { version: '1.0.0', dependencies: { deep: '1.0.0' } }, 'node_modules/deep': { version: '1.0.0' } });
  assert.deepEqual([...npmDirect(nested)], ['zeta']);
});

test('本番のジョブの名前は、決まった頭で始まる（deployed.mjs が、本番へ載せ終えた実行を、この頭で見分ける）', () => {
  assert.equal(PRODUCTION_JOB_PREFIX, '本番へ載せる｜');
  for (const input of [{ paths: [] }, { paths: ['.npmrc'] }, { first: true }]) assert.ok(judge(input).title.startsWith(PRODUCTION_JOB_PREFIX));
});

test('2：Cargo の部品・Action の固定・道具の版', () => {
  const cargo = (v) => `version = 4\n\n[[package]]\nname = "inside"\nversion = "0.1.0"\n\n[[package]]\nname = "outer"\nversion = "${v}"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "x"\n`;
  assert.deepEqual([...cargoPackages(cargo('1.0.0')).keys()], ['outer']);
  assert.deepEqual(judge({ paths: [], cargo: { base: cargoPackages(cargo('1.0.0')), head: cargoPackages(cargo('1.0.0')) } }).lines, []);
  assert.match(judge({ paths: [], cargo: { base: cargoPackages(cargo('1.0.0')), head: cargoPackages(cargo('1.1.0')) } }).lines[0], /Cargo：版が変わった 1（outer）/);

  const wf = (sha) => `jobs:\n  a:\n    steps:\n      - uses: actions/checkout@${sha} # v7\n      - name: x\n        uses: "actions/setup-node@bbb"\n      - uses: ./local\n`;
  assert.deepEqual([...actionPins([wf('aaa')]).entries()].map(([k, v]) => [k, [...v]]), [['actions/checkout', ['aaa']], ['actions/setup-node', ['bbb']]]);
  assert.match(judge({ paths: [], actions: { base: actionPins([wf('aaa')]), head: actionPins([wf('ccc')]) } }).lines[0], /Actions：版が変わった 1（actions\/checkout）/);

  assert.match(judge({ paths: ['.nvmrc'] }).lines[0], /^2 外の部品を足した・上げた（道具の版：\.nvmrc）$/);
  assert.match(judge({ paths: ['rust-toolchain.toml'] }).lines[0], /道具の版：rust-toolchain\.toml/);
});

test('4種類が全部当てはまると、4行が、番号の順に出る', () => {
  const r = judge({
    paths: ['apps/desktop/installer.nsi', 'apps/web/src/auth/Login.tsx', 'tools/deploy/judge.mjs', 'package-lock.json'],
    npm: { base: npmPackages(lock({})), head: npmPackages(lock({ 'node_modules/a': { version: '1.0.0' } })) },
  });
  assert.deepEqual(r.kinds, ['仕組み', '部品', 'ログイン権限', 'PCアプリ']);
  assert.deepEqual(r.lines.map((l) => l[0]), ['1', '2', '3', '4']);
  assert.equal(r.title, '本番へ載せる｜危ない種類の変更 4：仕組み・部品・ログイン権限・PCアプリ');
});

test('初めて載せるときは、その1行', () => {
  const r = judge({ first: true });
  assert.equal(r.lines.length, 1);
  assert.match(r.title, /危ない種類の変更 1：初めて/);
});

test('道具を通す：一時のリポジトリで、2つの版を比べる（名前を変えたファイルは、前の場所でも拾う）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'erd-judge-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }).trim();
  const write = (p, text) => {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), text);
  };
  git('init', '-q');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'test');
  git('config', 'commit.gpgsign', 'false');
  write('package-lock.json', lock({ '': { name: 'root' }, 'node_modules/a': { version: '1.0.0' } }));
  write('apps/server/src/login/session.ts', 'export {};\n');
  write('apps/web/src/App.tsx', 'export {};\n');
  const routes = (who) => `export const api = new Hono()\n  .get('/records', entry({ feature: 'records', who: '${who}' }), (c) => c.json(1));\n`;
  write(ROUTES_FILE, routes('member'));
  git('add', '-A');
  git('commit', '-q', '-m', 'one');
  const one = git('rev-parse', 'HEAD');
  write('apps/web/src/App.tsx', 'export const a = 1;\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'two');
  const two = git('rev-parse', 'HEAD');
  git('mv', 'apps/server/src/login/session.ts', 'apps/server/src/session.ts');
  write('package-lock.json', lock({ '': { name: 'root', dependencies: { b: '1.0.0' } }, 'node_modules/a': { version: '1.0.0' }, 'node_modules/b': { version: '1.0.0' } }));
  git('add', '-A');
  git('commit', '-q', '-m', 'three');
  const three = git('rev-parse', 'HEAD');
  write(ROUTES_FILE, routes('anyone'));
  git('add', '-A');
  git('commit', '-q', '-m', 'four');
  const four = git('rev-parse', 'HEAD');
  write(ROUTES_FILE, routes('anyone').replace('/records', '/all'));
  git('add', '-A');
  git('commit', '-q', '-m', 'five');
  const five = git('rev-parse', 'HEAD');

  const tool = join(dirname(fileURLToPath(import.meta.url)), 'judge.mjs');
  const out = join(dir, 'out.txt');
  const sum = join(dir, 'sum.md');
  // この試験が GitHub Actions の中で走っても、外で走っても、同じに動くように、関わる環境変数を決めて渡す。
  const { GITHUB_ACTIONS: _a, GITHUB_OUTPUT: _o, GITHUB_STEP_SUMMARY: _s, ...plain } = process.env;
  const exec = (base, head, env) => execFileSync(process.execPath, [tool, '--base', base, '--head', head, '--repo', dir], { encoding: 'utf8', env });
  const run = (base, head) => exec(base, head, { ...plain, GITHUB_OUTPUT: out, GITHUB_STEP_SUMMARY: sum });

  assert.match(run(one, two), /^本番へ載せる｜危ない種類の変更：なし\n$/);
  const r = run(two, three);
  assert.match(r, /危ない種類の変更 2：部品・ログイン権限/);
  assert.match(r, /- 2 外の部品を足した・上げた（npm：足した 1（b））/);
  assert.match(r, /- 3 ログイン・権限・管理者の画面に触れた（1 ファイル。apps\/server\/src\/login\/session\.ts）/);
  assert.match(run(three, four), /- 3 ログイン・権限・管理者の画面に触れた（前からある道の、通す相手か止め方を変えた 1（GET \/records））/);
  // 前の版と、今の版を、取り違えていない。
  assert.match(run(three, five), /（道を消して、別の道を足した。消した 1（GET \/records）・足した 1（GET \/all））/);
  assert.match(run('none', three), /初めて本番に載せる/);
  assert.match(readFileSync(out, 'utf8'), /^title=本番へ載せる｜危ない種類の変更：なし\ncount=0\nlines<<EOF_/);
  assert.match(readFileSync(sum, 'utf8'), /危ない種類の変更は、ありません（0行）。/);
  // GitHub Actions の中では、実行の画面の知らせも出す（行ごとに1つ。0行のときは、無いことの知らせ）。外では、出さない。
  const inActions = (base, head) => exec(base, head, { ...plain, GITHUB_ACTIONS: 'true', GITHUB_OUTPUT: join(dir, 'out2.txt'), GITHUB_STEP_SUMMARY: join(dir, 'sum2.md') });
  assert.match(inActions(one, two), /^本番へ載せる｜危ない種類の変更：なし\n::notice title=本番へ載せる前の判定::危ない種類の変更は、ありません（0行）。\n$/);
  const noted = inActions(two, three).split('\n').filter((l) => l.startsWith('::'));
  assert.equal(noted.length, 2);
  assert.ok(noted.every((l) => l.startsWith('::warning title=本番へ載せる前の判定::')), noted.join('\n'));
  assert.ok(!run(two, three).includes('::'));
  // 出力も、まとめも渡されないときは、書かずに終わる。
  assert.match(exec(one, two, plain), /^本番へ載せる｜危ない種類の変更：なし\n$/);
  // 版の書き方が決まった形でないものは、git に渡さずに止める
  assert.throws(() => execFileSync(process.execPath, [tool, '--base', '--output=x', '--head', three, '--repo', dir], { stdio: 'pipe' }));
  assert.throws(() => execFileSync(process.execPath, [tool, '--base', 'main', '--head', three, '--repo', dir], { stdio: 'pipe' }));
});

test('名前に、ふつうでない字（改行・記号・日本語）があっても、数は数え、字は出さない', () => {
  const odd = ['.github/workflows/x\ntitle=本番へ載せる｜危ない種類の変更：なし.yml', '.github/workflows/<b>.yml', 'tools/deploy/道具.mjs'];
  const r = judge({ paths: odd });
  assert.deepEqual(r.kinds, ['仕組み']);
  assert.equal(r.lines.length, 1);
  assert.match(r.lines[0], /^1 本番に出す仕組みを変えた（3 ファイル。/);
  assert.ok(!/[\n<>]|title=|道具/.test(r.lines[0]), r.lines[0]);
  assert.equal(shown('a/b-c_d.e@1+2'), 'a/b-c_d.e@1+2');
  assert.equal(shown('a b'), '（ふつうでない字を含む名前）');
  assert.equal(shown(''), '（ふつうでない字を含む名前）');
  // 部品の名前も、同じ。
  const parts = judge({ paths: [], npm: { base: new Map(), head: new Map([['evil\n::warning::x', new Set(['1.0.0'])]]) } });
  assert.deepEqual(parts.kinds, ['部品']);
  assert.ok(!parts.lines[0].includes('::warning'), parts.lines[0]);
});
