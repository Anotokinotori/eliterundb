#!/usr/bin/env node
// Knowledge の決定と、作業の単位（機能・画面・データ・連携）の対応に、漏れが無いかを両方向で確かめる。
//
//   node tools/traceability/check.mjs            確かめる（漏れがあれば終了コード 1）
//   node tools/traceability/check.mjs --sync-ids Knowledge のサブモジュールから、決定の番号の一覧を取り直す
//   node tools/traceability/check.mjs --unit RT01 1つの単位に効く決定の番号を出す（Issue を書くときに使う）
//   node tools/traceability/check.mjs --issue RT01 1つの単位の Issue の下書き（目的・効く決定の番号・接点・書く役の欄）を出す
//   node tools/traceability/check.mjs --changed <古い版> Knowledge の古い版から今の版までに、足された・変わった決定の番号と、
//                                                    決定の外の文・具体例が変わった文書を出す（読み直す一覧）。
//                                                    --no-units を付けると、今の振り分けを出さない（監査のとき）
//
// 決定の本文はここに写さない。番号だけを持つ（本文は非公開の Knowledge が正）。
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { knowledgeRefs, sections } from '../dev-knowledge/refs.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
import { dkRoot, privateHead, loadPublicRecords, readDecisionIds, readDecisions, verifyPrivateRecords } from './public-records.mjs';
const dir = join(dkRoot, 'traceability');
const registerPath = join(root, 'Knowledge', 'knowledge', 'decision-register.md');
const idsPath = join(dir, 'knowledge-ids.json');

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const baseOf = (id) => id.replace(/@r\d+$/, '');

function knowledgeCommit() {
  try {
    return privateHead();
  } catch {
    return null;
  }
}

const args = process.argv.slice(2);
const publicOnly = args.includes('--public');
const hasSubmodule = !publicOnly && existsSync(registerPath);
if (!publicOnly && !hasSubmodule) { console.error('非公開の Knowledge が必要です。'); process.exit(2); }
if (publicOnly && args.some(a=>a!=='--public')) { console.error('公開検査に編集・調査の引数は使えません。'); process.exit(2); }

if (args.includes('--sync-ids')) {
  if (!hasSubmodule) {
    console.error('Knowledge のサブモジュールがありません（git submodule update --init）。');
    process.exit(2);
  }
  const ids = readDecisionIds();
  writeFileSync(idsPath, JSON.stringify({ ids }, null, 1) + '\n');
  console.log(`決定の番号を取り直しました：${ids.length} 件（Knowledge ${knowledgeCommit()}）`);
  process.exit(0);
}

const DECISION_START = /^\*\*([A-Z][A-Z0-9]*-DEC-\d{4}(?:@r\d+)?)（/;

/**
 * Knowledge のある版を読む。比べるためだけに使い、本文は出さない。
 * 返すもの：{ bodies: 決定の番号 → 本文, rest: 文書 → 決定の外の文（具体例は文書の全部） }
 */
function readKnowledge(rev) {
  const k = join(root, 'Knowledge');
  const opt = { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 };
  // 根にある指示と入口の文書（AGENTS.md・README.md）も、決定の外の文として比べる
  // 日本語の名前の文書も読む（引用符つきの名前にしない）
  const files = execFileSync('git', ['-C', k, '-c', 'core.quotePath=false', 'ls-tree', '-r', '--name-only', rev, 'knowledge', 'AGENTS.md', 'README.md'], opt)
    .split('\n')
    .filter((f) => f.endsWith('.md') && !f.endsWith('decision-register.md') && !f.endsWith('governance/log.md'));
  const bodies = new Map();
  const rest = new Map();
  for (const f of files) {
    const lines = execFileSync('git', ['-C', k, 'show', `${rev}:${f}`], opt).split(/\r?\n/);
    const outside = [];
    for (let i = 0; i < lines.length; i++) {
      const m = f.includes('/examples/') || !f.startsWith('knowledge/') ? null : lines[i].match(DECISION_START);
      if (!m) {
        outside.push(lines[i]);
        continue;
      }
      let j = i + 1;
      while (j < lines.length && !/^\*\*[A-Z][A-Z0-9]*-DEC-\d{4}/.test(lines[j]) && !lines[j].startsWith('#')) j++;
      bodies.set(m[1], lines.slice(i, j).join('\n').trimEnd());
      i = j - 1;
    }
    rest.set(f, outside.join('\n').trimEnd());
  }
  return { bodies, rest };
}

/** Dev_knowledge の中で、その決定を指している所。決め事（DK）の番号と、決め事の外で指している文書。 */
function referring(base) {
  const dks = new Set();
  const docs = new Set();
  const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
  for (const f of walk(dkRoot).filter((x) => x.endsWith('.md') && !/[\\/](log|register)\.md$/.test(x))) {
    for (const sec of sections(readFileSync(f, 'utf8'))) {
      if (!knowledgeRefs(sec.text).some((id) => baseOf(id) === base)) continue;
      if (sec.dk) dks.add(sec.dk);
      else docs.add(relative(dkRoot, f).split(sep).join('/'));
    }
  }
  return { dks: [...dks].sort(), docs: [...docs].sort() };
}
const dkReferring = (base) => referring(base).dks;

if (args.includes('--changed')) {
  const oldRev = args[args.indexOf('--changed') + 1];
  if (!hasSubmodule || !oldRev || oldRev.startsWith('-')) {
    console.error('使い方：--changed <古い版>（Knowledge のサブモジュールが要ります）');
    process.exit(2);
  }
  const { bodies: before, rest: restBefore } = readKnowledge(oldRev);
  const { bodies: after, rest: restAfter } = readKnowledge('HEAD');
  const alloc = readJson(join(dir, 'allocation.json')).decisions;
  // --no-units：今の振り分けを出さない（監査するAIが、先に自分で振り分けるため）
  const hideUnits = args.includes('--no-units');
  const where = (id) => {
    const a = alloc[id] ?? Object.entries(alloc).find(([k]) => baseOf(k) === baseOf(id))?.[1];
    const { dks, docs } = referring(baseOf(id));
    const parts = [];
    if (!hideUnits) parts.push(`単位：${a ? a.units.join(' ') : '（未振り分け）'}`);
    if (dks.length) parts.push(`指している決め事：${dks.join(' ')}`);
    if (docs.length) parts.push(`決め事の外で指している文書：${docs.join(' ')}`);
    return parts.join('／');
  };
  const oldBases = new Map([...before.keys()].map((k) => [baseOf(k), k]));
  const groups = { 足された: [], 版が上がった: [], 本文だけ変わった: [], 消えた: [] };
  const row = (label, id) => [label, where(id)].filter(Boolean).join('　');
  for (const [id, body] of after) {
    if (before.has(id)) {
      if (before.get(id) !== body) groups['本文だけ変わった'].push(row(id, id));
    } else if (oldBases.has(baseOf(id))) groups['版が上がった'].push(row(`${oldBases.get(baseOf(id))} → ${id}`, id));
    else groups['足された'].push(row(id, id));
  }
  const newBases = new Set([...after.keys()].map(baseOf));
  for (const id of before.keys()) if (!newBases.has(baseOf(id))) groups['消えた'].push(row(id, id));
  console.log(`Knowledge ${oldRev} → ${knowledgeCommit()}：読み直す決定（番号だけ。本文は Knowledge で読む）`);
  for (const [name, list] of Object.entries(groups)) {
    console.log(`\n${name}（${list.length}）`);
    for (const l of list) console.log(`  ${l}`);
  }
  // 決定の外の文（文書の前書き・台帳・未決や提案の節）と、具体例。どの決定に効くかは、読んで確かめる。
  const changedDocs = [];
  for (const f of new Set([...restBefore.keys(), ...restAfter.keys()])) {
    if (restBefore.get(f) === restAfter.get(f)) continue;
    changedDocs.push(`${f}${!restBefore.has(f) ? '（足された）' : !restAfter.has(f) ? '（消えた）' : ''}`);
  }
  console.log(`\n決定の外の文・具体例が変わった文書（${changedDocs.length}。Knowledge の中の場所）`);
  for (const f of changedDocs.sort()) console.log(`  Knowledge/${f}`);
  console.log('\n注意：この一覧は手元で読むためのものです。文書の名前を、公開の場所に写しません。');
  process.exit(0);
}

const publicRecords = publicOnly ? loadPublicRecords() : null;
const units = publicRecords?.units ?? readJson(join(dir, 'units.json'));
const allocation = publicRecords?.allocation ?? readJson(join(dir, 'allocation.json'));
const pinned = publicRecords ?? { ...readJson(idsPath), knowledgeCommit: knowledgeCommit() };
const unitIds = new Set(units.units.map((u) => u.id));
const wide = new Set(units.wide.map((u) => u.id));
const roles = new Set(units.roles.map((r) => r.id));

/** 1つの決定が効く単位。 */
const unitsOf = (d) => d.units ?? [];
/** サイトのデザインのルールに従う画面を持つ単位か（管理者の画面は含めない）。 */
const hasScreen = (unit) => unit.ui === 'site' || unit.ui === 'app';

if (args.includes('--unit')) {
  const u = args[args.indexOf('--unit') + 1];
  if (!unitIds.has(u)) {
    console.error(`知らない単位です：${u}`);
    process.exit(2);
  }
  const direct = [];
  const viaAll = [];
  const viaAllUi = [];
  const viaAllAi = [];
  const unit = units.units.find((x) => x.id === u);
  for (const [id, d] of Object.entries(allocation.decisions)) {
    const us = unitsOf(d);
    if (us.includes(u)) direct.push(id);
    else if (us.includes('ALL-UI') && hasScreen(unit)) viaAllUi.push(id);
    else if (us.includes('ALL')) viaAll.push(id);
    else if (us.includes('ALL-AI')) viaAllAi.push(id);
  }
  console.log(`${u} ${unit.name}`);
  console.log(`この単位に直接効く決定（${direct.length}）：${direct.join(' ')}`);
  if (hasScreen(unit)) console.log(`画面を持つ単位に共通で効く決定（${viaAllUi.length}）：${viaAllUi.join(' ')}`);
  console.log(`全部の単位に効く決定（${viaAll.length}）：${viaAll.join(' ')}`);
  console.log(`実装するAIの判断のしかた（${viaAllAi.length}）：${viaAllAi.join(' ')}`);
  process.exit(0);
}

if (args.includes('--issue')) {
  const u = args[args.indexOf('--issue') + 1];
  const unit = units.units.find((x) => x.id === u);
  if (!unit) {
    console.error(`知らない単位です：${u}`);
    process.exit(2);
  }
  const byRole = new Map();
  const shared = { 'ALL-UI': [], ALL: [], 'ALL-AI': [] };
  for (const [id, d] of Object.entries(allocation.decisions)) {
    const us = unitsOf(d);
    if (us.includes(u)) byRole.set(d.role, [...(byRole.get(d.role) ?? []), id]);
    else if (us.includes('ALL-UI') && hasScreen(unit)) shared['ALL-UI'].push(id);
    else if (us.includes('ALL')) shared.ALL.push(id);
    else if (us.includes('ALL-AI')) shared['ALL-AI'].push(id);
  }
  const direct = [...byRole.values()].flat();
  const dks = [...new Set(direct.flatMap((id) => dkReferring(baseOf(id))))].sort();
  const contacts = readJson(join(dir, 'contacts.json')).contacts;
  const mine = contacts.filter((c) => c.from.includes(u) || c.to.includes(u));
  const out = [
    `<!-- 題：[${u}] ${unit.name} -->`,
    '## 目的',
    '',
    unit.scope,
    '',
    `## 効く決定（Knowledge ${pinned.knowledgeCommit} の時点。本文は Knowledge で読む）`,
    '',
    ...[...byRole].map(([role, ids]) => `- この単位に直接（${role}・${ids.length}）：${ids.join(' ')}`),
    ...(hasScreen(unit) ? [`- 画面を持つ単位に共通（${shared['ALL-UI'].length}）：${shared['ALL-UI'].join(' ')}`] : []),
    `- 全部の単位に共通（${shared.ALL.length}）：${shared.ALL.join(' ')}`,
    `- 実装するAIの判断のしかた（${shared['ALL-AI'].length}）：${shared['ALL-AI'].join(' ')}`,
    '',
    '## 関係する決め事（Dev_knowledge）',
    '',
    dks.length ? dks.join(' ') : '（この単位に直接効く決定を指している決め事は、まだありません）',
    '',
    '## ほかの単位との接点',
    '',
    ...(mine.length ? mine.map((c) => `- ${c.id}：${c.from.join('・')} → ${c.to.join('・')}（${c.kind}）`) : ['（台帳に、この単位の接点はありません）']),
    '',
    '## 書く役',
    '',
    '（親〔進行管理〕のAIが決めて書く。分け方と、添える理由の書き方は DEV-DEC-0051@r10 の4・DEV-DEC-0083@r6・DK-0023。任せたものは、戻った結果を親が確かめてから入れる）',
    '',
    '## 終わりの目安',
    '',
    '- Knowledge の決定どおりに、実際に操作して動く。確かめは、書いたAIとは別のAIが行う（DEV-DEC-0051@r10・0055）。',
    '- 決めたことのうち、ほかの作業にも効くものと、Knowledge に根拠が無いまま決めたものを、対応する非公開コミットの Dev_knowledge に書き足した（DEV-DEC-0054）。',
    '- 利用者に見える変更は、PR に「見せる」のラベルを付け、画像は載せずに、オーナーに別に送った（DEV-DEC-0054・DK-0023）。',
    '',
  ];
  console.log(out.join('\n'));
  process.exit(0);
}

const errors = [];
const warnings = [];

// 1. Knowledge の今の決定と、控えてある番号の一覧が合っているか（サブモジュールがあるときだけ）。
let current = pinned.ids;
if (hasSubmodule) {
  const { ids, missing, extra, lost, odd } = readDecisions();
  current = ids;
  if (missing.length || extra.length)
    warnings.push(`Knowledge の台帳が、文書の見出しと違います（台帳に無い：${missing.join(' ') || 'なし'}／台帳にだけある：${extra.join(' ') || 'なし'}）。番号は、見出しのほうで確かめました。`);
  // 台帳は見出しから作る。台帳にある決定の見出しが、1つも見つからないなら、読み落としているおそれがある（注意だけで通すと、だれも振り分けない）。
  if (lost.length) errors.push(`${lost.join(' ')}：Knowledge の台帳にありますが、文書の見出しに見つかりません（見出しの形が替わったか、台帳が古いか、どちらかです）。`);
  if (odd.length) errors.push(`${odd.join(' ')}：決定の見出しのように見えますが、決まった形でないので、読めません（見出しの形を直すか、ここの読み方を直す）。`);
  const a = new Set(current);
  const b = new Set(pinned.ids);
  const added = current.filter((x) => !b.has(x));
  const removed = pinned.ids.filter((x) => !a.has(x));
  if (added.length || removed.length) {
    errors.push(
      `Knowledge の決定が、控えてある一覧と違います（足された・版が上がった：${added.join(' ') || 'なし'}／消えた・版が古い：${removed.join(' ') || 'なし'}）。` +
        '振り分けを直してから --sync-ids を実行してください。',
    );
  }
} else {
  warnings.push('公開用の番号・対応表のみを検査（非公開側の正文は検査しません）。');
}

// 正本の版と公開側の生成物を照合。公開CIは版と公開用情報のみを検査する。
if (!publicOnly && !args.includes('--draft')) verifyPrivateRecords();

// 2. 決定 → 単位：全部の決定が、どこかの単位に振り分けられているか。
const allocated = new Map(Object.entries(allocation.decisions));
for (const id of current) {
  const d = allocated.get(id);
  if (!d) {
    const sameBase = [...allocated.keys()].find((k) => baseOf(k) === baseOf(id));
    errors.push(sameBase ? `${id}：振り分けは古い版（${sameBase}）のままです。中身を読み直してください。` : `${id}：どの単位にも振り分けられていません。`);
    continue;
  }
  const us = unitsOf(d);
  // 「初回対象外」（最初の本実装では作らないと決めたもの）だけは、効く単位が無くてよい。
  if (us.length === 0 && d.role !== '初回対象外') errors.push(`${id}：効く単位が空です。`);
  for (const u of us) if (!unitIds.has(u) && !wide.has(u)) errors.push(`${id}：知らない単位 ${u}`);
  if (!roles.has(d.role)) errors.push(`${id}：知らない役割 ${d.role}`);
  if (d.role === '実装' && us.length > 0 && us.every((u) => wide.has(u))) errors.push(`${id}：役割が「実装」なのに、具体の単位がありません。`);
}
const currentSet = new Set(current);
for (const id of allocated.keys()) if (!currentSet.has(id)) errors.push(`${id}：振り分けにありますが、Knowledge の今の決定にありません。`);

// 3. 単位 → 決定：全部の単位に、根拠になる決定が1つはあるか。
const count = new Map([...unitIds].map((u) => [u, 0]));
for (const d of allocated.values()) for (const u of unitsOf(d)) if (count.has(u)) count.set(u, count.get(u) + 1);
for (const [u, n] of count) if (n === 0) errors.push(`${u}：この単位に効く決定が1つもありません（決定に基づかない機能）。`);

// 4. 連携の接点：両端の単位が実在するか。
const contactsPath = join(dir, 'contacts.json');
if (publicRecords || existsSync(contactsPath)) {
  const contacts = publicRecords?.contacts ?? readJson(contactsPath);
  for (const c of contacts.contacts ?? []) {
    for (const u of [...(c.from ?? []), ...(c.to ?? [])]) if (!unitIds.has(u) && !wide.has(u)) errors.push(`接点 ${c.id}：知らない単位 ${u}`);
  }
}

for (const w of warnings) console.log(`注意：${w}`);
if (errors.length) {
  for (const e of errors) console.error(`漏れ：${e}`);
  console.error(`\n${errors.length} 件の漏れがあります。`);
  process.exit(1);
}
console.log(`決定 ${current.length} 件・単位 ${unitIds.size} 個：両方向とも漏れなし（Knowledge ${pinned.knowledgeCommit}）`);
