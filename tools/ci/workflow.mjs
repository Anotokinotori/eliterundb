// CI のワークフロー（.github/workflows/）の形を確かめる、読むだけの関数（DK-0028）。
//
// 何のためか：main の保護が必須にしているのは、まとめのジョブ（下の GATE_NAME）と、今ある3つのジョブの名前。
// ジョブを足したのに、まとめのジョブの needs に足し忘れると、そのジョブが落ちても main に入ってしまう。それを、入れる前に止める。
//
// 読み方：YAML の全部は読まない。行ごとに読み、決めた形（「欄: 値」の行と、| や > で始まる複数行の文字）だけを通して、それ以外の行は止める。
// 限り：止めるのは、うっかり（足し忘れ・名前の書き換え・飛ばす書き方）。わざと書き換える変更は、この道具ごと書き換えられるので、レビューで見る。

/** まとめのジョブの id と、表示の名前（main の保護が必須にしている名前。変えると、オーナーの操作が要る）。 */
export const GATE_ID = 'gate';
export const GATE_NAME = 'CI の全部が通ったか';

/** main の保護が、名前で必須にしている確かめ。まとめのジョブと、今ある3つ（名前を変える・消すと、main に入れられなくなる）。 */
export const REQUIRED_NAMES = [
  GATE_NAME,
  '記録の整合（決定の追跡・Dev_knowledge）',
  '公開できない情報が入っていないか',
  'Rust（整形・lint・試験・WebAssembly）とライセンスの境目',
];

/** 必須の確かめの出どころ（GitHub Actions の番号）。main の保護は、名前と一緒に、出どころも決めている。 */
export const GITHUB_ACTIONS_APP = 15368;

/** ci.yml の根に書ける鍵。ほかの根の設定（env・defaults など）は、まとめのジョブを含む全部のジョブに効くので、足すときは決め事と道具を一緒に直す。 */
const ROOT_KEYS = ['name', 'on', 'permissions', 'jobs'];

/** 決まった形の、きっかけと権限。変わった場所で絞らない（DK-0026）。権限は、読むだけ。 */
const ON_BLOCK = ['on:', '  pull_request:', '  push:', "    branches: ['**']", "    tags: ['**']"];
const PERMISSIONS_BLOCK = ['permissions:', '  contents: read'];

/** ほかのワークフローに書けるきっかけ。PR の確かめとして数えられるもの（全部の枝への push・PR の系・載せる系）は、ここに無い。 */
const OTHER_TRIGGERS = ['workflow_dispatch', 'schedule', 'workflow_call', 'release', 'push'];
/**
 * 秘密（鍵）を使うジョブに付ける、GitHub の環境の名前 → それを使ってよい、ただ1つのワークフロー（DK-0017・DK-0032・DK-0123）。
 * 環境の側で、出せる枝と承認を決める。hosting（置き場所だけのアカウントの鍵。承認なし）と、サイトの2つは、同じワークフローに置かない。
 */
export const SECRET_ENVIRONMENTS = { verification: 'deploy.yml', production: 'deploy.yml', hosting: 'weekly.yml' };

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

/** 読める行の形：「欄: 値」か「- 欄: 値」。欄の名前は、引用符・印（? ! & *）なしの、英数字と - _ だけ。 */
const KEY = /^(- +)?([A-Za-z_][A-Za-z0-9_-]*)\s*:(?:\s+(.*))?$/;
/** YAML が改行として読む、LF のほかの字（CR だけ・NEL・LS・PS）。行の分け方が、この道具と GitHub でずれる。 */
const OTHER_BREAKS = new RegExp(`[${String.fromCharCode(0x0d, 0x85, 0x2028, 0x2029)}]`);
const stripComment = (s) => s.replace(/(^|\s+)#.*$/, '').trimEnd();

/**
 * 行に分ける。空の行と、注釈だけの行は落とす。複数行の文字（| や > で始まる塊）の中身は、deep=true を付けて残す。
 * 返すのは { n（行の番号）, indent, body, deep, raw }。
 */
export function readLines(text) {
  const lines = [];
  const problems = [];
  let block = null;
  const body0 = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  body0.split(/\r?\n/).forEach((raw, i) => {
    const n = i + 1;
    if (OTHER_BREAKS.test(raw)) problems.push(`${n} 行め：行の途中に、改行として読まれる字（CR だけ・U+0085・U+2028・U+2029）があります。`);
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
        problems.push(`${l.n} 行め：根の行が読めません（「名前:」の形で、引用符なしで書きます）：${l.body}`);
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

/** 値が、{ … } の書き方（1行の入れ子）か。式（${{ … }}）と、文の中の { は数えない。 */
function isFlowMapping(value) {
  const v = stripComment(value);
  return /^\{/.test(v) || (/^\[/.test(v) && /(^|[^${])\{(?!\{)/.test(v));
}

/**
 * ci.yml の中身を確かめる。問題の文の配列を返す（空なら問題なし）。
 */
export function checkCi(text) {
  const { lines, problems } = readLines(text);
  const blocks = topBlocks(lines, problems);

  for (const [key, block] of blocks) {
    if (!ROOT_KEYS.includes(key)) {
      problems.push(`${block[0].n} 行め：根の「${key}」は書きません（書けるのは ${ROOT_KEYS.join('・')}。全部のジョブに効く設定は、決め事と道具を一緒に直してから足します）。`);
    }
  }
  if ((blocks.get('name') ?? []).length > 1) problems.push('根の「name」は、1行で書きます。');
  sameBlock('on', blocks.get('on'), ON_BLOCK, problems);
  sameBlock('permissions', blocks.get('permissions'), PERMISSIONS_BLOCK, problems);

  // ci.yml は、全部の枝と PR で動く。秘密も、環境も、使わない（秘密を使うのは、ほかのワークフローの、環境を付けたジョブだけ）。
  for (const l of lines) {
    if (/secrets/i.test(l.deep ? l.body : stripComment(l.body))) problems.push(`${l.n} 行め：ci.yml では、秘密（secrets）を使いません：${l.body}`);
    if (!l.deep && /^environment\s*:/.test(l.body)) problems.push(`${l.n} 行め：ci.yml のジョブに、環境（environment）を付けません：${l.body}`);
  }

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
        problems.push(`${l.n} 行め：ジョブの id が読めません（「id:」だけの行で、引用符なしで書きます）：${l.body}`);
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
    // ジョブの中の行は、どの深さでも「欄: 値」か「- 欄: 値」の形だけ。それ以外（引用符つきの鍵・? の鍵・印つきの鍵・値だけの行）は、読み違えるので止める。
    const m = l.body.match(KEY);
    if (!m) {
      problems.push(`${l.n} 行め：読めない行です（「欄: 値」か「- 欄: 値」の形で、欄の名前は引用符なしで書きます）：${l.body}`);
      continue;
    }
    const [, dash, key, rest] = m;
    const value = rest ?? '';
    if (l.indent === 4) {
      if (dash) {
        problems.push(`${l.n} 行め：ジョブの欄が読めません（手順の列は、steps より深く書きます）：${l.body}`);
        continue;
      }
      if (job.keys.has(key)) problems.push(`${l.n} 行め：ジョブ「${job.id}」に、「${key}」が2つあります。`);
      job.keys.set(key, stripComment(value));
    }
    // 確かめを飛ばす・落ちても通す書き方と、この道具が中を見ない書き方を止める。
    if (key === 'continue-on-error') problems.push(`${l.n} 行め：continue-on-error は使いません（落ちた確かめが、通ったことになる）。`);
    if (key === 'if' && !(job.id === GATE_ID && l.indent === 4)) {
      problems.push(`${l.n} 行め：if で、ジョブや手順を飛ばしません（走らずに通ったことになる。DK-0026）。`);
    }
    if (key === 'permissions') problems.push(`${l.n} 行め：ジョブごとの permissions は書きません（根の「読むだけ」を使う）。要るときは、決め事と道具を一緒に直します。`);
    if (key === 'uses' && l.indent === 4) problems.push(`${l.n} 行め：ジョブから、ほかのワークフローを呼びません（呼ばれる側の中を、この道具が見ない）。要るときは、決め事と道具を一緒に直します。`);
    if (key === 'uses' && /^["']?\.\.?[\\/]/.test(value)) problems.push(`${l.n} 行め：リポジトリの中の Action（./ で始まる uses）は使いません（その中を、この道具が見ない）。要るときは、決め事と道具を一緒に直します。`);
    if (key === 'shell' && stripComment(value) !== 'bash') problems.push(`${l.n} 行め：shell は bash だけにします（ほかの書き方は、文の途中の失敗で止まらないことがある）。`);
    if (/^[&*!]/.test(value)) problems.push(`${l.n} 行め：YAML の写しと印（&・*・!）は使いません（この道具が読めない）。`);
    if (isFlowMapping(value)) problems.push(`${l.n} 行め：{ … } の書き方は使いません（この道具が読めない）。`);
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
    if (REQUIRED_NAMES.includes(name) && job.keys.has('strategy')) {
      problems.push(`ジョブ「${job.id}」に、strategy は書きません（確かめの名前が変わり、必須にしてある名前と合わなくなる）。`);
    }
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
        `まとめのジョブ「${GATE_ID}」が、決まった形と違います（ジョブを足したら、needs と、結果を数える数を直します）。\n` +
          `    あるはずの行：${want[at] ?? '（ここで終わり）'}\n    いまの行　　：${have[at] ?? '（ありません）'}`,
      );
    }
  }
  return problems;
}

/**
 * ci.yml のほかのワークフローを確かめる。PR の確かめとして数えられるきっかけのものは、ci.yml に置く（ほかに置くと、まとめのジョブに入らない）。
 * 書けるきっかけは、手で動かす・時刻・呼ばれる・リリースと、main だけ・タグだけへの push。
 * 秘密（secrets）を使えるのは、決めた環境（SECRET_ENVIRONMENTS）を付けたジョブの中だけ。環境ごとに、使ってよいワークフローも決まっている。
 */
export function checkOtherWorkflow(file, text) {
  const { lines, problems: readProblems } = readLines(text);
  const problems = [];
  const blocks = topBlocks(lines, problems);
  problems.push(...readProblems);

  for (const l of lines) {
    if (!l.deep && stripComment(l.body).includes(GATE_NAME)) problems.push(`${l.n} 行め：まとめのジョブと同じ名前は、ほかのワークフローで使いません。`);
  }

  const on = blocks.get('on');
  if (!on) {
    problems.push('根の「on」がありません（引用符なしで書きます）。');
  } else if (stripComment(on[0].body) !== 'on:') {
    problems.push(`${on[0].n} 行め：「on:」は、きっかけを1行ずつ下に並べる形で書きます（同じ行に続けて書くと、この道具が読めない）。`);
  } else {
    const pushes = [];
    let push = null;
    let seen = false;
    for (const l of on.slice(1)) {
      if (l.deep) continue;
      const m = stripComment(l.body).match(KEY);
      const key = m && !m[1] ? m[2] : null;
      // きっかけは、2つの空白の字下げで書く。それより前に、深い行が来たら、きっかけを読み落とすので止める。
      if (l.indent !== 2 && !seen) {
        problems.push(`${l.n} 行め：字下げが読めません（きっかけは、2つの空白で字下げして書きます）：${l.body}`);
        continue;
      }
      if (l.indent === 2) {
        seen = true;
        if (!OTHER_TRIGGERS.includes(key)) {
          problems.push(`${l.n} 行め：このきっかけは、ほかのワークフローに書きません（書けるのは ${OTHER_TRIGGERS.join('・')}。PR の確かめは、ci.yml に置く）：${l.body}`);
        }
        push = key === 'push' ? { n: l.n, branches: null, tags: false, inline: stripComment(m[3] ?? '') } : null;
        if (push) pushes.push(push);
      } else if (l.indent < 4) {
        problems.push(`${l.n} 行め：字下げが読めません（きっかけは2つ、その中身は4つ以上の空白）：${l.body}`);
      } else if (push && l.indent === 4) {
        if (key === 'branches') push.branches = stripComment(m[3] ?? '').replace(/[\s'"]/g, '');
        else if (key === 'tags') push.tags = true;
        else problems.push(`${l.n} 行め：push に書けるのは、branches（main だけ）と tags です：${l.body}`);
      }
    }
    for (const p of pushes) {
      if (p.inline) problems.push(`${p.n} 行め：push の絞り方は、下の行に書きます。`);
      if (p.branches !== null && p.branches !== '[main]') problems.push(`${p.n} 行め：ほかのワークフローの push は、枝を main だけ（branches: [main]）にします。`);
      if (p.branches === null && !p.tags) problems.push(`${p.n} 行め：ほかのワークフローの push は、main だけか、タグだけに絞ります（全部の枝への push は、PR の確かめとして数えられる）。`);
    }
  }
  problems.push(...secretProblems(file, blocks));
  return problems.map((p) => `${file}：${p}`);
}

/**
 * 秘密を使う所を確かめる。「secrets」の字が出てよいのは、決めた環境を付けたジョブの中だけ
 * （環境を付けないジョブは、どの枝から動いても秘密を読めてしまう。環境の側の決まりが効かない）。
 * 字で探すので、秘密と関わりのない文に「secrets」と書いても止まる（書かない）。
 */
function secretProblems(file, blocks) {
  const problems = [];
  const uses = (l) => /secrets/i.test(l.deep ? l.body : stripComment(l.body));
  for (const [name, lines] of blocks) {
    if (name === 'jobs') continue;
    for (const l of lines) if (uses(l)) problems.push(`${l.n} 行め：秘密（secrets）は、ジョブの中でだけ使います：${l.body}`);
  }
  const jobs = [];
  let job = null;
  for (const l of (blocks.get('jobs') ?? []).slice(1)) {
    if (!l.deep && l.indent <= 2) {
      const m = l.indent === 2 ? stripComment(l.body).match(KEY) : null;
      job = { n: l.n, id: m && !m[1] ? m[2] : null, environment: null, secrets: [] };
      jobs.push(job);
      if (!job.id) problems.push(`${l.n} 行め：ジョブの行が読めません（2つの空白で字下げした「名前:」の形で書きます）：${l.body}`);
      continue;
    }
    if (!job) continue;
    if (uses(l)) job.secrets.push(l.n);
    if (!l.deep && l.indent === 4) {
      const m = stripComment(l.body).match(KEY);
      if (m && !m[1] && m[2] === 'environment') job.environment = { n: l.n, value: stripComment(m[3] ?? '') };
      if (m && !m[1] && m[2] === 'secrets') problems.push(`${l.n} 行め：呼ぶワークフローへ、秘密を渡しません：${l.body}`);
    }
  }
  for (const j of jobs) {
    if (j.environment && !Object.hasOwn(SECRET_ENVIRONMENTS, j.environment.value)) {
      problems.push(`${j.environment.n} 行め：環境は、名前を同じ行にそのまま書きます（書けるのは ${Object.keys(SECRET_ENVIRONMENTS).join('・')}）。`);
    } else if (j.environment && SECRET_ENVIRONMENTS[j.environment.value] !== file) {
      problems.push(`${j.environment.n} 行め：環境「${j.environment.value}」を使ってよいのは、${SECRET_ENVIRONMENTS[j.environment.value]} だけです。`);
    }
    if (j.secrets.length && !j.environment) {
      problems.push(`${j.secrets[0]} 行め：秘密（secrets）を使うジョブ「${j.id ?? '?'}」に、環境（environment）が付いていません。`);
    }
  }
  return problems;
}

/**
 * main の保護が必須にしている確かめ（GitHub から読んだもの。{ context, integration_id } の配列）を、この道具の一覧と比べる。
 */
export function compareRequired(checks) {
  const problems = [];
  const contexts = checks.map((c) => c.context);
  for (const name of REQUIRED_NAMES) {
    if (!contexts.includes(name)) problems.push(`main の保護の必須の確かめに、「${name}」がありません。`);
  }
  for (const c of checks) {
    if (!REQUIRED_NAMES.includes(c.context)) problems.push(`main の保護の必須の確かめ「${c.context}」が、この道具の一覧（REQUIRED_NAMES）にありません。`);
    else if (c.integration_id !== GITHUB_ACTIONS_APP) problems.push(`main の保護の必須の確かめ「${c.context}」の出どころが、GitHub Actions に決められていません。`);
  }
  return problems;
}
