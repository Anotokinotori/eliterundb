#!/usr/bin/env node
// ロードの判定の芯（crates/load-detect-wasm）を WebAssembly に組み立て、画面のフォルダへ写す（DK-0013・DK-0025）。
//
//   node scripts/build-wasm.mjs
//
// 画面の組み立て・試験・手元で動かす前に、毎回走らせる（package.json の build・test・dev）。cargo は、変わった所だけを組み立て直す。
// 写す先（src/load-detect/generated/）は Git に入れない。芯の正本は Rust のソースで、組み立てた結果は置かない。
// Rust の道具（rust-toolchain.toml の版と、wasm32-unknown-unknown）が要る。無ければ止まる（芯の無い画面を組み立てない）。
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const root = join(web, '..', '..');
// cargo の組み立ての場所は、環境変数で替えられる（書いてあれば、cargo と同じく、走らせる場所〔根〕から読む）。
const targetDir = process.env.CARGO_TARGET_DIR ? resolve(root, process.env.CARGO_TARGET_DIR) : join(root, 'target');
const built = join(targetDir, 'wasm32-unknown-unknown', 'release', 'erd_load_detect_wasm.wasm');
const dest = join(web, 'src', 'load-detect', 'generated', 'load-detect.wasm');

const r = spawnSync(
  'cargo',
  ['build', '--release', '-p', 'erd-load-detect-wasm', '--target', 'wasm32-unknown-unknown', '--locked'],
  { cwd: root, stdio: 'inherit' },
);
if (r.error || r.status !== 0) {
  console.error(`判定の芯を WebAssembly に組み立てられませんでした（${r.error ? r.error.message : `終了コード ${r.status}`}）。`);
  console.error('Rust の道具（rust-toolchain.toml の版と、wasm32-unknown-unknown）が要ります。');
  process.exit(1);
}
mkdirSync(dirname(dest), { recursive: true });
copyFileSync(built, dest);
console.log(`判定の芯：${dest}`);
