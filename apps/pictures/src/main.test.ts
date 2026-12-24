import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { neighborOriginOf } from '@eliterundb/domain';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Made, MakeOptions } from './make.ts';
import { markOf } from './print.ts';

// 命令の打ち方と、次の段に渡す答え（DK-0105）。作る流れは作り物（本物は、make.test.ts で見る）。

const { make } = vi.hoisted(() => ({ make: vi.fn<(options: MakeOptions) => Promise<Made>>() }));
vi.mock('./make.ts', () => ({ make }));

// 手元の住所（置き場所の住所が、いつも決まる）。
const SITE = 'http://localhost:8280';
const STORE = 'http://localhost:8281';
const { argv } = process;
let folder = '';
let said: string[] = [];
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'pictures-main-'));
  said = [];
  for (const way of ['log', 'error'] as const) vi.spyOn(console, way).mockImplementation((line: string) => void said.push(line));
  vi.stubEnv('GITHUB_OUTPUT', join(folder, 'output'));
  make.mockReset().mockResolvedValue({ state: 'changed', made: 4, dropped: 2, absent: ['UI_A'], failed: ['UI_B', 'UI_C'] });
});
afterEach(() => {
  process.argv = argv;
  process.exitCode = undefined;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

/** 命令を1度走らせて、終わりの答えと、次の段が読む値を返す。 */
async function command(...args: string[]) {
  vi.resetModules();
  process.argv = ['node', 'main.ts', ...args];
  await import('./main.ts');
  const output = join(folder, 'output');
  return { exit: process.exitCode ?? 0, output: existsSync(output) ? readFileSync(output, 'utf8') : null };
}

test('打ったとおりに、作る流れへ渡す。次の段が読む値と、取れなかった絵の名前を出す', async () => {
  const out = join(folder, 'dist');
  expect(await command('--site', SITE, '--first', '--republish', '--again', 'UI_X', '--again', 'UI_Y', '--out', out)).toStrictEqual({ exit: 0, output: `state=changed\nfailed=3\nfailed_mark=${markOf(['UI_A', 'UI_B', 'UI_C'])}\n` });
  const fileOf = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
  expect(make.mock.lastCall?.[0]).toMatchObject({ site: SITE, store: STORE, first: true, republish: true, again: ['UI_X', 'UI_Y'], out, base: CATALOG_BASE.map(({ icon }) => icon), headers: fileOf('_headers'), config: fileOf('wrangler.jsonc') });
  expect(said.join('\n')).toMatch(/作った画像 4・落とした画像 2[\s\S]*無い絵（1）：UI_A[\s\S]*取れなかった絵（2。.*）：UI_B・UI_C/);
});

test('置き場所の住所は、決めたアカウントの名前から作る。まだ無い・サイトの住所の形が違うなら、何もせずに、終了コードが 1。サイトの名前は、記録に残さない（DK-0032）', async () => {
  for (const site of ['https://www.some-name.workers.dev', 'https://www.some-name.example.com']) {
    make.mockClear();
    const store = neighborOriginOf(new URL(site).hostname, 'pictures');
    const { exit } = await command('--site', site);
    expect([exit, make.mock.lastCall?.[0].store]).toStrictEqual(store === null ? [1, undefined] : [0, store]);
    if (store === null) expect(said.join()).toContain('置き場所の住所が、分かりません');
    expect(said.join()).not.toContain('some-name');
  }
});

test('外から来た字が、行を分けても、1つのことは、1行で出す。GitHub Actions への命令の形にも、ならない', async () => {
  const odd = (at: string): string => `${at}「名前\n::stop-commands::x\r\n##[add-mask]y\u2028\u001b[31m\u202e」`;
  make.mockImplementation(async ({ say }) => {
    say(odd('say'));
    return { state: 'changed', made: 0, dropped: 0, absent: [odd('absent')], failed: [odd('failed')] };
  });
  expect((await command('--site', SITE)).exit).toBe(0);
  make.mockRejectedValue(new Error(odd('error')));
  expect((await command('--site', SITE)).exit).toBe(1);
  const shown = (at: string): string => `${at}「名前 ::stop-commands::x ## [add-mask]y [31m 」`;
  expect(said).toStrictEqual([shown('say'), expect.stringMatching(/作った画像 0/), `取得元に、無い絵（1）：${shown('absent')}`, expect.stringMatching(/^取れなかった絵（1。.*）：failed「名前 ::stop-commands::x ## \[add-mask\]y \[31m 」$/), shown('error')]);
});

test('中身の印：並びが違っても同じ。1つでも替われば、違う。無ければ、空', () => {
  expect(markOf(['UI_A', 'UI_B'])).toMatch(/^[0-9a-f]{6}$/);
  expect([markOf(['UI_B', 'UI_A']), markOf([])]).toStrictEqual([markOf(['UI_A', 'UI_B']), '']);
  expect(new Set([['UI_A', 'UI_B'], ['UI_A', 'UI_C'], ['UI_A'], ['UI_AUI_B']].map(markOf)).size).toBe(4);
});

test('付けなければ、はじめてではなく、同じものを載せ直さず、取り直すものも無い', async () => {
  make.mockResolvedValue({ state: 'same', made: 0, dropped: 0, absent: [], failed: [] });
  expect(await command('--site', SITE)).toStrictEqual({ exit: 0, output: 'state=same\nfailed=0\nfailed_mark=\n' });
  expect(make.mock.lastCall?.[0]).toMatchObject({ first: false, republish: false, again: [] });
});

test('済まなければ、終了コードが 1 で、次の段が読む値は、書かない（載せない）', async () => {
  make.mockRejectedValue(new Error('取得元が、落ちています。'));
  expect(await command('--site', SITE)).toStrictEqual({ exit: 1, output: null });
  expect(said).toStrictEqual(['取得元が、落ちています。']);
  make.mockClear();
  for (const args of [[], ['--site', SITE, '--fisrt']]) expect(await command(...args)).toStrictEqual({ exit: 1, output: null });
  expect(make).not.toHaveBeenCalled();
});
