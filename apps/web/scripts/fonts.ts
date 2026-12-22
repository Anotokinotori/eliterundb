// 配る書体の絞り込みと、先に読む書体（DK-0087）。vite.config.ts が使う。
//
// Fontsource の CSS は、古い形（woff）と、使わない文字の組（キリル文字など）も指す。そのまま組み立てると、
// ファイルの数が倍になり、使わない物まで配る束に入る。ここで、要る宣言だけを残す。
import type { Plugin } from 'vite';

/** 残す文字の組。日本語の書体は、数字の組（よく使う順に分かれた漢字と仮名）も残す。 */
const LATIN = ['latin', 'latin-ext'];
/** 日本語の書体のうち、英数だけを配るもの（公開記録の順位とタイム）。 */
const LATIN_ONLY = ['noto-sans-jp'];
/** 画面の入口の HTML で、先に読む書体：どの画面でも、はじめから出る英数。 */
export const PRELOAD = ['bebas-neue-latin-400-normal', 'space-grotesk-latin-wght-normal'];

/** 道や名前の、最後の1段。 */
const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

/** 書体のファイルの名前から、書体と、文字の組を読む。読めなければ null。 */
export function fontFile(name: string) {
  const m = name.match(
    /^([a-z][a-z-]*?)-(latin-ext|latin|cyrillic-ext|cyrillic|greek-ext|greek|vietnamese|arabic|\d+)-(?:\d{3}|wght)-normal\.woff2$/,
  );
  return m ? { family: String(m[1]), subset: String(m[2]) } : null;
}

/** Fontsource の CSS から、配る宣言だけを残す。 */
export function slimFontCss(css: string) {
  const faces = css.match(/@font-face\s*{[^}]*}/g) ?? [];
  if (!faces.length) throw new Error('書体の宣言（@font-face）が見つかりません。');
  const kept: string[] = [];
  for (const face of faces) {
    const file = baseName(face.match(/url\(([^)]*\.woff2)\)/)?.[1] ?? '');
    const font = fontFile(file);
    if (!font) throw new Error(`書体のファイルの名前が読めません：${file || face.slice(0, 80)}`);
    const wanted = LATIN_ONLY.includes(font.family) ? font.subset === 'latin' : /^\d+$/.test(font.subset) || LATIN.includes(font.subset);
    if (wanted) kept.push(face.replace(/,\s*url\([^)]*\.woff\)\s*format\('woff'\)/, ''));
  }
  return kept.join('\n');
}

/** Vite に差し込む部品。書体の CSS を絞り、組み立てた HTML に、先に読む印を足す。 */
export function fonts(): Plugin {
  return {
    name: 'erd-fonts',
    enforce: 'pre',
    transform(code, id) {
      if (!/[\\/]@fontsource(?:-variable)?[\\/][^?]+\.css(?:\?|$)/.test(id)) return null;
      return { code: slimFontCss(code), map: null };
    },
    transformIndexHtml: {
      order: 'post',
      handler(_html, { bundle }) {
        if (!bundle) return []; // 手元のサーバー
        return PRELOAD.map((name) => {
          const file = Object.keys(bundle).find((f) => baseName(f).startsWith(`${name}-`));
          if (!file) throw new Error(`先に読む書体（${name}）が、組み立てたものにありません。`);
          return { tag: 'link', injectTo: 'head' as const, attrs: { rel: 'preload', href: `/${file}`, as: 'font', type: 'font/woff2', crossorigin: '' } };
        });
      },
    },
  };
}
