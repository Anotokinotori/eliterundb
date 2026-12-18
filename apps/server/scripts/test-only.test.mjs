// サーバーのコードの、試験のための作り物の置き方の試験。 node --test "apps/*/scripts/*.test.mjs"（npm run test:tools に入っている）
//
// 試験のための作り物（ファイルの名前が `fake-` で始まるもの。DK-0071）は、試験（`*.test.ts`）だけが、読み込む。
// 試験のほかのコードが読み込むと、Worker に載る（外の相手の作り物が、本番で動く）。
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

/** 作り物のファイルを読み込む書き方（`from '…/fake-….ts'`・`import('…/fake-….ts')`・`import '…/fake-….ts'`）。 */
const IMPORTS_FAKE = /(?:\bfrom\s*|\bimport\s*\(?\s*)['"][^'"]*\bfake-[^'"/]*['"]/;

function sources(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sources(path));
    else if (name.endsWith('.ts')) out.push(path);
  }
  return out;
}

await test('見方が、作り物を読み込む書き方を見つけ、ほかの書き方は、見つけない', () => {
  for (const text of ["import { fakeDiscord } from './fake-discord.ts';", "import { fakeDiscord } from './login/fake-discord.ts';", 'import type { FakeDiscord } from "../login/fake-discord.ts";', "const m = await import('./fake-discord.ts');", "import './fake-discord.ts';", "export * from './fake-discord.ts';", "import {\n  fakeDiscord,\n} from './fake-discord.ts';"]) {
    assert.equal(IMPORTS_FAKE.test(text), true, text);
  }
  for (const text of ["import { identify } from './discord.ts';", '// 試験は、login/fake-discord.ts を使う。', "const name = 'fake-discord';", "import { fake } from './fakery.ts';", "throw new Error('fake discord: unexpected request');", "import { x } from './fake-dir/real.ts';"]) {
    assert.equal(IMPORTS_FAKE.test(text), false, text);
  }
});

await test('作り物（fake-*.ts）を読み込むのは、試験（*.test.ts）だけ', () => {
  const files = sources(src);
  const names = files.map((file) => relative(src, file).split('\\').join('/'));
  // 見るファイルが、ある（見方が、空振りしていない）。作り物も、Worker の入口も、入っている。
  for (const name of ['index.ts', 'api.ts', 'login/sign-in.ts', 'login/fake-discord.ts']) assert.ok(names.includes(name), name);
  const fakes = files.filter((file) => basename(file).startsWith('fake-'));
  assert.ok(fakes.length > 0);
  // 作り物を読み込む試験が、ある（見方が、今の書き方を、拾えている）。
  const importing = files.filter((file) => IMPORTS_FAKE.test(readFileSync(file, 'utf8'))).map((file) => relative(src, file).split('\\').join('/'));
  assert.ok(importing.includes('api-login.test.ts'), importing.join(' '));
  assert.deepEqual(importing.filter((name) => !name.endsWith('.test.ts')), []);
});
