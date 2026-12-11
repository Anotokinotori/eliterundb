#!/usr/bin/env node
// Knowledge の決定と、作業の単位（機能・画面・データ・連携）の対応に、漏れが無いかを両方向で確かめる。
//
//   node tools/traceability/check.mjs            確かめる（漏れがあれば終了コード 1）
//   node tools/traceability/check.mjs --sync-ids Knowledge のサブモジュールから、決定の番号の一覧を取り直す
//   node tools/traceability/check.mjs --unit RT01 1つの単位に効く決定の番号を出す（Issue を書くときに使う）
//
// 決定の本文はここに写さない。番号だけを持つ（本文は非公開の Knowledge が正）。
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = join(root, 'Dev_knowledge', 'traceability');
const registerPath = join(root, 'Knowledge', 'knowledge', 'decision-register.md');
const idsPath = join(dir, 'knowledge-ids.json');

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const baseOf = (id) => id.replace(/@r\d+$/, '');

/** サブモジュールの決定台帳から、状態が「決定」の番号を読む。 */
function readRegister() {
  const ids = [];
  for (const line of readFileSync(registerPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\| ([A-Z0-9]+-DEC-\d+(?:@r\d+)?) \| ([^|]+) \|/);
    if (m && m[2].trim() === '決定') ids.push(m[1]);
  }
  return ids;
}

function knowledgeCommit() {
  try {
    return execFileSync('git', ['-C', join(root, 'Knowledge'), 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

const args = process.argv.slice(2);
const hasSubmodule = existsSync(registerPath);

if (args.includes('--sync-ids')) {
  if (!hasSubmodule) {
    console.error('Knowledge のサブモジュールがありません（git submodule update --init）。');
    process.exit(2);
  }
  const ids = readRegister();
  writeFileSync(idsPath, JSON.stringify({ knowledgeCommit: knowledgeCommit(), ids }, null, 1) + '\n');
  console.log(`決定の番号を取り直しました：${ids.length} 件（Knowledge ${knowledgeCommit()}）`);
  process.exit(0);
}

const units = readJson(join(dir, 'units.json'));
const allocation = readJson(join(dir, 'allocation.json'));
const pinned = readJson(idsPath);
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

const errors = [];
const warnings = [];

// 1. Knowledge の今の決定と、控えてある番号の一覧が合っているか（サブモジュールがあるときだけ）。
let current = pinned.ids;
if (hasSubmodule) {
  current = readRegister();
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
  warnings.push('Knowledge のサブモジュールが無いので、控えてある番号の一覧（knowledge-ids.json）で確かめました。');
}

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
if (existsSync(contactsPath)) {
  const contacts = readJson(contactsPath);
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
