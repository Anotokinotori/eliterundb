// 受け取った成果物の確かめ（receive.mjs）の試験。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BUILT } from './digest.mjs';
import { RECEIVED, inside, install, main, readReceived } from './receive.mjs';

const TOOL = join(dirname(fileURLToPath(import.meta.url)), 'receive.mjs');

/** 受け取ったフォルダ（from）と、リポジトリの根の代わり（root。apps/web と apps/server だけがある）を、別々の場所に作る。 */
function make(files) {
  const base = mkdtempSync(join(tmpdir(), 'receive-'));
  const from = join(base, 'temp', 'site');
  const root = join(base, 'repo');
  mkdirSync(from, { recursive: true });
  mkdirSync(join(root, 'apps', 'web'), { recursive: true });
  mkdirSync(join(root, 'apps', 'server'), { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(from, name)), { recursive: true });
    writeFileSync(join(from, name), text);
  }
  return { base, from, root };
}

const GOOD = { 'web/dist/index.html': '<p>', 'web/dist/assets/a.js': 'a', 'web/dist/.vite/manifest.json': '{}', 'server/dist/index.js': 'export default {}' };

/** main を、出力を集めて呼ぶ。 */
function run(args, env = {}) {
  const out = [];
  const err = [];
  const code = main(args, { env, log: (t) => out.push(t), error: (t) => err.push(t) });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

/** root の下に、何が置かれたか（場所の一覧）。 */
function placed(root) {
  const out = [];
  const walk = (rel) => {
    for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
      const p = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(p);
      else out.push(p);
    }
  };
  walk('');
  return out.sort();
}

test('受け取る場所は、値をまとめる道具が読む場所と、同じ', () => {
  assert.deepEqual(
    RECEIVED.map(([, dest]) => dest),
    BUILT,
  );
  // 成果物の中の場所は、写す先から、頭の apps/ を取ったもの（upload-artifact は、渡した場所の、共通の親から下を入れる）。
  for (const [src, dest] of RECEIVED) assert.equal(`apps/${src}`, dest);
});

test('決めた形なら、2つのフォルダの下のファイルだけを、同じ中身で置く', () => {
  const { from, root } = make(GOOD);
  const r = run(['--from', from, '--root', root]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /4 ファイル/);
  assert.deepEqual(placed(root), ['apps/server/dist/index.js', 'apps/web/dist/.vite/manifest.json', 'apps/web/dist/assets/a.js', 'apps/web/dist/index.html']);
  assert.equal(readFileSync(join(root, 'apps/web/dist/assets/a.js'), 'utf8'), 'a');
  assert.equal(readFileSync(join(root, 'apps/server/dist/index.js'), 'utf8'), 'export default {}');
});

test('決めた場所の外に物があれば、何も置かずに止まる', () => {
  for (const extra of [
    'server/scripts/wrangler.mjs',
    'server/.env',
    'server/wrangler.jsonc',
    'server/.wrangler/deploy/config.json',
    'server/node_modules/wrangler/package.json',
    'web/public/x',
    'web/index.html',
    'node_modules/wrangler/package.json',
    'package.json',
    'tools/deploy/publish.mjs',
    '.npmrc',
  ]) {
    const { from, root } = make({ ...GOOD, [extra]: 'x' });
    const r = run(['--from', from, '--root', root]);
    assert.equal(r.code, 1, extra);
    assert.match(r.err, /決めた形でないので、載せない/, extra);
    assert.match(r.err, /決めた場所の外の物がある/, extra);
    assert.deepEqual(placed(root), [], extra);
  }
});

test('決めた場所が、欠けている・フォルダでない・空なら、何も置かずに止まる', () => {
  const cases = [
    [{ 'web/dist/index.html': 'x' }, /無い：server/],
    [{ 'server/dist/index.js': 'x' }, /無い：web/],
    [{ 'web/dist/index.html': 'x', 'server/x': 'x' }, /決めた場所の外の物がある|無い：server\/dist/],
    [{ 'web/dist': 'x', 'server/dist/index.js': 'x' }, /フォルダでない：web\/dist/],
    [{ web: 'x', 'server/dist/index.js': 'x' }, /フォルダでない：web/],
    [{}, /無い：web/],
  ];
  for (const [files, want] of cases) {
    const { from, root } = make(files);
    const r = run(['--from', from, '--root', root]);
    assert.equal(r.code, 1, JSON.stringify(files));
    assert.match(r.err, want);
    assert.deepEqual(placed(root), []);
  }
  // フォルダはあるが、ファイルが1つも無い
  const { from, root } = make({ 'web/dist/index.html': 'x' });
  mkdirSync(join(from, 'server', 'dist', 'empty'), { recursive: true });
  const r = run(['--from', from, '--root', root]);
  assert.equal(r.code, 1);
  assert.match(r.err, /ファイルが、1つも無い：server\/dist/);
  assert.deepEqual(placed(root), []);
});

test('リンクがあれば、たどらずに止まる（決めた場所の中でも、途中でも）', (t) => {
  const outside = mkdtempSync(join(tmpdir(), 'receive-out-'));
  writeFileSync(join(outside, 'secret.txt'), 'outside');
  // フォルダを指すリンクは、Windows でも、権限なしに作れる形（junction）で作る。
  const link = (target, path) => symlinkSync(target, path, 'junction');
  const cases = [
    ['決めた場所の中の、フォルダを指すリンク', (from) => link(outside, join(from, 'web', 'dist', 'linked'))],
    ['決めた場所そのものが、リンク', (from) => link(outside, join(from, 'server', 'dist')), { 'web/dist/index.html': 'x' }],
    ['途中のフォルダが、リンク', (from) => link(outside, join(from, 'server')), { 'web/dist/index.html': 'x' }],
    // ファイルを指すリンクは、作れる所（Linux の CI）でだけ走る。
    ['決めた場所の中の、ファイルを指すリンク', (from) => symlinkSync(join(outside, 'secret.txt'), join(from, 'web', 'dist', 'linked.txt'), 'file')],
  ];
  let ran = 0;
  for (const [name, plant, files = GOOD] of cases) {
    const { from, root } = make(files);
    try {
      plant(from);
    } catch {
      continue; // リンクを作れない所では、この場合を飛ばす
    }
    ran++;
    const r = run(['--from', from, '--root', root]);
    assert.equal(r.code, 1, name);
    assert.match(r.err, /決めた形でないので、載せない/, name);
    assert.deepEqual(placed(root), [], name);
  }
  if (!ran) t.skip('この場所では、リンクを作れない');
});

test('受け取るフォルダそのものがリンクなら、止まる', (t) => {
  const { base, from, root } = make(GOOD);
  const linked = join(base, 'temp', 'site-link');
  try {
    symlinkSync(from, linked, 'junction');
  } catch {
    t.skip('この場所では、リンクを作れない');
    return;
  }
  const r = run(['--from', linked, '--root', root]);
  assert.equal(r.code, 1);
  assert.match(r.err, /受け取ったフォルダが、無いか、フォルダでない/);
  assert.deepEqual(placed(root), []);
  // リンクでない、もとのフォルダなら、置ける（止まったのは、リンクのため）。
  assert.equal(run(['--from', from, '--root', root]).code, 0);
});

test('写す先が前からあれば、上書きせずに止まる', () => {
  for (const dest of ['apps/web/dist', 'apps/server/dist']) {
    const { from, root } = make(GOOD);
    mkdirSync(join(root, dest), { recursive: true });
    writeFileSync(join(root, dest, 'old.txt'), 'old');
    const r = run(['--from', from, '--root', root]);
    assert.equal(r.code, 1, dest);
    assert.match(r.err, /写す先が、前からある/, dest);
    assert.deepEqual(placed(root), [`${dest}/old.txt`], dest);
  }
  // 写す先の親（apps/web）が無い
  const { from, root } = make(GOOD);
  const bare = join(root, '..', 'bare');
  mkdirSync(join(bare, 'apps', 'server'), { recursive: true });
  const r = run(['--from', from, '--root', bare]);
  assert.equal(r.code, 1);
  assert.match(r.err, /写す先の親が、無いか、フォルダでない/);
  assert.equal(existsSync(join(bare, 'apps', 'server', 'dist')), false);
});

test('受け取るフォルダが、リポジトリの中にあれば、止まる', () => {
  const { root } = make({});
  for (const rel of ['apps', 'apps/site', 'site', '.']) {
    const from = join(root, rel);
    mkdirSync(join(from, 'web', 'dist'), { recursive: true });
    mkdirSync(join(from, 'server', 'dist'), { recursive: true });
    writeFileSync(join(from, 'web', 'dist', 'index.html'), 'x');
    writeFileSync(join(from, 'server', 'dist', 'index.js'), 'x');
    const r = run(['--from', from, '--root', root]);
    assert.equal(r.code, 1, rel);
    assert.match(r.err, /リポジトリの外にします/, rel);
  }
  assert.equal(inside('/a/b', '/a/b'), true);
  assert.equal(inside('/a/b', '/a/b/c'), true);
  assert.equal(inside('/a/b', '/a/b/../b/c'), true);
  assert.equal(inside('/a/b', '/a/b/..x'), true); // 名前が .. で始まるだけのフォルダは、中
  assert.equal(inside('/a/b', '/a/bc'), false);
  assert.equal(inside('/a/b', '/a'), false);
  assert.equal(inside('/a/b', '/x/y'), false);
});

test('受け取ったフォルダが無い・使い方が違う', () => {
  const { base, root } = make({});
  const r = run(['--from', join(base, 'nothing'), '--root', root]);
  assert.equal(r.code, 1);
  assert.match(r.err, /受け取ったフォルダが、無いか、フォルダでない/);
  assert.equal(run([]).code, 2);
  assert.equal(run(['--from']).code, 2);
  assert.equal(run(['--from', 'x', '--root']).code, 2);
});

test('止まるときは、GitHub Actions の中でだけ、注記の行も出す。ふつうでない字の名前は、そのまま出さない', () => {
  const { from, root } = make(GOOD);
  writeFileSync(join(from, 'server', 'ev il;x'), 'x');
  const quiet = run(['--from', from, '--root', root]);
  assert.equal(quiet.code, 1);
  assert.equal(quiet.out, '');
  const loud = run(['--from', from, '--root', root], { GITHUB_ACTIONS: 'true' });
  assert.equal(loud.code, 1);
  assert.match(loud.out, /^::error::受け取ったものが、決めた形でないので、載せない/);
  assert.match(loud.out, /（ふつうでない字を含む名前）/);
  assert.doesNotMatch(loud.out, /ev il/);
});

test('readReceived と install：確かめた一覧のファイルだけを写す', () => {
  const { from, root } = make(GOOD);
  const got = readReceived(from);
  assert.deepEqual(got.problems, []);
  assert.deepEqual(got.files, ['server/dist/index.js', 'web/dist/.vite/manifest.json', 'web/dist/assets/a.js', 'web/dist/index.html']);
  // 確かめたあとに足された物は、一覧に無いので、写さない
  writeFileSync(join(from, 'server', 'late.mjs'), 'x');
  writeFileSync(join(from, 'web', 'dist', 'late.js'), 'x');
  assert.equal(install(from, root, got.files), 4);
  assert.equal(placed(root).some((p) => p.includes('late')), false);
});

test('道具として走らせる：置けば 0、決めた形でなければ 1、使い方が違えば 2', () => {
  const ok = make(GOOD);
  const a = spawnSync(process.execPath, [TOOL, '--from', ok.from, '--root', ok.root], { encoding: 'utf8' });
  assert.equal(a.status, 0, a.stderr);
  assert.deepEqual(placed(ok.root).length, 4);
  const bad = make({ ...GOOD, 'server/scripts/wrangler.mjs': 'x' });
  const b = spawnSync(process.execPath, [TOOL, '--from', bad.from, '--root', bad.root], { encoding: 'utf8' });
  assert.equal(b.status, 1);
  assert.deepEqual(placed(bad.root), []);
  const c = spawnSync(process.execPath, [TOOL], { encoding: 'utf8' });
  assert.equal(c.status, 2);
  // --root を付けなければ、道具のあるリポジトリが根。その中のフォルダは、受け取らない。
  const d = spawnSync(process.execPath, [TOOL, '--from', join(dirname(TOOL), '..', '..', 'apps')], { encoding: 'utf8' });
  assert.equal(d.status, 1);
  assert.match(d.stderr, /リポジトリの外にします/);
});
