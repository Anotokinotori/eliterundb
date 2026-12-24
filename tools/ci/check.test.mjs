// CI のワークフローの形の確かめ（tools/ci/）の試験。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { hostingProblems } from './hosting.mjs';
import { checkCi, checkOtherWorkflow, compareRequired, GATE_NAME, gateJob, gateScript, GITHUB_ACTIONS_APP, readLines, REQUIRED_NAMES, SECRET_ENVIRONMENTS } from './workflow.mjs';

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
  // 引用符つきの鍵は、読めない行として止まる（中の名前を読み違えないため）
  stops(edit('      - run: node tools/guard/scan.mjs --all\n', '      - run: node tools/guard/scan.mjs --all\n        "if": false\n'), '読めない行');
  // 「- run: |」の形のすぐあとの、同じ深さの欄も、文の中身ではない
  stops(edit('      - run: node tools/guard/scan.mjs --all\n', '      - run: |\n          node tools/guard/scan.mjs --all\n        continue-on-error: true\n'), 'continue-on-error');
  // 失敗で止まらない shell の書き方（ジョブの既定でも、手順でも）
  stops(edit('        shell: bash\n        run: |\n          rustup', '        shell: bash {0}\n        run: |\n          rustup'), 'shell は bash だけ');
  stops(edit('  rust:\n', '  rust:\n    defaults:\n      run:\n        shell: sh\n'), 'shell は bash だけ');
  // ほかのワークフローを呼ぶジョブと、リポジトリの中の Action は、中を見ないので止める
  stops(edit('  rust:\n', '  rust:\n    uses: ./.github/workflows/part.yml\n'), 'ほかのワークフローを呼びません');
  stops(edit('      - run: node tools/guard/scan.mjs --all\n', '      - uses: ./.github/actions/setup\n      - run: node tools/guard/scan.mjs --all\n'), 'リポジトリの中の Action');
  stops(edit('      - run: node tools/guard/scan.mjs --all\n', "      - uses: '../actions/setup'\n      - run: node tools/guard/scan.mjs --all\n"), 'リポジトリの中の Action');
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
  stops(edit('    timeout-minutes: 20\n', '    "timeout-minutes": 20\n'), '読めない行');
  stops(edit('    steps:\n      - run: node tools/guard/scan.mjs --all\n', '    steps:\n    - run: node tools/guard/scan.mjs --all\n'), '手順の列は、steps より深く');
  stops(edit('    timeout-minutes: 20\n', '    timeout-minutes: 20\n    timeout-minutes: 30\n'), '「timeout-minutes」が2つあります');
  stops(edit('    timeout-minutes: 20\n', '   timeout-minutes: 20\n'), '字下げが読めません');
  stops(edit('    timeout-minutes: 20\n', '    timeout-minutes: 20\n    strategy: { fail-fast: false }\n'), '{ … } の書き方');
  stops(edit('    timeout-minutes: 20\n', '    timeout-minutes: 20\n    env: &shared\n      A: b\n'), 'YAML の写し');
  stops(edit('    timeout-minutes: 20\n', '    timeout-minutes: 20\n    <<: *shared\n'), '読めない行');
  stops(edit('    timeout-minutes: 20\n', '    timeout-minutes: 20\n    <<:\n      A: b\n'), '読めない行');
  stops(edit('      - run: node tools/guard/scan.mjs --all\n', '      - &step\n        run: node tools/guard/scan.mjs --all\n'), '読めない行');
  stops(edit('      - run: node tools/guard/scan.mjs --all\n', '      - run: node tools/guard/scan.mjs --all\n      - *step\n'), '読めない行');
  stops(edit('      - run: node tools/guard/scan.mjs --all\n', '      - run: !!str node tools/guard/scan.mjs --all\n'), 'YAML の写しと印');
  // GitHub の YAML なら読める、鍵の別の書き方（? の鍵・書き換えた引用符の鍵・印つきの鍵）
  for (const hidden of ['        ? if\n        : false\n', '        "i\\x66": false\n', '        "continue\\u002Don-error": true\n', '        !!str if: false\n']) {
    stops(edit('      - run: node tools/guard/scan.mjs --all\n', `      - run: node tools/guard/scan.mjs --all\n${hidden}`), '読めない行');
  }
  // 値だけの行（列を縦に並べる書き方）は読まない。1行の [a, b] で書く
  stops(edit('    timeout-minutes: 20\n', '    timeout-minutes: 20\n    needs:\n      - records\n'), '読めない行');
  stops(edit('    timeout-minutes: 20\n', '\ttimeout-minutes: 20\n'), 'タブ');
  stops(`${SAMPLE}jobs:\n`, '根の「jobs」が2つあります');
  // 根に書けるのは、name・on・permissions・jobs だけ（ほかは、全部のジョブに効く）
  for (const root of ['env:\n  A: b\n', 'defaults:\n  run:\n    shell: bash\n', 'concurrency: ci\n', 'run-name: x\n']) {
    stops(edit('jobs:\n', `${root}jobs:\n`), `根の「${root.split(':')[0]}」は書きません`);
  }
  stops(edit('name: CI\n', 'name: CI\n  more: x\n'), '根の「name」は、1行で');
  stops(`---\n${SAMPLE}`, '根の行が読めません');
  stops(SAMPLE.slice(0, SAMPLE.indexOf('jobs:')), '「jobs」がありません');
});

test('式（${{ … }}）と、文の中の { は、止めない', () => {
  const { lines, problems } = readLines(SAMPLE);
  assert.deepEqual(problems, []);
  assert.ok(lines.some((l) => l.deep && l.body.startsWith('rustup toolchain install')));
  assert.ok(lines.some((l) => !l.deep && l.body.startsWith('NEEDS: ${{')));
  // 1行の文の中の { と、行の終わりの注釈の中の { は、{ … } の書き方ではない
  for (const fine of ['      - run: test -f x || { echo none; }\n', "      - run: find . -name '*.md' -exec ls {} +\n", '      - run: node --version # {メモ}\n', '      - run: echo "${{ github.sha }}"\n']) {
    assert.deepEqual(checkCi(edit('      - run: node tools/guard/scan.mjs --all\n', fine)), [], fine);
  }
  stops(edit('      - run: node tools/guard/scan.mjs --all\n', '      - run: node tools/guard/scan.mjs --all\n        with: [{ a: b }]\n'), '{ … } の書き方');
});

test('改行として読まれる、LF のほかの字を止める（注釈の行・文の中身の行でも）', () => {
  const [cr, nel, ls, ps] = [0x0d, 0x85, 0x2028, 0x2029].map((c) => String.fromCharCode(c));
  for (const br of [cr, nel, ls, ps]) {
    // 注釈だけの行の途中に入れると、GitHub は、後ろを次の行として読む
    stops(edit('  # まとめのジョブ\n', `  # まとめのジョブ${br}    continue-on-error: true\n`), '改行として読まれる字');
    stops(edit('          rustup toolchain install --no-self-update\n', `          rustup toolchain install${br}        continue-on-error: true\n`), '改行として読まれる字');
    stops(edit('    timeout-minutes: 20\n', `    timeout-minutes: 20${br}    if: false\n`), '改行として読まれる字');
  }
});

test('必須にしてあるジョブに、strategy は書かない（確かめの名前が変わる）', () => {
  stops(edit('    timeout-minutes: 20\n', '    timeout-minutes: 20\n    strategy:\n      matrix:\n        os: [ubuntu-24.04]\n'), 'strategy は書きません');
  // 必須にしていないジョブなら、書ける
  const added = edit(GATE_TEXT, GATE_TEXT_4, edit('  gate:\n', `${NEW_JOB.replace('    runs-on', '    strategy:\n      matrix:\n        os: [ubuntu-24.04]\n    runs-on')}  gate:\n`));
  assert.deepEqual(checkCi(added), []);
});

test('ほかのワークフロー：書けるきっかけは、手で動かす・時刻・呼ばれる・リリースと、main だけ・タグだけへの push', () => {
  const body = 'jobs:\n  a:\n    runs-on: ubuntu-24.04\n    steps:\n      - run: |\n          echo pull_request\n';
  for (const ok of [
    'on:\n  workflow_dispatch:\n',
    "on:\n  schedule:\n    - cron: '0 3 * * 1'\n",
    'on:\n  workflow_call:\n    inputs:\n      x:\n        type: string\n',
    'on:\n  release:\n    types: [published]\n',
    'on:\n  push:\n    branches: [main]\n',
    "on:\n  push:\n    tags: ['v*']\n",
    'on:\n  workflow_dispatch:\n  push:\n    branches: [main] # main だけ\n',
    "on:\n  push:\n    branches: [ 'main' ]\n",
    'on:\n  push:\n    branches: ["main"]\n',
    'name: pull_request を待たない\non:\n  workflow_dispatch:\n',
  ]) {
    assert.deepEqual(checkOtherWorkflow('x.yml', ok + body), [], ok);
  }
  for (const bad of [
    'on:\n  pull_request:\n',
    'on:\n  pull_request_target:\n    types: [opened]\n',
    'on:\n  pull_request_review:\n',
    'on:\n  deployment:\n',
    'on:\n  deployment_status:\n',
    'on:\n  merge_group:\n',
    'on:\n  push:\n',
    "on:\n  push:\n    branches: ['**']\n",
    'on:\n  push:\n    branches: [main, dev]\n',
    'on:\n  push:\n    branches:\n      - main\n',
    "on:\n  push:\n    branches: [main]\n    paths: ['x']\n",
    'on:\n  push: {}\n',
    'on: push\n',
    'on: [push, pull_request]\n',
    'on: workflow_dispatch\n',
    "'on':\n  workflow_dispatch:\n",
    'on:\n "pull_request":\n',
    'on:\n pull_request:\n',
    // 4つ以上の空白で字下げしたきっかけ（GitHub は読む）
    'on:\n    pull_request:\n',
    "on:\n    push:\n        branches: ['**']\n",
    'on:\n      workflow_dispatch:\n  pull_request:\n',
    'on:\n   workflow_dispatch:\n',
    'on:\n  workflow_dispatch:\n  push:\n    branches: [main]\n  push:\n',
    'on:\n  push:\n  workflow_dispatch:\n  push:\n    branches: [main]\n',
    '',
  ]) {
    assert.ok(checkOtherWorkflow('x.yml', bad + body).length >= 1, bad);
  }
  // 改行として読まれる字で隠したきっかけ
  assert.ok(checkOtherWorkflow('x.yml', `on:\n  workflow_dispatch:\n  # x${String.fromCharCode(0x0d)}  pull_request:\n${body}`).length >= 1);
  // まとめのジョブと同じ名前
  assert.equal(checkOtherWorkflow('x.yml', `on:\n  workflow_dispatch:\njobs:\n  a:\n    name: ${GATE_NAME}\n`).length, 1);
  assert.match(checkOtherWorkflow('x.yml', 'on: push\n')[0], /^x\.yml：/);
});

test('ci.yml では、秘密も、環境も、使わない', () => {
  stops(edit('      - run: node tools/guard/scan.mjs --all\n', "      - run: node tools/guard/scan.mjs --all\n        env:\n          TOKEN: ${{ secrets.TOKEN }}\n"), '秘密（secrets）を使いません');
  stops(edit('      - run: node tools/guard/scan.mjs --all\n', '      - run: |\n          echo "${{ SECRETS.TOKEN }}"\n          node tools/guard/scan.mjs --all\n'), '秘密（secrets）を使いません');
  stops(edit('  rust:\n', '  rust:\n    environment: production\n'), '環境（environment）を付けません');
});

test('ほかのワークフロー：秘密を使えるのは、決めた環境を付けたジョブの中だけ', () => {
  const head = 'on:\n  push:\n    branches: [main]\njobs:\n';
  const step = "      - run: deploy\n        env:\n          TOKEN: ${{ secrets.TOKEN }}\n";
  // 環境を付けたジョブ。秘密を使わないジョブは、環境が無くてよい。
  assert.deepEqual(checkOtherWorkflow('deploy.yml', `${head}  build:\n    runs-on: ubuntu-24.04\n    steps:\n      - run: build\n  a:\n    runs-on: ubuntu-24.04\n    environment: verification\n    steps:\n${step}  b:\n    environment: production # 承認つき\n    steps:\n${step}`), []);
  const bad = [
    // 環境が無い
    `${head}  a:\n    runs-on: ubuntu-24.04\n    steps:\n${step}`,
    // 環境が、前のジョブにだけある
    `${head}  a:\n    environment: production\n    steps:\n      - run: x\n  b:\n    steps:\n${step}`,
    // 文の中（run の塊）で使う・大文字で書く・全部を渡す
    `${head}  a:\n    steps:\n      - run: |\n          echo "\${{ secrets.TOKEN }}"\n`,
    `${head}  a:\n    steps:\n      - run: x\n        env:\n          T: \${{ SECRETS.TOKEN }}\n`,
    `${head}  a:\n    steps:\n      - run: x\n        env:\n          T: \${{ toJSON(secrets) }}\n`,
    // 環境の名前が、決めたものでない・式・入れ子の書き方
    `${head}  a:\n    environment: staging\n    steps:\n${step}`,
    `${head}  a:\n    environment: \${{ inputs.where }}\n    steps:\n${step}`,
    `${head}  a:\n    environment:\n      name: production\n    steps:\n${step}`,
    // 字下げが違って、ジョブの欄として読めない環境
    `${head}  a:\n    steps:\n${step}      environment: production\n`,
    // 呼ぶワークフローへ渡す・ジョブの外で使う
    `${head}  a:\n    uses: ./.github/workflows/other.yml\n    secrets: inherit\n`,
    `on:\n  push:\n    branches: [main]\nenv:\n  T: \${{ secrets.TOKEN }}\njobs:\n  a:\n    environment: production\n    steps:\n      - run: x\n`,
  ];
  for (const text of bad) assert.ok(checkOtherWorkflow('deploy.yml', text).length >= 1, text);
  assert.deepEqual(SECRET_ENVIRONMENTS, { verification: 'deploy.yml', production: 'deploy.yml', hosting: 'weekly.yml' });
});

test('ほかのワークフロー：環境ごとに、使ってよいワークフローは1つ（置き場所の鍵と、サイトの鍵を、混ぜない）', () => {
  const using = (environment) => `on:\n  workflow_dispatch:\njobs:\n  a:\n    environment: ${environment}\n    steps:\n      - run: deploy\n        env:\n          TOKEN: \${{ secrets.TOKEN }}\n`;
  for (const environment of ['verification', 'production', 'hosting']) {
    for (const file of ['deploy.yml', 'weekly.yml', 'x.yml']) {
      const problems = checkOtherWorkflow(file, using(environment));
      if (SECRET_ENVIRONMENTS[environment] === file) assert.deepEqual(problems, [], `${file} ${environment}`);
      else assert.match(problems.join(), new RegExp(`環境「${environment}」を使ってよいのは、${SECRET_ENVIRONMENTS[environment]} だけ`), `${file} ${environment}`);
    }
  }
  // 秘密を使わないジョブに付けても、止める。物の、もとからある名前（toString など）を、環境の名前と読まない。
  assert.equal(checkOtherWorkflow('weekly.yml', 'on:\n  workflow_dispatch:\njobs:\n  a:\n    environment: production\n    steps:\n      - run: x\n').length, 1);
  assert.match(checkOtherWorkflow('weekly.yml', using('toString')).join(), /書けるのは verification・production・hosting/);
});

/** 置き場所の設定の、今の中身（本物）。 */
const hostingText = (worker) => readFileSync(join(root, 'apps', worker, 'wrangler.jsonc'), 'utf8').replace(/\r\n/g, '\n');

test('置き場所の設定：今の2つは、通る。プログラム・結び付け・知らない欄を足すと、止まる', () => {
  for (const worker of ['pictures', 'mapdata']) {
    const text = hostingText(worker);
    assert.deepEqual(hostingProblems(worker, text), []);
    const adding = (line) => text.replace('  "name":', `  ${line},\n  "name":`);
    for (const line of [
      '"main": "src/index.js"',
      '"d1_databases": [{ "binding": "DB", "database_id": "x" }]',
      '"kv_namespaces": []',
      '"r2_buckets": []',
      '"services": [{ "binding": "S", "service": "www" }]',
      '"durable_objects": { "bindings": [] }',
      '"vars": { "A": "1" }',
      '"secrets": { "required": [] }',
      '"env": { "x": { "main": "a.js" } }',
      '"routes": ["example.com/*"]',
      '"triggers": { "crons": ["0 0 * * *"] }',
      '"build": { "command": "x" }',
      '"account_id": "x"',
      '"base_dir": "."',
      '"constructor": 1',
    ]) {
      assert.notEqual(adding(line), text);
      assert.match(hostingProblems(worker, adding(line)).join(), /書けません/, line);
    }
    for (const [from, to, why] of [
      ['"directory": "dist"', '"directory": "dist", "binding": "ASSETS"', /assets\.binding/],
      ['"directory": "dist"', '"directory": "dist", "run_worker_first": true', /assets\.run_worker_first/],
      ['"directory": "dist"', '"directory": "../web/dist"', /dist だけ/],
      ['"directory": "dist"', '"directory": ["dist"]', /assets\.directory/],
      ['"observability": { "enabled": false }', '"observability": { "enabled": false, "logs": { "enabled": true } }', /observability\.logs/],
      ['"logpush": false', '"logpush": [{ "main": "x" }]', /入れ物は書けません/],
      [`"name": "${worker}"`, '"name": "www"', /Worker の名前/],
    ]) {
      const changed = text.replace(from, to);
      assert.notEqual(changed, text, from);
      assert.match(hostingProblems(worker, changed).join(), why, to);
    }
    for (const odd of ['', '[]', 'null', '{ "name": "x", }', text.replace('"logpush"', '/* x */ "logpush"')]) assert.ok(hostingProblems(worker, odd).length >= 1, odd.slice(0, 20));
  }
});

test('main の保護との比べ（名前と、出どころ）', () => {
  const all = REQUIRED_NAMES.map((context) => ({ context, integration_id: GITHUB_ACTIONS_APP }));
  assert.deepEqual(compareRequired(all), []);
  assert.equal(compareRequired(all.slice(1)).length, 1);
  assert.equal(compareRequired([...all, { context: '知らない確かめ', integration_id: GITHUB_ACTIONS_APP }]).length, 1);
  assert.equal(compareRequired([]).length, REQUIRED_NAMES.length);
  // 出どころが決められていない・別の出どころ
  assert.equal(compareRequired([{ ...all[0], integration_id: null }, ...all.slice(1)]).length, 1);
  assert.equal(compareRequired([{ ...all[0], integration_id: 1 }, ...all.slice(1)]).length, 1);
});

// まとめのジョブが走らせる文を、実際に bash で動かす。bash が無い・環境の値が渡らない所（Windows の一部）では飛ばす。CI では飛ばさない（bash が無ければ落ちる）。
const bash = (results, count = 3, cwd = undefined) =>
  spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', gateScript(count).join('\n')], { cwd, env: { ...process.env, NEEDS: '{}', RESULTS: results }, encoding: 'utf8' });
const probe = spawnSync('bash', ['-c', 'echo "$PROBE"'], { env: { ...process.env, PROBE: 'ok' }, encoding: 'utf8' });
const hasBash = Boolean(process.env.CI) || (probe.status === 0 && probe.stdout.trim() === 'ok');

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
    // 置き場所の設定が無ければ、止まる。
    assert.match(run().stderr, /apps\/pictures\/wrangler\.jsonc がありません/);
    for (const worker of ['pictures', 'mapdata']) {
      mkdirSync(join(dir, 'apps', worker), { recursive: true });
      writeFileSync(join(dir, 'apps', worker, 'wrangler.jsonc'), hostingText(worker));
    }
    assert.equal(run().status, 0);
    writeFileSync(join(dir, 'apps', 'mapdata', 'wrangler.jsonc'), hostingText('mapdata').replace('  "name":', '  "main": "x.js",\n  "name":'));
    assert.match(run().stderr, /apps\/mapdata\/wrangler\.jsonc：「main」/);
    writeFileSync(join(dir, 'apps', 'mapdata', 'wrangler.jsonc'), hostingText('mapdata'));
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
