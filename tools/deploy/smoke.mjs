#!/usr/bin/env node
// 載せた先が、いま載せた版で答えるかを確かめる（DK-0032）。読むだけ。鍵は使わない。
// 載せた先の場所（URL）は、出力に書かない（ワークフローの記録は、だれでも読める）。
//
//   node tools/deploy/smoke.mjs --commit <載せた版> (--url <出どころ> | --output <wrangler の出力の記録>)
//
// 見るもの：/api/health が、その版の番号つきで答える。/ が、画面の最初の HTML を返す。
// 載せてすぐは、前の版が答えることがあるので、決めた回数まで待って読み直す。
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** wrangler の出力の記録（1行に1つの JSON）から、載せた先の出どころを取り出す。 */
export function targetFromOutput(text) {
  for (const line of text.split('\n').reverse()) {
    if (!line.trim()) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry?.type !== 'deploy') continue;
    const url = (entry.targets ?? []).map(String).find((t) => /^(https:\/\/)?[a-z0-9.-]+$/i.test(t.replace(/\/+$/, '')));
    if (url) return new URL(url.startsWith('https://') ? url : `https://${url}`).origin;
  }
  return null;
}

/** 1回読んで、合っていなければ、その理由を返す（合っていれば null）。 */
export async function check(origin, commit, fetchFn = fetch) {
  const health = await fetchFn(new URL('/api/health', origin), { redirect: 'error', cache: 'no-store' });
  if (health.status !== 200) return `/api/health が ${health.status} を返した`;
  let body;
  try {
    body = await health.json();
  } catch {
    return '/api/health が JSON を返さなかった';
  }
  if (body?.status !== 'ok') return `/api/health の status が ok でない`;
  if (body.commit !== commit) return `/api/health の版が違う（${typeof body.commit === 'string' && /^[0-9a-f]{7,40}$/.test(body.commit) ? body.commit.slice(0, 7) : '版の番号でない値'}）`;
  const page = await fetchFn(new URL('/', origin), { redirect: 'error', cache: 'no-store' });
  if (page.status !== 200) return `/ が ${page.status} を返した`;
  if (!/^text\/html\b/.test(page.headers.get('content-type') ?? '')) return '/ が HTML を返さなかった';
  if (!(await page.text()).includes('<div id="root">')) return '/ の HTML に、画面の根が無い';
  return null;
}

/**
 * 決めた回数まで、待って読み直す。合えば null、合わないままなら、最後の理由を返す。
 * log：途中の様子を出す関数。waitMs：読み直すまでに待つ長さ。
 */
export async function waitFor(origin, commit, { tries = 12, waitMs = 5000, fetchFn = fetch, log = console.log } = {}) {
  let problem = '';
  for (let i = 1; i <= tries; i++) {
    try {
      problem = await check(origin, commit, fetchFn);
    } catch (e) {
      problem = `読めなかった（${e instanceof Error ? e.name : 'エラー'}）`;
    }
    if (!problem) {
      log(`載せた先が、版 ${commit.slice(0, 7)} で答えた（${i} 回め）。`);
      return null;
    }
    log(`${i} 回め：${problem}`);
    if (i < tries) await new Promise((r) => setTimeout(r, waitMs));
  }
  return problem || '読めなかった';
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const commit = opt('--commit');
  const origin = opt('--url') ? new URL(opt('--url')).origin : opt('--output') ? targetFromOutput(readFileSync(opt('--output'), 'utf8')) : null;
  if (!commit || !/^[0-9a-f]{40}$/.test(commit) || !origin) {
    console.error('使い方：node tools/deploy/smoke.mjs --commit <40桁の版> (--url <出どころ> | --output <wrangler の出力の記録>)');
    process.exit(2);
  }
  const problem = await waitFor(origin, commit);
  if (problem === null) return;
  console.error(`載せた先が、版 ${commit.slice(0, 7)} で答えない：${problem}`);
  process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
