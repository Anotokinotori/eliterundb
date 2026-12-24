// 読みやすさの下限を、規格の値が満たしているか（DK-0086）。値そのものは、ここに写さない。
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const css = readFileSync(fileURLToPath(new URL('./theme.css', import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const tokens = new Map([...css.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [String(m[1]), String(m[2]).trim()]));
const token = (name: string) => {
  const value = tokens.get(name);
  if (!value) throw new Error(`${name} がありません`);
  return value;
};

function brightness(name: string) {
  const hex = token(name).match(/^#([0-9a-f]{6})$/i)?.[1];
  if (!hex) throw new Error(`${name} は、#rrggbb で書きます（重なりの無い色）`);
  const [r = 0, g = 0, b = 0] = [0, 2, 4].map((at) => {
    const v = parseInt(hex.slice(at, at + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string) {
  const [light = 0, dark = 0] = [brightness(a), brightness(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

const GROUNDS = ['--color-paper', '--color-wash', '--color-sheet'];

test.each(['--color-ink', '--color-ink-soft', '--color-mute'])('文字（%s）は、どの明るい面の上でも 4.5:1 以上', (text) => {
  for (const ground of GROUNDS) expect(contrast(text, ground), ground).toBeGreaterThanOrEqual(4.5);
});
test.each(['--color-on-ink', '--color-on-ink-soft', '--color-on-ink-mute'])('インクの面の上の文字（%s）は、4.5:1 以上', (text) => {
  for (const ground of ['--color-ink', '--color-ink-soft']) expect(contrast(text, ground), ground).toBeGreaterThanOrEqual(4.5);
});
test('形が見えないと使えない線は、どの明るい面の上でも 3:1 以上', () => {
  for (const ground of GROUNDS) expect(contrast('--color-edge', ground), ground).toBeGreaterThanOrEqual(3);
});

const ELEMENTS = ['pyro', 'hydro', 'anemo', 'electro', 'dendro', 'cryo', 'geo'].map((name) => `--color-${name}`);
const TIERS = [...tokens.keys()].filter((name) => name.startsWith('--color-tier-'));
test.each([...ELEMENTS, ...TIERS, '--color-no-element'])('個性の色（%s）の上の字は、4.5:1 以上', (hue) => {
  expect(contrast('--color-ink', hue)).toBeGreaterThanOrEqual(4.5);
});
test('個性の色は、どれか1つだけが、明るく見えたり、沈んで見えたりしない', () => {
  expect(TIERS).toHaveLength(4);
  for (const group of [ELEMENTS, TIERS]) {
    const each = group.map((hue) => contrast('--color-ink', hue));
    expect(Math.max(...each) / Math.min(...each)).toBeLessThan(1.9);
    expect(new Set(group.map(token)).size).toBe(group.length);
  }
});

test('字は、どれも 12px 以上で、端末の字の大きさの設定に付いていく', () => {
  const sizes = [...tokens].filter(([name]) => /^--text-[a-z0-9-]+$/.test(name) && !name.endsWith('--line-height'));
  expect(sizes.length).toBeGreaterThan(5);
  for (const [name, value] of sizes) {
    expect(value, name).toMatch(/^[\d.]+rem$/);
    expect(parseFloat(value) * 16, name).toBeGreaterThanOrEqual(12);
  }
});

test('層の順は、入口のはじめの1行で決まり、部品に渡したクラスが、部品の見た目に勝つ', () => {
  const index = readFileSync(fileURLToPath(new URL('./index.css', import.meta.url)), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  expect(index.trimStart()).toMatch(/^@layer theme, base, components, utilities;/);
});

test('ふつうの部品の高さは、指で押せる 44px 以上', () => {
  for (const name of ['--spacing-control', '--spacing-control-l']) expect(parseFloat(token(name)), name).toBeGreaterThanOrEqual(44);
});
