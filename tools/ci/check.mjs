#!/usr/bin/env node
// CI のワークフローの形を確かめる（DK-0028）。読み方と判定は、同じフォルダの workflow.mjs。
//
//   node tools/ci/check.mjs            .github/workflows/ の中身を確かめる（npm run check と、CI の記録のジョブで走る）
//   node tools/ci/check.mjs --remote   あわせて、main の保護が必須にしている名前を GitHub から読んで（gh。読むだけ）、道具の一覧と比べる
//
// 終了コード：0＝問題なし／1＝問題あり／2＝読めない（ファイルが無い・gh が使えない）。
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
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

let remote = '';
if (args.includes('--remote')) {
  let rules;
  try {
    rules = JSON.parse(execFileSync('gh', ['api', 'repos/{owner}/{repo}/rules/branches/main'], { cwd: root, encoding: 'utf8' }));
  } catch (e) {
    console.error(`CI の形：main の保護を GitHub から読めません（gh が要る）：${String(e.message).split('\n')[0]}`);
    process.exit(2);
  }
  const contexts = rules.filter((r) => r.type === 'required_status_checks').flatMap((r) => r.parameters.required_status_checks.map((c) => c.context));
  problems.push(...compareRequired(contexts));
  remote = `・main の保護の必須の確かめ ${contexts.length} 個`;
}

if (problems.length) {
  console.error(`CI の形：問題が ${problems.length} 件あります。`);
  for (const p of problems) console.error(`- ${p}`);
  process.exit(1);
}
console.log(`CI の形：ci.yml${others.length ? ` と、ほかのワークフロー ${others.length} 件` : ''}${remote}に、問題なし（必須にしてある名前 ${REQUIRED_NAMES.length} 個）`);
