import { addressOf, PAGE_KEYS, type PageKey, PAGES, readAddress } from '@eliterundb/domain';
import { createMemoryHistory } from '@tanstack/react-router';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { Fresh } from './fresh.ts';
import { backOf, type Here, samePlace, type Screens, Site } from './site.tsx';

const RECORD = '/records/0123456789ab';
const OTHER = '/records/ab0123456789';
/** 道に要る番号（要らない画面は、無し）。 */
const IDS: Partial<Record<PageKey, string[]>> = { record: ['0123456789ab'], routes: ['', '0123456789ab'], huntRoutes: ['', '7b1c2d3e4f50'], huntRouteEdit: ['7b1c2d3e4f50'], guide: ['', 'first-run'] };
const all = PAGE_KEYS.flatMap((page) => (IDS[page] ?? ['']).map((id) => ({ page, href: addressOf(page as 'record', { id: id || undefined } as { id: string }) })));

const pathOf = (page: PageKey) => PAGES[page].path;

const here = (href: string, from: string | null = null, depth = from === null ? 0 : 1): Here => ({ ...readAddress(href), key: href, depth, from });

test.each([
  ['/bag', '/characters', false],
  [RECORD, RECORD, true],
  [RECORD, OTHER, false],
  ['/bag?x=1', '/bag', true],
  // 番号が、無くてもよい画面は、別の物を選んでも、1つの画面。
  ['/guide', '/guide/first-run', true],
  ['/routes/0123456789ab', '/routes/ab0123456789', true],
  ['/hunt/routes/7b1c2d3e4f50', '/hunt/routes/7b1c2d3e4f50/edit', false],
  ['/nothing', '/nothing#a', true],
  ['/nothing', '/other', false],
])('同じ場所か：%s と %s', (a, b, is) => {
  expect(samePlace(here(a), here(b))).toBe(is);
  expect(samePlace(here(b), here(a))).toBe(is);
});

describe('「← 戻る」の先', () => {
  test.each([
    // 来た所が分からなければ、意味の上の親。
    [RECORD, null, { href: '/', name: null }],
    ['/hunt/calendar', null, { href: '/hunt', name: null }],
    ['/tsurumi/plan', null, { href: '/tsurumi', name: null }],
    ['/nothing', null, { href: '/', name: null }],
    ['/', null, null],
    // 来た所へ。名前は、ほかの領域から来たときだけ。
    [RECORD, '/', { href: '/', name: null }],
    [RECORD, OTHER, { href: OTHER, name: null }],
    ['/hunt/calendar', '/hunt/history', { href: '/hunt/history', name: null }],
    ['/tsurumi/plan', '/routes', { href: '/routes', name: null }],
    ['/characters', '/hunt/routes', { href: '/hunt/routes', name: '自分のルート' }],
    ['/bag', '/wishes/plan', { href: '/wishes/plan', name: '祈願の計画' }],
    ['/bag', '/nothing', { href: '/nothing', name: null }],
    ['/nothing', '/bag', { href: '/bag', name: null }],
  ])('%s（来た所：%s）', (href, from, to) => {
    expect(backOf(here(href, from))).toEqual(to);
  });

  test('戻った先から見て、サイトの外なら、来た所を使わない', () => {
    expect(backOf(here('/bag', '/hunt', 0))).toEqual({ href: '/', name: null });
  });
});

describe('ルーターの木', () => {
  let site: Site;
  beforeAll(() => {
    // ブラウザの無い所で作る（位置を覚える所が、ブラウザの物に触る）。
    vi.stubGlobal('window', { addEventListener: () => {}, scrollTo: () => {} });
    vi.stubGlobal('history', {});
    const nothing = () => null;
    const screens = Object.fromEntries(PAGE_KEYS.map((page) => [page, async () => nothing])) as unknown as Screens;
    const fresh = new Fresh({ mine: '', fetch: async () => new Response(''), memory: null, reload: () => {}, now: () => 0 });
    site = new Site({ screens, Frame: nothing, Waiting: nothing, Failed: nothing, fresh, history: createMemoryHistory() });
    vi.unstubAllGlobals();
  });

  test('画面の全部が、並んでいる', () => {
    expect(all.length).toBeGreaterThanOrEqual(PAGE_KEYS.length);
  });

  test.each(all)('$href は、住所の表と同じ画面', ({ page, href }) => {
    const at = readAddress(href);
    expect(at.page).toBe(page);
    const matches = site.router.matchRoutes(site.router.parseLocation({ ...createMemoryHistory({ initialEntries: [href] }).location }));
    expect(matches).toHaveLength(2); // 根と、画面。見つからなければ、根だけ
    expect(Object.values(matches[1]?.params ?? {}).filter(Boolean)).toEqual(at.id === null ? [] : [at.id]);
    // どの画面の道かは、番号の所を戻した形で比べる。
    const path = String(matches[1]?.routeId).replace(/\{-(\$\w+)\}/, '$1?');
    expect(PAGE_KEYS.filter((key) => pathOf(key) === path)).toEqual([page]);
  });
});
