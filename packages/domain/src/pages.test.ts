import { expect, test } from 'vitest';
import { addressOf, ALIASES, crumbsOf, nameOf, PAGE_KEYS, PAGES, type PageKey, PROCEDURES, readAddress, RESERVED, SERVER_PATHS } from './pages.ts';
import { ISSUED } from './pagesIssued.ts';

// 画面の表と、配った住所（DK-0137）。

const IDS = { public: '0123456789ab', route: '7b1c2d3e-4f50-4abc-8abc-0123456789ab', own: '7b1c2d3e4f50', item: 'first-run' };
const idOf = (page: PageKey) => IDS[(/\$(\w+)/.exec(PAGES[page].path)?.[1] ?? 'public') as keyof typeof IDS];
const under = (path: string, head: string) => path === head || path.startsWith(`${head}/`);
const servedFirst = (path: string) => SERVER_PATHS.some((p) => under(path, p.replace(/\/\*$/, '')));

test('配った住所は、どれも、今も、書いてある画面を開く', () => {
  for (const [href, page] of Object.entries(ISSUED)) {
    const at = readAddress(href);
    if (page === 'server') expect(servedFirst(href), href).toBe(true);
    else if (page === 'procedure') expect(PROCEDURES.some((head) => href.startsWith(head)), href).toBe(true);
    else expect({ page: at.page, strange: at.strange }, href).toEqual({ page, strange: false });
  }
});

test('表の全部の画面が、配った住所の一覧にある（番号のある形と無い形・? の名前・前の道も）', () => {
  const issued = Object.entries(ISSUED).map(([href, page]) => ({ href, page, at: readAddress(href) }));
  for (const page of PAGE_KEYS) {
    const mine = issued.filter((one) => one.page === page);
    const { path, query } = PAGES[page];
    if (!path.includes('$') || path.endsWith('?')) expect(mine.some((one) => one.at.id === null), `${page}（番号なし）`).toBe(true);
    if (path.includes('$')) expect(mine.some((one) => one.at.id !== null), `${page}（番号）`).toBe(true);
    for (const name of Object.keys(query ?? {})) expect(mine.some((one) => one.at.query[name] !== undefined), `${page} の ${name}`).toBe(true);
  }
  for (const old of Object.keys(ALIASES)) expect(Object.keys(ISSUED)).toContain(old);
});

test('表の道は、書き方の決まりどおり。取っておいた名前とも、Worker が先に受ける道とも、重ならない', () => {
  const paths = PAGE_KEYS.map((page) => PAGES[page].path);
  expect(new Set(paths).size).toBe(paths.length);
  for (const path of paths) {
    expect(path).toMatch(/^\/$|^(?:\/[a-z]+)+(?:\/\$(?:public|route|own)(?:\?$|\/[a-z]+)?|\/\$item\?)?$/);
    expect(path, '使わない言葉（UI-DEC-0107）').not.toMatch(/ranking|leaderboard/);
    for (const head of RESERVED) expect(under(path, head), `${path} と ${head}`).toBe(false);
    expect(PROCEDURES.some((head) => path.startsWith(head)), path).toBe(false);
    expect(servedFirst(path), path).toBe(false);
  }
  // 番号のすぐ下に、言葉の道を足すと、番号と取り違える。
  const numbered = paths.filter((p) => p.includes('$') && !p.includes('$item')).map((p) => p.split('/$')[0] ?? '');
  for (const head of numbered) for (const path of paths) expect(path.startsWith(`${head}/`) && !path.startsWith(`${head}/$`), `${path}（${head} の下）`).toBe(false);
});

test('? から、自由な文は読まない', () => {
  const texts = ['', 'こんにちは', 'a b', '<b>', 'Hello', "'", '%', 'https://example.com'];
  for (const page of PAGE_KEYS) for (const [name, kind] of Object.entries(PAGES[page].query ?? {})) for (const text of texts) expect(kind(text), `${page} の ${name}：${text}`).toBeNull();
});

test('どの画面も、作った住所を読み直すと、同じ画面と番号になる', () => {
  for (const page of PAGE_KEYS) {
    const { path } = PAGES[page];
    const ids = path.endsWith('?') ? [null, idOf(page)] : path.includes('$') ? [idOf(page)] : [null];
    for (const id of ids) expect(readAddress(addressOf(page as 'routes', { id })), page).toMatchObject({ page, id, strange: false });
  }
  expect(readAddress('/admin').href).toBe('/admin/queue');
  expect(readAddress('/records?a=1').href).toBe('/records?a=1');
});

test('道のり：起点から、いまいる所まで。親は、どれも表にあり、輪にならない', () => {
  const said = (page: PageKey, id: string | null = null) => crumbsOf(page, id).map((c) => `${c.title} ${c.href}`);
  expect(said('home')).toEqual(['ホーム /']);
  expect(said('record', IDS.public)).toEqual(['ホーム /', '記録の詳細 /records/0123456789ab']);
  expect(said('routes', IDS.route)).toEqual(['ホーム /', 'ルート /routes', `ルートの詳細 /routes/${IDS.route}`]);
  expect(said('huntRouteEdit', IDS.own)).toEqual(['ホーム /', '自分の狩り /hunt', 'ルート /hunt/routes', 'ルートの詳細 /hunt/routes/7b1c2d3e4f50', '編集 /hunt/routes/7b1c2d3e4f50/edit']);
  expect(said('tsurumiGoal')).toEqual(['ホーム /', 'ルート /routes', '鶴観調整プランナー /tsurumi', '目標の配置 /tsurumi/goal']);
  for (const page of PAGE_KEYS) {
    const crumbs = crumbsOf(page, PAGES[page].path.includes('$') ? idOf(page) : null);
    expect(crumbs.at(-1)?.page).toBe(page);
    if (['public', 'hunt'].includes(PAGES[page].frame)) expect(crumbs[0]?.page === 'home' || page === 'records', page).toBe(true);
  }
});

test('単独で出す名前は、どれも違う（ブラウザのタブと、「← 戻る」で、取り違えない）', () => {
  const names = PAGE_KEYS.map((page) => nameOf(page));
  expect(new Set(names).size).toBe(names.length);
  expect(nameOf('huntRoutes')).toBe('自分のルート');
});
