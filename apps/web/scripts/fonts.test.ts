import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { fontFile, fonts, PRELOAD, slimFontCss } from './fonts.ts';

const require = createRequire(import.meta.url);
const ENTRY = readFileSync(fileURLToPath(new URL('../src/design/fonts.ts', import.meta.url)), 'utf8');
const imports = [...ENTRY.matchAll(/^import '([^']+)';/gm)].map((m) => String(m[1]));

const face = (file: string) => `@font-face {
  font-family: 'A';
  src: url(./files/${file}.woff2) format('woff2'), url(./files/${file}.woff) format('woff');
  unicode-range: U+0000-00FF;
}`;

test('要る文字の組と、新しい形（woff2）だけを残す', () => {
  const css = slimFontCss(['zen-kaku-gothic-new-latin-400-normal', 'zen-kaku-gothic-new-cyrillic-400-normal', 'zen-kaku-gothic-new-12-400-normal'].map(face).join('\n'));
  expect(css).toContain('new-latin-400');
  expect(css).toContain('new-12-400');
  expect(css).not.toContain('cyrillic');
  expect(css).not.toMatch(/\.woff\b/);
  expect(css.match(/unicode-range/g)).toHaveLength(2);
});

test('英数だけを配る書体は、漢字と仮名の組を残さない', () => {
  const css = slimFontCss(['noto-sans-jp-latin-700-normal', 'noto-sans-jp-latin-ext-700-normal', 'noto-sans-jp-12-700-normal'].map(face).join('\n'));
  expect(css.match(/@font-face/g)).toHaveLength(1);
  expect(css).toContain('jp-latin-700');
});

test('読めない名前と、宣言の無い CSS で止める', () => {
  expect(() => slimFontCss(face('something-else'))).toThrow('読めません');
  expect(() => slimFontCss('.a { color: red }')).toThrow('見つかりません');
});

test('入れている書体の全部で、宣言が残り、名前が読める', () => {
  expect(imports.length).toBeGreaterThan(5);
  const raw = imports.map((path) => readFileSync(require.resolve(path), 'utf8'));
  const kept = raw.map(slimFontCss);
  for (const css of kept) expect(css).toContain('@font-face');
  const files = kept.flatMap((css) => [...css.matchAll(/files\/([^)]+\.woff2)/g)].map((m) => String(m[1])));
  for (const file of files) expect(fontFile(file)).not.toBeNull();
  // 日本語の書体の、番号の付いた組（漢字と仮名）は、1つも落とさない。落ちた組の字は、代わりの書体で出るので、見た目では気づきにくい。
  const japanese = (css: string) => [...css.matchAll(/zen-kaku-gothic-new-\d+-\d+-normal\.woff2/g)].length;
  expect(kept.map(japanese)).toEqual(raw.map(japanese));
  expect(kept.filter((css) => japanese(css) > 100)).toHaveLength(3);
  // 先に読む書体は、配る物の中にある。
  for (const name of PRELOAD) expect(files).toContain(`${name}.woff2`);
});

test('先に読む書体が、組み立てたものに無ければ止める', () => {
  const hook = fonts().transformIndexHtml;
  if (!hook || typeof hook === 'function') throw new Error('形が違う');
  const run = (names: string[]) => (hook.handler as (html: string, ctx: unknown) => unknown)('', { bundle: Object.fromEntries(names.map((n) => [n, {}])) });
  const all = PRELOAD.map((name) => `assets/${name}-AbC123.woff2`);
  expect(run(all)).toMatchObject(all.map((file) => ({ tag: 'link', attrs: { rel: 'preload', href: `/${file}`, as: 'font', crossorigin: '' } })));
  expect(() => run(all.slice(1))).toThrow('先に読む書体');
});
