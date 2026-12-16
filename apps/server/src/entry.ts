// 道の入口（DK-0064）。API の道は、どれも、最初に `entry` を通す（通していない道があると、試験が止まる。api.test.ts）。
//
// - 道は、機能の名前を名乗る（数える・止めるときの単位。@eliterundb/api-contract の features.ts）。
// - 止める切り替え（halt.ts。DK-0065）が入っていれば、断る。送り元の確かめより、先に見る。
// - 送り元を確かめる（SEC-DEC-0018 の2）。自分の画面から送られた要求だけを、通す。
// - 読むだけの方法（GET・HEAD）の道は、何も変えない（変える道を、読むだけの方法で作らない）。
//   読むだけの方法は、送り元を言わない要求（前のブラウザ・ブラウザでない道具・本人がアドレスを開いた）も、通すため。
import type { ApiFeature } from '@eliterundb/api-contract';
import { createMiddleware } from 'hono/factory';
import { type HaltBindings, haltedAs, haltOf, type Open } from './halt.ts';
import { refusal } from './refuse.ts';

/** 道が、入口で名乗るもの。 */
export type Entry = {
  /** この道の機能の名前。 */
  readonly feature: ApiFeature;
  /** 止める切り替えが入っていても、答える範囲。書かなければ、`all` でも、`site` でも、止まる。 */
  readonly open?: Open;
};

const DECLARED = new WeakMap<object, Entry>();

/** 道の入口。道の、最初に置く。 */
export function entry(declared: Entry) {
  const gate = createMiddleware<{ Bindings: HaltBindings }>(async (c, next) => {
    const halted = haltedAs(haltOf(c.env), declared);
    if (halted !== null) return refusal(halted);
    const sent = { origin: c.req.header('origin') ?? null, site: c.req.header('sec-fetch-site') ?? null };
    if (!fromOwnPage(c.req.method, c.req.url, sent)) return refusal('cross-origin');
    await next();
  });
  DECLARED.set(gate, declared);
  return gate;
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
