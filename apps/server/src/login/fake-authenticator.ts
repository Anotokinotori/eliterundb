// 試験のための、認証器の作り物（DK-0072）。鍵を作り、挑戦の値に、WebAuthn の認証の答えの形で、署名する。
// 読み込むのは、試験（`*.test.ts`）だけ（apps/server/scripts/test-only.test.mjs が見る）。
import type { Assertion, Passkey } from './passkey.ts';
import { base64url } from './session.ts';

/** 答えの作り方を、変える所（確かめが、どれを見ているかを、試す）。 */
export type Twist = {
  /** 答えの覚え（clientDataJSON）の欄を、足す・替える。 */
  readonly told?: Readonly<Record<string, unknown>>;
  /** 答えの覚えを、この文字・このバイトそのものにする（JSON でないもの・UTF-8 でないものも）。 */
  readonly rawTold?: string | Uint8Array;
  /** 認証器のデータの、印（既定は、UP と UV）。 */
  readonly flags?: number;
  /** 認証器のデータの、対象（既定は、求められた対象）。 */
  readonly rpId?: string;
  /** 認証器のデータの後ろに、足すバイト（拡張など）。署名には、入る。 */
  readonly extra?: Uint8Array;
  /** 署名の回数（既定は、0）。 */
  readonly counter?: number;
  /** 認証器のデータを、頭から、このバイト数で切る（署名は、切ったものに付ける）。 */
  readonly cut?: number;
  /** ES256 の署名を、DER にせず、そのまま（r と s を並べた 64 バイト）返す。 */
  readonly rawSignature?: boolean;
};

export type FakeAuthenticator = {
  /** サーバーの設定に置く、パスキー。 */
  readonly passkey: Passkey;
  /** サーバーの設定に置く書き方（`種類.番号.公開鍵`）。 */
  readonly setting: string;
  /** 挑戦の値に、答える。 */
  answer(to: { readonly challenge: string; readonly origin: string; readonly rpId: string }, twist?: Twist): Promise<Assertion>;
};

/** 正の整数（バイトの並び）を、DER の INTEGER の中身にする。 */
function derInteger(bytes: Uint8Array): number[] {
  let at = 0;
  while (at < bytes.length - 1 && bytes[at] === 0) at++;
  const digits = [...bytes.subarray(at)];
  return ((digits[0] ?? 0) & 0x80) !== 0 ? [0, ...digits] : digits;
}

/** ECDSA の署名（r と s を並べた 64 バイト）を、DER の形にする。 */
export function derSignatureOf(raw: Uint8Array): Uint8Array<ArrayBuffer> {
  const r = derInteger(raw.subarray(0, 32));
  const s = derInteger(raw.subarray(32, 64));
  return new Uint8Array([0x30, r.length + s.length + 4, 0x02, r.length, ...r, 0x02, s.length, ...s]);
}

const ALGORITHMS = {
  es256: { generate: { name: 'ECDSA', namedCurve: 'P-256' }, sign: { name: 'ECDSA', hash: 'SHA-256' } },
  rs256: { generate: { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, sign: { name: 'RSASSA-PKCS1-v1_5' } },
} as const;

/**
 * 認証器の作り物を、1つ作る。`id` は、資格情報の番号（書かなければ、でたらめな 32 バイト）。
 * `bits` は、RS256 の鍵の長さ（既定は、2048）。
 */
export async function fakeAuthenticator(alg: 'es256' | 'rs256', options: { readonly id?: string; readonly bits?: number } = {}): Promise<FakeAuthenticator> {
  const generate = alg === 'rs256' ? { ...ALGORITHMS.rs256.generate, modulusLength: options.bits ?? 2048 } : ALGORITHMS.es256.generate;
  const pair = (await crypto.subtle.generateKey(generate, true, ['sign', 'verify'])) as CryptoKeyPair;
  const publicKey = base64url(new Uint8Array((await crypto.subtle.exportKey('spki', pair.publicKey)) as ArrayBuffer));
  const id = options.id ?? base64url(crypto.getRandomValues(new Uint8Array(32)));
  const passkey: Passkey = { alg, id, publicKey };
  return {
    passkey,
    setting: `${alg}.${id}.${publicKey}`,
    async answer(to, twist = {}) {
      const encoder = new TextEncoder();
      const clientData = twist.rawTold instanceof Uint8Array ? twist.rawTold : encoder.encode(twist.rawTold ?? JSON.stringify({ type: 'webauthn.get', challenge: to.challenge, origin: to.origin, crossOrigin: false, ...twist.told }));
      const rpHash = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(twist.rpId ?? to.rpId)));
      const extra = twist.extra ?? new Uint8Array(0);
      const whole = new Uint8Array(37 + extra.length);
      whole.set(rpHash, 0);
      whole[32] = twist.flags ?? 0x05;
      new DataView(whole.buffer).setUint32(33, twist.counter ?? 0);
      whole.set(extra, 37);
      const authData = twist.cut === undefined ? whole : whole.slice(0, twist.cut);
      const signed = new Uint8Array(authData.length + 32);
      signed.set(authData, 0);
      signed.set(new Uint8Array(await crypto.subtle.digest('SHA-256', clientData)), authData.length);
      const raw = new Uint8Array(await crypto.subtle.sign(ALGORITHMS[alg].sign, pair.privateKey, signed));
      const signature = alg === 'es256' && twist.rawSignature !== true ? derSignatureOf(raw) : raw;
      return { id, clientDataJSON: base64url(clientData), authenticatorData: base64url(authData), signature: base64url(signature) };
    },
  };
}
