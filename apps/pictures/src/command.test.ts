import { pictureFilesOf, picturePath } from '@eliterundb/domain';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, test } from 'vitest';
import { readList } from './make.ts';

// 命令そのものを、別のプロセスで走らせる（DK-0105・DK-0123）。毎週の実行と、同じ打ち方。通信だけを、作り物にする（fake-fetch.ts）。

const folders: string[] = [];
const folder = (): string => {
  const made = mkdtempSync(join(tmpdir(), 'pictures-command-'));
  folders.push(made);
  return made;
};
afterEach(() => {
  for (const one of folders.splice(0)) rmSync(one, { recursive: true, force: true });
});

/** 取得元に、絵のあるもの：縦長の絵のあるキャラ1人と、武器1つ。ほかの、はじめの表の絵は、無い、と答えさせる（速く済ませる）。 */
const face = CATALOG_BASE.map(({ icon }) => icon).find((icon) => pictureFilesOf(icon).some(({ form }) => form === 'tall')) ?? '';
const weapon = CATALOG_BASE.map(({ icon }) => icon).find((icon) => icon.startsWith('UI_EquipIcon_')) ?? '';
const files = [...pictureFilesOf(face), ...pictureFilesOf(weapon)];
const ICONS = [...new Set(files.map(({ name }) => name))].join();

/** 命令を、1度走らせる。`live`：置き場所に、今、載っているもののフォルダ。 */
function command(live: string, args: readonly string[], env: Record<string, string> = {}) {
  const [out, output] = [join(folder(), 'dist'), join(folder(), 'output')];
  const run = spawnSync(process.execPath, ['--import', new URL('./fake-fetch.ts', import.meta.url).href, fileURLToPath(new URL('./main.ts', import.meta.url)), '--site', 'http://localhost:8280', '--out', out, ...args], { encoding: 'utf8', env: { ...process.env, FAKE_LIVE: live, FAKE_ICONS: ICONS, GITHUB_OUTPUT: output, ...env } });
  return { out, code: run.status, said: `${run.stdout}${run.stderr}`, output: existsSync(output) ? readFileSync(output, 'utf8') : null };
}

test('はじめて載せる → 続けて走らせると、することが無い（無い絵は、同じ印）→ 止めているあいだは、何もしない → 一覧が無ければ、1 で終わる', () => {
  const first = command(folder(), ['--first']);
  expect(first.code, first.said).toBe(0);
  expect(first.output).toMatch(/^state=changed\nfailed=[1-9]\d*\nfailed_mark=[0-9a-f]{6}\n$/);
  expect(Object.keys(readList(JSON.parse(readFileSync(join(first.out, 'list.json'), 'utf8')))?.files ?? {}).toSorted()).toStrictEqual(files.map(picturePath).toSorted());
  const same = command(first.out, []);
  expect([same.code, same.output, existsSync(join(same.out, 'list.json'))], same.said).toStrictEqual([0, first.output?.replace('changed', 'same'), false]);
  const stopped = command(first.out, [], { FAKE_SITE: 'stopped' });
  expect([stopped.code, stopped.output], stopped.said).toStrictEqual([0, 'state=stopped\nfailed=0\nfailed_mark=\n']);
  const lost = command(folder(), []);
  expect([lost.code, lost.output]).toStrictEqual([1, null]);
  expect(lost.said).toContain('--first');
}, 120_000);
