import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pickDeployed, readDeployed } from './deployed.mjs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

test('いちばん新しい状態が成功の、最初の1つを選ぶ（待ち・失敗は飛ばす。前のものは inactive）', async () => {
  const states = { 3: 'waiting', 2: 'failure', 1: 'success', 0: 'inactive' };
  const list = [{ id: 3, sha: C }, { id: 2, sha: B }, { id: 1, sha: A }, { id: 0, sha: B }];
  assert.equal(await pickDeployed(list, (id) => states[id]), A);
});

test('成功が1つも無ければ none。記録が無くても none', async () => {
  assert.equal(await pickDeployed([{ id: 1, sha: A }], () => 'inactive'), 'none');
  assert.equal(await pickDeployed([], () => 'success'), 'none');
});

test('成功の記録の版が、40桁の番号でなければ、止まる', async () => {
  await assert.rejects(pickDeployed([{ id: 1, sha: 'main' }], () => 'success'));
});

test('GitHub から読む：環境で絞って読み、状態は、いちばん新しい1つだけを読む', async () => {
  const seen = [];
  const fetchFn = async (url, init) => {
    seen.push([url, init.headers.authorization]);
    if (url.includes('/statuses')) return { status: 200, json: async () => [{ state: url.includes('/deployments/7/') ? 'in_progress' : 'success' }] };
    return { status: 200, json: async () => [{ id: 7, sha: B }, { id: 5, sha: A }] };
  };
  const sha = await readDeployed({ api: 'https://api.example', repository: 'o/r', environment: 'production', token: 't', fetchFn });
  assert.equal(sha, A);
  assert.deepEqual(seen.map((s) => s[0]), [
    'https://api.example/repos/o/r/deployments?environment=production&per_page=100',
    'https://api.example/repos/o/r/deployments/7/statuses?per_page=1',
    'https://api.example/repos/o/r/deployments/5/statuses?per_page=1',
  ]);
  assert.ok(seen.every((s) => s[1] === 'Bearer t'));
});

test('GitHub から読む：200 でない答え・一覧でない答えは、none にせず、止まる', async () => {
  await assert.rejects(readDeployed({ api: 'https://api.example', repository: 'o/r', environment: 'production', fetchFn: async () => ({ status: 403, json: async () => ({}) }) }), /403/);
  await assert.rejects(readDeployed({ api: 'https://api.example', repository: 'o/r', environment: 'production', fetchFn: async () => ({ status: 200, json: async () => ({ message: 'x' }) }) }), /一覧でない/);
});
