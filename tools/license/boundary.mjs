// ライセンスの境目の確かめ（DK-0019・DK-0027）の、読み方と判定。
// 試験から直接呼べるように、ファイルや外の命令に触れない関数だけを置く。命令として動かすのは check.mjs。
import { dirname, posix, relative, resolve, sep } from 'node:path';

// ---- MIT の場所 -----------------------------------------------------------

/** いつも MIT の場所（DK-0019）。packages/ の下は、LICENSE を置いたフォルダだけ。 */
export const FIXED_MIT_AREAS = ['apps/desktop/', 'crates/'];
const LICENSE_NAME = /^(LICENSE|LICENSE\.md|LICENSE\.txt|LICENSE-MIT)$/;
const MIT_TEXT = 'Permission is hereby granted, free of charge, to any person obtaining a copy';
/** ライセンスの文らしい名前（大文字と小文字・つづり・後ろに付けた名前の違いも拾う。license.ts のようなコードは拾わない）。 */
const LICENSE_LIKE = /^((un)?licen[cs]e|copying)(\.(md|txt|rst|mit))?$|^(licen[cs]e|copying)-[A-Za-z0-9.+-]+$/i;
export const looksLikeLicense = (path) => LICENSE_LIKE.test(posix.basename(path));
export const isMitText = (text) => text.replace(/\s+/g, ' ').includes(MIT_TEXT);

/**
 * MIT の場所を決める。
 * files：リポジトリの根からの場所（/ 区切り）の一覧。read：場所を受けて中身を返す。
 * 返すもの：{ areas: ['crates/', ...]（どれも / で終わる）, problems: [文] }
 */
export function mitAreas(files, read) {
  const areas = new Set(FIXED_MIT_AREAS);
  const problems = [];
  for (const f of files) {
    if (!f.startsWith('packages/')) continue;
    if (!LICENSE_NAME.test(posix.basename(f))) {
      // 名前が決まりと違うと、MIT の場所として見ないまま通ってしまうので、止める。
      if (looksLikeLicense(f)) problems.push(`${f}：ライセンスの文らしいファイルですが、名前が決まり（LICENSE・LICENSE.md・LICENSE.txt・LICENSE-MIT）と違います。MIT の場所かどうかを決められないので止めます（DK-0027）。`);
      continue;
    }
    const dir = posix.dirname(f);
    if (dir === 'packages') {
      problems.push(`${f}：packages/ の頭には LICENSE を置きません。MIT にするフォルダの中に置きます（DK-0019）。`);
      continue;
    }
    if (!isMitText(read(f))) {
      problems.push(`${f}：packages/ の下の LICENSE が、MIT の文ではありません。MIT の場所を決められないので止めます（DK-0019）。`);
      continue;
    }
    areas.add(`${dir}/`);
  }
  return { areas: [...areas].sort(), problems };
}

/** 場所（ファイルでもフォルダでも）が入る MIT の場所。無ければ null。リポジトリの外（../）は null。 */
export function areaOf(path, areas) {
  const p = path.endsWith('/') ? path : `${path}/`;
  if (p.startsWith('../') || p.startsWith('/')) return null;
  return areas.find((a) => p.startsWith(a)) ?? null;
}

// ---- ファイルの種類 -------------------------------------------------------

/**
 * MIT の場所に置いてよい、コードを取り込めない種類（中身を読まない）。
 * ここに足すのは、ほかのファイルを読み込ませる書き方を持たない種類だけ。
 */
const DATA_KINDS = [/\.md$/i, /\.txt$/i, /(^|\/)LICENSE(-[A-Za-z0-9]+)?$/, /(^|\/)\.gitignore$/];

/** 'rust'＝Rust のソース／'manifest'＝Cargo.toml／'data'＝取り込みの無い種類／'unknown'＝この道具が読めない種類。 */
export function kindOf(path) {
  if (path.endsWith('.rs')) return 'rust';
  if (posix.basename(path) === 'Cargo.toml') return 'manifest';
  if (DATA_KINDS.some((re) => re.test(path))) return 'data';
  return 'unknown';
}

// ---- 場所の文字列 ---------------------------------------------------------

const UP = /(^|[\\/])\.\.([\\/]|$)/;
const ABSOLUTE = /^([\\/]|[A-Za-z]:)/;
/**
 * .. が、名前の後ろに出てくる場所（a/../b）かどうか。
 * 正しい相対の場所では、.. は頭にしか来ない。名前の所を、読む側（マクロなど）が別の場所に置き換える書き方
 * （$VAR/..・{}/..・~/..・目印の名前/..）だと、どこから見た場所か分からないので、まとめて止める。
 */
export function upAfterName(value) {
  let named = false;
  for (const seg of value.split(/[\\/]+/)) {
    if (seg === '..') {
      if (named) return true;
    } else if (seg !== '' && seg !== '.') named = true;
  }
  return false;
}

/** base（リポジトリの根からのフォルダ）から見た value の場所。絶対の場所は null。 */
function join(base, value) {
  if (ABSOLUTE.test(value)) return null;
  const p = posix.normalize(posix.join(base || '.', value.replace(/\\/g, '/')));
  return p === '.' ? '' : p;
}

// ---- Rust のソース --------------------------------------------------------

/**
 * Rust のソースから、注釈を外し、文字列の場所と中身を取り出す。
 * 返すもの：{ code, strings, error }
 *   code：注釈を空白に、文字列を「" と空白」に置き換えた文（長さと改行は元のまま）。
 *   strings：[{ start, end, value, line }]（start は code の中で " を置いた所）。
 */
export function lexRust(src) {
  const out = src.split('');
  const strings = [];
  const n = src.length;
  const blank = (a, b) => {
    for (let k = a; k < b; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
  };
  const ident = (c) => c !== undefined && /[A-Za-z0-9_]/.test(c);
  const lineAt = (k) => src.slice(0, k).split('\n').length;
  const STR = /(br|cr|b|c|r)?(#*)"/y;
  let i = 0;
  while (i < n) {
    const c = src[i];
    // 注釈
    if (c === '/' && src[i + 1] === '/') {
      let j = src.indexOf('\n', i);
      if (j < 0) j = n;
      blank(i, j);
      i = j;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      let depth = 1;
      let j = i + 2;
      while (j < n && depth) {
        if (src[j] === '/' && src[j + 1] === '*') (depth++, (j += 2));
        else if (src[j] === '*' && src[j + 1] === '/') (depth--, (j += 2));
        else j++;
      }
      if (depth) return { code: out.join(''), strings, error: `${lineAt(i)} 行目の注釈が閉じていません。` };
      blank(i, j);
      i = j;
      continue;
    }
    // 文字列（b"" r"" r#""# br"" c"" cr""）
    // " は、前が名前の字でも文字列を開く（2018 までの版では、x"…" は「名前 x と文字列」。2021 からは誤りで、通らない）。
    // b・c・r は、前が名前の字なら、名前の一部なので、前置きとして読まない。
    if (c === '"' || ('bcr'.includes(c) && !ident(src[i - 1]))) {
      STR.lastIndex = i;
      const m = STR.exec(src);
      const raw = m && (m[1] ?? '').includes('r');
      if (m && (raw || m[2] === '')) {
        const open = i + m[0].length;
        let value;
        let end;
        if (raw) {
          const close = src.indexOf(`"${m[2]}`, open);
          if (close < 0) return { code: out.join(''), strings, error: `${lineAt(i)} 行目の文字列が閉じていません。` };
          value = src.slice(open, close);
          end = close + 1 + m[2].length;
        } else {
          let j = open;
          value = '';
          for (; j < n && src[j] !== '"'; j++) {
            if (src[j] !== '\\') {
              value += src[j];
              continue;
            }
            const e = src[j + 1];
            if (e === '\n' || e === '\r') {
              j++;
              while (/\s/.test(src[j + 1] ?? '')) j++;
            } else if (e === 'x') {
              value += String.fromCharCode(parseInt(src.slice(j + 2, j + 4), 16));
              j += 3;
            } else if (e === 'u' && src[j + 2] === '{') {
              const close = src.indexOf('}', j);
              value += String.fromCodePoint(parseInt(src.slice(j + 3, close).replace(/_/g, ''), 16) || 0);
              j = close;
            } else {
              value += { n: '\n', r: '\r', t: '\t', 0: '\0' }[e] ?? e;
              j++;
            }
          }
          if (j >= n) return { code: out.join(''), strings, error: `${lineAt(i)} 行目の文字列が閉じていません。` };
          end = j + 1;
        }
        blank(i, end);
        out[i] = '"';
        strings.push({ start: i, end, value, line: lineAt(i) });
        i = end;
        continue;
      }
    }
    // 文字（'a' '\n' b'a'）と、寿命の名前（'a）
    if (c === "'" || (c === 'b' && src[i + 1] === "'" && !ident(src[i - 1]))) {
      const q = c === 'b' ? i + 1 : i;
      let j = -1;
      if (src[q + 1] === '\\') {
        let k = q + 2;
        if (src[k] === 'u' && src[k + 1] === '{') k = src.indexOf('}', k) + 1;
        else if (src[k] === 'x') k += 3;
        else k += 1;
        if (src[k] === "'") j = k + 1;
      } else {
        const cp = src.codePointAt(q + 1);
        const len = cp === undefined ? 1 : cp > 0xffff ? 2 : 1;
        if (src[q + 1] !== "'" && src[q + 1 + len] === "'") j = q + 2 + len;
      }
      if (j > 0) {
        blank(i, j);
        i = j;
        continue;
      }
    }
    i++;
  }
  return { code: out.join(''), strings, error: null };
}

/** code の pos から空白を飛ばした所。 */
const skip = (code, pos) => {
  while (pos < code.length && /\s/.test(code[pos])) pos++;
  return pos;
};

/**
 * include! の仲間の、かっこの中を読む。
 * 返すもの：{ base: 'file' | 'manifest', value, used } か、読めない形なら null。
 *   file＝そのファイルのフォルダから／manifest＝その crate の Cargo.toml のフォルダから（concat!(env!("CARGO_MANIFEST_DIR"), "…")）。
 *   used＝読んだ文字列の start（ほかの文字列の確かめで、もう一度見ないため）。
 */
function includeArgument(code, byStart, pos) {
  const close = { '(': ')', '[': ']', '{': '}' };
  const used = [];
  const literalAt = (p) => {
    const s = code[p] === '"' ? byStart.get(p) : undefined;
    if (s) used.push(s.start);
    return s;
  };
  let p = skip(code, pos);
  const s = literalAt(p);
  if (s) {
    p = skip(code, s.end);
    if (code[p] === ',') p = skip(code, p + 1);
    return ')]}'.includes(code[p]) ? { base: 'file', value: s.value, used } : null;
  }
  const head = /concat\s*!\s*([([{])/y;
  head.lastIndex = p;
  const h = head.exec(code);
  if (!h) return null;
  p = skip(code, head.lastIndex);
  const items = [];
  for (;;) {
    const env = /env\s*!\s*([([{])/y;
    env.lastIndex = p;
    const e = env.exec(code);
    if (e) {
      const name = literalAt(skip(code, env.lastIndex));
      if (!name) return null;
      p = skip(code, name.end);
      if (code[p] !== close[e[1]]) return null;
      items.push({ env: name.value });
      p = skip(code, p + 1);
    } else {
      const lit = literalAt(p);
      if (!lit) return null;
      items.push({ text: lit.value });
      p = skip(code, lit.end);
    }
    if (code[p] === ',') p = skip(code, p + 1);
    if (code[p] === close[h[1]]) break;
    if (p >= code.length) return null;
  }
  const [first, ...rest] = items;
  if (first?.env !== 'CARGO_MANIFEST_DIR' || rest.some((x) => x.text === undefined)) return null;
  return { base: 'manifest', value: rest.map((x) => x.text).join('').replace(/^[\\/]+/, ''), used };
}

/**
 * Rust のソース1つを確かめる。
 * file：根からの場所。crateDir：その crate の Cargo.toml のフォルダ（無ければ null）。
 * known：この道具が読んだファイルの一覧（Set。渡さなければ、取り込み先が一覧にあるかは見ない）。
 * 返すもの：[文]
 */
export function checkRustSource(file, src, crateDir, areas, known = null) {
  const problems = [];
  const { code, strings, error } = lexRust(src);
  if (error) return [`${file}：${error}読めないので止めます。`];
  const byStart = new Map(strings.map((s) => [s.start, s]));
  const fileDir = posix.dirname(file);
  const lineAt = (k) => code.slice(0, k).split('\n').length;
  const outside = (base, value) => {
    const p = join(base, value);
    return p === null || !areaOf(p, areas);
  };

  // コードとして取り込む先は、この道具が Rust として読んだファイルに限る。
  // （.txt や .md は中身を読まないので、そこにコードを書いて取り込む形を通さない。Git から外したファイルも読んでいない。）
  const codeTarget = (where, what, target) => {
    if (kindOf(target) !== 'rust') return [`${where}：${what} が、.rs でないファイル（${target}）を、コードとして取り込んでいます。中身を確かめられないので止めます。`];
    if (known && !known.has(target)) return [`${where}：${what} の取り込み先（${target}）が、この道具の読んだファイルにありません（無いか、Git から外したファイル）。中身を確かめられないので止めます。`];
    return [];
  };

  const checked = new Set(); // 場所として読んだ文字列（下の、ほかの文字列の確かめでは見ない）

  // include! include_str! include_bytes!（std:: などを前に付けた形も）
  for (const m of code.matchAll(/(?<![A-Za-z0-9_])(include(?:_str|_bytes)?)\s*!\s*[([{]/g)) {
    const arg = includeArgument(code, byStart, m.index + m[0].length);
    const where = `${file}:${lineAt(m.index)}`;
    for (const start of arg?.used ?? []) checked.add(start);
    if (!arg) {
      problems.push(`${where}：${m[1]}! の場所が、文字列そのまま（か concat!(env!("CARGO_MANIFEST_DIR"), "…")）ではありません。どこを取り込むか読めないので止めます。`);
      continue;
    }
    const base = arg.base === 'file' ? fileDir : crateDir;
    if (base === null) problems.push(`${where}：Cargo.toml の無い所で CARGO_MANIFEST_DIR を使っています。`);
    else if (upAfterName(arg.value)) problems.push(`${where}：${m[1]}! の場所（${arg.value}）で、.. が名前の後ろに出ています。どこから見た場所か読めないので止めます。`);
    else if (outside(base, arg.value)) problems.push(`${where}：${m[1]}! が、MIT の場所の外（${arg.value}）を取り込んでいます。`);
    else if (m[1] === 'include') problems.push(...codeTarget(where, 'include!', join(base, arg.value)));
  }

  // include の仲間の名前が、取り込みの形でない所に出るもの（別名を付ける・マクロに名前を渡す）。どこを取り込むか読めないので止める。
  // 点の後ろ（x.include(…) のような、メソッドや欄）も見る。マクロの入力の中では、「. 名前 (…)」の形を自由に作れるので、
  // 文の形だけでは、メソッドの呼び出しと、マクロへ渡した名前を見分けられない。
  for (const m of code.matchAll(/(?<![A-Za-z0-9_])include(?:_str|_bytes)?(?![A-Za-z0-9_])(?!\s*!\s*[([{])/g)) {
    problems.push(`${file}:${lineAt(m.index)}：${m[0]} の名前が、${m[0]}!(…) の形でない所に出ています。別名やマクロを通した取り込みは読めないので止めます（変数などの名前なら、替えます）。`);
  }

  // #[path = "…"]（#[cfg_attr(…, path = "…")] も）。属性の中だけを見る。
  for (const m of code.matchAll(/#\s*!?\s*\[/g)) {
    let depth = 0;
    let end = m.index + m[0].length - 1;
    for (; end < code.length; end++) {
      if ('([{'.includes(code[end])) depth++;
      else if (')]}'.includes(code[end]) && --depth === 0) break;
    }
    const attr = code.slice(m.index, end + 1);
    // rustc は、インラインのモジュール（mod m { … }）の中の #[path] を、ファイルのフォルダではなく、モジュールの名前のフォルダから読む。
    // インラインのモジュールは、マクロでも作れる（マクロを呼ぶ ( … ) や [ … ] の中に書いた #[path] が、その中に入る）。
    // そこで、どの種類のかっこの中でも止める。#![path]（中に書く形）も、その中の mod の読む場所を変えるので止める。
    const before = code.slice(0, m.index);
    const nested = (before.match(/[([{]/g) ?? []).length > (before.match(/[)\]}]/g) ?? []).length;
    const inner = m[0].includes('!');
    for (const p of attr.matchAll(/(?<![A-Za-z0-9_])path\s*=\s*/g)) {
      const at = m.index + p.index + p[0].length;
      const s = code[at] === '"' ? byStart.get(at) : undefined;
      const where = `${file}:${lineAt(at)}`;
      if (s) checked.add(s.start);
      if (inner || nested) {
        problems.push(`${where}：${inner ? '#![path]（中に書く形）' : 'かっこ（{ … }・( … )・[ … ]）の中の #[path]'} は、rustc が読む場所が、ファイルのフォルダからではなくなります。読む場所を確かめられないので止めます（#[path] は、ファイルのいちばん外の mod に付けます）。`);
      } else if (!s) problems.push(`${where}：#[path] の場所が、文字列そのままではありません。読めないので止めます。`);
      else {
        if (upAfterName(s.value)) problems.push(`${where}：#[path] の場所（${s.value}）で、.. が名前の後ろに出ています。どこから見た場所か読めないので止めます。`);
        else if (outside(fileDir, s.value)) problems.push(`${where}：#[path] が、MIT の場所の外（${s.value}）を指しています。`);
        else problems.push(...codeTarget(where, '#[path]', join(fileDir, s.value)));
      }
    }
  }

  // ほかの文字列でも、.. で上へ出て MIT の場所の外を指すもの（外の部品のマクロが、ファイルを読み込む形に備える）。
  // 何から見た場所か分からないので、そのファイルのフォルダからと、crate のフォルダからの、どちらで読んでも外に出ないこと。
  for (const s of strings) {
    if (checked.has(s.start) || !UP.test(s.value)) continue;
    if (upAfterName(s.value)) {
      problems.push(`${file}:${s.line}：文字列（${s.value}）で、.. が名前の後ろに出ています（a/../b の形）。名前の所を、読む側が別の場所に置き換えると、どこから見た場所か分からないので止めます。`);
      continue;
    }
    const bases = [fileDir, crateDir].filter((b) => b !== null);
    if (bases.some((b) => outside(b, s.value))) {
      problems.push(`${file}:${s.line}：文字列（${s.value}）が、MIT の場所の外を指しています。取り込んでいないなら、この形の文字列を書かずに済ませます。`);
    }
  }
  return [...new Set(problems)];
}

// ---- Cargo.toml -----------------------------------------------------------

/** MIT の場所の外を指してよい、Cargo.toml の鍵（コードではないもの）。 */
const MANIFEST_OUTSIDE_OK = new Set(['license-file', 'readme', 'workspace']);

/**
 * Cargo.toml の文字列のうち、.. で上へ出て MIT の場所の外を指すものを探す。
 * 部品のつながりは cargo の読んだ結果で見る（checkCargo）。ここは、cargo が無い所でも見える分と、
 * つながりに出てこない鍵（package.metadata など）のため。
 */
export function checkManifest(file, src, areas) {
  const problems = [];
  const dir = posix.dirname(file);
  const lines = src.split(/\r?\n/);
  let pending = null; // 複数行の配列・文字列の、鍵
  lines.forEach((line, n) => {
    // 文字列を取り出しながら、注釈（#）を外す
    let masked = '';
    for (let i = 0; i < line.length; ) {
      const c = line[i];
      if (c === '#') break;
      if (c === '"' || c === "'") {
        let j = i + 1;
        let value = '';
        for (; j < line.length && line[j] !== c; j++) {
          if (c === '"' && line[j] === '\\') value += line[++j] ?? '';
          else value += line[j];
        }
        const key = (masked.match(/([A-Za-z0-9_-]+)"?\s*=\s*[[{]?[^=]*$/) ?? [])[1] ?? pending;
        if (UP.test(value) && !MANIFEST_OUTSIDE_OK.has(key)) {
          const p = upAfterName(value) ? null : join(dir === '.' ? '' : dir, value);
          if (p === null || !areaOf(p, areas)) problems.push(`${file}:${n + 1}：${key ?? '（鍵の分からない値）'} が、MIT の場所の外（${value}）を指しています。`);
        }
        masked += '""';
        i = j + 1;
        continue;
      }
      masked += c;
      i++;
    }
    const k = masked.match(/^\s*([A-Za-z0-9_.-]+)\s*=\s*\[\s*(""\s*,?\s*)*$/);
    if (k) pending = k[1].split('.').pop();
    else if (/\]/.test(masked)) pending = null;
  });
  return problems;
}

// ---- 外の部品のライセンス -------------------------------------------------

/**
 * アプリに入れてよいライセンス（SPDX の名前）。OSI が承認したもののうち、確かめて入れたものだけ（DK-0027）。
 * 足すときは、SPDX の一覧の OSI の欄で確かめ、PR に理由を書く。GPL・LGPL・AGPL の仲間は、OSI のライセンスだが、
 * アプリ全体を配る条件が変わるので、ここには入れていない（入れるときに、改めて決める）。
 */
export const OSI_LICENSES = new Set(
  ['MIT', 'MIT-0', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'ISC', 'Zlib', 'BSL-1.0', 'MPL-2.0', 'Unicode-3.0', 'Unicode-DFS-2016', 'Unlicense'].map((x) =>
    x.toLowerCase(),
  ),
);
/** WITH で付けてよい例外（もとのライセンスに、許しを足すだけのもの）。 */
export const LICENSE_EXCEPTIONS = new Set(['llvm-exception']);

/**
 * SPDX の式を読んで、一覧のライセンスだけで満たせるかを見る。
 * OR はどれか1つ、AND は全部。古い書き方の「/」は OR として読む。
 * 返すもの：満たせれば null、満たせなければ理由の文。
 */
export function licenseProblem(expr) {
  if (expr == null || !String(expr).trim()) return 'ライセンスが SPDX の式で書かれていません（license-file だけ、など）';
  const tokens = String(expr).match(/\(|\)|\/|[^\s()/]+/g) ?? [];
  let i = 0;
  const peek = () => tokens[i];
  const op = (name) => typeof peek() === 'string' && peek().toUpperCase() === name;
  const fail = () => {
    throw new Error('読めない式');
  };
  const atom = () => {
    if (peek() === '(') {
      i++;
      const v = or();
      if (peek() !== ')') fail();
      i++;
      return v;
    }
    const id = tokens[i++];
    if (!id || id === ')' || id === '/' || ['AND', 'OR', 'WITH'].includes(id.toUpperCase())) fail();
    let ok = OSI_LICENSES.has(id.replace(/\+$/, '').toLowerCase());
    if (op('WITH')) {
      i++;
      const ex = tokens[i++];
      if (!ex) fail();
      ok = ok && LICENSE_EXCEPTIONS.has(ex.toLowerCase());
    }
    return ok;
  };
  const and = () => {
    let v = atom();
    while (op('AND')) {
      i++;
      v = atom() && v;
    }
    return v;
  };
  const or = () => {
    let v = and();
    while (op('OR') || peek() === '/') {
      i++;
      v = and() || v;
    }
    return v;
  };
  try {
    const ok = or();
    if (i !== tokens.length) fail();
    return ok ? null : `ライセンス（${expr}）が、入れてよいライセンスの一覧だけでは満たせません`;
  } catch {
    return `ライセンスの式（${expr}）が読めません`;
  }
}

// ---- Rust の部品のつながり（cargo metadata） ------------------------------

/**
 * cargo metadata の結果から、MIT の場所の crate と、そこからたどれる部品を確かめる。
 * root：リポジトリの根（絶対の場所）。areaManifests：MIT の場所にある Cargo.toml（根からの場所）。
 * 返すもの：{ problems: [文], crates: たどった手元の crate の数, external: たどった外の部品の数 }
 */
export function checkCargo(meta, root, areas, areaManifests) {
  const problems = [];
  const rel = (p) => relative(resolve(root), resolve(p)).split(sep).join('/');
  const dirOf = (pkg) => rel(dirname(pkg.manifest_path));
  const label = (pkg) => `${pkg.name} ${pkg.version}`;
  const pkgs = new Map(meta.packages.map((p) => [p.id, p]));
  const members = new Set(meta.workspace_members);

  // MIT の場所の Cargo.toml は、根のワークスペースに入っていること（入っていないと、つながりを見られない）。
  const memberManifests = new Set([...members].map((id) => pkgs.get(id)).filter(Boolean).map((p) => rel(p.manifest_path)));
  for (const m of areaManifests) {
    if (!memberManifests.has(m)) problems.push(`${m}：根の Cargo.toml のワークスペースに入っていない crate です。部品のつながりを確かめられないので止めます。`);
  }

  if (!meta.resolve) {
    problems.push('cargo metadata に、部品のつながり（resolve）がありません。');
    return { problems, crates: 0, external: 0 };
  }
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const roots = [...members].map((id) => pkgs.get(id)).filter((p) => p && areaOf(dirOf(p), areas));

  // 試験だけの部品・組み立てのときの部品も含めて、全部たどる。
  const from = new Map(roots.map((p) => [p.id, null]));
  const queue = roots.map((p) => p.id);
  while (queue.length) {
    const id = queue.shift();
    for (const d of nodes.get(id)?.deps ?? []) {
      if (from.has(d.pkg)) continue;
      from.set(d.pkg, id);
      queue.push(d.pkg);
    }
  }
  const chain = (id) => {
    const names = [];
    for (let x = id; x; x = from.get(x)) names.unshift(pkgs.get(x)?.name ?? x);
    return names.join(' → ');
  };

  let crates = 0;
  let external = 0;
  for (const id of from.keys()) {
    const pkg = pkgs.get(id);
    if (!pkg) {
      problems.push(`${id}：cargo metadata の部品の一覧にありません。`);
      continue;
    }
    if (pkg.source == null) {
      crates++;
      const dir = dirOf(pkg);
      if (!areaOf(dir, areas)) {
        problems.push(`${chain(id)}：MIT の場所の crate が、ライセンスの無い場所（${dir || '根'}）の ${label(pkg)} を取り込んでいます。`);
        continue;
      }
      if (pkg.license !== 'MIT') problems.push(`${rel(pkg.manifest_path)}：MIT の場所の crate は license = "MIT" にします（今は ${pkg.license ?? '無し'}）。`);
      for (const t of pkg.targets ?? []) {
        const src = rel(t.src_path);
        if (!areaOf(src, areas)) problems.push(`${rel(pkg.manifest_path)}：${t.kind.join('・')} の ${t.name} のソースが、MIT の場所の外（${src}）にあります。`);
      }
    } else {
      external++;
      const why = licenseProblem(pkg.license);
      if (why) problems.push(`${chain(id)}：外の部品 ${label(pkg)} の${why}。部品を替えるか、確かめて一覧に足します（DK-0027）。`);
    }
  }
  return { problems, crates, external };
}
