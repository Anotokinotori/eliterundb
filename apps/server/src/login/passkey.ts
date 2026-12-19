// パスキーの確かめ（DK-0072。MOD-DEC-0007）。認証器が返した答え（WebAuthn の、認証の答え）を、サーバーの設定に置いた
// 公開鍵で確かめる。外の部品は、使わない（使うのは、実行環境の WebCrypto だけ）。
//
// - サーバーが受けるのは、認証の答えだけ。パスキーを登録する道は、無い（登録は、サーバーの設定からだけ。SEC-DEC-0018 の6）。
//   公開鍵は、ブラウザが出す形（SubjectPublicKeyInfo）のまま、設定に置く。登録のときの証明（attestation）は、読まない。
// - 確かめるもの：設定にある資格情報の番号か・答えの種類（`webauthn.get`）・挑戦の値・送り元（出どころ）・対象（RP ID の
//   ハッシュ）・本人がそこにいた印（UP）と、本人を確かめた印（UV）・署名。どれか1つでも合わなければ、false。
// - 鍵の種類は、2つ：ES256（ECDSA・P-256・SHA-256）と、RS256（RSASSA-PKCS1-v1_5・SHA-256。2048 ビット以上）。
// - 見ないもの：署名の回数（端末のあいだで同期されるパスキーは、いつも 0。設定に置いた値は、書き換えられない）・
//   控えの印（BE・BS）・拡張・`topOrigin`・`userHandle`。ほかの出どころの枠の中で作った答え（`crossOrigin` の欄があって、
//   false でないもの）は、断る。
// - 投げない（読めない値・取り込めない鍵は、false）。どこで合わなかったかは、返さない。
import { sameBytes } from './gate.ts';

/** サーバーの設定に置いた、パスキー1つ。 */
export type Passkey = {
  /** 鍵の種類。 */
  readonly alg: 'es256' | 'rs256';
  /** 資格情報の番号（URL に使える base64）。 */
  readonly id: string;
  /** 公開鍵（SubjectPublicKeyInfo の DER を、URL に使える base64 で書いたもの）。 */
  readonly publicKey: string;
};

/** 認証器が返した答え（どれも、URL に使える base64）。 */
export type Assertion = {
  /** 資格情報の番号。 */
  readonly id: string;
  readonly clientDataJSON: string;
  readonly authenticatorData: string;
  readonly signature: string;
};

/** 答えに、求めるもの。 */
export type Expected = {
  /** サーバーが出した、挑戦の値（URL に使える base64）。 */
  readonly challenge: string;
  /** 自分の出どころ（`https://ホスト`）。 */
  readonly origin: string;
  /** パスキーの対象（自分のホストの名前、そのもの。SEC-DEC-0018 の2）。 */
  readonly rpId: string;
};

const BASE64URL = /^[A-Za-z0-9_-]*$/;

/** URL に使える base64（`=` 無し）を、バイトの並びに読む。読めなければ（決めた字のほか・ありえない長さ）、null。 */
export function bytesOf(text: string): Uint8Array<ArrayBuffer> | null {
  if (!BASE64URL.test(text)) return null;
  let binary: string;
  try {
    binary = atob(text.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (text.length % 4)) % 4));
  } catch {
    // ありえない長さ（4 字ごとに区切って、1 字余る）。
    return null;
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// 認証器のデータの並び：対象のハッシュ（32 バイト）・印（1 バイト）・署名の回数（4 バイト）。そのあとは、読まない。
const RP_HASH_BYTES = 32;
const AUTH_DATA_MIN = 37;
/** 本人が、そこにいた（User Present）。 */
const FLAG_UP = 0x01;
/** 本人を、確かめた（User Verified。顔・指紋・PIN）。 */
const FLAG_UV = 0x04;

/** RSA の鍵の、いちばん短い長さ（ビット）。 */
const RSA_MIN_BITS = 2048;

/** ブラウザが作った、答えの覚え（clientDataJSON）を読む。UTF-8 の JSON でない・値が、入れ物や並びでないときは、null。 */
function clientDataOf(bytes: Uint8Array): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * ECDSA の署名を、DER の形（`SEQUENCE { INTEGER r, INTEGER s }`）から、WebCrypto の形（r と s を、32 バイトずつ並べたもの）にする。
 * 形が違えば、null（長さが合わない・余りがある・負の数・32 バイトに収まらない）。
 */
export function rawSignatureOf(der: Uint8Array): Uint8Array<ArrayBuffer> | null {
  // P-256 の署名は、長くても 72 バイト。長さは、1 バイトで書ける。
  if (der.length < 8 || der.length > 72 || der[0] !== 0x30 || der[1] !== der.length - 2) return null;
  const raw = new Uint8Array(64);
  let at = 2;
  for (const offset of [0, 32]) {
    const length = der[at + 1] ?? 0;
    if (der[at] !== 0x02 || length < 1 || at + 2 + length > der.length) return null;
    let digits = der.subarray(at + 2, at + 2 + length);
    if (((digits[0] ?? 0) & 0x80) !== 0) return null;
    while (digits.length > 1 && digits[0] === 0) digits = digits.subarray(1);
    if (digits.length > 32) return null;
    raw.set(digits, offset + 32 - digits.length);
    at += 2 + length;
  }
  return at === der.length ? raw : null;
}

/** 設定の公開鍵を、取り込む。取り込めなければ（形が違う・種類が違う・短い）、null。 */
async function keyOf(passkey: Passkey): Promise<CryptoKey | null> {
  const spki = bytesOf(passkey.publicKey);
  if (spki === null) return null;
  try {
    if (passkey.alg === 'es256') return await crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const key = await crypto.subtle.importKey('spki', spki, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const bits = (key.algorithm as { readonly modulusLength?: unknown }).modulusLength;
    return typeof bits === 'number' && bits >= RSA_MIN_BITS ? key : null;
  } catch {
    return null;
  }
}

/**
 * 認証器の答えが、設定にあるパスキーのどれかで作った、この挑戦の値への答えか。
 * `passkeys` は、サーバーの設定に置いたもの。投げない。
 */
export async function verifyAssertion(passkeys: readonly Passkey[], assertion: Assertion, expected: Expected): Promise<boolean> {
  const passkey = passkeys.find((one) => one.id === assertion.id);
  const clientData = bytesOf(assertion.clientDataJSON);
  const authData = bytesOf(assertion.authenticatorData);
  const signature = bytesOf(assertion.signature);
  if (passkey === undefined || clientData === null || authData === null || signature === null) return false;

  const told = clientDataOf(clientData);
  if (told === null || told['type'] !== 'webauthn.get' || told['challenge'] !== expected.challenge || told['origin'] !== expected.origin) return false;
  if (Object.hasOwn(told, 'crossOrigin') && told['crossOrigin'] !== false) return false;

  if (authData.length < AUTH_DATA_MIN) return false;
  const rpHash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(expected.rpId)));
  if (!sameBytes(rpHash, authData.subarray(0, RP_HASH_BYTES))) return false;
  const flags = authData[RP_HASH_BYTES] ?? 0;
  if ((flags & FLAG_UP) === 0 || (flags & FLAG_UV) === 0) return false;

  const key = await keyOf(passkey);
  if (key === null) return false;
  // 署名されたのは、認証器のデータと、答えの覚えのハッシュを、並べたもの。
  const signed = new Uint8Array(authData.length + 32);
  signed.set(authData, 0);
  signed.set(new Uint8Array(await crypto.subtle.digest('SHA-256', clientData)), authData.length);
  try {
    if (passkey.alg === 'es256') {
      const raw = rawSignatureOf(signature);
      return raw !== null && (await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, raw, signed));
    }
    return await crypto.subtle.verify({ name: 'RSASSA-PKCS1-v1_5' }, key, signature, signed);
  } catch {
    return false;
  }
}
