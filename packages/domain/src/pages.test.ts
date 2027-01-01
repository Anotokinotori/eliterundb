import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { addressOf, ALIASES, crumbsOf, nameOf, PAGE_KEYS, PAGES, type PageKey, PROCEDURES, readAddress, RESERVED, SERVER_PATHS, SHEETS } from './pages.ts';
import { ISSUED } from './pagesIssued.ts';

// 画面の表と、配った住所（DK-0137）。

const IDS = { public: '0123456789ab', route: '7b1c2d3e-4f50-4abc-8abc-0123456789ab', own: '7b1c2d3e4f50', item: 'first-run' };
const idOf = (page: PageKey) => IDS[(/\$(\w+)/.exec(PAGES[page].path)?.[1] ?? 'public') as keyof typeof IDS];
const under = (path: string, head: string) => path === head || path.startsWith(`${head}/`);
const servedFirst = (path: string) => SERVER_PATHS.some((p) => under(path, p.replace(/\/\*$/, '')));

/** 今の表で開くと、どうなるか。重ねた入れ物は、段・番号・出せる枠が替わると、黙って落ちるので、読み直した住所も。 */
const opened = (href: string) => {
  const { page, strange, href: read } = readAddress(href);
  return { page, strange, ...(href.includes('sheet=') && { read }) };
};
const asIssued = (href: string, page: string) => ({ page, strange: false, ...(href.includes('sheet=') && { read: href }) });

test('外側が同じ画面は、枠・組み方・読める条件が同じ。外側があるのは、作業の場所だけ', () => {
  const [shells, rows] = [new Map<string, object>(), PAGE_KEYS.map((page) => PAGES[page])];
  for (const { shell, frame, layout, bare, open, guest } of rows) {
    if (shell === undefined) continue;
    const same = { frame, layout, bare, open, guest };
    expect(same, shell).toEqual(shells.get(shell) ?? same);
    shells.set(shell, same);
    expect(layout, shell).toBe('work');
  }
  expect([...shells.keys()]).toEqual(['routes', 'ownRoutes', 'tsurumi']);
});

test('配った住所は、どれも、今も、書いてある画面を開く', () => {
  for (const [href, page] of Object.entries(ISSUED)) {
    if (page === 'server') expect(servedFirst(href), href).toBe(true);
    else if (page === 'procedure') expect(PROCEDURES.some((head) => href.startsWith(head)), href).toBe(true);
    else expect(opened(href), href).toEqual(asIssued(href, page));
  }
});

test('表の全部の画面が、配った住所の一覧にある（番号のある形と無い形・? の名前・前の道も）', () => {
  const issued = Object.entries(ISSUED).map(([href, page]) => ({ href, page, at: readAddress(href) }));
  for (const page of PAGE_KEYS) {
    const mine = issued.filter((one) => one.page === page);
    const { path, query } = PAGES[page];
    if (!path.includes('$') || path.endsWith('?')) expect(mine.some((one) => one.at.id === null), `${page}（番号なし）`).toBe(true);
    if (path.includes('$')) expect(mine.some((one) => one.at.id === idOf(page)), `${page}（番号）`).toBe(true); // 種類ごとに違う番号なので、種類を替えても気づく
    for (const name of Object.keys(query ?? {})) expect(mine.some((one) => one.at.query[name] !== undefined), `${page} の ${name}`).toBe(true);
  }
  for (const old of Object.keys(ALIASES)) expect(Object.keys(ISSUED)).toContain(old);
});

/** 表の入れ物のうち、住所の一覧に、名前・段・出せる枠・指す物の種類の、どれかの例が無い物。 */
const unissued = (list: Readonly<Record<string, string>> = ISSUED) => {
  const seen = Object.entries(list).flatMap(([href, page]) => readAddress(href).sheets.map((one) => ({ ...one, frame: PAGES[page as PageKey]?.frame })));
  return Object.entries(SHEETS).flatMap(([name, { of, on = ['public', 'hunt'], steps = [] }]) => {
    const mine = seen.filter((one) => one.name === name);
    const has: Record<string, boolean> = { [name]: mine.some((one) => one.step === null) };
    for (const step of steps) has[`${name} の ${step}`] = mine.some((one) => one.step === step);
    for (const frame of on) has[`${name}（${frame}）`] = mine.some((one) => one.frame === frame);
    if (of && of !== 'thing') has[`${name} の番号`] = mine.some((one) => one.id === IDS[of]);
    return Object.keys(has).filter((what) => !has[what]);
  });
};
test('重ねて開く入れ物も、名前・段・出せる枠・指す物の種類の全部が、配った住所の一覧にある', () => {
  expect(unissued()).toEqual([]);
  for (const name of Object.keys(SHEETS)) expect(name).toMatch(/^[a-z]+(?:-[a-z]+)*$/);
});

describe('重ねて開く入れ物', () => {
  beforeEach(() => {
    SHEETS['try'] = { title: '試し', side: 'right', steps: ['more'] };
    SHEETS['try-public'] = { title: '試し', side: 'bottom', on: ['public'] };
  });
  afterEach(() => {
    for (const name of ['try', 'try-public']) delete SHEETS[name];
  });

  test('配った住所の確かめは、入れ物の、名前・段・番号・出せる枠の、どれを替えても、気づく', () => {
    const href = `/hunt?sheet=try.${IDS.own}.more`;
    const row = { title: '試し', of: 'own', side: 'right', steps: ['more'] } as const;
    const { steps: _steps, ...plain } = row;
    const { of: _of, ...nobody } = row;
    const kept = (now: (typeof SHEETS)[string] | null) => {
      if (now) SHEETS['try'] = now;
      else delete SHEETS['try'];
      return JSON.stringify(opened(href)) === JSON.stringify(asIssued(href, 'hunt'));
    };
    expect([row, { ...row, size: 'l' as const }].map(kept)).toEqual([true, true]);
    expect({ 名前: kept(null), 段の名前: kept({ ...row, steps: ['other'] }), 段をやめる: kept(plain), 番号をやめる: kept(nobody), 出せる枠: kept({ ...row, on: ['public'] }) }).toEqual({ 名前: false, 段の名前: false, 段をやめる: false, 番号をやめる: false, 出せる枠: false });
  });

  test('枠なし・管理者の画面には、出せない。知らない名前も、残さない', () => {
    const at = (href: string) => readAddress(href);
    for (const page of PAGE_KEYS) {
      const href = addressOf(page as 'routes', { id: PAGES[page].path.includes('$') ? idOf(page) : null });
      const can = ['public', 'hunt'].includes(PAGES[page].frame);
      expect(at(`${href}?sheet=try`), page).toMatchObject({ page, sheets: can ? [{ name: 'try' }] : [], strange: false });
      expect(at(`${href}?sheet=nothing`), page).toMatchObject({ page, href: can ? `${href}?sheet=nothing` : href, strange: can });
    }
    expect([at('/bag?sheet=try-public').href, at('/hunt?sheet=try-public').href]).toEqual(['/bag?sheet=try-public', '/hunt']);
  });

  test('一覧に書き忘れたら、気づく', () => {
    expect(unissued()).toEqual(['try', 'try の more', 'try（public）', 'try（hunt）', 'try-public', 'try-public（public）']);
    SHEETS['try'] = { title: '試し', of: 'own', side: 'right' };
    const list = { [`/bag?sheet=try.${IDS.own}`]: 'bag', '/bag?sheet=try-public': 'bag' };
    expect(unissued(list)).toEqual(['try（hunt）']);
    const both = { ...list, [`/hunt?sheet=try.${IDS.own}`]: 'hunt' };
    expect(unissued(both)).toEqual([]);
    SHEETS['try'] = { title: '試し', of: 'public', side: 'right' };
    expect(unissued(both)).toEqual(['try の番号']);
  });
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
  // 番号の来る所に、言葉の道を足すなら、番号としては読めない言葉だけ（読めると、どちらの画面か、表の順で決まってしまう）。
  const wordsIn = (head: string) => paths.filter((path) => path.startsWith(`${head}/`) && !path.startsWith(`${head}/$`));
  const numbered = PAGE_KEYS.filter((page) => PAGES[page].path.includes('$') && !PAGES[page].path.includes('$item'));
  const words = numbered.flatMap((page) => wordsIn(PAGES[page].path.split('/$')[0] ?? '').map((path) => ({ page, path, word: path.split('/').at(-1) ?? '' })));
  expect([...new Set(words.map(({ path }) => path))]).toEqual(['/hunt/routes/new']);
  for (const { page, path, word } of words) {
    expect(() => addressOf(page as 'record', { id: word }), path).toThrow();
    expect(readAddress(path), path).toMatchObject({ id: null, strange: false });
    expect(PAGES[readAddress(path).page as PageKey].path).toBe(path);
  }
});

test('新しく作る住所は、番号と取り違えない。どの直しかけからかは、? に書き、親の住所には付かない', () => {
  const read = (href: string) => {
    const { page, id, query } = readAddress(href);
    return [page, id, query];
  };
  expect(read('/hunt/routes/new')).toEqual(['huntRouteNew', null, {}]);
  expect(read('/hunt/routes/NEW/')).toEqual(['huntRouteNew', null, {}]);
  expect(read('/hunt/routes/new/edit')[0]).toBeNull();
  for (const id of ['7b1c2d3e4f50', 'aaaaaaaaaaaa', '000000000000']) expect(read(`/hunt/routes/${id}`)).toEqual(['huntRoutes', id, {}]);
  const draft = '9a8b7c6d5e4f';
  expect(read(addressOf('huntRouteNew', { query: { draft } }))).toEqual(['huntRouteNew', null, { draft }]);
  const edit = addressOf('huntRouteEdit', { id: IDS.own, query: { draft } });
  expect(read(edit)).toEqual(['huntRouteEdit', IDS.own, { draft }]);
  expect(crumbsOf('huntRouteEdit', IDS.own).at(-2)?.href).toBe(`/hunt/routes/${IDS.own}`);
  expect(crumbsOf('huntRouteNew', null).map(({ href }) => href)).toEqual(['/', '/hunt', '/hunt/routes', '/hunt/routes/new']);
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
