import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Spots } from './spots.ts';

// 見ていた所を、タブの覚えに書くとき（DK-0139）。戻すほうは、本物のブラウザで見る（DK-0089）。

const heard = new Map<string, (event: { target: unknown }) => void>();
const kept = new Map<string, string>();
let writes = 0;
const page = { scrollY: 0 };
const listen = { addEventListener: (type: string, run: () => void) => void heard.set(type, run), removeEventListener: () => {} };
/** いま出ている、流せる所の名前。 */
let shown: string[] = [];
const doc = { ...listen, querySelectorAll: () => links, querySelector: (at: string) => shown.find((name) => at === `[data-pane="${name}"]`) ?? null, activeElement: null };
let links: object[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  kept.clear();
  writes = 0;
  vi.stubGlobal('window', Object.assign(page, listen, { scrollTo: (_: number, y: number) => (page.scrollY = y) }));
  vi.stubGlobal('document', doc);
  vi.stubGlobal('CSS', { escape: (name: string) => name });
  shown = [];
  vi.stubGlobal('history', {});
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void (writes++, kept.set(key, value)) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const scroll = (y: number) => {
  page.scrollY = y;
  heard.get('scroll')?.({ target: doc });
};
const spots = () => new Map(JSON.parse(kept.get('erd:spots') ?? '[]') as [string, { y: number; pressed?: [string, number, string]; panes: object; kept?: object }][]);

test('動いているあいだは書かず、止まったら書く', () => {
  new Spots().start('a', false);
  writes = 0;
  for (let y = 10; y <= 900; y += 10) {
    scroll(y);
    vi.advanceTimersByTime(16);
  }
  expect(writes).toBe(0);
  vi.advanceTimersByTime(1000);
  expect([writes, spots().get('a')?.y]).toEqual([1, 900]);
});

test.each(['visibilitychange', 'pagehide'])('止まる前に見えなくなっても（%s）、書く。動いている途中の地図の、着く先も', (type) => {
  const all = new Spots();
  all.start('a', false);
  let goal = 1;
  const end = all.onLeave(() => all.keep('a', 'map', goal));
  scroll(500);
  heard.get(type)?.({ target: doc });
  expect(spots().get('a')).toMatchObject({ y: 500, kept: { map: 1 } });
  end();
  goal = 2;
  heard.get(type)?.({ target: doc });
  expect(spots().get('a')?.kept).toEqual({ map: 1 });
});

test('移ったとき・戻ったときにも、書く。押したリンクの住所からは、`#`（限定公開の鍵）を落とす', () => {
  const link = { getAttribute: () => '/records/0123456789ab#k=secret', checkVisibility: () => true, closest: (): object | null => null };
  links = [{ getAttribute: () => null, checkVisibility: () => true }, link];
  const all = new Spots();
  all.start('a', false);
  scroll(500);
  all.press(link as unknown as HTMLAnchorElement);
  all.start('b', false);
  expect(spots().get('a')).toMatchObject({ y: 500, pressed: ['/records/0123456789ab', 0, ''] });
  scroll(300);
  all.restore('a', false);
  expect([spots().get('b')?.y, page.scrollY]).toEqual([300, 500]);
  // 重ねた入れ物の中のリンクは、戻ったときには無い。前に押した物も、忘れる。
  link.closest = () => ({ dataset: {} });
  all.press(link as unknown as HTMLAnchorElement);
  all.start('c', false);
  expect(spots().get('a')).toEqual({ y: 500, panes: {} });
});

test('住所で開いた入れ物の中のリンクは、覚える。中の位置は、開いているあいだだけ覚え、開き直したら、頭から', () => {
  const link = { getAttribute: () => '/bag', checkVisibility: () => true, closest: () => ({ dataset: { pane: 'sheet:run.1' } }) };
  links = [link];
  const all = new Spots();
  all.start('a', false);
  all.press(link as unknown as HTMLAnchorElement);
  all.start('b', true, ['sheet:run.1']);
  expect([spots().get('a')?.pressed, all.pressed()]).toEqual([['/bag', 0, 'sheet:run.1'], null]);
  class Box {
    dataset: { pane: string };
    scrollLeft = 0;
    scrollTop = 40;
    constructor(pane: string) {
      this.dataset = { pane };
    }
  }
  vi.stubGlobal('HTMLElement', Box);
  shown = ['list'];
  for (const pane of ['sheet:run.1', 'list']) heard.get('scroll')?.({ target: new Box(pane) });
  all.start('c', true, ['sheet:run.1', 'sheet:setup.']);
  expect(spots().get('c')).toMatchObject({ panes: { 'sheet:run.1': [0, 40], list: [0, 40] } });
  // 閉じて、前の所に戻った：押したリンクは、そのまま。閉じた入れ物の位置は、忘れる。
  scroll(120);
  all.start('a', true);
  expect(spots().get('a')).toEqual({ y: 120, panes: { list: [0, 40] }, pressed: ['/bag', 0, 'sheet:run.1'] });
  expect(all.pressed()).toBe(link);
});

test('押したリンクは、置いてある所の中で数える。ほかの入れ物に、同じ住所のリンクが、あとから届いても、見失わない', () => {
  const link = (box: object | null) => ({ getAttribute: () => '/hunt/history', checkVisibility: () => true, closest: () => box });
  const sheet = (pane: string) => ({ dataset: { pane } });
  const [behind, menu, below, above] = [link(null), link({ dataset: {} }), link(sheet('sheet:late.')), link(sheet('sheet:run.1'))];
  const all = new Spots();
  for (const [at, before] of [[above, [above]], [behind, [behind]], [below, [below, above]]] as const) {
    links = [...before];
    all.start('a', false);
    all.press(at as unknown as HTMLAnchorElement);
    links = [menu, behind, below, above];
    expect(all.pressed()).toBe(at);
  }
  expect(spots().get('a')?.pressed).toBeUndefined(); // 書くのは、移ったとき
  all.start('b', false);
  expect(spots().get('a')?.pressed).toEqual(['/hunt/history', 0, 'sheet:late.']);
});

test('一覧から何度も出入りしても、一覧の位置と、押したリンクは、忘れない（捨てるのは、長く見ていない物から）', () => {
  let focused = 0;
  const link = { getAttribute: () => '/characters/item-1', checkVisibility: () => true, closest: (): object | null => null, focus: () => { focused += 1; } };
  links = [link];
  const all = new Spots();
  all.start('list', false);
  scroll(500);
  for (let i = 0; i < 70; i++) {
    all.press(link as unknown as HTMLAnchorElement);
    all.start(String(i), false);
    all.restore('list', true);
  }
  expect([spots().size, spots().get('list'), focused]).toEqual([60, { y: 500, panes: {}, pressed: ['/characters/item-1', 0, ''] }, 70]);
});

test('読み込み直しても、続きから。60 件まで', () => {
  const all = new Spots();
  for (let i = 0; i < 70; i++) all.start(String(i), false);
  const next = new Spots();
  expect([spots().size, next.has('9'), next.has('10'), next.has('69')]).toEqual([60, false, true, true]);
});

test('同じ画面のまま、流せる所が無くなっていたら、その位置は、引き継がない', () => {
  class Box {
    readonly dataset;
    scrollLeft = 0;
    scrollTop = 40;
    constructor(pane: string) {
      this.dataset = { pane };
    }
  }
  vi.stubGlobal('HTMLElement', Box);
  const all = new Spots();
  all.start('list', false);
  for (const pane of ['list', 'side']) heard.get('scroll')?.({ target: new Box(pane) });
  shown = ['side'];
  all.start('one', true);
  expect([spots().get('list')?.panes, spots().get('one')?.panes]).toEqual([{ list: [0, 40], side: [0, 40] }, { side: [0, 40] }]);
});

test('置き換えた1件は、忘れる：何度置き換えても、前の画面の位置が、押し出されない', () => {
  const all = new Spots();
  all.start('list', false);
  scroll(500);
  all.start('0', false);
  for (let i = 1; i <= 100; i++) all.start(String(i), true, [], true);
  expect([[...spots().keys()], spots().get('list')?.y]).toEqual([['list', '100'], 500]);
});

test('画面が渡した物を、1件ごとに覚える。同じ画面のままなら、引き継ぐ。書くのは、止まってから', () => {
  const all = new Spots();
  all.start('a', false);
  writes = 0;
  for (let x = 0; x < 50; x++) all.keep('a', 'map', { x });
  all.keep('gone', 'map', { x: 1 });
  expect([writes, all.kept('a', 'map'), all.kept('a', 'other'), all.kept('gone', 'map')]).toEqual([0, { x: 49 }, undefined, undefined]);
  vi.advanceTimersByTime(1000);
  expect([writes, spots().get('a')?.kept]).toEqual([1, { map: { x: 49 } }]);
  all.start('b', true);
  all.keep('b', 'map', { x: 7 });
  all.start('c', false);
  expect([all.kept('a', 'map'), all.kept('b', 'map'), all.kept('c', 'map'), new Spots().kept('a', 'map')]).toEqual([{ x: 49 }, { x: 7 }, undefined, { x: 49 }]);
});
