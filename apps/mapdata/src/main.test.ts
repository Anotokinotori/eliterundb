import { neighborOriginOf } from '@eliterundb/domain';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Made, MakeOptions } from './make.ts';
import { markOf } from './print.ts';

// 命令の打ち方と、次の段に渡す答え（DK-0114）。作る流れは作り物（本物は、make.test.ts で見る）。

const { make } = vi.hoisted(() => ({ make: vi.fn<(options: MakeOptions) => Promise<Made>>() }));
vi.mock('./make.ts', () => ({ make }));

// 手元の住所（置き場所の住所が、いつも決まる）。
const SITE = 'http://localhost:8280';
const STORE = 'http://localhost:8282';
const { argv } = process;
let folder = '';
let said: string[] = [];
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'mapdata-main-'));
  said = [];
  for (const way of ['log', 'error'] as const) vi.spyOn(console, way).mockImplementation((line: string) => void said.push(line));
  vi.stubEnv('GITHUB_OUTPUT', join(folder, 'output'));
  make.mockReset().mockResolvedValue({ state: 'changed', made: ['warps-2', 'tiles-41'], added: ['41'], gone: ['9'], failed: ['floors-7：形が違う', 'enemies：少ない'], dropped: ['55', '700', '149'], told: ['区分の無い種類：1', '公式から消えた種類：2'] });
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

test('打ったとおりに、作る流れへ渡す。次の段が読む値と、前のままにした部品・増えた地図・消えた地図を出す', async () => {
  const [out, work] = [join(folder, 'dist'), join(folder, 'work')];
  expect(await command('--site', SITE, '--first', '--republish', '--again', 'tiles-2', '--again', 'enemies', '--out', out, '--work', work)).toStrictEqual({ exit: 0, output: `state=changed\nfailed=2\nfailed_mark=${markOf(['floors-7', 'enemies'])}\nwaiting=4\nwaiting_mark=${markOf(['地図 9', '種類 55', '種類 700', '種類 149'])}\nnews=3\n` });
  const fileOf = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
  expect(make.mock.lastCall?.[0]).toMatchObject({ site: SITE, store: STORE, first: true, republish: true, again: ['tiles-2', 'enemies'], out, work, headers: fileOf('_headers'), config: fileOf('wrangler.jsonc') });
  expect(said.join('\n')).toMatch(/warps-2・tiles-41[\s\S]*足した地図：41[\s\S]*消えた地図.*：9[\s\S]*区分が外れた.*：55・700・149[\s\S]*はじめて分かったこと（2）：\n- 区分の無い種類：1\n- 公式から消えた種類：2\n[\s\S]*（2。.*）：\n- floors-7：形が違う\n- enemies：少ない/);
});

test('外から来た名前が、行を分けても、1つのことは、1行で出す。GitHub Actions への命令の形にも、ならない', async () => {
  const odd = (at: string): string => `${at}「名前\n::stop-commands::x\r\n##[add-mask]y\u2028\u001b[31m」`;
  make.mockImplementation(async ({ say }) => {
    say(odd('say'));
    return { state: 'changed', made: [], added: [], gone: [], failed: [odd('failed')], dropped: [], told: [odd('told')] };
  });
  expect((await command('--site', SITE)).exit).toBe(0);
  make.mockRejectedValue(new Error(odd('error')));
  expect((await command('--site', SITE)).exit).toBe(1);
  const shown = (at: string): string => `${at}「名前 ::stop-commands::x ## [add-mask]y [31m」`;
  expect(said).toStrictEqual([shown('say'), expect.stringMatching(/^載せ直すものが/), expect.stringMatching(/^敵の種類について.*（1）：$/), `- ${shown('told')}`, expect.stringMatching(/^作れなくて.*（1。.*）：$/), `- ${shown('failed')}`, shown('error')]);
});

test('置き場所の住所は、決めたアカウントの名前から作る。まだ無い・サイトの住所の形が違うなら、何もせずに、終了コードが 1。サイトの名前は、記録に残さない（DK-0032）', async () => {
  for (const site of ['https://www.some-name.workers.dev', 'https://www.some-name.example.com']) {
    make.mockClear();
    const store = neighborOriginOf(new URL(site).hostname, 'mapdata');
    const { exit } = await command('--site', site);
    expect([exit, make.mock.lastCall?.[0].store]).toStrictEqual(store === null ? [1, undefined] : [0, store]);
    if (store === null) expect(said.join()).toContain('置き場所の住所が、分かりません');
    expect(said.join()).not.toContain('some-name');
  }
});

test('前のままの部品の、訳だけが変わっても、印は同じ。部品か、消えた地図と外れた種類が替われば、違う', async () => {
  const marks = async (over: Partial<Made>) => {
    rmSync(join(folder, 'output'), { force: true });
    make.mockResolvedValue({ state: 'same', made: [], added: [], gone: ['5'], failed: ['enemies：印が 10 少ない'], dropped: ['7'], told: [], ...over });
    const { output } = await command('--site', SITE);
    return ['failed', 'waiting'].map((name) => new RegExp(`^${name}_mark=([0-9a-f]{6})$`, 'm').exec(output ?? '')?.[1]);
  };
  const [failed, waiting] = await marks({});
  expect([failed, waiting]).toStrictEqual([expect.any(String), expect.any(String)]);
  expect(await marks({ failed: ['enemies：印が 12 少ない：3 か所'] })).toStrictEqual([failed, waiting]);
  expect((await marks({ failed: ['floors-7：印が 10 少ない'] }))[0]).not.toBe(failed);
  // 消えた地図 5 と、外れた種類 5 は、番号が同じでも、別のもの。
  expect((await marks({ gone: ['7'], dropped: ['5'] }))[1]).not.toBe(waiting);
});

test('付けなければ、はじめてではなく、同じものを載せ直さず、取り直す部品も無い。作る所は、Git が見ない dist', async () => {
  make.mockResolvedValue({ state: 'same', made: [], added: [], gone: [], failed: [], dropped: [], told: [] });
  expect(await command('--site', SITE)).toStrictEqual({ exit: 0, output: 'state=same\nfailed=0\nfailed_mark=\nwaiting=0\nwaiting_mark=\nnews=0\n' });
  expect(make.mock.lastCall?.[0]).toMatchObject({ first: false, republish: false, again: [], out: expect.stringMatching(/apps[\\/]mapdata[\\/]dist$/) as string, work: join(tmpdir(), 'eliterundb-mapdata') });
});

test('済まなければ、終了コードが 1 で、次の段が読む値は、書かない（載せない）', async () => {
  make.mockRejectedValue(new Error('取得元が、落ちています。'));
  expect(await command('--site', SITE)).toStrictEqual({ exit: 1, output: null });
  expect(said).toStrictEqual(['取得元が、落ちています。']);
  make.mockClear();
  for (const args of [[], ['--site', SITE, '--fisrt']]) expect(await command(...args)).toStrictEqual({ exit: 1, output: null });
  expect(make).not.toHaveBeenCalled();
});

test('中身の印：並びが違っても同じ。1つでも替われば、違う。無ければ、空', () => {
  expect(markOf(['tiles-2', 'enemies'])).toMatch(/^[0-9a-f]{6}$/);
  expect([markOf(['enemies', 'tiles-2']), markOf([])]).toStrictEqual([markOf(['tiles-2', 'enemies']), '']);
  expect(new Set([['tiles-2', 'enemies'], ['tiles-2', 'floors-2'], ['tiles-2']].map(markOf)).size).toBe(3);
});
