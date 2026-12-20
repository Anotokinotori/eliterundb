// サーバーのコードの、SQL の書き方の決まりの試験。 node --test "apps/*/scripts/*.test.mjs"（npm run test:tools に入っている）
//
// 共有のデータ（D1）を書くコードは、`REPLACE` を使わない（DK-0068）。`REPLACE` は、重なった行を、消してから入れるので、
// その行を指す行（外部キーの `ON DELETE CASCADE`）が、一緒に消える（D1 で見た。apps/server/src/shared/db.test.ts）。
// 重なったら書き換える形は、`ON CONFLICT … DO UPDATE`。
//
// 管理者の操作の履歴（表 `admin_log`。DK-0075）は、入れるだけ。書き換える文・消す文を、サーバーのコードに、書かない。
// 見るのは、コードの中の、文の字面（組み立てた文・表を、じかに書き換える手作業は、見えない）。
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

/** 操作の履歴の表を、書き換える・消す・作り直す文（`UPDATE`・`DELETE FROM`・`DROP TABLE`・`ALTER TABLE … RENAME / DROP`）。 */
const REWRITES_LOG = /\b(?:UPDATE\s+(?:OR\s+\w+\s+)?admin_log\b|DELETE\s+FROM\s+admin_log\b|DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?admin_log\b|ALTER\s+TABLE\s+admin_log\s+(?:RENAME|DROP)\b)/i;

await test('見方が、操作の履歴を、書き換える・消す文を見つけ、入れる文・読む文・ほかの表の文は、見つけない', () => {
  for (const text of ['UPDATE admin_log SET actor = ?', 'update admin_log set at = 0', 'UPDATE OR IGNORE admin_log SET at = 0', 'DELETE FROM admin_log', 'DELETE FROM admin_log WHERE at < ?', 'delete  from\n admin_log', 'DROP TABLE admin_log', 'DROP TABLE IF EXISTS admin_log', 'ALTER TABLE admin_log RENAME TO old_log', 'ALTER TABLE admin_log DROP COLUMN actor']) {
    assert.equal(REWRITES_LOG.test(text), true, text);
  }
  for (const text of ['INSERT INTO admin_log (at, actor) VALUES (?, ?)', 'SELECT id FROM admin_log ORDER BY id DESC', 'CREATE TABLE admin_log (id INTEGER PRIMARY KEY) STRICT', 'ALTER TABLE admin_log ADD COLUMN note TEXT', 'UPDATE accounts SET admitted_at = NULL', 'DELETE FROM suspensions WHERE discord_id = ?', 'DELETE FROM admin_logs', '操作の履歴（admin_log）は、書き換えない']) {
    assert.equal(REWRITES_LOG.test(text), false, text);
  }
});

await test('サーバーのコード（試験のほか）は、操作の履歴を、入れるだけ（書き換える文・消す文を、書いていない）', () => {
  const files = sources(src);
  const texts = files.map((file) => [relative(src, file).split('\\').join('/'), readFileSync(file, 'utf8')]);
  // 見るファイルが、ある（見方が、空振りしていない）。履歴に入れる文も、表を作る文も、入っている。
  assert.ok(texts.some(([name, text]) => name === 'admin/log.ts' && /INSERT INTO admin_log\b/.test(text)));
  assert.ok(texts.some(([name, text]) => name === 'shared/db.ts' && /CREATE TABLE admin_log\b/.test(text)));
  assert.deepEqual(texts.filter(([, text]) => REWRITES_LOG.test(text)).map(([name]) => name), []);
});
