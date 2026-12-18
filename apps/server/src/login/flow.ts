// Discord とのやりとりの、途中の覚え（DK-0071）。始める道が、ブラウザに、クッキーで持たせ、戻りの道が、読んで、消す。
// サーバーの側には、何も置かない（ログインの前の要求で、共有のデータを書かない。SEC-DEC-0018 の1）。
//
// - クッキーは、本体専用（名前の頭の `__Host-`。SEC-DEC-0018 の2）。ページのプログラムからは、読めない（`HttpOnly`）。
//   `SameSite=Lax`：Discord から移ってくる要求（ほかのサイトからの、ページの移動）に、付く。ほかのサイトのページが、
//   裏で送る要求には、付かない。ログインのクッキー（`SameSite=Strict`。login/session.ts）とは、別のもの。
// - 持つのは、3つ。どれも、でたらめな値か、それから作った値で、鍵も、だれかも、入っていない。
//   - `state`：Discord に渡して、戻ってくる値。戻りの道は、アドレスの `state` が、これと同じときだけ、先へ進む
//     （ほかの人が始めたやりとりの戻りを、この人のブラウザで、終わらせない）。
//   - `verifier`：引換券を、Discord で替えるときに出す値（PKCE）。Discord には、先に、そのハッシュだけを渡してある。
//     ほかの人の引換券を、自分が始めたやりとりに持ち込んでも、この値が、その引換券のものと合わない
//     （合わないときに断るのは、Discord。Discord の実物では、まだ、確かめていない。DK-0071）。
//   - `proof`：入口の鍵を出した印（login/gate.ts の `gateProof`。`state` に結んである）。出していなければ、空。
// - 期限は、`FLOW_SECONDS`。ブラウザが、クッキーを捨てる。サーバーは、期限を見ない（中の値は、本人のブラウザの覚えで、
//   古い値を出しても、得るものは、今の鍵で作った印の分だけ。それは、鍵を知っている人が、いつでも作れる）。
import { base64url, cookieOf } from './session.ts';

/** 途中の覚えの、クッキーの名前。 */
export const FLOW_COOKIE = '__Host-login';

/** 途中の覚えが続く長さ（秒）。Discord の画面で、許可するまでの時間。 */
export const FLOW_SECONDS = 10 * 60;

/** 途中の覚え。 */
export type Flow = {
  /** Discord に渡して、戻ってくる値。 */
  readonly state: string;
  /** 引換券を替えるときに出す値（PKCE の `code_verifier`）。 */
  readonly verifier: string;
  /** 入口の鍵を出した印。出していなければ、null。 */
  readonly proof: string | null;
};

// でたらめな 32 バイト（か、ハッシュの 32 バイト）を、URL に使える base64 で書いた 43 字。
const PART = '[A-Za-z0-9_-]{43}';
const VALUE = new RegExp(`^(${PART})\\.(${PART})\\.(${PART})?$`);

/** でたらめな値（32 バイトを、URL に使える base64 で書いた 43 字）。 */
export function randomPart(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

const ATTRIBUTES = 'Path=/; Secure; HttpOnly; SameSite=Lax';

/** 途中の覚えを付ける、`Set-Cookie` の値。 */
export function flowCookie(flow: Flow): string {
  return `${FLOW_COOKIE}=${flow.state}.${flow.verifier}.${flow.proof ?? ''}; Max-Age=${FLOW_SECONDS}; ${ATTRIBUTES}`;
}

/** 途中の覚えを消す、`Set-Cookie` の値。 */
export const CLEARED_FLOW_COOKIE = `${FLOW_COOKIE}=; Max-Age=0; ${ATTRIBUTES}`;

/**
 * 要求の `Cookie` ヘッダーから、途中の覚えを読む。無い・形が違うときは、null。
 * 同じ名前のクッキーが、2つ以上あるときも、null（どちらが本物かを、選ばない）。
 */
export function flowOf(header: string | null | undefined): Flow | null {
  const found = VALUE.exec(cookieOf(header, FLOW_COOKIE) ?? '');
  if (found === null) return null;
  const [, state = '', verifier = '', proof] = found;
  return { state, verifier, proof: proof ?? null };
}
