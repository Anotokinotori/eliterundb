import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deployArgs, mask, publicLines } from './publish.mjs';

const ESC = String.fromCharCode(27);

test('伏せる：載せた先の場所・メールアドレス・32桁の番号', () => {
  assert.equal(mask('  https://www.some-name.workers.dev'), '  （載せた先）');
  assert.equal(mask('v1-www.some-name.workers.dev と WWW.Some-Name.Workers.Dev'), '（載せた先） と （載せた先）');
  assert.equal(mask('associated with the email someone@example.com.'), 'associated with the email （メールアドレス）');
  assert.equal(mask('(/accounts/0123456789abcdef0123456789abcdef/workers/scripts/www)'), '(/accounts/（番号）/workers/scripts/www)');
  // 版の番号（UUID の形・40桁）は、伏せない。
  assert.equal(mask('Current Version ID: 01234567-89ab-cdef-0123-456789abcdef'), 'Current Version ID: 01234567-89ab-cdef-0123-456789abcdef');
});

test('出す行：決めた形の行だけ。ほかは、数だけ', () => {
  const text = [
    `${ESC}[33m ⛅️ wrangler 4.169.1${ESC}[39m`,
    '───────────────',
    'Total Upload: 62.23 KiB / gzip: 15.89 KiB',
    'Your Worker has access to the following bindings:',
    'Binding                      Resource',
    'env.COMMIT ("(hidden)")      Environment Variable',
    'Uploaded www (2.31 sec)',
    'Deployed www triggers (0.52 sec)',
    '  https://www.some-name.workers.dev',
    'Current Version ID: 01234567-89ab-cdef-0123-456789abcdef',
    '',
  ].join('\r\n');
  assert.deepEqual(publicLines(text), {
    lines: ['Total Upload: 62.23 KiB / gzip: 15.89 KiB', 'Uploaded www (2.31 sec)', 'Deployed www triggers (0.52 sec)', 'Current Version ID: 01234567-89ab-cdef-0123-456789abcdef'],
    hidden: 6,
  });
});

test('エラーの行と、そのすぐ下の字下げした説明は出す。そのあとの、アカウントの表は出さない', () => {
  const text = [
    '✘ [ERROR] A request to the Cloudflare API (/accounts/0123456789abcdef0123456789abcdef/workers/scripts/www) failed.',
    '',
    '  Authentication error [code: 10000]',
    '',
    '👋 You are logged in with an User API Token, associated with the email someone@example.com.',
    '┌──────────────────────────┬──────────────────────────────────┐',
    "│ Someone@example.com's Account │ 0123456789abcdef0123456789abcdef │",
    '  字下げした行でも、説明が切れたあとは出さない',
  ].join('\n');
  const { lines, hidden } = publicLines(text);
  assert.deepEqual(lines, ['✘ [ERROR] A request to the Cloudflare API (/accounts/（番号）/workers/scripts/www) failed.', '  Authentication error [code: 10000]']);
  assert.equal(hidden, 4);
  assert.ok(!lines.join('\n').includes('example.com'));
});

test('説明の中のメールアドレスと場所も、伏せる', () => {
  const { lines } = publicLines('▲ [WARNING] something\n\n  see https://www.some-name.workers.dev or ask someone@example.com\n');
  assert.deepEqual(lines, ['▲ [WARNING] something', '  see （載せた先） or ask （メールアドレス）']);
});

test('wrangler に渡す引数：組み立て直さず、版の番号を渡す', () => {
  const sha = 'a'.repeat(40);
  assert.deepEqual(deployArgs(sha, false), ['deploy', 'dist/index.js', '--no-bundle', '--var', `COMMIT:${sha}`]);
  assert.deepEqual(deployArgs(sha, true), ['deploy', 'dist/index.js', '--no-bundle', '--var', `COMMIT:${sha}`, '--dry-run']);
});
