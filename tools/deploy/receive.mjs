#!/usr/bin/env node
// 鍵を持つジョブが、受け取った成果物を、決めた形か確かめてから、載せる場所へ置く（DK-0032）。
//
//   node tools/deploy/receive.mjs --from <受け取ったフォルダ> [--root <リポジトリの根>]
//
// 成果物を作るのは、鍵の無い、組み立てのジョブ（外の部品が動く）。なので、受け取った中身を、そのままは信じない。
// - 受け取る先は、取り出したリポジトリの外のフォルダにする（リポジトリの中へ、直に広げない）。
// - あってよいのは、web/dist と server/dist の下の、ふつうのファイルとフォルダだけ。
//   ほか（別の場所の物・リンクなど）が1つでもあれば、何も置かずに止まる。
// - 確かめたあと、その2つだけを、apps/web/dist と apps/server/dist へ写す。写す先が前からあれば、止まる（上書きしない）。
// 中身が、組み立てたものと同じかは、このあと digest.mjs が、写した先で確かめる。
// 終了コード：0＝置いた／1＝止まる／2＝使い方が違う。
import { constants, copyFileSync, lstatSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { shown } from './risk.mjs';

/** 受け取ってよい場所（成果物の中の場所 → 写す先。写す先は、リポジトリの根から）。 */
export const RECEIVED = [
  ['web/dist', 'apps/web/dist'],
  ['server/dist', 'apps/server/dist'],
];

/** その場所にあるものの種類（リンクは、たどらない）。無ければ null。 */
function kind(path) {
  try {
    return lstatSync(path);
  } catch (e) {
    if (e?.code === 'ENOENT') return null;
    throw e;
  }
}

/**
 * 受け取ったフォルダを読む。返すもの：{ files: 写すファイル（成果物の中の場所。/ 区切り）, problems: 決めた形でない所の文 }。
 * problems が空でなければ、files は使わない。
 */
export function readReceived(from) {
  const problems = [];
  const files = [];
  if (!kind(from)?.isDirectory()) return { files, problems: ['受け取ったフォルダが、無いか、フォルダでない'] };
  // 決めた場所へ下りる道：途中のフォルダごとに、あってよい名前（'' → web・server、'web' → dist、'server' → dist）。
  const allowed = new Map();
  for (const [src] of RECEIVED) {
    const parts = src.split('/');
    for (let i = 0; i < parts.length; i++) {
      const parent = parts.slice(0, i).join('/');
      if (!allowed.has(parent)) allowed.set(parent, new Set());
      allowed.get(parent).add(parts[i]);
    }
  }
  for (const [parent, names] of allowed) {
    const here = kind(join(from, parent));
    if (!here?.isDirectory()) continue; // 上の段で、問題として拾っている
    const entries = readdirSync(join(from, parent), { withFileTypes: true });
    for (const e of entries) {
      const p = parent ? `${parent}/${e.name}` : e.name;
      if (!names.has(e.name)) problems.push(`決めた場所の外の物がある：${shown(p)}`);
      else if (!e.isDirectory()) problems.push(`フォルダでない：${shown(p)}`);
    }
    for (const n of names) if (!entries.some((e) => e.name === n)) problems.push(`無い：${parent ? `${parent}/` : ''}${n}`);
  }
  if (problems.length) return { files, problems };
  const walk = (rel) => {
    for (const e of readdirSync(join(from, rel), { withFileTypes: true })) {
      const p = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) files.push(p);
      else problems.push(`ふつうのファイルでもフォルダでもないものがある：${shown(p)}`);
    }
  };
  for (const [src] of RECEIVED) walk(src);
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (!problems.length) for (const [src] of RECEIVED) if (!files.some((f) => f.startsWith(`${src}/`))) problems.push(`ファイルが、1つも無い：${src}`);
  return { files, problems };
}

/**
 * 確かめたファイルを、写す先へ写す。返すもの：写したファイルの数。
 * 写す先が前からある・写す先の親がフォルダでないときは、何も写さずに止まる（上書きしない・リンクの先へ書かない）。
 */
export function install(from, root, files) {
  for (const [, dest] of RECEIVED) {
    if (!kind(join(root, dirname(dest)))?.isDirectory()) throw new Error(`写す先の親が、無いか、フォルダでない：${dirname(dest)}`);
    if (kind(join(root, dest))) throw new Error(`写す先が、前からある：${dest}`);
  }
  let count = 0;
  for (const [src, dest] of RECEIVED) {
    for (const f of files.filter((x) => x.startsWith(`${src}/`))) {
      const to = join(root, dest, f.slice(src.length + 1));
      mkdirSync(dirname(to), { recursive: true });
      copyFileSync(join(from, f), to, constants.COPYFILE_EXCL);
      count++;
    }
  }
  return count;
}

/** 受け取るフォルダが、リポジトリの中（根そのものを含む）にあるか。 */
export function inside(root, from) {
  const rel = relative(resolve(root), resolve(from));
  // 外にあるのは、上へ出る道（..）で始まるときと、別のドライブ（Windows。道が、頭からの場所になる）のとき。
  const up = rel === '..' || rel.startsWith(`..${sep}`);
  return !up && !isAbsolute(rel);
}

/**
 * 道具としての動き。返すもの：終了コード。
 * io：環境変数・出力の先（試験のために、差し替えられる）。
 */
export function main(args, { env = process.env, log = console.log, error = console.error } = {}) {
  const opt = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const from = opt('--from');
  const root = args.includes('--root') ? opt('--root') : join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  if (!from || !root) {
    error('使い方：node tools/deploy/receive.mjs --from <受け取ったフォルダ> [--root <リポジトリの根>]');
    return 2;
  }
  const fail = (text) => {
    error(text);
    if (env.GITHUB_ACTIONS) log(`::error::${text}`);
    return 1;
  };
  if (inside(root, from)) return fail('受け取るフォルダは、リポジトリの外にします（リポジトリの中へ、直に受け取らない）。');
  let got;
  try {
    got = readReceived(from);
  } catch (e) {
    return fail(`受け取ったものを、読めない（${e?.code ?? 'エラー'}）。`);
  }
  if (got.problems.length) {
    const first = got.problems.slice(0, 3).join('・');
    return fail(`受け取ったものが、決めた形でないので、載せない：${first}${got.problems.length > 3 ? ` ほか ${got.problems.length - 3}` : ''}。`);
  }
  let count;
  try {
    count = install(from, root, got.files);
  } catch (e) {
    return fail(`受け取ったものを、置けない：${e instanceof Error && !e.code ? e.message : (e?.code ?? 'エラー')}。`);
  }
  log(`受け取ったものを、置いた（${count} ファイル。web/dist と server/dist の下の、ふつうのファイルだけ）。`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main(process.argv.slice(2));
