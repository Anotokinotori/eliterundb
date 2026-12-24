#!/usr/bin/env node
// 毎週の実行（.github/workflows/weekly.yml）の、鍵の無いジョブが使う道具（DK-0123）。
//
//   node tools/deploy/weekly.mjs named   置き場所のアカウントの名前が、決まっているか（named=true|false を書く）
//   node tools/deploy/weekly.mjs tally   2つのジョブの答えを、知らせに直す（notify=true|false と title を書く）
//
// 知らせ方：知らせることがあれば、`知らせ｜…｜…` という名前のジョブが、わざと落ちる。GitHub が、落ちた実行を、メールで知らせる。
// - 載せられなかった週は、そのジョブが、自分で落ちる（毎週）。ここで数えるのは、済んだジョブの、人に見てほしいことと、切れた・結果が読めないことと、落ちた週の「新しいこと」。
// - 続いていることは、4週に1度だけ知らせる。前に知らせたかは、前の実行の、落ちた知らせのジョブの名前で見る（ほかに、覚える所を持たない）。
//   知らせることごとに、別々に数える。数か、中身の印（`#` の後ろ）が変われば、新しい知らせ。前の実行を読めなければ、知らせる。
// - ジョブから受け取るのは、決めた形の、数と印だけ。形が違えば、「結果が読めない」と知らせる。
// 終了コード：0＝済んだ／1＝止まる／2＝使い方が違う。
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { HOSTING_ACCOUNT } from '../../packages/domain/src/neighbor.ts';

/** この道具が読むワークフローと、載せるジョブ（id → 知らせに出す名前）。 */
export const WORKFLOW = 'weekly.yml';
export const JOBS = { pictures: '絵', mapdata: '地図' };
/** 知らせのジョブの名前の頭と、知らせの間の字。 */
export const NOTICE = '知らせ';
const BAR = '｜';
/** 同じ知らせを、出さない長さ。4週めの実行が、数時間早く始まっても、出る。 */
export const QUIET_MS = 26 * 86_400_000;
const WAIT_MS = 20_000;

const COUNT = /^\d{1,6}$/;
const MARK = /^(?:[0-9a-f]{6})?$/;

/**
 * 載せるジョブの答え（ワークフローの `needs`）から、知らせることの一覧を作る。返すもの：{ text, always } の配列。
 * always：続いていても、毎回知らせる（その週は、載せられていないか、その回だけのこと）。
 * needs：{ plan: { result, outputs }, pictures: …, mapdata: … }。
 */
export function itemsOf(needs) {
  const items = [];
  const add = (text, always = false) => {
    if (!items.some((item) => item.text === text)) items.push({ text, always });
  };
  // 始めてよいかのジョブが落ちたら、その赤で、もう知らせになる。始めない、と決めた回は、知らせることが無い。
  const { result: planned, outputs: { ready } = {} } = needs?.plan ?? {};
  if (planned === 'failure' || (planned === 'success' && ready === 'false')) return items;
  if (planned !== 'success' || ready !== 'true') {
    add(`始めてよいか：${planned === 'cancelled' ? '途中で切れた' : '結果が読めない'}`, true);
    return items;
  }
  for (const [id, name] of Object.entries(JOBS)) {
    const { result, outputs = {} } = needs[id] ?? {};
    const { state, key } = outputs;
    const addNews = (news) => {
      if (news !== null && news.count > 0) add(`${name}：新しいこと ${news.count}`, true);
    };
    const counted = (field) => {
      const [count, mark] = [outputs[field], outputs[`${field}_mark`] ?? ''];
      if (!COUNT.test(count ?? '') || !MARK.test(mark)) return null;
      return { count: Number(count), mark: mark === '' ? '' : ` #${mark}` };
    };
    // 落ちたジョブは、自分の赤で知らせる。時間で切れたジョブは、ここで言う。どちらも、「新しいこと」が分かっていれば、足す：載せ終えたあと
    // （載せたものを見る段）で落ちたのなら、置き場所の記録は、もう、知らせたあとの形なので、次の週には出ない。載せる前なら、次の週にも出る。
    if (result === 'failure' || result === 'cancelled') {
      if (result === 'cancelled') add(`${name}：途中で切れた`, true);
      addNews(counted('news'));
      continue;
    }
    const made = state === 'same' || state === 'changed';
    const [failed, waiting, news] = made ? [counted('failed'), id === 'mapdata' ? counted('waiting') : { count: 0 }, id === 'mapdata' ? counted('news') : { count: 0 }] : [];
    const known = result === 'success' && (key === 'ok' || key === 'soon') && (made ? failed !== null && waiting !== null && news !== null : state === 'held' || state === 'stopped');
    if (!known) {
      add(`${name}：結果が読めない`, true);
      continue;
    }
    if (state === 'held') add(`${name}：保留のまま`);
    if (state === 'stopped') add(`${name}：止めたまま`);
    if (made) {
      addNews(news);
      if (failed.count > 0) add(`${name}：取れないもの ${failed.count}${failed.mark}`);
      if (waiting.count > 0) add(`${name}：片付けを待つもの ${waiting.count}${waiting.mark}`);
    }
    if (key === 'soon') add('鍵：期限が近い');
  }
  return items;
}

/** 知らせのジョブの名前。 */
export const titleOf = (texts) => [NOTICE, ...texts].join(BAR);
/** 知らせのジョブの名前から、知らせたこと。知らせのジョブでなければ、空。 */
export const toldIn = (name) => (typeof name === 'string' && name.startsWith(`${NOTICE}${BAR}`) ? name.split(BAR).slice(1) : []);

/**
 * 前の実行が、`QUIET_MS` のあいだに知らせたこと（集まり）。読めなければ、投げる。
 * 数えるのは、main の、このワークフローの、ほかの実行の、落ちた知らせのジョブだけ（やり直した分も）。
 */
export async function toldBefore({ api, repository, token, runId, now, fetchFn = fetch }) {
  const read = async (path) => {
    const res = await fetchFn(`${api}/repos/${repository}/${path}`, { headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(WAIT_MS) });
    if (res.status !== 200) throw new Error(`GitHub が ${res.status} を返した`);
    return res.json();
  };
  const since = now - QUIET_MS;
  const day = new Date(since).toISOString().slice(0, 10);
  const { workflow_runs: runs } = await read(`actions/workflows/${WORKFLOW}/runs?branch=main&created=${encodeURIComponent(`>=${day}`)}&per_page=100`);
  if (!Array.isArray(runs)) throw new Error('実行の一覧が、決めた形でない');
  const told = new Set();
  for (const run of runs) {
    if (String(run?.id) === String(runId) || run?.head_branch !== 'main' || !(Date.parse(run.created_at) > since)) continue;
    const { jobs } = await read(`actions/runs/${run.id}/jobs?filter=all&per_page=100`);
    if (!Array.isArray(jobs)) throw new Error('ジョブの一覧が、決めた形でない');
    for (const job of jobs) if (job?.conclusion === 'failure') for (const text of toldIn(job.name)) told.add(text);
  }
  return told;
}

/**
 * 道具としての動き。返すもの：終了コード。
 * io：環境変数・GitHub を読む関数・出力の先（試験のために、差し替えられる）。
 */
export async function main(args, { env = process.env, fetchFn = fetch, now = Date.now(), hosting = HOSTING_ACCOUNT, log = console.log, error = console.error, append = appendFileSync } = {}) {
  const write = (text) => {
    if (env.GITHUB_OUTPUT) append(env.GITHUB_OUTPUT, text);
  };
  const [command] = args;
  if (args.length !== 1 || !['named', 'tally'].includes(command)) {
    error('使い方：node tools/deploy/weekly.mjs <named|tally>');
    return 2;
  }
  if (command === 'named') {
    log(hosting === null ? '置き場所のアカウントの名前が、まだ決まっていないので、載せない。' : '置き場所のアカウントの名前は、決まっている。');
    write(`named=${hosting !== null}\n`);
    return 0;
  }

  let items;
  try {
    items = itemsOf(JSON.parse(env.NEEDS ?? ''));
  } catch {
    error('NEEDS に、ジョブの答え（JSON）が無い。');
    return 1;
  }
  let told = new Set();
  if (items.some((item) => !item.always)) {
    try {
      told = await toldBefore({ api: env.GITHUB_API_URL ?? 'https://api.github.com', repository: env.GITHUB_REPOSITORY, token: env.GITHUB_TOKEN, runId: env.GITHUB_RUN_ID, now, fetchFn });
    } catch (e) {
      log(`前の実行を、読めない（${e instanceof Error ? e.message : '訳は、分からない'}）。続いていることも、知らせる。`);
    }
  }
  const due = items.filter((item) => item.always || !told.has(item.text)).map((item) => item.text);
  const lines = items.map((item) => `- ${item.text}${due.includes(item.text) ? '' : '（4週のうちに、知らせてある）'}`);
  const text = items.length === 0 ? '人に見てほしいことは、無い。' : `人に見てほしいこと（${items.length}）：\n${lines.join('\n')}`;
  log(text);
  if (env.GITHUB_STEP_SUMMARY) append(env.GITHUB_STEP_SUMMARY, `${text}\n`);
  write(`notify=${due.length > 0}\ntitle=${titleOf(due.length > 0 ? due : ['無し'])}\n`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = await main(process.argv.slice(2));
