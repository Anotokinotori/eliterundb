#!/usr/bin/env node
// 組み立てたもの（apps/web/dist と apps/server/dist）の中身を、1つの値にまとめる（DK-0032）。読むだけ。
//
//   node tools/deploy/digest.mjs                 値を出す（GitHub Actions の出力 digest にも書く）
//   node tools/deploy/digest.mjs --expect <値>   値が同じかを確かめる（違えば、終了コード 1）
//   --root <フォルダ> を付けると、そのフォルダを根として読む（試験のため。付けなければ、リポジトリの根）。
//
// 鍵の無いジョブが組み立てたものと、鍵を持つジョブが受け取ったもの（検証用の環境へ載せるものと、本番へ載せるもの）が、
// 1バイトまで同じことを確かめるのに使う。
import { createHash } from 'node:crypto';
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const BUILT = ['apps/web/dist', 'apps/server/dist'];

/** フォルダの中の全部のファイル（リポジトリの根からの場所。/ 区切り。並びは、字の番号の順）。 */
export function listFiles(root, dirs = BUILT) {
  const out = [];
  const walk = (rel) => {
    for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
      const p = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.push(p);
      else throw new Error(`ふつうのファイルでもフォルダでもないものがある：${p}`);
    }
  };
  for (const d of dirs) walk(d);
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** 場所と中身の両方を入れた値（SHA-256）。ファイルが1つも無ければ、止まる。 */
export function digest(root, dirs = BUILT) {
  const files = listFiles(root, dirs);
  if (!files.length) throw new Error('組み立てたものが、1つも無い');
  const all = createHash('sha256');
  for (const f of files) all.update(`${createHash('sha256').update(readFileSync(join(root, f))).digest('hex')}  ${f}\n`);
  return { value: all.digest('hex'), count: files.length };
}

function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf('--expect');
  const expect = at >= 0 ? args[at + 1] : undefined;
  const rootAt = args.indexOf('--root');
  if ((at >= 0 && !/^[0-9a-f]{64}$/.test(expect ?? '')) || (rootAt >= 0 && !args[rootAt + 1])) {
    console.error('使い方：node tools/deploy/digest.mjs [--expect <64桁の値>] [--root <フォルダ>]');
    process.exit(2);
  }
  const root = rootAt >= 0 ? args[rootAt + 1] : join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  let got;
  try {
    got = digest(root);
  } catch (e) {
    console.error(`組み立てたものを読めない：${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
  if (expect === undefined) {
    console.log(`${got.value}（${got.count} ファイル）`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `digest=${got.value}\n`);
  } else if (got.value === expect) {
    console.log(`組み立てたものと同じ（${got.count} ファイル）。`);
  } else {
    console.error(`組み立てたものと違う（受け取った値 ${got.value}・組み立てた値 ${expect}）。載せない。`);
    process.exit(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main();
