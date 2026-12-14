// tools/wasm/check.mjs の試験。 node --test "tools/wasm/*.test.mjs"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const tool = join(dirname(fileURLToPath(import.meta.url)), 'check.mjs');
const dir = mkdtempSync(join(tmpdir(), 'wasm-'));
const HEADER = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
// 型（引数も戻りも無い関数）を1つと、それを env.f から取り込む宣言を1つ持つ、いちばん小さな形
const TYPE = [0x01, 0x04, 0x01, 0x60, 0x00, 0x00];
const IMPORT = [0x02, 0x09, 0x01, 0x03, 0x65, 0x6e, 0x76, 0x01, 0x66, 0x00, 0x00];

const file = (name, bytes) => {
  const p = join(dir, name);
  writeFileSync(p, Uint8Array.from(bytes));
  return p;
};
const run = (...args) => spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8' });

test('取り込むものが無ければ通る', () => {
  const r = run(file('none.wasm', HEADER));
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('取り込むものがあれば止め、何を取り込むかを出す', () => {
  const r = run(file('none2.wasm', HEADER), file('one.wasm', [...HEADER, ...TYPE, ...IMPORT]));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /1 個/);
  assert.match(r.stderr, /env\.f（function）/);
});

test('無い・読めないファイルは、確かめられないとして止める', () => {
  assert.equal(run(join(dir, 'missing.wasm')).status, 2);
  assert.equal(run(file('broken.wasm', [1, 2, 3])).status, 2);
});
