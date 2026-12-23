#!/usr/bin/env node
// 組み立て済みの Worker と画面を、wrangler で載せる（DK-0032）。載せるワークフローの、鍵を持つジョブから使う。
//
//   node tools/deploy/publish.mjs --commit <載せる版> [--dry-run]
//
// - 組み立て直さない（--no-bundle）。載せるのは、鍵の無いジョブが組み立てた apps/server/dist/index.js と apps/web/dist。
// - 載せる版の番号を、Worker に渡す（COMMIT）。載せた先の確かめ（smoke.mjs）が、それを読む。
// - wrangler の出力は、そのまま出さない。ワークフローの記録は、だれでも読めるので、決めた形の行だけを、
//   載せた先の場所・メールアドレス・アカウントの番号を伏せて出す（下の publicLines）。
// 鍵（CLOUDFLARE_API_TOKEN・CLOUDFLARE_ACCOUNT_ID）は、環境変数から wrangler が読む。この道具は、読まない。
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ESC = String.fromCharCode(27);
const ANSI = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, 'g');
// 出してよい行（wrangler 4.171.0 の出力の形）。ここに無い行は、数だけ出す。
const KEEP = [/^Total Upload:/, /^Worker Startup Time:/, /^Uploaded /, /^Deployed /, /^Current Version ID:/, /^--dry-run: exiting now\.$/];
const ALERT = /\[(ERROR|WARNING)\]/;

/** 載せた版の番号の行（この番号だけは、伏せずに出す。前の版へ戻すときに、どれかを見分ける）。 */
const VERSION_LINE = /^Current Version ID:/;

/**
 * 伏せるもの：メールアドレス・workers.dev の下の名前・32桁の番号（アカウントの番号の形）と、
 * 同じ桁を線で区切った番号（共有のデータの入れ物の番号の形。設定の誤りを知らせる行に、入りうる）。
 * 番号は、前に `_` や、URL の `%22` などが付いていても、伏せる。40桁の番号（Git のコミット）は、伏せない。
 */
export function mask(line) {
  const hidden = line
    .replace(/[^\s@<>()[\]"']+@[^\s@<>()[\]"']+\.[^\s@<>()[\]"']+/g, '（メールアドレス）')
    .replace(/(?:https?:\/\/)?(?:[A-Za-z0-9-]+\.)+workers\.dev\b/gi, '（載せた先）')
    .replace(/(?<=^|[^0-9a-f]|%[0-9a-f]{2})[0-9a-f]{32}(?![0-9a-f])/gi, '（番号）');
  return VERSION_LINE.test(line) ? hidden : hidden.replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, '（番号）');
}

/**
 * wrangler の出力から、公開の記録に出してよい行を選ぶ。
 * 出すのは、決めた形の行と、エラー・警告の行と、そのすぐ下の字下げした説明だけ。どれも、伏せてから出す。
 * 返すもの：{ lines: 出す行, hidden: 出さなかった行の数 }。
 */
export function publicLines(text) {
  const lines = [];
  let hidden = 0;
  let detail = false;
  for (const raw of text.replace(ANSI, '').split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    if (!line) continue;
    if (ALERT.test(line)) {
      lines.push(mask(line));
      detail = true;
    } else if (detail && /^\s{2,}\S/.test(line)) {
      lines.push(mask(line));
    } else {
      detail = false;
      if (KEEP.some((k) => k.test(line))) lines.push(mask(line));
      else hidden++;
    }
  }
  return { lines, hidden };
}

/** wrangler に渡す引数。 */
export function deployArgs(commit, dryRun) {
  return ['deploy', 'dist/index.js', '--no-bundle', '--var', `COMMIT:${commit}`, ...(dryRun ? ['--dry-run'] : [])];
}

/**
 * wrangler を走らせた結果から、この道具の終了コードと、最後に出す行を決める。
 * status が無い（合図で止まった・走らせられなかった）ときは、載せられなかったとして 1。
 */
export function outcome(result, dryRun) {
  const code = Number.isInteger(result?.status) ? result.status : 1;
  return { code, line: code !== 0 ? `載せられなかった（終了コード ${code}）。` : dryRun ? '試しに走らせた（載せていない）。' : '載せ終えた。' };
}

/**
 * 道具としての動き。返すもの：終了コード（wrangler の終了コード。走らせられなければ 1。使い方が違えば 2）。
 * io：走らせる関数・出力の先（試験のために、差し替えられる）。
 */
export function main(args, { spawn = spawnSync, log = console.log, error = console.error } = {}) {
  const at = args.indexOf('--commit');
  const commit = at >= 0 ? args[at + 1] : undefined;
  if (!commit || !/^[0-9a-f]{40}$/.test(commit)) {
    error('使い方：node tools/deploy/publish.mjs --commit <40桁の版> [--dry-run]');
    return 2;
  }
  const wrapper = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps', 'server', 'scripts', 'wrangler.mjs');
  const dryRun = args.includes('--dry-run');
  const r = spawn(process.execPath, [wrapper, ...deployArgs(commit, dryRun)], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const { lines, hidden } = publicLines(`${r.stdout ?? ''}\n${r.stderr ?? ''}`);
  for (const l of lines) log(l);
  if (hidden) log(`（ほかの ${hidden} 行は、公開の記録に出していない）`);
  if (r.error) error(`wrangler を走らせられなかった（${r.error.name}）。`);
  const end = outcome(r, dryRun);
  log(end.line);
  return end.code;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main(process.argv.slice(2));
