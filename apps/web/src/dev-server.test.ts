import { isFileServingAllowed, resolveConfig } from 'vite';
import { expect, test } from 'vitest';

// このファイルの場所から、画面のフォルダと、リポジトリの根を作る（file: の URL を、ふつうの道に直す。Windows は、先頭の / を落とす）。
const dir = (rel: string) =>
  decodeURIComponent(new URL(rel, import.meta.url).pathname)
    .replace(/^\/([A-Za-z]:\/)/, '$1')
    .replace(/\/$/, '');
const web = dir('../');
const root = dir('../../../');

test('手元のサーバーが返すのは、画面のフォルダと根の node_modules だけ。サーバーのワークスペースと、秘密を置くファイルは返さない（DK-0029）', async () => {
  const config = await resolveConfig({ root: web, configFile: `${web}/vite.config.ts`, logLevel: 'silent' }, 'serve');
  // Vite が、手元のサーバーで、その道のファイルを返すかを決めるときの関数に、そのまま尋ねる。
  const served = (path: string) => isFileServingAllowed(config, path);

  // 返すもの
  expect(served(`${web}/src/main.tsx`)).toBe(true);
  expect(served(`${root}/node_modules/react/index.js`)).toBe(true);

  // リポジトリの、ほかの場所
  for (const p of ['Knowledge/README.md', 'apps/server/wrangler.jsonc', 'apps/server/.dev.vars', '.local/note.md', 'package.json']) {
    expect(served(`${root}/${p}`), p).toBe(false);
  }

  // 根の node_modules にある、サーバーのワークスペースへのリンクを通した道（Vite は、リンクを辿る前の道で決める）
  for (const p of ['wrangler.jsonc', 'package.json', 'src/api.ts', '.dev.vars', '.wrangler/state/v3/cache/x.sqlite']) {
    expect(served(`${root}/node_modules/@eliterundb/server/${p}`), p).toBe(false);
  }

  // 秘密を置くファイルは、返す場所の中にあっても返さない（Vite の既定の分も、残っている）
  for (const p of ['.dev.vars', '.dev.vars.local', '.wrangler/tmp/x.js', '.env', '.env.local', '.npmrc', '.yarnrc.yml', 'cert.pem', 'server.key', '.git/config']) {
    expect(served(`${web}/${p}`), p).toBe(false);
    expect(served(`${root}/node_modules/some-package/${p}`), p).toBe(false);
  }
});

test('Vite の既定の断る一覧は、全部、今の一覧に入っている（deny を書くと、既定が置き換わる。Vite を上げて既定が増えたら、ここで止まる）', async () => {
  const ours = await resolveConfig({ root: web, configFile: `${web}/vite.config.ts`, logLevel: 'silent' }, 'serve');
  const defaults = await resolveConfig({ root: web, configFile: false, logLevel: 'silent' }, 'serve');
  expect(defaults.server.fs.deny.length).toBeGreaterThan(0);
  for (const pattern of defaults.server.fs.deny) expect(ours.server.fs.deny, pattern).toContain(pattern);
});
