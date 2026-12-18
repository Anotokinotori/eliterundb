// 入口の鍵（DK-0070。GTM-DEC-0005・GTM-DEC-0007）。Worker の秘密 `GATE_KEY` に置く（載せた先の設定の値。取り替えるのは、値を変えるだけ）。
//
// - 書き方：24〜128 字の、英数字・`-`・`_`（リンクの `#` の後ろに、そのまま書ける字。SEC-DEC-0018 の8）。前後の空白は、落として読む。
// - 無い・決めた書き方でないときは、どの値も、合わない（確かめられないときは、通さない）。値そのものは、答えにも、記録にも、出さない。
// - 合わなかった回数は、数えない（GTM-DEC-0007）。比べるのは、ハッシュどうし（かかる時間から、どこまで合ったかが、分からない）。
// - 鍵が合っても、それだけでは、中は見えない（中を見せるかは、入口の、ログインと入室の確かめが決める。SEC-DEC-0008）。
// - 鍵を出した印（`gateProof`。DK-0071）：鍵を出したことを、Discord とのやりとりをまたいで覚えるために、ブラウザに持たせる値。
//   鍵と、やりとり1つごとの、でたらめな値から作る（HMAC-SHA-256。作るのは、出された値が、鍵と合ったときだけ）。鍵そのものは、入っていない。
//   確かめるときは、今の鍵で、作り直して比べる（鍵を取り替えると、前の鍵で作った印は、合わなくなる）。
import { base64url, type SecretState } from './session.ts';

/** Worker に渡される値のうち、入口の鍵の分。 */
export type GateBindings = {
  /** 入口の鍵。載せた先の秘密。 */
  GATE_KEY?: string;
};

const KEY = /^[A-Za-z0-9_-]{24,128}$/;

function keyOf(env: { readonly GATE_KEY?: unknown } | undefined): { readonly state: SecretState; readonly key: string | null } {
  const value = env?.GATE_KEY;
  if (value === undefined) return { state: 'missing', key: null };
  if (typeof value !== 'string') return { state: 'unreadable', key: null };
  const text = value.trim();
  return KEY.test(text) ? { state: 'ready', key: text } : { state: 'unreadable', key: null };
}

/** 入口の鍵の、今の様子（値は、返さない）。投げない。 */
export function gateState(env: { readonly GATE_KEY?: unknown } | undefined): SecretState {
  return keyOf(env).state;
}

async function digest(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

/** 2つのバイトの並びが、同じか。どこが違っても、最後の桁まで見る（途中で、やめない）。 */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  let differs = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) differs |= (a[i] ?? 0) ^ (b[i] ?? 0xff);
  return differs === 0;
}

/** 出された値が、入口の鍵と合うか。鍵が、無い・読めないときは、合わない。 */
export async function opensGate(env: { readonly GATE_KEY?: unknown } | undefined, presented: unknown): Promise<boolean> {
  const { key } = keyOf(env);
  if (key === null || typeof presented !== 'string' || !KEY.test(presented)) return false;
  const [mine, theirs] = await Promise.all([digest(key), digest(presented)]);
  return sameBytes(mine, theirs);
}

// 鍵を出した印の形（HMAC-SHA-256 の 32 バイトを、URL に使える base64 で書いた 43 字）。
const PROOF = /^[A-Za-z0-9_-]{43}$/;

/** 鍵と、結ぶ値から、印を作る。 */
async function seal(key: string, bound: string): Promise<string> {
  const encoder = new TextEncoder();
  const imported = await crypto.subtle.importKey('raw', encoder.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return base64url(new Uint8Array(await crypto.subtle.sign('HMAC', imported, encoder.encode(`gate-proof:${bound}`))));
}

/**
 * 鍵を出した印を作る。出された値が、入口の鍵と合えば、`bound`（やりとり1つごとの、でたらめな値）に結んだ印。
 * 合わなければ（鍵が、無い・読めないときも）、null。
 */
export async function gateProof(env: { readonly GATE_KEY?: unknown } | undefined, presented: unknown, bound: string): Promise<string | null> {
  const { key } = keyOf(env);
  return key !== null && (await opensGate(env, presented)) ? seal(key, bound) : null;
}

/** 印が、今の鍵と、その `bound` から作ったものか。鍵が、無い・読めないときは、どの印も、合わない。 */
export async function provesGate(env: { readonly GATE_KEY?: unknown } | undefined, bound: string, proof: unknown): Promise<boolean> {
  const { key } = keyOf(env);
  if (key === null || typeof proof !== 'string' || !PROOF.test(proof)) return false;
  const encoder = new TextEncoder();
  return sameBytes(encoder.encode(await seal(key, bound)), encoder.encode(proof));
}
