// API の答えを、呼んだ側で読み分ける（DK-0064）。
//
// 答えは、サーバーのプログラム（Worker）が返したものとは限らない。1日の枠が尽きたときや、載せた先の不調のときは、
// 載せた先が、プログラムを動かさずに答える（OPS-DEC-0007）。画面のファイルが、API の道に返ることも、ありうる。
// だれが返した答えでも、次の4つのどれかに読む。順に見て、最初に当たったものにする。
//
// 1. 状態が 429 → `busy`（本文は、見ない。サーバーのプログラムが返す `busy` の断りも、載せた先の 429 も、同じ）。
// 2. 状態が 200 番台で、本文が JSON → `ok`。うまくいった答えは、いつも JSON（中身が無いときも、空の入れ物を返す）。
// 3. 本文が、断りの形（refusals.ts）で、名前が、表にあり、状態の番号も、表のとおり → `refused`（その名前）。
//    見るのは、状態が 400 番台のときと、表の断りが使う 500 番台（止めている、の 503）のときだけ。`failed` と `busy` は、ここに入れない。
// 4. 状態が 400 番台で、断りの形 → `refused` の `unknown`。
// 5. ほか（JSON でない・断りの形でない・ほかの状態。状態 500 は、本文を見ない）→ `offline`。
import { isRefusalCode, REFUSALS, type RefusalCode } from './refusals.ts';

/** 呼んだ側に、断りとして届く名前（`failed` は、`offline` に読む。`busy` は、状態 429 で、先に `busy` に読む）。 */
export type RefusedCode = Exclude<RefusalCode, 'failed' | 'busy'>;

/** 断りとして届く名前か。 */
function isRefusedCode(value: string): value is RefusedCode {
  return isRefusalCode(value) && value !== 'failed' && value !== 'busy';
}

/** 本文を見る、500 番台の状態（断りとして届く名前が使うもの）。ほかの 500 番台は、見ない。 */
const READ_5XX: ReadonlySet<number> = new Set(
  Object.entries(REFUSALS)
    .filter(([name, status]) => status >= 500 && isRefusedCode(name))
    .map(([, status]) => status),
);

/**
 * 読み分けた答え。
 * - `ok`：うまくいった。`body` は、形の確かめの前の値。
 * - `refused`：サーバーのプログラムが、断った。同じ要求を、そのまま送り直しても、通らない
 *   （`maintenance`・`feature-stopped`・`feature-resting` は、止めている・休んでいるあいだ。
 *   `signed-out` は、ログインし直すまで。`not-admitted` は、入室を許可されるまで。`suspended` は、止められているあいだ。
 *   `withdrawing` は、退会の予約を取り消すまで。`other-account` は、そのアカウントでログインし直すまで。
 *   `not-admin` は、管理者でないかぎり。`passkey-needed` は、パスキーで確かめるまで。`sync-held` は、管理者が、同期を戻すまで）。
 *   `unknown` は、この版の知らない名前（サーバーのほうが、新しい）か、名前と、状態の番号が、表と合わない答え。
 * - `busy`：今は、受けない（その日の枠が尽きた・その人の要求が、続きすぎた、など）。`retryAfterMs` は、言われた待ち時間（言われなければ null）。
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
  const client = status >= 400 && status < 500;
  if (!ok && !client && !READ_5XX.has(status)) return OFFLINE;
  const json = await jsonOf(response);
  if (json === null) return OFFLINE;
  if (ok) return { type: 'ok', body: json.value };
  const code = errorOf(json.value);
  if (code === null) return OFFLINE;
  if (isRefusedCode(code) && REFUSALS[code] === status) return { type: 'refused', code };
  return client ? { type: 'refused', code: 'unknown' } : OFFLINE;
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
