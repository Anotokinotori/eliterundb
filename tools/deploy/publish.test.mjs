import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deployArgs, main, mask, outcome, publicLines } from './publish.mjs';

const ESC = String.fromCharCode(27);

test('伏せる：載せた先の場所・メールアドレス・32桁の番号・線で区切った番号', () => {
  assert.equal(mask('  https://www.some-name.workers.dev'), '  （載せた先）');
  assert.equal(mask('v1-www.some-name.workers.dev と WWW.Some-Name.Workers.Dev'), '（載せた先） と （載せた先）');
  assert.equal(mask('associated with the email someone@example.com.'), 'associated with the email （メールアドレス）');
  assert.equal(mask('(/accounts/0123456789abcdef0123456789abcdef/workers/scripts/www)'), '(/accounts/（番号）/workers/scripts/www)');
  assert.equal(mask("  binding 'DB' of type 'd1' references 01234567-89ab-cdef-0123-456789abcdef (01234567-89AB-CDEF-0123-456789ABCDEF)"), "  binding 'DB' of type 'd1' references （番号） (（番号）)");
  assert.equal(mask('0123456789ABCDEF0123456789ABCDEF と 0123456789abcdef0123456789abcdef'), '（番号） と （番号）');
  // 前や後ろに、`_` や、URL の中の書き方が付いていても、伏せる。
  assert.equal(mask('id_0123456789abcdef0123456789abcdef?a=%220123456789abcdef0123456789abcdef%22'), 'id_（番号）?a=%22（番号）%22');
  assert.equal(mask('db_01234567-89ab-cdef-0123-456789abcdef_x?a=%2201234567-89ab-cdef-0123-456789abcdef%22'), 'db_（番号）_x?a=%22（番号）%22');
  // 載せた版の番号の行と、40桁の版は、伏せない。版の番号の行でも、ほかのものは伏せる。
  assert.equal(mask('Current Version ID: 01234567-89ab-cdef-0123-456789abcdef'), 'Current Version ID: 01234567-89ab-cdef-0123-456789abcdef');
  assert.equal(mask('not a Current Version ID: 01234567-89ab-cdef-0123-456789abcdef'), 'not a Current Version ID: （番号）');
  assert.equal(mask('Version ID: 01234567-89ab-cdef-0123-456789abcdef'), 'Version ID: （番号）');
  for (const said of [`commit ${'a1'.repeat(20)}`, `commit_${'a1'.repeat(20)}`, `%22${'a1'.repeat(20)}%22`]) assert.equal(mask(said), said);
  assert.equal(mask('Current Version ID: 0123456789abcdef0123456789abcdef someone@example.com'), 'Current Version ID: （番号） （メールアドレス）');
});

test('出す行：決めた形の行だけ。ほかは、数だけ', () => {
  const text = [
    `${ESC}[33m ⛅️ wrangler 4.171.0${ESC}[39m`,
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

test('終了コード：wrangler の終了コードを、そのまま返す。走らせられなかった・合図で止まったときは 1', () => {
  assert.deepEqual(outcome({ status: 0 }, false), { code: 0, line: '載せ終えた。' });
  assert.deepEqual(outcome({ status: 0 }, true), { code: 0, line: '試しに走らせた（載せていない）。' });
  assert.deepEqual(outcome({ status: 1 }, false), { code: 1, line: '載せられなかった（終了コード 1）。' });
  assert.equal(outcome({ status: 7 }, true).code, 7);
  for (const r of [{ status: null, signal: 'SIGTERM' }, { status: null, error: new Error('x') }, {}, undefined]) {
    assert.deepEqual(outcome(r, false), { code: 1, line: '載せられなかった（終了コード 1）。' });
  }
});

test('試しに走らせるときの行（--dry-run: exiting now.）は、出す行に残る', () => {
  const r = publicLines(['Total Upload: 62.37 KiB / gzip: 15.95 KiB', 'Your Worker has access to the following bindings:', '--dry-run: exiting now.', ''].join('\n'));
  assert.deepEqual(r.lines, ['Total Upload: 62.37 KiB / gzip: 15.95 KiB', '--dry-run: exiting now.']);
  assert.equal(r.hidden, 1);
});

test('道具を通す：版の書き方が決まった形でなければ、wrangler を走らせずに 2 で終わる', () => {
  const tool = join(dirname(fileURLToPath(import.meta.url)), 'publish.mjs');
  for (const args of [[], ['--commit'], ['--commit', 'main'], ['--commit', 'A'.repeat(40)], ['--dry-run']]) {
    const r = spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /使い方/);
  }
});

test('道具：通す道具を、決めた引数で走らせ、その終了コードで終わる（出力は、決めた形の行だけ）', () => {
  const sha = 'a'.repeat(40);
  const io = (result) => {
    const out = [];
    const err = [];
    const calls = [];
    const spawn = (...a) => {
      calls.push(a);
      return result;
    };
    return { out, err, calls, opts: { spawn, log: (l) => out.push(l), error: (l) => err.push(l) } };
  };
  const ok = io({ status: 0, stdout: 'Total Upload: 1.00 KiB / gzip: 0.50 KiB\nsomeone@example.com の何か\n', stderr: '' });
  assert.equal(main(['--commit', sha], ok.opts), 0);
  assert.deepEqual(ok.out, ['Total Upload: 1.00 KiB / gzip: 0.50 KiB', '（ほかの 1 行は、公開の記録に出していない）', '載せ終えた。']);
  assert.equal(ok.calls.length, 1);
  assert.equal(ok.calls[0][0], process.execPath);
  assert.match(ok.calls[0][1][0].replaceAll('\\', '/'), /\/apps\/server\/scripts\/wrangler\.mjs$/);
  assert.deepEqual(ok.calls[0][1].slice(1), ['deploy', 'dist/index.js', '--no-bundle', '--var', `COMMIT:${sha}`]);
  const dry = io({ status: 0, stdout: '--dry-run: exiting now.\n', stderr: '' });
  assert.equal(main(['--commit', sha, '--dry-run'], dry.opts), 0);
  assert.equal(dry.calls[0][1].at(-1), '--dry-run');
  assert.equal(dry.out.at(-1), '試しに走らせた（載せていない）。');
  const failed = io({ status: 3, stdout: '', stderr: '✘ [ERROR] 何かが違う\n' });
  assert.equal(main(['--commit', sha], failed.opts), 3);
  assert.deepEqual(failed.out, ['✘ [ERROR] 何かが違う', '載せられなかった（終了コード 3）。']);
  const broken = io({ status: null, error: new Error('x'), stdout: '', stderr: '' });
  assert.equal(main(['--commit', sha], broken.opts), 1);
  assert.match(broken.err.join(), /走らせられなかった/);
  const usage = io({ status: 0 });
  assert.equal(main(['--commit', 'main'], usage.opts), 2);
  assert.equal(usage.calls.length, 0);
});
