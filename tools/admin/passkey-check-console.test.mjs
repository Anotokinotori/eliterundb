// 管理者のパスキーが効くかを確かめる、コンソール用の文（passkey-check-console.js）の試験。ブラウザも、サイトも、作り物。
// 作り物のサイトは、認証器の答えを、本当に確かめる（挑戦の値・出どころ・対象・印・署名）。道具が、バイトの並びを、
// 取り違えると、ここで落ちる。作り物の確かめは、サーバーの確かめ（apps/server/src/login/passkey.ts）の写しではない
// （サーバーの側は、apps/server/src/api-admin.test.ts が、同じ形の要求で見る）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const SOURCE = readFileSync(new URL('./passkey-check-console.js', import.meta.url), 'utf8');
const API = readFileSync(new URL('../../apps/server/src/api.ts', import.meta.url), 'utf8');
const CODE = SOURCE.split('\n').filter((line) => !line.trimStart().startsWith('//')).join('\n');

const HOST = 'app.example';
const ORIGIN = `https://${HOST}`;
const DISCORD_URL = 'https://discord.com/oauth2/authorize?response_type=code&state=abc';
const SIGN = { name: 'ECDSA', hash: 'SHA-256' };
const text = (buffer) => Buffer.from(new Uint8Array(buffer)).toString('base64url');
const bytesOf = (value) => new Uint8Array(Buffer.from(value, 'base64url'));
const sha256 = async (data) => new Uint8Array(await crypto.subtle.digest('SHA-256', data));
const join = (...parts) => new Uint8Array(parts.flatMap((part) => [...part]));
const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** 作り物の認証器（この端末のパスキー、1つ）。 */
async function authenticator() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const rawId = crypto.getRandomValues(new Uint8Array(32));
  return { pair, rawId, id: text(rawId) };
}

/**
 * 文を、作り物のブラウザと、作り物のサイトの中で、走らせる。
 * `signedIn`：ログインしているか。`admin`：そのログインが、管理者か。`known`：サイトの設定にある、パスキー（番号と公開鍵）。
 * `device`：この端末のパスキー。`typed`：入口の鍵として、打つ値（null は、やめる）。ほかは、作り物を、わざと違える指定。
 */
async function run({ signedIn = true, admin = true, known, device, typed = 'the-gate-key', keyed = true, url = DISCORD_URL, sessionStatus, sessionError = 'maintenance', leaveStatus = 200, get, offline = false, secure = true, supported = true, plainBody = false } = {}) {
  const mine = device ?? (await authenticator());
  const settings = known ?? [mine];
  const seen = { calls: [], options: [], listeners: [], logs: [], errors: [], prompts: [], moved: [] };
  const site = { challenge: null, checked: false };
  const reply = (status, body) => ({ status, json: async () => (plainBody ? Promise.reject(new SyntaxError('not JSON')) : body) });

  /** 作り物のサイトの、終わらせる道：答えを、確かめる。 */
  async function verify(body) {
    const fields = ['id', 'clientDataJSON', 'authenticatorData', 'signature'];
    if (body === null || typeof body !== 'object' || Object.keys(body).sort().join() !== [...fields].sort().join()) return reply(400, { error: 'bad-request' });
    if (!fields.every((field) => typeof body[field] === 'string' && BASE64URL.test(body[field]))) return reply(400, { error: 'bad-request' });
    const refused = reply(403, { error: 'passkey-needed' });
    const challenge = site.challenge;
    site.challenge = null;
    const passkey = settings.find((one) => one.id === body.id);
    if (challenge === null || passkey === undefined) return refused;
    const clientDataJSON = bytesOf(body.clientDataJSON);
    const authenticatorData = bytesOf(body.authenticatorData);
    const client = JSON.parse(new TextDecoder().decode(clientDataJSON));
    if (client.type !== 'webauthn.get' || client.challenge !== challenge || client.origin !== ORIGIN) return refused;
    if (text(authenticatorData.slice(0, 32)) !== text(await sha256(new TextEncoder().encode(HOST))) || (authenticatorData[32] & 0x05) !== 0x05) return refused;
    if (!(await crypto.subtle.verify(SIGN, passkey.pair.publicKey, bytesOf(body.signature), join(authenticatorData, await sha256(clientDataJSON))))) return refused;
    site.checked = true;
    return reply(200, { until: 1_900_000_000_000 });
  }

  const fetch = async (path, init = {}) => {
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    seen.calls.push({ method: init.method, path, body, credentials: init.credentials, headers: init.headers });
    if (offline) throw new TypeError('Failed to fetch');
    const route = `${init.method} ${path}`;
    if (route === 'GET /api/session') {
      if (sessionStatus !== undefined) return reply(sessionStatus, { error: sessionError });
      return signedIn ? reply(200, { id: 'acc-1', admitted: false, suspended: false }) : reply(401, { error: 'signed-out' });
    }
    if (route === 'POST /api/login/discord') return url === null ? reply(500, { error: 'failed' }) : reply(200, { url, keyed });
    if (!signedIn) return reply(401, { error: 'signed-out' });
    if (!admin) return reply(403, { error: 'not-admin' });
    if (route === 'POST /api/admin/passkey/challenge') {
      site.challenge = text(crypto.getRandomValues(new Uint8Array(32)));
      return reply(200, { challenge: site.challenge, rpId: HOST, credentialIds: settings.map((one) => one.id), userVerification: 'required', timeoutMs: 300_000 });
    }
    if (route === 'POST /api/admin/passkey/verify') return verify(body);
    if (route === 'POST /api/admin/leave') {
      if (leaveStatus === 200) site.checked = false;
      return reply(leaveStatus, leaveStatus === 200 ? {} : { error: 'failed' });
    }
    return reply(404, { error: 'not-found' });
  };

  const navigator = {
    credentials: {
      get: async (options) => {
        seen.options.push(options);
        if (get !== undefined) return get();
        const { publicKey } = options;
        // 端末は、求められた番号の中に、自分のパスキーがあるときだけ、答える。
        if (!publicKey.allowCredentials.some((one) => one.type === 'public-key' && text(one.id) === mine.id)) throw new Error('no passkey on this device');
        const clientDataJSON = new TextEncoder().encode(JSON.stringify({ type: 'webauthn.get', challenge: text(publicKey.challenge), origin: ORIGIN, crossOrigin: false }));
        const authenticatorData = join(await sha256(new TextEncoder().encode(publicKey.rpId)), [0x05], [0, 0, 0, 0]);
        const signature = await crypto.subtle.sign(SIGN, mine.pair.privateKey, join(authenticatorData, await sha256(clientDataJSON)));
        return { rawId: mine.rawId.buffer, response: { clientDataJSON: clientDataJSON.buffer, authenticatorData: authenticatorData.buffer, signature } };
      },
    },
  };
  const document = { addEventListener: (...args) => void seen.listeners.push(args) };
  const console = { log: (line) => void seen.logs.push(line), error: (line) => void seen.errors.push(line) };
  const location = { hostname: HOST, assign: (to) => void seen.moved.push(to) };
  const prompt = (message) => {
    seen.prompts.push(message);
    return typed;
  };
  new Function('navigator', 'location', 'document', 'console', 'fetch', 'prompt', 'isSecureContext', ...(supported ? ['PublicKeyCredential'] : []), SOURCE)(navigator, location, document, console, fetch, prompt, secure, class {});
  // 貼ったあとの、待たない仕事（ログインの今を読む・確かめを始める）が、済むまで待つ。
  for (let turn = 0; turn < 20; turn++) await new Promise((done) => setImmediate(done));
  const routes = () => seen.calls.map((one) => `${one.method} ${one.path}`);
  return { seen, site, mine, settings, routes };
}

/** ページを押す（道具が、待っている仕事を、最後まで進める）。 */
async function press(seen) {
  assert.equal(seen.listeners.length, 1);
  const [event, handler, how] = seen.listeners[0];
  assert.equal(event, 'click');
  assert.deepEqual(how, { once: true });
  await handler();
  for (let turn = 0; turn < 20; turn++) await new Promise((done) => setImmediate(done));
}

test('貼っただけでは、端末を呼ばない。ログインした管理者なら、確かめを始めて、ページを押すのを待つ', async () => {
  const { seen, routes } = await run();
  assert.deepEqual(routes(), ['GET /api/session', 'POST /api/admin/passkey/challenge']);
  assert.equal(seen.options.length, 0);
  assert.deepEqual(seen.logs, ['ページのどこかを、1回、押してください。']);
  assert.deepEqual(seen.errors, []);
  assert.deepEqual(seen.prompts, []);
  assert.deepEqual(seen.moved, []);
  // 本文の無い要求には、本文も、本文の種類も、付けない。自分のサイトへの要求として送る。
  for (const one of seen.calls) assert.deepEqual({ body: one.body, headers: one.headers, credentials: one.credentials }, { body: undefined, headers: undefined, credentials: 'same-origin' });
});

test('押すと、端末に、サーバーの挑戦の値・対象・設定の番号を、バイトの並びで渡し、本人の確かめを求める。答えを、平らな4つの欄で送り、通ったら、付いた確かめを消す', async () => {
  const other = await authenticator();
  const mine = await authenticator();
  const { seen, site, routes } = await run({ device: mine, known: [other, mine] });
  const challenge = site.challenge;
  await press(seen);
  assert.equal(seen.options.length, 1);
  const { publicKey, ...rest } = seen.options[0];
  assert.deepEqual(rest, {});
  assert.deepEqual(Object.keys(publicKey).sort(), ['allowCredentials', 'challenge', 'rpId', 'timeout', 'userVerification']);
  assert.ok(publicKey.challenge instanceof Uint8Array);
  assert.equal(publicKey.challenge.length, 32);
  assert.equal(text(publicKey.challenge), challenge);
  assert.equal(publicKey.rpId, HOST);
  assert.equal(publicKey.userVerification, 'required');
  assert.equal(publicKey.timeout, 300_000);
  assert.deepEqual(publicKey.allowCredentials.map((one) => [one.type, one.id instanceof Uint8Array, text(one.id)]), [['public-key', true, other.id], ['public-key', true, mine.id]]);
  assert.deepEqual(routes(), ['GET /api/session', 'POST /api/admin/passkey/challenge', 'POST /api/admin/passkey/verify', 'POST /api/admin/leave']);
  const sent = seen.calls[2];
  assert.deepEqual(Object.keys(sent.body), ['id', 'clientDataJSON', 'authenticatorData', 'signature']);
  assert.equal(sent.body.id, mine.id);
  assert.deepEqual(sent.headers, { 'content-type': 'application/json' });
  assert.equal(sent.credentials, 'same-origin');
  // 作り物のサイトが、答えを確かめて、通した。付いた確かめは、やめる道で、消えた。
  assert.equal(site.checked, false);
  assert.deepEqual(seen.logs, ['ページのどこかを、1回、押してください。', `効きました（${HOST}）。このログインは、管理者で、この端末のパスキーは、管理の確かめを通ります。`]);
  assert.deepEqual(seen.errors, []);
});

test('送る欄の名前・呼ぶ道・読む欄の名前は、サーバーの道（apps/server/src/api.ts）と同じ', async () => {
  const fields = /const ASSERTION_BODY = z\.object\(\{([^}]+)\}\)/.exec(API)?.[1].split(',').map((part) => part.split(':')[0].trim());
  assert.deepEqual(fields, ['id', 'clientDataJSON', 'authenticatorData', 'signature']);
  const { seen } = await run();
  await press(seen);
  assert.deepEqual(Object.keys(seen.calls[2].body), fields);
  // 道具が呼ぶ道は、文に、そのまま書いてある。どれも、サーバーに、その方法で、ある。
  const called = [...CODE.matchAll(/call\('(GET|POST)', '([^']+)'/g)].map(([, method, path]) => `${method} ${path}`);
  assert.deepEqual(called, ['POST /api/login/discord', 'POST /api/admin/passkey/verify', 'POST /api/admin/leave', 'GET /api/session', 'POST /api/admin/passkey/challenge']);
  for (const one of called) {
    const [method, path] = one.split(' ');
    assert.ok(API.includes(`.${method.toLowerCase()}('${path.slice('/api'.length)}',`), one);
  }
  // 始める道の答えから、道具が読む欄は、サーバーが返す欄。
  const begun = /\.post\('\/admin\/passkey\/challenge'[\s\S]*?return c\.json\(\{([^}]+)\}/.exec(API)?.[1] ?? '';
  for (const field of ['challenge', 'rpId', 'credentialIds', 'userVerification', 'timeoutMs']) assert.match(begun, new RegExp(`\\b${field}\\b`), field);
  assert.match(CODE, /const \{ challenge, rpId, credentialIds, userVerification, timeoutMs \} = begun\.body;/);
  // Discord でのログインを始める道の、本文の欄と、答えの欄。
  assert.match(API, /const START_BODY = z\.object\(\{ key: KEY_TEXT\.optional\(\) \}\)/);
  assert.match(API, /return c\.json\(\{ url: begun\.url, keyed: begun\.keyed \}\)/);
});

test('秘密にあるパスキーが、この端末のものでなければ、効かない、と知らせる（確かめは、付かない。やめる道も、呼ばない）', async () => {
  // サイトの設定にあるのは、番号は、この端末のものと同じで、公開鍵が、別のもの（1行を、取り違えて入れた）。
  const mine = await authenticator();
  const wrong = { ...(await authenticator()), id: mine.id, rawId: mine.rawId };
  const { seen, site, routes } = await run({ device: mine, known: [wrong] });
  await press(seen);
  assert.deepEqual(routes(), ['GET /api/session', 'POST /api/admin/passkey/challenge', 'POST /api/admin/passkey/verify']);
  assert.equal(site.checked, false);
  assert.deepEqual(seen.logs, ['ページのどこかを、1回、押してください。']);
  assert.deepEqual(seen.errors, ['効きませんでした（passkey-needed）。passkey-needed なら、押すまでに、時間が切れたか、秘密 ADMIN_PASSKEYS の行が、この端末のパスキーのものでは、ありません。']);
});

test('端末が、答えを作らなかったとき（この端末に、そのパスキーが無い・断った・やめた）は、知らせる（終わらせる道は、呼ばない）', async () => {
  // 秘密にあるパスキーが、この端末に無い。
  const away = await run({ known: [await authenticator()] });
  await press(away.seen);
  assert.deepEqual(away.routes(), ['GET /api/session', 'POST /api/admin/passkey/challenge']);
  assert.deepEqual(away.seen.errors, ['端末が、答えを作りませんでした：no passkey on this device（秘密に入れたパスキーが、この端末に無いときも、ここで止まります）。']);
  for (const [get, line] of [
    [() => Promise.reject(new Error('The operation either timed out or was not allowed.')), '端末が、答えを作りませんでした：The operation either timed out or was not allowed.（秘密に入れたパスキーが、この端末に無いときも、ここで止まります）。'],
    [() => Promise.reject('nope'), '端末が、答えを作りませんでした：エラー（秘密に入れたパスキーが、この端末に無いときも、ここで止まります）。'],
    [() => Promise.resolve(null), '端末が、答えを作りませんでした（秘密に入れたパスキーが、この端末に無いときも、ここで止まります）。'],
  ]) {
    const { seen, routes } = await run({ get });
    await press(seen);
    assert.deepEqual(routes(), ['GET /api/session', 'POST /api/admin/passkey/challenge']);
    assert.deepEqual(seen.logs, ['ページのどこかを、1回、押してください。']);
    assert.deepEqual(seen.errors, [line]);
  }
});

test('管理者でないログインでは、確かめを始められない、と知らせて、待たない', async () => {
  const { seen, routes } = await run({ admin: false });
  assert.deepEqual(routes(), ['GET /api/session', 'POST /api/admin/passkey/challenge']);
  assert.deepEqual(seen.listeners, []);
  assert.deepEqual(seen.logs, []);
  assert.deepEqual(seen.errors, [
    '確かめを、始められませんでした（not-admin）。not-admin なら、このログインは、管理者ではありません：秘密 ADMIN_DISCORD_ID が、ログインした Discord のアカウントの番号か・/api/health の login.admin が、どちらも ready かを、見ます。',
  ]);
});

test('ログインしていなければ、入口の鍵を聞いて、Discord でのログインを始め、返ってきた Discord のアドレスへ移る（確かめは、始めない）', async () => {
  const { seen, routes } = await run({ signedIn: false, typed: '  the-gate-key ' });
  assert.deepEqual(routes(), ['GET /api/session', 'POST /api/login/discord']);
  assert.equal(seen.prompts.length, 1);
  assert.deepEqual(seen.calls[1].body, { key: 'the-gate-key' });
  assert.deepEqual(seen.calls[1].headers, { 'content-type': 'application/json' });
  assert.deepEqual(seen.moved, [DISCORD_URL]);
  assert.deepEqual(seen.logs, ['Discord へ移ります。戻ってきたら、もう1度、貼ってください。']);
  assert.deepEqual(seen.errors, []);
  assert.deepEqual(seen.listeners, []);
  // 鍵を、空のままにすると、鍵の欄を、送らない（前からアカウントのある人）。
  const bare = await run({ signedIn: false, typed: '  ', keyed: false });
  assert.deepEqual(bare.seen.calls[1].body, {});
  assert.deepEqual(bare.seen.moved, [DISCORD_URL]);
  assert.deepEqual(bare.seen.logs, ['Discord へ移ります。戻ってきたら、もう1度、貼ってください。']);
  // 鍵が、合わなかったときは、知らせてから、移る（前からアカウントのある人は、ログインできる）。
  const wrong = await run({ signedIn: false, keyed: false });
  assert.deepEqual(wrong.seen.moved, [DISCORD_URL]);
  assert.deepEqual(wrong.seen.logs, ['入口の鍵が、合いませんでした（この環境に、前からアカウントがあれば、このままでも、ログインできます）。', 'Discord へ移ります。戻ってきたら、もう1度、貼ってください。']);
});

test('ログインしていないとき：鍵を聞かれて、やめたら、何も送らない。サーバーの返した行き先が、Discord でなければ、移らない', async () => {
  const stopped = await run({ signedIn: false, typed: null });
  assert.deepEqual(stopped.routes(), ['GET /api/session']);
  assert.deepEqual(stopped.seen.moved, []);
  assert.deepEqual(stopped.seen.errors, ['やめました（ログインしていません）。']);
  for (const url of ['https://discord.com.example/oauth2/authorize', 'https://discord.com@example.com/', 'http://discord.com/oauth2/authorize', 'https://example.com/?to=https://discord.com/', '/oauth2/authorize', 'javascript:alert(1)', 7, null]) {
    const { seen, routes } = await run({ signedIn: false, url });
    assert.deepEqual(routes(), ['GET /api/session', 'POST /api/login/discord'], String(url));
    assert.deepEqual(seen.moved, [], String(url));
    assert.deepEqual(seen.logs, [], String(url));
    assert.deepEqual(seen.errors, [`ログインを、始められませんでした（${url === null ? 'failed' : '状態 200'}）。`], String(url));
  }
});

test('ログインの今を、読めないとき（止めている、など）は、知らせて、先へ進まない', async () => {
  const { seen, routes } = await run({ sessionStatus: 503 });
  assert.deepEqual(routes(), ['GET /api/session']);
  assert.deepEqual(seen.errors, ['ログインの今を、読めませんでした（maintenance）。']);
  assert.deepEqual(seen.prompts, []);
  assert.deepEqual(seen.listeners, []);
  // 答えが、JSON でなければ、状態の番号だけを出す。断りの名前が、決めた形の字（小文字と `-`。32 字まで）でないときも。
  const plain = await run({ sessionStatus: 502, plainBody: true });
  assert.deepEqual(plain.seen.errors, ['ログインの今を、読めませんでした（状態 502）。']);
  for (const sessionError of ['x'.repeat(33), 'Signed-Out', 'a b', '<b>', '', 7, null, { name: 'maintenance' }]) {
    const odd = await run({ sessionStatus: 503, sessionError });
    assert.deepEqual(odd.seen.errors, ['ログインの今を、読めませんでした（状態 503）。'], String(sessionError));
  }
});

test('付いた確かめを、消せなかったときは、効いたことと、確かめが残ることを、知らせる', async () => {
  const { seen, site } = await run({ leaveStatus: 500 });
  await press(seen);
  assert.equal(site.checked, true);
  assert.deepEqual(seen.logs.slice(1), [`効きました（${HOST}）。このログインは、管理者で、この端末のパスキーは、管理の確かめを通ります。`]);
  assert.deepEqual(seen.errors, ['付いた確かめを、消せませんでした（failed）。このログインの、管理の確かめは、期限まで残ります。すぐ消すなら、ログアウトします。']);
});

test('サイトに、届かないときは、知らせる（投げたままに、しない）', async () => {
  const { seen } = await run({ offline: true });
  assert.deepEqual(seen.logs, []);
  assert.deepEqual(seen.errors, ['確かめを、最後まで、進められませんでした：Failed to fetch']);
});

test('パスキーを使えないページ（安全な文脈でない・対応していないブラウザ）では、何も送らずに、知らせる', async () => {
  for (const options of [{ secure: false }, { supported: false }]) {
    const { seen } = await run(options);
    assert.deepEqual(seen.calls, []);
    assert.deepEqual(seen.listeners, []);
    assert.deepEqual(seen.logs, []);
    assert.deepEqual(seen.errors, ['このページでは、パスキーを使えません（https のページか、手元の localhost で、パスキーに対応したブラウザを使います）。']);
  }
});

test('出すものに、入れた鍵・挑戦の値・認証器の答えは、入らない', async () => {
  const { seen, site } = await run();
  const challenge = site.challenge;
  await press(seen);
  const signedOut = await run({ signedIn: false, typed: 'the-gate-key', keyed: false });
  const shown = [...seen.logs, ...seen.errors, ...signedOut.seen.logs, ...signedOut.seen.errors, ...signedOut.seen.prompts].join('\n');
  for (const secret of ['the-gate-key', challenge, ...Object.values(seen.calls[2].body)]) assert.equal(shown.includes(secret), false);
});

test('文が送る先は、開いているサイトの /api/ の道だけ（ほかの送り方・ほかのアドレスを、書いていない）', () => {
  // 送るのは、`call` の中の1か所。渡す道は、文に、そのまま書いた、`/api/` で始まる字だけ。
  assert.equal(CODE.match(/\bfetch\(/g)?.length, 1);
  assert.match(CODE, /const res = await fetch\(path, sent\);/);
  const calls = [...CODE.matchAll(/\bcall\(([^)]*)/g)].map(([, inside]) => inside).filter((inside) => inside !== 'method, path, body');
  assert.equal(calls.length, 5);
  for (const inside of calls) assert.match(inside, /^'(GET|POST)', '\/api\/[a-z/-]+'/, inside);
  // ほかのアドレスは、Discord の出どころの1つだけ。ブラウザを移すのは、1か所。
  assert.deepEqual(CODE.match(/https?:[^'`\s]*/g), ['https://discord.com']);
  assert.equal(CODE.match(/location\.assign\(/g)?.length, 1);
  assert.doesNotMatch(CODE, /XMLHttpRequest|sendBeacon|WebSocket|EventSource|import\s*\(|\bsrc\b|\.href|\.cookie|localStorage|sessionStorage|\bopen\(|credentials\.create/);
});
