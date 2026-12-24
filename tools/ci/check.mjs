#!/usr/bin/env node
// CI のワークフローの形を確かめる（DK-0028）。読み方と判定は、同じフォルダの workflow.mjs。
// あわせて、承認なしで載る2つの置き場所の設定に、書いてよいものだけが書いてあるかも確かめる（DK-0121。hosting.mjs）。
//
//   node tools/ci/check.mjs            .github/workflows/ の中身を確かめる（npm run check と、CI の記録のジョブで走る）
//   node tools/ci/check.mjs --remote   あわせて、main の保護が必須にしている確かめ（名前と、出どころ）を GitHub から読んで（gh。読むだけ）、道具の一覧と比べる
//
// 終了コード：0＝問題なし／1＝問題あり／2＝読めない（ファイルが無い・gh が使えない）。
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostingProblems } from './hosting.mjs';
import { checkCi, checkOtherWorkflow, compareRequired, REQUIRED_NAMES } from './workflow.mjs';

const args = process.argv.slice(2);
const rootArg = args.indexOf('--root');
const root = rootArg === -1 ? join(dirname(fileURLToPath(import.meta.url)), '..', '..') : args[rootArg + 1];
const dir = join(root, '.github', 'workflows');
const main = join(dir, 'ci.yml');

if (!existsSync(main)) {
  console.error('CI の形：.github/workflows/ci.yml がありません。');
  process.exit(2);
}

const problems = checkCi(readFileSync(main, 'utf8'));
const others = readdirSync(dir).filter((f) => /\.ya?ml$/i.test(f) && f !== 'ci.yml').sort();
for (const f of others) problems.push(...checkOtherWorkflow(f, readFileSync(join(dir, f), 'utf8')));

// 承認なしで載る、置き場所の2つの設定。無ければ、読めないものとして止める（名前を変えて、確かめを素通りさせない）。
const HOSTING = ['pictures', 'mapdata'];
for (const worker of HOSTING) {
  const file = join(root, 'apps', worker, 'wrangler.jsonc');
  problems.push(...(existsSync(file) ? hostingProblems(worker, readFileSync(file, 'utf8')) : [`apps/${worker}/wrangler.jsonc がありません。`]));
}

let remote = '';
if (args.includes('--remote')) {
  let rules;
  try {
    rules = JSON.parse(execFileSync('gh', ['api', 'repos/{owner}/{repo}/rules/branches/main'], { cwd: root, encoding: 'utf8' }));
  } catch (e) {
    console.error(`CI の形：main の保護を GitHub から読めません（gh が要る）：${String(e.message).split('\n')[0]}`);
    process.exit(2);
  }
  const checks = rules.filter((r) => r.type === 'required_status_checks').flatMap((r) => r.parameters.required_status_checks);
  problems.push(...compareRequired(checks));
  remote = `・main の保護の必須の確かめ ${checks.length} 個（名前と、出どころ）`;
}

if (problems.length) {
  console.error(`CI の形：問題が ${problems.length} 件あります。`);
  for (const p of problems) console.error(`- ${p}`);
  process.exit(1);
}
console.log(`CI の形：ci.yml${others.length ? ` と、ほかのワークフロー ${others.length} 件` : ''}${remote}・置き場所の設定 ${HOSTING.length} 件に、問題なし（必須にしてある名前 ${REQUIRED_NAMES.length} 個）`);
