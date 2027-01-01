#!/usr/bin/env node
// 公開してはいけない情報が、公開のリポジトリへ出ていかないように確かめる（SEC-DEC-0022）。
//
//   node tools/guard/scan.mjs --pre-push <remote> [<url>]  git の pre-push フックから呼ぶ（標準入力に、送る参照の一覧）
//   node tools/guard/scan.mjs --staged              これから作るコミットの名義と、ステージした中身を確かめる（pre-commit）
//   node tools/guard/scan.mjs --all                 取ってある履歴の全部を確かめる（CI）
//   node tools/guard/scan.mjs --range <A>..<B>      範囲のコミットを確かめる
//   node tools/guard/scan.mjs --text <file>...      Issue・PR の本文などを、出す前に確かめる（ファイルに書いてから渡す）
//   node tools/guard/scan.mjs --install             この写しにフックを入れる
//   node tools/guard/scan.mjs --doctor              手元の設定（フック・名義）を確かめる
//
// 見るもの：送る全部のコミット（途中のコミットも）の Author・Committer・メッセージと見出し・ファイルの名前・中身、
//           注釈つきタグ（入れ子も）、参照の名前。
// 見つけた値そのもの（メールアドレス・鍵など）は出さない。場所と種類だけを出す。
// 終了コード：0＝問題なし／1＝見つけた／2＝確かめを最後まで実行できなかった（どちらも push を止める）。
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir, hostname, userInfo } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

const ZERO = /^0+$/;
const SHA = /^[0-9a-f]{40,64}$/;
const MAX_BLOB = 25 * 1024 * 1024;
const BATCH_BYTES = 48 * 1024 * 1024;

/** git が、置き換えの参照（git replace）を通さずに、送られる中身そのものを読むようにする。 */
const GIT_ENV = { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' };

/** この道具が自分で出す失敗。中身に、見つけた値や引数を入れない。 */
class GuardError extends Error {}

// ---- 許すもの -------------------------------------------------------------

/** Author・Committer に使ってよいアドレス（GitHub の noreply だけ）。 */
const IDENTITY_OK = [
  /^(\d+\+)?[A-Za-z0-9-]+(\[bot\])?@users\.noreply\.github\.com$/,
  /^noreply@github\.com$/, // GitHub の画面でのマージの Committer
];

/** 文中にあってよいアドレス。 */
const EMAIL_OK = new Set(['noreply@github.com', 'noreply@anthropic.com']);
const EMAIL_DOMAIN_OK = [/(^|\.)users\.noreply\.github\.com$/, /(^|\.)example\.(com|org|net)$/, /\.(example|test|invalid|localhost)$/];
/** 「名前@2x.png」のように、アドレスに見えるだけのもの（最後の区切りが拡張子）。 */
const NOT_TLD = new Set(
  'png jpg jpeg gif svg webp avif heic heif jxl tif tiff ico bmp pdf js mjs cjs ts mts cts tsx jsx css scss json jsonc md mdx html htm yml yaml toml lock rs wasm map txt xml csv woff woff2 ttf otf mp4 webm zip gz tgz exe dll msi'.split(' '),
);

/** 置き換えの見本として書いてよい、利用者のフォルダの名前。 */
const PLACEHOLDER_USER = /^(public|default|default user|all users|runner|runneradmin|user|username|you|your-?name|name|me|xxx+|%username%|\$\{?[a-z_:.]+\}?|\{[^}]*\}?|\.\.\.)$/i;

/** どこにでもある名前は、手元の言葉として扱わない。 */
const GENERIC_TERM = /^(runner|runneradmin|user|users|admin|administrator|root|owner|home|ubuntu|codespace|vscode|node|localhost|desktop|laptop|windows|public|default)$/i;

/**
 * workers.dev の下のアカウントの名前（www.some-name.workers.dev の some-name）のうち、書いてよいもの：見本と、わざと公開する、絵と地図の置き場所（DK-0121）。
 * 載せた先の本物の場所は、限定公開のあいだ、公開の所に書かない。わざと書く場所ができたら、その名前だけを、ここに足す。
 */
const WORKERS_NAME_OK = new Set(['some-name', 'account', 'example', 'b', 'www', 'eliterundb-assets']);

// ---- 確かめの決まり -------------------------------------------------------

/** 場所の決まり。大文字と小文字は分けない（Windows と macOS では、同じファイルになる）。 */
const FORBIDDEN_PATH = [
  [/(^|\/)\.env(\.(?!example$)[^/]*)?$/i, '秘密を置くファイル（.env）'],
  [/(^|\/)\.dev\.vars(\.(?!example$)[^/]*)?$/i, '秘密を置くファイル（.dev.vars）'],
  [/(^|\/)\.local\//i, '公開しない作業用のフォルダ（.local/）'],
  [/\.(pem|pfx|p12|key|keystore|jks|ppk)$/i, '鍵のファイル'],
  [/(^|\/)id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i, 'SSH の鍵'],
];

const SECRET_RULES = [
  ['秘密鍵', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY( BLOCK)?-----/g],
  ['GitHub のトークン', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/g],
  ['Discord の Webhook', /discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{20,}/g],
  ['Discord のトークン', /\b[MNO][A-Za-z0-9_-]{23,25}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}\b/g],
  ['署名つきトークン（JWT）', /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g],
  ['AWS の鍵', /\bAKIA[0-9A-Z]{16}\b/g],
  ['API の鍵（sk-）', /\bsk-(?:ant-)?[A-Za-z0-9_-]{24,}\b/g],
  ['Google の API の鍵', /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ['Stripe の鍵', /\b[rs]k_live_[0-9A-Za-z]{16,}\b/g],
  ['Slack のトークン', /\bxox[baprs]-[A-Za-z0-9-]{10,}/g],
  ['Slack の Webhook', /hooks\.slack\.com\/services\/T[A-Za-z0-9]+\/B[A-Za-z0-9]+\/[A-Za-z0-9]{16,}/g],
  ['npm のトークン', /_authToken\s*=\s*[^\s$]{8,}/g],
];

/**
 * 「〜token = 値」「"apiKey": "値"」の形。名前の大文字・小文字は問わない。
 * 1＝名前のうち合った所、2＝引用符、3＝値、4＝値のすぐ後ろの1文字。
 */
const ASSIGNED_SECRET =
  /((?:secret|token|password|passwd|api[_-]?key|private[_-]?key|access[_-]?key)[A-Za-z0-9_]{0,40})["']?[ \t]{0,8}[:=][ \t]{0,8}(["'`]?)([A-Za-z0-9_\-/+=.]{16,200})(.?)/gi;
/** 「Bearer 値」の形。 */
const BEARER = /\bBearer[ \t]+([A-Za-z0-9_\-.~+/=]{24,400})/g;

// 先頭の後読みは、英数字の長い連なりで時間が2乗に伸びないようにするため。
const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
/** ドライブつきの場所（C:\Users\<name>）。大文字・小文字は問わない。 */
const WIN_USER_DIR = /[A-Za-z]:[\\/]+users[\\/]+([^\\/\r\n"'`|:?<>*]{1,64})/gi;
/** /Users/<name>・/c/Users/<name>・/mnt/c/Users/<name>・\\PC\Users\<name>。Users は、この書き方のものだけ。 */
const ROOT_USER_DIR = /(?:^|[^A-Za-z0-9._-]|[\\/](?:mnt[\\/]+)?[A-Za-z]|\\{2,}[A-Za-z0-9._$-]+)[\\/]+Users[\\/]+([^\\/\s"'`|:?<>*]{1,64})/gm;
/**
 * 公開しない作業用のフォルダの中の場所（.local/ のあとに名前が続くもの）。Issue・PR の本文でだけ見る。
 * リポジトリの中の文書は、このフォルダの名前を説明のために書くので、対象にしない。
 * 名前は、空白と区切りの記号のほかの文字なら何でも（日本語の名前も）。点だけが続くもの（文の終わりの点・省略の点）は、名前に数えない。
 * ~ と $HOME で書いた、利用者のフォルダの直下の .local（~/.local/bin など）は、別のものなので見ない。
 */
const LOCAL_DIR_PATH = /(?<![A-Za-z0-9_.-])(?<!(?:~|\$HOME|\$\{HOME\})[\\/])\.local[\\/]+(?:\.+[\\/]+)*\.*[^\s\\/`'"()[\]{}<>|,;:!?*#.、。「」『』【】〈〉《》・]/i;
const LOCAL_DIR_KIND = '公開しない作業用のフォルダの中の場所（.local/）';
/** workers.dev の住所。1＝アカウントの名前（<name> や {name} と書いたものは、合わない）。先頭の後読みは、上と同じ訳。 */
const WORKERS_ADDRESS = /(?<![A-Za-z0-9-])([A-Za-z0-9-]+)\.workers\.dev(?![A-Za-z0-9-])/gi;

function emailAllowed(addr) {
  const lower = addr.toLowerCase().replace(/\.+$/, '');
  if (EMAIL_OK.has(lower)) return true;
  const at = lower.lastIndexOf('@');
  if (lower.slice(0, at) === 'git') return true; // git@host:owner/repo（SSH の送り先）
  let labels = lower.slice(at + 1).split('.');
  if (/^\d+x$/.test(labels[0])) return true; // icon@2x.png
  if (/^\d+$/.test(labels[0]) && /^\d+/.test(labels[1])) return true; // pkg@1.2.3（版の番号）
  // 「アドレス.md」のように、後ろに拡張子が付いただけのものは、拡張子を外して見る
  while (labels.length >= 3 && NOT_TLD.has(labels[labels.length - 1])) labels = labels.slice(0, -1);
  const last = labels[labels.length - 1];
  if (!/^[a-z]{2,}$/.test(last) || NOT_TLD.has(last)) return true; // アドレスではない
  return EMAIL_DOMAIN_OK.some((re) => re.test(labels.join('.')));
}

/** 秘密の値らしいか。見本の値・コードの式・場所は、秘密として扱わない。 */
function secretLooksReal(value, { caps = false, quoted = false, next = '' } = {}) {
  const digits = (value.match(/[0-9]/g) ?? []).length;
  const letters = (value.match(/[A-Za-z]/g) ?? []).length;
  if (digits === 0 || letters === 0) return false;
  if (/your|here|example|sample|dummy|placeholder|changeme|x{4,}|0{4,}|\.\.\./i.test(value)) return false; // 見本
  if (/^(secrets|env|vars|process|import|inputs|steps|github|matrix|needs)\./i.test(value)) return false; // 設定の参照
  if (/^[./]/.test(value)) return false; // 場所
  if (!quoted && (next === '(' || /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)+$/.test(value))) return false; // コードの式
  // 「NAME_TOKEN=値」の形は、英字と数字が混ざっていれば。そのほかは、数字が3つ以上あるものだけ。
  return caps || (digits >= 3 && letters >= 3);
}

/** 全角や、書き換えた形（%40・&#64; など）を、ふつうの形に戻してから見る。 */
function normalize(text) {
  let t = text;
  if (/[^\x00-\x7f]/.test(t)) t = t.normalize('NFKC');
  if (/%(?:40|5c|2f|3a)|&#|\\u0040/i.test(t)) {
    t = t.replace(/%40|&#0*64;|&#x0*40;|\\u0040/gi, '@').replace(/%5c/gi, '\\').replace(/%2f/gi, '/').replace(/%3a/gi, ':');
  }
  return t;
}

/** 文字列から、見つけた種類の一覧を返す（値は返さない）。 */
function scanText(raw, privateTerms) {
  const text = normalize(raw);
  const found = new Set();
  for (const m of text.matchAll(EMAIL)) if (!emailAllowed(m[0])) found.add('メールアドレス');
  for (const re of [WIN_USER_DIR, ROOT_USER_DIR]) {
    for (const m of text.matchAll(re)) if (!PLACEHOLDER_USER.test(m[1].trim())) found.add('手元のフォルダの場所（利用者の名前が入る）');
  }
  for (const [name, re] of SECRET_RULES) if (text.search(re) !== -1) found.add(name);
  for (const m of text.matchAll(ASSIGNED_SECRET)) {
    const caps = m[1] === m[1].toUpperCase();
    if (secretLooksReal(m[3], { caps, quoted: m[2] !== '', next: m[4] })) found.add('秘密らしい値の代入');
  }
  for (const m of text.matchAll(BEARER)) if (secretLooksReal(m[1], { quoted: true })) found.add('秘密らしい値の代入');
  for (const m of text.matchAll(WORKERS_ADDRESS)) if (!WORKERS_NAME_OK.has(m[1].toLowerCase())) found.add('載せた先の場所（workers.dev の、見本でない名前）');
  for (const re of privateTerms) if (re.test(text)) found.add('手元だけの言葉（この PC の利用者名など）');
  return [...found];
}

/** 出力に書く名前。名前そのものに何か見つかるときは、伏せる。 */
function shown(name, privateTerms, hidden) {
  return scanText(name, privateTerms).length === 0 ? name : hidden;
}

// ---- 手元だけの言葉 -------------------------------------------------------

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function readTermsFile(file) {
  const buf = readFileSync(file);
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf[0] === 0xfe && buf[1] === 0xff && buf.length % 2 === 0) return Buffer.from(buf.subarray(2)).swap16().toString('utf16le');
  if (buf.includes(0)) throw new GuardError('.local/guard/private-terms.txt を読めませんでした（UTF-8 で保存してください）');
  return buf.toString('utf8').replace(/^\uFEFF/, '');
}

/**
 * 公開しない言葉の一覧のファイル。この写しの根から、上のフォルダへ順に探して、見つかったものを、全部返す（作業ツリーや、写しの中に置いた
 * 別の写しでも、もとの一覧の言葉を見る。手前に、古い一覧や、空の一覧があっても、上の一覧は隠れない）。
 */
function termsFiles(root) {
  const files = [];
  for (let dir = resolve(root); ; dir = dirname(dir)) {
    const file = join(dir, '.local', 'guard', 'private-terms.txt');
    if (existsSync(file)) files.push(file);
    if (dirname(dir) === dir) return files;
  }
}

const NO_TERMS =
  '公開しない言葉の一覧（.local/guard/private-terms.txt）が、この写しにも、その上のフォルダにもありません。一覧のある写しから走らせるか、この写しに作ってください（書く言葉が無ければ、空でよい）';

const EMPTY_TERMS = '公開しない言葉の一覧（.local/guard/private-terms.txt）に、言葉が1つもありません';

/** 公開しないファイルに書いた言葉。`#` で始まる行は、注釈。 */
function listedTerms(files) {
  const terms = new Set();
  for (const file of files) {
    for (const line of readTermsFile(file).split(/\r?\n/)) {
      const t = line.trim().normalize('NFKC');
      const min = /^[\x00-\x7f]+$/.test(t) ? 3 : 2;
      if (t && !t.startsWith('#') && t.length >= min) terms.add(t);
    }
  }
  return terms;
}

/** 手元だけの言葉：この PC の利用者名・PC の名前と、公開しないファイルに書いた言葉。CI では PC の名前を見ない。 */
function loadPrivateTerms(listed) {
  const terms = new Set(listed);
  if (!process.env.CI) {
    for (const t of [safe(() => userInfo().username), safe(() => basename(homedir())), safe(() => hostname())]) {
      if (t && t.length >= 4 && !GENERIC_TERM.test(t)) terms.add(t);
    }
  }
  return [...terms].map((t) => new RegExp(`(?<![A-Za-z0-9])${escapeRe(t)}(?![A-Za-z0-9])`, 'i'));
}

function safe(fn) {
  try {
    return fn();
  } catch {
    return '';
  }
}

// ---- git ------------------------------------------------------------------

/** git を呼ぶ。失敗の文には、引数も git の出力も入れない（値が混ざるため）。 */
function git(args, opts = {}) {
  try {
    return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'], env: GIT_ENV, ...opts });
  } catch {
    throw new GuardError(`git ${args[0]} が失敗しました`);
  }
}

function repoRoot() {
  return git(['rev-parse', '--show-toplevel']).trim();
}

/** コミットの生の中身から、名義と、それ以外（メッセージ・署名つきタグをマージしたときの見出しなど）を取り出す。 */
function commitMeta(sha) {
  const raw = git(['cat-file', 'commit', sha]);
  const cut = raw.indexOf('\n\n');
  const head = cut === -1 ? raw : raw.slice(0, cut);
  const a = head.match(/^author (.*?) ?<([^>\n]*)> \d+ [+-]\d{4}$/m);
  const c = head.match(/^committer (.*?) ?<([^>\n]*)> \d+ [+-]\d{4}$/m);
  if (!a || !c) throw new GuardError(`コミットの名義を読めませんでした（${sha.slice(0, 7)}）`);
  const rest = raw.replace(/^author .*$/m, '').replace(/^committer .*$/m, '');
  return { ae: a[2], ce: c[2], an: a[1], cn: c[1], rest };
}

/** 差分の一覧（-z の形）を読む。 */
function parseRaw(out, what) {
  const parts = out.split('\0');
  const list = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const m = parts[i].match(/^:(\d+) (\d+) [0-9a-f]+ ([0-9a-f]+) \w+$/);
    if (!m) throw new GuardError(`${what}を読めませんでした`);
    if (m[2] === '160000') continue; // サブモジュールの参照
    list.push({ path: parts[i + 1], blob: m[3] });
  }
  return list;
}

/** そのコミットで足された・変わったファイル（親それぞれとの差。最初のコミットは全部）。 */
function changedBlobs(sha) {
  const out = git(['diff-tree', '--root', '-r', '-m', '--no-commit-id', '--no-renames', '--diff-filter=ACMT', '--no-abbrev', '-z', sha]);
  return parseRaw(out, `差分（${sha.slice(0, 7)}）`);
}

/** blob の中身をまとめて読む。大きすぎるものは null。 */
function readBlobs(shas) {
  const result = new Map();
  if (shas.length === 0) return result;
  const check = spawnSync('git', ['cat-file', '--batch-check'], { input: shas.join('\n') + '\n', encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: GIT_ENV });
  if (check.status !== 0) throw new GuardError('ファイルの大きさを読めませんでした');
  const sizes = check.stdout.trim().split('\n').map((l) => {
    const [sha, type, size] = l.split(' ');
    if (type !== 'blob') throw new GuardError(`ファイルではないものを指しています（${String(sha).slice(0, 7)}）`);
    return { sha, size: Number(size) };
  });
  let group = [];
  let bytes = 0;
  const flush = () => {
    if (group.length === 0) return;
    const r = spawnSync('git', ['cat-file', '--batch'], { input: group.map((g) => g.sha).join('\n') + '\n', maxBuffer: BATCH_BYTES * 2 + 1024 * 1024, env: GIT_ENV });
    if (r.status !== 0) throw new GuardError('ファイルの中身を読めませんでした');
    let off = 0;
    for (const g of group) {
      const nl = r.stdout.indexOf(10, off);
      const header = r.stdout.subarray(off, nl).toString('utf8').split(' ');
      if (header[0] !== g.sha || Number(header[2]) !== g.size) throw new GuardError('ファイルの中身の並びが合いません');
      result.set(g.sha, r.stdout.subarray(nl + 1, nl + 1 + g.size));
      off = nl + 1 + g.size + 1;
    }
    group = [];
    bytes = 0;
  };
  for (const s of sizes) {
    if (s.size > MAX_BLOB) {
      result.set(s.sha, null);
      continue;
    }
    if (bytes + s.size > BATCH_BYTES) flush();
    group.push(s);
    bytes += s.size;
  }
  flush();
  return result;
}

// ---- 確かめ ---------------------------------------------------------------

function scanBuffer(buf, privateTerms) {
  const isBinary = buf.subarray(0, 8000).includes(0);
  if (!isBinary) {
    const text = buf.toString('utf8');
    const kinds = scanText(text, privateTerms);
    if (kinds.length === 0) return [];
    // 行の番号を付ける（種類ごとに最初の1行）
    const lines = text.split('\n');
    return kinds.map((kind) => {
      const n = lines.findIndex((line) => scanText(line, privateTerms).includes(kind));
      return { kind, line: n === -1 ? undefined : n + 1 };
    });
  }
  // 画像や実行ファイルは、埋め込まれた文字（作った場所・作った人）を、いくつかの読み方で見る
  const even = buf.length % 2 === 0 ? buf : buf.subarray(0, buf.length - 1);
  const kinds = new Set([
    ...scanText(buf.toString('latin1'), privateTerms),
    ...scanText(buf.toString('utf16le'), privateTerms),
    ...scanText(buf.subarray(1).toString('utf16le'), privateTerms), // 1バイトずれた位置から始まる文字
    ...scanText(Buffer.from(even).swap16().toString('utf16le'), privateTerms), // 上位バイトが先の並び
  ]);
  return [...kinds].map((kind) => ({ kind }));
}

function scanBlobs(where, privateTerms, findings) {
  const blobs = readBlobs([...where.keys()]);
  for (const [blob, { label, path }] of where) {
    const buf = blobs.get(blob);
    const name = shown(path, privateTerms, `名前を伏せたファイル（${blob.slice(0, 7)}）`);
    if (buf === undefined) throw new GuardError(`ファイルを読めませんでした（${blob.slice(0, 7)}）`);
    if (buf === null) {
      findings.push(`${label}${name} は大きすぎて確かめられません（${MAX_BLOB / 1024 / 1024}MB まで）`);
      continue;
    }
    for (const f of scanBuffer(buf, privateTerms)) findings.push(`${label}${name}${f.line ? `:${f.line}` : ''} に ${f.kind}`);
  }
}

function scanPaths(list, label, privateTerms, findings, where) {
  for (const { path, blob } of list) {
    const name = shown(path, privateTerms, `名前を伏せたファイル（${blob.slice(0, 7)}）`);
    for (const [re, what] of FORBIDDEN_PATH) if (re.test(path)) findings.push(`${label}${name} は ${what}`);
    for (const kind of scanText(path, privateTerms)) findings.push(`${label}ファイルの名前（${blob.slice(0, 7)}）に ${kind}`);
    if (!where.has(blob)) where.set(blob, { label, path });
  }
}

function scanCommits(shas, privateTerms, findings) {
  const where = new Map(); // blob → 最初に出てきた場所
  for (const sha of shas) {
    const label = `コミット ${sha.slice(0, 7)}：`;
    const meta = commitMeta(sha);
    if (!IDENTITY_OK.some((re) => re.test(meta.ae))) findings.push(`${label}Author のアドレスが GitHub の noreply ではありません`);
    if (!IDENTITY_OK.some((re) => re.test(meta.ce))) findings.push(`${label}Committer のアドレスが GitHub の noreply ではありません`);
    for (const kind of scanText(`${meta.an}\n${meta.cn}`, privateTerms)) findings.push(`${label}Author・Committer の名前に ${kind}`);
    for (const kind of scanText(meta.rest, privateTerms)) findings.push(`${label}メッセージに ${kind}`);
    scanPaths(changedBlobs(sha), label, privateTerms, findings, where);
  }
  scanBlobs(where, privateTerms, findings);
}

/** 注釈つきタグ。タグがタグを指しているときは、内側も見る。 */
function scanTag(sha, label, privateTerms, findings, depth = 0) {
  if (git(['cat-file', '-t', sha]).trim() !== 'tag') return;
  if (depth > 8) throw new GuardError('タグの入れ子が深すぎます');
  const body = git(['cat-file', 'tag', sha]);
  const cut = body.indexOf('\n\n');
  const head = cut === -1 ? body : body.slice(0, cut);
  const tagger = head.match(/^tagger .*<([^>\n]*)>/m);
  if (tagger && !IDENTITY_OK.some((re) => re.test(tagger[1]))) findings.push(`${label}：作った人のアドレスが GitHub の noreply ではありません`);
  const withoutAddr = body.replace(/^tagger .*$/m, (l) => l.replace(/<[^>]*>/, ''));
  for (const kind of scanText(withoutAddr, privateTerms)) findings.push(`${label}：${kind}`);
  const inner = head.match(/^object ([0-9a-f]+)\ntype tag$/m);
  if (inner) scanTag(inner[1], label, privateTerms, findings, depth + 1);
}

function scanRefName(name, privateTerms, findings) {
  for (const kind of scanText(name, privateTerms)) findings.push(`参照（ブランチ・タグ）の名前に ${kind}`);
  return shown(name, privateTerms, '名前を伏せた参照');
}

function revList(args, input) {
  const out = git(['rev-list', ...args], input === undefined ? {} : { input }).trim();
  return out ? out.split('\n') : [];
}

/** 送り先に、いま実際にあるコミット。手元の控え（refs/remotes）は、ずれていることがあるので使わない。 */
function remoteShas(target) {
  const r = spawnSync('git', ['ls-remote', '--', target], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: { ...GIT_ENV, GIT_TERMINAL_PROMPT: '0' } });
  if (r.status !== 0) throw new GuardError('送り先の今の様子を読めませんでした（git ls-remote が失敗）');
  return r.stdout.split('\n').map((l) => l.split('\t')[0]).filter((s) => SHA.test(s));
}

function modePrePush(remoteName, remoteUrl, privateTerms, findings) {
  const input = readFileSync(0, 'utf8');
  const tips = [];
  const known = new Set();
  for (const line of input.split('\n')) {
    if (!line.trim()) continue;
    const [, localSha, remoteRef, remoteSha] = line.trim().split(/\s+/);
    if (!SHA.test(localSha ?? '') || !SHA.test(remoteSha ?? '') || !remoteRef) throw new GuardError('送る参照の一覧を読めませんでした');
    if (!ZERO.test(remoteSha)) known.add(remoteSha);
    if (ZERO.test(localSha)) continue; // 参照を消すだけ
    const label = scanRefName(remoteRef, privateTerms, findings);
    scanTag(localSha, `タグ ${label}`, privateTerms, findings);
    tips.push(git(['rev-parse', '--verify', '--quiet', `${localSha}^{commit}`]).trim());
  }
  if (tips.length === 0) return 0;
  const target = remoteUrl || git(['remote', 'get-url', '--push', remoteName ?? '']).trim();
  for (const sha of remoteShas(target)) known.add(sha);
  // 送り先にまだ無いコミットの全部。送り先のコミットが手元に無いときは、その分だけ広く見る。
  const commits = revList(['--ignore-missing', '--stdin'], [...tips, ...[...known].map((s) => `^${s}`)].join('\n') + '\n');
  scanCommits(commits, privateTerms, findings);
  // After the migration, every newly published commit must exclude the old folder.
  // Full private checks run locally, not in public CI.
  const top = repoRoot();
  const marker = join(top, 'tools/traceability/public-records.json');
  if (existsSync(marker)) {
    for (const sha of commits) {
      if (git(['ls-tree', '--name-only', sha, 'Dev_knowledge']).trim())
        findings.push('公開する新しいコミットに非公開記録の旧フォルダがあります');
    }
    const head = git(['rev-parse', 'HEAD']).trim();
    if (tips.some(tip => tip !== head) || git(['status','--porcelain','--untracked-files=no']).trim()) {
      findings.push('非公開記録の完全な検査は、送り出す版を取り出し、変更を確定してから行います');
    } else {
      for (const check of ['tools/traceability/check.mjs','tools/dev-knowledge/check.mjs']) {
        const result = spawnSync(process.execPath,[join(top,check)],{cwd:top,encoding:'utf8',stdio:['ignore','pipe','pipe']});
        if (result.status !== 0) findings.push('非公開記録の完全な検査が通りません（npm run check で手元の結果を確認）');
      }
    }
  }
  return commits.length;
}

function modeStaged(privateTerms, findings) {
  if (existsSync(join(repoRoot(), 'tools/traceability/public-records.json')) && git(['ls-files','--','Dev_knowledge']).trim())
    findings.push('公開側に非公開記録の旧フォルダが入っています');
  for (const [label, v] of [['Author', 'GIT_AUTHOR_IDENT'], ['Committer', 'GIT_COMMITTER_IDENT']]) {
    const ident = git(['var', v]);
    const addr = ident.match(/<([^>]*)>/)?.[1] ?? '';
    if (!IDENTITY_OK.some((re) => re.test(addr))) findings.push(`${label} のアドレスが GitHub の noreply ではありません（git config user.email を直してください）`);
    for (const kind of scanText(ident.replace(/<[^>]*>/, ''), privateTerms)) findings.push(`${label} の名前に ${kind}`);
  }
  const out = git(['diff', '--cached', '--raw', '--no-renames', '--diff-filter=ACMT', '--no-abbrev', '-z']);
  const where = new Map();
  scanPaths(parseRaw(out, 'ステージした差分'), '', privateTerms, findings, where);
  scanBlobs(where, privateTerms, findings);
}

// ---- フック ---------------------------------------------------------------

const HOOK_MARK = '# eliterundb-guard';

/** フックの中身。確かめの道具がその取り出しに無いときは、通さない。 */
function hookBody(name) {
  const call = name === 'pre-push' ? '--pre-push "$1" "$2"' : '--staged';
  return [
    '#!/bin/sh',
    `${HOOK_MARK}: written by "node tools/guard/scan.mjs --install". Do not edit.`,
    'top=$(git rev-parse --show-toplevel 2>/dev/null)',
    'if [ -z "$top" ] || [ ! -f "$top/tools/guard/scan.mjs" ]; then',
    '  echo "guard: tools/guard/scan.mjs is missing in this checkout. Stopped." >&2',
    '  exit 1',
    'fi',
    `exec node "$top/tools/guard/scan.mjs" ${call}`,
    '',
  ].join('\n');
}

/** フックを置く場所（.git/hooks。worktree でも共通の1か所）。core.hooksPath が効いていると使われないので、確かめる。 */
function hooksDir(root) {
  const set = safe(() => git(['config', '--get', 'core.hooksPath'], { cwd: root }).trim());
  if (set) throw new GuardError('core.hooksPath が設定されているので、この写しのフックが使われません。設定を外してから、やり直してください');
  return resolve(root, git(['rev-parse', '--git-path', 'hooks'], { cwd: root }).trim());
}

function modeInstall(root) {
  // 前の入れ方（core.hooksPath = .githooks）は、古い取り出しや別の worktree でフックが無くなるので、外す。
  if (safe(() => git(['config', '--local', '--get', 'core.hooksPath'], { cwd: root }).trim()) === '.githooks') git(['config', '--local', '--unset', 'core.hooksPath'], { cwd: root });
  const dir = hooksDir(root);
  for (const name of ['pre-push', 'pre-commit']) {
    const file = join(dir, name);
    if (existsSync(file) && !readFileSync(file, 'utf8').includes(HOOK_MARK)) throw new GuardError(`${name} のフックが、別の中身でもうあります。中身を確かめてください`);
    writeFileSync(file, hookBody(name), { mode: 0o755 });
  }
  console.log('フックを入れました（pre-push・pre-commit）。');
}

function modeDoctor(root, privateTerms, findings) {
  let dir = '';
  try {
    dir = hooksDir(root);
  } catch (e) {
    findings.push(e.message);
  }
  for (const name of dir ? ['pre-push', 'pre-commit'] : []) {
    const file = join(dir, name);
    if (!existsSync(file) || readFileSync(file, 'utf8') !== hookBody(name)) findings.push(`${name} のフックが入っていないか、古い中身です。\`npm run guard:install\` を実行してください`);
    else if (process.platform !== 'win32' && (statSync(file).mode & 0o111) === 0) findings.push(`${name} のフックに実行の権限がありません。\`npm run guard:install\` を実行してください`);
  }
  const addr = safe(() => git(['config', '--get', 'user.email']).trim());
  if (!IDENTITY_OK.some((re) => re.test(addr))) findings.push('git config user.email が GitHub の noreply ではありません');
  const ignored = safe(() => git(['check-ignore', '.local/x']).trim());
  if (ignored !== '.local/x') findings.push('.local/ が .gitignore に入っていません');
  console.log(`手元だけの言葉：${privateTerms.length} 個（この PC の利用者名などと、.local/guard/private-terms.txt）`);
}

// ---- 入口 -----------------------------------------------------------------

/** 本文を文字にする。UTF-16 で保存した本文（Windows の PowerShell が書く形）は、その読み方でも読む。 */
function bodyTexts(buf) {
  const texts = [buf.toString('utf8')];
  const bom = (buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff);
  if (bom || buf.includes(0)) {
    const even = buf.length % 2 === 0 ? buf : buf.subarray(0, buf.length - 1);
    texts.push(buf.toString('utf16le'), Buffer.from(even).swap16().toString('utf16le'));
  }
  return texts;
}

function modeText(files, privateTerms, findings) {
  if (files.length === 0) throw new GuardError('確かめるファイルを渡してください');
  files.forEach((file, i) => {
    let buf;
    try {
      buf = readFileSync(file);
    } catch {
      throw new GuardError(`渡されたファイル（${i + 1} つ目）を読めませんでした`);
    }
    const name = shown(basename(file), privateTerms, `${i + 1} つ目のファイル`);
    const found = scanBuffer(buf, privateTerms);
    for (const text of bodyTexts(buf)) {
      const n = normalize(text).split('\n').findIndex((line) => LOCAL_DIR_PATH.test(line));
      if (n === -1) continue;
      found.push({ kind: LOCAL_DIR_KIND, line: n + 1 });
      break;
    }
    for (const f of found) findings.push(`${name}${f.line ? `:${f.line}` : ''} に ${f.kind}`);
  });
}

function main() {
  const [mode, arg, arg2] = process.argv.slice(2);
  if (mode === '--install' && !safe(() => repoRoot())) return console.log('git のリポジトリではないので、フックの設定は飛ばしました。');
  const root = repoRoot();
  if (mode === '--install') return modeInstall(root);
  const lists = termsFiles(root);
  const listed = listedTerms(lists);
  // 手元で一覧が見つからないときは、黙って通さない：本文の確かめは止める（出したあとに、もう1度見る所が無い）。ほかは、知らせて続ける。
  // 一覧はあっても、言葉が1つも無いときは、どの確かめでも、知らせて続ける。CI には、いつも無い。
  // クラウドの作業の場所（CLAUDE_CODE_REMOTE）では、一覧は、環境の設定が置く。言葉が無いのは、設定が効いていないときなので、送るのも、本文も、止める。
  if (!listed.size && !process.env.CI) {
    const why = lists.length ? EMPTY_TERMS : NO_TERMS;
    const cloud = process.env.CLAUDE_CODE_REMOTE === 'true';
    if ((mode === '--text' && !lists.length) || (cloud && ['--text', '--pre-push'].includes(mode))) throw new GuardError(why);
    console.error(`知らせ：${why}。いまは、この PC の名前だけを見ます。`);
  }
  const terms = loadPrivateTerms(listed);
  const findings = [];
  let summary = '';
  if (mode === '--pre-push') summary = `送るコミット ${modePrePush(arg, arg2, terms, findings)} 件`;
  else if (mode === '--staged') (modeStaged(terms, findings), (summary = 'ステージした変更'));
  else if (mode === '--all') {
    const shas = revList(['--all']);
    scanCommits(shas, terms, findings);
    for (const line of git(['for-each-ref', '--format=%(objectname) %(refname)']).split('\n').filter(Boolean)) {
      const sp = line.indexOf(' ');
      const label = scanRefName(line.slice(sp + 1), terms, findings);
      scanTag(line.slice(0, sp), `タグ ${label}`, terms, findings);
    }
    summary = `履歴の全部（コミット ${shas.length} 件）`;
  } else if (mode === '--range' && arg) {
    const shas = revList([arg]);
    scanCommits(shas, terms, findings);
    summary = `コミット ${shas.length} 件`;
  } else if (mode === '--text') (modeText(process.argv.slice(3), terms, findings), (summary = '渡された文'));
  else if (mode === '--doctor') (modeDoctor(root, terms, findings), (summary = '手元の設定'));
  else throw new GuardError('使い方：--pre-push <remote> [<url>]｜--staged｜--all｜--range <A>..<B>｜--text <file>...｜--install｜--doctor');

  const unique = [...new Set(findings)];
  if (unique.length > 0) {
    for (const f of unique) console.error(`公開できないもの：${f}`);
    console.error(`\n${unique.length} 件あります。直してから、やり直してください（値そのものは、ここには出していません）。`);
    process.exit(1);
  }
  console.log(`公開できないものは見つかりませんでした（${summary}${process.env.CI ? '' : `。一覧の言葉 ${listed.size} 語`}）。`);
}

try {
  main();
} catch (e) {
  // 確かめられないときは、通さない。思いがけない失敗の文には値が混ざることがあるので、種類だけを出す。
  const why = e instanceof GuardError ? e.message : `道具の中の失敗（${e?.name ?? 'Error'}）`;
  console.error(`確かめを最後まで実行できませんでした：${why}`);
  if (process.env.GUARD_DEBUG === '1') console.error(e);
  process.exit(2);
}
