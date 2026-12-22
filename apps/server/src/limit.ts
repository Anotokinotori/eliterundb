// 続けて送られる要求の上限（DK-0096。MOD-DEC-0011・OPS-DEC-0008）。同じ人の要求が、短いあいだに、ふつうの使い方では来ない数を
// 越えたら、その人の分だけを、断る。
//
// - 数えるのは、Workers の Rate Limiting の縛り（wrangler.jsonc の ratelimits。数も、そこにある）。D1 にも、入れ物にも、数を書かない。
//   縛りの数は、おおよその数（Cloudflare の場所ごとに数え、越えて通ることもある）。きっちりした上限としては、使わない。
// - 見る所は、道の入口（entry.ts）の1か所。ログインと入室を確かめたあと、道へ渡す前。
// - 鍵は、確かめたアカウントの番号と、読むだけの方法かどうか。要求の中の値（アドレス・IP アドレス・ヘッダー・本文）は、使わない。
//   読むだけの方法を分けるのは、同期の要求が続いて断られているあいだも、つないだ端末の一覧を読んで、外す端末を選べるように。
// - 断りは、`busy`（429）と、待つ秒数（`Retry-After`）。画面は、枠が尽きたときの 429 と同じに読む（@eliterundb/api-contract の reply.ts）。
// - 縛りが無い・投げる・返ってこないときは、通す。ここが守るのは、使う量で、だれが入れるかではない（それは、入口の、ログインと入室の
//   確かめ。そちらは、確かめられなければ、通さない）。縛りの不調で、だれも使えなくなるほうが、重い。
import { refusal, reportFailure } from './refuse.ts';

/** 縛りの、使う所だけ（Workers だけにある型を、API の型から辿れる所に、出さない。api.ts の注釈）。 */
export type RequestLimit = { limit(options: { key: string }): Promise<{ success: boolean }> };

export type LimitBindings = { LIMIT?: RequestLimit };

/** 断ったときに、待ってもらう秒数。縛りの数える長さ（wrangler.jsonc の `simple.period`）と同じ（試験が、比べる）。 */
export const LIMIT_RETRY_SECONDS = 60;

/** 縛りの答えを待つ、いちばん長い時間（ミリ秒）。過ぎたら、通す。 */
export const LIMIT_ANSWER_MS = 500;

/** この人の要求を、断るか（1回、数える）。投げない。`reads` は、読むだけの方法か。 */
export async function overLimit(env: LimitBindings | undefined, accountId: string, reads: boolean): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const limit = env?.LIMIT;
    if (limit === undefined) return false;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('no answer'));
      }, LIMIT_ANSWER_MS);
    });
    const { success } = await Promise.race([limit.limit({ key: `${accountId} ${reads ? 'read' : 'write'}` }), late]);
    return success === false;
  } catch (error) {
    reportFailure(error, 'limit failed');
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** 断りの答え。 */
export function overLimitRefusal(): Response {
  const response = refusal('busy');
  response.headers.set('Retry-After', String(LIMIT_RETRY_SECONDS));
  return response;
}
