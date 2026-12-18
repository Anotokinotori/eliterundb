// 道の入口（DK-0064）。API の道は、どれも、最初に `entry` を通す（通していない道があると、試験が止まる。api.test.ts）。
//
// - 道は、機能の名前を名乗る（数える・止めるときの単位。@eliterundb/api-contract の features.ts）。
// - 止める切り替え（halt.ts。DK-0065）が入っていれば、断る。送り元の確かめより、先に見る。
// - 要求1つにつき、1点を数える（usage.ts。DK-0066）。入口が断ったときも、道が落ちたときも、数える。
// - 送り元を確かめる（SEC-DEC-0018 の2）。自分の画面から送られた要求だけを、通す。
// - 読むだけの方法（GET・HEAD）の道は、何も変えない（変える道を、読むだけの方法で作らない）。
//   読むだけの方法は、送り元を言わない要求（前のブラウザ・ブラウザでない道具・本人がアドレスを開いた）も、通すため。
//   別なのは、共有のデータの表の直しだけ（shared/db.ts。DK-0068）。どの道が最初に使っても、当たる。
//   当たるのは、コードが持つ直しで、だれが起こしても、結果は同じ（要求の中身は、使わない）。
import { type ApiFeature, REFUSALS } from '@eliterundb/api-contract';
import { createMiddleware } from 'hono/factory';
import { type HaltBindings, haltedAs, haltOf, type Open } from './halt.ts';
import { refusal } from './refuse.ts';
import { count, resultOf, type UsageBindings, type UsageResult } from './usage.ts';

/** 道が、入口で名乗るもの。`open` と `later` は、一緒に名乗れない（型が止める）。 */
export type Entry = {
  /** この道の機能の名前。 */
  readonly feature: ApiFeature;
} & (
  | {
      /** 止める切り替えが入っていても、答える範囲。書かなければ、`all` でも、`site` でも、止まる。 */
      readonly open?: Open;
      readonly later?: never;
    }
  | {
      readonly open?: never;
      /** あとでよい道。切り替えに `later` があれば、休む（DK-0067）。 */
      readonly later: true;
    }
);

const DECLARED = new WeakMap<object, Entry>();

/** 入口を通った要求（数えるのは、入口。無い道の受け止めと、Worker の入口が、重ねて数えないために、見る）。 */
const ENTERED = new WeakSet<Request>();

/** 道の入口。道の、最初に置く。 */
export function entry(declared: Entry) {
  const gate = createMiddleware<{ Bindings: HaltBindings & UsageBindings }>(async (c, next) => {
    const started = Date.now();
    ENTERED.add(c.req.raw);
    // 数えるのは、ここを出る所の、1か所だけ（どこから出ても、1点。断る所を足しても、数え忘れない）。
    // 途中で落ちたときは、初めの値（failed・500）のまま、数える。待った時間は、道へ渡したあとだけ、測る。
    let result: UsageResult = 'failed';
    let status: number = REFUSALS.failed;
    let handed = false;
    try {
      const halted = haltedAs(haltOf(c.env), declared);
      if (halted !== null) {
        result = 'halted';
        status = REFUSALS[halted];
        return refusal(halted);
      }
      const sent = { origin: c.req.header('origin') ?? null, site: c.req.header('sec-fetch-site') ?? null };
      if (!fromOwnPage(c.req.method, c.req.url, sent)) {
        result = 'refused';
        status = REFUSALS['cross-origin'];
        return refusal('cross-origin');
      }
      handed = true;
      await next();
      // 道が Error を投げたときは、落ちたときの受け止めの答えが置かれて、ここへ、ふつうに戻る（`c.error` が付く）。
      // そのときの結果は、受け止めの答えの番号によらず、`failed`（番号は、受け止めの答えのもの）。
      // Error でない値を投げたときは、投げたまま、ここを飛ばす（答えは、Worker の入口が作る。状態 500）。
      // 道が、答えを置かなかったときも、番号は 500（そのあと、振り分けが、落ちたときの受け止めへ回す）。
      if (c.finalized) status = c.res.status;
      if (c.error === undefined) result = resultOf(status);
    } finally {
      count(c.env, declared.feature, result, status, handed ? Math.max(0, Date.now() - started) : 0);
    }
  });
  DECLARED.set(gate, declared);
  return gate;
}

/** その要求が、道の入口を通ったか（通った要求は、入口が、1点を数える）。 */
export function passedEntry(request: Request): boolean {
  return ENTERED.has(request);
}

/** その関数が、道の入口なら、名乗ったもの（試験が、全部の道を見るのに使う）。 */
export function entryOf(handler: unknown): Entry | undefined {
  return typeof handler === 'function' ? DECLARED.get(handler) : undefined;
}

/**
 * 自分の画面から送られた要求か。`url` は、要求の届いたアドレス。`sent` は、ブラウザが付けた送り元（無ければ null）。
 * - `site`（`Sec-Fetch-Site`）があれば、`same-origin` だけを通す。読むだけの方法は、`none`（本人が、アドレスを開いた）も通す。
 * - `origin`（`Origin`）があれば、要求の届いたアドレスの出どころと、同じときだけ通す。
 * - `origin` が無ければ、読むだけの方法だけを通す（確かめられないものは、通さない）。
 */
export function fromOwnPage(method: string, url: string, sent: { readonly origin: string | null; readonly site: string | null }): boolean {
  const reads = method === 'GET' || method === 'HEAD';
  if (sent.site !== null && sent.site !== 'same-origin' && !(reads && sent.site === 'none')) return false;
  if (sent.origin === null) return reads;
  return sent.origin === new URL(url).origin;
}
