import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { main, readEnvironment, ruleProblems } from './environment.mjs';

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
});

test('出せる枝：「守られた枝だけ」という決め方は、足りない（main だけとは限らない。一覧を渡されても、通さない）', () => {
  const protectedOnly = good({ deployment_branch_policy: { protected_branches: true, custom_branch_policies: false } });
  for (const list of [undefined, MAIN]) {
    assert.match(ruleProblems(protectedOnly, list).join(), /名前で決めていない（「守られた枝だけ」になっている/);
    assert.match(ruleProblems(protectedOnly, list, { reviewers: true }).join(), /名前で決めていない/);
  }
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
  // 名前で決めていないときは、一覧を読まずに、足りないと答える
  const g = fake(200, 500, good({ deployment_branch_policy: { protected_branches: true, custom_branch_policies: false } }));
  const got = await ask(g);
  assert.equal(got.exists, true);
  assert.match(got.problems.join(), /名前で決めていない/);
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

/** 道具を、にせの GitHub で動かす。返すもの：{ code, out, err, written, seen }。 */
async function runMain(args, f, env = {}) {
  const out = [];
  const err = [];
  const written = [];
  const code = await main(args, {
    env: { GITHUB_REPOSITORY: 'o/r', GITHUB_API_URL: 'https://api.example', GITHUB_TOKEN: 't', GITHUB_OUTPUT: 'OUT', ...env },
    fetchFn: f.fetchFn,
    log: (l) => out.push(l),
    error: (l) => err.push(l),
    append: (file, text) => written.push([file, text]),
  });
  return { code, out, err, written, seen: f.seen };
}

test('道具：環境があり、決まりが足りていれば、0 で終わり、ready=true を書く', async () => {
  const r = await runMain(['--environment', 'verification'], fake(200, 200));
  assert.equal(r.code, 0);
  assert.deepEqual(r.written, [['OUT', 'ready=true\n']]);
  assert.deepEqual(r.out, ['環境（verification）は、ある（出せる枝は main だけ）。']);
  assert.deepEqual(r.err, []);
  const p = await runMain(['--environment', 'production', '--reviewers', '--required'], fake(200, 200));
  assert.equal(p.code, 0);
  assert.deepEqual(p.out, ['環境（production）は、ある（出せる枝は main だけ・承認する人あり）。']);
});

test('道具：環境が無いとき。--required が無ければ、0 で終わって ready=false（載せるジョブを動かさない）。あれば、1 で止まる', async () => {
  const soft = await runMain(['--environment', 'verification'], fake(404, 404), { GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: 'SUM' });
  assert.equal(soft.code, 0);
  assert.deepEqual(soft.written, [['OUT', 'ready=false\n'], ['SUM', '環境（verification）が、まだ作られていないので、載せていません。\n']]);
  assert.ok(soft.out.includes('::warning::環境（verification）が、まだ作られていないので、載せない。'));
  const hard = await runMain(['--environment', 'production', '--reviewers', '--required'], fake(404, 404), { GITHUB_ACTIONS: 'true' });
  assert.equal(hard.code, 1);
  assert.deepEqual(hard.written, [['OUT', 'ready=false\n']]);
  assert.deepEqual(hard.err, ['環境（production）が、無い。']);
  assert.deepEqual(hard.out, ['::error::環境（production）が、無い。']);
});

test('道具：決まりが足りなければ、1 で止まり、ready=false を書く（--reviewers を付けたときだけ、承認の決まりも見る）', async () => {
  const protectedOnly = good({ deployment_branch_policy: { protected_branches: true, custom_branch_policies: false } });
  const a = await runMain(['--environment', 'verification'], fake(200, 200, protectedOnly));
  assert.equal(a.code, 1);
  assert.deepEqual(a.written, [['OUT', 'ready=false\n']]);
  assert.match(a.err.join(), /環境（verification）の決まりが足りないので、載せない：出せる枝を、名前で決めていない/);
  const noReview = good({ protection_rules: [] });
  assert.equal((await runMain(['--environment', 'verification'], fake(200, 200, noReview))).code, 0);
  const b = await runMain(['--environment', 'production', '--reviewers'], fake(200, 200, noReview));
  assert.equal(b.code, 1);
  assert.match(b.err.join(), /承認する人が、付いていない/);
  const c = await runMain(['--environment', 'production', '--reviewers'], fake(200, 200, good({ can_admins_bypass: true })));
  assert.equal(c.code, 1);
  assert.match(c.err.join(), /管理者が、承認を飛ばせる/);
});

test('道具：--soft なら、環境が無くても・決まりが足りなくても、0 で終わり、ready=false。足りていれば true。読めなければ、これでも止まる', async () => {
  const bare = good({ deployment_branch_policy: null });
  const wide = [good(), { branch_policies: [{ name: 'main', type: 'branch' }, { name: 'dev', type: 'branch' }] }];
  for (const [f, why] of [[fake(404, 404), 'が、まだ作られていない'], [fake(200, 200, bare), 'の決まりが、足りない'], [fake(200, 200, ...wide), 'の決まりが、足りない']]) {
    const r = await runMain(['--environment', 'hosting', '--soft'], f, { GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: 'SUM' });
    assert.deepEqual([r.code, r.written, r.err], [0, [['OUT', 'ready=false\n'], ['SUM', `環境（hosting）${why}ので、載せていません。\n`]], []]);
    assert.ok(r.out.includes(`::warning::環境（hosting）${why}ので、載せない。`));
  }
  const ok = await runMain(['--environment', 'hosting', '--soft'], fake(200, 200));
  assert.deepEqual([ok.code, ok.written], [0, [['OUT', 'ready=true\n']]]);
  assert.equal((await runMain(['--environment', 'hosting', '--soft'], fake(500, 500))).code, 1);
  // はじめの1度が済んだあとの形（--required）では、どちらも、赤。
  for (const f of [fake(404, 404), fake(200, 200, bare)]) assert.equal((await runMain(['--environment', 'hosting', '--required'], f)).code, 1);
  // 2つを一緒には、書けない。
  const both = await runMain(['--environment', 'hosting', '--soft', '--required'], fake(200, 200));
  assert.deepEqual([both.code, both.seen], [2, []]);
});

test('道具：あるとも無いとも読めなければ、1 で止まり、ready=false を書く', async () => {
  for (const f of [fake(500, 500), fake(0, 0), fake(200, 200, good(), { status: 500 })]) {
    const r = await runMain(['--environment', 'verification'], f);
    assert.equal(r.code, 1);
    assert.deepEqual(r.written, [['OUT', 'ready=false\n']]);
    assert.match(r.err.join(), /GitHub から読めない/);
  }
});

test('道具：使い方が違えば、どこも読みに行かずに、2 で終わる', async () => {
  for (const [args, env] of [[[], {}], [['--environment'], {}], [['--environment', 'a b'], {}], [['--environment', 'verification'], { GITHUB_REPOSITORY: '' }], [['--environment', 'verification'], { GITHUB_REPOSITORY: 'o/r/x' }]]) {
    const r = await runMain(args, fake(200, 200), env);
    assert.equal(r.code, 2, JSON.stringify([args, env]));
    assert.deepEqual([r.seen, r.written], [[], []]);
    assert.match(r.err.join(), /使い方/);
  }
  // 道具として走らせたときも、その終了コードで終わる。
  const cli = spawnSync(process.execPath, [fileURLToPath(new URL('./environment.mjs', import.meta.url))], { encoding: 'utf8', env: { ...process.env, GITHUB_REPOSITORY: 'o/r' } });
  assert.equal(cli.status, 2);
  assert.match(cli.stderr, /使い方/);
});
