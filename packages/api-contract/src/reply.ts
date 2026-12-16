// API の答えを、呼んだ側で読み分ける（DK-0064）。
//
// 答えは、サーバーのプログラム（Worker）が返したものとは限らない。1日の枠が尽きたときや、載せた先の不調のときは、
// 載せた先が、プログラムを動かさずに答える（OPS-DEC-0007）。画面のファイルが、API の道に返ることも、ありうる。
// だれが返した答えでも、次の4つのどれかに読む。順に見て、最初に当たったものにする。
//
// 1. 状態が 429 → `busy`（本文は、見ない）。
// 2. 状態が 500 番台 → `offline`（本文は、見ない）。
// 3. 状態が 200 番台で、本文が JSON → `ok`。うまくいった答えは、いつも JSON（中身が無いときも、空の入れ物を返す）。
// 4. 状態が 400 番台で、本文が、断りの形（refusals.ts）→ `refused`。名前が、表にあり、状態の番号も、表のとおりのときだけ、
//    その名前に読む。ほかは、`unknown`。
// 5. ほか（JSON でない・断りの形でない・ほかの状態）→ `offline`。
import { isRefusalCode, REFUSALS, type RefusalCode } from './refusals.ts';

/** 呼んだ側に、断りとして届く名前（状態が 400 番台のもの。500 番台の断りは、`offline` に読む）。 */
export type RefusedCode = { [K in RefusalCode]: `${(typeof REFUSALS)[K]}` extends `4${string}` ? K : never }[RefusalCode];

/**
 * 読み分けた答え。
 * - `ok`：うまくいった。`body` は、形の確かめの前の値。
 * - `refused`：サーバーのプログラムが、断った。同じ要求を、そのまま送り直しても、通らない。
 *   `unknown` は、この版の知らない名前（サーバーのほうが、新しい）か、名前と、状態の番号が、表と合わない答え。
 * - `busy`：今は、受けない（その日の枠が尽きた、など）。`retryAfterMs` は、言われた待ち時間（言われなければ null）。
 * - `offline`：届かなかった・サーバーか、載せた先の不調。あとで、やり直せる。
 */
export type ApiReply<T> =
  | { readonly type: 'ok'; readonly body: T }
  | { readonly type: 'refused'; readonly code: RefusedCode | 'unknown' }
  | { readonly type: 'busy'; readonly retryAfterMs: number | null }
  | { readonly type: 'offline' };

/** 読み分けに使う、答えの部分。ブラウザと Workers の `Response` は、これを満たす。 */
export type ReplySource = {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  text(): Promise<string>;
};

const OFFLINE = { type: 'offline' } as const;

/** 答えを、読み分ける。投げない（本文を読めなければ、`offline`）。 */
export async function readReply(response: ReplySource): Promise<ApiReply<unknown>> {
  const { status } = response;
  if (status === 429) return { type: 'busy', retryAfterMs: retryAfterMs(response.headers.get('retry-after')) };
  const ok = status >= 200 && status < 300;
  if (!ok && !(status >= 400 && status < 500)) return OFFLINE;
  const json = await jsonOf(response);
  if (json === null) return OFFLINE;
  if (ok) return { type: 'ok', body: json.value };
  const code = errorOf(json.value);
  if (code === null) return OFFLINE;
  return { type: 'refused', code: isRefusalCode(code) && REFUSALS[code] === status ? (code as RefusedCode) : 'unknown' };
}

/** `Retry-After` の、秒で書いた値を、ミリ秒にする。日時で書いた値と、読めない値は、null（言われなかったものとして扱う）。 */
function retryAfterMs(header: string | null): number | null {
  const text = header?.trim() ?? '';
  return /^\d{1,7}$/.test(text) ? Number(text) * 1000 : null;
}

/** 本文が JSON なら、その値（値が null のこともあるので、包んで返す）。JSON でなければ、null。 */
async function jsonOf(response: ReplySource): Promise<{ readonly value: unknown } | null> {
  const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (type !== 'application/json') return null;
  try {
    return { value: JSON.parse(await response.text()) };
  } catch {
    return null;
  }
}

/** 断りの形なら、書いてある名前。断りの形でなければ、null。 */
function errorOf(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || !Object.hasOwn(value, 'error')) return null;
  const error = (value as { readonly error: unknown }).error;
  return typeof error === 'string' ? error : null;
}
