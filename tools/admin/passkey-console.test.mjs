// 管理者のパスキーを作る、コンソール用の文（passkey-console.js）の試験。ブラウザは、作り物。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const SOURCE = readFileSync(new URL('./passkey-console.js', import.meta.url), 'utf8');
// サーバーが、設定の1つを読むときの形（同じ形で、突き合わせる）。
const ADMIN = readFileSync(new URL('../../apps/server/src/login/admin.ts', import.meta.url), 'utf8');
const PASSKEY = new RegExp(/^const PASSKEY = \/(.+)\/;$/m.exec(ADMIN)?.[1] ?? '(?!)');
const bytesOf = (text) => new Uint8Array(Buffer.from(text, 'base64url'));

const GENERATE = {
  '-7': { name: 'ECDSA', namedCurve: 'P-256' },
  '-257': { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  '-8': { name: 'Ed25519' },
};

/** 文を、作り物のブラウザの中で、走らせる。 */
async function run({ alg = -7, secure = true, supported = true, hostname = 'app.example', publicKey, fails } = {}) {
  const pair = await crypto.subtle.generateKey(GENERATE[String(alg)], true, ['sign', 'verify']);
  const spki = await crypto.subtle.exportKey('spki', pair.publicKey);
  const rawId = crypto.getRandomValues(new Uint8Array(32)).buffer;
  const seen = { options: [], listeners: [], logs: [], errors: [] };
  const navigator = {
    credentials: {
      create: async (options) => {
        seen.options.push(options);
        if (fails) throw fails;
        return { rawId, response: { getPublicKeyAlgorithm: () => alg, getPublicKey: () => (publicKey === undefined ? spki : publicKey) } };
      },
    },
  };
  const document = { addEventListener: (...args) => void seen.listeners.push(args) };
  const console = { log: (line) => void seen.logs.push(line), error: (line) => void seen.errors.push(line) };
  new Function('navigator', 'location', 'document', 'console', 'isSecureContext', ...(supported ? ['PublicKeyCredential'] : []), SOURCE)(navigator, { hostname }, document, console, secure, class {});
  return { seen, pair, spki, rawId };
}

test('サーバーの、設定を読む形を、読み取れている', () => {
  assert.match('es256.' + 'a'.repeat(22) + '.' + 'k'.repeat(120), PASSKEY);
  assert.doesNotMatch('es256.short.key', PASSKEY);
});

test('貼っただけでは、作らない。ページを押すと、開いているアドレスを対象に、本人の確かめを求めて、作る', async () => {
  const { seen } = await run();
  assert.equal(seen.options.length, 0);
  assert.deepEqual(seen.logs, ['ページのどこかを、1回、押してください。']);
  assert.equal(seen.listeners.length, 1);
  const [event, handler, how] = seen.listeners[0];
  assert.equal(event, 'click');
  assert.deepEqual(how, { once: true });
  await handler();
  assert.equal(seen.options.length, 1);
  const { publicKey } = seen.options[0];
  assert.deepEqual(publicKey.rp, { id: 'app.example', name: 'app.example' });
  assert.deepEqual(publicKey.pubKeyCredParams, [
    { type: 'public-key', alg: -7 },
    { type: 'public-key', alg: -257 },
  ]);
  assert.deepEqual(publicKey.authenticatorSelection, { residentKey: 'preferred', userVerification: 'required' });
  assert.equal(publicKey.attestation, 'none');
  assert.equal(publicKey.challenge.length, 32);
  assert.equal(publicKey.user.id.length, 16);
  assert.deepEqual(seen.errors, []);
});

test('出る1行は、サーバーが読む形（鍵の種類・資格情報の番号・公開鍵）。公開鍵は、その鍵の署名を、確かめられる', async () => {
  for (const [alg, kind, sign, load] of [
    [-7, 'es256', { name: 'ECDSA', hash: 'SHA-256' }, { name: 'ECDSA', namedCurve: 'P-256' }],
    [-257, 'rs256', { name: 'RSASSA-PKCS1-v1_5' }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }],
  ]) {
    const { seen, pair, spki, rawId } = await run({ alg });
    await seen.listeners[0][1]();
    assert.deepEqual(seen.errors, [], kind);
    assert.equal(seen.logs.length, 2, kind);
    const [head, line, ...rest] = seen.logs[1].split('\n');
    assert.equal(head, 'パスキーを作りました（app.example）。次の1行を、秘密 ADMIN_PASSKEYS に入れます：', kind);
    assert.deepEqual(rest, [], kind);
    assert.match(line, PASSKEY, kind);
    const [named, id, key] = line.split('.');
    assert.equal(named, kind);
    assert.deepEqual(bytesOf(id), new Uint8Array(rawId), kind);
    assert.deepEqual(bytesOf(key), new Uint8Array(spki), kind);
    // サーバーと同じ取り込み方（SubjectPublicKeyInfo）で、取り込める。その鍵の署名を、確かめられる。
    const imported = await crypto.subtle.importKey('spki', bytesOf(key), load, false, ['verify']);
    const data = new TextEncoder().encode('signed');
    assert.equal(await crypto.subtle.verify(sign, imported, await crypto.subtle.sign(sign, pair.privateKey, data), data), true, kind);
  }
});

test('サーバーが読めない種類の鍵・公開鍵を出さない端末のときは、1行を出さずに、知らせる', async () => {
  for (const options of [{ alg: -8 }, { alg: -7, publicKey: null }]) {
    const { seen } = await run(options);
    await seen.listeners[0][1]();
    assert.deepEqual(seen.logs, ['ページのどこかを、1回、押してください。']);
    assert.deepEqual(seen.errors, ['パスキーを作れませんでした：この端末が作った鍵は、サーバーが読めない種類でした。']);
  }
});

test('端末が断った・やめたときは、知らせる（1行は、出さない）', async () => {
  const { seen } = await run({ fails: new Error('The operation either timed out or was not allowed.') });
  await seen.listeners[0][1]();
  assert.deepEqual(seen.logs, ['ページのどこかを、1回、押してください。']);
  assert.deepEqual(seen.errors, ['パスキーを作れませんでした：The operation either timed out or was not allowed.']);
  const odd = await run({ fails: 'nope' });
  await odd.seen.listeners[0][1]();
  assert.deepEqual(odd.seen.errors, ['パスキーを作れませんでした：エラー']);
});

test('パスキーを作れないページ（安全な文脈でない・対応していないブラウザ）では、何も待たずに、知らせる', async () => {
  for (const options of [{ secure: false }, { supported: false }]) {
    const { seen } = await run(options);
    assert.deepEqual(seen.listeners, []);
    assert.deepEqual(seen.logs, []);
    assert.deepEqual(seen.errors, ['このページでは、パスキーを作れません（https のページか、手元の localhost で、パスキーに対応したブラウザを使います）。']);
  }
});

test('文は、外へ、何も送らない（fetch・XMLHttpRequest・sendBeacon・WebSocket・ほかのアドレスを、書いていない）', () => {
  const code = SOURCE.split('\n').filter((line) => !line.trimStart().startsWith('//')).join('\n');
  assert.doesNotMatch(code, /fetch|XMLHttpRequest|sendBeacon|WebSocket|EventSource|https?:|import\s*\(|\bsrc\b|\.href|\.cookie|localStorage/);
});
