import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Made, MakeOptions } from './make.ts';

// 命令の打ち方と、次の段に渡す答え（DK-0105）。作る流れは作り物（本物は、make.test.ts で見る）。

const { make } = vi.hoisted(() => ({ make: vi.fn<(options: MakeOptions) => Promise<Made>>() }));
vi.mock('./make.ts', () => ({ make }));

const SITE = 'https://www.some-name.workers.dev';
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
  expect(await command('--site', SITE, '--first', '--again', 'UI_X', '--again', 'UI_Y', '--out', out)).toStrictEqual({ exit: 0, output: 'state=changed\nfailed=2\n' });
  const fileOf = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
  expect(make.mock.lastCall?.[0]).toMatchObject({ site: SITE, first: true, again: ['UI_X', 'UI_Y'], out, base: CATALOG_BASE.map(({ icon }) => icon), headers: fileOf('_headers'), config: fileOf('wrangler.jsonc') });
  expect(said.join('\n')).toMatch(/作った画像 4・落とした画像 2[\s\S]*無い絵（1）：UI_A[\s\S]*取れなかった絵（2。.*）：UI_B・UI_C/);
  expect(said.join('\n')).not.toContain('some-name'); // 載せる先の名前は、記録に残さない（DK-0032）
});

test('付けなければ、はじめてではなく、取り直すものも無い', async () => {
  make.mockResolvedValue({ state: 'same', made: 0, dropped: 0, absent: [], failed: [] });
  expect(await command('--site', SITE)).toStrictEqual({ exit: 0, output: 'state=same\nfailed=0\n' });
  expect(make.mock.lastCall?.[0]).toMatchObject({ first: false, again: [] });
});

test('済まなければ、終了コードが 1 で、次の段が読む値は、書かない（載せない）', async () => {
  make.mockRejectedValue(new Error('取得元が、落ちています。'));
  expect(await command('--site', SITE)).toStrictEqual({ exit: 1, output: null });
  expect(said).toStrictEqual(['取得元が、落ちています。']);
  make.mockClear();
  for (const args of [[], ['--site', SITE, '--fisrt']]) expect(await command(...args)).toStrictEqual({ exit: 1, output: null });
  expect(make).not.toHaveBeenCalled();
});
