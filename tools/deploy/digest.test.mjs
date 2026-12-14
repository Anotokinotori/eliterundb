import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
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
