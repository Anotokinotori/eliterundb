#!/usr/bin/env node
// ライセンスの境目を確かめる（DK-0019・DK-0027）。
//
//   node tools/license/check.mjs                  確かめる（cargo が無い所では、Rust の部品のつながりを飛ばして、そう書く）
//   node tools/license/check.mjs --require-cargo  cargo が無ければ止める（CI）
//
// 確かめること：
//   1. MIT の場所（apps/desktop/・crates/・packages/ の下で LICENSE を置いたフォルダ）のファイルが、この道具の読める種類だけ。
//      読めない種類（JavaScript・TypeScript・設定の JSON・絵など）があれば、取り込みを確かめられないので止める。
//      リンク（シンボリックリンク・ジャンクション）とサブモジュールも、中身がどこにあるか分からなくなるので止める。
//   2. MIT の場所の Rust のソースと Cargo.toml が、MIT の場所の外のファイルを取り込んでいない（include! の仲間・#[path]・.. で上へ出る場所）。
//   3. MIT の場所の crate からたどれる Rust の部品（cargo metadata --locked --all-features）：手元の crate は MIT の場所にあり、
//      外の部品は、入れてよいライセンス（OSI のライセンスのうち、一覧にあるもの）だけで満たせる。
// 見るファイルは、Git に入っているものと、まだ入れていない新しいファイル（.gitignore で外したものは見ない）。
// 終了コード：0＝問題なし／1＝見つけた／2＝確かめを最後まで実行できなかった。
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';
import { areaOf, checkCargo, checkManifest, checkRustSource, isMitText, kindOf, looksLikeLicense, mitAreas } from './boundary.mjs';

const requireCargo = process.argv.includes('--require-cargo');

function stop(message) {
  console.error(`確かめを最後まで実行できませんでした：${message}`);
  process.exit(2);
}

let root;
let listed; // Git の一覧のまま（リンク・サブモジュール・中に別のリポジトリがあるフォルダも入る）
const modes = new Map(); // Git に入っているものの種類（100644・120000＝シンボリックリンク・160000＝サブモジュール）
try {
  // cargo が返す場所と比べるので、つないだ先（シンボリックリンクなど）を解いた形にしておく。
  root = realpathSync.native(execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim());
  const ls = (...args) => execFileSync('git', ['-C', root, 'ls-files', '-z', ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).split('\0').filter(Boolean);
  listed = [...new Set(ls('--cached', '--others', '--exclude-standard'))];
  for (const line of ls('--stage')) {
    const m = /^(\d+) [0-9a-f]+ \d\t([\s\S]*)$/.exec(line);
    if (!m) stop('git の一覧（--stage）を読めません。');
    modes.set(m[2], m[1]);
  }
} catch {
  stop('git でファイルの一覧を取れません。');
}
const files = listed.filter((f) => {
  const p = join(root, f);
  return existsSync(p) && statSync(p).isFile();
});
const read = (f) => readFileSync(join(root, f), 'utf8');

const { areas, problems } = mitAreas(files, read);
const inAreas = files.filter((f) => areaOf(f, areas));

// MIT の場所には、ふつうのファイルだけを置く。リンクやサブモジュールは、中身が MIT の場所の外にあっても、
// この道具からは、中のファイルに見えるか、まったく見えない。MIT の場所を含むフォルダ（apps/ など）がリンクのときも同じ。
const samePath = (a, b) => {
  const norm = (x) => (process.platform === 'win32' || process.platform === 'darwin' ? x.toLowerCase() : x).normalize('NFC');
  return norm(a) === norm(b);
};
for (const f of listed) {
  const asDir = f.endsWith('/') ? f : `${f}/`;
  if (!areaOf(f, areas) && !areas.some((a) => a.startsWith(asDir))) continue;
  const mode = modes.get(f);
  let st = null;
  try {
    st = lstatSync(join(root, f));
  } catch {
    // 作業フォルダに無い（消したが、まだ Git に入っている）ものは、種類だけを見る。
  }
  if (mode === '160000') problems.push(`${f}：サブモジュールです。MIT の場所には置きません（中身を確かめられません。DK-0027）。`);
  else if (mode === '120000' || st?.isSymbolicLink()) problems.push(`${f}：リンク（シンボリックリンク）です。MIT の場所には置きません（リンクの先が MIT の場所の外でも、中のファイルに見えます。DK-0027）。`);
  else if (st?.isDirectory()) problems.push(`${f}：中に別の Git のリポジトリがあるフォルダです。中のファイルを確かめられないので止めます（DK-0027）。`);
  else if (st?.isFile()) {
    const real = relative(root, realpathSync.native(join(root, f))).split(sep).join('/');
    if (!samePath(real, f)) problems.push(`${f}：リンク（ジャンクションなど）を通った先（${real}）にあるファイルです。MIT の場所には、リンクを置きません（DK-0027）。`);
  }
}
const manifests = new Set(files.filter((f) => posix.basename(f) === 'Cargo.toml'));
/** そのファイルが入る crate の、Cargo.toml のフォルダ（根からの場所）。無ければ null。 */
const crateDirOf = (f) => {
  for (let d = posix.dirname(f); d !== '.'; d = posix.dirname(d)) if (manifests.has(`${d}/Cargo.toml`)) return d;
  return null;
};

const known = new Set(files);
const counts = { rust: 0, manifest: 0, data: 0 };
for (const f of inAreas) {
  const kind = kindOf(f);
  if (kind === 'unknown') {
    problems.push(`${f}：この道具が読めない種類のファイルです。MIT の場所の外を取り込んでいないかを確かめられないので止めます。読み方を道具に足すか、ほかを読み込ませる書き方を持たない種類なら、道具の一覧に足します（DK-0027）。`);
    continue;
  }
  counts[kind]++;
  if (looksLikeLicense(f) && !isMitText(read(f))) problems.push(`${f}：MIT の場所にあるライセンスの文が、MIT の文ではありません（DK-0019）。`);
  if (kind === 'rust') problems.push(...checkRustSource(f, read(f), crateDirOf(f), areas, known));
  if (kind === 'manifest') problems.push(...checkManifest(f, read(f), areas));
}

// Rust の部品のつながり
const areaManifests = inAreas.filter((f) => posix.basename(f) === 'Cargo.toml');
let cargoNote = '';
let cargoSummary = '';
if (areaManifests.length || manifests.has('Cargo.toml')) {
  if (!manifests.has('Cargo.toml')) {
    problems.push(...areaManifests.map((m) => `${m}：根の Cargo.toml が無く、ワークスペースに入っていない crate です。部品のつながりを確かめられないので止めます。`));
  } else {
    const cargo = process.env.CARGO || 'cargo';
    // 機能（feature）を全部有効にした形でたどる（既定で無効な機能の裏にある部品も、機能を付けて組み立てれば入る）。
    const r = spawnSync(cargo, ['metadata', '--format-version', '1', '--locked', '--all-features'], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    if (r.error?.code === 'ENOENT') {
      if (requireCargo) stop('cargo がありません（--require-cargo）。');
      cargoNote = '注意：cargo が無いので、Rust の部品のつながりと、外の部品のライセンスは確かめていません（CI は確かめます）。';
    } else if (r.error || r.status !== 0) {
      stop(`cargo metadata --locked が失敗しました。\n${(r.stderr ?? '').trim()}`);
    } else {
      let meta;
      try {
        meta = JSON.parse(r.stdout);
      } catch {
        stop('cargo metadata の出力を読めません。');
      }
      const result = checkCargo(meta, root, areas, areaManifests);
      problems.push(...result.problems);
      cargoSummary = `・Rust の部品 ${result.crates + result.external} 個（外の部品 ${result.external} 個）`;
    }
  }
}

if (problems.length) {
  for (const p of [...new Set(problems)]) console.error(`境目：${p}`);
  console.error(`\n${new Set(problems).size} 件。MIT の場所のコードは、ライセンスの無い場所のコードを取り込まず、アプリに入る外の部品は OSI のライセンスに限ります（DK-0019）。`);
  process.exit(1);
}
if (cargoNote) console.log(cargoNote);
console.log(
  `ライセンスの境目：MIT の場所 ${areas.join(' ')} の、Rust のソース ${counts.rust} 件・Cargo.toml ${counts.manifest} 件・ほか ${counts.data} 件${cargoSummary}に、問題なし`,
);
