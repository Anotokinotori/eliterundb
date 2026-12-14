#!/usr/bin/env node
// 組み立てた WebAssembly が、外から何も取り込まないこと（import が 0 個）を確かめる（DK-0025・DK-0026）。
// 判定の芯の入口は、C の形の関数だけで、ブラウザの側に橋を書かずに呼べる形にしてある。取り込むものが出たら、その形が崩れている。
//
//   node tools/wasm/check.mjs [<file.wasm>...]   既定は、ブラウザから呼ぶ入口の組み立て結果
//
// 先に組み立てる：cargo build --release -p erd-load-detect-wasm --target wasm32-unknown-unknown --locked（npm run check:rust が両方を行う）
// 終了コード：0＝取り込むものが無い／1＝ある／2＝ファイルが無い・読めない。
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DEFAULT = ['target/wasm32-unknown-unknown/release/erd_load_detect_wasm.wasm'];
const targets = process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT.map((p) => join(root, p));

let failed = false;
for (const file of targets) {
  const name = relative(root, file) || file;
  if (!existsSync(file)) {
    console.error(`${name}：ありません。先に組み立てます。`);
    process.exit(2);
  }
  let module;
  try {
    module = new WebAssembly.Module(readFileSync(file));
  } catch (e) {
    console.error(`${name}：WebAssembly として読めません（${e.message}）。`);
    process.exit(2);
  }
  const imports = WebAssembly.Module.imports(module);
  const exports = WebAssembly.Module.exports(module);
  if (imports.length) {
    failed = true;
    console.error(`${name}：外から取り込むものが ${imports.length} 個あります（0 個にします）。`);
    for (const i of imports) console.error(`  ${i.module}.${i.name}（${i.kind}）`);
  } else {
    console.log(`${name}：外から取り込むものは 0 個（出すもの ${exports.length} 個・${readFileSync(file).length} バイト）`);
  }
}
process.exit(failed ? 1 : 0);
