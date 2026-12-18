// サーバーのコードの、SQL の書き方の決まりの試験。 node --test "apps/*/scripts/*.test.mjs"（npm run test:tools に入っている）
//
// 共有のデータ（D1）を書くコードは、`REPLACE` を使わない（DK-0068）。`REPLACE` は、重なった行を、消してから入れるので、
// その行を指す行（外部キーの `ON DELETE CASCADE`）が、一緒に消える（D1 で見た。apps/server/src/shared/db.test.ts）。
// 重なったら書き換える形は、`ON CONFLICT … DO UPDATE`。
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

/** 重なった行を、消してから入れる書き方（`INSERT OR REPLACE`・`UPDATE OR REPLACE`・`REPLACE INTO`・`ON CONFLICT REPLACE`）。 */
const REPLACING = /\b(?:OR\s+REPLACE|REPLACE\s+INTO|CONFLICT\s+REPLACE)\b/i;

function sources(dir) {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sources(path));
    else if (name.endsWith('.ts') && !name.endsWith('.test.ts') && !name.endsWith('.d.ts')) out.push(path);
  }
  return out;
}

await test('見方が、消してから入れる書き方を見つけ、ほかの書き方（文字の置き換え・重なったら書き換える形）は、見つけない', () => {
  for (const text of ['INSERT OR REPLACE INTO a (id) VALUES (1)', 'insert or replace into a (id) values (1)', 'INSERT OR\n  REPLACE INTO a', 'REPLACE INTO a (id) VALUES (1)', 'UPDATE OR REPLACE a SET id = 1', 'id INTEGER PRIMARY KEY ON CONFLICT REPLACE']) {
    assert.equal(REPLACING.test(text), true, text);
  }
  for (const text of ["text.replace(/a/g, 'b')", "text.replaceAll('+', '-')", 'INSERT INTO a (id) VALUES (1) ON CONFLICT (id) DO UPDATE SET id = excluded.id', 'SELECT replace(body, 1, 2) FROM a', '`REPLACE` を使わない', 'INSERT OR IGNORE INTO a (id) VALUES (1)']) {
    assert.equal(REPLACING.test(text), false, text);
  }
});

await test('サーバーのコード（試験のほか）は、消してから入れる書き方を、使わない', () => {
  const files = sources(src);
  // 見るファイルが、ある（見方が、空振りしていない）。共有のデータを書くコードも、入っている。
  const names = files.map((file) => relative(src, file).split('\\').join('/'));
  for (const name of ['api.ts', 'shared/db.ts', 'login/session.ts', 'user/sync-store.ts']) assert.ok(names.includes(name), name);
  const found = files.filter((file) => REPLACING.test(readFileSync(file, 'utf8'))).map((file) => relative(src, file));
  assert.deepEqual(found, []);
});
