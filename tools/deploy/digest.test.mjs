import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { digest, listFiles } from './digest.mjs';

function tree(files) {
  const root = mkdtempSync(join(tmpdir(), 'erd-digest-'));
  for (const [p, body] of Object.entries(files)) {
    mkdirSync(join(root, p, '..'), { recursive: true });
    writeFileSync(join(root, p), body);
  }
  return root;
}
const BASE = { 'apps/web/dist/index.html': '<div id="root"></div>', 'apps/web/dist/.vite/license.md': 'x', 'apps/web/dist/assets/a.js': '1', 'apps/server/dist/index.js': 'export default {}' };

test('同じ中身なら同じ値。ドットで始まるフォルダの中も数える', () => {
  const a = digest(tree(BASE));
  const b = digest(tree(BASE));
  assert.equal(a.value, b.value);
  assert.equal(a.count, 4);
  assert.deepEqual(listFiles(tree(BASE)), ['apps/server/dist/index.js', 'apps/web/dist/.vite/license.md', 'apps/web/dist/assets/a.js', 'apps/web/dist/index.html']);
});

test('中身が1バイト違う・ファイルが増える・減る・名前が変わると、値が変わる', () => {
  const want = digest(tree(BASE)).value;
  assert.notEqual(digest(tree({ ...BASE, 'apps/server/dist/index.js': 'export default {} ' })).value, want);
  assert.notEqual(digest(tree({ ...BASE, 'apps/web/dist/extra.js': '' })).value, want);
  const { 'apps/web/dist/assets/a.js': _gone, ...less } = BASE;
  assert.notEqual(digest(tree(less)).value, want);
  assert.notEqual(digest(tree({ ...less, 'apps/web/dist/assets/b.js': '1' })).value, want);
});

test('組み立てたフォルダが無い・空なら、止まる', () => {
  assert.throws(() => digest(tree({ 'apps/web/dist/index.html': 'x' })));
  const root = tree({});
  mkdirSync(join(root, 'apps/web/dist'), { recursive: true });
  mkdirSync(join(root, 'apps/server/dist'), { recursive: true });
  assert.throws(() => digest(root), /1つも無い/);
});

test('道具を通す：値を出す。--expect は、同じなら 0、違えば 1、形が違えば 2、読めなければ 1', () => {
  const tool = join(dirname(fileURLToPath(import.meta.url)), 'digest.mjs');
  const root = tree(BASE);
  const out = join(root, 'out.txt');
  const { GITHUB_OUTPUT: _o, ...plain } = process.env;
  const run = (args, env = plain) => spawnSync(process.execPath, [tool, '--root', root, ...args], { encoding: 'utf8', env });
  const want = digest(root).value;

  const shown = run([], { ...plain, GITHUB_OUTPUT: out });
  assert.equal(shown.status, 0, shown.stderr);
  assert.equal(shown.stdout, `${want}（4 ファイル）\n`);
  assert.equal(readFileSync(out, 'utf8'), `digest=${want}\n`);

  const same = run(['--expect', want]);
  assert.equal(same.status, 0, same.stderr);
  assert.match(same.stdout, /組み立てたものと同じ（4 ファイル）/);

  const other = run(['--expect', 'f'.repeat(64)]);
  assert.equal(other.status, 1);
  assert.match(other.stderr, /組み立てたものと違う/);
  // 受け取ったものが1バイト変わると、組み立てたときの値とは合わない
  writeFileSync(join(root, 'apps/server/dist/index.js'), 'export default {};');
  assert.equal(run(['--expect', want]).status, 1);

  for (const bad of [['--expect'], ['--expect', ''], ['--expect', 'abc'], ['--expect', want.toUpperCase()], ['--expect', `${want}0`]]) assert.equal(run(bad).status, 2, bad.join(' '));
  const empty = spawnSync(process.execPath, [tool, '--root', tree({}), '--expect', want], { encoding: 'utf8', env: plain });
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /読めない/);
});

test('ふつうのファイルでもフォルダでもないもの（リンク）が入っていたら、止まる（飛ばして、同じ値にしない）', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'erd-digest-link-'));
  mkdirSync(join(dir, 'apps', 'web', 'dist'), { recursive: true });
  mkdirSync(join(dir, 'apps', 'server', 'dist'), { recursive: true });
  writeFileSync(join(dir, 'apps', 'web', 'dist', 'index.html'), 'x');
  writeFileSync(join(dir, 'apps', 'server', 'dist', 'index.js'), 'y');
  try {
    symlinkSync(join(dir, 'apps', 'server', 'dist', 'index.js'), join(dir, 'apps', 'web', 'dist', 'link.js'));
  } catch {
    // Windows では、権限が無いとリンクを作れない。CI（Linux）では、ここを通る。
    t.skip('この環境では、リンクを作れない');
    return;
  }
  assert.throws(() => listFiles(dir), /ふつうのファイルでもフォルダでもないものがある：apps\/web\/dist\/link\.js/);
  assert.throws(() => digest(dir), /ふつうのファイルでもフォルダでもないもの/);
});

test('フォルダを指すリンクも、たどらずに止まる（Windows でも作れる形で、どこでも走る）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'erd-digest-junction-'));
  const outside = mkdtempSync(join(tmpdir(), 'erd-digest-outside-'));
  mkdirSync(join(dir, 'apps', 'web', 'dist'), { recursive: true });
  mkdirSync(join(dir, 'apps', 'server', 'dist'), { recursive: true });
  writeFileSync(join(dir, 'apps', 'web', 'dist', 'index.html'), 'x');
  writeFileSync(join(dir, 'apps', 'server', 'dist', 'index.js'), 'y');
  writeFileSync(join(outside, 'extra.js'), 'z');
  const before = digest(dir);
  // 'junction' は、Windows では権限なしに作れるフォルダのリンク。ほかの OS では、ふつうのリンクになる。
  symlinkSync(outside, join(dir, 'apps', 'web', 'dist', 'linked'), 'junction');
  assert.throws(() => listFiles(dir), /ふつうのファイルでもフォルダでもないものがある：apps\/web\/dist\/linked/);
  assert.throws(() => digest(dir), /ふつうのファイルでもフォルダでもないもの/);
  // リンクを足す前は、2つのファイルを読めていた（止まったのは、リンクのため）。
  assert.equal(before.count, 2);
});
