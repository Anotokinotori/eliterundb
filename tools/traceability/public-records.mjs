import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { DK_HEADING } from '../dev-knowledge/refs.mjs';

export const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const privateRoot = join(root, 'Knowledge');
export const dkRoot = join(privateRoot, 'Dev_knowledge');
export const snapshotPath = join(root, 'tools', 'traceability', 'public-records.json');
const json = p => JSON.parse(readFileSync(p, 'utf8'));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const serialize = obj => JSON.stringify(obj, null, 1) + '\n';
const fail = msg => { throw new Error(msg); };

export function privateHead() {
  if (!existsSync(join(privateRoot, '.git')) || !existsSync(join(dkRoot, 'README.md')))
    fail('非公開の Knowledge サブモジュールが必要です。');
  return git(privateRoot, 'rev-parse', 'HEAD');
}
export function privateDocs() {
  const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    if (e.isSymbolicLink()) fail('非公開記録の中にシンボリックリンクがあります。');
    const p = join(dir, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
  return walk(dkRoot).filter(p => p.endsWith('.md') && basename(p)!=='register.md');
}
const HEADING = /^\*\*([A-Z][A-Z0-9]*-DEC-\d{4}(?:@r\d+)?)（([^・）]+)/;
const LOOKS_LIKE_ONE = /^[\s>*_#+-]*(?:\d+[.)][\s*_]*)?([A-Z][A-Z0-9]*-DEC-\d+)\s*(@r\d+)?[\s*_]*[（(]\s*決定(?=[・（()）、,\s])/;
/**
 * 話題の文書の見出しから、決定の番号を読む。具体例・台帳・変更履歴の中のものは、決定の見出しではない。
 * files：[knowledge/ の中の場所, 中身] の並び。返すもの：{ headings, odd: 決定の見出しのように見えるのに、決まった形でない行の番号 }
 * 正しい見出しがほかにある番号の行は、その決定のことを書いた、ふつうの文とみて、odd に入れない。
 */
export function headingsIn(files) {
  const headings = [], odd = [];
  for (const [name, text] of files) {
    if (name === 'decision-register.md' || name === 'governance/log.md' || name.includes('examples/')) continue;
    for (const line of text.split(/\r?\n/)) {
      const own = line.match(HEADING);
      if (own?.[2].trim() === '決定') headings.push(own[1]);
      else {
        const [, id, revision = ''] = line.match(LOOKS_LIKE_ONE) ?? [];
        if (id) odd.push(id + revision);
      }
    }
  }
  const known = new Set([...headings, ...headings.map(id => id.split('@')[0])]);
  return { headings, odd: odd.filter(id => !known.has(id)) };
}
/**
 * 決定の番号の一覧を、台帳（見出しから、道具が作る一覧）と、文書の見出し（正本）から作る。
 * 台帳だけを読むと、台帳を作る道具が落とした決定を、だれも振り分けないまま進んでしまう。だから、番号は見出しで決め、台帳は並びにだけ使う。
 * 返すもの：{ ids, missing: 台帳に無い決定, extra: 台帳にだけある決定, lost: そのうち、どの版の見出しも無いもの（見出しを読めていないおそれがある） }
 */
export function joinDecisionIds(register, headings) {
  const place = id => { const [, area, number] = id.match(/^([A-Z0-9]+)-DEC-(\d+)/); return { area, number: Number(number) }; };
  const ids = register.filter(id => headings.includes(id));
  const missing = headings.filter(id => !register.includes(id));
  for (const id of missing) {
    const own = place(id);
    const same = ids.map((x, at) => ({ ...place(x), at })).filter(x => x.area === own.area);
    ids.splice(same.find(x => x.number > own.number)?.at ?? (same.at(-1)?.at ?? ids.length - 1) + 1, 0, id);
  }
  const base = id => id.replace(/@r\d+$/, '');
  const extra = register.filter(id => !headings.includes(id));
  return { ids, missing, extra, lost: extra.filter(id => !headings.some(x => base(x) === base(id))) };
}
export function readDecisions() {
  const top = join(privateRoot, 'knowledge');
  const read = f => readFileSync(join(top, f), 'utf8');
  const register = read('decision-register.md').split(/\r?\n/).flatMap(line => {
    const row = line.match(/^\| ([A-Z0-9]+-DEC-\d+(?:@r\d+)?) \| ([^|]+) \|/);
    return row?.[2].trim() === '決定' ? [row[1]] : [];
  });
  const { headings, odd } = headingsIn(readdirSync(top, { recursive: true }).map(f => f.replaceAll('\\', '/')).filter(f => f.endsWith('.md')).sort().map(f => [f, read(f)]));
  return { ...joinDecisionIds(register, headings), odd };
}
export const readDecisionIds = () => readDecisions().ids;

// Public output is constructed from an explicit allowlist. Never include titles,
// scopes, prose, paths into private docs, or arbitrary strings from those docs.
export function projectRecords({ commit, ids, units, allocation, contacts, dkIds }) {
  const roleIds = ['実装','制約','判断軸','工程','公開準備','初回対象外'];
  const clean = {
    knowledgeCommit: commit,
    ids,
    dkIds,
    units: {
      units: units.units.map(({id,ui}) => ({id,ui})),
      wide: units.wide.map(({id}) => ({id})),
      roles: units.roles.map(({id}) => ({id})),
    },
    allocation: {decisions: Object.fromEntries(Object.entries(allocation.decisions).map(([id,{units,role}]) => [id,{units,role}]))},
    contacts: {contacts: contacts.contacts.map(({id,from,to})=>({id,from,to}))},
  };
  const check = (ok, label) => { if (!ok) fail('公開用記録の形式が不正です：'+label); };
  const list = (a, fn) => Array.isArray(a) && a.every(fn);
  const uniq = (a) => new Set(a).size === a.length;
  const kid = x => typeof x === 'string' && /^[A-Z0-9]+-DEC-\d{4}(?:@r[2-9]\d*|@r1\d+)?$/.test(x);
  const dkid = x => typeof x === 'string' && /^DK-\d{4}(?:@r[2-9]\d*|@r1\d+)?$/.test(x);
  const uid = x => typeof x === 'string' && /^(?:[A-Z]{2}\d{2}|ALL|ALL-UI|ALL-AI)$/.test(x);
  check(typeof commit === 'string' && /^[0-9a-f]{40}$/.test(commit), '版');
  check(list(ids,kid)&&uniq(ids),'決定ID');
  check(list(dkIds,dkid)&&uniq(dkIds)&&dkIds.length>0,'DK ID');
  check(list(clean.units.units,u=>uid(u.id)&&[null,'site','app','admin'].includes(u.ui)), '単位');
  check(list(clean.units.wide,u=>['ALL','ALL-UI','ALL-AI'].includes(u.id)), '共通単位');
  check(list(clean.units.roles,r=>roleIds.includes(r.id)), '役割');
  check(uniq([...clean.units.units,...clean.units.wide].map(u=>u.id)), '単位の重複');
  check(Object.entries(clean.allocation.decisions).every(([id,d])=>kid(id)&&list(d.units,uid)&&roleIds.includes(d.role)), '振り分け');
  check(list(clean.contacts.contacts,c=>typeof c.id==='string'&&/^L-\d{3}$/.test(c.id)&&list(c.from,uid)&&list(c.to,uid)), '接点');
  return clean;
}
export function derivePublicRecords() {
  const dir = join(dkRoot,'traceability');
  const ids = readDecisionIds();
  const stored = json(join(dir,'knowledge-ids.json'));
  if (serialize(stored) !== serialize({ids})) fail('非公開の決定ID一覧を --sync-ids で同期してください。');
  const dkIds = privateDocs().flatMap(p => readFileSync(p,'utf8').split(/\r?\n/).flatMap(l=>{
    const m=l.match(DK_HEADING); return m ? [m[1]+(m[2]??'')] : [];
  })).sort();
  return projectRecords({commit:privateHead(),ids,dkIds,units:json(join(dir,'units.json')),allocation:json(join(dir,'allocation.json')),contacts:json(join(dir,'contacts.json'))});
}
export function loadPublicRecords() {
  const raw = json(snapshotPath);
  const clean = projectRecords({commit:raw.knowledgeCommit,ids:raw.ids,dkIds:raw.dkIds,units:raw.units,allocation:raw.allocation,contacts:raw.contacts});
  if (serialize(clean)!==serialize(raw)) fail('公開用記録に許可していない欄があります。');
  const staged = git(root, 'ls-files', '-s', '--', 'Knowledge').match(/^160000 ([0-9a-f]{40})/);
  if (!staged || staged[1]!==clean.knowledgeCommit) fail('公開用記録と Knowledge の参照版が違います。');
  if (git(root,'ls-files','--','Dev_knowledge')) fail('公開側に Dev_knowledge が入っています。');
  return clean;
}
export function verifyPrivateRecords() {
  const expected = derivePublicRecords();
  if (git(privateRoot,'status','--porcelain')) fail('非公開側の変更をコミットしてから検証してください。');
  if (serialize(expected)!==serialize(loadPublicRecords())) fail('公開用記録が非公開の正本に対応していません。');
  return expected;
}
if (process.argv[1] && fileURLToPath(import.meta.url)===process.argv[1]) {
  if (process.argv.includes('--write')) {
    if (git(privateRoot,'status','--porcelain')) fail('非公開側をコミットしてから公開用記録を生成してください。');
    writeFileSync(snapshotPath,serialize(derivePublicRecords()));
  } else verifyPrivateRecords();
}
