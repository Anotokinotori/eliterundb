// CI のワークフロー（.github/workflows/ci.yml）の形を確かめる、読むだけの関数（DK-0028）。
//
// 何のためか：main の保護が必須にしているのは、まとめのジョブ（下の GATE_NAME）。
// ジョブを足したのに、まとめのジョブの needs に足し忘れると、そのジョブが落ちても main に入ってしまう。それを、入れる前に止める。
//
// 読み方：YAML の全部は読まない。このリポジトリの ci.yml の書き方（下の「読める形」）だけを読み、それ以外の書き方は止める。
// 限り：止めるのは、うっかり（足し忘れ・名前の書き換え・飛ばす書き方）だけ。わざと書き換える変更は、この道具ごと書き換えられるので、レビューで見る。

/** まとめのジョブの id と、表示の名前（main の保護が必須にしている名前。変えると、オーナーの操作が要る）。 */
export const GATE_ID = 'gate';
export const GATE_NAME = 'CI の全部が通ったか';

/** main の保護が、名前で必須にしている確かめ。まとめのジョブと、最初からある3つ（名前を変える・消すと、main に入れられなくなる）。 */
export const REQUIRED_NAMES = [
  GATE_NAME,
  '記録の整合（決定の追跡・Dev_knowledge）',
  '公開できない情報が入っていないか',
  'Rust（整形・lint・試験・WebAssembly）とライセンスの境目',
];

/** 決まった形の、きっかけと権限。変わった場所で絞らない（DK-0026）。権限は、読むだけ。 */
const ON_BLOCK = ['on:', '  pull_request:', '  push:', "    branches: ['**']", "    tags: ['**']"];
const PERMISSIONS_BLOCK = ['permissions:', '  contents: read'];

/** まとめのジョブの、決まった形。needs は、ほかの全部のジョブを、書いた順に並べる。 */
export function gateJob(ids) {
  return [
    `  ${GATE_ID}:`,
    `    name: ${GATE_NAME}`,
    '    if: always()',
    `    needs: [${ids.join(', ')}]`,
    '    runs-on: ubuntu-24.04',
    '    timeout-minutes: 5',
    '    steps:',
    '      - name: どのジョブも成功か（落ちた・飛ばされた・取り消されたものが1つでもあれば止める）',
    '        shell: bash',
    '        env:',
    '          NEEDS: ${{ toJSON(needs) }}',
    "          RESULTS: ${{ join(needs.*.result, ' ') }}",
    '        run: |',
    ...gateScript(ids.length).map((l) => `          ${l}`),
  ];
}

/** まとめのジョブが走らせる文（bash）。結果が count 個あって、全部が成功のときだけ通る。 */
export function gateScript(count) {
  return [
    'set -f',
    'echo "$NEEDS"',
    'n=0',
    'for r in $RESULTS; do',
    '  [[ "$r" == "success" ]] || { echo "成功でないジョブがあります（${RESULTS}）"; exit 1; }',
    '  n=$((n + 1))',
    'done',
    `[[ "$n" -eq ${count} ]] || { echo "ジョブの結果が ${count} 個ではありません（\${n} 個）"; exit 1; }`,
    'echo "全部のジョブが成功しました（${RESULTS}）"',
  ];
}

const KEY = /^(- +)?(["']?)([A-Za-z_<][A-Za-z0-9_<-]*)\2\s*:(?:\s+(.*))?$/;
const stripComment = (s) => s.replace(/\s+#.*$/, '').trimEnd();

/**
 * 行に分ける。空の行と、注釈だけの行は落とす。複数行の文字（| や > で始まる塊）の中身は、deep=true を付けて残す。
 * 返すのは { n（行の番号）, indent, body, deep, raw }。
 */
export function readLines(text) {
  const lines = [];
  const problems = [];
  let block = null;
  text.replace(/^﻿/, '').split(/\r?\n/).forEach((raw, i) => {
    const n = i + 1;
    if (raw.trim() === '') return;
    const indent = raw.match(/^ */)[0].length;
    if (block !== null) {
      if (indent > block) {
        lines.push({ n, indent, body: raw.slice(indent), deep: true, raw });
        return;
      }
      block = null;
    }
    if (/^\s*#/.test(raw)) return;
    if (raw.includes('\t')) problems.push(`${n} 行め：タブがあります（空白で書きます）。`);
    const body = raw.slice(indent);
    const m = body.match(/^(- +)?[^\s:#][^:]*:\s*[|>][+-]?[0-9]?\s*(#.*)?$/);
    if (m) block = indent + (m[1] ? m[1].length : 0);
    lines.push({ n, indent, body, deep: false, raw });
  });
  return { lines, problems };
}

/** 根の鍵ごとに、行をまとめる。 */
function topBlocks(lines, problems) {
  const blocks = new Map();
  let current = null;
  for (const l of lines) {
    if (l.indent === 0 && !l.deep) {
      const m = l.body.match(/^([A-Za-z_][A-Za-z0-9_-]*):(\s.*)?$/);
      if (!m) {
        problems.push(`${l.n} 行め：根の行が読めません（「名前:」の形で書きます）：${l.body}`);
        current = null;
        continue;
      }
      if (blocks.has(m[1])) problems.push(`${l.n} 行め：根の「${m[1]}」が2つあります。`);
      current = [l];
      blocks.set(m[1], current);
    } else if (current) {
      current.push(l);
    } else {
      problems.push(`${l.n} 行め：根の鍵の外にあります：${l.body}`);
    }
  }
  return blocks;
}

function sameBlock(name, got, want, problems) {
  const have = (got ?? []).map((l) => ' '.repeat(l.indent) + stripComment(l.body));
  if (have.join('\n') !== want.join('\n')) {
    problems.push(`「${name}」は、次の形に決めてあります（DK-0026・DK-0028）：\n${want.map((l) => `    ${l}`).join('\n')}`);
  }
}

/**
 * ci.yml の中身を確かめる。問題の文の配列を返す（空なら問題なし）。
 */
export function checkCi(text) {
  const { lines, problems } = readLines(text);
  const blocks = topBlocks(lines, problems);

  sameBlock('on', blocks.get('on'), ON_BLOCK, problems);
  sameBlock('permissions', blocks.get('permissions'), PERMISSIONS_BLOCK, problems);

  const jobsBlock = blocks.get('jobs');
  if (!jobsBlock) {
    problems.push('「jobs」がありません。');
    return problems;
  }
  if (stripComment(jobsBlock[0].body) !== 'jobs:') problems.push(`${jobsBlock[0].n} 行め：「jobs:」のあとに、同じ行で続けて書きません。`);

  // ジョブごとに分ける。
  const jobs = [];
  for (const l of jobsBlock.slice(1)) {
    if (l.deep) {
      jobs.at(-1)?.lines.push(l);
      continue;
    }
    if (l.indent === 2) {
      const m = stripComment(l.body).match(/^([A-Za-z_][A-Za-z0-9_-]*):$/);
      if (!m) {
        problems.push(`${l.n} 行め：ジョブの id が読めません（「id:」だけの行で書きます）：${l.body}`);
        continue;
      }
      if (jobs.some((j) => j.id === m[1])) problems.push(`${l.n} 行め：ジョブ「${m[1]}」が2つあります。`);
      jobs.push({ id: m[1], n: l.n, lines: [l], keys: new Map() });
      continue;
    }
    const job = jobs.at(-1);
    if (l.indent < 4 || !job) {
      problems.push(`${l.n} 行め：字下げが読めません（ジョブの id は2つ、その中身は4つ以上の空白）：${l.body}`);
      continue;
    }
    job.lines.push(l);
    const m = l.body.match(KEY);
    if (l.indent === 4) {
      if (!m || m[1] || m[2]) {
        problems.push(`${l.n} 行め：ジョブの欄が読めません（「欄: 値」の形で、引用符なしで書きます）：${l.body}`);
        continue;
      }
      if (job.keys.has(m[3])) problems.push(`${l.n} 行め：ジョブ「${job.id}」に、「${m[3]}」が2つあります。`);
      job.keys.set(m[3], stripComment(m[4] ?? ''));
    }
    // どの深さでも：確かめを飛ばす・落ちても通す書き方と、読めない書き方を止める。
    const key = m?.[3];
    const value = m?.[4] ?? '';
    if (key === 'continue-on-error') problems.push(`${l.n} 行め：continue-on-error は使いません（落ちた確かめが、通ったことになる）。`);
    if (key === 'if' && !(job.id === GATE_ID && l.indent === 4)) {
      problems.push(`${l.n} 行め：if で、ジョブや手順を飛ばしません（走らずに通ったことになる。DK-0026）。`);
    }
    if (key === 'permissions') problems.push(`${l.n} 行め：ジョブごとの permissions は書きません（根の「読むだけ」を使う）。要るときは、この道具と決め事を一緒に直します。`);
    if (key === '<<' || /^[&*]/.test(value)) problems.push(`${l.n} 行め：YAML の写し（&・*・<<）は使いません（この道具が読めない）。`);
    if (/(^|[\s:[,])\{(?!\{)/.test(l.body)) problems.push(`${l.n} 行め：{ … } の書き方は使いません（この道具が読めない）。`);
  }

  // ジョブの名前。
  const names = new Map();
  for (const job of jobs) {
    const name = job.keys.get('name');
    if (!name) {
      problems.push(`ジョブ「${job.id}」に、name がありません（確かめの名前になる）。`);
      continue;
    }
    if (/^["']|\$\{\{/.test(name)) problems.push(`ジョブ「${job.id}」の name は、引用符と式なしで書きます：${name}`);
    if (names.has(name)) problems.push(`ジョブ「${job.id}」と「${names.get(name)}」の name が同じです：${name}`);
    names.set(name, job.id);
  }
  for (const name of REQUIRED_NAMES) {
    if (!names.has(name)) problems.push(`必須にしてある確かめ「${name}」のジョブがありません（名前を変える・消すと、main に入れられなくなる）。`);
  }

  // まとめのジョブ：いちばん最後に置き、決まった形で、ほかの全部のジョブを needs に並べる。
  const others = jobs.filter((j) => j.id !== GATE_ID).map((j) => j.id);
  const gate = jobs.find((j) => j.id === GATE_ID);
  if (!gate) {
    problems.push(`まとめのジョブ「${GATE_ID}」がありません。`);
  } else if (others.length === 0) {
    problems.push('まとめのジョブのほかに、ジョブがありません。');
  } else {
    if (jobs.at(-1) !== gate) problems.push(`まとめのジョブ「${GATE_ID}」は、いちばん最後に置きます。`);
    const have = gate.lines.map((l) => (l.deep ? l.raw.trimEnd() : ' '.repeat(l.indent) + stripComment(l.body)));
    const want = gateJob(others);
    if (have.join('\n') !== want.join('\n')) {
      const firstDiff = want.findIndex((w, i) => w !== have[i]);
      const at = firstDiff === -1 ? want.length : firstDiff;
      problems.push(
        `まとめのジョブ「${GATE_ID}」が、決まった形と違います（ジョブを足したら、needs にも足します）。\n` +
          `    あるはずの行：${want[at] ?? '（ここで終わり）'}\n    いまの行　　：${have[at] ?? '（ありません）'}`,
      );
    }
  }
  return problems;
}

/**
 * ci.yml のほかのワークフローを確かめる。PR で走らせる確かめは、ci.yml に置く（ほかに置くと、まとめのジョブに入らない）。
 */
export function checkOtherWorkflow(file, text) {
  const { lines } = readLines(text);
  const problems = [];
  for (const l of lines) {
    if (l.deep) continue;
    const body = stripComment(l.body);
    if (/(^|[^A-Za-z0-9_])pull_request(_target)?([^A-Za-z0-9_]|$)/.test(body)) {
      problems.push(`${file}：${l.n} 行め：PR で走らせる確かめは、ci.yml に置きます（ここに置くと、まとめのジョブに入らず、落ちても main に入る）。`);
    }
    if (body.includes(GATE_NAME)) problems.push(`${file}：${l.n} 行め：まとめのジョブと同じ名前は、ほかのワークフローで使いません。`);
  }
  return problems;
}

/** main の保護が必須にしている名前（GitHub から読んだもの）を、この道具の一覧と比べる。 */
export function compareRequired(contexts) {
  const problems = [];
  for (const name of REQUIRED_NAMES) {
    if (!contexts.includes(name)) problems.push(`main の保護の必須の確かめに、「${name}」がありません。`);
  }
  for (const name of contexts) {
    if (!REQUIRED_NAMES.includes(name)) problems.push(`main の保護の必須の確かめ「${name}」が、この道具の一覧（REQUIRED_NAMES）にありません。`);
  }
  return problems;
}
