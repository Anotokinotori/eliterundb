import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { designProblems, type SourceFile } from './design-rules.ts';

const WEB = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string) => readFileSync(join(WEB, path), 'utf8');
const THEME = read('src/design/theme.css');
const BASE = read('src/design/base.css');

function filesIn(dir: string): SourceFile[] {
  return readdirSync(join(WEB, dir), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && /\.(?:css|tsx?)$/.test(f.name) && !/\.test\.tsx?$/.test(f.name))
    .map((f) => relative(WEB, join(f.parentPath, f.name)).replaceAll('\\', '/'))
    // 規格そのものと、代わりの書体の宣言は、値を書く所。
    .filter((path) => !['src/design/theme.css', 'src/design/faces.css'].includes(path))
    .map((path) => ({ path, text: read(path) }));
}

const check = (path: string, text: string) => designProblems([{ path, text }], THEME, BASE);

test('画面と見本の全部が、規格の値だけを使っている', async () => {
  const files = [...filesIn('src'), ...filesIn('sample')];
  expect(files.length).toBeGreaterThan(20);
  expect(await designProblems(files, THEME, BASE)).toEqual([]);
});

describe('CSS', () => {
  const css = (declaration: string) => check('src/a.module.css', `@layer components {\n  .a {\n    ${declaration}\n  }\n}\n`);
  test.each([
    ['color: #123456;', '色'],
    ['background: linear-gradient(rgb(0 0 0), var(--color-ink));', '色'],
    ['border: 1px solid black;', '色'],
    ['color: tomato;', '色'],
    ['color: var(--color-ink, #fff);', '色'],
    ["font-family: 'Arial';", '書体'],
    ['font: 700 12px var(--font-body);', 'font でまとめず'],
    ['font-size: 11px;', '字の大きさ'],
    ['font-weight: 500;', '字の太さ'],
    ['line-height: 1.2;', '行の高さ'],
    ['letter-spacing: 0.1em;', '字の間'],
    ['border-radius: 7px;', '角'],
    ['border-top-right-radius: 18px;', '角'],
    ['box-shadow: 0 2px 4px var(--color-tint);', '影'],
    ['text-shadow: 0 1px 2px var(--color-ink);', '影'],
    ['filter: drop-shadow(0 2px 4px var(--color-ink));', '影'],
    ['z-index: 999;', '重なり'],
    ['transition: opacity 0.3s;', '動きの長さ'],
    ['animation-duration: 250ms;', '動きの長さ'],
    ['transition-timing-function: ease-in-out;', '緩急'],
    ['transition: opacity var(--transition-duration-move) linear;', '緩急'],
    ['margin-top: 7px;', '2px きざみ'],
    ['gap: 4px 5px;', '2px きざみ'],
    ['padding: 0.3rem;', '2px きざみ'],
    ['color: var(--color-nothing);', '規格に無い変数'],
    ['color: var(--color-nothing, var(--color-ink));', '規格に無い変数'],
    ['@apply p-2;', '@apply'],
  ])('止める：%s', async (declaration, what) => {
    const problems = await css(declaration);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('src/a.module.css:3：');
    expect(problems[0]).toContain(what);
  });
  test.each([
    'color: var(--color-mute);',
    'background-color: color-mix(in srgb, currentcolor 8%, transparent);',
    'border-radius: var(--radius-in) 0 0 50%;',
    'box-shadow: var(--shadow-rest), inset 0 0 0 1px var(--color-ink);',
    'z-index: -1;',
    'transition: opacity var(--transition-duration-move) var(--ease-settle);',
    'padding: 4px max(12px, env(safe-area-inset-bottom));',
    'max-height: var(--available-height);',
    '--mine: 3; order: var(--mine);',
    'order: var(--given, 1);',
    'padding: 0.375rem;',
    'background-color: CanvasText;',
    'background: linear-gradient(var(--color-ink), transparent);',
    'grid-area: gold;',
    'width: 137px;',
  ])('通す：%s', async (declaration) => {
    expect(await css(declaration)).toEqual([]);
  });

  test('幅の区切りは、規格の値だけ', async () => {
    expect(await check('src/a.css', '@media (width >= 45rem) { .a { top: 0; } }')).toEqual([]);
    expect(await check('src/a.css', '@media (max-width: 640px) { .a { top: 0; } }')).toHaveLength(1);
  });

  test('// は、CSS の注釈ではない', async () => {
    expect(await check('src/a.css', '.a { background: url(//example.com/a.png); color: #123456; }')).toHaveLength(1);
  });

  test('訳を書いた行だけを通す', async () => {
    expect(await css('/* 規格外：絵の色に合わせる */\n    color: #123456;')).toEqual([]);
    expect(await css('color: #123456; /* 規格外：絵の色に合わせる */')).toEqual([]);
    expect(await css('/* 規格外： */\n    color: #123456;')).toHaveLength(1);
    expect(await css('/* 規格外：上だけ */\n    color: #123456;\n    border-color: #123456;')).toHaveLength(1);
  });
});

describe('画面', () => {
  const tsx = (code: string) => check('src/a.tsx', `export const a = ${code};\n`);
  test.each([
    ['<p className="text-smal" />', '効かないクラス'],
    ['<p className="text-gray-500" />', '効かないクラス'],
    ['<p className={cx("p-2", on && "sm:p-4")} />', '効かないクラス'],
    ['<p className={`p-2 ${on ? "" : "nothing"} mt-2`} />', '効かないクラス'],
    ['<p className="w-[318px]" />', '値をじかに'],
    ['<p className="bg-[#123]" />', '値をじかに'],
    ['<p className="min-[500px]:p-2" />', '幅の区切り'],
    ['<p className="z-50" />', '重なり'],
    ['<p className="duration-300" />', '動きの長さ'],
    ['<p className="leading-7" />', '行の高さ'],
    ['<p className="mt-1.25" />', '2px きざみ'],
    ['<p style={{ color: tone }} />', 'style に'],
    ["'#0f0f0f'", '色'],
    ["'rgb(1 2 3)'", '色'],
    ['<path fill="red" />', '色'],
    ['<p className="text-(--color-nothing)" />', '規格に無い変数'],
    ["(e) => e.key === 'Enter' && send()", '変換の途中'],
    ["(e) => 'Enter' === e.key && send()", '変換の途中'],
    ["(e) => ['Enter', ' '].includes(e.key) && send()", '変換の途中'],
    ...['Escape', 'Tab', 'ArrowDown', 'F6', 'Backspace', 'Delete', 'Home', 'End', 'PageUp', 'PageDown'].map((name) => [`(e) => e.key === '${name}' && move()`, '変換の途中']),
    ["(e) => e.key.startsWith('Arrow') && move()", '変換の途中'],
    ["(e) => { switch (e.key) { case 'Enter': send(); } }", '変換の途中'],
    ['(e) => e.keyCode === 13 && send()', '古い番号'],
    ['(e) => e.which === 13 && send()', '古い番号'],
    ["({ key }) => key === 'Enter' && send()", '変換の途中'],
    ["(e) => { for (const k of KEYS) { if (e.code === 'NumpadEnter') send(k); } }", '変換の途中'],
    ["async (e) => { for await (const k of keys({ a: 1 })) { if (e.key === 'Enter') send(k); } }", '変換の途中'],
    // 同じファイル・同じ部品の、ほかの受け手が見ていても、だめ。
    ["{ a: (e) => e.key === 'Enter' && !isComposing(e) && send(), b: (e) => e.key === 'Enter' && send() }", '変換の途中'],
    ["() => { const a = (e) => { if (isComposing(e)) return; }; const b = (e) => { if (on) { if (e.key === 'Enter') send(); } }; return [a, b]; }", '変換の途中'],
    ["({ a(e: Key): void { if (isComposing(e)) return; }, b(e: Key): void { if (e.key === 'Enter') send(); } })", '変換の途中'],
    ["function B(): void { const a = (e) => !isComposing(e) && send(); el.on((e: Key): void => { if (e.key === 'Enter') a(e); }); }", '変換の途中'],
  ])('止める：%s', async (code, what) => {
    const problems = await tsx(code);
    expect(problems.filter((p) => p.includes(what))).toHaveLength(1);
  });
  test.each([
    '<p className="wrap-page on-ink md:grid-cols-2 aria-[current=true]:outline-ink p-1.5 rounded-plate" />',
    '<p className="grid-cols-[1fr_auto] z-1 text-(--color-ink)" />',
    '<p className={cx("p-2", tone === "nothing" && "mt-2")} />',
    '<a className={buttonClass({ tone: "quiet", className: "mt-2" })} />',
    "<p style={{ aspectRatio: ratio }} title='#1' />",
    "document.querySelector('#root')",
    '<li className="group peer/row group-hover:p-2"><a href="#abc" /></li>',
    "<p className={cx(styles['foo-bar'], 'p-2')} />",
    '<path fill="none" stroke="currentColor" />',
    "(e) => e.key === 'Enter' && !isComposing(e) && send()",
    "(e) => { if (isComposing(e)) return; switch (e.key) { case 'Enter': send(); } }",
    "(e) => { const next = (x) => x + 1; if (e.key === 'Enter' && !isComposing(e)) send(next); }",
    "function a(e: Key): void { if (on) { if (e.key === 'Enter' && !isComposing(e)) send(); } }",
    "(e) => { if (isComposing(e)) return; if (e.key === 'F6') move(); else if (e.key === 'Escape') close(); }",
    '<button aria-keyshortcuts="Enter" />',
    // 変換の途中かを見る所と、受ける所の間に、関数でない { } がはさまる。
    "(e) => { if (isComposing(e)) return; for (let i = 0; i < 2; i++) { if (e.key === 'Enter') send(i); } }",
    "(e) => { if (isComposing(e)) return; if (has({ a: 1 })) { if (e.key === 'Enter') send(); } }",
    "(e) => { if (isComposing(e)) return; for await (const k of keys()) { if (e.key === 'Enter') send(k); } }",
    // キーを受けない所（説明の表・型・部品へ渡す名前）。
    "[{ key: 'Enter', does: '送る' }]",
    "null as 'Enter' | 'Escape' | null",
    "() => rows.map((row) => <Key key={row.id} name={'Enter'} />)",
  ])('通す：%s', async (code) => {
    expect(await tsx(code)).toEqual([]);
  });

  test('借りた物は、決まった場所だけが、じかに読む', async () => {
    const dialog = "import { Dialog } from '@base-ui/react/dialog';";
    const icons = "import { X } from 'lucide-react';";
    expect(await check('src/ui/drawer.tsx', dialog + icons)).toEqual([]);
    expect(await check('src/home/page.tsx', dialog + icons)).toHaveLength(2);
    expect(await check('src/home/page.tsx', "import '@fontsource/rakkas/latin-400.css';")).toHaveLength(1);
    const router = "import { Link } from '@tanstack/react-router';";
    expect(await check('src/navigation/link.tsx', router)).toEqual([]);
    expect(await check('src/screens/home.tsx', router)).toHaveLength(1);
  });

  test('サイトの中へのリンクは、Link で書く', async () => {
    for (const a of ['<a href="/bag">x</a>', "<a className={styles.x} href={'/bag'}>x</a>", '<a\n  href={addressOf("bag")}\n>x</a>', '<a href={`/record/${id}`}>x</a>', '<a onClick={() => go()} href="/bag">x</a>', '<a title="a > b" href="/bag">x</a>', '<a {...rest} href={to}>x</a>', "<a href={far ? 'https://example.com/' : '/bag'}>x</a>"]) expect(await check('src/screens/home.tsx', a), a).toHaveLength(1);
    for (const a of ['<a href="#main">x</a>', '<a href="https://discord.com/">x</a>', '<a href="//example.com/">x</a>', '<Link to="/bag">x</Link>', '<Link to={to} href="/bag">x</Link>', '<a id="top">x</a><Row href="/bag" />', "<a href={'mailto:a@example.com'}>x</a>", '{/* 規格外：訳 */}\n<a href="/">x</a>']) expect(await check('src/screens/home.tsx', a), a).toEqual([]);
    expect(await check('src/navigation/link.tsx', '<a {...rest} href={to}>x</a>')).toEqual([]);
  });

  test('住所は、じかに替えない', async () => {
    for (const code of ["location.href = '/bag';", "window.location = '/bag';", 'location.assign(url);', "location.replace('/bag');", "location.search = '';", "history.pushState(null, '', '/bag');", 'window.history.replaceState(null, "", to);', 'history.back();']) {
      expect(await check('src/screens/home.tsx', code), code).toHaveLength(1);
      expect(await check('src/navigation/site.tsx', code), code).toEqual([]);
      expect(await check('src/app/login.ts', `// 規格外：訳\n${code}`), code).toEqual([]);
    }
    for (const code of ["if (location.href === '/bag') run();", 'const location = useHere();', 'location.reload();', 'const { href } = location;', 'site.history.back();', 'const at = history.state;']) expect(await check('src/screens/home.tsx', code), code).toEqual([]);
  });

  test('大きさは、watchSize で見張る', async () => {
    for (const code of ['const size = new ResizeObserver(fit);', 'new window.ResizeObserver(fit).observe(el);']) {
      expect(await check('src/screens/home.tsx', code), code).toHaveLength(1);
      expect(await check('src/ui/size.ts', code), code).toEqual([]);
      expect(await check('src/screens/home.tsx', `// 規格外：訳\n${code}`), code).toEqual([]);
    }
    expect(await check('src/screens/home.tsx', 'const stop = watchSize([el], fit); // ResizeObserver')).toEqual([]);
  });

  test('部品は、決まった向きにだけ読む。型だけなら、読んでよい', async () => {
    const game = "import { Plate } from '../game/plate.tsx';";
    const store = "import { openStore } from '../store/open.ts';";
    expect(await check('src/ui/chip.tsx', game + store)).toHaveLength(2);
    expect(await check('src/game/plate.tsx', store)).toHaveLength(1);
    expect(await check('src/ui/chip.tsx', "const late = () => import('../game/plate.tsx');\nconst next = import(\n  `../sync/maps.ts`\n);")).toHaveLength(2);
    expect(await check('src/ui/chip.tsx', "import '../store/x.ts';\nimport './chip.module.css';")).toHaveLength(1);
    // 道の書き方・読み方が違っても、見つける。
    for (const what of ['./../store/open.ts', '../../src/store/open.ts', '/src/store/open.ts', '../store']) expect(await check('src/ui/chip.tsx', `import { openStore } from '${what}';`), what).toHaveLength(1);
    for (const read of ["new URL('../sync/worker.ts', import.meta.url)", "import.meta.glob('../store/*.ts')", "import.meta.glob<string>(['../api/*.ts'])"]) expect(await check('src/ui/chip.tsx', `const late = ${read};`), read).toHaveLength(1);
    expect(await check('src/ui/chip.tsx', `export type Way = 'in' | 'out'\n${store}`)).toHaveLength(1);
    expect(await check('src/ui/chip.tsx', `export type Way = string\n${store}`)).toHaveLength(1);
    expect(await check('src/ui/chip.tsx', "import { api } from 'store/x';\nimport { Chip } from './../ui/chip.tsx';\nconst at = new URL('/api/session', location.origin);")).toEqual([]);
    expect(await check('src/game/plate.tsx', "import type { PicturesShown } from '../sync/pictures.ts';import { Chip } from '../ui/chip.tsx';")).toEqual([]);
    expect(await check('src/ui/chip.tsx', "export type { Tone } from '../game/tone.ts';\nconst late = () => import('./picker.tsx');")).toEqual([]);
    expect(await check('src/home/page.tsx', game + store)).toEqual([]);
    expect(await check('src/ui/chip.tsx', "import { Frame } from '../frame/frame.tsx';")).toHaveLength(1);
    expect(await check('src/navigation/link.tsx', "import { useStatus } from '../app/context.tsx';")).toHaveLength(1);
    expect(await check('src/frame/header.tsx', "import { Link } from '../navigation/link.tsx';")).toEqual([]);
  });
});
