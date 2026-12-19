#!/usr/bin/env node
// 載せた先が、いま載せた版で答えるかを確かめる（DK-0032）。読むだけ。鍵は使わない。
// 載せた先の場所（URL）は、出力に書かない（ワークフローの記録は、だれでも読める）。
//
//   node tools/deploy/smoke.mjs --commit <載せた版> (--url <出どころ> | --output <wrangler の出力の記録>)
//
// 見るもの：/api/health が、その版の番号つきで答える。/ が、画面の最初の HTML を返す。
//           どちらの応答にも、検索に載せない印が付いている。/ には、読み込む先を絞るヘッダーが付いている（DK-0034）。
//           /api/health/data が、共有のデータ（D1）の表の版つきで答える（DK-0068）。止めていて、断られたときは、
//           確かめていない、と知らせて、通す。
// 知らせるもの：止める切り替え（DK-0065）が、入っている・読めない値で、全部を止めている。知らせるだけで、止めない
//           （止めたまま、直した版を載せることがある。検証用の環境で止めると、本番へ進めなくなる）。
//           ログインと、管理者の設定の秘密（DK-0069〜DK-0072）が、そろっていない（まだ入れていない・決めた書き方でない）。これも、知らせるだけ。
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
  const seen = await read(origin, commit, fetchFn);
  return typeof seen === 'string' ? seen : null;
}

/** 止めている、の断り（状態 503 と、この名前の組み合わせ）。共有のデータの口が、こう答えたら、確かめられなかった、と読む。 */
const STOPPED = ['maintenance', 'feature-stopped'];

/**
 * 共有のデータ（D1）の口を、1回読む（DK-0068）。合っていなければ、その理由（文字）。
 * 合っていれば、表の版（0 以上の整数）。止めていて、確かめられなければ、null。
 */
async function readData(origin, fetchFn) {
  const res = await fetchFn(new URL('/api/health/data', origin), { redirect: 'error', cache: 'no-store' });
  let body = null;
  try {
    body = await res.json();
  } catch {
    // 下で、状態の番号か、形で、答える。
  }
  if (res.status === 503 && STOPPED.includes(body?.error)) return null;
  if (res.status !== 200) return `/api/health/data が ${res.status} を返した`;
  if (body?.status !== 'ok' || !Number.isSafeInteger(body.schema) || body.schema < 0) return '/api/health/data が、決めた形でない';
  return body.schema;
}

/** 共有のデータの口の結果を、知らせに直す。level：notice（確かめていない）か、null（ふつうの行）。 */
export function dataNote(schema) {
  if (schema === null) return { level: 'notice', text: '止めているので、共有のデータ（D1）は、確かめていない（DK-0068）。' };
  return { level: null, text: `共有のデータ（D1）が、読めた（表の版 ${schema}）。` };
}

/** 1回読む。合っていなければ、その理由（文字）。合っていれば、/api/health の halt と login の欄と、共有のデータの表の版を持つ入れ物。 */
async function read(origin, commit, fetchFn) {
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
  if (!noindex(health)) return '/api/health に、検索に載せない印（X-Robots-Tag: noindex）が無い';
  const page = await fetchFn(new URL('/', origin), { redirect: 'error', cache: 'no-store' });
  if (page.status !== 200) return `/ が ${page.status} を返した`;
  if (!/^text\/html\b/.test(page.headers.get('content-type') ?? '')) return '/ が HTML を返さなかった';
  if (!(await page.text()).includes('<div id="root">')) return '/ の HTML に、画面の根が無い';
  if (!noindex(page)) return '/ に、検索に載せない印（X-Robots-Tag: noindex）が無い';
  if (!/(^|;)\s*default-src 'none'/.test(page.headers.get('content-security-policy') ?? '')) return '/ に、読み込む先を絞るヘッダー（Content-Security-Policy）が無い';
  const data = await readData(origin, fetchFn);
  if (typeof data === 'string') return data;
  return { halt: body.halt, login: body.login, data };
}

/** 機能の名前の形（packages/api-contract の決まり）。 */
const FEATURE = /^[a-z]+(?:-[a-z]+)*$/;

/**
 * 止める切り替え（DK-0065）の今を、知らせに直す。知らせることが無ければ null。
 * level：warning（読めない値で、全部を止めている・欄が、決めた形でない）か、notice（止めるものが、入っている）。
 * 文に入れるのは、決めた形の名前と、数だけ（載せた先の答えの中の字を、そのまま、記録に出さない）。
 */
export function haltNote(halt) {
  const shaped = halt !== null && typeof halt === 'object' && typeof halt.all === 'boolean' && typeof halt.site === 'boolean' && typeof halt.later === 'boolean' && typeof halt.readable === 'boolean' && Array.isArray(halt.features);
  if (!shaped) return { level: 'warning', text: '/api/health の halt が、決めた形でない（止める切り替えの今が、分からない）。' };
  if (!halt.readable) return { level: 'warning', text: '止める切り替え（HALT）が、読めない値で、全部の道を止めている。載せた先で、値を直す（DK-0065）。' };
  const names = halt.features.filter((name) => typeof name === 'string' && name.length <= 64 && FEATURE.test(name)).slice(0, 16);
  const others = halt.features.length - names.length;
  const stopped = [...(halt.all ? ['all'] : []), ...(halt.site ? ['site'] : []), ...(halt.later ? ['later'] : []), ...names, ...(others > 0 ? [`ほか ${others} 個`] : [])];
  if (stopped.length === 0) return null;
  return { level: 'notice', text: `止める切り替えが、入っている（${stopped.join('・')}）。止めたままでよいかを、確かめる（DK-0065）。` };
}

/** 載せた先の秘密の、様子の名前（apps/server の login/session.ts の `SecretState`）。 */
const SECRET_STATES = ['ready', 'missing', 'unreadable'];

/**
 * ログインの秘密（DK-0069・DK-0070・DK-0071）と、管理者の設定（DK-0072）の今を、知らせに直す。そろっていれば（知らせることが無ければ）null。
 * level：warning（決めた書き方でない値が、入っている・欄が、決めた形でない）か、notice（まだ、入っていない）。
 * 文に入れるのは、決めた名前だけ（載せた先の答えの中の字を、そのまま、記録に出さない。ログインの代の値も、出さない）。
 */
export function loginNote(login) {
  const states = [
    ['SESSION_EPOCH', login?.epoch?.state],
    ['GATE_KEY', login?.gate?.state],
    ['DISCORD_CLIENT_ID', login?.discord?.id],
    ['DISCORD_CLIENT_SECRET', login?.discord?.secret],
    ['ADMIN_DISCORD_ID', login?.admin?.id],
    ['ADMIN_PASSKEYS', login?.admin?.passkeys],
  ];
  if (states.some(([, state]) => !SECRET_STATES.includes(state))) return { level: 'warning', text: '/api/health の login が、決めた形でない（ログインの秘密の今が、分からない）。' };
  const lacking = states.filter(([, state]) => state !== 'ready');
  if (lacking.length === 0) return null;
  const level = lacking.some(([, state]) => state === 'unreadable') ? 'warning' : 'notice';
  const list = lacking.map(([name, state]) => `${name}：${state === 'missing' ? 'まだ無い' : '決めた書き方でない'}`).join('・');
  return { level, text: `ログインの秘密が、そろっていない（${list}）。そろうまで、ログイン・入口の鍵・管理の道の、どれかが、効かない（DK-0069・DK-0070・DK-0071・DK-0072）。` };
}

/** 応答に、検索に載せない印が付いているか。 */
const noindex = (res) => (res.headers.get('x-robots-tag') ?? '').split(',').some((v) => v.trim().toLowerCase() === 'noindex');

/**
 * 決めた回数まで、待って読み直す。合えば null、合わないままなら、最後の理由を返す。
 * 合ったときに、止める切り替えが入っていれば、知らせを出す（止めない）。ログインの秘密が、そろっていなければ、それも。
 * 共有のデータの表の版（か、確かめていないこと）も、出す。
 * log：途中の様子を出す関数。waitMs：読み直すまでに待つ長さ。actions：知らせを、GitHub Actions の注釈の形で出すか。
 */
export async function waitFor(origin, commit, { tries = 12, waitMs = 5000, fetchFn = fetch, log = console.log, actions = false } = {}) {
  let problem = '';
  for (let i = 1; i <= tries; i++) {
    let seen;
    try {
      seen = await read(origin, commit, fetchFn);
      problem = typeof seen === 'string' ? seen : null;
    } catch (e) {
      problem = `読めなかった（${e instanceof Error ? e.name : 'エラー'}）`;
    }
    if (!problem) {
      log(`載せた先が、版 ${commit.slice(0, 7)} で答えた（${i} 回め）。`);
      const note = haltNote(seen.halt);
      if (note !== null) log(actions ? `::${note.level}::${note.text}` : note.text);
      const login = loginNote(seen.login);
      if (login !== null) log(actions ? `::${login.level}::${login.text}` : login.text);
      const data = dataNote(seen.data);
      log(actions && data.level !== null ? `::${data.level}::${data.text}` : data.text);
      return null;
    }
    log(`${i} 回め：${problem}`);
    if (i < tries) await new Promise((r) => setTimeout(r, waitMs));
  }
  return problem || '読めなかった';
}

/**
 * 道具としての動き。返すもの：終了コード（0＝合った／1＝合わない／2＝使い方が違う）。
 * io：環境変数・載せた先を読む関数・待ち方・出力の先（試験のために、差し替えられる）。
 */
export async function main(args, { env = process.env, fetchFn = fetch, tries, waitMs, log = console.log, error = console.error } = {}) {
  const opt = (name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const commit = opt('--commit');
  let origin = null;
  try {
    origin = opt('--url') ? new URL(opt('--url')).origin : opt('--output') ? targetFromOutput(readFileSync(opt('--output'), 'utf8')) : null;
  } catch {
    origin = null;
  }
  if (!commit || !/^[0-9a-f]{40}$/.test(commit) || !origin) {
    error('使い方：node tools/deploy/smoke.mjs --commit <40桁の版> (--url <出どころ> | --output <wrangler の出力の記録>)');
    return 2;
  }
  const problem = await waitFor(origin, commit, { fetchFn, log, actions: Boolean(env.GITHUB_ACTIONS), ...(tries === undefined ? {} : { tries }), ...(waitMs === undefined ? {} : { waitMs }) });
  if (problem === null) return 0;
  error(`載せた先が、版 ${commit.slice(0, 7)} で答えない：${problem}`);
  return 1;
}

// 終了コードは、決めて置くだけにする（通信のあとに、すぐ終わらせない）。
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = await main(process.argv.slice(2));
