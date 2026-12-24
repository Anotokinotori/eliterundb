import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Spots } from './spots.ts';

// 見ていた所を、タブの覚えに書くとき（DK-0137）。戻すほうは、本物のブラウザで見る（DK-0089）。

const heard = new Map<string, (event: { target: unknown }) => void>();
const kept = new Map<string, string>();
let writes = 0;
const page = { scrollY: 0 };
const listen = { addEventListener: (type: string, run: () => void) => void heard.set(type, run), removeEventListener: () => {} };
const doc = { ...listen, querySelectorAll: () => links, activeElement: null };
let links: object[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  kept.clear();
  writes = 0;
  vi.stubGlobal('window', Object.assign(page, listen, { scrollTo: (_: number, y: number) => (page.scrollY = y) }));
  vi.stubGlobal('document', doc);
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
const spots = () => new Map(JSON.parse(kept.get('erd:spots') ?? '[]') as [string, { y: number; pressed?: [string, number] }][]);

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

test.each(['visibilitychange', 'pagehide'])('止まる前に見えなくなっても（%s）、書く', (type) => {
  new Spots().start('a', false);
  scroll(500);
  heard.get(type)?.({ target: doc });
  expect(spots().get('a')?.y).toBe(500);
});

test('移ったとき・戻ったときにも、書く。押したリンクの住所からは、`#`（限定公開の鍵）を落とす', () => {
  const link = { getAttribute: () => '/records/0123456789ab#k=secret', checkVisibility: () => true, closest: (): object | null => null };
  links = [{ getAttribute: () => null, checkVisibility: () => true }, link];
  const all = new Spots();
  all.start('a', false);
  scroll(500);
  all.press(link as unknown as HTMLAnchorElement);
  all.start('b', false);
  expect(spots().get('a')).toMatchObject({ y: 500, pressed: ['/records/0123456789ab', 0] });
  scroll(300);
  all.restore('a', false);
  expect([spots().get('b')?.y, page.scrollY]).toEqual([300, 500]);
  // 重ねた入れ物の中のリンクは、戻ったときには無い。前に押した物も、忘れる。
  link.closest = () => ({});
  all.press(link as unknown as HTMLAnchorElement);
  all.start('c', false);
  expect(spots().get('a')).toEqual({ y: 500, panes: {} });
});

test('読み込み直しても、続きから。60 件まで', () => {
  const all = new Spots();
  for (let i = 0; i < 70; i++) all.start(String(i), false);
  const next = new Spots();
  expect([spots().size, next.has('9'), next.has('10'), next.has('69')]).toEqual([60, false, true, true]);
});
