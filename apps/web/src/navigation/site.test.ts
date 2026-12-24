import { addressOf, PAGE_KEYS, type PageKey, PAGES, readAddress } from '@eliterundb/domain';
import { createMemoryHistory } from '@tanstack/react-router';
import type { MouseEvent } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { bundleNames, Fresh } from './fresh.ts';
import { follow } from './link.tsx';
import { backOf, type Here, hereOf, placeOf, type Screens, Site, Unreached } from './site.tsx';

const RECORD = '/records/0123456789ab';
const OTHER = '/records/ab0123456789';
const ROUTE = '7b1c2d3e-4f50-4abc-8abc-0123456789ab';
/** 道に要る番号（要らない画面は、無し）。 */
const IDS: Partial<Record<PageKey, string[]>> = { record: ['0123456789ab'], routes: ['', ROUTE], huntRoutes: ['', '7b1c2d3e4f50'], huntRouteEdit: ['7b1c2d3e4f50'], guide: ['', 'first-run'] };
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
  [`/routes/${ROUTE}`, `/routes/${ROUTE.replace('7b', '8c')}`, true],
  ['/hunt/routes/7b1c2d3e4f50', '/hunt/routes/7b1c2d3e4f50/edit', false],
  ['/nothing', '/nothing#a', true],
  ['/nothing', '/other', false],
])('同じ場所か：%s と %s', (a, b, is) => {
  expect(placeOf(here(a)) === placeOf(here(b))).toBe(is);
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

/** ブラウザの無い所で、移る仕組みを動かす（描かない）。 */
function setUp(at = '/') {
  const nothing = () => null;
  const screens = Object.fromEntries(PAGE_KEYS.map((page) => [page, async () => nothing])) as unknown as Screens;
  const kept = new Map<string, string>();
  let reloads = 0;
  const HTML = '/assets/index-a.js';
  const memory = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) };
  const fresh = new Fresh({ mine: bundleNames(HTML), fetch: async () => new Response(HTML), memory, reload: () => reloads++, now: () => 0 });
  const site = new Site({ screens, Frame: nothing, Waiting: nothing, Failed: nothing, fresh, history: createMemoryHistory({ initialEntries: [at] }) });
  const { history } = site.router;
  const face = { focus: vi.fn() };
  /** 住所の画面が、出た。 */
  const show = () => site.arrive(hereOf(history.location), face as unknown as HTMLElement);
  show();
  return { site, history, face, show, kept, reloads: () => reloads, where: () => [history.location.href, history.location.state.__TSR_index, history.location.state.from ?? null] };
}
const scrollTo = vi.fn();
beforeEach(() => {
  const none = { addEventListener: () => {}, removeEventListener: () => {} };
  vi.stubGlobal('window', { ...none, scrollTo, scrollY: 0 });
  vi.stubGlobal('document', { ...none, querySelectorAll: () => [], activeElement: null });
  vi.stubGlobal('history', {});
  vi.stubGlobal('addEventListener', () => {});
  vi.stubGlobal('self', {}); // この2つは、ルーターが、作るときに見る
  scrollTo.mockClear();
});
afterEach(() => void vi.unstubAllGlobals());

describe('移る', () => {
  test('履歴に足し、来た所を覚える（鍵は、残さない）', () => {
    const { site, show, where } = setUp(`${RECORD}#k=secret`);
    site.go('/bag');
    expect(where()).toEqual(['/bag', 1, RECORD]);
    show();
    site.go('/wishes', { replace: true });
    expect(where()).toEqual(['/wishes', 1, RECORD]);
  });

  test('いまの所を、もう一度押したら、足さずに、頭へ', () => {
    const { site, where } = setUp('/bag');
    site.go('/bag');
    expect([where(), scrollTo.mock.calls]).toEqual([['/bag', 0, null], [[0, 0]]]);
  });

  test('画面に出る前に、別へ移ったら、見ていない所は、履歴に残さない', () => {
    const { site, history, show, where } = setUp('/hunt/history');
    for (const to of ['/bag', '/wishes', '/characters']) site.go(to);
    expect(where()).toEqual(['/characters', 1, '/hunt/history']);
    show();
    site.go('/bag');
    expect(where()).toEqual(['/bag', 2, '/characters']);
    history.back();
    history.back();
    expect(where()).toEqual(['/hunt/history', 0, null]);
  });

  test('画面に出る前に、もとの所を押したら、やめて戻る', () => {
    const { site, show, where } = setUp('/hunt/history');
    site.go('/bag');
    site.go('/hunt/history');
    expect(where()).toEqual(['/hunt/history', 0, null]);
    show();
    site.go('/bag');
    expect(where()).toEqual(['/bag', 1, '/hunt/history']);
  });

  test('戻る途中・見ている所を置き換えた途中で移っても、それは残る', () => {
    const { site, history, show, where } = setUp('/bag');
    site.go('/characters');
    show();
    history.back();
    site.go('/wishes');
    expect(where()).toEqual(['/wishes', 1, '/bag']);
    show();
    site.go('/guide', { replace: true });
    site.go('/terms');
    expect(where()).toEqual(['/terms', 2, '/guide']);
  });

  test('別の場所に来たら、面に焦点を置き、頭から。選んだ物だけが替わったら、そのまま', () => {
    const { site, face, show } = setUp('/guide');
    expect(face.focus).not.toHaveBeenCalled();
    site.go('/guide/first-run');
    expect([show(), face.focus.mock.calls.length, scrollTo.mock.calls.length]).toEqual([false, 0, 0]);
    site.go('/bag');
    expect([show(), face.focus.mock.calls.length, scrollTo.mock.calls]).toEqual([true, 1, [[0, 0]]]);
  });
});

describe('「← 戻る」を押す', () => {
  test('移ってきていれば、1つ前へ。続けて押しても、画面が替わるまでは、1つだけ', () => {
    const { site, show, where } = setUp();
    for (const to of ['/bag', '/characters', '/wishes']) {
      site.go(to);
      show();
    }
    for (let i = 0; i < 3; i++) site.back('/');
    expect(where()).toEqual(['/characters', 2, '/bag']);
  });

  test('直接開いたなら、サイトの外へ出ずに、親に置き換える', () => {
    const { site, history, where } = setUp(RECORD);
    const back = vi.spyOn(history, 'back');
    site.back('/');
    expect([where(), back.mock.calls.length]).toEqual([['/', 0, null], 0]);
  });
});

describe('リンクの押し方', () => {
  const press = (how: object = {}) => {
    const event = { button: 0, defaultPrevented: false, preventDefault: vi.fn(), currentTarget: 'a', ...how };
    const site = { go: vi.fn(), back: vi.fn(), spots: { press: vi.fn() } };
    return { event: event as unknown as MouseEvent<HTMLAnchorElement> & typeof event, site, on: site as unknown as Site };
  };

  test('ふつうに押したら、画面の中で移り、押したリンクを覚える', () => {
    const { event, site, on } = press();
    follow(event, on, { to: '/bag', replace: true });
    expect([event.preventDefault.mock.calls.length, site.go.mock.calls, site.spots.press.mock.calls]).toEqual([1, [['/bag', { replace: true }]], [['a']]]);
    follow(event, on, { to: '/bag', go: (given) => given.back('/') });
    expect([site.go.mock.calls.length, site.back.mock.calls]).toEqual([1, [['/']]]);
  });

  test.each([{ button: 1 }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { defaultPrevented: true }])('%o は、ブラウザ（か、先に受けた物）に任せる', (how) => {
    const { event, site, on } = press(how);
    follow(event, on, { to: '/bag' });
    expect([event.preventDefault.mock.calls.length, site.go.mock.calls.length]).toEqual([0, 0]);
  });
});

test('束が届かないとき：1度だけ読み込み直し、それでも届かなければ、訳を渡す。覚えに、鍵を残さない', async () => {
  vi.useFakeTimers();
  const { site, kept, reloads } = setUp(`${RECORD}#k=secret`);
  const lost = () => Promise.reject(new TypeError('届かない'));
  for (let i = 0; i < 2; i++) {
    const result = site.part(lost).catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    expect(await result).toBeInstanceOf(Unreached);
  }
  expect([reloads(), [...kept.values()].join().includes('secret')]).toEqual([1, false]);
  vi.useRealTimers();
});

describe('ルーターの木', () => {
  test('画面の全部が、並んでいる', () => {
    expect(all.length).toBeGreaterThanOrEqual(PAGE_KEYS.length);
  });

  test.each(all)('$href は、住所の表と同じ画面', ({ page, href }) => {
    const { site } = setUp();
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
