// CI のワークフローの形の確かめ（tools/ci/）の試験。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkCi, checkOtherWorkflow, compareRequired, GATE_NAME, gateJob, gateScript, readLines, REQUIRED_NAMES } from './workflow.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const REAL = readFileSync(join(root, '.github', 'workflows', 'ci.yml'), 'utf8').replace(/\r\n/g, '\n');

// 試験に使う見本（本物の ci.yml にジョブを足しても、試験を書き換えなくて済むように、本物とは別に持つ）。
const GATE_TEXT = gateJob(['records', 'guard', 'rust']).join('\n');
const GATE_TEXT_4 = gateJob(['records', 'guard', 'rust', 'extra']).join('\n');
const SAMPLE = `name: CI

# 注釈
on:
  pull_request:
  push:
    branches: ['**']
    tags: ['**']

permissions:
  contents: read

jobs:
  records:
    name: ${REQUIRED_NAMES[1]}
    runs-on: ubuntu-24.04
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@0000000000000000000000000000000000000000 # v0
        with:
          persist-credentials: false
      - run: node tools/traceability/check.mjs

  guard:
    name: ${REQUIRED_NAMES[2]}
    runs-on: ubuntu-24.04
    timeout-minutes: 10
    steps:
      - run: node tools/guard/scan.mjs --all

  rust:
    name: ${REQUIRED_NAMES[3]}
    runs-on: ubuntu-24.04
    timeout-minutes: 20
    steps:
      - name: Rust の道具を入れる
        shell: bash
        run: |
          rustup toolchain install --no-self-update
          [[ -n "$want" && "$have" == "rustc \${want} "* ]]

  # まとめのジョブ
${GATE_TEXT}
`;

/** 見本の1か所を書き換える（書き換える所が、ちょうど1つあることを確かめる）。 */
function edit(a, b, text = SAMPLE) {
  assert.equal(text.split(a).length, 2, `書き換える所が1つではない：${a}`);
  return text.replace(a, b);
}
const stops = (text, part) => {
  const problems = checkCi(text);
  assert.ok(problems.some((p) => p.includes(part)), `「${part}」で止まらない：${JSON.stringify(problems)}`);
};
const NEW_JOB = `  extra:
    name: 足したジョブ
    runs-on: ubuntu-24.04
    timeout-minutes: 5
    steps:
      - run: node --version

`;

test('今の ci.yml と、見本は通る', () => {
  assert.deepEqual(checkCi(REAL), []);
  assert.deepEqual(checkCi(SAMPLE), []);
  assert.deepEqual(checkCi(SAMPLE.replace(/\n/g, '\r\n')), []);
});

test('ジョブを足して、まとめのジョブの needs に足し忘れると止まる', () => {
  const added = edit('  gate:\n', `${NEW_JOB}  gate:\n`);
  stops(added, 'needs: [records, guard, rust, extra]');
  // needs に足しただけでは、結果を数える数が合わないので、まだ止まる
  stops(edit('needs: [records, guard, rust]', 'needs: [records, guard, rust, extra]', added), '[[ "$n" -eq 4 ]]');
  // 決まった形（needs と、数）に直すと通る
  assert.deepEqual(checkCi(edit(GATE_TEXT, GATE_TEXT_4, added)), []);
  // needs から1つ外すと止まる
  stops(edit('needs: [records, guard, rust]', 'needs: [records, guard]'), '決まった形と違います');
});

test('まとめのジョブを書き換えると止まる', () => {
  for (const [a, b] of [
    ['    if: always()\n', ''],
    ['    if: always()', '    if: success()'],
    ['[[ "$r" == "success" ]] ||', '[[ "$r" != "failure" ]] ||'],
    ['          set -f\n', ''],
    ['[[ "$n" -eq 3 ]]', '[[ "$n" -ge 0 ]]'],
    ["join(needs.*.result, ' ')", "join(needs.*.outputs, ' ')"],
    ['          echo "全部のジョブが成功しました（${RESULTS}）"\n', '          echo "全部のジョブが成功しました（${RESULTS}）"\n          exit 0\n'],
  ]) {
    stops(edit(a, b), '決まった形と違います');
  }
  // 名前を変えると、必須にしてある名前が無くなる
  stops(edit(`    name: ${GATE_NAME}`, '    name: 別の名前'), `「${GATE_NAME}」のジョブがありません`);
  // いちばん最後に置く
  const moved = edit(`${GATE_TEXT}\n`, '').replace('  rust:\n', `${GATE_TEXT}\n\n  rust:\n`);
  stops(moved, 'いちばん最後に置きます');
  // まとめのジョブしか無い形は止まる（数が0でも、文は通ってしまうので）
  stops(`${SAMPLE.slice(0, SAMPLE.indexOf('  records:'))}${gateJob([]).join('\n')}\n`, 'まとめのジョブのほかに、ジョブがありません');
  // 無いと止まる
  stops(SAMPLE.slice(0, SAMPLE.indexOf('  gate:')), 'まとめのジョブ「gate」がありません');
});

test('確かめを飛ばす・落ちても通す書き方を止める', () => {
  stops(edit('  rust:\n', '  rust:\n    continue-on-error: true\n'), 'continue-on-error');
  stops(edit('      - run: node tools/guard/scan.mjs --all\n', '      - run: node tools/guard/scan.mjs --all\n        continue-on-error: true\n'), 'continue-on-error');
  stops(edit('      - run: node tools/guard/scan.mjs --all\n', '      - continue-on-error: true\n        run: node tools/guard/scan.mjs --all\n'), 'continue-on-error');
  stops(edit('  rust:\n', "  rust:\n    if: github.event_name == 'push'\n"), 'if で');
  stops(edit('      - run: node tools/guard/scan.mjs --all\n', "      - if: github.ref == 'refs/heads/main'\n        run: node tools/guard/scan.mjs --all\n"), 'if で');
  stops(edit('      - run: node tools/guard/scan.mjs --all\n', '      - run: node tools/guard/scan.mjs --all\n        "if": false\n'), 'if で');
  // 複数行の文字のすぐあとの、同じ深さの欄は、文の中身ではない
  stops(edit('          [[ -n "$want" && "$have" == "rustc ${want} "* ]]\n', '          [[ -n "$want" && "$have" == "rustc ${want} "* ]]\n        continue-on-error: true\n'), 'continue-on-error');
  // 複数行の文字の中に書いた if や continue-on-error は、ただの文（今の Rust のジョブにもある [[ … ]] など）
  assert.deepEqual(checkCi(edit('          rustup toolchain install --no-self-update\n', '          rustup toolchain install --no-self-update\n          if: true\n          continue-on-error: true\n')), []);
});

test('きっかけと権限は、決まった形だけ', () => {
  stops(edit("    branches: ['**']\n", "    branches: ['**']\n    paths: ['crates/**']\n"), '「on」は、次の形');
  stops(edit('  pull_request:\n', "  pull_request:\n    paths-ignore: ['**.md']\n"), '「on」は、次の形');
  stops(edit('  pull_request:\n', '  pull_request_target:\n'), '「on」は、次の形');
  stops(edit("    branches: ['**']\n", "    branches: [main]\n"), '「on」は、次の形');
  stops(edit('  contents: read\n', '  contents: write\n'), '「permissions」は、次の形');
  stops(edit('  contents: read\n', '  contents: read\n  id-token: write\n'), '「permissions」は、次の形');
  stops(edit('permissions:\n  contents: read\n', ''), '「permissions」は、次の形');
  stops(edit('  rust:\n', '  rust:\n    permissions:\n      contents: write\n'), 'ジョブごとの permissions');
});

test('必須にしてある名前と、名前の重なり', () => {
  for (const name of REQUIRED_NAMES) stops(edit(`    name: ${name}\n`, '    name: 書き換えた名前\n'), `「${name}」のジョブがありません`);
  const twice = edit('  gate:\n', `${NEW_JOB.replace('足したジョブ', '公開できない情報が入っていないか')}  gate:\n`);
  stops(edit(GATE_TEXT, GATE_TEXT_4, twice), 'name が同じです');
  stops(edit('    name: 公開できない情報が入っていないか\n', ''), 'name がありません');
  stops(edit('    name: 公開できない情報が入っていないか\n', '    name: "公開できない情報が入っていないか"\n'), '引用符と式なしで書きます');
  stops(edit('    name: 公開できない情報が入っていないか\n', '    name: 確かめ ${{ github.ref }}\n'), '引用符と式なしで書きます');
  stops(edit('  guard:\n', '  rust:\n'), 'ジョブ「rust」が2つあります');
});

test('読めない書き方は止める', () => {
  stops(edit('  rust:\n', '  "rust":\n'), 'ジョブの id が読めません');
  stops(edit('jobs:\n', 'jobs: {}\n'), '同じ行で続けて書きません');
  stops(edit('    timeout-minutes: 20\n', '    "timeout-minutes": 20\n'), 'ジョブの欄が読めません');
  stops(edit('    timeout-minutes: 20\n', '    timeout-minutes: 20\n    timeout-minutes: 30\n'), '「timeout-minutes」が2つあります');
  stops(edit('    timeout-minutes: 20\n', '   timeout-minutes: 20\n'), '字下げが読めません');
  stops(edit('    timeout-minutes: 20\n', '    timeout-minutes: 20\n    strategy: { fail-fast: false }\n'), '{ … } の書き方');
  stops(edit('    timeout-minutes: 20\n', '    timeout-minutes: 20\n    env: &shared\n      A: b\n'), 'YAML の写し');
  stops(edit('    timeout-minutes: 20\n', '    timeout-minutes: 20\n    <<: *shared\n'), 'YAML の写し');
  stops(edit('    timeout-minutes: 20\n', '    timeout-minutes: 20\n    <<:\n      A: b\n'), 'YAML の写し');
  stops(edit('    timeout-minutes: 20\n', '\ttimeout-minutes: 20\n'), 'タブ');
  stops(`${SAMPLE}jobs:\n`, '根の「jobs」が2つあります');
  stops(`---\n${SAMPLE}`, '根の行が読めません');
  stops(SAMPLE.slice(0, SAMPLE.indexOf('jobs:')), '「jobs」がありません');
});

test('式（${{ … }}）と、複数行の文字の中の { は、止めない', () => {
  const { lines, problems } = readLines(SAMPLE);
  assert.deepEqual(problems, []);
  assert.ok(lines.some((l) => l.deep && l.body.startsWith('rustup toolchain install')));
  assert.ok(lines.some((l) => !l.deep && l.body.startsWith('NEEDS: ${{')));
});

test('ほかのワークフロー：PR で走らせる確かめと、同じ名前を止める', () => {
  const ok = "name: 載せる\non:\n  workflow_dispatch:\n  push:\n    branches: [main]\njobs:\n  deploy:\n    name: 載せる\n    runs-on: ubuntu-24.04\n    steps:\n      - run: |\n          echo pull_request\n";
  assert.deepEqual(checkOtherWorkflow('deploy.yml', ok), []);
  for (const bad of ['on:\n  pull_request:\n', 'on: [push, pull_request]\n', 'on: pull_request\n', 'on:\n  pull_request_target:\n    types: [opened]\n', "'on':\n  \"pull_request\":\n"]) {
    assert.equal(checkOtherWorkflow('x.yml', `${bad}jobs:\n  a:\n    runs-on: ubuntu-24.04\n`).length, 1, bad);
  }
  assert.equal(checkOtherWorkflow('x.yml', `on: push\njobs:\n  a:\n    name: ${GATE_NAME}\n`).length, 1);
});

test('main の保護の名前との比べ', () => {
  assert.deepEqual(compareRequired([...REQUIRED_NAMES]), []);
  assert.equal(compareRequired(REQUIRED_NAMES.slice(1)).length, 1);
  assert.equal(compareRequired([...REQUIRED_NAMES, '知らない確かめ']).length, 1);
  assert.equal(compareRequired([]).length, REQUIRED_NAMES.length);
});

// まとめのジョブが走らせる文を、実際に bash で動かす。bash が無い・環境の値が渡らない所（Windows の一部）では飛ばす。CI（Linux）では必ず走る。
const bash = (results, count = 3, cwd = undefined) =>
  spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', gateScript(count).join('\n')], { cwd, env: { ...process.env, NEEDS: '{}', RESULTS: results }, encoding: 'utf8' });
const probe = spawnSync('bash', ['-c', 'echo "$PROBE"'], { env: { ...process.env, PROBE: 'ok' }, encoding: 'utf8' });
const hasBash = probe.status === 0 && probe.stdout.trim() === 'ok';

test('まとめのジョブの文：成功だけのときに通る', { skip: hasBash ? false : 'bash が使えない' }, () => {
  for (const ok of ['success success success', ' success  success success ']) assert.equal(bash(ok).status, 0, `「${ok}」`);
  assert.equal(bash('success', 1).status, 0);
  for (const bad of [
    '', ' ', 'success', 'success success', 'success success success success',
    'failure failure failure', 'success success failure', 'failure success success', 'success skipped success', 'success success cancelled',
    'success success successful', 'success success Success', 'success success *', '"success" success success', 'success success success;', 'success success $(echo success)',
  ]) {
    assert.equal(bash(bad).status, 1, `「${bad}」`);
  }
  assert.equal(bash('', 0).status, 0, '数が合えば通る文なので、ジョブが1つも無い形は、道具の側で止める');
});

test('まとめのジョブの文：* を、ファイルの名前に広げない', { skip: hasBash ? false : 'bash が使えない' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'erd-ci-'));
  try {
    writeFileSync(join(dir, 'success'), '');
    assert.equal(bash('*', 1, dir).status, 1);
    assert.equal(bash('success', 1, dir).status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('命令：終了コード（0＝問題なし・1＝問題あり・2＝ファイルが無い）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'erd-ci-'));
  const run = () => spawnSync(process.execPath, [join(here, 'check.mjs'), '--root', dir], { encoding: 'utf8' });
  try {
    assert.equal(run().status, 2);
    mkdirSync(join(dir, '.github', 'workflows'), { recursive: true });
    writeFileSync(join(dir, '.github', 'workflows', 'ci.yml'), SAMPLE);
    assert.equal(run().status, 0);
    writeFileSync(join(dir, '.github', 'workflows', 'extra.yml'), 'on:\n  pull_request:\njobs:\n  a:\n    runs-on: ubuntu-24.04\n');
    const withExtra = run();
    assert.equal(withExtra.status, 1);
    assert.match(withExtra.stderr, /extra\.yml/);
    rmSync(join(dir, '.github', 'workflows', 'extra.yml'));
    writeFileSync(join(dir, '.github', 'workflows', 'ci.yml'), edit('    if: always()\n', ''));
    assert.equal(run().status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
