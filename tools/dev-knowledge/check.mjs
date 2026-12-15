#!/usr/bin/env node
// Dev_knowledge 自体の整合を確かめ、決め事の台帳を作る（DEV-DEC-0074）。
//
//   node tools/dev-knowledge/check.mjs           確かめる（食い違いがあれば終了コード 1）
//   node tools/dev-knowledge/check.mjs --write   台帳（Dev_knowledge/register.md）を作り直してから、確かめる
//
// 確かめること：
//   1. 置き場所：フォルダは2段まで。全部の文書が、入口（README.md）からたどれる。
//   2. 決め事（DK）：番号が重ならない・抜けない。状態・決めた日・改めた日が、決まった形で書いてある。
//   3. 参照：DK の番号（版つきなら今の版か）、Knowledge の決定の番号（今の版か）、文書へのリンク。
//   4. 台帳が、文書と合っている。
//   5. 記録：決め事の「決めた日・改めた日・やめた日」ごとに、その日の変更の記録（log.md）が、その番号に触れている。
//   6. 写し：Knowledge の文と、長く同じ文字が続く所が無い（Knowledge のサブモジュールがある手元でだけ確かめる）。
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DK_HEADING as HEADING, dkRefs, knowledgeRefs } from './refs.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
import { dkRoot as dk, loadPublicRecords, verifyPrivateRecords, privateHead } from '../traceability/public-records.mjs';
const publicOnly = process.argv.includes('--public');
if (publicOnly && process.argv.slice(2).some(a=>a!=='--public')) throw new Error('公開検査で編集はできません。');
const records = publicOnly ? loadPublicRecords() : null;
const registerPath = join(dk, 'register.md');
const STATES = ['今の決め事', 'やめた決め事', 'オーナー確認待ち'];
/** 経緯を書く文書。古い番号が出てきてよい。 */
const HISTORY_DOCS = new Set(['log.md']);
const GENERATED = new Set(['register.md']);

const errors = [];
const posix = (p) => p.split(sep).join('/');

function walk(dir, depth = 0) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (depth >= 2) errors.push(`${posix(relative(dk, p))}：フォルダは2段まで（分野／小分野）です。`);
      out.push(...walk(p, depth + 1));
    } else out.push(p);
  }
  return out;
}

const files = publicOnly ? [] : walk(dk);
const docs = files.filter((f) => f.endsWith('.md'));
const rel = (f) => posix(relative(dk, f));

// ---- 決め事を読む ---------------------------------------------------------

const STATE_LINE = /^- 状態：([^（]+)（決めた日 (\d{4}-\d{2}-\d{2})(?:／改めた日 (\d{4}-\d{2}-\d{2}))?(?:／やめた日 (\d{4}-\d{2}-\d{2}))?）(.*)$/;
const decisions = []; // { id, rev, title, state, decided, revised, retired, file, line, body }
for (const f of docs) {
  if (GENERATED.has(rel(f))) continue;
  const lines = readFileSync(f, 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const h = lines[i].match(HEADING);
    if (!h) {
      if (/^#{1,6} .*DK-\d{4}/.test(lines[i])) errors.push(`${rel(f)}:${i + 1}：決め事の見出しは「### DK-0000 題」の形にします。`);
      continue;
    }
    let j = i + 1;
    while (j < lines.length && lines[j].trim() === '') j++;
    const s = (lines[j] ?? '').match(STATE_LINE);
    let end = j;
    while (end < lines.length && !/^#{1,3} /.test(lines[end])) end++;
    const d = { id: h[1], rev: h[2] ?? '', title: h[3].trim(), file: rel(f), line: i + 1, body: lines.slice(i, end).join('\n') };
    if (!s) errors.push(`${d.file}:${i + 1}：${d.id} の見出しのすぐ下に「- 状態：今の決め事（決めた日 2026-01-01／改めた日 2026-01-02）」の形の行が要ります。`);
    else {
      Object.assign(d, { state: s[1].trim(), decided: s[2], revised: s[3] ?? '', retired: s[4] ?? '', after: s[5] });
      if (!STATES.includes(d.state)) errors.push(`${d.file}:${j + 1}：${d.id} の状態「${d.state}」は、${STATES.join('・')} のどれかにします。`);
      if (d.rev && !d.revised) errors.push(`${d.file}:${j + 1}：${d.id}${d.rev} は版が上がっているので、改めた日が要ります。`);
      if (d.state === 'やめた決め事' && (!d.retired || !/置き換え：/.test(d.after))) errors.push(`${d.file}:${j + 1}：やめた決め事には、やめた日と「置き換え：DK-0000」（無ければ「置き換え：なし」）を書きます。`);
      for (const [a, b] of [[d.decided, d.revised], [d.decided, d.retired]]) if (b && b < a) errors.push(`${d.file}:${j + 1}：${d.id} の日付の順が逆です。`);
    }
    decisions.push(d);
  }
}

const byId = new Map();
for (const d of decisions) {
  if (byId.has(d.id)) errors.push(`${d.file}:${d.line}：${d.id} が2か所にあります（${byId.get(d.id).file}）。決め事は1か所にだけ書きます。`);
  else byId.set(d.id, d);
}
if (publicOnly) for (const id of records.dkIds) {
  const [base,rev] = id.split('@');
  if (byId.has(base)) errors.push('公開用DK番号が重複しています。');
  byId.set(base,{id:base,rev:rev?'@'+rev:''});
}
const numbers = [...byId.keys()].map((id) => Number(id.slice(3))).sort((a, b) => a - b);
for (let n = 1; n <= (numbers.at(-1) ?? 0); n++) {
  if (!numbers.includes(n)) errors.push(`DK-${String(n).padStart(4, '0')} がありません。番号は詰めて使い、やめた決め事も消さずに残します。`);
}

// ---- 参照 -----------------------------------------------------------------

const idsFile = join(dk, 'traceability', 'knowledge-ids.json');
const knowledge = publicOnly ? records : JSON.parse(readFileSync(idsFile, 'utf8'));
const currentIds = new Set(knowledge.ids);
const currentByBase = new Map(knowledge.ids.map((id) => [id.replace(/@r\d+$/, ''), id]));

function checkRefs(text, where, { history = false } = {}) {
  const lines = text.split(/\r?\n/);
  lines.forEach((line, n) => {
    for (const m of line.matchAll(/DK-(\d{4})(@r\d+)?/g)) {
      if (m[1] === '0000') continue; // 書き方の見本
      const d = byId.get(`DK-${m[1]}`);
      if (!d) errors.push(`${where}:${n + 1}：${m[0]} という決め事はありません。`);
      else if (m[2] && m[2] !== d.rev && !history) errors.push(`${where}:${n + 1}：${m[0]} は古い版です（今は ${d.id}${d.rev || '（版なし）'}）。読み直してください。`);
    }
    if (history) return;
    for (const id of knowledgeRefs(line)) {
      if (currentIds.has(id)) continue;
      const now = currentByBase.get(id.replace(/@r\d+$/, ''));
      errors.push(`${where}:${n + 1}：${id} は、Knowledge の今の決定にありません${now ? `（今の版は ${now}）` : ''}。本文を読み直して、書き直してください。`);
    }
  });
}

for (const f of docs) {
  if (GENERATED.has(rel(f))) continue;
  const text = readFileSync(f, 'utf8');
  checkRefs(text, `Dev_knowledge/${rel(f)}`, { history: HISTORY_DOCS.has(rel(f)) });
  // 文書へのリンク
  for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    const target = m[1];
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    const p = resolve(dirname(f), decodeURI(target.split('#')[0]));
    if (!existsSync(p)) errors.push(`Dev_knowledge/${rel(f)}：リンク先がありません（${target}）。`);
  }
}

// Dev_knowledge の外（コード・道具・設定）から指している番号も確かめる。Knowledge の番号は、Dev_knowledge の中だけを見る。
let tracked = [];
try {
  tracked = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
} catch {
  // git が無い所では、Dev_knowledge の中だけを確かめる
}
for (const p of tracked) {
  if (p.startsWith('Dev_knowledge/') || p.startsWith('Knowledge') || !/\.(m?[jt]sx?|cjs|rs|toml|ya?ml|json|md|css|html|sh|ps1)$/.test(p)) continue;
  const abs = join(root, p);
  if (!existsSync(abs) || statSync(abs).size > 2 * 1024 * 1024) continue;
  const text = readFileSync(abs, 'utf8');
  if (!text.includes('DK-')) continue;
  text.split(/\r?\n/).forEach((line, n) => {
    for (const m of line.matchAll(/\bDK-(\d{4})(@r\d+)?/g)) {
      if (m[1] === '0000') continue; // 書き方の見本
      const d = byId.get(`DK-${m[1]}`);
      if (!d) errors.push(`${p}:${n + 1}：${m[0]} という決め事はありません。`);
      else if (m[2] && m[2] !== d.rev) errors.push(`${p}:${n + 1}：${m[0]} は古い版です（今は ${d.id}${d.rev || '（版なし）'}）。読み直してください。`);
    }
  });
}

if (publicOnly) {
  if (errors.length) { for (const e of errors) console.error('食い違い：'+e); process.exit(1); }
  console.log('公開用DK IDとコードの参照に食い違いなし（非公開本文は対象外）');
  process.exit(0);
}

// ---- 入口からたどれるか ---------------------------------------------------

const readme = join(dk, 'README.md');
const linked = new Set();
for (const m of readFileSync(readme, 'utf8').matchAll(/\]\(([^)\s#]+)(?:#[^)]*)?\)/g)) {
  if (!/^(https?:|mailto:)/.test(m[1])) linked.add(posix(relative(dk, resolve(dk, decodeURI(m[1])))));
}
for (const f of docs) {
  const r = rel(f);
  if (r !== 'README.md' && !linked.has(r)) errors.push(`Dev_knowledge/${r}：入口（README.md の目次）からたどれません。`);
}

// ---- 変更の記録 -----------------------------------------------------------

const logPath = join(dk, 'log.md');
const logByDate = new Map(); // 日付 → その日の記録が触れている決め事の番号
if (existsSync(logPath)) {
  let date = null;
  for (const line of readFileSync(logPath, 'utf8').split(/\r?\n/)) {
    const h = line.match(/^## (\d{4}-\d{2}-\d{2})/);
    if (h) date = h[1];
    else if (/^#{1,2} /.test(line)) date = null;
    if (!date) continue;
    const set = logByDate.get(date) ?? new Set();
    for (const id of dkRefs(line)) set.add(id);
    logByDate.set(date, set);
  }
}
for (const d of byId.values()) {
  for (const [name, date] of [['決めた日', d.decided], ['改めた日', d.revised], ['やめた日', d.retired]]) {
    if (date && !logByDate.get(date)?.has(d.id)) errors.push(`${d.file}:${d.line}：${d.id} の${name}（${date}）の記録が、Dev_knowledge/log.md の「## ${date}」にありません。何を変えたかを1行書きます。`);
  }
}

// ---- Knowledge の文を写していないか ---------------------------------------

/** 比べるときに外すもの：空白と、Markdown の飾り。 */
const squeeze = (t) => t.replace(/[\s*`>#|]+/g, '');
const japanese = (t) => (t.match(/[\u3040-\u30ff\u4e00-\u9fff]/g) ?? []).length;
const GRAM = 14; // この長さの並びが Knowledge にあれば「同じ」と見て、続く限りつなぐ
const COPY_LIMIT = 30; // つないだ所に、かなと漢字がこの数あれば止める

const knowledgeDir = join(root, 'Knowledge');
let copyChecked = false;
if (existsSync(join(knowledgeDir, 'knowledge'))) {
  copyChecked = true;
  const grams = new Set();
  const walkAll = (d) => (existsSync(d) ? readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walkAll(join(d, n)) : [join(d, n)])) : []);
  // 台帳（題の一覧）と変更履歴は、話題の文書から作られるので、読まない。
  const sources = [...walkAll(join(knowledgeDir, 'knowledge')), ...walkAll(join(knowledgeDir, 'research'))].filter(
    (f) => f.endsWith('.md') && !/[\\/](decision-register|log)\.md$/.test(f),
  );
  for (const f of sources) {
    const t = squeeze(readFileSync(f, 'utf8'));
    for (let i = 0; i + GRAM <= t.length; i++) grams.add(t.slice(i, i + GRAM));
  }
  for (const f of docs) {
    if (GENERATED.has(rel(f))) continue;
    readFileSync(f, 'utf8')
      .split(/\r?\n/)
      .forEach((line, n) => {
        const t = squeeze(line);
        let start = -1;
        let end = -1;
        const flush = () => {
          if (start >= 0 && japanese(t.slice(start, end)) >= COPY_LIMIT) {
            // 同じ所の文字は出さない（出力に Knowledge の文を写さないため）。
            errors.push(`Dev_knowledge/${rel(f)}:${n + 1}：空白を除いて ${start + 1} 文字目から ${end - start} 文字が、Knowledge の文と同じです。番号で指すか、自分の言葉で書き直します。`);
          }
        };
        for (let i = 0; i + GRAM <= t.length; i++) {
          if (!grams.has(t.slice(i, i + GRAM))) continue;
          if (start >= 0 && i <= end) end = i + GRAM;
          else {
            flush();
            start = i;
            end = i + GRAM;
          }
        }
        flush();
      });
  }
}

// ---- 台帳 -----------------------------------------------------------------

function buildRegister() {
  const rows = [...byId.values()]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((d) => {
      const refs = [...new Set(knowledgeRefs(d.body))].sort();
      return `| ${d.id}${d.rev} | ${d.state ?? '？'} | ${d.decided ?? ''} | ${d.revised || d.retired || ''} | ${d.title} | [${d.file}](${d.file}) | ${refs.join(' ')} |`;
    });
  return [
    '# 決め事の台帳',
    '',
    '<!-- 自動で作るファイルです。直すときは、元の文書を直してから `npm run check:dev-knowledge -- --write` を実行します。 -->',
    '',
    `全部の決め事（DK）の一覧です。中身は、それぞれの文書が正です。最後の列は、その決め事が根拠や前提として指している Knowledge の決定で、Knowledge が変わったときに、読み直す決め事を逆に引くために使います。`,
    '',
    '| 番号 | 状態 | 決めた日 | 改めた日・やめた日 | 題 | 文書 | 指している Knowledge の決定 |',
    '|---|---|---|---|---|---|---|',
    ...rows,
    '',
  ].join('\n');
}

const wanted = buildRegister();
if (process.argv.includes('--write')) {
  writeFileSync(registerPath, wanted);
  console.log(`台帳を作り直しました（決め事 ${byId.size} 件）。`);
}
const have = existsSync(registerPath) ? readFileSync(registerPath, 'utf8').replace(/\r\n/g, '\n') : '';
if (have !== wanted) errors.push('台帳（Dev_knowledge/register.md）が、文書と合っていません。`npm run check:dev-knowledge -- --write` で作り直してください。');

if (errors.length) {
  for (const e of [...new Set(errors)]) console.error(`食い違い：${e}`);
  console.error(`\n${new Set(errors).size} 件の食い違いがあります。`);
  process.exit(1);
}
if (!copyChecked) throw new Error('Knowledge の本文を確認できません。');
if (!process.argv.includes('--write') && !process.argv.includes('--draft')) verifyPrivateRecords();
console.log(`Dev_knowledge：文書 ${docs.length} 件・決め事 ${byId.size} 件に、食い違いなし（非公開版 ${privateHead().slice(0,12)}）`);
