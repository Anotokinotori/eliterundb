#!/usr/bin/env node
// 画像の置き場所（pictures）と、地図のデータの置き場所（mapdata）へ、載せる道具（DK-0123）。毎週の実行（.github/workflows/weekly.yml）が使う。
//
//   node tools/deploy/hosting.mjs key    --worker <pictures|mapdata>   鍵が生きていて、2つの置き場所にだけ届くか（読むだけ）
//   node tools/deploy/hosting.mjs deploy --worker <pictures|mapdata>   作ってある dist を載せる。載せた先が、決めた住所か
//   node tools/deploy/hosting.mjs check  --worker <pictures|mapdata>   決めた住所で、dist と同じ中身が返るか（鍵は使わない）
//
// - 鍵（CLOUDFLARE_API_TOKEN）は、環境変数から読む。アカウントの番号は、鍵から引く（置き場所だけのアカウント。DK-0121）。
// - key は、毎回、はじめに走らせる（載せるものが無い週も）。鍵の期限が近ければ、`key=soon` を書く（知らせるのは weekly.mjs）。
// - 記録は、だれでも読める。出すのは、決めた文と、数と、状態の番号だけ（アカウントの番号・ほかの物の名前・答えの中の字は、出さない）。
// 終了コード：0＝済んだ／1＝止まる／2＝使い方が違う。
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { HOSTING_ACCOUNT, NEIGHBOR_PORTS } from '../../packages/domain/src/neighbor.ts';
import { outcome, publicLines } from './publish.mjs';
import { targetFromOutput } from './smoke.mjs';

const API = 'https://api.cloudflare.com/client/v4';
/** 置き場所の Worker。鍵が届いてよいのは、この2つだけ。 */
export const HOSTING_WORKERS = Object.keys(NEIGHBOR_PORTS);
/** 1回の要求を待つ長さと、試し直すまでの間。 */
const [WAIT_MS, AGAIN_MS] = [20_000, 3_000];
/** 期限まで、この日数を切ったら、近いと知らせる（知らせは、4週に1度なので、切れる前に、2度は出る）。 */
export const SOON_DAYS = 45;
/** 載せたあと、中身がそろうまで、この間をあけて、この回数まで見る（5分。前に見たときは、2分のうちに、そろった）。 */
const [CHECK_TRIES, CHECK_WAIT_MS] = [61, 5_000];
/** 見比べるファイルの数（一覧のほかに）。 */
export const SAMPLES = 8;
/** 一覧（いちばん先に見る）と、道具の記録。 */
const INDEXES = { pictures: ['/list.json'], mapdata: ['/maps.json', '/make.json'] };

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * Cloudflare に、読むだけの問い合わせをする関数を作る。返すもの：{ status, body }（JSON でなければ、body は null）。
 * 届かない・返らない・混んでいる（429）・向こうの不調（5xx）は、間をあけて、もう1度だけ。それでも届かなければ、status は 0。
 */
function asker(token, { fetchFn, sleep }) {
  const once = async (path) => {
    try {
      const res = await fetchFn(`${API}${path}`, { headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(WAIT_MS) });
      const text = await res.text();
      let body = null;
      try {
        body = JSON.parse(text);
      } catch {
        // 下で、形が違うものとして扱う。
      }
      return { status: res.status, body };
    } catch {
      return { status: 0, body: null };
    }
  };
  return async (path) => {
    const first = await once(path);
    if (first.status !== 0 && first.status !== 429 && first.status < 500) return first;
    await sleep(AGAIN_MS);
    return once(path);
  };
}

/** 鍵で見えるアカウントが、ちょうど1つなら、その番号。違えば、投げる。 */
async function accountOf(ask) {
  const { status, body } = await ask('/accounts?per_page=50');
  const ids = status === 200 && Array.isArray(body?.result) ? body.result.map((one) => one?.id) : null;
  if (ids === null) throw new Error(`鍵で、アカウントを読めない（状態 ${status}）。鍵が消された・期限が切れた・値が違う、のどれか`);
  if (ids.length !== 1 || typeof ids[0] !== 'string' || !/^[0-9a-f]{32}$/.test(ids[0])) throw new Error(`鍵で見えるアカウントが、1つでない（${ids.length}）`);
  return ids[0];
}

/**
 * 鍵を確かめる。返すもの：{ account, key: 'ok' | 'soon', lines }。使ってはいけない鍵なら、投げる。
 * 見るもの：生きている・期限がある・決めた2つの Worker のほかが、見えない・共有のデータの一覧（D1・KV）を、断られる。
 * 断られるはずのものが、断られた、と読めないときも、投げる（届かなかったのを、断られた、と数えない）。
 */
export async function checkKey({ worker, token, fetchFn = fetch, sleep = (ms) => new Promise((done) => setTimeout(done, ms)), now = Date.now(), hosting = HOSTING_ACCOUNT }) {
  if (!token) throw new Error('鍵（CLOUDFLARE_API_TOKEN）が、環境 hosting に入っていない');
  const ask = asker(token, { fetchFn, sleep });
  const account = await accountOf(ask);
  const at = `/accounts/${account}`;

  const { status, body } = await ask(`${at}/tokens/verify`);
  if (status !== 200 || body?.result?.status !== 'active') throw new Error(`鍵が、使える状態でない（状態 ${status}）`);
  const until = Date.parse(body.result.expires_on ?? '');
  if (Number.isNaN(until)) throw new Error('鍵に、期限が付いていない（期限のある鍵に、作り直す）');
  const days = Math.floor((until - now) / 86_400_000);

  const scripts = await ask(`${at}/workers/scripts`);
  const names = scripts.status === 200 && Array.isArray(scripts.body?.result) ? scripts.body.result.map((one) => one?.id) : null;
  if (names === null) throw new Error(`鍵で、Worker の一覧を読めない（状態 ${scripts.status}）`);
  if (!names.includes(worker)) throw new Error(`鍵で、${worker} が見えない（Worker が無いか、鍵の相手に入っていない）`);
  const others = names.filter((name) => !HOSTING_WORKERS.includes(name)).length;
  if (others > 0) throw new Error(`鍵で、決めた2つのほかの Worker が見える（${others}）。鍵が広すぎるか、置き場所のアカウントに、ほかの物がある`);

  for (const [what, path] of [['D1', '/d1/database'], ['KV', '/storage/kv/namespaces']]) {
    const answer = await ask(`${at}${path}?per_page=5`);
    if (answer.status === 200) throw new Error(`鍵で、${what} の一覧が読める。鍵が広すぎる`);
    if (answer.status !== 401 && answer.status !== 403) throw new Error(`${what} の一覧を、断られるかが、読めない（状態 ${answer.status}）`);
  }

  // workers.dev の名前。この鍵で読めないことがあるので、読めたときだけ、照らす（載せたあとに、もう1度、載せた先の住所で照らす）。
  const subdomain = await ask(`${at}/workers/subdomain`);
  const readable = subdomain.status === 200 && typeof subdomain.body?.result?.subdomain === 'string';
  if (readable && subdomain.body.result.subdomain !== hosting) throw new Error('鍵のアカウントが、決めた置き場所のアカウント（packages/domain/src/neighbor.ts）でない');

  const key = days < SOON_DAYS ? 'soon' : 'ok';
  return { account, key, lines: [`鍵は、使える（期限まで ${days} 日）。見える Worker は ${names.length}（決めた2つのほかは 0）。D1 と KV は、断られた。アカウントの名前は、${readable ? '決めたとおり' : 'この鍵では読めない（載せた先の住所で照らす）'}。`] };
}

/** 載せる。返すもの：終了コード。wrangler の出力は、決めた形の行だけを、伏せて出す（publish.mjs）。 */
export async function deploy({ worker, env, fetchFn = fetch, sleep = (ms) => new Promise((done) => setTimeout(done, ms)), spawn = spawnSync, log, error, hosting = HOSTING_ACCOUNT }) {
  const token = env.CLOUDFLARE_API_TOKEN;
  const record = env.WRANGLER_OUTPUT_FILE_PATH;
  if (!token || !record) throw new Error('CLOUDFLARE_API_TOKEN か WRANGLER_OUTPUT_FILE_PATH が、無い');
  if (hosting === null) throw new Error('置き場所のアカウントの名前が、まだ決まっていない（packages/domain/src/neighbor.ts）');
  const account = await accountOf(asker(token, { fetchFn, sleep }));
  const run = spawn(process.execPath, [join(root, 'apps', 'server', 'scripts', 'wrangler.mjs'), `--worker=${worker}`, 'deploy'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...env, CLOUDFLARE_ACCOUNT_ID: account } });
  const { lines, hidden } = publicLines(`${run.stdout ?? ''}\n${run.stderr ?? ''}`);
  for (const line of lines) log(line);
  if (hidden) log(`（ほかの ${hidden} 行は、公開の記録に出していない）`);
  if (run.error) error(`wrangler を走らせられなかった（${run.error.name}）。`);
  const end = outcome(run, false);
  log(end.line);
  if (end.code !== 0) return end.code;
  const target = existsSync(record) ? targetFromOutput(readFileSync(record, 'utf8')) : null;
  if (target !== `https://${worker}.${hosting}.workers.dev`) throw new Error('載せた先の住所が、決めた置き場所でない（か、読めない）。どこへ載せたかを、Cloudflare の画面で見る');
  return 0;
}

/** dist の中の、配られるファイルの道（`_headers` のほか）。並びは、名前の順。 */
export const servedFiles = (dist) =>
  readdirSync(dist, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(dist.length).replaceAll('\\', '/'))
    .filter((path) => path !== '/_headers')
    .sort();

/** 見比べるファイル：一覧と、残りから、等しい間で `SAMPLES` 個（はじめと終わりを含む）。 */
export function samplesOf(worker, files) {
  const indexes = INDEXES[worker];
  const rest = files.filter((path) => !indexes.includes(path));
  const count = Math.min(SAMPLES, rest.length);
  const picked = Array.from({ length: count }, (_, i) => rest[count === 1 ? 0 : Math.round((i * (rest.length - 1)) / (count - 1))]);
  return [...indexes, ...new Set(picked)];
}

/**
 * 決めた住所で、dist と同じ中身が、別のアカウントのサイトから使えるヘッダーつきで返るか。返るまで、間をあけて、見直す
 * （載せた直後は、新しいファイルが、短いあいだ 404 になることがある）。返すもの：見比べたファイルの数。そろわなければ、投げる。
 */
export async function checkServed({ worker, dist, origin, fetchFn = fetch, sleep = (ms) => new Promise((done) => setTimeout(done, ms)), tries = CHECK_TRIES }) {
  const samples = samplesOf(worker, servedFiles(dist));
  const wrong = async (path) => {
    const want = readFileSync(join(dist, path));
    try {
      const res = await fetchFn(`${origin}${path}`, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(WAIT_MS) });
      if (res.status !== 200) return `状態 ${res.status}`;
      if (res.headers.get('cross-origin-resource-policy') !== 'cross-origin') return 'ほかのサイトから使う印が無い';
      if (worker === 'mapdata' && res.headers.get('access-control-allow-origin') !== '*') return 'ほかのサイトから読む印が無い';
      return Buffer.from(await res.arrayBuffer()).equals(want) ? null : '中身が違う';
    } catch {
      return '届かない';
    }
  };
  // 1回ぶんは、まとめて頼む（どれも返らないときも、1回は `WAIT_MS` で終わる。全部で 25 分ほど）。
  let left = samples.map((path) => ({ path, problem: null }));
  for (let i = 0; i < tries && left.length > 0; i++) {
    if (i > 0) await sleep(CHECK_WAIT_MS);
    left = (await Promise.all(left.map(async ({ path }) => ({ path, problem: await wrong(path) })))).filter(({ problem }) => problem !== null);
  }
  if (left.length > 0) throw new Error(`載せたものが、置き場所で、そろわない（${samples.length} のうち ${left.length}。${left[0].problem}）`);
  return samples.length;
}

/**
 * 道具としての動き。返すもの：終了コード。
 * io：環境変数・要求を出す関数・走らせる関数・出力の先（試験のために、差し替えられる）。
 */
export async function main(args, { env = process.env, fetchFn = fetch, sleep, spawn, now, hosting = HOSTING_ACCOUNT, distOf = (worker) => join(root, 'apps', worker, 'dist'), log = console.log, error = console.error, append = appendFileSync } = {}) {
  const [command, flag, worker] = args;
  if (args.length !== 3 || !['key', 'deploy', 'check'].includes(command) || flag !== '--worker' || !HOSTING_WORKERS.includes(worker)) {
    error(`使い方：node tools/deploy/hosting.mjs <key|deploy|check> --worker <${HOSTING_WORKERS.join('|')}>`);
    return 2;
  }
  const say = (line) => log(line);
  try {
    if (command === 'key') {
      const { account, key, lines } = await checkKey({ worker, token: env.CLOUDFLARE_API_TOKEN, fetchFn, hosting, ...(sleep && { sleep }), ...(now && { now }) });
      if (env.GITHUB_ACTIONS) say(`::add-mask::${account}`);
      for (const line of lines) say(line);
      if (env.GITHUB_OUTPUT) append(env.GITHUB_OUTPUT, `key=${key}\n`);
      return 0;
    }
    if (command === 'deploy') return await deploy({ worker, env, fetchFn, hosting, log: say, error, ...(sleep && { sleep }), ...(spawn && { spawn }) });
    if (hosting === null) throw new Error('置き場所のアカウントの名前が、まだ決まっていない（packages/domain/src/neighbor.ts）');
    const count = await checkServed({ worker, dist: distOf(worker), origin: `https://${worker}.${hosting}.workers.dev`, fetchFn, ...(sleep && { sleep }) });
    say(`置き場所が、載せたものと同じ中身を返した（見比べたファイル ${count}）。`);
    return 0;
  } catch (e) {
    const text = `${worker}：${e instanceof Error ? e.message : '済まなかった'}。`;
    error(text);
    if (env.GITHUB_ACTIONS) say(`::error::${text}`);
    return 1;
  }
}

// 終了コードは、決めて置くだけにする（通信のあとに、すぐ終わらせない。開いたつながりを、Node に閉じさせる）。
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = await main(process.argv.slice(2));
