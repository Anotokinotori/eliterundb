import { onceMarkSchema, type PageKey, PAGES, SHEETS } from '@eliterundb/domain';
import { expect, test } from 'vitest';
import { FIRSTS } from './firsts.ts';
import { place, SCREENS, SHEET_PARTS } from './screens.ts';

test('住所の表にある入れ物には、どれも中身があり、表に無い中身は、無い', () => {
  expect(Object.keys(SHEET_PARTS).sort()).toEqual(Object.keys(SHEETS).sort());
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
