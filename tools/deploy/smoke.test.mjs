import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { check, main, targetFromOutput, waitFor } from './smoke.mjs';

const C = 'a'.repeat(40);
const site = (over = {}) => async (url) => {
  const path = new URL(url).pathname;
  if (path === '/api/health') return over.health ?? Response.json({ status: 'ok', commit: C });
  return over.page ?? new Response('<!doctype html><div id="root"></div>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
};

test('載せた版で答えれば、通る', async () => {
  assert.equal(await check('https://x.example', C, site()), null);
});

test('前の版・違う形・画面でない答えは、理由つきで止める', async () => {
  assert.match(await check('https://x.example', C, site({ health: Response.json({ status: 'ok', commit: 'b'.repeat(40) }) })), /版が違う/);
  assert.match(await check('https://x.example', C, site({ health: Response.json({ status: 'ok' }) })), /版が違う/);
  assert.match(await check('https://x.example', C, site({ health: Response.json({ status: 'ng', commit: C }) })), /ok でない/);
  assert.match(await check('https://x.example', C, site({ health: new Response('x', { status: 503 }) })), /503/);
  assert.match(await check('https://x.example', C, site({ health: new Response('<html>') })), /JSON/);
  assert.match(await check('https://x.example', C, site({ page: new Response('{}', { headers: { 'content-type': 'application/json' } }) })), /HTML を返さなかった/);
  assert.match(await check('https://x.example', C, site({ page: new Response('<p>', { headers: { 'content-type': 'text/html' } }) })), /画面の根/);
});

test('wrangler の出力の記録から、載せた先を取り出す', () => {
  const lines = [
    JSON.stringify({ type: 'wrangler-session', version: 1 }),
    'not json',
    JSON.stringify({ type: 'deploy', version: 1, worker_name: 'w', targets: ['https://w.example.workers.dev'] }),
    '',
  ].join('\n');
  assert.equal(targetFromOutput(lines), 'https://w.example.workers.dev');
  assert.equal(targetFromOutput(JSON.stringify({ type: 'deploy', targets: ['w.example.workers.dev'] })), 'https://w.example.workers.dev');
  assert.equal(targetFromOutput(JSON.stringify({ type: 'deploy', targets: ['schedule: * * * * *'] })), null);
  assert.equal(targetFromOutput(JSON.stringify({ type: 'deploy', targets: [] })), null);
  assert.equal(targetFromOutput(''), null);
});

test('wrangler の出力の記録：載せた記録（type が deploy）だけを読み、2つあれば、あとのものを取る', () => {
  const line = (type, target) => JSON.stringify({ type, version: 1, targets: [target] });
  // 載せた記録でない行に、場所の形の値があっても、読まない
  assert.equal(targetFromOutput([line('deploy', 'https://a.example'), line('version-upload', 'https://other.example')].join('\n')), 'https://a.example');
  assert.equal(targetFromOutput(line('pages-deploy', 'https://other.example')), null);
  assert.equal(targetFromOutput([line('deploy', 'https://first.example'), line('deploy', 'https://last.example'), ''].join('\n')), 'https://last.example');
});

test('待って読み直す：合えば null。決めた回数まで合わなければ、最後の理由を返す', async () => {
  const B = 'b'.repeat(40);
  /** n 回めの /api/health から、今の版で答える（それまでは、前の版）。 */
  const turning = (n) => {
    const seen = { health: 0, page: 0 };
    const fetchFn = async (url) => {
      if (new URL(url).pathname === '/api/health') return Response.json({ status: 'ok', commit: ++seen.health >= n ? C : B });
      seen.page++;
      return new Response('<!doctype html><div id="root"></div>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
    };
    return { fetchFn, seen };
  };
  const lines = [];
  const late = turning(3);
  assert.equal(await waitFor('https://x.example', C, { waitMs: 0, tries: 5, fetchFn: late.fetchFn, log: (l) => lines.push(l) }), null);
  // 合ったら、そこで読むのをやめる
  assert.deepEqual(late.seen, { health: 3, page: 1 });
  assert.equal(lines.length, 3);
  assert.match(lines[2], /3 回め/);

  const never = turning(99);
  assert.match(await waitFor('https://x.example', C, { waitMs: 0, tries: 3, fetchFn: never.fetchFn, log: () => {} }), /版が違う/);
  assert.deepEqual(never.seen, { health: 3, page: 0 });
  // つながらないときも、理由を返す（null にしない）
  const down = async () => {
    throw new TypeError('fetch failed');
  };
  assert.match(await waitFor('https://x.example', C, { waitMs: 0, tries: 2, fetchFn: down, log: () => {} }), /読めなかった（TypeError）/);
});

test('道具を通す：引数が足りない・載せた先が読み取れないときは、2 で終わる（どこも読みに行かない）', () => {
  const tool = join(dirname(fileURLToPath(import.meta.url)), 'smoke.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'erd-smoke-'));
  const empty = join(dir, 'empty.ndjson');
  writeFileSync(empty, `${JSON.stringify({ type: 'deploy', version: 1, worker_name: 'www' })}\n`);
  for (const args of [[], ['--commit', C], ['--commit', 'main', '--url', 'https://x.example'], ['--commit', C, '--output', empty]]) {
    const r = spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /使い方/);
  }
});

test('道具：載せた版で答えれば 0。決めた回数まで合わなければ 1。使い方が違えば、読みに行かずに 2', async () => {
  const io = (fetchFn) => {
    const out = [];
    const err = [];
    return { out, err, opts: { fetchFn, tries: 2, waitMs: 0, log: (l) => out.push(l), error: (l) => err.push(l) } };
  };
  const ok = io(site());
  assert.equal(await main(['--commit', C, '--url', 'https://x.example/some/path'], ok.opts), 0);
  assert.deepEqual(ok.err, []);
  const old = io(async (url) => (new URL(url).pathname === '/api/health' ? Response.json({ status: 'ok', commit: 'b'.repeat(40) }) : new Response('x')));
  assert.equal(await main(['--commit', C, '--url', 'https://x.example'], old.opts), 1);
  assert.deepEqual(old.err, [`載せた先が、版 ${C.slice(0, 7)} で答えない：/api/health の版が違う（bbbbbbb）`]);
  assert.equal(old.out.length, 2);
  let asked = 0;
  const never = io(async () => {
    asked++;
    throw new Error('読みに行ってはいけない');
  });
  for (const args of [[], ['--commit', C], ['--commit', 'main', '--url', 'https://x.example'], ['--commit', C, '--url', 'not a url'], ['--commit', C, '--output', join(tmpdir(), 'erd-smoke-none', 'missing.ndjson')]]) {
    assert.equal(await main(args, never.opts), 2, args.join(' '));
  }
  assert.equal(asked, 0);
});
