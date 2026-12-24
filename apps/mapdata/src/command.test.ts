import { mapIndexSchema } from '@eliterundb/domain';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';

// 命令そのものを、別のプロセスで走らせる（DK-0114・DK-0123）。毎週の実行と、同じ打ち方。通信だけを、作り物にする（fake-fetch.ts）。

const folders: string[] = [];
const folder = (): string => {
  const made = mkdtempSync(join(tmpdir(), 'mapdata-command-'));
  folders.push(made);
  return made;
};
afterEach(() => {
  for (const one of folders.splice(0)) rmSync(one, { recursive: true, force: true });
});
const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url));

/** 命令を、1度走らせる。`live`：置き場所に、今、載っているもののフォルダ。 */
function command(live: string, args: readonly string[], env: Record<string, string> = {}) {
  const [out, work, output] = [join(folder(), 'dist'), folder(), join(folder(), 'output')];
  const run = spawnSync(process.execPath, ['--import', new URL('./fake-fetch.ts', import.meta.url).href, here('./main.ts'), '--site', 'http://localhost:8280', '--out', out, '--work', work, ...args], { encoding: 'utf8', env: { ...process.env, FAKE_LIVE: live, GITHUB_OUTPUT: output, ...env } });
  return { out, code: run.status, said: `${run.stdout}${run.stderr}`, output: existsSync(output) ? Object.fromEntries(readFileSync(output, 'utf8').trimEnd().split('\n').map((line) => line.split('=', 2) as [string, string])) : null };
}
const quiet = { failed: '0', failed_mark: '', waiting: '0', waiting_mark: '', news: '0' };

test('はじめて載せる → 続けて走らせると、することが無い → 止めているあいだは、何もしない → 一覧が無ければ、1 で終わる', () => {
  const first = command(folder(), ['--first']);
  expect([first.code, first.output], first.said).toStrictEqual([0, { state: 'changed', ...quiet }]);
  const { maps } = mapIndexSchema.parse(JSON.parse(readFileSync(join(first.out, 'maps.json'), 'utf8')));
  expect(maps.map(({ name }) => name)).toStrictEqual(['試験の地図']);
  expect(readdirSync(first.out).toSorted()).toStrictEqual(['_headers', 'enemies', 'floors', 'make.json', 'maps.json', 'pictures', 'tiles', 'warps']);
  const same = command(first.out, []);
  expect([same.code, same.output, existsSync(join(same.out, 'maps.json'))], same.said).toStrictEqual([0, { state: 'same', ...quiet }, false]);
  const stopped = command(first.out, [], { FAKE_SITE: 'stopped' });
  expect([stopped.code, stopped.output], stopped.said).toStrictEqual([0, { state: 'stopped', ...quiet }]);
  const lost = command(folder(), []);
  expect([lost.code, lost.output]).toStrictEqual([1, null]);
  expect(lost.said).toContain('--first');
}, 120_000);
