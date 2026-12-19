import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { check, dataNote, haltNote, loginNote, main, targetFromOutput, waitFor } from './smoke.mjs';

const C = 'a'.repeat(40);
const ROBOTS = { 'x-robots-tag': 'noindex, nofollow, noarchive' };
const PAGE_HEADERS = { 'content-type': 'text/html; charset=utf-8', ...ROBOTS, 'content-security-policy': "default-src 'none'; script-src 'self'" };
const HTML = '<!doctype html><div id="root"></div>';
const NO_HALT = { all: false, site: false, later: false, features: [], readable: true };
const LOGIN = { epoch: { state: 'ready', value: '2026-12-19' }, gate: { state: 'ready' }, discord: { id: 'ready', secret: 'ready' }, admin: { id: 'ready', passkeys: 'ready' } };
const healthy = (body = { status: 'ok', commit: C, halt: NO_HALT, login: LOGIN }, headers = ROBOTS) => Response.json(body, { headers });
const DATA_OK = '共有のデータ（D1）が、読めた（表の版 0）。';
const data = (body = { status: 'ok', schema: 0 }, status = 200) => Response.json(body, { status, headers: ROBOTS });
const site = (over = {}) => async (url) => {
  const path = new URL(url).pathname;
  if (path === '/api/health') return over.health ?? healthy();
  if (path === '/api/health/data') return over.data ?? data();
  return over.page ?? new Response(HTML, { headers: PAGE_HEADERS });
};

test('載せた版で答えれば、通る', async () => {
  assert.equal(await check('https://x.example', C, site()), null);
});

test('読むときは、行き先の付け替えに付いていかず、覚えた答えを使わない（3つの口とも）', async () => {
  const seen = [];
  const answer = site();
  const recording = async (url, init) => {
    seen.push([new URL(url).pathname, init]);
    return answer(url);
  };
  assert.equal(await check('https://x.example', C, recording), null);
  const how = { redirect: 'error', cache: 'no-store' };
  assert.deepEqual(seen, [['/api/health', how], ['/', how], ['/api/health/data', how]]);
});

test('前の版・違う形・画面でない答えは、理由つきで止める', async () => {
  assert.match(await check('https://x.example', C, site({ health: healthy({ status: 'ok', commit: 'b'.repeat(40) }) })), /版が違う/);
  assert.match(await check('https://x.example', C, site({ health: healthy({ status: 'ok' }) })), /版が違う/);
  assert.match(await check('https://x.example', C, site({ health: healthy({ status: 'ng', commit: C }) })), /ok でない/);
  assert.match(await check('https://x.example', C, site({ health: new Response('x', { status: 503 }) })), /503/);
  assert.match(await check('https://x.example', C, site({ health: new Response('<html>') })), /JSON/);
  assert.match(await check('https://x.example', C, site({ page: new Response('{}', { headers: { 'content-type': 'application/json' } }) })), /HTML を返さなかった/);
  assert.match(await check('https://x.example', C, site({ page: new Response('<p>', { headers: { 'content-type': 'text/html' } }) })), /画面の根/);
});

test('検索に載せない印と、読み込む先を絞るヘッダーが付いていなければ、理由つきで止める', async () => {
  const page = (headers) => new Response(HTML, { headers: { 'content-type': 'text/html', ...headers } });
  assert.match(await check('https://x.example', C, site({ health: healthy(undefined, {}) })), /\/api\/health に、検索に載せない印/);
  assert.match(await check('https://x.example', C, site({ health: healthy(undefined, { 'x-robots-tag': 'nofollow' }) })), /\/api\/health に、検索に載せない印/);
  assert.match(await check('https://x.example', C, site({ health: healthy(undefined, { 'x-robots-tag': 'all, noindexing' }) })), /\/api\/health に、検索に載せない印/);
  assert.match(await check('https://x.example', C, site({ page: page({ 'content-security-policy': "default-src 'none'" }) })), /\/ に、検索に載せない印/);
  assert.match(await check('https://x.example', C, site({ page: page(ROBOTS) })), /Content-Security-Policy/);
  assert.match(await check('https://x.example', C, site({ page: page({ ...ROBOTS, 'content-security-policy': "script-src 'self'" }) })), /Content-Security-Policy/);
  assert.match(await check('https://x.example', C, site({ page: page({ ...ROBOTS, 'content-security-policy': "default-src 'self'" }) })), /Content-Security-Policy/);
  // 大文字と小文字・並びが違っても、付いていれば通る
  assert.equal(await check('https://x.example', C, site({ health: healthy(undefined, { 'X-Robots-Tag': 'NOFOLLOW, NoIndex' }), page: page({ 'x-robots-tag': 'noindex', 'content-security-policy': "base-uri 'none'; default-src 'none'" }) })), null);
});

test('wrangler の出力の記録から、載せた先を取り出す', () => {
  const lines = [
    JSON.stringify({ type: 'wrangler-session', version: 1 }),
    'not json',
    JSON.stringify({ type: 'deploy', version: 1, worker_name: 'w', targets: ['https://w.example.workers.dev'] }),
    '',
  ].join('\n');
  assert.equal(targetFromOutput(lines), 'https://w.example.workers.dev');
  assert.equal(targetFromOutput(JSON.stringify({ type: 'deploy', targets: ['w.example.workers.dev'] })), 'https://w.example.workers.dev');
  assert.equal(targetFromOutput(JSON.stringify({ type: 'deploy', targets: ['schedule: * * * * *'] })), null);
  assert.equal(targetFromOutput(JSON.stringify({ type: 'deploy', targets: [] })), null);
  assert.equal(targetFromOutput(''), null);
});

test('wrangler の出力の記録：載せた記録（type が deploy）だけを読み、2つあれば、あとのものを取る', () => {
  const line = (type, target) => JSON.stringify({ type, version: 1, targets: [target] });
  // 載せた記録でない行に、場所の形の値があっても、読まない
  assert.equal(targetFromOutput([line('deploy', 'https://a.example'), line('version-upload', 'https://other.example')].join('\n')), 'https://a.example');
  assert.equal(targetFromOutput(line('pages-deploy', 'https://other.example')), null);
  assert.equal(targetFromOutput([line('deploy', 'https://first.example'), line('deploy', 'https://last.example'), ''].join('\n')), 'https://last.example');
});

test('待って読み直す：合えば null。決めた回数まで合わなければ、最後の理由を返す', async () => {
  const B = 'b'.repeat(40);
  /** n 回めの /api/health から、今の版で答える（それまでは、前の版）。 */
  const turning = (n) => {
    const seen = { health: 0, page: 0, data: 0 };
    const fetchFn = async (url) => {
      if (new URL(url).pathname === '/api/health') return healthy({ status: 'ok', commit: ++seen.health >= n ? C : B, halt: NO_HALT, login: LOGIN });
      if (new URL(url).pathname === '/api/health/data') return ++seen.data && data();
      seen.page++;
      return new Response(HTML, { headers: PAGE_HEADERS });
    };
    return { fetchFn, seen };
  };
  const lines = [];
  const late = turning(3);
  assert.equal(await waitFor('https://x.example', C, { waitMs: 0, tries: 5, fetchFn: late.fetchFn, log: (l) => lines.push(l) }), null);
  // 合ったら、そこで読むのをやめる
  assert.deepEqual(late.seen, { health: 3, page: 1, data: 1 });
  assert.equal(lines.length, 4);
  assert.match(lines[2], /3 回め/);
  assert.equal(lines[3], DATA_OK);

  const never = turning(99);
  assert.match(await waitFor('https://x.example', C, { waitMs: 0, tries: 3, fetchFn: never.fetchFn, log: () => {} }), /版が違う/);
  assert.deepEqual(never.seen, { health: 3, page: 0, data: 0 });
  // つながらないときも、理由を返す（null にしない）
  const down = async () => {
    throw new TypeError('fetch failed');
  };
  assert.match(await waitFor('https://x.example', C, { waitMs: 0, tries: 2, fetchFn: down, log: () => {} }), /読めなかった（TypeError）/);
});

test('止める切り替えの今を、知らせに直す（DK-0065）：何も止めていなければ、知らせない', () => {
  assert.equal(haltNote(NO_HALT), null);
  // 読める値で、止めるものが入っている：notice。並びは、all・site・機能の名前
  assert.deepEqual(haltNote({ ...NO_HALT, site: true }), { level: 'notice', text: '止める切り替えが、入っている（site）。止めたままでよいかを、確かめる（DK-0065）。' });
  assert.deepEqual(haltNote({ ...NO_HALT, all: true }), { level: 'notice', text: '止める切り替えが、入っている（all）。止めたままでよいかを、確かめる（DK-0065）。' });
  assert.deepEqual(haltNote({ ...NO_HALT, features: ['sync'] }), { level: 'notice', text: '止める切り替えが、入っている（sync）。止めたままでよいかを、確かめる（DK-0065）。' });
  assert.match(haltNote({ all: true, site: true, later: false, features: ['sync', 'ai-entry'], readable: true }).text, /（all・site・sync・ai-entry）/);
  // あとでよいものを休む切り替え（later。DK-0067）も、出す。並びは、all・site・later・機能の名前
  assert.deepEqual(haltNote({ ...NO_HALT, later: true }), { level: 'notice', text: '止める切り替えが、入っている（later）。止めたままでよいかを、確かめる（DK-0065）。' });
  assert.match(haltNote({ all: true, site: true, later: true, features: ['sync'], readable: true }).text, /（all・site・later・sync）/);
  // 読めない値：warning（止めるものの並びより、先に見る）
  const unreadable = haltNote({ all: true, site: false, later: false, features: [], readable: false });
  assert.equal(unreadable.level, 'warning');
  assert.match(unreadable.text, /読めない値で、全部の道を止めている/);
  assert.equal(haltNote({ all: false, site: false, later: false, features: [], readable: false }).level, 'warning');
});

test('止める切り替えの欄が、決めた形でなければ、warning（知らせずに通さない）', () => {
  const odd = [undefined, null, 'site', 1, true, [], {}, { all: false, site: false, features: [], readable: true }, { ...NO_HALT, later: undefined }, { ...NO_HALT, later: 'true' }, { ...NO_HALT, later: 1 }, { ...NO_HALT, all: undefined }, { ...NO_HALT, all: 'true' }, { ...NO_HALT, site: 0 }, { ...NO_HALT, site: null }, { ...NO_HALT, readable: 'false' }, { ...NO_HALT, readable: undefined }, { ...NO_HALT, features: 'sync' }, { ...NO_HALT, features: null }, { ...NO_HALT, features: { length: 0 } }];
  for (const halt of odd) {
    const note = haltNote(halt);
    assert.equal(note?.level, 'warning', JSON.stringify(halt));
    assert.match(note.text, /決めた形でない/, JSON.stringify(halt));
  }
});

test('知らせの文に入れるのは、決めた形の名前と、数だけ（載せた先の答えの中の字を、そのまま出さない）', () => {
  const planted = ['x\n::error::y', '::warning::z', 'A', 'a b', 'a--b', '-a', 'a-', 'a1', '', 'a'.repeat(65), 1, null, ['sync'], { name: 'sync' }, 'あ', '%0A'];
  const note = haltNote({ ...NO_HALT, features: ['sync', ...planted, 'ai-entry'] });
  assert.deepEqual(note, { level: 'notice', text: `止める切り替えが、入っている（sync・ai-entry・ほか ${planted.length} 個）。止めたままでよいかを、確かめる（DK-0065）。` });
  // 名前でない値だけでも、数は出る（止まっていることは、知らせる）
  assert.match(haltNote({ ...NO_HALT, features: ['::error::x'] }).text, /（ほか 1 個）/);
  // 名前は、16 個まで。あとは、数
  const many = Array.from({ length: 40 }, (_, i) => 'f' + 'x'.repeat(i));
  const long = haltNote({ ...NO_HALT, features: many });
  assert.match(long.text, new RegExp(`（${many.slice(0, 16).join('・')}・ほか 24 個）`));
  // 長さの境目：64 字は、名前。65 字は、数
  assert.match(haltNote({ ...NO_HALT, features: ['a'.repeat(64)] }).text, new RegExp(`（${'a'.repeat(64)}）`));
  // どの知らせも、1行。注釈の区切り（::）・% を持たない
  for (const halt of [undefined, NO_HALT, { ...NO_HALT, readable: false }, { all: true, site: true, later: false, features: ['sync', ...planted], readable: true }]) {
    const text = haltNote(halt)?.text ?? '';
    assert.doesNotMatch(text, /[\r\n%]|::/, JSON.stringify(halt));
  }
});

test('合ったあとに、止める切り替えの知らせを出す。知らせがあっても、止めない（null を返す）', async () => {
  const run = async (halt, actions) => {
    const lines = [];
    const body = halt === 'missing' ? { status: 'ok', commit: C, login: LOGIN } : { status: 'ok', commit: C, halt, login: LOGIN };
    const result = await waitFor('https://x.example', C, { waitMs: 0, tries: 2, fetchFn: site({ health: healthy(body) }), log: (l) => lines.push(l), ...(actions === undefined ? {} : { actions }) });
    return { result, lines };
  };
  // 何も止めていない：知らせない
  assert.deepEqual(await run(NO_HALT), { result: null, lines: [`載せた先が、版 ${C.slice(0, 7)} で答えた（1 回め）。`, DATA_OK] });
  // 止めるものが入っている：合った行のあとに、1行
  const stopped = await run({ ...NO_HALT, site: true });
  assert.equal(stopped.result, null);
  assert.deepEqual(stopped.lines, [`載せた先が、版 ${C.slice(0, 7)} で答えた（1 回め）。`, '止める切り替えが、入っている（site）。止めたままでよいかを、確かめる（DK-0065）。', DATA_OK]);
  // GitHub Actions の上では、注釈の形で出す（止めるものは notice、読めない値と、決めた形でない欄は warning）
  assert.equal((await run({ ...NO_HALT, site: true }, true)).lines[1], '::notice::止める切り替えが、入っている（site）。止めたままでよいかを、確かめる（DK-0065）。');
  const unreadable = await run({ all: true, site: false, later: false, features: [], readable: false }, true);
  assert.equal(unreadable.result, null);
  assert.match(unreadable.lines[1], /^::warning::止める切り替え（HALT）が、読めない値で、全部の道を止めている/);
  const missing = await run('missing', true);
  assert.equal(missing.result, null);
  assert.match(missing.lines[1], /^::warning::\/api\/health の halt が、決めた形でない/);
  assert.equal((await run('missing', false)).lines[1], '/api/health の halt が、決めた形でない（止める切り替えの今が、分からない）。');
  // 読み直して合ったときも、出す（載せてすぐは、前の版が答える）
  let asked = 0;
  const late = async (url) => (new URL(url).pathname === '/api/health' ? healthy({ status: 'ok', commit: ++asked >= 2 ? C : 'b'.repeat(40), halt: { ...NO_HALT, site: true }, login: LOGIN }) : new URL(url).pathname === '/api/health/data' ? data() : new Response(HTML, { headers: PAGE_HEADERS }));
  const waited = [];
  assert.equal(await waitFor('https://x.example', C, { waitMs: 0, tries: 3, fetchFn: late, log: (l) => waited.push(l) }), null);
  assert.deepEqual(waited, ['1 回め：/api/health の版が違う（bbbbbbb）', `載せた先が、版 ${C.slice(0, 7)} で答えた（2 回め）。`, '止める切り替えが、入っている（site）。止めたままでよいかを、確かめる（DK-0065）。', DATA_OK]);
  // 合わないときは、切り替えの知らせを出さない（版が違う答えの halt は、読まない）
  const lines = [];
  const old = async () => healthy({ status: 'ok', commit: 'b'.repeat(40), halt: { ...NO_HALT, site: true } });
  assert.match(await waitFor('https://x.example', C, { waitMs: 0, tries: 2, fetchFn: old, log: (l) => lines.push(l), actions: true }), /版が違う/);
  assert.deepEqual(lines, ['1 回め：/api/health の版が違う（bbbbbbb）', '2 回め：/api/health の版が違う（bbbbbbb）']);
});

test('ログインの秘密の今を、知らせに直す：そろっていれば、知らせない。まだ無ければ notice、決めた書き方でない・欄の形が違えば warning', () => {
  const of = (epoch, gate, id = 'ready', secret = 'ready', admin = 'ready', passkeys = 'ready') => ({ epoch: { state: epoch, value: null }, gate: { state: gate }, discord: { id, secret }, admin: { id: admin, passkeys } });
  assert.equal(loginNote(LOGIN), null);
  assert.equal(loginNote(of('ready', 'ready')), null);
  const TAIL = '。そろうまで、ログイン・入口の鍵・管理の道の、どれかが、効かない（DK-0069・DK-0070・DK-0071・DK-0072）。';
  assert.deepEqual(loginNote(of('missing', 'ready')), { level: 'notice', text: `ログインの秘密が、そろっていない（SESSION_EPOCH：まだ無い）${TAIL}` });
  assert.deepEqual(loginNote(of('ready', 'missing')), { level: 'notice', text: `ログインの秘密が、そろっていない（GATE_KEY：まだ無い）${TAIL}` });
  assert.deepEqual(loginNote(of('missing', 'missing')), { level: 'notice', text: `ログインの秘密が、そろっていない（SESSION_EPOCH：まだ無い・GATE_KEY：まだ無い）${TAIL}` });
  assert.deepEqual(loginNote(of('unreadable', 'ready')), { level: 'warning', text: `ログインの秘密が、そろっていない（SESSION_EPOCH：決めた書き方でない）${TAIL}` });
  assert.deepEqual(loginNote(of('ready', 'unreadable')), { level: 'warning', text: `ログインの秘密が、そろっていない（GATE_KEY：決めた書き方でない）${TAIL}` });
  assert.deepEqual(loginNote(of('missing', 'unreadable')), { level: 'warning', text: `ログインの秘密が、そろっていない（SESSION_EPOCH：まだ無い・GATE_KEY：決めた書き方でない）${TAIL}` });
  // Discord のアプリの番号と秘密（DK-0071）
  assert.deepEqual(loginNote(of('ready', 'ready', 'missing', 'missing')), { level: 'notice', text: `ログインの秘密が、そろっていない（DISCORD_CLIENT_ID：まだ無い・DISCORD_CLIENT_SECRET：まだ無い）${TAIL}` });
  assert.deepEqual(loginNote(of('ready', 'ready', 'ready', 'missing')), { level: 'notice', text: `ログインの秘密が、そろっていない（DISCORD_CLIENT_SECRET：まだ無い）${TAIL}` });
  assert.deepEqual(loginNote(of('ready', 'ready', 'unreadable', 'ready')), { level: 'warning', text: `ログインの秘密が、そろっていない（DISCORD_CLIENT_ID：決めた書き方でない）${TAIL}` });
  assert.deepEqual(loginNote(of('missing', 'missing', 'missing', 'unreadable')), { level: 'warning', text: `ログインの秘密が、そろっていない（SESSION_EPOCH：まだ無い・GATE_KEY：まだ無い・DISCORD_CLIENT_ID：まだ無い・DISCORD_CLIENT_SECRET：決めた書き方でない）${TAIL}` });
  // 管理者の Discord の番号と、パスキー（DK-0072）
  assert.deepEqual(loginNote(of('ready', 'ready', 'ready', 'ready', 'missing', 'missing')), { level: 'notice', text: `ログインの秘密が、そろっていない（ADMIN_DISCORD_ID：まだ無い・ADMIN_PASSKEYS：まだ無い）${TAIL}` });
  assert.deepEqual(loginNote(of('ready', 'ready', 'ready', 'ready', 'ready', 'missing')), { level: 'notice', text: `ログインの秘密が、そろっていない（ADMIN_PASSKEYS：まだ無い）${TAIL}` });
  assert.deepEqual(loginNote(of('ready', 'ready', 'ready', 'ready', 'unreadable', 'ready')), { level: 'warning', text: `ログインの秘密が、そろっていない（ADMIN_DISCORD_ID：決めた書き方でない）${TAIL}` });
  assert.deepEqual(loginNote(of('ready', 'ready', 'ready', 'ready', 'missing', 'unreadable')), { level: 'warning', text: `ログインの秘密が、そろっていない（ADMIN_DISCORD_ID：まだ無い・ADMIN_PASSKEYS：決めた書き方でない）${TAIL}` });
  // 欄が、決めた形でない（前の版の答え・知らない様子の名前・載せた先が書いた字）
  const SHAPELESS = { level: 'warning', text: '/api/health の login が、決めた形でない（ログインの秘密の今が、分からない）。' };
  for (const login of [undefined, null, 'ready', [], {}, { epoch: { state: 'ready' } }, { gate: { state: 'ready' } }, of('ready', 'open'), of('::error::x', 'ready'), of(1, 'ready'), of(['ready'], 'ready'), { epoch: 'ready', gate: 'ready' }, { epoch: { state: 'ready' }, gate: { state: 'ready' } }, { epoch: { state: 'ready' }, gate: { state: 'ready' }, discord: 'ready' }, { epoch: { state: 'ready' }, gate: { state: 'ready' }, discord: { id: 'ready' } }, of('ready', 'ready', 'ready', 'open'), of('ready', 'ready', '::error::x', 'ready'), of('ready', 'ready', { state: 'ready' }, 'ready'), { epoch: { state: 'ready' }, gate: { state: 'ready' }, discord: { id: 'ready', secret: 'ready' } }, { ...of('ready', 'ready'), admin: 'ready' }, { ...of('ready', 'ready'), admin: { id: 'ready' } }, of('ready', 'ready', 'ready', 'ready', 'ready', 'open'), of('ready', 'ready', 'ready', 'ready', '::error::x', 'ready'), of('ready', 'ready', 'ready', 'ready', 'ready', ['ready'])]) {
    assert.deepEqual(loginNote(login), SHAPELESS, JSON.stringify(login));
  }
  // 載せた先の答えの中の字（ログインの代の値も）は、文に出ない
  for (const login of [of('missing', 'ready'), of('::error::planted', 'ready'), { epoch: { state: 'unreadable', value: '::error::planted' }, gate: { state: 'ready', value: 'planted' } }, { epoch: { state: 'missing', value: '2026-12-19' }, gate: { state: 'ready' }, discord: { id: 'ready', secret: 'ready' }, admin: { id: 'ready', passkeys: 'ready' } }, of('ready', 'ready', '::error::planted', 'missing'), { ...of('ready', 'ready', 'missing', 'ready'), discord: { id: 'missing', secret: 'ready', value: 'planted' } }, of('ready', 'ready', 'ready', 'ready', '::error::planted', 'missing'), { ...of('ready', 'ready'), admin: { id: 'missing', passkeys: 'ready', value: 'planted' } }]) {
    assert.doesNotMatch(loginNote(login).text, /planted|::|2026/);
  }
});

test('合ったあとに、ログインの秘密の知らせを出す（止める切り替えの知らせのあと、共有のデータの行の前）。知らせがあっても、止めない', async () => {
  const run = async (body, actions) => {
    const lines = [];
    const result = await waitFor('https://x.example', C, { waitMs: 0, tries: 2, fetchFn: site({ health: healthy({ status: 'ok', commit: C, halt: NO_HALT, ...body }) }), log: (l) => lines.push(l), ...(actions === undefined ? {} : { actions }) });
    return { result, lines };
  };
  const answered = `載せた先が、版 ${C.slice(0, 7)} で答えた（1 回め）。`;
  const MISSING = 'ログインの秘密が、そろっていない（SESSION_EPOCH：まだ無い・GATE_KEY：まだ無い・DISCORD_CLIENT_ID：まだ無い・DISCORD_CLIENT_SECRET：まだ無い・ADMIN_DISCORD_ID：まだ無い・ADMIN_PASSKEYS：まだ無い）。そろうまで、ログイン・入口の鍵・管理の道の、どれかが、効かない（DK-0069・DK-0070・DK-0071・DK-0072）。';
  const none = { epoch: { state: 'missing', value: null }, gate: { state: 'missing' }, discord: { id: 'missing', secret: 'missing' }, admin: { id: 'missing', passkeys: 'missing' } };
  assert.deepEqual(await run({ login: LOGIN }), { result: null, lines: [answered, DATA_OK] });
  assert.deepEqual(await run({ login: none }), { result: null, lines: [answered, MISSING, DATA_OK] });
  assert.deepEqual(await run({ login: none }, true), { result: null, lines: [answered, `::notice::${MISSING}`, DATA_OK] });
  assert.match((await run({ login: { ...none, gate: { state: 'unreadable' } } }, true)).lines[1], /^::warning::ログインの秘密が、そろっていない/);
  assert.deepEqual(await run({}, true), { result: null, lines: [answered, '::warning::/api/health の login が、決めた形でない（ログインの秘密の今が、分からない）。', DATA_OK] });
  // 止める切り替えの知らせと、両方あるときの並び
  assert.deepEqual((await run({ halt: { ...NO_HALT, site: true }, login: none })).lines, [answered, '止める切り替えが、入っている（site）。止めたままでよいかを、確かめる（DK-0065）。', MISSING, DATA_OK]);
  // 道具としても、0 で終わる
  const out = [];
  assert.equal(await main(['--commit', C, '--url', 'https://x.example'], { env: {}, fetchFn: site({ health: healthy({ status: 'ok', commit: C, halt: NO_HALT, login: none }) }), tries: 1, waitMs: 0, log: (l) => out.push(l), error: (l) => out.push(`error ${l}`) }), 0);
  assert.deepEqual(out, [answered, MISSING, DATA_OK]);
});

test('共有のデータ（D1）の口：表の版つきで答えれば、通る。形や状態が違えば、理由つきで止める（DK-0068）', async () => {
  assert.equal(await check('https://x.example', C, site({ data: data({ status: 'ok', schema: 7 }) })), null);
  // 形が違う
  for (const body of [{ status: 'ok' }, { status: 'ok', schema: '1' }, { status: 'ok', schema: -1 }, { status: 'ok', schema: 1.5 }, { status: 'ok', schema: null }, { status: 'ng', schema: 1 }, { schema: 1 }, [], null, 'ok']) {
    assert.match(await check('https://x.example', C, site({ data: data(body) })), /\/api\/health\/data が、決めた形でない/, JSON.stringify(body));
  }
  assert.match(await check('https://x.example', C, site({ data: new Response(HTML, { headers: PAGE_HEADERS }) })), /決めた形でない/);
  // 状態が違う（落ちた・無い道〔前の版〕・その日の枠・載せた先の不調）
  for (const status of [500, 404, 429, 502, 201]) {
    assert.match(await check('https://x.example', C, site({ data: data({ error: 'failed' }, status) })), new RegExp(`/api/health/data が ${status} を返した`), String(status));
  }
  // 503 でも、止めている、の断りでなければ、止める（落ちた・休んでいる・載せた先の画面・名前が無い）
  for (const res of [data({ error: 'failed' }, 503), data({ error: 'feature-resting' }, 503), data({ error: ['maintenance'] }, 503), data({}, 503), new Response('<html>', { status: 503 })]) {
    assert.match(await check('https://x.example', C, site({ data: res })), /\/api\/health\/data が 503 を返した/);
  }
  // 止めている、の名前でも、状態が 503 でなければ、止める
  assert.match(await check('https://x.example', C, site({ data: data({ error: 'maintenance' }, 500) })), /500 を返した/);
  assert.match(await check('https://x.example', C, site({ data: data({ error: 'maintenance' }, 200) })), /決めた形でない/);
});

test('共有のデータの口：止めていて断られたら、確かめていない、と知らせて、通す。読めたら、表の版を出す', async () => {
  const run = async (res, actions) => {
    const lines = [];
    const result = await waitFor('https://x.example', C, { waitMs: 0, tries: 2, fetchFn: site({ data: res }), log: (l) => lines.push(l), ...(actions === undefined ? {} : { actions }) });
    return { result, lines };
  };
  const answered = `載せた先が、版 ${C.slice(0, 7)} で答えた（1 回め）。`;
  const UNCHECKED = '止めているので、共有のデータ（D1）は、確かめていない（DK-0068）。';
  assert.deepEqual(await run(data({ status: 'ok', schema: 12 })), { result: null, lines: [answered, '共有のデータ（D1）が、読めた（表の版 12）。'] });
  for (const name of ['maintenance', 'feature-stopped']) {
    assert.deepEqual(await run(data({ error: name }, 503)), { result: null, lines: [answered, UNCHECKED] }, name);
    assert.deepEqual(await run(data({ error: name }, 503), true), { result: null, lines: [answered, `::notice::${UNCHECKED}`] }, name);
  }
  // 読めた行は、GitHub Actions の上でも、注釈にしない
  assert.deepEqual((await run(data(), true)).lines, [answered, DATA_OK]);
  // 合わないままなら、理由を返す（知らせは、出さない）
  const broken = await run(data({ error: 'failed' }, 500));
  assert.equal(broken.result, '/api/health/data が 500 を返した');
  assert.deepEqual(broken.lines, ['1 回め：/api/health/data が 500 を返した', '2 回め：/api/health/data が 500 を返した']);
  // 載せてすぐは、前の版（この口が、無い）が答えることがある。読み直して、合えば、通る
  let asked = 0;
  const late = site();
  const turning = async (url) => (new URL(url).pathname === '/api/health/data' && ++asked < 3 ? data({ error: 'not-found' }, 404) : late(url));
  const waited = [];
  assert.equal(await waitFor('https://x.example', C, { waitMs: 0, tries: 4, fetchFn: turning, log: (l) => waited.push(l) }), null);
  assert.deepEqual(waited, ['1 回め：/api/health/data が 404 を返した', '2 回め：/api/health/data が 404 を返した', `載せた先が、版 ${C.slice(0, 7)} で答えた（3 回め）。`, DATA_OK]);
});

test('共有のデータの口の結果を、知らせに直す', () => {
  assert.deepEqual(dataNote(null), { level: 'notice', text: '止めているので、共有のデータ（D1）は、確かめていない（DK-0068）。' });
  assert.deepEqual(dataNote(0), { level: null, text: DATA_OK });
  assert.deepEqual(dataNote(3), { level: null, text: '共有のデータ（D1）が、読めた（表の版 3）。' });
});

test('道具：止める切り替えが入っていても、0 で終わる。注釈の形にするかは、環境変数（GITHUB_ACTIONS）で決まる', async () => {
  const run = async (env, halt) => {
    const out = [];
    const err = [];
    const code = await main(['--commit', C, '--url', 'https://x.example'], { env, fetchFn: site({ health: healthy({ status: 'ok', commit: C, halt, login: LOGIN }) }), tries: 1, waitMs: 0, log: (l) => out.push(l), error: (l) => err.push(l) });
    return { code, out, err };
  };
  const unreadable = { all: true, site: false, later: false, features: [], readable: false };
  const plain = await run({}, unreadable);
  assert.equal(plain.code, 0);
  assert.deepEqual(plain.err, []);
  assert.match(plain.out[1], /^止める切り替え（HALT）が、読めない値/);
  const inActions = await run({ GITHUB_ACTIONS: 'true' }, unreadable);
  assert.equal(inActions.code, 0);
  assert.deepEqual(inActions.err, []);
  assert.match(inActions.out[1], /^::warning::止める切り替え（HALT）が、読めない値/);
  assert.deepEqual((await run({ GITHUB_ACTIONS: '' }, { ...NO_HALT, all: true })).out[1], '止める切り替えが、入っている（all）。止めたままでよいかを、確かめる（DK-0065）。');
  assert.deepEqual((await run({ GITHUB_ACTIONS: 'true' }, NO_HALT)).out.slice(1), [DATA_OK]);
});

test('道具を通す：引数が足りない・載せた先が読み取れないときは、2 で終わる（どこも読みに行かない）', () => {
  const tool = join(dirname(fileURLToPath(import.meta.url)), 'smoke.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'erd-smoke-'));
  const empty = join(dir, 'empty.ndjson');
  writeFileSync(empty, `${JSON.stringify({ type: 'deploy', version: 1, worker_name: 'www' })}\n`);
  for (const args of [[], ['--commit', C], ['--commit', 'main', '--url', 'https://x.example'], ['--commit', C, '--output', empty]]) {
    const r = spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, /使い方/);
  }
});

test('道具：載せた版で答えれば 0。決めた回数まで合わなければ 1。使い方が違えば、読みに行かずに 2', async () => {
  const io = (fetchFn) => {
    const out = [];
    const err = [];
    return { out, err, opts: { fetchFn, tries: 2, waitMs: 0, log: (l) => out.push(l), error: (l) => err.push(l) } };
  };
  const ok = io(site());
  assert.equal(await main(['--commit', C, '--url', 'https://x.example/some/path'], ok.opts), 0);
  assert.deepEqual(ok.err, []);
  const old = io(async (url) => (new URL(url).pathname === '/api/health' ? Response.json({ status: 'ok', commit: 'b'.repeat(40) }) : new Response('x')));
  assert.equal(await main(['--commit', C, '--url', 'https://x.example'], old.opts), 1);
  assert.deepEqual(old.err, [`載せた先が、版 ${C.slice(0, 7)} で答えない：/api/health の版が違う（bbbbbbb）`]);
  assert.equal(old.out.length, 2);
  let asked = 0;
  const never = io(async () => {
    asked++;
    throw new Error('読みに行ってはいけない');
  });
  for (const args of [[], ['--commit', C], ['--commit', 'main', '--url', 'https://x.example'], ['--commit', C, '--url', 'not a url'], ['--commit', C, '--output', join(tmpdir(), 'erd-smoke-none', 'missing.ndjson')]]) {
    assert.equal(await main(args, never.opts), 2, args.join(' '));
  }
  assert.equal(asked, 0);
});
