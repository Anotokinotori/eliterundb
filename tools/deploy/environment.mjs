#!/usr/bin/env node
// GitHub の環境（検証用の環境など）が、作ってあるかを読む（DK-0032）。読むだけ。
//
//   node tools/deploy/environment.mjs --environment verification
//
// 載せるワークフローは、環境が無いあいだ、その環境を付けたジョブを動かさない
// （ジョブが動くと、GitHub が、決まりの無い環境を作ってしまう。環境を作って、出せる枝と鍵を決めるのは、オーナー）。
// 答えは、標準出力と、GitHub Actions の出力（ready）に書く。あるとも無いとも読めないときは、止まる。
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * あるなら true、無いなら false。どちらとも読めないときは、止まる。
 * 鍵つきで読み、200 でなければ、鍵なしでも読む（公開のリポジトリの環境の一覧は、だれでも読める）。
 */
export async function environmentExists({ api, repository, environment, token, fetchFn = fetch }) {
  const url = `${api}/repos/${repository}/environments/${encodeURIComponent(environment)}`;
  const base = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
  const ask = async (headers) => {
    try {
      return (await fetchFn(url, { headers })).status;
    } catch {
      return 0;
    }
  };
  const withToken = token ? await ask({ ...base, authorization: `Bearer ${token}` }) : 0;
  if (withToken === 200) return true;
  const without = await ask(base);
  if (without === 200) return true;
  if (withToken === 404 || without === 404) return false;
  throw new Error(`GitHub が ${withToken}・${without} を返した（0 は、つながらなかった）`);
}

async function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf('--environment');
  const environment = at >= 0 ? args[at + 1] : undefined;
  const repository = process.env.GITHUB_REPOSITORY;
  if (!environment || !/^[A-Za-z0-9_-]+$/.test(environment) || !repository || !/^[\w.-]+\/[\w.-]+$/.test(repository)) {
    console.error('使い方：GITHUB_REPOSITORY=<持ち主/名前> node tools/deploy/environment.mjs --environment <環境の名前>');
    process.exit(2);
  }
  let ready;
  try {
    ready = await environmentExists({ api: process.env.GITHUB_API_URL ?? 'https://api.github.com', repository, environment, token: process.env.GITHUB_TOKEN });
  } catch (e) {
    console.error(`環境（${environment}）があるかを、GitHub から読めない：${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
  console.log(ready ? `環境（${environment}）は、ある。` : `環境（${environment}）は、まだ作られていない。`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `ready=${ready}\n`);
  if (!ready) {
    if (process.env.GITHUB_ACTIONS) console.log(`::warning::環境（${environment}）が、まだ作られていないので、載せない。`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `環境（${environment}）が、まだ作られていないので、載せていません。\n`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
