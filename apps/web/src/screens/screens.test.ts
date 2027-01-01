import { onceMarkSchema, PAGE_KEYS, type PageKey, PAGES, SHEETS } from '@eliterundb/domain';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { FIRSTS } from './firsts.ts';
import { PAGE_FEATURES } from './features.ts';
import { place, SCREENS, SHEET_PARTS, SHELLS } from './screens.ts';

test('住所の表にある入れ物には、どれも中身があり、表に無い中身は、無い', () => {
  expect(Object.keys(SHEET_PARTS).sort()).toEqual(Object.keys(SHEETS).sort());
});

test('管理の画面は、どれも、中身を <Desk> で包む（人が替わったとき・ページから出たときに、前の答えを残さない）', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const files = [...read('screens.ts').matchAll(/^ {2}(\w+): .*'\.\/(admin\/[\w-]+\.tsx)'/gm)];
  expect(files.map(([, page]) => page)).toEqual(PAGE_KEYS.filter((page) => PAGES[page].frame === 'admin' && SCREENS[page] !== place));
  for (const [, page, file = ''] of files) expect(read(file), page).toMatch(/=> \(\n {2}<Desk>/);
});

test('外側の束：表に無い名前は、無い。外側のある画面を1つでも作ったら、外側もある。同じ外側の画面は、機能も同じ', () => {
  const inside = (shell: string) => PAGE_KEYS.filter((page) => PAGES[page].shell === shell);
  const all = new Set(PAGE_KEYS.flatMap((page) => PAGES[page].shell ?? []));
  for (const name of Object.keys(SHELLS)) expect(all).toContain(name);
  for (const name of all) {
    expect(Object.hasOwn(SHELLS, name), name).toBe(inside(name).some((page) => SCREENS[page] !== place));
    expect(new Set(inside(name).map((page) => PAGE_FEATURES[page]?.feature)).size, name).toBe(1);
  }
});

/** パンくずの出る画面か（frame.tsx の Subheader）。 */
const hasCrumbs = (page: PageKey) => {
  const { frame, bare } = PAGES[page];
  return (frame === 'public' || frame === 'hunt') && !bare;
};

test('初回発見の印：もう作った画面だけ。印の名前は、正しく、重ならない。文は短く、パンくずの出る画面だけ', () => {
  const rows = Object.entries(FIRSTS);
  for (const [key, { mark, says }] of rows) {
    expect(onceMarkSchema.safeParse(mark).success, mark).toBe(true);
    if (key !== 'login') expect(SCREENS[key as PageKey], `${key} は、まだ無い画面`).not.toBe(place);
    if (says === undefined) continue;
    expect(says.length, says).toBeLessThanOrEqual(32);
    expect(key !== 'login' && hasCrumbs(key as PageKey), `${key} には、吹き出しを出す所が無い`).toBe(true);
  }
  expect(new Set(rows.map(([, { mark }]) => mark)).size).toBe(rows.length);
  expect((['home', 'about', 'enter', 'adminOps', 'bag', 'hunt'] as const).filter(hasCrumbs)).toEqual(['bag', 'hunt']);
});
