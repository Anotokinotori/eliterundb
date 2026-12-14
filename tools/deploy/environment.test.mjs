import assert from 'node:assert/strict';
import { test } from 'node:test';
import { environmentExists } from './environment.mjs';

/** 鍵つきの要求と、鍵なしの要求に、決めた番号で答える（0 は、つながらない）。 */
function fake(withToken, without) {
  const seen = [];
  const fetchFn = async (url, init) => {
    const authed = 'authorization' in init.headers;
    seen.push([url, authed]);
    const status = authed ? withToken : without;
    if (status === 0) throw new Error('つながらない');
    return { status };
  };
  return { fetchFn, seen };
}
const ask = (f, token = 't') => environmentExists({ api: 'https://api.example', repository: 'o/r', environment: 'verification', token, fetchFn: f.fetchFn });

test('鍵つきで 200 なら、ある（鍵なしでは読まない）', async () => {
  const f = fake(200, 500);
  assert.equal(await ask(f), true);
  assert.deepEqual(f.seen, [['https://api.example/repos/o/r/environments/verification', true]]);
});

test('鍵つきで読めなくても、鍵なしで 200 なら、ある', async () => {
  for (const code of [401, 403, 404, 429, 500, 0]) assert.equal(await ask(fake(code, 200)), true, String(code));
});

test('どちらかが 404 で、200 が無ければ、無い', async () => {
  assert.equal(await ask(fake(404, 404)), false);
  assert.equal(await ask(fake(403, 404)), false);
  assert.equal(await ask(fake(404, 403)), false);
  assert.equal(await ask(fake(404, 0)), false);
});

test('あるとも無いとも読めないときは、止まる（無いことにしない）', async () => {
  for (const [a, b] of [[403, 403], [500, 429], [0, 0], [401, 500]]) await assert.rejects(ask(fake(a, b)), /GitHub が/, `${a} ${b}`);
});

test('鍵が無ければ、鍵なしだけで読む', async () => {
  const f = fake(200, 404);
  assert.equal(await ask(f, ''), false);
  assert.deepEqual(f.seen.map((s) => s[1]), [false]);
});
