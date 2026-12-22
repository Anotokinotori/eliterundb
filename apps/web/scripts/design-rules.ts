// 見た目の規格（src/design/theme.css。DK-0086）の外の値を、じかに書いていないかを見る。design-rules.test.ts が、画面の全部に掛ける（npm run check:js）。
//
// 画面1つだけの造形で、規格に無い値が要るときは、その行か、すぐ上の行に、訳を書いて通す：
//   /* 規格外：訳 */
//
// 見る形は、CSS の宣言と、画面（.tsx・.ts）の className・style・読み込み。動いているときに組み立てる値は見ない。
import { compile } from 'tailwindcss';

export type SourceFile = { path: string; text: string };

/** 借りた部品が、動いているときに入れる変数（Base UI）。 */
const FROM_PARTS = ['--available-width', '--available-height', '--anchor-width', '--anchor-height', '--transform-origin'];
/** 借りた物を、じかに読んでよい場所。 */
const BORROWED: [RegExp, RegExp, string][] = [
  [/^(?:@base-ui\/|lucide-react)/, /^src\/ui\//, 'src/ui/ の部品'],
  [/^@fontsource/, /^src\/design\/fonts\.ts$/, 'src/design/fonts.ts'],
];

const COLOR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(|\b(?:white|black|red|green|blue|gr[ae]y|yellow|orange|purple|pink|brown|navy|teal|silver)\b/i;
const TIME = /(?<![\w.-])(?!0m?s\b)\d*\.?\d+m?s\b/;
const ODD_PX = /(?<![\w.])-?\d*[13579]px\b|\d\.\d+px\b/;

/** 注釈を空白に替え（行の数は変えない）、「規格外：訳」のある行を集める。 */
function strip(text: string) {
  const excused = new Set<number>();
  const blanked = text.replace(/\/\*[\s\S]*?\*\/|(?<![:"'`\w])\/\/[^\n]*/g, (comment, at: number) => {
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
  const bare = value.replace(/(?:url|var)\([^()]*\)/g, '');
  if (prop !== 'content' && COLOR.test(bare)) return `色を、じかに書いています（${value}）。--color-* を使います`;
  if (prop === 'font') return '書体と字の大きさは、font でまとめずに、font-family・font-size などに分けて書きます';
  if (prop === 'font-family' && !/^(?:var\(--font-[a-z]+\)|inherit)$/.test(value)) return `書体を、じかに書いています（${value}）。--font-* を使います`;
  if (prop === 'font-size' && !/^(?:var\(--text-[a-z0-9-]+\)|inherit)$/.test(value)) return `字の大きさを、じかに書いています（${value}）。--text-* を使います`;
  if (prop === 'font-weight' && !/^(?:var\(--font-weight-[a-z]+\)|inherit)$/.test(value)) return `字の太さを、じかに書いています（${value}）。--font-weight-* を使います`;
  if (prop === 'line-height' && !/^(?:var\(--(?:leading|text)-[a-z0-9-]+\)|inherit)$/.test(value)) return `行の高さを、じかに書いています（${value}）。--leading-* を使います`;
  if (prop === 'letter-spacing' && !/^(?:var\(--tracking-[a-z]+\)|normal|0)$/.test(value)) return `字の間を、じかに書いています（${value}）。--tracking-* を使います`;
  if (/^border-.*radius$/.test(prop) && !every(value, /^(?:var\(--radius-[a-z-]+\)|0|50%|inherit)$/)) return `角の丸さを、じかに書いています（${value}）。--radius-* を使います`;
  // 影のうち、内側の線（inset 0 0 0 太さ 色）は、枠の線として使ってよい。
  if (prop === 'box-shadow' && !/^(?:none|(?:var\(--shadow-[a-z]+\)|inset 0 0 0 \d+px var\(--color-[a-z-]+\))(?:, ?(?!$)|$))+$/.test(value)) return `影を、じかに書いています（${value}）。--shadow-* を使います`;
  if (prop === 'z-index' && !/^(?:var\(--z-index-[a-z]+\)|-?[0-3]|auto)$/.test(value)) return `重なりの順を、じかに書いています（${value}）。部品の中の順（-3〜3）か、--z-index-* を使います`;
  if (/^(?:transition|animation)/.test(prop)) {
    if (TIME.test(bare)) return `動きの長さを、じかに書いています（${value}）。--transition-duration-* を使います（動きを減らす設定で、止まらなくなる）`;
    if (/cubic-bezier|steps|\bease\b|\bease-(?:in|out)/.test(bare)) return `動きの緩急を、じかに書いています（${value}）。--ease-settle を使います`;
  }
  if (/^(?:margin|padding|gap|row-gap|column-gap)/.test(prop) && ODD_PX.test(value)) return `余白が、2px きざみではありません（${value}）`;
  return null;
}

const usedVars = (text: string) => [...text.matchAll(/var\(\s*(--[\w-]+)\s*(,)?/g)].filter((m) => !m[2]).map((m) => String(m[1]));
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

/** className・cx()・buttonClass() の中に書いた、クラスの名前。 */
function classNames(text: string) {
  const found = new Map<string, { name: string; line: number }>();
  const add = (words: string, at: number) => {
    const line = lineAt(text, at);
    for (const name of words.split(/\s+/)) if (name) found.set(`${line} ${name}`, { name, line });
  };
  const addStrings = (code: string, at: number) => {
    // 比べる相手や、部品へ渡す文字（=== の右・ほかの名前の値）は、クラスの名前ではない。
    for (const s of code.matchAll(/(===?|!==?|\w+:)?\s*(["'`])((?:(?!\2)[\s\S])*)\2/g)) {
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
  const known = new Set([...declaredVars(strip(theme).blanked), ...declaredVars(strip(base).blanked), ...FROM_PARTS]);
  const breakpoints = readCss(strip(theme).blanked).declarations.filter((d) => d.prop.startsWith('--breakpoint-')).map((d) => d.value);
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
    const { blanked, excused } = strip(text);
    const say = (line: number, what: string) => {
      if (!excused.has(line)) problems.push(`${path}:${line}：${what}。`);
    };
    // その場の変数は、同じファイルか、組になる部品（a.module.css と a.tsx）が決めたもの。
    const partner = files.find((f) => f.path === path.replace(/\.module\.css$/, '.tsx'));
    const locals = new Set([...declaredVars(blanked), ...declaredVars(partner ? strip(partner.text).blanked : '')]);
    for (const name of new Set(usedVars(blanked))) {
      if (!known.has(name) && !locals.has(name)) say(lineAt(blanked, blanked.indexOf(name)), `規格に無い変数です（${name}）`);
    }

    if (path.endsWith('.css')) {
      const { declarations, rules } = readCss(blanked);
      for (const d of declarations) {
        const problem = declarationProblem(d);
        if (problem) say(d.line, problem);
      }
      for (const { prelude, line } of rules) {
        if (!prelude.startsWith('@media')) continue;
        for (const m of prelude.matchAll(/\d*\.?\d+(?:px|r?em)/g)) {
          if (!breakpoints.includes(m[0])) say(line, `幅の区切りが、規格のもの（${breakpoints.join('・')}）ではありません（${prelude}）`);
        }
      }
      continue;
    }

    for (const { name, line } of classNames(blanked)) {
      const problem = classProblem(name);
      if (problem) say(line, problem);
      else if (!exists(name)) say(line, `効かないクラスです（${name}）。規格に無い名前か、書き間違いです`);
    }
    for (const m of blanked.matchAll(/(["'`])[^"'`\n]*?#[0-9a-f]{3,8}\b[^"'`\n]*?\1/gi)) {
      if (/#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b/i.test(m[0])) say(lineAt(blanked, m.index), `色を、じかに書いています（${m[0]}）`);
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
    if (/===?\s*(["'])Enter\1/.test(blanked) && !/\bisComposing\(/.test(blanked)) {
      say(lineAt(blanked, blanked.search(/(["'])Enter\1/)), 'Enter を、日本語の変換の途中かを見ずに受けています。src/ui/keys.ts の isComposing を通します');
    }
  }
  return problems;
}
