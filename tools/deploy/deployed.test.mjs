import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { main, pickDeployed, ranProduction, readDeployed, WORKFLOW } from './deployed.mjs';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

test('成功の付いた記録のうち、番号のいちばん大きいものを選ぶ（待ち・失敗だけの記録は飛ばす。渡された並びには頼らない）', async () => {
  const states = { 13: ['waiting'], 12: ['failure', 'in_progress', 'queued'], 11: ['success', 'in_progress'], 10: ['inactive', 'success'] };
  const list = [{ id: 13, sha: C }, { id: 12, sha: B }, { id: 11, sha: A }, { id: 10, sha: B }];
  for (const order of [list, [...list].reverse(), [list[2], list[0], list[3], list[1]]]) {
    assert.deepEqual(await pickDeployed(order, (id) => states[id]), { sha: A, skipped: 0 });
  }
});

test('成功が、状態の一覧のどこにあっても数える（あとから inactive が付いた記録も、載せ終えた記録）', async () => {
  assert.deepEqual(await pickDeployed([{ id: 1, sha: A }], () => ['inactive', 'success', 'in_progress']), { sha: A, skipped: 0 });
  assert.deepEqual(await pickDeployed([{ id: 1, sha: A }], () => ['in_progress', 'success']), { sha: A, skipped: 0 });
});

test('成功が1つも無ければ none。記録が無くても none', async () => {
  assert.deepEqual(await pickDeployed([{ id: 1, sha: A }], () => ['inactive', 'failure']), { sha: 'none', skipped: 0 });
  assert.deepEqual(await pickDeployed([{ id: 1, sha: A }], () => []), { sha: 'none', skipped: 0 });
  assert.deepEqual(await pickDeployed([], () => ['success']), { sha: 'none', skipped: 0 });
});

test('成功の記録の版が、40桁の番号でない・記録の番号が読めないときは、止まる', async () => {
  await assert.rejects(pickDeployed([{ id: 1, sha: 'main' }], () => ['success']), /40桁/);
  await assert.rejects(pickDeployed([{ id: 2, sha: A }, { id: '1', sha: A }], () => ['success']), /番号が、読めない/);
  await assert.rejects(pickDeployed([{ sha: A }], () => ['success']), /番号が、読めない/);
});

test('数えてよいと確かめられない記録は飛ばして、その前の記録を選ぶ（飛ばした数を返す）', async () => {
  const list = [{ id: 3, sha: C }, { id: 2, sha: B }, { id: 1, sha: A }];
  assert.deepEqual(await pickDeployed(list, () => ['success'], async (sha) => sha === A), { sha: A, skipped: 2 });
  assert.deepEqual(await pickDeployed(list, () => ['success'], async () => false), { sha: 'none', skipped: 3 });
  // 成功の付いていない記録は、確かめにも行かない
  const asked = [];
  await pickDeployed(list, (id) => (id === 2 ? ['success'] : ['failure']), async (sha) => (asked.push(sha), true));
  assert.deepEqual(asked, [B]);
});

const run = (over = {}) => ({ id: 70, path: `.github/workflows/${WORKFLOW}`, event: 'push', head_branch: 'main', head_sha: A, ...over });
const job = (over = {}) => ({ name: '本番へ載せる｜危ない種類の変更：なし', conclusion: 'success', head_sha: A, ...over });

test('実行と照らす：載せるワークフローの、main への push の実行で、本番のジョブが成功した版だけ', async () => {
  assert.equal(await ranProduction(A, [run()], async () => [job({ name: '検証用の環境へ載せる' }), job()]), true);
  // 本番のジョブが、やり直した回のどれかで成功していれば、数える
  assert.equal(await ranProduction(A, [run()], async () => [job({ conclusion: 'failure' }), job()]), true);
  // 実行の側が違う
  for (const over of [{ path: '.github/workflows/other.yml' }, { path: '.github/workflows/deploy.yml@refs/heads/x' }, { event: 'workflow_dispatch' }, { event: 'pull_request' }, { head_branch: 'feature' }, { head_sha: B }]) {
    assert.equal(await ranProduction(A, [run(over)], async () => [job()]), false, JSON.stringify(over));
  }
  // ジョブの側が違う（検証用の環境のジョブだけ・本番のジョブが成功していない・飛ばされた・別の版）
  for (const jobs of [[job({ name: '検証用の環境へ載せる' })], [job({ conclusion: 'failure' })], [job({ conclusion: 'skipped' })], [job({ conclusion: null })], [job({ head_sha: B })], [job({ name: 'x 本番へ載せる｜' })], [job({ name: undefined })], []]) {
    assert.equal(await ranProduction(A, [run()], async () => jobs), false, JSON.stringify(jobs));
  }
  assert.equal(await ranProduction(A, [], async () => [job()]), false);
  // 合わない実行のジョブは、読みに行かない。2つめの実行が合えば、数える
  const asked = [];
  assert.equal(await ranProduction(A, [run({ id: 1, event: 'schedule' }), run({ id: 2 }), run({ id: 3 })], async (id) => (asked.push(id), id === 3 ? [job()] : [])), true);
  assert.deepEqual(asked, [2, 3]);
  await assert.rejects(ranProduction(A, [run({ id: '70' })], async () => [job()]), /実行の番号/);
});

/** GitHub の答えを、場所ごとに決める。answers：場所の一部 → 答え（配列か、関数）。 */
function github(answers) {
  const seen = [];
  const fetchFn = async (url, init) => {
    seen.push([url.replace('https://api.example/repos/o/r/', ''), init.headers.authorization]);
    for (const [part, answer] of Object.entries(answers)) {
      if (url.includes(part)) return { status: 200, json: async () => (typeof answer === 'function' ? answer(url) : answer) };
    }
    return { status: 404, json: async () => ({}) };
  };
  return { fetchFn, seen };
}
const read = (g, over = {}) => readDeployed({ api: 'https://api.example', repository: 'o/r', environment: 'production', token: 't', fetchFn: g.fetchFn, ...over });

test('GitHub から読む：環境で絞り、成功の付いた新しい記録から、実行と照らす', async () => {
  const g = github({
    '/statuses': (url) => (url.includes('/deployments/7/') ? [{ state: 'in_progress' }, { state: 'waiting' }] : [{ state: 'inactive' }, { state: 'success' }]),
    '/deployments?': [{ id: 5, sha: A }, { id: 7, sha: B }],
    '/runs?': { total_count: 1, workflow_runs: [run({ id: 70 })] },
    '/jobs?': { total_count: 2, jobs: [job({ name: '検証用の環境へ載せる' }), job()] },
  });
  assert.deepEqual(await read(g), { sha: A, skipped: 0 });
  assert.deepEqual(g.seen.map((s) => s[0]), [
    'deployments?environment=production&per_page=100&page=1',
    'deployments/7/statuses?per_page=100&page=1',
    'deployments/5/statuses?per_page=100&page=1',
    `actions/workflows/deploy.yml/runs?head_sha=${A}&event=push&branch=main&per_page=100&page=1`,
    'actions/runs/70/jobs?filter=all&per_page=100&page=1',
  ]);
  assert.ok(g.seen.every((s) => s[1] === 'Bearer t'));
});

test('GitHub から読む：成功の付いた記録があっても、載せるワークフローの実行と合わなければ、数えない', async () => {
  const base = { '/statuses': [{ state: 'success' }], '/deployments?': [{ id: 9, sha: B }, { id: 5, sha: A }] };
  // 実行が無い（ワークフローの外から作った記録）
  assert.deepEqual(await read(github({ ...base, '/runs?': { workflow_runs: [] } })), { sha: 'none', skipped: 2 });
  // 実行はあるが、本番のジョブが成功していない
  assert.deepEqual(await read(github({ ...base, '/runs?': { workflow_runs: [run()] }, '/jobs?': { jobs: [job({ name: '検証用の環境へ載せる' })] } })), { sha: 'none', skipped: 2 });
  // 新しい記録（B）は合わず、前の記録（A）は合う
  const g = github({ ...base, '/runs?': (url) => ({ workflow_runs: url.includes(A) ? [run()] : [] }), '/jobs?': { jobs: [job()] } });
  assert.deepEqual(await read(g), { sha: A, skipped: 1 });
});

test('GitHub から読む：--claimed は、実行と照らさず、記録のとおりに読む（実行の一覧を読みに行かない）', async () => {
  const g = github({ '/statuses': [{ state: 'success' }], '/deployments?': [{ id: 5, sha: A }, { id: 9, sha: B }] });
  assert.deepEqual(await read(g, { claimed: true, environment: 'verification' }), { sha: B, skipped: 0 });
  assert.deepEqual(g.seen.map((s) => s[0]), ['deployments?environment=verification&per_page=100&page=1', 'deployments/9/statuses?per_page=100&page=1']);
});

test('GitHub から読む：一覧は、全部のページを読む（いちばん新しい記録が、後ろのページにあっても拾う）', async () => {
  const page = (url) => Number(new URL(url).searchParams.get('page'));
  const g = github({
    '/statuses': (url) => (url.includes('/deployments/500/') ? [{ state: 'success' }] : [{ state: 'failure' }]),
    '/deployments?': (url) => (page(url) === 1 ? Array.from({ length: 100 }, (_, i) => ({ id: i + 1, sha: A })) : page(url) === 2 ? [{ id: 500, sha: B }] : []),
  });
  assert.deepEqual(await read(g, { claimed: true }), { sha: B, skipped: 0 });
  assert.equal(g.seen.filter((s) => s[0].startsWith('deployments?')).length, 2);
  assert.equal(g.seen[2][0], 'deployments/500/statuses?per_page=100&page=1');
  // 読み切れない長さは、none にせず、止まる
  const endless = github({ '/deployments?': Array.from({ length: 100 }, (_, i) => ({ id: i + 1, sha: A })) });
  await assert.rejects(read(endless, { claimed: true }), /読み切れない/);
});

test('GitHub から読む：200 でない答え・一覧でない答えは、none にせず、止まる', async () => {
  const fails = (fetchFn, pattern) => assert.rejects(readDeployed({ api: 'https://api.example', repository: 'o/r', environment: 'production', fetchFn }), pattern);
  await fails(async () => ({ status: 403, json: async () => ({}) }), /403/);
  await fails(async () => ({ status: 404, json: async () => [] }), /404/);
  await fails(async () => ({ status: 200, json: async () => ({ message: 'x' }) }), /一覧でない/);
  // 実行の一覧・ジョブの一覧が読めないときも、止まる（照らせないまま、数えも飛ばしもしない）
  const base = { '/statuses': [{ state: 'success' }], '/deployments?': [{ id: 5, sha: A }] };
  await assert.rejects(read(github(base)), /404.*runs/);
  await assert.rejects(read(github({ ...base, '/runs?': [run()] })), /一覧でない.*runs/);
  await assert.rejects(read(github({ ...base, '/runs?': { workflow_runs: [run()] } })), /404.*jobs/);
});

/** 道具を、にせの GitHub で動かす。返すもの：{ code, out, err, written, seen }。 */
async function runMain(args, g, env = {}) {
  const out = [];
  const err = [];
  const written = [];
  const code = await main(args, {
    env: { GITHUB_REPOSITORY: 'o/r', GITHUB_API_URL: 'https://api.example', GITHUB_TOKEN: 't', GITHUB_OUTPUT: 'OUT', ...env },
    fetchFn: g.fetchFn,
    log: (l) => out.push(l),
    error: (l) => err.push(l),
    append: (file, text) => written.push([file, text]),
  });
  return { code, out, err, written, seen: g.seen };
}
const real = () =>
  github({
    '/statuses': [{ state: 'success' }],
    '/deployments?': [{ id: 5, sha: A }, { id: 7, sha: B }],
    '/runs?': (url) => ({ total_count: 1, workflow_runs: url.includes(A) ? [run({ id: 70 })] : [] }),
    '/jobs?': { total_count: 1, jobs: [job()] },
  });

test('道具：読めたら、0 で終わり、版を出して、sha に書く。照らせなかった記録があれば、知らせる', async () => {
  const r = await runMain([], real());
  assert.equal(r.code, 0);
  assert.deepEqual(r.written, [['OUT', `sha=${A}\n`]]);
  assert.equal(r.out[0], A);
  assert.match(r.out[1], /^成功の付いた載せた記録のうち 1 件は、載せるワークフローの実行と照らせなかった/);
  const inActions = await runMain([], real(), { GITHUB_ACTIONS: 'true' });
  assert.match(inActions.out[1], /^::warning::成功の付いた載せた記録のうち 1 件/);
  // 記録のとおりに読むときは、照らさない（知らせも出ない）。
  const claimed = await runMain(['--claimed'], real());
  assert.deepEqual([claimed.code, claimed.out, claimed.written], [0, [B], [['OUT', `sha=${B}\n`]]]);
});

test('道具：GitHub から読めなければ、1 で止まり、何も書かない（none にしない）', async () => {
  const r = await runMain([], github({ '/deployments?': { status: 500 } }));
  assert.equal(r.code, 1);
  assert.deepEqual([r.out, r.written], [[], []]);
  assert.match(r.err.join(), /GitHub から読めない/);
});

test('道具：実行と照らすのは production だけ。ほかの環境は、--claimed を付けたときだけ読む。使い方が違えば、読みに行かずに 2', async () => {
  for (const [args, env] of [[['--environment', 'verification'], {}], [['--environment'], {}], [['--environment', 'a b', '--claimed'], {}], [[], { GITHUB_REPOSITORY: '' }]]) {
    const r = await runMain(args, real(), env);
    assert.equal(r.code, 2, JSON.stringify([args, env]));
    assert.deepEqual([r.seen, r.written], [[], []]);
  }
  const other = await runMain(['--claimed', '--environment', 'verification'], real());
  assert.equal(other.code, 0);
  assert.equal(other.seen[0][0], 'deployments?environment=verification&per_page=100&page=1');
  // 道具として走らせたときも、その終了コードで終わる。
  const cli = spawnSync(process.execPath, [fileURLToPath(new URL('./deployed.mjs', import.meta.url)), '--environment', 'verification'], { encoding: 'utf8', env: { ...process.env, GITHUB_REPOSITORY: 'o/r' } });
  assert.equal(cli.status, 2);
  assert.match(cli.stderr, /使い方/);
});
