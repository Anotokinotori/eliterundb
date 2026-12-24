#!/usr/bin/env node
// GitHub の環境（検証用の環境・本番）が、作ってあり、決まりが付いているかを読む（DK-0032）。読むだけ。
//
//   node tools/deploy/environment.mjs --environment verification
//   node tools/deploy/environment.mjs --environment production --reviewers --required
//   node tools/deploy/environment.mjs --environment hosting --soft
//
// 載せるワークフローは、環境が無いあいだ、その環境を付けたジョブを動かさない
// （ジョブが動くと、GitHub が、決まりの無い環境を作ってしまう。環境を作って、出せる枝と鍵を決めるのは、オーナー）。
// 環境があっても、出せる枝が main だけになっていなければ、止まる（決まりの無い環境に鍵が入ると、どの枝のワークフローからも、その鍵を読める）。
// 「main だけ」と読むのは、出せる枝を名前で決めてあり、その一覧が main の1つだけのとき。
// 「守られた枝だけ」という決め方は、通さない（どの枝が当たるかが、枝の守りの設定しだいで、main だけとは限らない）。
// --reviewers：承認する人が付いていて、管理者が承認を飛ばせないことも確かめる（本番）。
// --required：環境が無いときも、止まる（本番。無いままジョブが動くと、承認の無い環境が作られる）。
// --soft：環境が無いときも、決まりが足りないときも、止まらずに、ready=false を書く（毎週の実行の、はじめの1度が済むまで。DK-0123）。
//   --required とは、一緒に書けない。GitHub から読めないときは、これでも止まる。
// 答えは、標準出力と、GitHub Actions の出力（ready）に書く。あるとも無いとも読めないときは、止まる。
// 終了コード：0＝進んでよいか、載せずに終わってよい（環境が無くて --required も無いとき・--soft。そのときの ready は false）／1＝止まる／2＝使い方が違う。
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** 出してよい枝。 */
export const BRANCH = 'main';

/**
 * 環境の設定（GitHub の答え）から、決まりの足りない所を、文の一覧で返す（空なら、足りている）。
 * policies：出せる枝を名前で決めているときの、その一覧（決めていないときは、渡さなくてよい）。
 */
export function ruleProblems(env, policies, { reviewers = false } = {}) {
  const problems = [];
  const policy = env?.deployment_branch_policy;
  if (policy === null || typeof policy !== 'object') {
    problems.push('出せる枝の決まりが、付いていない（どの枝のワークフローからも、この環境の鍵を読める）');
  } else if (policy.custom_branch_policies === true) {
    const ok = Array.isArray(policies) && policies.length === 1 && policies[0]?.name === BRANCH && (policies[0].type ?? 'branch') === 'branch';
    if (!ok) problems.push(`出せる枝が、${BRANCH} だけになっていない`);
  } else if (policy.protected_branches === true) {
    problems.push(`出せる枝を、名前で決めていない（「守られた枝だけ」になっている。${BRANCH} だけ、と名前で決める）`);
  } else {
    problems.push('出せる枝の決まりが、どの枝も通す形になっている');
  }
  if (reviewers) {
    const rules = Array.isArray(env?.protection_rules) ? env.protection_rules : [];
    if (!rules.some((r) => r?.type === 'required_reviewers' && Array.isArray(r.reviewers) && r.reviewers.length > 0)) problems.push('承認する人が、付いていない');
    if (env?.can_admins_bypass !== false) problems.push('管理者が、承認を飛ばせる設定になっている');
  }
  return problems;
}

/**
 * 環境を読む。返すもの：{ exists: false } か、{ exists: true, problems: 決まりの足りない所 }。どちらとも読めないときは、止まる。
 * 鍵つきで読み、200 でなければ、鍵なしでも読む（公開のリポジトリの環境の設定は、だれでも読める）。
 */
export async function readEnvironment({ api, repository, environment, token, reviewers = false, fetchFn = fetch }) {
  const base = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
  /** [番号, 中身]。つながらないときは [0, undefined]。 */
  const once = async (url, headers) => {
    try {
      const res = await fetchFn(url, { headers });
      if (res.status !== 200) await res.body?.cancel();
      return [res.status, res.status === 200 ? await res.json() : undefined];
    } catch {
      return [0, undefined];
    }
  };
  /** { found: 中身 } か、{ missing: true }。どちらとも読めないときは、止まる。 */
  const ask = async (path) => {
    const url = `${api}/repos/${repository}/environments/${path}`;
    const [withToken, a] = token ? await once(url, { ...base, authorization: `Bearer ${token}` }) : [0, undefined];
    if (withToken === 200) return { found: a };
    const [without, b] = await once(url, base);
    if (without === 200) return { found: b };
    if (withToken === 404 || without === 404) return { missing: true };
    throw new Error(`GitHub が ${withToken}・${without} を返した（0 は、つながらなかった）`);
  };
  const name = encodeURIComponent(environment);
  const env = await ask(name);
  if (env.missing) return { exists: false };
  let policies;
  if (env.found?.deployment_branch_policy?.custom_branch_policies === true) {
    const list = await ask(`${name}/deployment-branch-policies?per_page=100`);
    if (list.missing || !Array.isArray(list.found?.branch_policies)) throw new Error('出せる枝の一覧を、読めない');
    policies = list.found.branch_policies;
  }
  return { exists: true, problems: ruleProblems(env.found, policies, { reviewers }) };
}

/**
 * 道具としての動き。返すもの：終了コード。
 * io：環境変数・GitHub を読む関数・出力の先（試験のために、差し替えられる）。
 */
export async function main(args, { env = process.env, fetchFn = fetch, log = console.log, error = console.error, append = appendFileSync } = {}) {
  const at = args.indexOf('--environment');
  const environment = at >= 0 ? args[at + 1] : undefined;
  const reviewers = args.includes('--reviewers');
  const required = args.includes('--required');
  const soft = args.includes('--soft');
  const repository = env.GITHUB_REPOSITORY;
  if (!environment || !/^[A-Za-z0-9_-]+$/.test(environment) || (soft && required) || !repository || !/^[\w.-]+\/[\w.-]+$/.test(repository)) {
    error('使い方：GITHUB_REPOSITORY=<持ち主/名前> node tools/deploy/environment.mjs --environment <環境の名前> [--reviewers] [--required | --soft]');
    return 2;
  }
  const fail = (text) => {
    error(text);
    if (env.GITHUB_ACTIONS) log(`::error::${text}`);
    if (env.GITHUB_OUTPUT) append(env.GITHUB_OUTPUT, 'ready=false\n');
    return 1;
  };
  let state;
  try {
    state = await readEnvironment({ api: env.GITHUB_API_URL ?? 'https://api.github.com', repository, environment, token: env.GITHUB_TOKEN, reviewers, fetchFn });
  } catch (e) {
    return fail(`環境（${environment}）を、GitHub から読めない：${e instanceof Error ? e.message : String(e)}`);
  }
  const lacking = state.exists && state.problems.length > 0;
  if (lacking && !soft) return fail(`環境（${environment}）の決まりが足りないので、載せない：${state.problems.join('・')}。`);
  if (!state.exists && required) return fail(`環境（${environment}）が、無い。`);
  const want = reviewers ? `出せる枝は ${BRANCH} だけ・承認する人あり` : `出せる枝は ${BRANCH} だけ`;
  const ready = state.exists && !lacking;
  log(ready ? `環境（${environment}）は、ある（${want}）。` : lacking ? `環境（${environment}）の決まりが、足りない：${state.problems.join('・')}。` : `環境（${environment}）は、まだ作られていない。`);
  if (env.GITHUB_OUTPUT) append(env.GITHUB_OUTPUT, `ready=${ready}\n`);
  if (!ready) {
    const why = lacking ? 'の決まりが、足りない' : 'が、まだ作られていない';
    if (env.GITHUB_ACTIONS) log(`::warning::環境（${environment}）${why}ので、載せない。`);
    if (env.GITHUB_STEP_SUMMARY) append(env.GITHUB_STEP_SUMMARY, `環境（${environment}）${why}ので、載せていません。\n`);
  }
  return 0;
}

// 終了コードは、決めて置くだけにする（通信のあとに、すぐ終わらせない。開いたつながりを、Node に閉じさせる）。
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = await main(process.argv.slice(2));
