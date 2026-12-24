// 置き場所へ載せる道具（hosting.mjs。DK-0123）の試験。Cloudflare と置き場所は、作り物。本物には、要求を出さない。
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { HOSTING_ACCOUNT } from '../../packages/domain/src/neighbor.ts';
import { checkKey, checkServed, HOSTING_WORKERS, main, SAMPLES, samplesOf, servedFiles, SOON_DAYS } from './hosting.mjs';

const ACCOUNT = '0123456789abcdef0123456789abcdef';
const NOW = Date.parse('2027-01-01T00:00:00Z');
const DAY = 86_400_000;
const folders = [];
after(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});
const folder = () => {
  const made = mkdtempSync(join(tmpdir(), 'erd-hosting-'));
  folders.push(made);
  return made;
};

/** 作り物の Cloudflare。`over`：道の終わり → 答え（{ status, body }・関数・'down'・'silent'）。 */
function cloud(over = {}) {
  const good = {
    '/accounts': { status: 200, body: { result: [{ id: ACCOUNT, name: 'secret-account-name' }] } },
    '/tokens/verify': { status: 200, body: { result: { status: 'active', expires_on: new Date(NOW + 300 * DAY).toISOString() } } },
    '/workers/scripts': { status: 200, body: { result: [{ id: 'pictures' }, { id: 'mapdata' }] } },
    '/d1/database': { status: 403, body: { success: false } },
    '/storage/kv/namespaces': { status: 401, body: { success: false } },
    '/workers/subdomain': { status: 200, body: { result: { subdomain: 'example' } } },
  };
  const asked = [];
  const fetchFn = async (url, init) => {
    const { origin, pathname } = new URL(url);
    assert.equal(origin, 'https://api.cloudflare.com');
    assert.ok(init.signal instanceof AbortSignal, '時間の上限が無い');
    assert.equal(init.redirect, 'error');
    assert.equal(init.method ?? 'GET', 'GET');
    assert.equal(init.headers.authorization, 'Bearer the-token');
    const path = pathname.replace('/client/v4', '').replace(`/accounts/${ACCOUNT}`, '');
    asked.push(path);
    const count = asked.filter((one) => one === path).length;
    const answer = typeof over[path] === 'function' ? over[path](count) : (over[path] ?? good[path]);
    assert.ok(answer, `知らない道：${path}`);
    if (answer === 'down') throw new TypeError('fetch failed');
    // 答えないまま：時間が来たら、切れる（待つ長さは、試験では、待たない）。
    if (answer === 'silent') throw new DOMException('timeout', 'TimeoutError');
    return new Response(typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body ?? {}), { status: answer.status });
  };
  return { asked, fetchFn };
}
const key = (over, more = {}) => {
  const slept = [];
  const made = cloud(over);
  return { ...made, slept, done: checkKey({ worker: 'pictures', token: 'the-token', fetchFn: made.fetchFn, sleep: async (ms) => void slept.push(ms), now: NOW, hosting: 'example', ...more }) };
};
const until = (ms) => ({ status: 200, body: { result: { status: 'active', expires_on: new Date(NOW + ms).toISOString() } } });

test('鍵：2つの置き場所にだけ届けば、使える。片方しか見えなくても、自分の分が見えれば、よい', async () => {
  const { done, asked, slept } = key();
  const { account, key: state, lines } = await done;
  assert.deepEqual([account, state, slept], [ACCOUNT, 'ok', []]);
  assert.deepEqual(asked, ['/accounts', '/tokens/verify', '/workers/scripts', '/d1/database', '/storage/kv/namespaces', '/workers/subdomain']);
  assert.match(lines.join(), /期限まで 300 日/);
  assert.equal((await key({ '/workers/scripts': { status: 200, body: { result: [{ id: 'pictures' }] } } }).done).key, 'ok');
  await assert.rejects(key({ '/workers/scripts': { status: 200, body: { result: [{ id: 'mapdata' }] } } }).done, /pictures が見えない/);
});

test('鍵の期限：決めた日数を切ったら、近い。無い・切れた・使えないなら、止まる', async () => {
  for (const [ms, want] of [[SOON_DAYS * DAY, 'ok'], [SOON_DAYS * DAY - 1, 'soon'], [1, 'soon']]) assert.equal((await key({ '/tokens/verify': until(ms) }).done).key, want, String(ms));
  for (const body of [{ result: { status: 'active' } }, { result: { status: 'active', expires_on: null } }]) await assert.rejects(key({ '/tokens/verify': { status: 200, body } }).done, /期限が付いていない/);
  for (const answer of [{ status: 200, body: { result: { status: 'expired', expires_on: new Date(NOW).toISOString() } } }, { status: 401, body: {} }, { ...until(300 * DAY), status: 403 }, { status: 200, body: 'x' }]) await assert.rejects(key({ '/tokens/verify': answer }).done, /使える状態でない/);
});

test('鍵が広い：ほかの Worker が見える・D1 か KV の一覧が読める（空でも）なら、止まる。ほかの物の名前は、出さない', async () => {
  const wide = { '/workers/scripts': { status: 200, body: { result: [{ id: 'pictures' }, { id: 'mapdata' }, { id: 'www-secret' }] } } };
  await assert.rejects(key(wide).done, (e) => /ほかの Worker が見える（1）/.test(e.message) && !e.message.includes('www-secret'));
  for (const path of ['/d1/database', '/storage/kv/namespaces']) await assert.rejects(key({ [path]: { status: 200, body: { result: [] } } }).done, /鍵が広すぎる/, path);
});

test('断られるはずのものが、断られたと読めなければ、止まる（届かない・不調・無い、を、断られた、と数えない）', async () => {
  for (const path of ['/d1/database', '/storage/kv/namespaces']) {
    for (const answer of ['down', 'silent', { status: 500 }, { status: 429 }, { status: 404 }, { status: 400 }]) await assert.rejects(key({ [path]: answer }).done, /断られるかが、読めない/, `${path} ${JSON.stringify(answer)}`);
  }
});

test('届かない・返らない・混んでいる・不調は、間をあけて、もう1度だけ。断りは、頼み直さない', async () => {
  for (const path of ['/accounts', '/tokens/verify', '/workers/scripts', '/d1/database', '/storage/kv/namespaces']) {
    for (const bad of ['down', 'silent', { status: 502 }, { status: 429 }]) {
      const once = key({ [path]: (count) => (count === 1 ? bad : { '/accounts': { status: 200, body: { result: [{ id: ACCOUNT }] } }, '/tokens/verify': until(300 * DAY), '/workers/scripts': { status: 200, body: { result: [{ id: 'pictures' }] } } }[path] ?? { status: 403 }) });
      assert.equal((await once.done).key, 'ok', path);
      assert.deepEqual(once.slept, [3000], path);
      const twice = key({ [path]: bad });
      await assert.rejects(twice.done);
      assert.equal(twice.asked.filter((one) => one === path).length, 2, path);
    }
  }
  const refused = key({ '/accounts': { status: 403 } });
  await assert.rejects(refused.done);
  assert.deepEqual([refused.asked, refused.slept], [['/accounts'], []]);
});

test('答えが、いつまでも返らない（頭だけ返して、終わらない、も）なら、時間で切って、止まる', async (t) => {
  const limits = [];
  t.mock.method(AbortSignal, 'timeout', (ms) => {
    limits.push(ms);
    const stop = new AbortController();
    setTimeout(() => stop.abort(new DOMException('timeout', 'TimeoutError')), 40);
    return stop.signal;
  });
  for (const head of [false, true]) {
    const server = createServer((_, res) => {
      if (head) res.writeHead(200, { 'content-type': 'application/json', 'cross-origin-resource-policy': 'cross-origin' }).write('{');
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const local = (_, init) => fetch(`http://127.0.0.1:${server.address().port}/`, init);
    try {
      const { dist } = store('pictures', 0);
      await assert.rejects(checkKey({ worker: 'pictures', token: 'the-token', fetchFn: local, sleep: async () => {}, now: NOW, hosting: 'example' }), /アカウントを読めない（状態 0）/);
      await assert.rejects(checkServed({ worker: 'pictures', dist, origin: 'https://pictures.example.workers.dev', fetchFn: local, sleep: async () => {}, tries: 2 }), /届かない/);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  }
  assert.deepEqual([...new Set(limits)], [20_000]);
});

test('アカウント：鍵で見えるのが、ちょうど1つでなければ、止まる。名前が、決めたものと違えば、止まる。読めなければ、そう言って進む', async () => {
  for (const result of [[], [{ id: ACCOUNT }, { id: ACCOUNT.replace('0', '1') }], [{ id: 'x' }], [{ id: `${ACCOUNT}/x` }], [{ id: ACCOUNT.toUpperCase() }], [{}]]) await assert.rejects(key({ '/accounts': { status: 200, body: { result } } }).done, /アカウントが、1つでない/);
  for (const answer of [{ status: 401 }, { status: 200, body: 'x' }, { status: 200, body: { result: null } }]) await assert.rejects(key({ '/accounts': answer }).done, /アカウントを読めない/);
  await assert.rejects(key({ '/workers/subdomain': { status: 200, body: { result: { subdomain: 'someone' } } } }).done, (e) => /置き場所のアカウント/.test(e.message) && !e.message.includes('someone'));
  await assert.rejects(key({}, { hosting: null }).done, /置き場所のアカウント/);
  for (const answer of [{ status: 403 }, 'down', { status: 200, body: {} }]) assert.match((await key({ '/workers/subdomain': answer }).done).lines.join(), /この鍵では読めない/);
  await assert.rejects(checkKey({ worker: 'pictures', token: '', fetchFn: () => assert.fail('要求を出した') }), /入っていない/);
});

/** 道具を、作り物で動かす。 */
async function command(args, { env = {}, ...over } = {}) {
  const [out, err, written] = [[], [], []];
  const code = await main(args, { env: { CLOUDFLARE_API_TOKEN: 'the-token', ...env }, now: NOW, hosting: 'example', sleep: async () => {}, log: (line) => out.push(line), error: (line) => err.push(line), append: (file, text) => written.push([file, text]), fetchFn: cloud().fetchFn, ...over });
  return { code, out, err, written };
}

test('命令：使い方が違えば 2。要求は、出さない', async () => {
  const fetchFn = () => assert.fail('要求を出した');
  for (const args of [[], ['key'], ['key', '--worker'], ['key', '--worker', 'www'], ['key', '--worker', 'server'], ['publish', '--worker', 'pictures'], ['deploy', '--worker', 'pictures', '--first'], ['key', 'pictures', '--worker'], ['key', 'worker', 'pictures'], ['key', '--worker', 'pictures', 'x']]) assert.equal((await command(args, { fetchFn })).code, 2, args.join(' '));
  assert.deepEqual(HOSTING_WORKERS, ['pictures', 'mapdata']);
});

test('命令 key：次の段が読む値を書く。止まるときは、値を書かずに 1。鍵・番号・答えの中の名前は、記録に出さない（番号は、伏せる印にだけ）', async () => {
  const ok = await command(['key', '--worker', 'mapdata'], { env: { GITHUB_OUTPUT: 'OUT', GITHUB_ACTIONS: 'true' } });
  assert.deepEqual([ok.code, ok.written, ok.err], [0, [['OUT', 'key=ok\n']], []]);
  assert.equal(ok.out[0], `::add-mask::${ACCOUNT}`);
  assert.doesNotMatch(ok.out.slice(1).join(), /0123456789abcdef|the-token|secret-account-name|example/);
  const soon = await command(['key', '--worker', 'mapdata'], { env: { GITHUB_OUTPUT: 'OUT' }, fetchFn: cloud({ '/tokens/verify': until(DAY) }).fetchFn });
  assert.deepEqual(soon.written, [['OUT', 'key=soon\n']]);
  const bad = await command(['key', '--worker', 'mapdata'], { env: { GITHUB_OUTPUT: 'OUT', GITHUB_ACTIONS: 'true' }, fetchFn: cloud({ '/d1/database': { status: 200 } }).fetchFn });
  assert.deepEqual([bad.code, bad.written, bad.out], [1, [], ['::error::mapdata：鍵で、D1 の一覧が読める。鍵が広すぎる。']]);
});

test('命令 deploy：包みを通して、その Worker の設定で載せる。番号は、鍵から引いて渡す。載せた先が、決めた住所でなければ 1', async () => {
  const record = join(folder(), 'deploy.ndjson');
  const env = { WRANGLER_OUTPUT_FILE_PATH: record, OTHER: 'kept' };
  const calls = [];
  const spawnWith = (targets, result = { status: 0 }) => (file, args, options) => {
    calls.push({ args, options });
    if (targets) writeFileSync(record, `${JSON.stringify({ type: 'wrangler-session' })}\n${JSON.stringify({ type: 'deploy', targets })}\n`);
    return { stdout: 'Uploaded pictures (1.2 sec)\n + /small/UI_X.webp\n  https://pictures.example.workers.dev\nCurrent Version ID: 11111111-2222-3333-4444-555555555555\n', stderr: '', ...result };
  };
  const ok = await command(['deploy', '--worker', 'pictures'], { env, spawn: spawnWith(['https://pictures.example.workers.dev']) });
  assert.deepEqual([ok.code, ok.err], [0, []]);
  assert.match(calls[0].args[0].replaceAll('\\', '/'), /apps\/server\/scripts\/wrangler\.mjs$/);
  assert.deepEqual(calls[0].args.slice(1), ['--worker=pictures', 'deploy']);
  assert.deepEqual([calls[0].options.env.CLOUDFLARE_ACCOUNT_ID, calls[0].options.env.CLOUDFLARE_API_TOKEN, calls[0].options.env.OTHER], [ACCOUNT, 'the-token', 'kept']);
  assert.deepEqual(ok.out, ['Uploaded pictures (1.2 sec)', 'Current Version ID: 11111111-2222-3333-4444-555555555555', '（ほかの 2 行は、公開の記録に出していない）', '載せ終えた。']);
  for (const targets of [['https://pictures.some-name.workers.dev'], ['https://mapdata.example.workers.dev'], []]) {
    const wrong = await command(['deploy', '--worker', 'pictures'], { env, spawn: spawnWith(targets) });
    assert.equal(wrong.code, 1, targets.join());
    assert.match(wrong.err.join(), /決めた置き場所でない/);
    assert.doesNotMatch(wrong.err.join(), /someone/);
  }
  rmSync(record);
  assert.equal((await command(['deploy', '--worker', 'pictures'], { env, spawn: spawnWith(null) })).code, 1, '記録が無い');
  // wrangler が落ちた・合図で止まった・走らせられない。
  assert.equal((await command(['deploy', '--worker', 'pictures'], { env, spawn: spawnWith(null, { status: 3 }) })).code, 3);
  assert.equal((await command(['deploy', '--worker', 'pictures'], { env, spawn: spawnWith(null, { status: null }) })).code, 1);
  assert.equal((await command(['deploy', '--worker', 'pictures'], { env, spawn: spawnWith(null, { status: null, error: new Error('x') }) })).code, 1);
  // 足りないものがあれば、走らせない。
  let ran = 0;
  const spawn = () => {
    ran++;
    return { status: 0 };
  };
  for (const [over, why] of [[{ env: {} }, /WRANGLER_OUTPUT_FILE_PATH が、無い/], [{ env: { ...env, CLOUDFLARE_API_TOKEN: '' } }, /CLOUDFLARE_API_TOKEN/], [{ env, hosting: null }, /名前が、まだ決まっていない/], [{ env, fetchFn: cloud({ '/accounts': { status: 401 } }).fetchFn }, /アカウントを読めない/]]) {
    const stopped = await command(['deploy', '--worker', 'pictures'], { spawn, ...over });
    assert.deepEqual([stopped.code, ran], [1, 0]);
    assert.match(stopped.err.join(), why);
  }
});

/** 作った dist（一覧・ヘッダーと、`count` 枚）と、それを返す、作り物の置き場所。 */
function store(worker, count) {
  const dist = folder();
  const put = (path, text) => {
    mkdirSync(dirname(join(dist, path)), { recursive: true });
    writeFileSync(join(dist, path), text);
  };
  put('_headers', '/*\n');
  const indexes = worker === 'pictures' ? ['list.json'] : ['maps.json', 'make.json'];
  for (const name of indexes) put(name, `{"${name}":1}`);
  const names = Array.from({ length: count }, (_, i) => `/small/${String(i).padStart(3, '0')}.webp`);
  for (const name of names) put(name, `picture ${name}`);
  const asked = [];
  const headers = { 'cross-origin-resource-policy': 'cross-origin', ...(worker === 'mapdata' ? { 'access-control-allow-origin': '*' } : {}) };
  /** `odd`：道と、何度めかから、差し替える答え（省けば、同じ中身）。 */
  const fetchWith = (odd = () => null) => async (url, init) => {
    assert.ok(init.signal instanceof AbortSignal);
    assert.equal(init.headers, undefined, '鍵を、置き場所へ送らない');
    assert.equal(init.redirect, 'error');
    const { origin, pathname } = new URL(url);
    assert.equal(origin, `https://${worker}.example.workers.dev`);
    asked.push(pathname);
    const swapped = odd(pathname, asked.filter((one) => one === pathname).length);
    if (swapped === 'silent') throw new DOMException('timeout', 'TimeoutError');
    if (swapped) return swapped;
    const text = indexes.includes(pathname.slice(1)) ? `{"${pathname.slice(1)}":1}` : `picture ${pathname}`;
    return new Response(text, { headers });
  };
  return { dist, names, asked, headers, fetchWith };
}

test('見比べるもの：一覧と、等しい間で選んだファイル。ヘッダーの設定は、配られないので、見ない', () => {
  const { dist, names } = store('mapdata', 100);
  const files = servedFiles(dist);
  assert.equal(files.length, 102);
  assert.ok(!files.includes('/_headers'));
  const samples = samplesOf('mapdata', files);
  assert.deepEqual(samples.slice(0, 3), ['/maps.json', '/make.json', names[0]]);
  assert.deepEqual([samples.at(-1), samples.length, new Set(samples).size], [names[99], 2 + SAMPLES, 2 + SAMPLES]);
  for (const count of [0, 1, 2, SAMPLES, SAMPLES + 1]) {
    const few = store('pictures', count);
    const picked = samplesOf('pictures', servedFiles(few.dist));
    assert.deepEqual([picked.length, new Set(picked).size], [1 + Math.min(count, SAMPLES), 1 + Math.min(count, SAMPLES)], String(count));
  }
});

test('命令 check：同じ中身が返れば 0。載せた直後の 404 は、間をあけて見直す。そろった分は、見直さない', async () => {
  for (const worker of HOSTING_WORKERS) {
    const { dist, asked, names, fetchWith } = store(worker, 20);
    const slept = [];
    const late = names[0];
    const ok = await command(['check', '--worker', worker], { env: { CLOUDFLARE_API_TOKEN: undefined }, distOf: () => dist, sleep: async (ms) => void slept.push(ms), fetchFn: fetchWith((path, times) => (path === late && times < 4 ? new Response(null, { status: 404 }) : null)) });
    assert.deepEqual([ok.code, slept, ok.err], [0, [5000, 5000, 5000], []], worker);
    assert.equal(asked.length, samplesOf(worker, servedFiles(dist)).length + 3);
  }
});

test('命令 check：いつまでも、中身が違う・無い・答えない・使う印が無いなら、回数の限りで止まり、1', async () => {
  const cases = [
    ['pictures', () => new Response('other', { headers: { 'cross-origin-resource-policy': 'cross-origin' } }), /中身が違う/],
    ['pictures', () => new Response(null, { status: 404 }), /状態 404/],
    ['pictures', () => 'silent', /届かない/],
    ['pictures', () => new Response('{"list.json":1}', { headers: { 'cross-origin-resource-policy': 'same-site' } }), /使う印が無い/],
    ['mapdata', () => new Response('{"maps.json":1}', { headers: { 'cross-origin-resource-policy': 'cross-origin' } }), /読む印が無い/],
  ];
  for (const [worker, answer, why] of cases) {
    const { dist, fetchWith } = store(worker, 3);
    let slept = 0;
    const index = worker === 'pictures' ? '/list.json' : '/maps.json';
    const bad = await command(['check', '--worker', worker], { distOf: () => dist, sleep: async (ms) => void (slept += ms), fetchFn: fetchWith((path) => (path === index ? answer() : null)) });
    assert.equal(bad.code, 1);
    assert.match(bad.err.join(), why);
    assert.equal(slept, 300_000);
  }
  // 訳が混ざるときは、残った数と、並びのいちばん先のものの訳を言う。
  const mixed = store('pictures', 20);
  const [, first, second] = samplesOf('pictures', servedFiles(mixed.dist));
  const answers = { [first]: () => new Response('other', { headers: mixed.headers }), [second]: () => new Response(null, { status: 404 }) };
  const told = await command(['check', '--worker', 'pictures'], { distOf: () => mixed.dist, sleep: async () => {}, fetchFn: mixed.fetchWith((path) => answers[path]?.() ?? null) });
  assert.deepEqual([told.code, told.err], [1, ['pictures：載せたものが、置き場所で、そろわない（9 のうち 2。中身が違う）。']]);
  const { dist, fetchWith } = store('pictures', 3);
  const unnamed = await command(['check', '--worker', 'pictures'], { distOf: () => dist, hosting: null, fetchFn: fetchWith() });
  assert.equal(unnamed.code, 1);
  assert.match(unnamed.err.join(), /名前が、まだ決まっていない/);
  assert.equal((await command(['check', '--worker', 'pictures'], { distOf: () => join(dist, 'none'), fetchFn: fetchWith() })).code, 1);
});

test('置き場所のアカウントの名前が、まだ決まっていなければ（neighbor.ts）、何も載せない', async () => {
  if (HOSTING_ACCOUNT !== null) return;
  const code = await main(['deploy', '--worker', 'pictures'], { env: { CLOUDFLARE_API_TOKEN: 'the-token', WRANGLER_OUTPUT_FILE_PATH: 'x' }, fetchFn: () => assert.fail('要求を出した'), spawn: () => assert.fail('走らせた'), log: () => {}, error: () => {} });
  assert.equal(code, 1);
});
