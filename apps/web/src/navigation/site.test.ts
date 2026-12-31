import { addressOf, changeSheets, PAGE_KEYS, type PageKey, PAGES, readAddress, SHEETS, type SheetTo } from '@eliterundb/domain';
import { createBrowserHistory, createMemoryHistory, type RouterHistory } from '@tanstack/react-router';
import type { MouseEvent } from 'react';
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest';
import * as layers from '../ui/layers.tsx';
import { bundleNames, Fresh } from './fresh.ts';
import { leaving } from './leaving.ts';
import { follow } from './link.tsx';
import { backOf, type Here, hereOf, lossOf, type Screens, type SheetParts, type Shells, Site, Unreached } from './site.tsx';

const RECORD = '/records/0123456789ab';
const OTHER = '/records/ab0123456789';
const ROUTE = '7b1c2d3e-4f50-4abc-8abc-0123456789ab';
/** 道に要る番号（要らない画面は、無し）。 */
const IDS: Partial<Record<PageKey, string[]>> = { record: ['0123456789ab'], routes: ['', ROUTE], huntRoutes: ['', '7b1c2d3e4f50'], huntRouteEdit: ['7b1c2d3e4f50'], guide: ['', 'first-run'] };
const all = PAGE_KEYS.flatMap((page) => (IDS[page] ?? ['']).map((id) => ({ page, href: addressOf(page as 'record', { id: id || undefined } as { id: string }) })));

const pathOf = (page: PageKey) => PAGES[page].path;

const here = (href: string, from: string | null = null, depth = from === null ? 0 : 1): Here => ({ ...readAddress(href), key: href, depth, from, over: [] });
const NO_NAMES = new Map<string, string>();
/** 外側の束が、全部ある。 */
const SHELLS: Shells = Object.fromEntries(PAGE_KEYS.flatMap((page) => (PAGES[page].shell === undefined ? [] : [[PAGES[page].shell, async () => () => null]])));

test.each([
  ['/bag', '/characters', false],
  [RECORD, RECORD, true],
  [RECORD, OTHER, false],
  ['/bag?x=1', '/bag', true],
  // 番号が、無くてもよい画面は、別の物を選んでも、1つの画面。
  ['/guide', '/guide/first-run', true],
  [`/routes/${ROUTE}`, `/routes/${ROUTE.replace('7b', '8c')}`, true],
  // 外側（地図と板）が同じ画面どうしも。
  ['/hunt/routes/7b1c2d3e4f50', '/hunt/routes/7b1c2d3e4f50/edit', true],
  ['/tsurumi/current', '/tsurumi/plan', true],
  ['/hunt/routes', '/routes', false],
  ['/nothing', '/nothing#a', true],
  ['/nothing', '/other', false],
])('同じ場所か：%s と %s', (a, b, is) => {
  const { site } = setUp('/', undefined, {}, undefined, SHELLS);
  expect(site.placeOf(here(a)) === site.placeOf(here(b))).toBe(is);
});

test.each<[string, Shells, (page: PageKey) => boolean, boolean]>([
  ['どちらも、外側の中に出る', SHELLS, () => true, false],
  ['外側の束が、まだ無い', {}, () => true, true],
  ['移る先が、まだ作られていない', SHELLS, (page) => page !== 'huntRouteEdit', true],
  ['もとの画面が、まだ作られていない', SHELLS, (page) => page !== 'huntRoutes', true],
])('外側が同じ画面のあいだ（%s）：別の場所なら、焦点は、中身の面へ。戻れば、どちらでも、押したリンクへ', (_, shells, made, isMoved) => {
  const [list, edit] = ['/hunt/routes/7b1c2d3e4f50', '/hunt/routes/7b1c2d3e4f50/edit'];
  const { site, history, face, show } = setUp(list, undefined, {}, undefined, shells, made);
  const restore = vi.spyOn(site.spots, 'restore');
  site.go(edit);
  expect([show(), face.focus.mock.calls.length]).toEqual([isMoved, isMoved ? 1 : 0]);
  history.back();
  expect([show(), face.focus.mock.calls.length, restore.mock.calls.at(-1)?.[1]]).toEqual([isMoved, isMoved ? 2 : 0, true]);
  // まだ作られていない画面は、外側の中に入れない。
  for (const href of [list, edit]) {
    const matches = site.router.matchRoutes(site.router.parseLocation({ ...createMemoryHistory({ initialEntries: [href] }).location }));
    expect(matches.some(({ routeId }) => String(routeId).startsWith('/shell.'))).toBe(Object.keys(shells).length > 0 && made(readAddress(href).page as PageKey));
  }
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
    expect(backOf(here(href, from), NO_NAMES)).toEqual(to);
  });

  test('戻った先から見て、サイトの外なら、来た所を使わない', () => {
    expect(backOf(here('/bag', '/hunt', 0), NO_NAMES)).toEqual({ href: '/', name: null });
  });
});

/** ブラウザの無い所で、移る仕組みを動かす（描かない）。 */
function setUp(at = '/', given: RouterHistory = createMemoryHistory({ initialEntries: [at] }), sheets: SheetParts = {}, may = (_page: PageKey | null) => true, shells: Shells = {}, made = (_page: PageKey) => true) {
  const nothing = () => null;
  const screens = Object.fromEntries(PAGE_KEYS.map((page) => [page, async () => nothing])) as unknown as Screens;
  const kept = new Map<string, string>();
  let reloads = 0;
  const HTML = '/assets/index-a.js';
  let served = HTML;
  const memory = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) };
  const fresh = new Fresh({ mine: bundleNames(HTML), fetch: async () => new Response(served), memory, bundles: () => [], reload: () => reloads++, now: () => 0 });
  const site = new Site({ screens, shells, made, sheets, Frame: nothing, Waiting: nothing, Failed: nothing, fresh, may, history: given });
  const { history } = site.router;
  const face = { focus: vi.fn() };
  /** 住所の画面が、出た。 */
  const show = () => site.arrive(hereOf(history.location), face as unknown as HTMLElement);
  show();
  /** 新しい版が載る。 */
  const deploy = () => void (served = '/assets/index-b.js');
  return { site, history, face, show, kept, deploy, reloads: () => reloads, where: () => [history.location.href, history.location.state.__TSR_index, history.location.state.from ?? null] };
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

  test('置き換えた所の覚えは、忘れる。前の画面の覚えは、残る', () => {
    const { site, show } = setUp('/bag');
    const list = site.key();
    site.go('/guide');
    show();
    const first = site.key();
    for (const item of ['first-run', 'measure', 'routes']) {
      site.go(`/guide/${item}`, { replace: true });
      show();
    }
    const last = site.key();
    site.go('/wishes');
    show();
    expect([list, first, last].map((key) => site.spots.has(key))).toEqual([true, false, true]);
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

  test('1つ下が、出ている画面でないときに、もとの所を押しても、別の画面へは行かない', () => {
    // 戻る途中（束を待っている）で別を押し、続けて、出ている画面を押す。
    const { site, history, show, where } = setUp('/bag');
    site.go('/routes');
    show();
    history.back();
    site.go('/wishes');
    site.go('/routes');
    expect(where()).toEqual(['/routes', 1, '/bag']);
    show();
    // 出ている画面を、遅い画面に置き換える途中で別を押し、続けて、出ている画面を押す。
    site.go('/characters', { replace: true });
    site.go('/wishes');
    site.go('/routes');
    expect(where()).toEqual(['/routes', 2, '/characters']);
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

describe('どう着いたか（DK-0156）', () => {
  // 戻ると、押したリンクを探して、しばらく待つ（ここには、画面が無い）。
  beforeEach(() => {
    vi.useFakeTimers();
    for (const name of ['ResizeObserver', 'MutationObserver']) vi.stubGlobal(name, class { observe() {} disconnect() {} });
  });
  afterEach(() => void vi.useRealTimers());

  /** 固定のボタン（data-calls）か、ただのリンクを押して、移る。 */
  const press = (site: Site, to: string, calls = false) => {
    site.press({ getAttribute: () => null, closest: () => null, dataset: calls ? { calls: '' } : {} } as unknown as HTMLAnchorElement);
    site.go(to);
  };

  test.each([
    ['/hunt', '/hunt/history', 'within'],
    ['/hunt/calendar', '/hunt/routes/7b1c2d3e4f50/edit', 'within'],
    ['/', RECORD, 'within'],
    [RECORD, OTHER, 'within'],
    ['/routes', '/tsurumi/plan', 'within'],
    ['/', '/hunt', 'other'],
    ['/hunt/routes', '/routes', 'other'],
    [RECORD, '/characters', 'other'],
    ['/bag', '/nothing', 'other'],
    ['/nothing', '/other', 'other'],
  ])('%s から %s', (from, to, came) => {
    const { site, history, show } = setUp(from);
    const now = () => site.came(hereOf(history.location));
    expect(now()).toBe('open');
    press(site, to);
    // 描いている途中（着く前）も、着いたあとも、同じ。
    expect(now()).toBe(came);
    show();
    expect(now()).toBe(came);
    history.back();
    expect(now()).toBe('back');
    show();
    history.forward();
    expect([now(), show(), now()]).toEqual(['back', true, 'back']);
  });

  test('固定のボタンを押して着いたときだけ、英字が受ける', () => {
    const { site, history, show } = setUp('/');
    const now = () => site.came(hereOf(history.location));
    press(site, '/hunt', true);
    expect([now(), show(), now()]).toEqual(['called', true, 'called']);
    press(site, '/hunt/history');
    expect([now(), show(), now()]).toEqual(['within', true, 'within']);
    history.back();
    show();
    expect(now()).toBe('back');
    // 着く前に、別の所を押した。
    press(site, '/');
    show();
    press(site, '/hunt', true);
    press(site, '/bag');
    expect([now(), show(), now()]).toEqual(['other', true, 'other']);
    // 前に、固定のボタンで着いた所へ、ただのリンクから。
    press(site, '/hunt');
    expect([now(), show(), now()]).toEqual(['other', true, 'other']);
  });

  test('同じ画面にいるあいだは、替わらない（条件・入れ物）', () => {
    tryRows();
    try {
      const { site, history, show } = setUp('/');
      press(site, '/hunt', true);
      show();
      for (const to of ['/hunt?x=1', on('/hunt?x=1', C)]) {
        site.go(to);
        show();
        expect(site.came(hereOf(history.location))).toBe('called');
      }
    } finally {
      noRows();
    }
  });
});

// ---- 重ねて開く入れ物（DK-0150）と、書きかけの守り（DK-0151） ----
const A = { name: 'try-a', id: '7b1c2d3e4f50' };
const B = { name: 'try-a', id: '8c1c2d3e4f50' };
const C = { name: 'try-c' };
const E = { name: 'try-e' };
const on = (page: string, ...sheets: SheetTo[]) => changeSheets(page, sheets);
const tryRows = () => {
  SHEETS['try-a'] = { title: '試しの詳細', of: 'own', side: 'right', steps: ['more'] };
  SHEETS['try-c'] = { title: '試しの一覧', side: 'bottom' };
  SHEETS['try-e'] = { title: '試しの紹介', side: 'bottom' };
};
const noRows = () => {
  for (const name of ['try-a', 'try-c', 'try-e']) delete SHEETS[name];
};

describe('重ねて開く入れ物', () => {
  beforeEach(tryRows);
  afterEach(noRows);
  const over = ({ history }: { history: RouterHistory }) => [history.location.href, history.location.state.__TSR_index, history.location.state.over ?? null];

  test.each([
    [['/bag'], ['/characters'], 0],
    [['/bag'], ['/bag', A], Infinity],
    [['/bag', A], ['/bag'], 1],
    [['/bag', A], ['/bag', B], 1],
    [['/bag', A], ['/bag', { ...A, step: 'more' }], Infinity],
    [['/bag', A, C], ['/bag', A], 2],
    [['/bag', A, C], ['/bag', A, B], 2],
    [['/bag', A, C], ['/bag', C], 1],
    [['/bag', C], ['/bag', E], 1],
    [['/bag', A], ['/characters', A], 0],
    [['/bag?x=1', A], ['/bag', A], Infinity],
    [['/guide/first-run'], ['/guide'], 0],
  ] as [[string, ...SheetTo[]], [string, ...SheetTo[]], number][])('%j から %j へ替わると、消えるのは、下から %d 枚目から', (now, next, level) => {
    expect(lossOf(readAddress(on(...now)), readAddress(on(...next)))).toBe(level);
  });

  test('開くと、履歴を1つ足し、閉じると、1つ戻る。「← 戻る」の先は、後ろの画面のまま', () => {
    const it = setUp('/hunt');
    const { site, show, history } = it;
    site.go('/bag');
    show();
    site.go(on('/bag', A));
    expect(over(it)).toEqual([on('/bag', A), 2, [1]]);
    show();
    expect(backOf(hereOf(history.location), NO_NAMES)).toEqual({ href: '/hunt', name: '自分の狩り' });
    for (let i = 0; i < 3; i++) site.close(1);
    expect(over(it)).toEqual(['/bag', 1, null]);
    show();
    site.close(1);
    expect(over(it)).toEqual(['/bag', 1, null]);
    history.forward();
    expect(over(it)).toEqual([on('/bag', A), 2, [1]]);
  });

  test('重ねた2つは、上だけでも、2つともでも、閉じられる', () => {
    for (const [level, to] of [[2, [on('/bag', A), 1, [0]]], [1, ['/bag', 0, null]]] as const) {
      const it = setUp('/bag');
      for (const sheets of [[A], [A, C]]) {
        it.site.go(on('/bag', ...sheets));
        it.show();
      }
      expect(over(it)).toEqual([on('/bag', A, C), 2, [0, 1]]);
      it.site.close(level);
      expect(over(it)).toEqual(to);
    }
  });

  test('直接開いたら、外した住所に置き換える（サイトの外へ出ない）', () => {
    const one = setUp(`${on('/bag', A)}#x`);
    one.site.close(1);
    expect(over(one)).toEqual(['/bag', 0, null]);

    const two = setUp(on('/bag', A, C));
    two.site.close(2);
    expect(over(two)).toEqual([on('/bag', A), 0, [null]]);
    // 直接開いた物の上に、開き足した。2つとも閉じると、戻ってから、外す。
    two.show();
    two.site.go(on('/bag', A, C));
    two.show();
    expect(over(two)).toEqual([on('/bag', A, C), 1, [null, 0]]);
    two.site.close(1);
    expect(over(two)).toEqual(['/bag', 0, null]);
  });

  test('開いたまま別の物・中の切り替え・3つめは、置き換える', () => {
    const it = setUp('/bag');
    const { site, show } = it;
    site.go(on('/bag', A));
    show();
    site.go(on('/bag', { ...A, step: 'more' }));
    expect(over(it)).toEqual([on('/bag', { ...A, step: 'more' }), 1, [0]]);
    show();
    site.go(on('/bag', B));
    expect(over(it)).toEqual([on('/bag', B), 1, [0]]);
    show();
    site.go(on('/bag', B, C));
    show();
    site.go(on('/bag', B, A));
    expect(over(it)).toEqual([on('/bag', B, A), 2, [0, 1]]);
    show();
    // 2つ重ねた形で、一覧から、ほかの候補を選ぶ：上を閉じて、下を替える。
    site.go(on('/bag', A));
    expect(over(it)).toEqual([on('/bag', A), 1, [0]]);
    show();
    site.close(1);
    expect(over(it)).toEqual(['/bag', 0, null]);
  });

  test('いちどに2つ開いても、上から1つずつ閉じられる', () => {
    const it = setUp('/bag');
    it.site.go(on('/bag', A, C));
    it.show();
    it.site.close(2);
    expect(over(it)).toEqual([on('/bag', A), 1, [0]]);
    it.show();
    it.site.close(1);
    expect(over(it)).toEqual(['/bag', 0, null]);
  });

  test('束を待つあいだに開いたら、見ていない画面は残さず、閉じれば、見ていた画面', () => {
    const it = setUp('/bag');
    it.site.go('/wishes');
    it.site.go(on('/bag', A));
    expect(over(it)).toEqual([on('/bag', A), 1, [0]]);
    it.show();
    it.site.close(1);
    expect(over(it)).toEqual(['/bag', 0, null]);
    // 1つ下が、出ている画面でないときは、外した住所に置き換える。
    it.show();
    it.site.go('/wishes', { replace: true });
    it.site.go(on('/bag', A));
    it.show();
    it.site.close(1);
    expect(over(it)).toEqual(['/bag', 1, null]);
  });

  test('入れ物の中から移ると、来た所は、入れ物の名前。戻ると、開いた形', () => {
    const it = setUp('/bag');
    const { site, show, history } = it;
    site.go(on('/bag', A));
    show();
    site.go('/hunt/history');
    show();
    const at = () => backOf(hereOf(history.location), site.names);
    expect(at()).toEqual({ href: on('/bag', A), name: '試しの詳細' });
    site.names.set(on('/bag', A), 'Mavuika の詳細');
    expect(at()?.name).toBe('Mavuika の詳細');
    site.back('/');
    expect(over(it)).toEqual([on('/bag', A), 1, [0]]);
    show();
    site.close(1);
    expect(over(it)).toEqual(['/bag', 0, null]);
  });

  test('重ねた2つのまま、束を待っているときに、上だけを閉じた形を押しても、そのあと、開く前まで戻れる', () => {
    const it = setUp('/bag');
    for (const sheets of [[A], [A, C]]) {
      it.site.go(on('/bag', ...sheets));
      it.show();
    }
    it.site.go('/wishes');
    it.site.go(on('/bag', A));
    expect(over(it)).toEqual([on('/bag', A), 3, [0]]);
    it.show();
    it.site.close(1);
    expect(over(it)).toEqual(['/bag', 0, null]);
  });

  test('開いている形と同じ住所を押しても、後ろは動かさない', () => {
    const { site, show } = setUp('/bag');
    site.go('/bag');
    expect(scrollTo).toHaveBeenCalledTimes(1);
    site.go(on('/bag', A));
    show();
    site.go(on('/bag', A));
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  test('閉じたら、開いた物へ、焦点を戻す。別の画面へ移って閉じたときは、前の画面の物を、使わない', () => {
    const { site, face, show } = setUp('/bag');
    const doc = { activeElement: null as unknown, body: {}, querySelectorAll: () => [], querySelector: () => face };
    vi.stubGlobal('document', doc);
    const opener = { getAttribute: () => null, closest: () => null, dataset: {}, isConnected: true, checkVisibility: () => true };
    site.press(opener as unknown as HTMLAnchorElement);
    site.go(on('/bag', A));
    show();
    expect(site.focusAfter(1)).toBe(opener);
    // Safari は、押した候補ではなく、中身の面に、焦点を移す。
    doc.activeElement = { tagName: 'MAIN' };
    expect(site.focusAfter(1)).toBe(opener);
    doc.activeElement = { tagName: 'INPUT' };
    expect(site.focusAfter(1)).toBe(false);
    doc.activeElement = null;
    site.go('/wishes');
    show();
    face.focus.mockClear();
    expect([site.focusAfter(1), face.focus.mock.calls.length]).toEqual([false, 1]);
  });

  test('開け閉めでは、焦点も頭送りも、しない', () => {
    const { site, face, show } = setUp('/bag');
    site.go(on('/bag', A));
    expect(show()).toBe(false);
    site.close(1);
    expect([show(), face.focus.mock.calls.length, scrollTo.mock.calls.length]).toEqual([false, 0, 0]);
  });
});

test('届かなかった入れ物の中身は、開き直すか、別の物を選ぶと、取りに行き直す。開いたままなら、同じ約束を待つ', async () => {
  tryRows();
  vi.useFakeTimers();
  let online = false;
  const part = () => null;
  const load = vi.fn(async () => {
    if (!online) throw new TypeError('届かない');
    return part;
  });
  const { site, show, reloads } = setUp('/bag', undefined, { 'try-a': load });
  const result = async () => {
    const got = Promise.resolve(site.sheet('try-a')).catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    return got;
  };
  const to = (...sheets: SheetTo[]) => {
    site.go(on('/bag', ...sheets));
    show();
  };
  try {
    to(A);
    expect([await result(), load.mock.calls.length]).toEqual([expect.any(Unreached), 6]); // 1回に、6度頼む
    to({ ...A, step: 'more' });
    to({ ...A, step: 'more' }, C);
    expect([await result(), load.mock.calls.length]).toEqual([expect.any(Unreached), 6]);
    to(B);
    expect([await result(), load.mock.calls.length, reloads()], '読み込み直すのは、はじめの1度だけ').toEqual([expect.any(Unreached), 12, 1]);
    online = true;
    site.close(1);
    show();
    to(B);
    expect([await result(), load.mock.calls.length]).toEqual([part, 13]);
  } finally {
    vi.useRealTimers();
    noRows();
  }
});

/** 本物と同じに、戻る・進むが、あとから届く、作り物の窓。 */
function fakeWindow(at: string) {
  const entries: { href: string; state: unknown }[] = [{ href: at, state: null }];
  let now = 0;
  const heard = new Map<string, ((event: object) => void)[]>();
  const tell = (type: string, event: object) => {
    for (const run of heard.get(type) ?? []) run(event);
  };
  const go = (n: number) => {
    if (win.lose > 0) {
      win.lose--;
      return;
    }
    setTimeout(() => {
      if (!entries[now + n]) return void (win.left = true);
      now += n;
      tell('popstate', {});
    }, win.slow);
  };
  const win = {
    left: false,
    /** 次に、いくつか進む・戻る動きを、起きなかったことにする。 */
    lose: 0,
    /** 進む・戻る動きが届くまでの時間（ms）。 */
    slow: 1,
    addEventListener: (type: string, run: (event: object) => void, options?: boolean | { once?: boolean }) => {
      const one = (event: object) => {
        if (typeof options === 'object' && options.once) heard.set(type, (heard.get(type) ?? []).filter((other) => other !== one));
        run(event);
      };
      heard.set(type, [...(heard.get(type) ?? []), one]);
    },
    removeEventListener: () => {},
    scrollTo,
    scrollY: 0,
    get location() {
      const [pathname = '', search = ''] = (entries[now]?.href ?? '').split(/(?=\?)/);
      return { pathname, search, hash: '' };
    },
    history: {
      get state() {
        return entries[now]?.state;
      },
      get length() {
        return entries.length;
      },
      pushState: (state: unknown, _: string, href: string) => void entries.splice(++now, Infinity, { href, state }),
      replaceState: (state: unknown, _: string, href?: string) => void (entries[now] = { href: href || (entries[now]?.href ?? ''), state }),
      go,
      back: () => go(-1),
      forward: () => go(1),
    },
    /** 履歴の全部と、いまの所。 */
    all: () => [entries.map((one) => one.href), now],
    /** 移る知らせ（Navigation API）。 */
    navigation: { addEventListener: (type: string, run: (event: object) => void, options?: { once?: boolean }) => win.addEventListener(`navigation.${type}`, run, options) },
    navigate: (to: 'サイトの中' | 'よそ' | 'ダウンロード') => tell('navigation.navigate', { destination: { sameDocument: to === 'サイトの中' }, downloadRequest: to === 'ダウンロード' ? '控え.json' : null }),
    unload: () => {
      const event = { preventDefault: vi.fn() };
      tell('beforeunload', event);
      return event.preventDefault.mock.calls.length > 0;
    },
    /** 出かけた先から戻って、ページがそのまま出る。 */
    show: (persisted = true) => tell('pageshow', { persisted }),
  };
  return win;
}

/** 「読み込めませんでした」の「もう一度」を押す。 */
const pressAgain = (site: Site) => (site.router.options.defaultErrorComponent as unknown as (given: { error: Error }) => { props: { again: () => Promise<void> } })({ error: new Error() }).props.again();

describe('書きかけの守り', () => {
  beforeEach(() => {
    tryRows();
    vi.useFakeTimers();
  });
  afterEach(() => {
    noRows();
    leaving.answer(false);
    vi.useRealTimers();
  });
  /** /hunt → /bag → 入れ物、と移った所。戻る・進むは、画面に出るまで進める。 */
  async function open(...sheets: SheetTo[]) {
    const win = fakeWindow('/hunt');
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', { addEventListener: () => {}, removeEventListener: () => {}, querySelector: () => null, querySelectorAll: () => [], activeElement: null });
    const it = setUp('/hunt', createBrowserHistory({ window: win }));
    const settle = async () => {
      await vi.advanceTimersByTimeAsync(20);
      it.show();
    };
    it.site.go('/bag');
    await settle();
    for (const [i] of sheets.entries()) {
      it.site.go(on('/bag', ...sheets.slice(0, i + 1)));
      await settle();
    }
    return { ...it, win, settle, asked: () => leaving.shown()?.level ?? null };
  }

  test('無ければ、尋ねない。消えない動きでも、尋ねない', async () => {
    const it = await open(A);
    const draft = it.site.draft(1);
    it.site.go(on('/bag', { ...A, step: 'more' }));
    await it.settle();
    it.site.go(on('/bag', { ...A, step: 'more' }, C));
    await it.settle();
    it.site.close(2);
    await it.settle();
    expect([it.asked(), it.win.all()]).toEqual([null, [['/hunt', '/bag', on('/bag', { ...A, step: 'more' }), on('/bag', { ...A, step: 'more' }, C)], 2]]);
    draft.drop();
    it.site.close(1);
    await it.settle();
    expect([it.asked(), it.win.all()[1]]).toEqual([null, 1]);
  });

  const ways: [string, number, (it: Awaited<ReturnType<typeof open>>) => void, () => string][] = [
    ['閉じる', 1, ({ site }) => site.close(1), () => '/bag'],
    ['ブラウザの戻る', 1, ({ win }) => win.history.back(), () => '/bag'],
    ['2つ戻る', 0, ({ win }) => win.history.go(-2), () => '/hunt'],
    ['別の候補', 1, ({ site }) => site.go(on('/bag', B)), () => on('/bag', B)],
    ['別の画面', 0, ({ site }) => site.go('/wishes'), () => '/wishes'],
  ];
  test.each(ways)('%s：続けるなら、何も変わらない。消すなら、そのとおりに動く', async (_, level, act, to) => {
    const it = await open(A);
    it.site.draft(1);
    const before = it.win.all();
    act(it);
    await vi.advanceTimersByTimeAsync(20);
    expect([it.asked(), it.win.all()]).toEqual([level, before]);
    leaving.answer(false);
    await it.settle();
    expect([it.asked(), it.win.all(), it.win.unload()]).toEqual([null, before, true]);

    act(it);
    await vi.advanceTimersByTimeAsync(20);
    leaving.answer(true);
    await it.settle();
    expect([it.asked(), it.history.location.href, it.win.left]).toEqual([null, to(), false]);
  });

  test('戻り終わる前に、続けて閉じても、1つしか戻らない。別の画面へ移っている途中なら、閉じない', async () => {
    const it = await open(A);
    for (let i = 0; i < 3; i++) it.site.close(1);
    await it.settle();
    expect(it.win.all()[1]).toBe(1);
    it.win.history.forward();
    await it.settle();
    it.site.go('/wishes');
    it.site.close(1);
    await vi.advanceTimersByTimeAsync(20);
    expect(it.history.location.href).toBe('/wishes');
  });

  test('サイトの外へ出かける前にも、尋ねる。出かけられなければ、また守る', async () => {
    const it = await open();
    const act = vi.fn();
    const asking = vi.fn(() => null);
    expect([it.site.away(act, asking), act.mock.calls.length, asking.mock.calls.length]).toEqual([true, 1, 0]);
    it.site.draft(0);
    expect([it.site.away(act, asking), it.asked(), act.mock.calls.length, asking.mock.calls.length]).toEqual([false, 0, 1, 1]);
    leaving.answer(false);
    expect([act.mock.calls.length, it.win.unload()]).toEqual([1, true]);
    it.site.away(act, asking);
    leaving.answer(true);
    expect([act.mock.calls.length, it.win.unload()]).toEqual([2, false]); // ブラウザには、もう尋ねさせない
    await vi.advanceTimersByTimeAsync(1000);
    expect(it.win.unload()).toBe(true);
  });

  test('住所を持たない窓が、いちばん上にあれば、ブラウザの戻るは、それを閉じるだけ。自分で閉じるときは、窓があっても、戻る', async () => {
    const it = await open(A);
    const closeTop = vi.spyOn(layers, 'closeTop').mockReturnValue(true);
    it.win.history.back();
    await vi.advanceTimersByTimeAsync(500);
    expect([it.win.all()[1], it.history.location.href, closeTop.mock.calls.length]).toEqual([2, on('/bag', A), 1]);
    it.site.close(1); // 入れ物の中の窓で「はい」を押して、窓が消え終わる前に、入れ物を閉じる、など
    await it.settle();
    expect([it.win.all()[1], it.history.location.href, closeTop.mock.calls.length]).toEqual([1, '/bag', 1]);
    closeTop.mockRestore();
  });

  test('戻す分が届くのが遅くても、行きすぎない', async () => {
    const it = await open(A);
    it.win.history.back();
    await it.settle();
    const before = it.win.all();
    expect(before[1]).toBe(1); // 前にも、後ろにも、1つある
    it.win.slow = 300;
    // 2つ並べた分は、はじめに止めた分を見に行く時に、次に止めた分が、まだ届いていない。
    for (const ways of [['back'], ['forward'], ['back', 'back']] as const) {
      const closeTop = vi.spyOn(layers, 'closeTop').mockReturnValue(true);
      for (const way of ways) {
        it.win.history[way]();
        await vi.advanceTimersByTimeAsync(800);
      }
      await vi.advanceTimersByTimeAsync(5000);
      expect([ways, it.win.all(), it.history.location.href, closeTop.mock.calls.length]).toEqual([ways, before, '/bag', ways.length]);
      closeTop.mockRestore();
    }
  });

  test('進むでも、尋ねる', async () => {
    const it = await open();
    it.site.go('/wishes');
    await it.settle();
    it.win.history.back();
    await it.settle();
    it.site.draft(0);
    it.win.history.forward();
    await vi.advanceTimersByTimeAsync(20);
    expect([it.asked(), it.win.all()[1]]).toEqual([0, 1]);
    leaving.answer(true);
    await it.settle();
    expect(it.win.all()[1]).toBe(2);
  });

  test('重ねた上だけに、書きかけがあるとき：上が消える動きだけ', async () => {
    const it = await open(A, C);
    it.site.draft(2);
    it.site.close(2);
    expect(it.asked()).toBe(2);
    leaving.answer(false);
    it.site.close(1);
    expect(it.asked()).toBe(1);
    leaving.answer(true);
    await it.settle();
    expect(it.win.all()[1]).toBe(1);
  });

  test('続けて戻っても、動かず、サイトの外へも出ない', async () => {
    const it = await open(A);
    it.site.draft(1);
    const before = it.win.all();
    it.win.history.back();
    it.win.history.back();
    await vi.advanceTimersByTimeAsync(40);
    expect([it.asked(), it.win.all(), it.win.left]).toEqual([1, before, false]);
  });

  test('続けて押して、もとの所へ戻す分が打ち消されても、直す。そのあいだに消してよいと答えても、行き先は同じ', async () => {
    for (const [early, lose] of [[false, 1], [false, 3], [true, 1]] as const) {
      const it = await open(A);
      it.site.draft(1);
      const before = it.win.all();
      it.win.history.back();
      it.win.lose = lose;
      await vi.advanceTimersByTimeAsync(20);
      expect([it.asked(), it.win.all()[1]]).toEqual([1, 1]);
      if (early) leaving.answer(true);
      await vi.advanceTimersByTimeAsync(5000);
      it.show();
      expect(it.win.all()).toEqual(early ? [before[0], 1] : before);
      expect(it.history.location.href).toBe(early ? '/bag' : on('/bag', A));
      leaving.answer(false);
    }
  });

  test('直すのを待つあいだに、続けて閉じても、1つしか戻らない。そのあとは、また戻れる', async () => {
    for (const press of [(site: Site) => site.close(1), (site: Site) => site.back('/')]) {
      const it = await open(A);
      const closeTop = vi.spyOn(layers, 'closeTop').mockReturnValueOnce(true);
      it.win.history.back();
      it.win.lose = 1;
      await vi.advanceTimersByTimeAsync(20);
      expect(it.win.all()[1]).toBe(1); // 住所だけが、先へ行っている
      press(it.site);
      await vi.advanceTimersByTimeAsync(150);
      press(it.site);
      await vi.advanceTimersByTimeAsync(5000);
      it.show();
      expect([it.win.all()[1], it.history.location.href]).toEqual([1, '/bag']);
      closeTop.mockRestore();
      it.site.back('/');
      await it.settle();
      expect(it.history.location.href).toBe('/hunt');
    }
  });

  /** 総合メニューなどを開いたまま、戻る（進む）を1度止めて、もとの所へ戻す分が、まだ届いていない形。 */
  async function held(way: 'back' | 'forward', { lose = 0, slow = 1 }, ...sheets: SheetTo[]) {
    const it = await open(...sheets);
    if (way === 'forward') {
      it.site.go('/wishes');
      await it.settle();
      it.win.history.back();
      await it.settle();
    }
    const closeTop = vi.spyOn(layers, 'closeTop').mockReturnValueOnce(true);
    const before = it.win.all();
    it.win.slow = slow;
    it.win.history[way]();
    it.win.lose = lose;
    await vi.advanceTimersByTimeAsync(slow + 20);
    closeTop.mockRestore();
    expect(it.win.all()[1]).not.toBe(before[1]); // 住所だけが、先へ行っている
    return it;
  }
  const rest = async (it: Awaited<ReturnType<typeof open>>) => {
    await vi.advanceTimersByTimeAsync(6000);
    it.show();
    return [...it.win.all(), it.history.location.href];
  };

  test('直すのを待つあいだにリンクを押しても、見ていた画面が履歴から消えない。閉じる・戻るのあとに押しても、押した順に移る', async () => {
    const links = [on('/bag', A), '/wishes'];
    for (const [form, press, after] of [
      ['打ち消された', () => {}, ['/bag', ...links]],
      ['遅い', () => {}, ['/bag', ...links]],
      ['打ち消された', (site: Site) => site.close(1), ['/bag', '/wishes']],
      ['打ち消された', (site: Site) => site.back('/'), ['/bag', '/wishes']],
    ] as const) {
      const it = await held('back', form === '遅い' ? { slow: 300 } : { lose: 1 }, A);
      press(it.site);
      await vi.advanceTimersByTimeAsync(form === '遅い' ? 100 : 400);
      it.site.go('/wishes');
      const all = ['/hunt', ...after];
      expect([form, ...(await rest(it))]).toEqual([form, all, all.length - 1, '/wishes']);
      it.win.history.back();
      expect((await rest(it)).slice(1)).toEqual([all.length - 2, all.at(-2)]); // 住所だけが替わる、ということが無い
    }
  });

  test('直すのを待つあいだに、別の ✕ や「← 戻る」を続けて押しても、動くのは、はじめの1つ', async () => {
    for (const press of [(site: Site) => site.close(2), (site: Site) => site.back('/')]) {
      const it = await held('back', { lose: 1 }, A, C);
      it.site.close(1); // 重ねた2つとも
      await vi.advanceTimersByTimeAsync(100);
      press(it.site);
      expect((await rest(it)).slice(1)).toEqual([1, '/bag']);
    }
  });

  test('いつまでも直らなければ、5 秒で待つのをやめて、動く', async () => {
    const it = await held('back', { lose: 99 });
    it.site.go('/wishes');
    await vi.advanceTimersByTimeAsync(4000);
    expect(it.win.all()).toEqual([['/hunt', '/bag'], 0]); // まだ、待っている
    expect(await rest(it)).toEqual([['/hunt', '/wishes'], 1, '/wishes']);
  });

  test('直すのを待つあいだに、続けてリンクを押したら、さいごに押した所へ。残して、あとで動かすことは無い', async () => {
    const it = await held('back', { lose: 1 });
    it.site.go('/wishes');
    await vi.advanceTimersByTimeAsync(200);
    it.site.go('/');
    expect(await rest(it)).toEqual([['/hunt', '/bag', '/'], 2, '/']);
    it.win.history.back();
    expect(await rest(it)).toEqual([['/hunt', '/bag', '/'], 1, '/bag']);
  });

  test('直すのを待つあいだの置き換えも、出ている所を置き換える', async () => {
    const it = await held('forward', { lose: 1 }, A);
    it.site.go(on('/bag', B), { replace: true });
    const [all, at] = await rest(it);
    expect([at, (all as string[])[2], (all as string[])[3]]).toEqual([2, on('/bag', B), '/wishes']);
  });

  test('直すのを待つあいだに、外へ出かけると答えたら、するのは、さいごの1つ。出かけるときに、ブラウザが、また尋ねない', async () => {
    for (const more of [0, 1]) {
      const it = await held('back', { lose: 1 }, A);
      for (let i = 0; i < more; i++) it.win.history.back(); // さらにずれる。直ったことが、移り終わったのと同じに、聞こえる
      await vi.advanceTimersByTimeAsync(20);
      expect(it.win.all()[1]).toBe(1 - more);
      it.site.draft(0);
      it.site.close(1);
      const guarded: boolean[] = [];
      it.site.away(() => guarded.push(it.win.unload()), () => null);
      expect(it.asked()).toBe(0);
      leaving.answer(true);
      expect([more, (await rest(it))[1], guarded]).toEqual([more, 2, [false]]);
    }
  });

  test('止めた戻るは、まだ見ていない行き先の扱いを、変えない', async () => {
    const it = await open(A);
    it.site.draft(1);
    it.site.go(on('/bag', A, C)); // まだ、画面に出ていない
    it.win.history.go(-2);
    await vi.advanceTimersByTimeAsync(20);
    expect([it.asked(), it.win.all()[1]]).toEqual([1, 3]);
    leaving.answer(false);
    it.site.go(on('/bag', A));
    await it.settle();
    expect(it.win.all()[1]).toBe(2);
  });

  test('保存し終わったら、尋ねない。尋ねているあいだに終わったら、問いを下げる', async () => {
    const it = await open(A);
    const draft = it.site.draft(1);
    it.site.close(1);
    expect(it.asked()).toBe(1);
    draft.drop();
    expect(it.asked()).toBeNull();
    const next = it.site.draft(1);
    expect(it.win.unload()).toBe(true);
    next.saved = true;
    expect(it.win.unload()).toBe(false);
    it.site.go(on('/bag', A, C)); // 閉じる前に、別の物を重ねて、閉じても
    await it.settle();
    it.site.close(2);
    await it.settle();
    it.site.close(1);
    await it.settle();
    expect([it.asked(), it.win.all()[1]]).toEqual([null, 1]);
  });

  test('消してよいと答えたあと、移るのをやめて戻ったら、また守る', async () => {
    const it = await open();
    it.site.draft(0);
    it.site.go('/wishes');
    leaving.answer(true);
    await vi.advanceTimersByTimeAsync(20); // まだ、画面に出ていない
    expect([it.history.location.href, it.win.unload()]).toEqual(['/wishes', false]);
    it.win.history.back();
    await it.settle();
    expect([it.history.location.href, it.win.unload()]).toEqual(['/bag', true]);
  });

  test('消してよいと答えて、移り終わっても、書いた所が残っていれば、また守る', async () => {
    // 番号が、無くてもよい画面で、別の物を選ぶ：画面は、作り直されない。
    const it = await open();
    it.site.go('/routes');
    await it.settle();
    it.site.draft(0);
    it.site.go(`/routes/${ROUTE}`);
    expect(it.asked()).toBe(0);
    leaving.answer(true);
    await it.settle();
    expect([it.history.location.href, it.win.unload()]).toEqual([`/routes/${ROUTE}`, true]);
    it.site.go('/wishes');
    expect(it.asked()).toBe(0);
    leaving.answer(false);

    // 置き換えて移る途中に、もとの画面を押す：1度も、外れない。
    for (const sheets of [[], [A]]) {
      const back = await open(...sheets);
      back.site.draft(sheets.length);
      back.site.go('/wishes', { replace: true });
      leaving.answer(true);
      await vi.advanceTimersByTimeAsync(20); // まだ、画面に出ていない
      expect([back.history.location.href, back.win.unload()]).toEqual(['/wishes', false]);
      back.site.go(on('/bag', ...sheets));
      await back.settle();
      expect([back.history.location.href, back.win.unload()]).toEqual([on('/bag', ...sheets), true]);
    }

    // 戻る動きが、起きなかった。
    const lost = await open();
    lost.site.draft(0);
    lost.win.lose = 1;
    lost.site.back('/');
    leaving.answer(true);
    await lost.settle();
    expect([lost.history.location.href, lost.win.unload()]).toEqual(['/bag', false]); // まだ、待っている
    await vi.advanceTimersByTimeAsync(1000);
    expect([lost.history.location.href, lost.win.unload()]).toEqual(['/bag', true]);
  });

  test('書きかけがあるあいだは、かってに読み込み直さない：束が届かなくても・知らない物のある住所でも・見に行くあいだに書き始めても', async () => {
    const it = await open(A);
    it.deploy();
    const draft = it.site.draft(1);
    const result = it.site.part('a', () => Promise.reject(new TypeError('届かない'))).catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    expect([await result, await it.site.reloadOnce('/bag?x=1'), it.reloads()]).toEqual([expect.any(Unreached), false, 0]);
    draft.drop();
    const looking = it.site.reloadOnce('/bag?x=1');
    const later = it.site.draft(0);
    expect([await looking, it.reloads()]).toEqual([false, 0]);
    later.drop();
    expect([await it.site.reloadOnce('/bag?x=1'), it.reloads()]).toEqual([true, 1]); // しなかった分は、1度に数えない
  });

  describe.each([
    ['画面が読んだとき', false],
    ['「もう一度」を押したとき', true],
  ])('ページごと、よそへ出かけるとき（%s）', (_, asked) => {
    /** 束を読み始める。lose・give：n 度めの頼みが、取りやめになる・届く。 */
    const reading = async () => {
      const it = await open();
      const asks: { done: (part: string) => void; fail: (error: Error) => void }[] = [];
      const told = vi.fn();
      const read = () => void it.site.part('a', () => new Promise<string>((done, fail) => asks.push({ done, fail }))).then(told, told);
      if (asked) {
        vi.spyOn(it.site.router, 'invalidate').mockImplementation(async () => read());
        await pressAgain(it.site);
      } else read();
      return { ...it, told, asks: () => asks.length, lose: (n: number) => asks[n - 1]?.fail(new TypeError('取りやめ')), give: (n: number) => asks[n - 1]?.done('束') };
    };

    test.each(['取りやめより前', '取りやめのすぐあと'])('出かける合図が、%sに来る：読み込み直さず、訳も出さずに、待つ。出かけられずに残ったら、もう1度頼む', async (when) => {
      const it = await reading();
      if (when === '取りやめより前') it.win.unload();
      it.lose(1);
      await vi.advanceTimersByTimeAsync(10);
      if (when === '取りやめのすぐあと') it.win.unload();
      await vi.advanceTimersByTimeAsync(7000);
      it.deploy();
      expect([it.asks(), it.told.mock.calls, await it.site.reloadOnce('/bag?x=1')]).toEqual([1, [], false]);
      await vi.advanceTimersByTimeAsync(2000);
      it.give(2);
      await vi.advanceTimersByTimeAsync(0);
      expect([it.asks(), it.told.mock.calls, it.reloads()]).toEqual([2, [['束']], 0]);
    });

    test('合図が、移る知らせだけで来る（Safari の、よそのサイトへのリンク。iPhone では、いつも）：同じに待つ。2度めも', async () => {
      const it = await reading();
      for (const n of [1, 2]) {
        it.lose(n);
        it.win.navigate('よそ');
        await vi.advanceTimersByTimeAsync(7000);
        expect([it.asks(), it.told.mock.calls]).toEqual([n, []]);
        await vi.advanceTimersByTimeAsync(2000);
        expect([it.asks(), it.told.mock.calls, it.reloads()]).toEqual([n + 1, [], 0]);
      }
    });

    test.each(['サイトの中', 'ダウンロード'] as const)('ページが残る動き（%s）の知らせでは、待たない', async (to) => {
      const it = await reading();
      it.win.navigate(to);
      it.lose(1);
      await vi.advanceTimersByTimeAsync(150);
      expect(it.asks()).toBe(2);
    });

    test('合図が来ない：読み込み直す前に、もう1度頼む。それも、出かけて取りやめになったら、同じに待って、頼み直す', async () => {
      const it = await reading();
      it.lose(1);
      await vi.advanceTimersByTimeAsync(200);
      it.win.unload();
      it.lose(2);
      await vi.advanceTimersByTimeAsync(7000);
      expect([it.asks(), it.told.mock.calls]).toEqual([2, []]);
      await vi.advanceTimersByTimeAsync(2000);
      it.give(3);
      await vi.advanceTimersByTimeAsync(0);
      expect([it.asks(), it.told.mock.calls, it.reloads()]).toEqual([3, [['束']], 0]);
    });

    /**
     * 頼んだ物が、続けて、すぐ断られる。from：いま、何度めか。すぐに1度頼み直し、あとは 1 秒おきに 4 度。
     * 「もう一度」を押したときは、すぐの1度だけ。返すもの：何度めまで頼んだか。
     */
    const loseAll = async (it: Awaited<ReturnType<typeof reading>>, from: number) => {
      const last = from + (asked ? 1 : 5);
      for (let n = from; n <= last; n++) {
        expect([it.asks(), it.told.mock.calls, it.reloads()]).toEqual([n, [], 0]);
        it.lose(n);
        await vi.advanceTimersByTimeAsync(n === from || n === last ? 150 : 1150);
      }
      return last;
    };

    test('合図が来ないまま、頼み直しも、断られ続ける：しばらく頼み直してから、読み込み直す。直らなければ、訳を言う', async () => {
      const it = await reading();
      const last = await loseAll(it, 1);
      expect([it.asks(), it.told.mock.calls, it.reloads()]).toEqual([last, [], 1]);
      await vi.advanceTimersByTimeAsync(9000);
      expect([it.asks(), it.told.mock.calls, it.reloads()]).toEqual([last, [[expect.any(Unreached)]], 1]);
    });

    test('断られるまでに、長くかかる回線では、1度だけ頼み直す', async () => {
      const it = await reading();
      for (const n of [1, 2]) {
        await vi.advanceTimersByTimeAsync(30_000);
        expect([it.asks(), it.reloads()]).toEqual([n, 0]);
        it.lose(n);
        await vi.advanceTimersByTimeAsync(150);
      }
      expect([it.asks(), it.told.mock.calls, it.reloads()]).toEqual([2, [], 1]);
    });

    test('出かけられずに残ったら、はじめから数え直す', async () => {
      const it = await reading();
      it.lose(1);
      await vi.advanceTimersByTimeAsync(3000);
      it.win.unload();
      it.lose(2);
      await vi.advanceTimersByTimeAsync(9000);
      const last = await loseAll(it, 3);
      expect([it.asks(), it.told.mock.calls, it.reloads()]).toEqual([last, [], 1]);
    });

    test('サイトを見に行くのは、0.1 秒おいてから（Safari は、出かけ始めた直後だけ、新しい通信も断る）。分かったら、すぐに頼み直す', async () => {
      const it = await reading();
      const look = vi.spyOn(it.site.fresh, 'look');
      it.lose(1);
      await vi.advanceTimersByTimeAsync(90);
      expect([look.mock.calls.length, it.asks()]).toEqual([0, 1]);
      await vi.advanceTimersByTimeAsync(20);
      expect([look.mock.calls.length, it.asks()]).toEqual([1, 2]);
    });

    test.each(['先に', '少しおくれて'])('サイトを見に行った答えを待つうちに、出かける。答えも取りやめになり、合図は、%s来る：つながらないとは、見ない', async (when) => {
      const it = await reading();
      let cut = () => {};
      vi.spyOn(it.site.fresh, 'look').mockImplementationOnce(() => new Promise((done) => (cut = () => done('unknown'))));
      it.lose(1);
      await vi.advanceTimersByTimeAsync(1000);
      if (when === '先に') it.win.unload();
      cut();
      await vi.advanceTimersByTimeAsync(10);
      if (when !== '先に') it.win.unload();
      await vi.advanceTimersByTimeAsync(7000);
      expect([it.asks(), it.told.mock.calls]).toEqual([1, []]);
      await vi.advanceTimersByTimeAsync(2000);
      expect([it.asks(), it.told.mock.calls, it.reloads()]).toEqual([2, [], 0]);
    });

    test.each(['same', 'newer'] as const)('サイトを見に行った答え（%s）を待つうちに、出かける。答えは、取りやめにならず、届く（Chromium）：読み込み直さない', async (found) => {
      const it = await reading();
      let answer = () => {};
      vi.spyOn(it.site.fresh, 'look').mockImplementationOnce(() => new Promise((done) => (answer = () => done(found))));
      it.lose(1);
      await vi.advanceTimersByTimeAsync(1000);
      it.win.unload();
      answer();
      await vi.advanceTimersByTimeAsync(7000);
      expect([it.asks(), it.told.mock.calls, it.reloads()]).toEqual([1, [], 0]);
      await vi.advanceTimersByTimeAsync(2000);
      expect([it.asks(), it.told.mock.calls, it.reloads()]).toEqual([2, [], 0]);
    });

    test('出かけた先から戻って、ページがそのまま出たら、すぐに頼み直す。また出かけたら、また待つ', async () => {
      const it = await reading();
      it.win.unload();
      it.lose(1);
      await vi.advanceTimersByTimeAsync(1000);
      it.win.show(false); // 開いたときの知らせ（中身が出そろうと来る）では、出かけるのをやめたことにしない
      await vi.advanceTimersByTimeAsync(1000);
      expect(it.asks()).toBe(1);
      it.win.show();
      await vi.advanceTimersByTimeAsync(200);
      expect([it.asks(), it.told.mock.calls, it.reloads()]).toEqual([2, [], 0]);
      it.win.unload();
      it.lose(2);
      await vi.advanceTimersByTimeAsync(7000);
      expect([it.asks(), it.told.mock.calls, it.reloads()]).toEqual([2, [], 0]);
    });

    test('待つあいだに、時計が戻っても、待つ長さは、変わらない', async () => {
      const it = await reading();
      it.win.unload();
      it.lose(1);
      vi.setSystemTime(Date.now() - 3_600_000);
      await vi.advanceTimersByTimeAsync(9000);
      expect(it.asks()).toBe(2);
    });
  });
});

describe('合図の無いまま、出かけるのを待つ', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    noRows();
  });
  /** n 度まで、すぐ断られる束を読む。 */
  const read = (site: Site, name = 'a', n = Number.POSITIVE_INFINITY) => {
    let asks = 0;
    const told = vi.fn();
    void site.part(name, async () => { if (++asks <= n) throw new TypeError('取りやめ'); return '束'; }).then(told, told);
    return { told, asks: () => asks };
  };

  test('頼み直すのは、すぐに1度と、1 秒おきに 4 度。そのあいだは、読み込み直さず、訳も出さない', async () => {
    const { site, reloads } = setUp('/bag');
    const it = read(site);
    const seen: number[] = [];
    for (let at = 0; at < 4000; at += 500) {
      await vi.advanceTimersByTimeAsync(500);
      seen.push(it.asks());
    }
    expect([seen, it.told.mock.calls, reloads()]).toEqual([[2, 2, 3, 3, 4, 4, 5, 5], [], 0]);
    await vi.advanceTimersByTimeAsync(1500);
    expect([it.asks(), reloads()]).toEqual([6, 1]);
  });

  test.each([[4.5, 5], [12, 3], [30, 2]])('読みかけの頼み直しが、%f 秒ごとに切れる（間をおいて、また出かけた・切れる回線）：すぐには、読み込み直さない。はじめて届かなかったときから 20 秒を過ぎたら、もう頼み直さない', async (every, times) => {
    const { site, reloads } = setUp('/bag');
    const cuts: number[] = [];
    void site.part('a', async () => {
      await new Promise((done) => setTimeout(done, every * 1000));
      cuts.push(reloads());
      throw new TypeError('取りやめ');
    }).catch(() => {});
    await vi.advanceTimersByTimeAsync(every * times * 1000 + 6000);
    expect([cuts, reloads()]).toEqual([Array(times).fill(0), 1]);
  });

  test('訳には、もとの誤りを付ける。新しい版かは、控えで済まさず、そのたびに見に行く', async () => {
    const { site, reloads, deploy } = setUp('/bag');
    await site.fresh.look(true);
    deploy();
    const it = read(site);
    await vi.advanceTimersByTimeAsync(200);
    expect([it.asks(), reloads()]).toEqual([1, 1]);
    await vi.runAllTimersAsync();
    expect(it.told.mock.calls).toEqual([[expect.objectContaining({ name: 'Unreached', cause: new TypeError('取りやめ') })]]);
  });

  test('そのうちに届けば、読み込み直さない', async () => {
    const { site, reloads } = setUp('/bag');
    const it = read(site, 'a', 3);
    await vi.runAllTimersAsync();
    expect([it.told.mock.calls, it.asks(), reloads()]).toEqual([[['束']], 4, 0]);
  });

  test('待つあいだに、ほかの画面へ移るか、入れ物を閉じたら、読み込み直さない。まだ居れば、読み込み直す', async () => {
    tryRows();
    const [sheet] = [A.name];
    for (const [name, stays] of [['page.bag', false], ['page.wishes', true], [`sheet.${sheet}`, false]] as const) {
      const it = setUp(on('/bag', A));
      const { told } = read(it.site, name);
      await vi.advanceTimersByTimeAsync(1000);
      it.site.go('/wishes');
      it.show();
      await vi.runAllTimersAsync();
      expect([name, it.reloads(), told.mock.calls]).toEqual([name, stays ? 1 : 0, [[expect.any(Unreached)]]]);
    }
    for (const name of ['page.bag', `sheet.${sheet}`]) {
      const it = setUp(on('/bag', A));
      read(it.site, name);
      await vi.runAllTimersAsync();
      expect([name, it.reloads()]).toEqual([name, 1]);
    }
  });

  test('入口の束（住所に出ない入れ物）は、入口が出ているあいだだけ、読み込み直す', async () => {
    for (const [what, to, enters, times] of [
      ['入口のまま', '/bag', false, 1],
      ['ログインなしで読める画面へ移った', '/terms', false, 0],
      ['ほかのタブのログインで、入れた', '/bag', true, 0],
    ] as const) {
      let inside = false;
      const it = setUp('/bag', undefined, {}, (page) => inside || page === 'terms');
      const { told } = read(it.site, 'sheet.enter');
      await vi.advanceTimersByTimeAsync(1000);
      it.site.go(to);
      it.show();
      inside = enters;
      await vi.runAllTimersAsync();
      expect([what, it.reloads(), told.mock.calls]).toEqual([what, times, [[expect.any(Unreached)]]]);
    }
  });
});

describe('リンクの押し方', () => {
  const press = (how: object = {}) => {
    const event = { button: 0, defaultPrevented: false, preventDefault: vi.fn(), currentTarget: 'a', ...how };
    const site = { go: vi.fn(), back: vi.fn(), press: vi.fn() };
    return { event: event as unknown as MouseEvent<HTMLAnchorElement> & typeof event, site, on: site as unknown as Site };
  };

  test('ふつうに押したら、画面の中で移り、押したリンクを覚える', () => {
    const { event, site, on } = press();
    follow(event, on, { to: '/bag', replace: true });
    expect([event.preventDefault.mock.calls.length, site.go.mock.calls, site.press.mock.calls]).toEqual([1, [['/bag', { replace: true }]], [['a']]]);
    follow(event, on, { to: '/bag', go: (given) => given.back('/') });
    expect([site.go.mock.calls.length, site.back.mock.calls]).toEqual([1, [['/']]]);
  });

  test.each([{ button: 1 }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { defaultPrevented: true }])('%o は、ブラウザ（か、先に受けた物）に任せる', (how) => {
    const { event, site, on } = press(how);
    follow(event, on, { to: '/bag' });
    expect([event.preventDefault.mock.calls.length, site.go.mock.calls.length, site.press.mock.calls.length]).toEqual([0, 0, 0]);
  });
});

test.each([
  ['新しい版が載っている', 'newer', false],
  ['新しい版が載っている（「もう一度」を押した）', 'newer', true],
  ['サイトにつながらない', 'unknown', false],
  ['サイトにつながらない（「もう一度」を押した）', 'unknown', true],
] as const)('束が届かないとき、%s：同じ束を、もう1度は頼まない。読み込み直すのは、つながるときだけで、そのあいだは、訳を出さない', async (_, found, asked) => {
  vi.useFakeTimers();
  const { site, reloads } = setUp('/bag');
  const look = vi.spyOn(site.fresh, 'look').mockResolvedValue(found);
  const load = vi.fn(() => Promise.reject(new TypeError('届かない')));
  const told = vi.fn();
  const read = () => void site.part('a', load).catch(told);
  try {
    if (asked) {
      vi.spyOn(site.router, 'invalidate').mockImplementation(async () => read());
      await pressAgain(site);
    } else read();
    await vi.advanceTimersByTimeAsync(1000);
    expect([load.mock.calls.length, reloads(), told.mock.calls]).toEqual([1, found === 'newer' ? 1 : 0, found === 'newer' ? [] : [[expect.any(Unreached)]]]);
    if (found === 'unknown') expect(look).toHaveBeenCalledTimes(1); // 答えない回線では、1度見るだけで、5秒待つ
    await vi.runAllTimersAsync();
    expect(told.mock.calls).toEqual([[expect.any(Unreached)]]);
  } finally {
    vi.useRealTimers();
    noRows();
  }
});

test('新しい版が載っていて、束が届かないとき：1つの束で1度だけ読み込み直し、それでも届かなければ、訳を渡す。住所が替わっても、くり返さない。覚えに、鍵を残さない', async () => {
  vi.useFakeTimers();
  const { site, kept, show, deploy, reloads } = setUp(`${RECORD}#k=secret`);
  deploy();
  const lost = async (name: string) => {
    const result = site.part(name, () => Promise.reject(new TypeError('届かない'))).catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    expect(await result).toBeInstanceOf(Unreached);
    return reloads();
  };
  try {
    expect([await lost('a'), await lost('a')]).toEqual([1, 1]);
    site.go('/bag');
    show();
    expect([await lost('a'), await lost('b'), await lost('b')]).toEqual([1, 2, 2]);
    expect([...kept.values()].join()).not.toContain('secret');
  } finally {
    vi.useRealTimers();
  }
});

test('「もう一度」を押したときは、同じ束でも、そのたびに読み込み直す', async () => {
  vi.useFakeTimers();
  const { site, reloads } = setUp('/bag');
  vi.spyOn(site.router, 'invalidate').mockImplementation(async () => void site.part('a', () => Promise.reject(new TypeError('届かない'))).catch(() => {}));
  try {
    for (let i = 0; i < 2; i++) {
      await pressAgain(site);
      await vi.runAllTimersAsync();
    }
    expect(reloads()).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

test('入室の前は、中の画面の束を、開いても・触れても、読まない。入れるようになったら、いまの住所の分だけを読む', async () => {
  SHEETS['try'] = { title: '試し', side: 'right' };
  onTestFinished(() => { delete SHEETS['try']; });
  let inside = false;
  const got: string[] = [];
  const entering = vi.fn();
  const nothing = () => null;
  const screens = Object.fromEntries(PAGE_KEYS.map((page) => [page, async () => (got.push(page), nothing)])) as unknown as Screens;
  const fresh = new Fresh({ mine: '', fetch: async () => new Response(''), memory: null, bundles: () => [], reload: () => {}, now: () => 0 });
  const site = new Site({ screens, sheets: { try: async () => (got.push('+try'), nothing) }, Frame: nothing, Waiting: nothing, Failed: nothing, fresh, entering, may: (page) => inside || page === 'terms', history: createMemoryHistory({ initialEntries: ['/bag'] }) });
  await site.router.load();
  for (const to of ['/hunt', '/wishes?sheet=try']) site.preload(to);
  expect(got).toEqual([]);
  site.preload('/terms');
  site.go('/terms');
  await site.router.load();
  expect(got).toEqual(['terms']);
  entering.mockClear();
  site.admit();
  await vi.waitFor(() => expect(entering, '端末の側は、始める').toHaveBeenCalled());
  await vi.waitFor(() => expect(site.router.state.status).toBe('idle'));
  expect(got).toEqual(['terms']);

  site.go('/characters');
  await site.router.load();
  inside = true;
  site.admit();
  await vi.waitFor(() => expect(got).toEqual(['terms', 'characters']));
  site.preload('/wishes?sheet=try');
  await vi.waitFor(() => expect(got).toEqual(['terms', 'characters', 'wishes', '+try']));

  // 外れたら、読みに行かない。届いている束は、番号だけが違う所へ移っても、渡す（覆いの下の画面が、外れないように）。
  const shown = () => site.router.state.matches.at(-1)?.loaderData;
  site.go('/guide');
  await site.router.load();
  inside = false;
  site.go('/guide/first-run');
  await site.router.load();
  expect([got.at(-1), got.length, shown()]).toEqual(['guide', 5, nothing]);
  site.go('/bag');
  await site.router.load();
  expect([got.length, shown()]).toEqual([5, undefined]);
});

test('外側の束：中の画面と一緒に、1度だけ読む。リンクに触れたときも', async () => {
  const got: string[] = [];
  const nothing = () => null;
  const screens = Object.fromEntries(PAGE_KEYS.map((page) => [page, async () => (got.push(page), nothing)])) as unknown as Screens;
  const fresh = new Fresh({ mine: '', fetch: async () => new Response(''), memory: null, bundles: () => [], reload: () => {}, now: () => 0 });
  const site = new Site({ screens, shells: { ownRoutes: async () => (got.push('+own'), nothing), routes: async () => (got.push('+routes'), nothing) }, made: (page) => page !== 'routes', Frame: nothing, Waiting: nothing, Failed: nothing, fresh, history: createMemoryHistory({ initialEntries: ['/bag'] }) });
  await site.router.load();
  site.preload('/hunt/routes');
  site.preload('/tsurumi'); // 外側の束が、まだ無い所
  site.preload('/routes'); // まだ作られていない画面
  await vi.waitFor(() => expect(got).toEqual(['bag', 'huntRoutes', '+own', 'tsurumi', 'routes']));
  for (const to of ['/hunt/routes', '/hunt/routes/7b1c2d3e4f50/edit', '/hunt/routes/7b1c2d3e4f50']) {
    site.go(to);
    await site.router.load();
  }
  expect(got).toEqual(['bag', 'huntRoutes', '+own', 'tsurumi', 'routes', 'huntRouteEdit']);
});

test('外側の中で読む束は、その外側の画面にいるあいだだけ、読み込み直してよい', async () => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const { site, deploy, reloads } = setUp('/bag', undefined, {}, undefined, SHELLS);
  deploy();
  const lose = async () => {
    void site.part('shell.ownRoutes.map', () => Promise.reject(new TypeError('届かない'))).catch(() => {});
    await vi.advanceTimersByTimeAsync(1000);
    return reloads();
  };
  expect(await lose()).toBe(0);
  site.go('/hunt/routes/7b1c2d3e4f50/edit');
  expect(await lose()).toBe(1);
});

describe('ルーターの木', () => {
  test('画面の全部が、並んでいる', () => {
    expect(all.length).toBeGreaterThanOrEqual(PAGE_KEYS.length);
  });

  test.each(all)('$href は、住所の表と同じ画面', ({ page, href }) => {
    const { shell } = PAGES[page];
    const at = readAddress(href);
    expect(at.page).toBe(page);
    // 外側の束が、無いときと、あるとき。
    for (const shells of [{}, ...(shell === undefined ? [] : [{ [shell]: async () => () => null }])]) {
      const { site } = setUp('/', undefined, {}, undefined, shells);
      const matches = site.router.matchRoutes(site.router.parseLocation({ ...createMemoryHistory({ initialEntries: [href] }).location }));
      expect(matches.slice(1, -1).map(({ routeId }) => String(routeId))).toEqual(Object.keys(shells).map((one) => `/shell.${one}`)); // 根・（外側・）画面。見つからなければ、根だけ
      const last = matches.at(-1);
      expect(Object.values(last?.params ?? {}).filter(Boolean)).toEqual(at.id === null ? [] : [at.id]);
      // どの画面の道かは、番号の所を戻した形で比べる。
      const path = String(last?.fullPath).replace(/\{-(\$\w+)\}/, '$1?');
      expect(PAGE_KEYS.filter((key) => pathOf(key) === path)).toEqual([page]);
    }
  });
});
