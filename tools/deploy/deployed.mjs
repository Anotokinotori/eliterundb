#!/usr/bin/env node
// いま本番にある版（最後に、本番へ載せ終えた版）を、GitHub の記録から読む（DK-0032）。読むだけ。
//
//   node tools/deploy/deployed.mjs             判定の基準にする版（載せるワークフローの実行と照らした記録だけを数える）
//   node tools/deploy/deployed.mjs --claimed   記録のとおりの版（照らさない。古い版で上書きしないための確かめに使う）
//   どちらも、--environment <環境の名前> を付けられる（付けなければ production。照らすのは、production だけ）。
//
// GitHub は、環境の付いたジョブごとに「載せた記録」を作り、状態を付ける。
// - 「成功」の状態が1つでも付いた記録を、載せ終えた記録として数える。記録は、番号の大きい順（新しい順）に見る。
//   GitHub が返す並びには頼らない（一覧は、全部のページを読む）。
// - 載せた記録は、ワークフローの外からも作れる。判定の基準は、承認の画面の行を減らす向きに使えるので、
//   載せるワークフロー（deploy.yml）の、main への push の実行で、本番のジョブが成功した版だけを数える。
//   --claimed は、止まる向きにしか働かないので、照らさない。
// 答えは、標準出力と、GitHub Actions の出力（sha）に書く。GitHub から読めないときは、止まる（読めないまま、先へ進ませない）。
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { PRODUCTION_JOB_PREFIX } from './risk.mjs';

const SHA = /^[0-9a-f]{40}$/;
/** 載せるワークフローのファイル。 */
export const WORKFLOW = 'deploy.yml';
const PER_PAGE = 100;
/** 一覧を読むページの上限（これを超える長さは、読み切れないとして止まる）。 */
const MAX_PAGES = 20;

/**
 * deployments：[{ id, sha }]（並びは問わない）。statesOf：id → その記録に付いた状態の一覧。
 * isGenuine：版 → その版を数えてよいか（渡さなければ、全部を数える）。
 * 返すもの：{ sha: 載せ終えた、いちばん新しい版（40桁）か 'none', skipped: 成功が付いているのに、数えなかった記録の数 }。
 */
export async function pickDeployed(deployments, statesOf, isGenuine = async () => true) {
  for (const d of deployments) if (!Number.isSafeInteger(d?.id)) throw new Error('載せた記録の番号が、読めない');
  let skipped = 0;
  for (const d of [...deployments].sort((a, b) => b.id - a.id)) {
    if (!(await statesOf(d.id)).includes('success')) continue;
    if (typeof d.sha !== 'string' || !SHA.test(d.sha)) throw new Error('載せた記録の版が、40桁の番号でない');
    if (await isGenuine(d.sha)) return { sha: d.sha, skipped };
    skipped++;
  }
  return { sha: 'none', skipped };
}

/**
 * その版が、載せるワークフローの、main への push の実行で、本番のジョブまで成功したか。
 * runs：その版の実行の一覧。jobsOf：実行の番号 → その実行のジョブの一覧（やり直した回を含む）。
 */
export async function ranProduction(sha, runs, jobsOf) {
  for (const r of runs) {
    if (r?.path !== `.github/workflows/${WORKFLOW}` || r.event !== 'push' || r.head_branch !== 'main' || r.head_sha !== sha) continue;
    if (!Number.isSafeInteger(r.id)) throw new Error('実行の番号が、読めない');
    const jobs = await jobsOf(r.id);
    if (jobs.some((j) => typeof j?.name === 'string' && j.name.startsWith(PRODUCTION_JOB_PREFIX) && j.conclusion === 'success' && j.head_sha === sha)) return true;
  }
  return false;
}

/** GitHub から読む。claimed が true なら、実行と照らさない。fetchFn は、試験で差し替える。 */
export async function readDeployed({ api, repository, environment, token, claimed = false, fetchFn = fetch }) {
  /** 一覧を、全部のページ読む。key があれば、答えの中のその名前の一覧を読む。 */
  const list = async (path, key) => {
    const out = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const res = await fetchFn(`${api}/repos/${repository}/${path}${path.includes('?') ? '&' : '?'}per_page=${PER_PAGE}&page=${page}`, {
        headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      });
      if (res.status !== 200) throw new Error(`GitHub が ${res.status} を返した（${path.split('?')[0]}）`);
      const body = await res.json();
      const items = key ? body?.[key] : body;
      if (!Array.isArray(items)) throw new Error(`GitHub の答えが、一覧でない（${path.split('?')[0]}）`);
      out.push(...items);
      if (items.length < PER_PAGE) return out;
    }
    throw new Error(`一覧が長すぎて、読み切れない（${path.split('?')[0]}）`);
  };
  const deployments = await list(`deployments?environment=${encodeURIComponent(environment)}`);
  const statesOf = async (id) => (await list(`deployments/${id}/statuses`)).map((s) => s?.state);
  const isGenuine = claimed
    ? undefined
    : async (sha) => ranProduction(sha, await list(`actions/workflows/${WORKFLOW}/runs?head_sha=${sha}&event=push&branch=main`, 'workflow_runs'), (id) => list(`actions/runs/${id}/jobs?filter=all`, 'jobs'));
  return pickDeployed(deployments, statesOf, isGenuine);
}

async function main() {
  const args = process.argv.slice(2);
  const claimed = args.includes('--claimed');
  const at = args.indexOf('--environment');
  const environment = at >= 0 ? args[at + 1] : 'production';
  const repository = process.env.GITHUB_REPOSITORY;
  // 実行と照らすのは、本番のジョブの名前で見分けるので、production だけ。
  if (!environment || !/^[A-Za-z0-9_-]+$/.test(environment) || (!claimed && environment !== 'production') || !repository || !/^[\w.-]+\/[\w.-]+$/.test(repository)) {
    console.error('使い方：GITHUB_REPOSITORY=<持ち主/名前> node tools/deploy/deployed.mjs [--claimed] [--environment <環境の名前>]（--claimed の無いときは、production だけ）');
    process.exit(2);
  }
  let found;
  try {
    found = await readDeployed({ api: process.env.GITHUB_API_URL ?? 'https://api.github.com', repository, environment, token: process.env.GITHUB_TOKEN, claimed });
  } catch (e) {
    console.error(`いま本番にある版を、GitHub から読めない：${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
  console.log(found.sha);
  if (found.skipped > 0) {
    const note = `成功の付いた載せた記録のうち ${found.skipped} 件は、載せるワークフローの実行と照らせなかったので、数えていない。`;
    console.log(process.env.GITHUB_ACTIONS ? `::warning::${note}` : note);
  }
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `sha=${found.sha}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
