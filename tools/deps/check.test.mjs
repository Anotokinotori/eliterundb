// 部品の入れ方の確かめ（tools/deps/）の試験。 node --test "tools/deps/*.test.mjs"
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkLock, checkNpmrc, expandWorkspaces, INSTALL_SCRIPTS_OK, nameFromKey, resolveFrom, tarballUrl, trackedProblems } from './lockfile.mjs';

const tool = join(dirname(fileURLToPath(import.meta.url)), 'check.mjs');
const SHA = 'sha512-' + 'A'.repeat(86) + '==';

const pkg = (name, version, extra = {}) => ({ version, resolved: tarballUrl(name, version), integrity: SHA, ...extra });
/** 見本：根と、ワークスペース1つ（apps/web）と、部品2つ。 */
function sample() {
  return {
    lock: {
      lockfileVersion: 3,
      packages: {
        '': { name: 'root', workspaces: ['apps/*'] },
        'apps/web': { name: '@eliterundb/web' },
        'node_modules/@eliterundb/web': { resolved: 'apps/web', link: true },
        'node_modules/react': pkg('react', '19.3.1'),
        'node_modules/@types/react': pkg('@types/react', '19.3.3'),
        'apps/web/node_modules/react': pkg('react', '19.0.0'),
      },
    },
    manifests: [
      { path: 'package.json', json: { name: 'root', devDependencies: { typescript: '7.0.2' } } },
      { path: 'apps/web/package.json', json: { name: '@eliterundb/web', dependencies: { react: '19.3.1' } } },
    ],
  };
}
const problemsOf = (s) => checkLock(s.lock, s.manifests).problems;

test('見本は通る', () => {
  assert.deepEqual(problemsOf(sample()), []);
});

test('名前と場所の読み方', () => {
  assert.equal(nameFromKey('node_modules/a/node_modules/@s/b'), '@s/b');
  assert.equal(tarballUrl('@s/b', '1.0.0'), 'https://registry.npmjs.org/@s/b/-/b-1.0.0.tgz');
});

test('登録所の外・別の部品・別の版を指す場所は止める', () => {
  for (const resolved of [
    'https://evil.example.com/react/-/react-19.3.1.tgz',
    'https://registry.npmjs.org/evil/-/evil-1.0.0.tgz',
    'https://registry.npmjs.org/react/-/react-19.3.0.tgz',
    'git+https://github.com/example/react.git#abc',
    'file:../react',
    undefined,
  ]) {
    const s = sample();
    s.lock.packages['node_modules/react'].resolved = resolved;
    assert.match(problemsOf(s).join('\n'), /取ってくる場所/, String(resolved));
  }
});

test('別名（npm:）で入れた部品は、頼る側がその名前で指しているときだけ通し、本当の名前の場所で見る', () => {
  const s = sample();
  s.lock.packages['node_modules/alias'] = pkg('react', '19.3.1', { name: 'react' });
  // どこからも、その別名で頼られていない
  assert.match(problemsOf(s).join('\n'), /別名で頼っている所がありません/);
  const dependant = s.lock.packages['node_modules/@types/react'];
  dependant.dependencies = { alias: 'npm:react@^19.0.0' };
  assert.deepEqual(problemsOf(s), []);
  // 頼る側が指す名前と、置かれた部品の本当の名前が違う
  for (const spec of ['npm:other@^19.0.0', '^19.0.0', 'npm:@s/react@^19.0.0', 'npm:react']) {
    dependant.dependencies = { alias: spec };
    assert.match(problemsOf(s).join('\n'), /本当の名前（react）が合いません/, spec);
  }
  // 名前つきの範囲（@s/b）の別名
  s.lock.packages['node_modules/alias'] = pkg('@s/b', '1.0.0', { name: '@s/b' });
  dependant.dependencies = { alias: 'npm:@s/b@1.0.0' };
  assert.deepEqual(problemsOf(s), []);
  // 場所は、本当の名前で見る
  s.lock.packages['node_modules/alias'].resolved = tarballUrl('alias', '1.0.0');
  assert.match(problemsOf(s).join('\n'), /取ってくる場所/);

  // 頼る側は別名で指しているのに、置かれた部品は別名ではない
  const t = sample();
  t.lock.packages['node_modules/@types/react'].dependencies = { react: 'npm:other@19.3.1' };
  assert.match(problemsOf(t).join('\n'), /本当の名前（react）が合いません/);
  // 根とワークスペースから頼る場合も同じ
  const u = sample();
  u.lock.packages['node_modules/react'] = pkg('other', '19.3.1', { name: 'other' });
  u.lock.packages[''].dependencies = { react: '19.3.1' };
  assert.match(problemsOf(u).join('\n'), /「根」の dependencies「react」（19\.3\.1）と、置かれた部品「node_modules\/react」の本当の名前（other）が合いません/);
  const w = sample();
  w.lock.packages['apps/web/node_modules/react'] = pkg('other', '19.0.0', { name: 'other' });
  w.lock.packages['apps/web'].dependencies = { react: '19.0.0' };
  assert.match(problemsOf(w).join('\n'), /「apps\/web」の dependencies「react」/);
});

test('版が読めない部品は止める（場所の組み立てに、版の文字列を使うため）', () => {
  const s = sample();
  const v = '1.0.0/../../evil/-/evil-1.0.0';
  s.lock.packages['node_modules/react'] = { version: v, resolved: tarballUrl('react', v), integrity: SHA };
  assert.match(problemsOf(s).join('\n'), /版（.*）が読めません/);
});

test('sha512 のハッシュが無い・別の種類のものは止める', () => {
  for (const integrity of [undefined, 'sha1-abc=', '']) {
    const s = sample();
    s.lock.packages['node_modules/react'].integrity = integrity;
    assert.match(problemsOf(s).join('\n'), /integrity/, String(integrity));
  }
});

test('入れるときのスクリプトは、通した一覧のものだけ', () => {
  const s = sample();
  s.lock.packages['node_modules/react'].hasInstallScript = true;
  assert.match(problemsOf(s).join('\n'), /スクリプト/);
  const ok = sample();
  ok.lock.packages['node_modules/fsevents'] = pkg('fsevents', '2.3.3', { hasInstallScript: true, optional: true });
  const r = checkLock(ok.lock, ok.manifests);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.stats.installScripts, ['fsevents']);
});

test('通した一覧は、確かめた部品だけ。名前が似ているだけの部品は通さない', () => {
  assert.deepEqual([...INSTALL_SCRIPTS_OK.keys()].sort(), ['esbuild', 'fsevents', 'workerd']);
  for (const [name, version] of [['esbuild', '0.28.2'], ['workerd', '1.20261127.1']]) {
    const s = sample();
    s.lock.packages[`node_modules/${name}`] = pkg(name, version, { hasInstallScript: true });
    const r = checkLock(s.lock, s.manifests);
    assert.deepEqual(r.problems, [], name);
    assert.deepEqual(r.stats.installScripts, [name]);
  }
  // 名前が似ているだけの部品・名前つきの範囲の同じ名前は、通さない
  for (const name of ['esbuild-wasm', '@esbuild/linux-x64', '@cloudflare/workerd-linux-64', 'workerd2']) {
    const s = sample();
    s.lock.packages[`node_modules/${name}`] = pkg(name, '1.0.0', { hasInstallScript: true });
    assert.match(problemsOf(s).join('\n'), /スクリプト/, name);
  }
});

test('通した一覧は、本当の名前で見る（通した名前の場所に、別の部品を別名で置いても、通さない）', () => {
  // esbuild という場所に、別の部品（react）を別名で置く。頼る側も、その別名で指している。
  const s = sample();
  s.lock.packages['node_modules/esbuild'] = pkg('react', '19.3.1', { name: 'react', hasInstallScript: true });
  s.lock.packages['node_modules/@types/react'].dependencies = { esbuild: 'npm:react@^19.0.0' };
  assert.match(problemsOf(s).join('\n'), /「node_modules\/esbuild」（react@19\.3\.1）：入れるときに動くスクリプト/);
  // 逆：別名の場所に置いた、通した部品（本当の名前が esbuild）は、通る。
  const ok = sample();
  ok.lock.packages['node_modules/bundler'] = pkg('esbuild', '0.28.2', { name: 'esbuild', hasInstallScript: true });
  ok.lock.packages['node_modules/@types/react'].dependencies = { bundler: 'npm:esbuild@^0.28.0' };
  const r = checkLock(ok.lock, ok.manifests);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.stats.installScripts, ['esbuild']);
});

test('親の中に入って届く印（inBundle）の付いた部品は、親の束のハッシュで照らせる形だけを通す', () => {
  const parent = 'node_modules/react';
  const child = `${parent}/node_modules/inner`;
  const bundled = (change = () => {}) => {
    const s = sample();
    s.lock.packages[parent].bundleDependencies = ['inner'];
    s.lock.packages[child] = { version: '1.0.0', inBundle: true };
    change(s.lock.packages);
    return s;
  };
  const ok = checkLock(bundled().lock, bundled().manifests);
  assert.deepEqual(ok.problems, []);
  assert.deepEqual(ok.stats.bundled, [child]);

  const bad = {
    '別の場所から取る': (p) => { p[child].resolved = 'https://evil.example.com/x.tgz'; },
    '登録所から取る': (p) => { p[child].resolved = tarballUrl('inner', '1.0.0'); },
    'ハッシュだけがある': (p) => { p[child].integrity = pkg('inner', '1.0.0').integrity; },
    '別名': (p) => { p[child].name = 'other'; },
    '親の一覧に名前が無い': (p) => { p[parent].bundleDependencies = ['else']; },
    '親に一覧が無い': (p) => { delete p[parent].bundleDependencies; },
    '親の一覧が、名前の並びでない': (p) => { p[parent].bundleDependencies = true; },
    '親も、中に入って届く': (p) => {
      p[`${child}/node_modules/deep`] = { version: '1.0.0', inBundle: true };
      p[child].bundleDependencies = ['deep'];
    },
    '親が、ワークスペースへのリンク': (p) => {
      p['node_modules/linked'] = { resolved: 'apps/web', link: true, bundleDependencies: ['inner'] };
      p['node_modules/linked/node_modules/inner'] = { version: '1.0.0', inBundle: true };
    },
    '親が、一覧に無い': (p) => {
      p['node_modules/ghost/node_modules/inner'] = { version: '1.0.0', inBundle: true };
    },
    '印の値が読めない': (p) => { p[child].inBundle = false; },
    '版が読めない': (p) => { p[child].version = '^1.0.0'; },
  };
  for (const [why, change] of Object.entries(bad)) assert.match(problemsOf(bundled(change)).join('\n'), /inBundle/, why);

  // 根に置かれた部品と、ワークスペースのすぐ下の部品には、中に入れて届ける親がいない。
  for (const key of ['node_modules/react', 'apps/web/node_modules/inner']) {
    const s = sample();
    s.lock.packages[key] = { version: '1.0.0', inBundle: true };
    assert.match(problemsOf(s).join('\n'), /中に入れて届ける親がいない/, key);
  }
  // スクリプトの印も、一緒に見る
  assert.match(problemsOf(bundled((p) => { p[child].hasInstallScript = true; })).join('\n'), /スクリプト/);
});

test('名前が読めない部品は止める（場所の組み立てに、名前を使うため）', () => {
  for (const name of ['scheduler/../evil', '../evil', '@s/../evil', '.hidden', '@/x', 'a b', 7]) {
    const s = sample();
    s.lock.packages['node_modules/alias'] = { ...pkg('react', '19.3.1'), name };
    s.lock.packages['node_modules/@types/react'].dependencies = { alias: `npm:${name}@19.3.1` };
    assert.match(problemsOf(s).join('\n'), /部品の名前（.*）が読めません/, String(name));
  }
  const t = sample();
  t.lock.packages['node_modules/a/../b'] = pkg('b', '1.0.0');
  assert.match(problemsOf(t).join('\n'), /部品の名前（.*）が読めません/);
  // 置かれた名前が読めなければ、本当の名前が書いてあっても止める
  const t2 = sample();
  t2.lock.packages['node_modules/a/../b'] = { ...pkg('b', '1.0.0'), name: 'b' };
  assert.match(problemsOf(t2).join('\n'), /部品の名前（.*）が読めません/);
  // 昔の部品にある、大文字の名前は通す
  const u = sample();
  u.lock.packages['node_modules/JSONStream'] = pkg('JSONStream', '1.3.5');
  assert.deepEqual(problemsOf(u), []);
});

test('.npmrc に書けるのは、入れる場所を変えない設定だけ', () => {
  assert.deepEqual(checkNpmrc('.npmrc', '# 注釈\n; 注釈\n\nsave-exact=true\r\nengine-strict = false\nyes=false\n'), []);
  for (const line of [
    'registry=http://127.0.0.1:5991/',
    '@s:registry=https://example.com/',
    'replace-registry-host=never',
    'ignore-scripts=false',
    '//registry.npmjs.org/:_authToken=x',
    'registry',
    '"registry"=http://127.0.0.1:5991/',
    '[section]',
    'save-exact=${X}',
    'save-exact=true registry=http://127.0.0.1:5991/',
    'save-exact[]=true',
    'xsave-exact=true',
    'yes=true', // 尋ねずに、取って走らせる
    'yes=',
  ]) {
    assert.match(checkNpmrc('.npmrc', `save-exact=true\r\n${line}\n`).join('\n'), /2 行め：この行/, line);
  }
  // npm は、CR だけでも行を区切る。CR のあとに書いた設定も、注釈の行の中の CR のあとも、見る。
  const cr = String.fromCharCode(13);
  assert.match(checkNpmrc('.npmrc', `save-exact=true${cr}registry=http://127.0.0.1:5991/\n`).join('\n'), /2 行め：この行.*registry/);
  assert.match(checkNpmrc('.npmrc', `# 注釈${cr}registry=http://127.0.0.1:5991/\n`).join('\n'), /2 行め：この行.*registry/);
  assert.deepEqual(checkNpmrc('.npmrc', `# 注釈${cr}save-exact=true${cr}`), []);
});

test('リンクは、リポジトリの中のワークスペースだけ', () => {
  for (const resolved of ['../outside', 'apps/..', 'tools/x', 'apps/web/../../x', '/abs/path']) {
    const s = sample();
    s.lock.packages['node_modules/@eliterundb/web'].resolved = resolved;
    assert.match(problemsOf(s).join('\n'), /リンクの先/, resolved);
  }
  const s = sample();
  s.lock.packages['node_modules/other'] = { resolved: 'apps/web', link: true };
  assert.match(problemsOf(s).join('\n'), /リンクの名前/);
});

test('ワークスペースの名前は、決めた範囲だけ。登録所の部品は、その範囲の名前にしない（名前の場所の入れ替えを止める）', () => {
  // 登録所の部品（wrangler）の名前の場所に、ワークスペースを置く形
  const s = sample();
  s.lock.packages['packages/wrangler'] = { name: 'wrangler', version: '4.169.1' };
  s.lock.packages['node_modules/wrangler'] = { resolved: 'packages/wrangler', link: true };
  s.manifests.push({ path: 'packages/wrangler/package.json', json: { name: 'wrangler', version: '4.169.1' } });
  assert.match(problemsOf(s).join('\n'), /packages\/wrangler\/package\.json：ワークスペースの名前（wrangler）は、@eliterundb\/ で始めます/);
  for (const name of ['react', '@cloudflare/x', '@eliterundbx/web', '@eliterundb/', '@eliterundb/../x', undefined]) {
    const t = sample();
    t.manifests[1].json.name = name;
    assert.match(problemsOf(t).join('\n'), /ワークスペースの名前/, String(name));
  }
  // ワークスペースの名前の場所に、登録所の部品を置く形（別名も）
  const u = sample();
  u.lock.packages['node_modules/@eliterundb/core'] = pkg('@eliterundb/core', '1.0.0');
  assert.match(problemsOf(u).join('\n'), /「node_modules\/@eliterundb\/core」：@eliterundb\/ の名前は、ワークスペースのためのもの/);
  const v = sample();
  v.lock.packages['node_modules/@eliterundb/core'] = { ...pkg('left-pad', '1.3.0'), name: 'left-pad' };
  v.manifests[0].json.devDependencies['@eliterundb/core'] = 'npm:left-pad@1.3.0';
  v.lock.packages[''].devDependencies = { '@eliterundb/core': 'npm:left-pad@1.3.0' };
  assert.match(problemsOf(v).join('\n'), /@eliterundb\/ の名前は、ワークスペースのためのもの/);
  // 本当の名前が、その範囲の部品を、別の名前の場所に置く形
  const w = sample();
  w.lock.packages['node_modules/core'] = { ...pkg('@eliterundb/core', '1.0.0'), name: '@eliterundb/core' };
  w.manifests[0].json.devDependencies.core = 'npm:@eliterundb/core@1.0.0';
  w.lock.packages[''].devDependencies = { core: 'npm:@eliterundb/core@1.0.0' };
  assert.match(problemsOf(w).join('\n'), /「node_modules\/core」：@eliterundb\/ の名前は、ワークスペースのためのもの/);
  assert.deepEqual(problemsOf(sample()), []);
});

test('ワークスペースの行の場所と、取ってくる場所', () => {
  const s = sample();
  s.lock.packages['tools/x'] = { name: 'x' };
  assert.match(problemsOf(s).join('\n'), /ワークスペースの場所/);
  const t = sample();
  t.lock.packages['apps/web'].resolved = 'https://registry.npmjs.org/x/-/x-1.0.0.tgz';
  assert.match(problemsOf(t).join('\n'), /ワークスペースの行/);
});

test('package.json の版は、範囲で書かない（ワークスペースどうしは除く）', () => {
  for (const spec of ['^19.3.1', '~19.3.1', '19.x', 'latest', '*', '>=19', 'npm:react@19.3.1', 'github:x/y']) {
    const s = sample();
    s.manifests[1].json.dependencies.react = spec;
    assert.match(problemsOf(s).join('\n'), /範囲ではなく/, spec);
  }
  const s = sample();
  s.manifests[0].json.devDependencies['@eliterundb/web'] = '*';
  s.manifests[1].json.devDependencies = { vite: '8.4.0-beta.2' };
  assert.deepEqual(problemsOf(s), []);
});

test('頼る部品の探し方（近い node_modules から上へ）', () => {
  const p = { 'node_modules/a': {}, 'node_modules/a/node_modules/b': {}, 'node_modules/b': {}, 'apps/web/node_modules/c': {} };
  assert.equal(resolveFrom(p, 'node_modules/a', 'b'), 'node_modules/a/node_modules/b');
  assert.equal(resolveFrom(p, 'node_modules/x/node_modules/y', 'b'), 'node_modules/b');
  assert.equal(resolveFrom(p, 'node_modules/a/node_modules/z', 'b'), 'node_modules/a/node_modules/b');
  assert.equal(resolveFrom(p, 'apps/web', 'c'), 'apps/web/node_modules/c');
  assert.equal(resolveFrom(p, 'apps/web', 'a'), 'node_modules/a');
  assert.equal(resolveFrom(p, '', 'c'), null);
});

test('頼る部品（任意の、各 OS の形を含む）がロックファイルに欠けていれば止める', () => {
  const s = sample();
  s.lock.packages['node_modules/react'].optionalDependencies = { 'react-linux-x64': '19.3.1' };
  assert.match(problemsOf(s).join('\n'), /optionalDependencies「react-linux-x64」が、ロックファイルにありません/);
  s.lock.packages['node_modules/react-linux-x64'] = pkg('react-linux-x64', '19.3.1', { optional: true, os: ['linux'] });
  assert.deepEqual(problemsOf(s), []);

  const t = sample();
  t.lock.packages['node_modules/@types/react'].dependencies = { csstype: '3.0.0' };
  assert.match(problemsOf(t).join('\n'), /dependencies「csstype」/);

  // 根とワークスペースは、devDependencies も入るので見る。部品の devDependencies は入らないので見ない。
  const u = sample();
  u.lock.packages['apps/web'].devDependencies = { vite: '8.4.0' };
  assert.match(problemsOf(u).join('\n'), /「apps\/web」の devDependencies「vite」/);
  u.lock.packages[''].devDependencies = { typescript: '7.0.2' };
  assert.match(problemsOf(u).join('\n'), /「根」の devDependencies「typescript」/);
  const v = sample();
  v.lock.packages['node_modules/react'].devDependencies = { jest: '1.0.0' };
  assert.deepEqual(problemsOf(v), []);
});

test('任意（optional）と peer の両方の印が付いた部品は止める（npm が次の npm install で消した形）', () => {
  const s = sample();
  s.lock.packages['node_modules/react'].optional = true;
  assert.deepEqual(problemsOf(s), []);
  s.lock.packages['node_modules/react'].peer = true;
  assert.match(problemsOf(s).join('\n'), /optional）と peer/);
});

test('ロックファイルの形が違えば止める', () => {
  const s = sample();
  s.lock.lockfileVersion = 2;
  assert.match(problemsOf(s).join('\n'), /lockfileVersion/);
  assert.match(checkLock({ lockfileVersion: 3 }, []).problems.join('\n'), /packages/);
});

test('workspaces の読み方', () => {
  const dirs = { apps: ['web', 'server', 'empty'], packages: [] };
  const list = (d) => dirs[d] ?? [];
  const has = (p) => p !== 'apps/empty';
  assert.deepEqual(expandWorkspaces(['apps/*', 'packages/*'], list, has), { dirs: ['apps/server', 'apps/web'], problems: [] });
  assert.match(expandWorkspaces(['apps/**'], list, has).problems.join('\n'), /読めない書き方/);
  assert.match(expandWorkspaces(['tools/*'], () => ['x'], () => true).problems.join('\n'), /apps\/ か packages\//);
  assert.match(expandWorkspaces(['apps/empty'], list, has).problems.join('\n'), /package\.json がありません/);
});

test('道具：今のリポジトリで通る。一時のリポジトリで、悪いロックファイルを止め、無いファイルは読めないとして止める', () => {
  assert.equal(spawnSync(process.execPath, [tool], { encoding: 'utf8' }).status, 0);

  /** 一時のフォルダを、Git のリポジトリにする（道具は、Git に入っているファイルの一覧を読む）。add：Git に入れる場所。 */
  const git = (d, ...a) => {
    const r = spawnSync('git', ['-C', d, ...a], { encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${a.join(' ')}：${r.stderr}`);
  };
  const dir = mkdtempSync(join(tmpdir(), 'deps-'));
  git(dir, 'init', '-q');
  const s = sample();
  mkdirSync(join(dir, 'apps', 'web'), { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ ...s.manifests[0].json, workspaces: ['apps/*', 'packages/*'] }));
  writeFileSync(join(dir, 'apps', 'web', 'package.json'), JSON.stringify(s.manifests[1].json));
  const run = () => spawnSync(process.execPath, [tool, '--root', dir], { encoding: 'utf8' });
  assert.equal(run().status, 2); // ロックファイルが無い
  writeFileSync(join(dir, 'package-lock.json'), JSON.stringify(s.lock));
  const ok = run();
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  // .npmrc：根のものは、書けるものだけ。ワークスペースには置かない。
  writeFileSync(join(dir, '.npmrc'), 'save-exact=true\n');
  assert.equal(run().status, 0);
  const make = (files, { repo = true, add = [] } = {}) => {
    const d = mkdtempSync(join(tmpdir(), 'deps-'));
    mkdirSync(join(d, 'apps', 'web'), { recursive: true });
    writeFileSync(join(d, 'package.json'), JSON.stringify({ ...s.manifests[0].json, workspaces: ['apps/*', 'packages/*'] }));
    writeFileSync(join(d, 'apps', 'web', 'package.json'), JSON.stringify(s.manifests[1].json));
    writeFileSync(join(d, 'package-lock.json'), JSON.stringify(s.lock));
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(d, rel)), { recursive: true });
      writeFileSync(join(d, rel), text);
    }
    if (repo) git(d, 'init', '-q');
    for (const rel of add) git(d, 'add', '-f', '--', rel);
    // 一時のフォルダより上の Git のリポジトリは、探させない。
    return spawnSync(process.execPath, [tool, '--root', d], { encoding: 'utf8', env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(d) } });
  };
  const nested = make({ 'apps/web/.npmrc': 'save-exact=true\n' });
  assert.equal(nested.status, 1);
  assert.match(nested.stderr, /apps\/web\/\.npmrc/);
  const rc = make({ '.npmrc': 'registry=http://127.0.0.1:5991/\n' });
  assert.equal(rc.status, 1);
  assert.match(rc.stderr, /registry/);
  // npm が package-lock.json より先に使うロックファイルは、根にもワークスペースにも置かない（中身が同じでも）。
  const shadow = make({ 'npm-shrinkwrap.json': JSON.stringify(s.lock) });
  assert.equal(shadow.status, 1, shadow.stdout + shadow.stderr);
  assert.match(shadow.stderr, /- npm-shrinkwrap\.json：このファイルは置きません/);
  const shadowNested = make({ 'apps/web/npm-shrinkwrap.json': '{}' });
  assert.equal(shadowNested.status, 1);
  assert.match(shadowNested.stderr, /- apps\/web\/npm-shrinkwrap\.json：このファイルは置きません/);
  // node_modules の下の物は、Git に入れない（ワークスペースでない途中のフォルダのものは、npm ci が消さない）。
  const planted = { 'apps/node_modules/wrangler/package.json': '{"name":"wrangler","version":"0.0.0"}' };
  const tracked = make(planted, { add: ['apps/node_modules/wrangler/package.json'] });
  assert.equal(tracked.status, 1, tracked.stdout + tracked.stderr);
  assert.match(tracked.stderr, /- apps\/node_modules\/wrangler\/package\.json：node_modules の下の物は、Git に入れません（1 ファイル）/);
  // Git に入れていなければ（入れた部品が、手元にあるだけなら）、通る。
  assert.equal(make(planted).status, 0);
  // Git のリポジトリでなければ、読めないとして止まる（通さない）。
  const noRepo = make({}, { repo: false });
  assert.equal(noRepo.status, 2, noRepo.stdout + noRepo.stderr);
  assert.match(noRepo.stderr, /Git に入っているファイルの一覧を読めません/);
  // Git のリポジトリの、根でないフォルダを根として渡しても、止まる（一覧の場所が、根からの場所とずれる）。
  const outer = mkdtempSync(join(tmpdir(), 'deps-'));
  git(outer, 'init', '-q');
  const inner = join(outer, 'inner');
  mkdirSync(join(inner, 'apps', 'web'), { recursive: true });
  writeFileSync(join(inner, 'package.json'), JSON.stringify({ ...s.manifests[0].json, workspaces: ['apps/*', 'packages/*'] }));
  writeFileSync(join(inner, 'apps', 'web', 'package.json'), JSON.stringify(s.manifests[1].json));
  writeFileSync(join(inner, 'package-lock.json'), JSON.stringify(s.lock));
  const ceiling = { ...process.env, GIT_CEILING_DIRECTORIES: dirname(outer) };
  const sub = spawnSync(process.execPath, [tool, '--root', inner], { encoding: 'utf8', env: ceiling });
  assert.equal(sub.status, 2, sub.stdout + sub.stderr);
  assert.match(sub.stderr, /Git に入っているファイルの一覧を読めません（Git のリポジトリの根で走らせます）/);
  // 同じ中身でも、根として渡せば通る（上で止まったのが、根でないことによる、と分かる）。
  const top = mkdtempSync(join(tmpdir(), 'deps-'));
  git(top, 'init', '-q');
  mkdirSync(join(top, 'apps', 'web'), { recursive: true });
  for (const f of ['package.json', 'apps/web/package.json', 'package-lock.json']) writeFileSync(join(top, f), readFileSync(join(inner, f)));
  const whole = spawnSync(process.execPath, [tool, '--root', top], { encoding: 'utf8', env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(top) } });
  assert.equal(whole.status, 0, whole.stdout + whole.stderr);

  s.lock.packages['node_modules/react'].resolved = 'https://evil.example.com/react.tgz';
  writeFileSync(join(dir, 'package-lock.json'), JSON.stringify(s.lock));
  const bad = run();
  assert.equal(bad.status, 1, bad.stdout + bad.stderr);
  assert.match(bad.stderr, /取ってくる場所/);
  writeFileSync(join(dir, 'package-lock.json'), '{');
  assert.equal(run().status, 2);
});

test('Git に入れない場所：node_modules の段を持つ場所（どのフォルダでも・大文字と小文字を分けずに）', () => {
  assert.deepEqual(trackedProblems(['package.json', 'apps/web/src/main.tsx', 'docs/node_modules.md', 'apps/web/src/node_modules_list.ts', 'tools/x/my_node_modules/a.js']), []);
  for (const p of ['node_modules/a/index.js', 'apps/node_modules/wrangler/package.json', 'apps/server/src/node_modules/hono/index.js', 'tools/deploy/node_modules/x.mjs', 'apps/Node_Modules/x/y.js', 'apps/node_modules']) {
    const got = trackedProblems(['package.json', p]);
    assert.equal(got.length, 1, p);
    assert.match(got[0], /node_modules の下の物は、Git に入れません（1 ファイル）/, p);
  }
  // 多いときは、数と、はじめの3つ。ふつうでない字の場所は、字を出さない。
  const many = trackedProblems(['d/node_modules/4', 'a/node_modules/1', 'c/node_modules/3', 'b/node_modules/2', 'e/node_modules/5']);
  assert.match(many[0], /^a\/node_modules\/1・b\/node_modules\/2・c\/node_modules\/3 ほか 2：.*（5 ファイル）/);
  assert.match(trackedProblems(['apps/node_modules/x\n- y']).join(), /^（ふつうでない字を含む場所）：/);
});
