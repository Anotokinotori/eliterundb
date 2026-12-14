import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readEnvironment, ruleProblems } from './environment.mjs';

/** 決まりの付いた環境（出せる枝を名前で決め、承認する人が1人いる）。 */
const good = (over = {}) => ({
  name: 'production',
  can_admins_bypass: false,
  protection_rules: [{ type: 'required_reviewers', reviewers: [{ type: 'User' }] }, { type: 'branch_policy' }],
  deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
  ...over,
});
const MAIN = [{ name: 'main', type: 'branch' }];

test('出せる枝：main だけ、と名前で決めてあれば、足りている', () => {
  assert.deepEqual(ruleProblems(good(), MAIN), []);
  assert.deepEqual(ruleProblems(good(), [{ name: 'main' }]), []);
  // 守られた枝だけ、という決め方も通す
  assert.deepEqual(ruleProblems(good({ deployment_branch_policy: { protected_branches: true, custom_branch_policies: false } })), []);
});

test('出せる枝：決まりが無い・どの枝も通す・main のほかも通す・一覧が読めていない、は足りない', () => {
  assert.match(ruleProblems(good({ deployment_branch_policy: null })).join(), /決まりが、付いていない/);
  assert.match(ruleProblems({}).join(), /決まりが、付いていない/);
  assert.match(ruleProblems(undefined).join(), /決まりが、付いていない/);
  assert.match(ruleProblems(good({ deployment_branch_policy: { protected_branches: false, custom_branch_policies: false } })).join(), /どの枝も通す/);
  for (const list of [[], [{ name: 'main', type: 'branch' }, { name: 'release/*', type: 'branch' }], [{ name: '*', type: 'branch' }], [{ name: 'main', type: 'tag' }], [{ name: 'mai*', type: 'branch' }], undefined, null]) {
    assert.match(ruleProblems(good(), list).join(), /main だけになっていない/, JSON.stringify(list));
  }
});

test('承認（--reviewers）：承認する人がいて、管理者が飛ばせないこと。付けなければ、見ない', () => {
  const none = good({ protection_rules: [{ type: 'branch_policy' }] });
  assert.deepEqual(ruleProblems(none, MAIN), []);
  assert.match(ruleProblems(none, MAIN, { reviewers: true }).join(), /承認する人が、付いていない/);
  assert.match(ruleProblems(good({ protection_rules: [{ type: 'required_reviewers', reviewers: [] }] }), MAIN, { reviewers: true }).join(), /承認する人/);
  assert.match(ruleProblems(good({ protection_rules: undefined }), MAIN, { reviewers: true }).join(), /承認する人/);
  for (const v of [true, undefined, null]) assert.match(ruleProblems(good({ can_admins_bypass: v }), MAIN, { reviewers: true }).join(), /管理者が、承認を飛ばせる/, String(v));
  assert.deepEqual(ruleProblems(good(), MAIN, { reviewers: true }), []);
  // 足りない所は、全部を並べる
  assert.equal(ruleProblems({ can_admins_bypass: true }, undefined, { reviewers: true }).length, 3);
});

/**
 * 鍵つきの要求と、鍵なしの要求に、決めた番号で答える（0 は、つながらない）。
 * env：環境の設定の答え。policies：出せる枝の一覧の答え（番号を変えるときは、{ status } を渡す）。
 */
function fake(withToken, without, env = good(), policies = { total_count: 1, branch_policies: MAIN }) {
  const seen = [];
  const fetchFn = async (url, init) => {
    const authed = 'authorization' in init.headers;
    seen.push([url.replace('https://api.example/repos/o/r/', ''), authed]);
    const isList = url.includes('/deployment-branch-policies');
    const status = isList && policies.status !== undefined ? policies.status : authed ? withToken : without;
    if (status === 0) throw new Error('つながらない');
    return { status, json: async () => (isList ? policies : env) };
  };
  return { fetchFn, seen };
}
const ask = (f, over = {}) => readEnvironment({ api: 'https://api.example', repository: 'o/r', environment: 'verification', token: 't', fetchFn: f.fetchFn, ...over });

test('鍵つきで 200 なら、ある（鍵なしでは読まない）。出せる枝を名前で決めているときは、その一覧も読む', async () => {
  const f = fake(200, 500);
  assert.deepEqual(await ask(f), { exists: true, problems: [] });
  assert.deepEqual(f.seen, [['environments/verification', true], ['environments/verification/deployment-branch-policies?per_page=100', true]]);
  // 名前で決めていないときは、一覧を読まない
  const g = fake(200, 500, good({ deployment_branch_policy: { protected_branches: true, custom_branch_policies: false } }));
  assert.deepEqual(await ask(g), { exists: true, problems: [] });
  assert.equal(g.seen.length, 1);
});

test('鍵つきで読めなくても、鍵なしで 200 なら、ある', async () => {
  for (const code of [401, 403, 404, 429, 500, 0]) assert.deepEqual(await ask(fake(code, 200)), { exists: true, problems: [] }, String(code));
});

test('どちらかが 404 で、200 が無ければ、無い', async () => {
  for (const [a, b] of [[404, 404], [403, 404], [404, 403], [404, 0]]) assert.deepEqual(await ask(fake(a, b)), { exists: false }, `${a} ${b}`);
});

test('あるとも無いとも読めないときは、止まる（無いことにしない）', async () => {
  for (const [a, b] of [[403, 403], [500, 429], [0, 0], [401, 500]]) await assert.rejects(ask(fake(a, b)), /GitHub が/, `${a} ${b}`);
});

test('鍵が無ければ、鍵なしだけで読む', async () => {
  const f = fake(200, 404);
  assert.deepEqual(await ask(f, { token: '' }), { exists: false });
  assert.deepEqual(f.seen.map((s) => s[1]), [false]);
});

test('環境はあるが、決まりが足りないときは、足りない所を返す（あることにして、先へ進ませない）', async () => {
  const bare = await ask(fake(200, 200, { name: 'verification', protection_rules: [], deployment_branch_policy: null }));
  assert.equal(bare.exists, true);
  assert.match(bare.problems.join(), /決まりが、付いていない/);
  const wide = await ask(fake(200, 200, good(), { branch_policies: [{ name: 'main', type: 'branch' }, { name: 'dev', type: 'branch' }] }));
  assert.match(wide.problems.join(), /main だけになっていない/);
  const noReview = await ask(fake(200, 200, good({ protection_rules: [] })), { reviewers: true });
  assert.match(noReview.problems.join(), /承認する人/);
  assert.deepEqual((await ask(fake(200, 200, good({ protection_rules: [] })))).problems, []);
});

test('出せる枝の一覧を読めないときは、止まる（決まりがあることにしない）', async () => {
  await assert.rejects(ask(fake(200, 200, good(), { status: 404 })), /出せる枝の一覧/);
  await assert.rejects(ask(fake(200, 200, good(), { status: 500 })), /GitHub が/);
  await assert.rejects(ask(fake(200, 200, good(), { message: 'x' })), /出せる枝の一覧/);
});
