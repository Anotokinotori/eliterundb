import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check, targetFromOutput } from './smoke.mjs';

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
