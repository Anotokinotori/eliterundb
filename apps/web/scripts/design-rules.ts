// 見た目の規格（src/design/theme.css。DK-0086）の外の値を、じかに書いていないかを見る。design-rules.test.ts が、画面の全部に掛ける（npm run check:js）。
//
// 画面1つだけの造形で、規格に無い値が要るときは、その行か、すぐ上の行に、訳を書いて通す：
//   /* 規格外：訳 */
//
// 見る形は、CSS の宣言と、画面（.tsx・.ts）の className・style・読み込み。動いているときに組み立てる値は見ない。
import { posix } from 'node:path';
import { compile } from 'tailwindcss';

export type SourceFile = { path: string; text: string };

/** 借りた部品が、動いているときに入れる変数（Base UI）。 */
const FROM_PARTS = ['--available-width', '--available-height', '--anchor-width', '--anchor-height', '--transform-origin', '--active-tab-left', '--active-tab-top', '--active-tab-width', '--active-tab-height'];
/** 借りた物を、じかに読んでよい場所。 */
const BORROWED: [RegExp, RegExp, string][] = [
  [/^(?:@base-ui\/|lucide-react)/, /^src\/ui\//, 'src/ui/ の部品'],
  [/^@fontsource/, /^src\/design\/fonts\.ts$/, 'src/design/fonts.ts'],
  [/^@tanstack\//, /^src\/navigation\//, 'src/navigation/ の Link・useGo・useHere'],
];

/** 読んではいけない向き：[読む側, 読む先, 訳]。どちらも、apps/web からの道。型だけを読むのは、向きに数えない（束に入らない）。 */
const ONE_WAY: [RegExp, RegExp, string][] = [
  [/^src\/ui\//, /^src\/(?:game|store|sync|api)(?:\/|$)/, 'src/ui/ は、何のデータかを知らない'],
  [/^src\/(?:ui|navigation)\//, /^src\/(?:app|frame|screens)(?:\/|$)/, 'src/ui/・src/navigation/ は、使う側（枠と画面）を知らない'],
  [/^src\/game\//, /^src\/(?:store|sync|api)(?:\/|$)/, 'src/game/ には、使う側が値を渡す（GameProvider と、部品の引数）'],
];
/** 読む先を、apps/web からの道にする。部品の名前（react など）は、そのまま。 */
const placeOf = (path: string, what: string) => (what.startsWith('.') ? posix.join(posix.dirname(path), what) : what.replace(/^\//, ''));

/** CSS の色の名前の全部。色をまとめて替える設定の色（CanvasText など）・currentcolor・transparent は、使ってよいので入れない。 */
const COLOR_NAMES =
  'aliceblue|antiquewhite|aqua|aquamarine|azure|beige|bisque|black|blanchedalmond|blue|blueviolet|brown|burlywood|cadetblue|chartreuse|chocolate|coral|cornflowerblue|cornsilk|crimson|cyan|' +
  'dark(?:blue|cyan|goldenrod|gr[ae]y|green|khaki|magenta|olivegreen|orange|orchid|red|salmon|seagreen|slateblue|slategr[ae]y|turquoise|violet)|deep(?:pink|skyblue)|dimgr[ae]y|dodgerblue|firebrick|floralwhite|forestgreen|fuchsia|' +
  'gainsboro|ghostwhite|gold|goldenrod|gr[ae]y|green|greenyellow|honeydew|hotpink|indianred|indigo|ivory|khaki|lavender|lavenderblush|lawngreen|lemonchiffon|' +
  'light(?:blue|coral|cyan|goldenrodyellow|gr[ae]y|green|pink|salmon|seagreen|skyblue|slategr[ae]y|steelblue|yellow)|lime|limegreen|linen|magenta|maroon|' +
  'medium(?:aquamarine|blue|orchid|purple|seagreen|slateblue|springgreen|turquoise|violetred)|midnightblue|mintcream|mistyrose|moccasin|navajowhite|navy|oldlace|olive|olivedrab|orange|orangered|orchid|' +
  'pale(?:goldenrod|green|turquoise|violetred)|papayawhip|peachpuff|peru|pink|plum|powderblue|purple|rebeccapurple|red|rosybrown|royalblue|saddlebrown|salmon|sandybrown|seagreen|seashell|sienna|silver|skyblue|slateblue|slategr[ae]y|snow|' +
  'springgreen|steelblue|tan|teal|thistle|tomato|turquoise|violet|wheat|white|whitesmoke|yellow|yellowgreen';
const COLOR = new RegExp(`#[0-9a-f]{3,8}\\b|\\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\\(|(?<![\\w-])(?:${COLOR_NAMES})(?![\\w(-])`, 'i');
/** 値に、色でない名前（使う側が付けた名前）を書く所。 */
const NAMED = /^(?:content|grid-.*|animation(?:-name)?|container(?:-name)?|counter-.*|view-transition-name)$/;
const TIME = /(?<![\w.-])(?!0m?s\b)\d*\.?\d+m?s\b/;
const ODD_PX = /(?<![\w.])-?\d*[13579]px\b|\d\.\d+px\b/;
/** 余白の値に、2px きざみでないものがあるか（rem は、16px で数える）。 */
const oddSpace = (value: string) => ODD_PX.test(value) || [...value.matchAll(/(?<![\w.])(\d*\.?\d+)rem\b/g)].some((m) => (Number(m[1]) * 16) % 2 !== 0);
/** Tailwind の、ほかのクラス（group-hover: など）が見るための印。それ自身は、何も効かなくてよい。 */
const MARKS = /^(?:group|peer)(?:\/[\w-]+)?$/;

/** 注釈を空白に替え（行の数は変えない）、「規格外：訳」のある行を集める。 */
function strip(text: string, css: boolean) {
  const excused = new Set<number>();
  // CSS に、// の注釈は無い（url(//…) の後ろを、注釈と見ない）。
  const comments = css ? /\/\*[\s\S]*?\*\//g : /\/\*[\s\S]*?\*\/|(?<![:"'`\w])\/\/[^\n]*/g;
  const blanked = text.replace(comments, (comment, at: number) => {
    if (/規格外：\s*[^\s*]/.test(comment)) {
      const last = lineAt(text, at + comment.length);
      excused.add(last).add(last + 1);
    }
    return comment.replace(/[^\n]/g, ' ');
  });
  return { blanked, excused };
}
const lineAt = (text: string, at: number) => text.slice(0, at).split('\n').length;

type Declaration = { prop: string; value: string; line: number };
type Rule = { prelude: string; line: number };

/** CSS を、宣言と、@ の行に分ける。 */
function readCss(css: string) {
  const declarations: Declaration[] = [];
  const rules: Rule[] = [];
  let from = 0;
  let round = 0;
  let quote = '';
  for (let i = 0; i <= css.length; i++) {
    const c = css[i];
    if (quote) {
      if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'") quote = c;
    else if (c === '(') round++;
    else if (c === ')') round--;
    if (round > 0 || (c !== undefined && !'{};'.includes(c))) continue;
    const part = css.slice(from, i);
    const start = from + (part.length - part.trimStart().length);
    const line = lineAt(css, start);
    from = i + 1;
    const said = part.trim();
    if (!said) continue;
    if (c === '{' || said.startsWith('@')) {
      if (said.startsWith('@')) rules.push({ prelude: said, line });
      continue;
    }
    const colon = said.indexOf(':');
    if (colon > 0) declarations.push({ prop: said.slice(0, colon).trim(), value: said.slice(colon + 1).trim().replace(/\s+/g, ' '), line });
  }
  return { declarations, rules };
}

const every = (value: string, ok: RegExp) => value.split(/[\s/]+/).every((v) => ok.test(v));

function declarationProblem({ prop, value }: Declaration): string | null {
  // 変数の名前は消し、代わりの値（var(--x, …) の後ろ）は、残して見る。
  const bare = value.replace(/url\([^()]*\)/g, '').replace(/var\(\s*--[\w-]+/g, 'var(');
  if (!NAMED.test(prop) && COLOR.test(bare)) return `色を、じかに書いています（${value}）。--color-* を使います`;
  if (prop === 'font') return '書体と字の大きさは、font でまとめずに、font-family・font-size などに分けて書きます';
  if (prop === 'font-family' && !/^(?:var\(--font-[a-z]+\)|inherit)$/.test(value)) return `書体を、じかに書いています（${value}）。--font-* を使います`;
  if (prop === 'font-size' && !/^(?:var\(--text-[a-z0-9-]+\)|inherit)$/.test(value)) return `字の大きさを、じかに書いています（${value}）。--text-* を使います`;
  if (prop === 'font-weight' && !/^(?:var\(--font-weight-[a-z]+\)|inherit)$/.test(value)) return `字の太さを、じかに書いています（${value}）。--font-weight-* を使います`;
  if (prop === 'line-height' && !/^(?:var\(--(?:leading|text)-[a-z0-9-]+\)|inherit)$/.test(value)) return `行の高さを、じかに書いています（${value}）。--leading-* を使います`;
  if (prop === 'letter-spacing' && !/^(?:var\(--tracking-[a-z]+\)|normal|0)$/.test(value)) return `字の間を、じかに書いています（${value}）。--tracking-* を使います`;
  if (/^border-.*radius$/.test(prop) && !every(value, /^(?:var\(--radius-[a-z-]+\)|0|50%|inherit)$/)) return `角の丸さを、じかに書いています（${value}）。--radius-* を使います`;
  // 影のうち、内側の線（inset 0 0 0 太さ 色）は、枠の線として使ってよい。
  if (prop === 'box-shadow' && !/^(?:none|(?:var\(--shadow-[a-z]+\)|inset 0 0 0 \d+px var\(--color-[a-z-]+\))(?:, ?(?!$)|$))+$/.test(value)) return `影を、じかに書いています（${value}）。--shadow-* を使います`;
  if ((prop === 'text-shadow' && value !== 'none') || value.includes('drop-shadow(')) return `影を、じかに書いています（${value}）。箱の影（--shadow-*）を使います`;
  if (prop === 'z-index' && !/^(?:var\(--z-index-[a-z]+\)|-?[0-3]|auto)$/.test(value)) return `重なりの順を、じかに書いています（${value}）。部品の中の順（-3〜3）か、--z-index-* を使います`;
  if (/^(?:transition|animation)/.test(prop)) {
    if (TIME.test(bare)) return `動きの長さを、じかに書いています（${value}）。--transition-duration-* を使います（動きを減らす設定で、止まらなくなる）`;
    if (/cubic-bezier|steps|\blinear\b|\bease\b|\bease-(?:in|out)/.test(bare)) return `動きの緩急を、じかに書いています（${value}）。--ease-settle を使います`;
  }
  if (/^(?:margin|padding|gap|row-gap|column-gap)/.test(prop) && oddSpace(value)) return `余白が、2px きざみではありません（${value}）`;
  return null;
}

/** 使っている変数。代わりの値のあるものは、無くてもよいので除く。ただし、規格の名前の形（--color- など）なら、書き間違いなので除かない。 */
const usedVars = (text: string, kinds: ReadonlySet<string>) =>
  [...text.matchAll(/var\(\s*(--[\w-]+)\s*(,)?/g)].filter((m) => !m[2] || kinds.has(kindOf(String(m[1])))).map((m) => String(m[1]));
/** 変数の名前の、はじめの1語（--color-ink なら color）。 */
const kindOf = (name: string) => name.slice(2).split('-')[0] ?? '';
const declaredVars = (text: string) => [...text.matchAll(/(?<![\w-])(--[\w-]+)['"]?\s*:/g)].map((m) => String(m[1]));

/** 文字の中の、始まりのかっこに合う、終わりの場所。 */
function closing(text: string, open: number) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if ('({['.includes(text[i] ?? '')) depth++;
    else if (')}]'.includes(text[i] ?? '') && --depth === 0) return i;
  }
  return text.length;
}

/** タグの中の、属性の値（'…' か {…} の中身）。前の属性の中（onClick={() => …} の > など）は、飛ばす。無ければ null。 */
function attribute(text: string, tag: number, name: string) {
  for (let i = tag + 1; i < text.length && text[i] !== '>'; i++) {
    const named = text.startsWith(`${name}=`, i) && /\s/.test(text[i - 1] ?? '');
    if (named) i += name.length + 1;
    const from = i;
    if (text[i] === '{') i = closing(text, i);
    else if (text[i] === '"' || text[i] === "'") i = text.indexOf(text[i] ?? '', i + 1);
    if (i < 0) return null;
    if (named) return text[from] === '{' ? text.slice(from + 1, i).trim() : text.slice(from, i + 1);
  }
  return null;
}
/** サイトの外か、同じページの中への住所と、読んで分かる形（文字で始まる）。 */
const ELSEWHERE = /^["'`](?:#|\/\/|https?:|mailto:)/;
/** 住所を、じかに替える書き方。 */
const MOVES = /\blocation\.(?:(?:href|pathname|search|hash)\s*=(?!=)|(?:assign|replace)\()|\b(?:window|globalThis|document)\.location\s*=(?!=)|(?<!\.)\b(?:(?:window|globalThis)\.)?history\.(?:pushState|replaceState|back|forward|go)\(/g;

/** 前の { が、関数の中身の始まりか（if や switch の { ではなく）。限り：戻り値の型に { } を書いた関数は、分からない。 */
function opensFunction(text: string, brace: number) {
  const before = text.slice(0, brace).trimEnd();
  if (before.endsWith('=>')) return true;
  // 閉じかっこ（と、戻り値の型）で終わるなら、それに合う開きかっこの、前の語で見分ける。
  const end = before.match(/\)(?:\s*:[^=;{}()]+)?$/);
  if (!end) return false;
  let depth = 0;
  let open = end.index ?? 0;
  for (; open >= 0; open--) {
    if (')}]'.includes(text[open] ?? '')) depth++;
    else if ('({['.includes(text[open] ?? '') && --depth === 0) break;
  }
  return !/\b(?:if|for|for\s+await|while|switch|catch|with)\s*$/.test(text.slice(Math.max(0, open - 20), open));
}

/** その場所を囲む、いちばん内側の関数の中身。{ } の無い形（(e) => …）も見る。関数の外なら null。 */
function functionAround(text: string, at: number) {
  let depth = 0;
  let sameStatement = true;
  for (let i = at - 1; i >= 0; i--) {
    const c = text[i] ?? '';
    if (')}]'.includes(c)) depth++;
    else if ('({['.includes(c)) {
      if (depth > 0) {
        depth--;
        continue;
      }
      if (c === '{' && opensFunction(text, i)) return text.slice(i, closing(text, i));
      sameStatement = true;
    } else if (depth === 0 && (c === ';' || c === ',')) sameStatement = false;
    else if (depth === 0 && sameStatement && c === '>' && text[i - 1] === '=') {
      let end = i + 1;
      for (; end < text.length && !';,)}]'.includes(text[end] ?? ''); end++) if ('({['.includes(text[end] ?? '')) end = closing(text, end);
      return text.slice(i + 1, end);
    }
  }
  return null;
}
/** キーを読んでいるか（e.key・取り出した key）。属性（key={…}）と、値の名前（{ key: … }）は、読む形ではない。 */
const READS_KEY = /(?<![\w-])(?:key|code)\b(?!\s*(?::|=(?!=)))/;

/** className・cx()・buttonClass() の中に書いた、クラスの名前。 */
function classNames(text: string) {
  const found = new Map<string, { name: string; line: number }>();
  const add = (words: string, at: number) => {
    const line = lineAt(text, at);
    for (const name of words.split(/\s+/)) if (name) found.set(`${line} ${name}`, { name, line });
  };
  const addStrings = (code: string, at: number) => {
    // 比べる相手や、部品へ渡す文字（=== の右・ほかの名前の値・styles['a'] の中）は、クラスの名前ではない。
    for (const s of code.matchAll(/(===?|!==?|\w+:|\w\[)?\s*(["'`])((?:(?!\2)[\s\S])*)\2/g)) {
      if (s[1] && !/^[cC]lassName:$/.test(s[1])) continue;
      const words = s[3] ?? '';
      add(words.replace(/\S*\$\{[^}]*\}\S*/g, ' '), at + s.index);
      for (const inner of words.matchAll(/\$\{([^}]*)\}/g)) addStrings(inner[1] ?? '', at + s.index);
    }
  };
  for (const m of text.matchAll(/\b[cC]lassName\s*[=:]\s*(["'])([^"']*)\1/g)) add(m[2] ?? '', m.index);
  for (const m of text.matchAll(/\b[cC]lassName\s*=\s*{|(?<!function )\b(?:cx|buttonClass)\(/g)) {
    const open = m.index + m[0].length - 1;
    addStrings(text.slice(open + 1, closing(text, open)), open + 1);
  }
  return found.values();
}

/** クラスの名前から、前に付く条件（hover: など）と、本体を分ける。 */
function splitClass(name: string) {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < name.length; i++) {
    if ('[('.includes(name[i] ?? '')) depth++;
    else if ('])'.includes(name[i] ?? '')) depth--;
    else if (name[i] === ':' && depth === 0) {
      parts.push(name.slice(from, i));
      from = i + 1;
    }
  }
  return { conditions: parts, body: name.slice(from) };
}

function classProblem(name: string): string | null {
  const { conditions, body } = splitClass(name);
  if (conditions.some((c) => /^(?:min|max)-/.test(c) && c.includes('['))) return `幅の区切りを、じかに書いています（${name}）。md: と lg: を使います`;
  const layout = /^-?(?:grid-cols|grid-rows|col|row|grid-area)-\[/.test(body);
  if (body.includes('[') && !layout) return `クラスの中に、値をじかに書いています（${name}）。規格の名前を使うか、部品の CSS に、訳と一緒に書きます`;
  if (/^(?:duration|delay)-\d/.test(body)) return `動きの長さを、じかに書いています（${name}）`;
  if (/^-?z-(?!-?[0-3]$)\d/.test(body)) return `重なりの順を、じかに書いています（${name}）`;
  if (/^leading-\d/.test(body)) return `行の高さを、じかに書いています（${name}）`;
  if (/^-?(?:m|p|gap)[trblxyse]?(?:-[xy])?-\d+\.(?!5$)\d+$|^-?(?:m|p|gap)[trblxyse]?(?:-[xy])?-px$/.test(body)) return `余白が、2px きざみではありません（${name}）`;
  return null;
}

/** 規格の外の値を見つける。返すもの：「場所：文」の一覧。 */
export async function designProblems(files: SourceFile[], theme: string, base: string) {
  const problems: string[] = [];
  const inTheme = declaredVars(strip(theme, true).blanked);
  const known = new Set([...inTheme, ...declaredVars(strip(base, true).blanked), ...FROM_PARTS]);
  const kinds = new Set(inTheme.map(kindOf));
  const breakpoints = readCss(strip(theme, true).blanked).declarations.filter((d) => d.prop.startsWith('--breakpoint-')).map((d) => d.value);
  const tailwind = await compile(`${theme}\n${base}\n@tailwind utilities;`);
  const seen = new Map<string, boolean>();
  let built = tailwind.build([]);
  const exists = (name: string) => {
    const before = seen.get(name);
    if (before !== undefined) return before;
    const after = tailwind.build([name]);
    const made = after !== built;
    built = after;
    seen.set(name, made);
    return made;
  };

  for (const { path, text } of files) {
    const { blanked, excused } = strip(text, path.endsWith('.css'));
    const say = (line: number, what: string) => {
      if (!excused.has(line)) problems.push(`${path}:${line}：${what}。`);
    };
    // その場の変数は、同じファイルか、組になる部品（a.module.css と a.tsx）が決めたもの。
    const partner = files.find((f) => f.path === path.replace(/\.module\.css$/, '.tsx'));
    const locals = new Set([...declaredVars(blanked), ...declaredVars(partner ? strip(partner.text, false).blanked : '')]);
    for (const name of new Set(usedVars(blanked, kinds))) {
      if (!known.has(name) && !locals.has(name)) say(lineAt(blanked, blanked.indexOf(name)), `規格に無い変数です（${name}）`);
    }

    if (path.endsWith('.css')) {
      const { declarations, rules } = readCss(blanked);
      for (const d of declarations) {
        const problem = declarationProblem(d);
        if (problem) say(d.line, problem);
      }
      for (const { prelude, line } of rules) {
        if (prelude.startsWith('@apply')) say(line, 'CSS の中で、クラスを使っています（@apply）。変数（var(--…)）で書きます');
        if (!prelude.startsWith('@media')) continue;
        for (const m of prelude.matchAll(/\d*\.?\d+(?:px|r?em)/g)) {
          if (!breakpoints.includes(m[0])) say(line, `幅の区切りが、規格のもの（${breakpoints.join('・')}）ではありません（${prelude}）`);
        }
      }
      continue;
    }

    for (const { name, line } of classNames(blanked)) {
      const problem = classProblem(name);
      const unknown = [...name.matchAll(/\((?:[\w-]+:)?(--[\w-]+)/g)].map((m) => String(m[1])).find((v) => !known.has(v) && !locals.has(v));
      if (problem) say(line, problem);
      else if (unknown) say(line, `規格に無い変数です（${unknown}）`);
      else if (!MARKS.test(name) && !exists(name)) say(line, `効かないクラスです（${name}）。規格に無い名前か、書き間違いです`);
    }
    // 道の # の後ろ（href="#abc"・https://…#abc）は、色ではない。
    for (const m of blanked.matchAll(/(?<!\bhref=\{?)(["'`])[^"'`\n]*?(?:#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\()[^"'`\n]*?\1/gi)) {
      if (!m[0].includes('://') && /#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b|\w\(/i.test(m[0])) say(lineAt(blanked, m.index), `色を、じかに書いています（${m[0]}）`);
    }
    for (const m of blanked.matchAll(/(?<![\w-])(?:fill|stroke|color|stopColor|floodColor)=\{?\s*(["'`])([a-z]+)\1/gi)) {
      if (COLOR.test(m[2] ?? '')) say(lineAt(blanked, m.index), `色を、じかに書いています（${m[0]}）`);
    }
    for (const m of blanked.matchAll(/\bstyle=\{/g)) {
      const inner = blanked.slice(m.index, closing(blanked, m.index + m[0].length - 1));
      const bad = inner.match(/\b(?:color|background(?:Color)?|font\w*|lineHeight|letterSpacing|border\w*|boxShadow|zIndex|transition\w*|animation\w*|margin\w*|padding\w*|gap)\s*:/);
      if (bad) say(lineAt(blanked, m.index), `style に、規格のある値を書いています（${bad[0].slice(0, -1).trim()}）。クラスか、部品の CSS に書きます`);
    }
    for (const m of blanked.matchAll(/\b(?:from|import)\s*\(?\s*(["'])([^"']+)\1/g)) {
      for (const [borrowed, home, where] of BORROWED) {
        if (borrowed.test(m[2] ?? '') && !home.test(path)) say(lineAt(blanked, m.index), `${m[2]} を、じかに読んでいます。${where}を使います`);
      }
    }
    if (path.startsWith('src/') && path !== 'src/ui/press.tsx') {
      for (const m of blanked.matchAll(/<button(?=[\s/>])/g)) say(lineAt(blanked, m.index), 'ボタンを、じかに書いています。形が要るなら src/ui/ の Button・IconButton・Chip、無いなら Press を使います（押したままの Enter で、次々に押される）');
    }
    if (!path.startsWith('src/navigation/')) {
      for (const m of blanked.matchAll(/<a(?=\s)/g)) {
        const href = attribute(blanked, m.index, 'href');
        if (href !== null && !ELSEWHERE.test(href)) say(lineAt(blanked, m.index), 'サイトの中へのリンクか、行き先の分からないリンクを、じかに書いています。src/navigation/ の Link を使います（ページごと読み込み直さないため）');
      }
      // 見本は、移る仕組みの無い、1枚のページ。
      for (const m of path.startsWith('src/') ? blanked.matchAll(MOVES) : []) say(lineAt(blanked, m.index), `住所を、じかに替えています（${m[0]}）。src/navigation/ の Link か useGo を使います`);
    }
    // import … from・export … from（型だけのものは、通す）と、import('…')・import '…'・new URL('…')・import.meta.glob('…')。
    const reads = [
      ...[...blanked.matchAll(/\b(?:import|export)\b\s*(type\s)?(?:(?!\b(?:import|export)\b)[^;'"])*?\bfrom\s*(["'])([^"']+)\2/g)].filter((m) => !m[1]).map((m) => ({ at: m.index, what: m[3] ?? '' })),
      ...[...blanked.matchAll(/(?:\bimport\s*\(?|\bnew URL\(|\bimport\.meta\.glob(?:<[^>]*>)?\(\s*\[?)\s*(["'`])([^"'`]+)\1/g)].map((m) => ({ at: m.index, what: m[2] ?? '' })),
    ];
    for (const { at, what } of reads) {
      for (const [from, to, why] of ONE_WAY) {
        if (from.test(path) && to.test(placeOf(path, what)) && !path.includes('.test.')) say(lineAt(blanked, at), `${what} を読んでいます。${why}`);
      }
    }
    // キーの名前（'Enter' など。変換の途中でも使うもの）を、受ける関数ごとに見る。キーを読まない関数と、関数の外（説明の表・型）は、受ける所ではない。
    for (const m of blanked.matchAll(/(["'`])((?:Numpad)?Enter|Escape|Tab|Backspace|Delete|Home|End|Page(?:Up|Down)|Arrow(?:Up|Down|Left|Right)?|F\d{1,2})\1/g)) {
      const around = functionAround(blanked, m.index);
      if (around && READS_KEY.test(around) && !/\bisComposing\(/.test(around)) say(lineAt(blanked, m.index), `${m[2]} を、日本語の変換の途中かを見ずに受けています。src/ui/keys.ts の isComposing を通します`);
    }
    for (const m of path === 'src/ui/keys.ts' ? [] : blanked.matchAll(/\.(?:keyCode|charCode|which)\b/g)) {
      say(lineAt(blanked, m.index), 'キーを、古い番号（keyCode・which）で見ています。event.key と、src/ui/keys.ts の isComposing を使います');
    }
  }
  return problems;
}
