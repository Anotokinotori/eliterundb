// サーバーのコードの、SQL の書き方の決まりの試験。 node --test "apps/*/scripts/*.test.mjs"（npm run test:tools に入っている）
//
// 共有のデータ（D1）を書くコードは、`REPLACE` を使わない（DK-0068）。`REPLACE` は、重なった行を、消してから入れるので、
// その行を指す行（外部キーの `ON DELETE CASCADE`）が、一緒に消える（D1 で見た。apps/server/src/shared/db.test.ts）。
// 重なったら書き換える形は、`ON CONFLICT … DO UPDATE`。
//
// 管理者の操作の履歴（表 `admin_log`。DK-0075）は、入れるだけ。書き換える文・消す文を、サーバーのコードに、書かない。
// 通すのは、1つだけ：保存期間の過ぎた行の、Discord の番号の欄を、空にする文（下の `FORGET`。DK-0082）。字まで同じ文が、
// admin/log.ts に、1回だけあるときに、通す（条件を変えた文・ほかの欄も書き換える文・ほかのファイルに書いた文は、見つかる）。
// 履歴の表ごと消えるのは、週ごとの写しから戻すとき（DK-0091）だけ：今ある表を、名前を変数から入れた文で、どれも消し、写しの行を
// 入れ直す（写したあとの行は、無くなる）。表の名前を、文の字の中で、変数から入れて、書き換える・消す文は、決まった2つだけを通す
// （下の `BUILT_IN`。字まで同じ文が、決まったファイルに、1回だけ）。
//
// 公開する記録の表（DK-0125）を読み書きする文は、決まったファイル（下の `RECORD_FILES`）にだけ書く。だれにでも返す答えに使う文は、
// そのうちの records/shown.ts だけ（ほかのファイルの文は、本人か、管理者の操作のもの）。
//
// 見るのは、コードの中の、文の字面。見えないもの：
// - 組み立てた文（文の字を、`+` などでつないだもの・表の名前だけでなく、`DELETE FROM` などの語も、変数から入れたもの・`logSql`・`logItemSql`・
//   `logRecordSql`・`logRunnerSql` に渡す続きを、変数に入れて、別の所に書いた文）。
// - 重なったら書き換える形（`ON CONFLICT … DO UPDATE`）が、入れる文の始まりと、`;` をはさんで、離れているとき。
// - 文の途中に、SQL の注釈（`/* … */`・`-- …`）をはさんだ文（`UPDATE /* … */ admin_log`・`REPLACE /* … */ INTO` など。
//   語のあいだは、空白だけを見ている。上の `REPLACE` の見方も、同じ。下の試験が、見えないことを、留めている）。
// - 公開する記録の表の名前を、`FROM` の中で、かっこで囲んだ問い合わせ・引用符で囲んだ名前・`JOIN … ON` の条件の、どれかより後ろの
//   コンマに続けて書いた文。
// - 表を、じかに書き換える手作業（載せた先の画面・手元の道具）。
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

/** 表の名前を括る字（`"…"`・`'…'`・`` `…` ``・`[…]`。文字の中で、逆斜線を付けた形も）。あっても、無くても、同じ表。 */
const QUOTE = /[\\"'`[\]]*/.source;
/** 操作の履歴の表の名前（括った形・`main.` などを、前に付けた形も）。 */
const LOG_TABLE = `(?:${QUOTE}\\w+${QUOTE}\\s*\\.\\s*)?${QUOTE}admin_log(?!\\w)${QUOTE}`;
/**
 * 操作の履歴の表を、書き換える・消す・作り直す文。
 * - `UPDATE`・`DELETE FROM`・`REPLACE INTO`（`INSERT OR REPLACE INTO` も）・`DROP TABLE`・`ALTER TABLE … RENAME / DROP`。
 * - 重なったら書き換える形（`INSERT INTO … ON CONFLICT … DO UPDATE`）。入れる文と同じ文（`;` まで）に書いたもの。
 * - 履歴に入れる文を作る関数（`logSql`・`logItemSql`・`logRecordSql`・`logRunnerSql`）に渡す続きの中の、`ON CONFLICT`（履歴に入れる文は、重なりを、扱わない）。
 */
const REWRITES_LOG = new RegExp(
  [
    `UPDATE\\s+(?:OR\\s+\\w+\\s+)?${LOG_TABLE}`,
    `DELETE\\s+FROM\\s+${LOG_TABLE}`,
    `REPLACE\\s+INTO\\s+${LOG_TABLE}`,
    `INSERT\\s+(?:OR\\s+\\w+\\s+)?INTO\\s+${LOG_TABLE}[^;]*?\\bDO\\s+UPDATE\\b`,
    `log(?:Item|Record|Runner)?Sql\\([^;]*?\\bON\\s+CONFLICT\\b`,
    `DROP\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?${LOG_TABLE}`,
    `ALTER\\s+TABLE\\s+${LOG_TABLE}\\s+(?:RENAME|DROP)\\b`,
  ]
    .map((one) => `\\b(?:${one})`)
    .join('|'),
  'i',
);

await test('見方が、操作の履歴を、書き換える・消す文を見つけ、入れる文・読む文・ほかの表の文は、見つけない', () => {
  const found = [
    'UPDATE admin_log SET actor = ?',
    'update admin_log set at = 0',
    'UPDATE OR IGNORE admin_log SET at = 0',
    'DELETE FROM admin_log',
    'DELETE FROM admin_log WHERE at < ?',
    'delete  from\n admin_log',
    'DROP TABLE admin_log',
    'DROP TABLE IF EXISTS admin_log',
    'ALTER TABLE admin_log RENAME TO old_log',
    'ALTER TABLE admin_log DROP COLUMN actor',
    // 消してから入れる形。
    'REPLACE INTO admin_log (id, at) VALUES (1, 0)',
    'INSERT OR REPLACE INTO admin_log (id, at) VALUES (1, 0)',
    'insert or\n replace into admin_log (id) values (1)',
    // 重なったら書き換える形（同じ文の中）。
    'INSERT INTO admin_log (id, at) VALUES (1, 0) ON CONFLICT (id) DO UPDATE SET at = excluded.at',
    'INSERT INTO admin_log (id, at)\n  VALUES (1, 0)\n  ON CONFLICT (id) DO\n  UPDATE SET at = 0',
    'INSERT OR IGNORE INTO admin_log (id) VALUES (1) ON CONFLICT (id) DO UPDATE SET at = 0',
    // 履歴に入れる文を作る関数に渡す続きの中の、重なりの扱い。
    "const X = logSql('grant', `?3, NULL, NULL ON CONFLICT (id) DO UPDATE SET at = excluded.at`);",
    "logSql('grant', `?3, NULL, NULL WHERE true ON CONFLICT DO NOTHING`)",
    "const X = logItemSql('catalog-approve', `WHERE true ON CONFLICT (id) DO UPDATE SET at = excluded.at`);",
    "const X = logRecordSql('record-hide', `q.account_id`, `FROM records AS q ON CONFLICT DO NOTHING`);",
    "const X = logRunnerSql('runner-hide', `n.account_id`, `FROM runners AS n ON CONFLICT DO NOTHING`);",
    // 名前を括った形・前に、入れ物の名前を付けた形。
    'UPDATE "admin_log" SET at = 0',
    "UPDATE 'admin_log' SET at = 0",
    'UPDATE `admin_log` SET at = 0',
    'UPDATE \\`admin_log\\` SET at = 0',
    'UPDATE [admin_log] SET at = 0',
    'UPDATE main.admin_log SET at = 0',
    'DELETE FROM main.admin_log',
    'DELETE FROM "main"."admin_log" WHERE at < ?',
    'DELETE FROM main . [admin_log]',
    'REPLACE INTO "admin_log" (id) VALUES (1)',
    'INSERT INTO main.admin_log (id) VALUES (1) ON CONFLICT (id) DO UPDATE SET at = 0',
    'DROP TABLE "admin_log"',
    'DROP TABLE IF EXISTS main.admin_log',
    'ALTER TABLE `admin_log` RENAME COLUMN actor TO who',
    'ALTER TABLE main.admin_log DROP COLUMN actor',
  ];
  for (const text of found) assert.equal(REWRITES_LOG.test(text), true, text);
  const passed = [
    'INSERT INTO admin_log (at, actor) VALUES (?, ?)',
    "INSERT INTO admin_log (at, actor, action, account_id, discord_id, ends_at) SELECT ?1, ?2, 'grant', ?3, NULL, NULL",
    'INSERT INTO "admin_log" (at, actor) VALUES (?, ?)',
    'INSERT INTO main.admin_log (at, actor) VALUES (?, ?)',
    'SELECT id FROM admin_log ORDER BY id DESC',
    'SELECT COUNT(*) AS total FROM "admin_log"',
    'CREATE TABLE admin_log (id INTEGER PRIMARY KEY) STRICT',
    'ALTER TABLE admin_log ADD COLUMN note TEXT',
    'UPDATE accounts SET admitted_at = NULL',
    'DELETE FROM suspensions WHERE discord_id = ?',
    'DELETE FROM admin_logs',
    'UPDATE admin_log_archive SET at = 0',
    'UPDATE main.accounts SET admitted_at = NULL',
    'REPLACE INTO invitations (discord_id) VALUES (?)',
    '操作の履歴（admin_log）は、書き換えない',
    // ほかの表の、重なったら書き換える形（履歴に入れる文とは、別の文）。
    'INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES (?1, ?2, ?3) ON CONFLICT (discord_id) DO UPDATE SET ends_at = excluded.ends_at',
    "const A = `INSERT INTO admin_log (at) VALUES (?)`;\nconst B = `INSERT INTO suspensions (discord_id) VALUES (?) ON CONFLICT (discord_id) DO UPDATE SET ends_at = NULL`;",
    "const A = logSql('suspend', `NULL, ?3, ?4`);\nconst B = `INSERT INTO suspensions (discord_id) VALUES (?) ON CONFLICT (discord_id) DO UPDATE SET ends_at = NULL`;",
    "const A = logSql('invite', `NULL, ?3, NULL WHERE NOT EXISTS (SELECT 1 FROM invitations WHERE discord_id = ?3)`);\nconst B = `INSERT INTO invitations (discord_id, invited_at) VALUES (?, ?) ON CONFLICT (discord_id) DO NOTHING RETURNING discord_id`;",
    "export const logSql = (action, rest) => `INSERT INTO admin_log (at, actor, action, account_id, discord_id, ends_at) SELECT ?1, ?2, '${action}', ${rest}`;",
    "const A = logItemSql('catalog-cost', `WHERE true`);\nconst B = `INSERT INTO catalog_entries (kind) VALUES (?) ON CONFLICT (kind, key) DO UPDATE SET entry = excluded.entry`;",
  ];
  for (const text of passed) assert.equal(REWRITES_LOG.test(text), false, text);
});

await test('見方に、見えないもの：文の途中に、SQL の注釈をはさんだ文（見えるように直したら、頭の注釈と、DK-0075 も直す）', () => {
  const unseen = [
    'UPDATE /* 注釈 */ admin_log SET at = 0',
    'UPDATE/**/admin_log SET at = 0',
    'DELETE /* 注釈 */ FROM admin_log',
    'DELETE FROM /* 注釈 */ admin_log',
    'DELETE FROM -- 注釈\n admin_log',
    'DROP TABLE /* 注釈 */ admin_log',
    'REPLACE /* 注釈 */ INTO admin_log (id) VALUES (1)',
    'ALTER TABLE admin_log /* 注釈 */ DROP COLUMN actor',
  ];
  for (const text of unseen) assert.equal(REWRITES_LOG.test(text), false, text);
  // 消してから入れる書き方の見方も、同じ。
  for (const text of ['REPLACE /* 注釈 */ INTO a (id) VALUES (1)', 'UPDATE OR /* 注釈 */ REPLACE a SET id = 1', 'INSERT OR -- 注釈\n REPLACE /* 注釈 */ INTO a']) assert.equal(REPLACING.test(text), false, text);
  // 語の組のうち、どれか1つでも、空白だけで続いていれば、見える。
  assert.equal(REPLACING.test('INSERT OR /* 注釈 */ REPLACE INTO a (id) VALUES (1)'), true);
  // 注釈が、文の途中でなければ（前・後ろ）、見える。
  for (const text of ['/* 注釈 */ UPDATE admin_log SET at = 0', 'DELETE FROM admin_log /* 注釈 */', '-- 注釈\nDELETE FROM admin_log']) assert.equal(REWRITES_LOG.test(text), true, text);
});

/** 通す文：保存期間の過ぎた行の、番号の欄だけを、空にする（前後の逆引用符まで。文の後ろに、続きを足せないように）。 */
const FORGET = '`UPDATE admin_log SET discord_id = NULL WHERE discord_id IS NOT NULL AND at <= ?1`';
/** 通す文を、置いてよいファイル。 */
const FORGETS_IN = 'admin/log.ts';

/** 操作の履歴を書き換える・消す文があるか（通す文は、決まったファイルの、1回だけ、除いて見る）。 */
const rewritesLog = (name, text) => REWRITES_LOG.test(name === FORGETS_IN ? text.replace(FORGET, () => '') : text);

await test('通すのは、番号の欄を空にする、決まった1つの文だけ（決まったファイルに、1回だけ）', () => {
  const written = `const FORGET = ${FORGET};`;
  assert.equal(rewritesLog(FORGETS_IN, written), false);
  // ほかのファイル・2回目・字の違う文は、見つかる。
  assert.equal(rewritesLog('admin/measures.ts', written), true);
  assert.equal(rewritesLog(FORGETS_IN, `${written}\n${written}`), true);
  for (const other of [
    '`UPDATE admin_log SET discord_id = NULL`',
    '`UPDATE admin_log SET discord_id = NULL WHERE at <= ?1`',
    '`UPDATE admin_log SET discord_id = NULL WHERE discord_id IS NOT NULL AND at <= ?1 OR 1`',
    '`UPDATE admin_log SET discord_id = NULL, actor = NULL WHERE discord_id IS NOT NULL AND at <= ?1`',
    '`UPDATE admin_log SET account_id = NULL WHERE discord_id IS NOT NULL AND at <= ?1`',
    '`DELETE FROM admin_log WHERE at <= ?1`',
  ]) {
    assert.equal(rewritesLog(FORGETS_IN, `const A = ${other};`), true, other);
    assert.equal(rewritesLog(FORGETS_IN, `${written}\nconst A = ${other};`), true, other);
  }
});

await test('サーバーのコード（試験のほか）は、操作の履歴を、入れるだけ（ほかに書いてあるのは、番号の欄を空にする、決まった文だけ）', () => {
  const files = sources(src);
  const texts = files.map((file) => [relative(src, file).split('\\').join('/'), readFileSync(file, 'utf8')]);
  // 見るファイルが、ある（見方が、空振りしていない）。履歴に入れる文も、表を作る文も、入っている。
  assert.ok(texts.some(([name, text]) => name === 'admin/log.ts' && /INSERT INTO admin_log\b/.test(text)));
  assert.ok(texts.some(([name, text]) => name === 'shared/db.ts' && /CREATE TABLE admin_log\b/.test(text)));
  // 通す文も、いまのコードに、ある（無くなったら、この通し方も、消す）。
  assert.ok(texts.some(([name, text]) => name === FORGETS_IN && text.includes(FORGET)));
  assert.deepEqual(texts.filter(([name, text]) => rewritesLog(name, text)).map(([name]) => name), []);
});

/** 表の名前を、変数から入れて（`${…}`）、書き換える・消す・作り直す文。 */
const BUILT = new RegExp(`\\b(?:UPDATE\\s+(?:OR\\s+\\w+\\s+)?|DELETE\\s+FROM\\s+|REPLACE\\s+INTO\\s+|DROP\\s+TABLE\\s+(?:IF\\s+EXISTS\\s+)?|ALTER\\s+TABLE\\s+)(?:${QUOTE}\\w+${QUOTE}\\s*\\.\\s*)?${QUOTE}\\$\\{`, 'i');
/** 通す文（逆引用符まで）と、置いてよいファイル。 */
const BUILT_IN = {
  // 利用者ごとの入れ物の、写しを消す（表の名前は、同じファイルの、決まった並び。共有のデータではない）。
  'user/erasure.ts': '`DELETE FROM ${table}`',
  // 写しから戻すときに、今ある表を、消す（DK-0091）。
  'recovery/rebuild.ts': '`DROP TABLE "${name.replaceAll(\'"\', \'""\')}"`',
};
const built = (name, text) => BUILT.test(Object.hasOwn(BUILT_IN, name) ? text.replace(BUILT_IN[name], () => '') : text);

await test('見方が、表の名前を変数から入れて、書き換える・消す文を見つけ、入れる文・読む文・値を渡す文は、見つけない', () => {
  for (const text of ['`DELETE FROM ${table}`', '`delete from "${name}" WHERE id = 1`', '`UPDATE ${table} SET a = 1`', '`UPDATE OR IGNORE ${table} SET a = 1`', '`DROP TABLE ${name}`', '`DROP TABLE IF EXISTS [${name}]`', '`ALTER TABLE ${name} DROP COLUMN a`', '`REPLACE INTO ${name} (a) VALUES (1)`', '`DELETE FROM main.${name}`']) {
    assert.equal(BUILT.test(text), true, text);
  }
  for (const text of ['`INSERT INTO ${name} (a) VALUES (1)`', '`SELECT * FROM ${name}`', '`DELETE FROM sessions WHERE account_id = ${id}`', '`CREATE TABLE ${name} (id TEXT)`']) assert.equal(BUILT.test(text), false, text);
  // 決まった文も、ほかのファイル・2回目では、見つかる。
  for (const [name, text] of Object.entries(BUILT_IN)) {
    assert.equal(built(name, text), false, name);
    assert.equal(built('api.ts', text), true, name);
    assert.equal(built(name, `${text}\n${text}`), true, name);
  }
});

await test('サーバーのコード（試験と、試験の作り物のほか）で、表の名前を変数から入れて、書き換える・消す文は、決まった2つだけ', () => {
  const texts = sources(src).map((file) => [relative(src, file).split('\\').join('/'), readFileSync(file, 'utf8')]);
  for (const [name, text] of Object.entries(BUILT_IN)) assert.ok(texts.some(([file, code]) => file === name && code.includes(text)), name);
  // 作り物（`fake-*`）を、サーバーのコードが読まないことは、test-only.test.mjs が見る。
  assert.deepEqual(texts.filter(([name, text]) => !/(?:^|\/)fake-/.test(name) && built(name, text)).map(([name]) => name), []);
});

/** 公開する記録の表の名前（括った形・`main.` などを、前に付けた形も）。 */
const RECORD_TABLE = `(?:${QUOTE}\\w+${QUOTE}\\s*\\.\\s*)?${QUOTE}(?:runners|records|record_runners|record_requests|public_routes|public_route_versions|public_route_ids)(?![\\w/])`;
/** 公開する記録の表を、読み書きする・作る・消す文（`FROM`・`JOIN`・`INTO`・`UPDATE`・`TABLE` のすぐ後ろと、`FROM` のコンマの後ろの、表の名前）。 */
const RECORD_TABLES = new RegExp(`(?<!\\.)\\b(?:(?:FROM|JOIN)[\\s(]+|(?:INTO|UPDATE(?:\\s+OR\\s+\\w+)?|TABLE(?:\\s+IF(?:\\s+NOT)?\\s+EXISTS)?)\\s+|FROM\\s(?:[\\w\\s.]+,)+\\s*)${RECORD_TABLE}`, 'i');
/** その文を書いてよいファイル。足すときは、だれに返す・だれが呼ぶ文かを、見てから足す。 */
const RECORD_FILES = [
  // 表を作る。
  'shared/db.ts',
  // 管理者の道（承認・そのほかの操作・見る・番号の外れた人の一覧〔走者の名前〕）。
  'admin/numbers.ts',
  'records/approve.ts',
  'records/moderate.ts',
  'records/place.ts',
  'records/review.ts',
  'records/runners.ts',
  'records/src-place.ts',
  'records/src-link.ts',
  // 本人の道。
  'login/self.ts',
  'records/names.ts',
  'records/own.ts',
  'records/published.ts',
  'records/requests.ts',
  // 書く文に入れる条件。
  'records/rules.ts',
  // だれにでも返す答え。
  'records/shown.ts',
  // 消す・消す時刻をずらす（時刻で動く処理と、退会の取引が呼ぶ。返すのは、番号だけ）。
  'records/erase.ts',
  // 切ったものの記録の入れ直し（時刻で動く処理と、復元の支度が呼ぶ。読むのは、番号と時刻だけ）。
  'recovery/cuts.ts',
  // 前の時点に戻したあとの、当て直し（管理者の復元の道から。答えは、数だけ）。
  'recovery/records.ts',
];

await test('見方が、公開する記録の表の文を見つけ、ほかの文と、名前の似た表・ファイルの読み込み・ふつうのコードは、見つけない', () => {
  for (const text of ['SELECT id FROM records', 'select * from\n records as r', 'FROM a JOIN record_runners AS s', 'INSERT INTO runners (id)', 'UPDATE record_requests SET a = 1', 'DELETE FROM public_route_ids', 'CREATE TABLE public_routes (id)', 'FROM "records"', 'FROM main.records', 'FROM `public_route_versions`', 'FROM accounts, records', 'FROM accounts AS a, sessions AS s,\n runners AS r', 'FROM (records)', 'UPDATE OR IGNORE records SET a = 1', 'DROP TABLE IF EXISTS records', 'CREATE TABLE IF NOT EXISTS runners (id)']) assert.equal(RECORD_TABLES.test(text), true, text);
  for (const text of ["import { listOwn } from './records/own.ts';", "from '../records/shown.ts'", 'SELECT records FROM accounts', 'FROM records_old', 'const records = rowsOf(results)', 'FROM accounts', 'FROM accounts AS a, sessions AS s', 'SELECT a FROM accounts WHERE id = 1; const [a, records] = rows', 'Array.from(records)', 'Array.from(runners, (one) => one.id)', 'update(records)']) assert.equal(RECORD_TABLES.test(text), false, text);
});

await test('公開する記録の表の文は、決まったファイルにだけある', () => {
  const found = sources(src)
    .filter((file) => !file.split(/[\\/]/).at(-1).startsWith('fake-') && RECORD_TABLES.test(readFileSync(file, 'utf8')))
    .map((file) => relative(src, file).split('\\').join('/'));
  assert.deepEqual(found.sort(), [...RECORD_FILES].sort());
});
