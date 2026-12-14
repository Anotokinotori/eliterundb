#!/usr/bin/env node
// いま本番にある版（最後に、本番へ載せ終えた版）を、GitHub の記録から読む（DK-0032）。読むだけ。
//
//   node tools/deploy/deployed.mjs [--environment production]
//
// GitHub は、環境の付いたジョブごとに「載せた記録」を作り、状態を付ける（待ち・進行中・成功・失敗。次が成功すると、前のものは inactive）。
// 新しい順に見て、いちばん新しい状態が「成功」の最初の1つが、いま本番にある版。無ければ none。
// 答えは、標準出力と、GitHub Actions の出力（sha）に書く。GitHub から読めないときは、止まる（読めないまま、先へ進ませない）。
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const SHA = /^[0-9a-f]{40}$/;

/**
 * deployments：新しい順の [{ id, sha }]。stateOf：id → いちばん新しい状態（無ければ ''）を返す関数（async でよい）。
 * 返すもの：いま本番にある版（40桁）か、'none'。
 */
export async function pickDeployed(deployments, stateOf) {
  for (const d of deployments) {
    if ((await stateOf(d.id)) !== 'success') continue;
    if (typeof d.sha !== 'string' || !SHA.test(d.sha)) throw new Error('載せた記録の版が、40桁の番号でない');
    return d.sha;
  }
  return 'none';
}

/** GitHub から読む。fetchFn は、試験で差し替える。 */
export async function readDeployed({ api, repository, environment, token, fetchFn = fetch }) {
  const get = async (path) => {
    const res = await fetchFn(`${api}/repos/${repository}/${path}`, {
      headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    });
    if (res.status !== 200) throw new Error(`GitHub が ${res.status} を返した（${path.split('?')[0]}）`);
    const body = await res.json();
    if (!Array.isArray(body)) throw new Error(`GitHub の答えが、一覧でない（${path.split('?')[0]}）`);
    return body;
  };
  // 1回に読むのは、新しい 100 件まで。その中に成功が無ければ、none（「初めて」として、行が出る側に倒れる）。
  const deployments = await get(`deployments?environment=${encodeURIComponent(environment)}&per_page=100`);
  return pickDeployed(deployments, async (id) => (await get(`deployments/${Number(id)}/statuses?per_page=1`))[0]?.state ?? '');
}

async function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf('--environment');
  const environment = at >= 0 ? args[at + 1] : 'production';
  const repository = process.env.GITHUB_REPOSITORY;
  if (!environment || !repository || !/^[\w.-]+\/[\w.-]+$/.test(repository)) {
    console.error('使い方：GITHUB_REPOSITORY=<持ち主/名前> node tools/deploy/deployed.mjs [--environment <環境の名前>]');
    process.exit(2);
  }
  let sha;
  try {
    sha = await readDeployed({ api: process.env.GITHUB_API_URL ?? 'https://api.github.com', repository, environment, token: process.env.GITHUB_TOKEN });
  } catch (e) {
    console.error(`いま本番にある版を、GitHub から読めない：${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
  console.log(sha);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `sha=${sha}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
