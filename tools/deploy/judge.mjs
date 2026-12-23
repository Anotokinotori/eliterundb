#!/usr/bin/env node
// 本番へ載せる前の判定を走らせる（DK-0032。判定は、同じフォルダの risk.mjs）。
//
//   node tools/deploy/judge.mjs --base <前に本番へ載せた版 | none> --head <これから載せる版> [--repo <リポジトリの場所>]
//
// 載せるワークフローは、「前に本番へ載せた版」のこの道具を取り出して走らせる（承認を通った版の道具が、次の変更を判定する）。
// それで、--repo で、読むリポジトリの場所を渡せるようにしてある（道具の置き場所と、読む場所が違う）。
// 答えは、標準出力と、GitHub Actions の出力（title・count・lines）と、ジョブのまとめと、実行の画面の知らせに書く。何も書き換えない。
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { actionPins, cargoPackages, judge, npmDirect, npmPackages, ROUTES_FILE, routeTable } from './risk.mjs';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const SHA = /^[0-9a-f]{40}$/;
const base = opt('--base');
const head = opt('--head');
const repo = opt('--repo') ?? process.cwd();
if (!head || !SHA.test(head) || !base || !(base === 'none' || SHA.test(base))) {
  console.error('使い方：node tools/deploy/judge.mjs --base <40桁の版 | none> --head <40桁の版> [--repo <場所>]');
  process.exit(2);
}

const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
/** その版の、そのファイルの中身。無ければ null。 */
const show = (rev, path) => {
  try {
    return execFileSync('git', ['show', `${rev}:${path}`], { cwd: repo, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
};
const workflows = (rev) =>
  git('ls-tree', '-r', '-z', '--name-only', rev, '--', '.github/')
    .split('\0')
    .filter((p) => /\.ya?ml$/.test(p))
    .map((p) => show(rev, p));

let result;
if (base === 'none') {
  result = judge({ first: true });
} else {
  // 名前を変えたファイルは、前の場所と後の場所の両方を出す（--no-renames）。
  const paths = git('diff', '--name-only', '-z', '--no-renames', base, head).split('\0').filter(Boolean);
  result = judge({
    paths,
    npm: { base: npmPackages(show(base, 'package-lock.json')), head: npmPackages(show(head, 'package-lock.json')) },
    direct: npmDirect(show(head, 'package-lock.json')),
    cargo: { base: cargoPackages(show(base, 'Cargo.lock')), head: cargoPackages(show(head, 'Cargo.lock')) },
    actions: { base: actionPins(workflows(base)), head: actionPins(workflows(head)) },
    routes: { base: routeTable(show(base, ROUTES_FILE)), head: routeTable(show(head, ROUTES_FILE)) },
  });
}

console.log(result.title);
for (const l of result.lines) console.log(`- ${l}`);

// 実行の画面の上に出る知らせ（GitHub Actions の中だけ）。行の中の字は、risk.mjs が、ふつうの字だけにしてある。
if (process.env.GITHUB_ACTIONS) {
  const esc = (t) => t.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  for (const l of result.lines) console.log(`::warning title=本番へ載せる前の判定::${esc(l)}`);
  if (!result.lines.length) console.log('::notice title=本番へ載せる前の判定::危ない種類の変更は、ありません（0行）。');
}

if (process.env.GITHUB_OUTPUT) {
  const mark = `EOF_${randomUUID()}`;
  appendFileSync(process.env.GITHUB_OUTPUT, `title=${result.title}\ncount=${result.lines.length}\nlines<<${mark}\n${result.lines.join('\n')}\n${mark}\n`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  const from = base === 'none' ? '（前に載せた版は無い）' : `\`${base.slice(0, 7)}\` → `;
  const body = result.lines.length ? result.lines.map((l) => `- **${l}**`).join('\n') : '危ない種類の変更は、ありません（0行）。';
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## 本番へ載せる前の判定\n\n${from}\`${head.slice(0, 7)}\`\n\n${body}\n`);
}
