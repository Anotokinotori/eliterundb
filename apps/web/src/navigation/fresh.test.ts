import { describe, expect, test } from 'vitest';
import { bundleNames, Fresh, type TabMemory } from './fresh.ts';

const page = (...names: string[]) => `<!doctype html><script type="module" src="/assets/${names[0]}.js"></script>${names.slice(1).map((n) => `<link href="/assets/${n}.css">`).join('')}`;
const OLD = page('index-a1', 'index-b1');
const NEW = page('index-a2', 'index-b1');

function setUp({ mine = OLD, answers = [OLD], memory = new Map<string, string>(), bundles = [] }: { mine?: string; answers?: (string | number | Error)[]; memory?: Map<string, string> | null; bundles?: string[] } = {}) {
  const asked: RequestInit[] = [];
  /** 束を頼み直したことと、読み込み直したことの、順。 */
  const steps: string[] = [];
  let now = 0;
  let reloads = 0;
  const kept: TabMemory = memory && { getItem: (key) => memory.get(key) ?? null, setItem: (key, value) => void memory.set(key, value), removeItem: (key) => void memory.delete(key) };
  const fresh = new Fresh({
    mine: bundleNames(mine),
    fetch: async (input, init) => {
      if (input !== '/') {
        steps.push(`${input} ${init.cache}`);
        init.signal?.addEventListener('abort', () => steps.push(`${input} をやめる`));
        throw new Error('届かない');
      }
      asked.push(init);
      const answer = answers[Math.min(asked.length, answers.length) - 1];
      if (answer instanceof Error) throw answer;
      return typeof answer === 'number' ? new Response('', { status: answer }) : new Response(answer);
    },
    memory: kept,
    bundles: () => bundles,
    reload: () => {
      reloads++;
      steps.push('読み込み直す');
    },
    now: () => now,
  });
  return { fresh, asked, steps, reloads: () => reloads, pass: (ms: number) => (now += ms) };
}

describe('新しい版が載ったか', () => {
  test('束の名前が違えば、新しい版。そのことを、1度だけ知らせる', async () => {
    const { fresh, asked } = setUp({ answers: [OLD, NEW] });
    let heard = 0;
    fresh.subscribe(() => heard++);
    expect(await fresh.look()).toBe('same');
    expect(fresh.newer()).toBe(false);
    expect(await fresh.look(true)).toBe('newer');
    expect([fresh.newer(), heard]).toEqual([true, 1]);
    expect(asked[0]?.cache).toBe('no-store');
    // 分かったあとは、取りに行かない。
    expect(await fresh.look()).toBe('newer');
    expect(asked).toHaveLength(2);
  });

  test('続けて聞かれても、取りに行くのは1度。間があけば、もう一度', async () => {
    const { fresh, asked, pass } = setUp();
    await Promise.all([fresh.look(), fresh.look(), fresh.look()]);
    await fresh.look();
    expect(asked).toHaveLength(1);
    pass(60_000);
    await fresh.look();
    expect(asked).toHaveLength(2);
  });

  test.each([[new Error('電波が無い')], [500], ['<html>無線のログインのページ</html>']])('分からない答えは、新しい版と読まない（%s）', async (answer) => {
    const { fresh, reloads } = setUp({ answers: [answer] });
    expect(await fresh.look()).toBe('unknown');
    expect(fresh.newer()).toBe(false);
    expect(await fresh.reloadOnce('/future')).toBe(false);
    expect(reloads()).toBe(0);
  });

  test('束の名前の無い所（手元のサーバー）では、いつも同じ版', async () => {
    const plain = '<script type="module" src="/src/main.tsx"></script>';
    expect(await setUp({ mine: plain, answers: [plain] }).fresh.look()).toBe('same');
  });
});

describe('読み込み直すのは、1つの版の、1つの住所で、1度だけ', () => {
  test('新しい版があるときだけ。また新しい版が載れば、もう一度', async () => {
    const same = setUp();
    expect(await same.fresh.reloadOnce('/future')).toBe(false);
    const memory = new Map<string, string>();
    const first = setUp({ answers: [NEW], memory });
    expect(await first.fresh.reloadOnce('/future')).toBe(true);
    expect(first.reloads()).toBe(1);
    // 読み込み直したあとも、古い HTML が返った。
    const second = setUp({ answers: [NEW], memory });
    expect(await second.fresh.reloadOnce('/future')).toBe(false);
    expect(await second.fresh.reloadOnce('/other')).toBe(true);
    expect(await setUp({ answers: [page('index-a3', 'index-b1')], memory }).fresh.reloadOnce('/future')).toBe(true);
  });

  test('届かない束のためなら、いまの版でも（once）。しなかった分は、1度に数えない', async () => {
    const memory = new Map<string, string>();
    const { fresh, reloads } = setUp({ memory });
    await fresh.look();
    expect([fresh.once('page.bag', () => false), fresh.once('page.bag'), fresh.once('page.bag'), fresh.once('page.ai'), reloads()]).toEqual([false, true, false, true, 2]);
    const next = setUp({ answers: [NEW], memory }).fresh;
    expect(await next.look()).toBe('newer');
    expect(next.once('page.bag'), '新しい版が載れば、もう一度').toBe(true);
  });

  test('読み込み直す前に、読んだ束を頼み直して、すぐに取りやめる（頼みを残すと、読み込み直しの要求が出られないことがある）', async () => {
    const { fresh, steps } = setUp({ answers: [NEW], bundles: ['/assets/enter-a1.js', '/assets/text-b1.js'] });
    await fresh.look();
    expect(steps).toEqual([]);
    const all = ['/assets/enter-a1.js no-cache', '/assets/text-b1.js no-cache', '/assets/enter-a1.js をやめる', '/assets/text-b1.js をやめる', '読み込み直す'];
    expect(fresh.once('page.bag')).toBe(true);
    expect(steps).toEqual(all);
    fresh.reload(); // 本人が押した「もう一度」
    expect(steps).toEqual([...all, ...all]);
  });

  test('覚えに、`#`（限定公開の鍵）を残さない。鍵だけが違う住所は、同じ住所', async () => {
    const memory = new Map<string, string>();
    expect(await setUp({ answers: [NEW], memory }).fresh.reloadOnce('/bag?x=1#k=secret')).toBe(true);
    expect([...memory.values()].join()).toContain('/bag?x=1');
    expect([...memory.values()].join()).not.toContain('secret');
    expect(await setUp({ answers: [NEW], memory }).fresh.reloadOnce('/bag?x=1#k=other')).toBe(false);
  });

  test('覚えが使えない・壊れているとき', async () => {
    expect(await setUp({ answers: [NEW], memory: null }).fresh.reloadOnce('/bag')).toBe(false); // くり返しを止められない
    expect(await setUp({ answers: [NEW], memory: new Map([['erd:reloaded', '{']]) }).fresh.reloadOnce('/bag')).toBe(false);
    expect(await setUp({ answers: [NEW], memory: new Map([['erd:reloaded', '{}']]) }).fresh.reloadOnce('/bag')).toBe(true);
  });
});
