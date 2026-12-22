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
    ["font-family: 'Arial';", '書体'],
    ['font: 700 12px var(--font-body);', 'font でまとめず'],
    ['font-size: 11px;', '字の大きさ'],
    ['font-weight: 500;', '字の太さ'],
    ['line-height: 1.2;', '行の高さ'],
    ['letter-spacing: 0.1em;', '字の間'],
    ['border-radius: 7px;', '角'],
    ['border-top-right-radius: 18px;', '角'],
    ['box-shadow: 0 2px 4px var(--color-tint);', '影'],
    ['z-index: 999;', '重なり'],
    ['transition: opacity 0.3s;', '動きの長さ'],
    ['animation-duration: 250ms;', '動きの長さ'],
    ['transition-timing-function: ease-in-out;', '緩急'],
    ['margin-top: 7px;', '2px きざみ'],
    ['gap: 4px 5px;', '2px きざみ'],
    ['color: var(--color-nothing);', '規格に無い変数'],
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
    'width: 137px;',
  ])('通す：%s', async (declaration) => {
    expect(await css(declaration)).toEqual([]);
  });

  test('幅の区切りは、規格の値だけ', async () => {
    expect(await check('src/a.css', '@media (width >= 45rem) { .a { top: 0; } }')).toEqual([]);
    expect(await check('src/a.css', '@media (max-width: 640px) { .a { top: 0; } }')).toHaveLength(1);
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
    ["(e) => e.key === 'Enter' && send()", '変換の途中'],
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
    "(e) => e.key === 'Enter' && !isComposing(e) && send()",
  ])('通す：%s', async (code) => {
    expect(await tsx(code)).toEqual([]);
  });

  test('借りた物は、決まった場所だけが、じかに読む', async () => {
    const dialog = "import { Dialog } from '@base-ui/react/dialog';";
    const icons = "import { X } from 'lucide-react';";
    expect(await check('src/ui/drawer.tsx', dialog + icons)).toEqual([]);
    expect(await check('src/home/page.tsx', dialog + icons)).toHaveLength(2);
    expect(await check('src/home/page.tsx', "import '@fontsource/rakkas/latin-400.css';")).toHaveLength(1);
  });
});
