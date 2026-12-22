#!/usr/bin/env node
// npm の部品の入れ方を確かめる（DK-0018）。読み方と判定は、同じフォルダの lockfile.mjs。
//
//   node tools/deps/check.mjs   package-lock.json と、根と全部のワークスペースの package.json を確かめる
//                                （npm run check と、CI の JavaScript のジョブで、部品を入れる前に走る）
//
// 確かめること：
//   - ロックファイルの全部の部品が、登録所（registry.npmjs.org）のその名前・その版の場所から、sha512 のハッシュつきで来ること。
//     親の部品の中に入って届く印（inBundle）の付いた部品は、中身を親のハッシュで確かめられる形だけを通す（条件は lockfile.mjs）。
//     頼る側が指していない別名の部品は、止める。
//   - リンクは、リポジトリの中のワークスペースだけを指すこと。
//   - 入れるときに動くスクリプトを持つ部品が、確かめて通した一覧のものだけであること。
//   - 頼る部品（任意の、各 OS の形を含む）が、ロックファイルに欠けていないこと。npm が次の npm install で消す印（optional と peer）が無いこと。
//   - package.json の依存の版が、範囲ではなく、そのまま書いてあること。
//   - 根の .npmrc に、書いてよい設定のほかが無いこと。ワークスペースに .npmrc が無いこと。
//   - npm が package-lock.json より先に使うロックファイル（npm-shrinkwrap.json）が、根にもワークスペースにも無いこと。
//   - ワークスペースの名前が、決めた範囲（@eliterundb/）であること。登録所の部品が、その範囲の名前でないこと。
//   - Git に、node_modules の下の物が入っていないこと（Git の一覧を読む。Git のリポジトリでなければ、読めないとして止まる）。
// 終了コード：0＝問題なし／1＝問題あり／2＝読めない（ファイルが無い・JSON でない・Git の一覧を読めない）。
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLock, checkNpmrc, expandWorkspaces, INSTALL_SCRIPTS_OK, SHADOW_LOCKFILES, trackedProblems } from './lockfile.mjs';

const args = process.argv.slice(2);
const rootArg = args.indexOf('--root');
const root = rootArg === -1 ? join(dirname(fileURLToPath(import.meta.url)), '..', '..') : args[rootArg + 1];

function readJson(rel) {
  const p = join(root, rel);
  if (!existsSync(p)) {
    console.error(`部品の確かめ：${rel} がありません。`);
    process.exit(2);
  }
  try {
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch (e) {
    console.error(`部品の確かめ：${rel} を JSON として読めません（${e.message}）。`);
    process.exit(2);
  }
}

const rootJson = readJson('package.json');
const listDirs = (rel) => {
  const p = join(root, rel);
  return existsSync(p) ? readdirSync(p).filter((d) => statSync(join(p, d)).isDirectory()) : [];
};
const hasManifest = (rel) => existsSync(join(root, rel, 'package.json'));
const ws = expandWorkspaces(rootJson.workspaces, listDirs, hasManifest);
const manifests = [{ path: 'package.json', json: rootJson }, ...ws.dirs.map((d) => ({ path: `${d}/package.json`, json: readJson(`${d}/package.json`) }))];
const lock = readJson('package-lock.json');

const { problems, stats } = checkLock(lock, manifests);
problems.unshift(...ws.problems);
if (existsSync(join(root, '.npmrc'))) problems.push(...checkNpmrc('.npmrc', readFileSync(join(root, '.npmrc'), 'utf8')));
for (const d of ws.dirs) {
  if (existsSync(join(root, d, '.npmrc'))) problems.push(`${d}/.npmrc：.npmrc は、根にだけ置きます（DK-0018）。`);
}
for (const d of ['', ...ws.dirs]) {
  for (const name of SHADOW_LOCKFILES) {
    const rel = d === '' ? name : `${d}/${name}`;
    if (existsSync(join(root, rel))) {
      problems.push(`${rel}：このファイルは置きません。npm は、これがあると package-lock.json より先に使うので、確かめたロックファイルのとおりに入らなくなります（DK-0018）。`);
    }
  }
}
// Git に入っているファイルの一覧（まだコミットしていない、ステージしたものも入る）。
const tracked = spawnSync('git', ['-C', root, 'ls-files', '-z', '--full-name'], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const top = spawnSync('git', ['-C', root, 'rev-parse', '--show-prefix'], { encoding: 'utf8' });
if (tracked.status !== 0 || top.status !== 0 || top.stdout.trim() !== '') {
  console.error('部品の確かめ：Git に入っているファイルの一覧を読めません（Git のリポジトリの根で走らせます）。');
  process.exit(2);
}
problems.push(...trackedProblems(tracked.stdout.split('\0').filter(Boolean)));

if (problems.length) {
  console.error(`部品の確かめ：問題が ${problems.length} 件あります。`);
  for (const p of problems) console.error(`- ${p}`);
  process.exit(1);
}
const bundled = stats.bundled.length ? `・親の部品の中に入って届くもの ${stats.bundled.length} 個（親のハッシュが照らす）` : '';
const scripts = stats.installScripts.length ? `（${stats.installScripts.filter((n) => INSTALL_SCRIPTS_OK.has(n)).join('・')}。確かめて通したもの）` : '';
console.log(
  `部品の確かめ：ロックファイルの部品 ${stats.packages - stats.bundled.length} 個（登録所から・ハッシュつき）${bundled}・入れるときのスクリプトを持つもの ${stats.installScripts.length} 個${scripts}・package.json ${manifests.length} 件の版の書き方に、問題なし`,
);
