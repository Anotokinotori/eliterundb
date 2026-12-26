// 窓口を呼んで、答えを読み分ける（DK-0064）。読み方は、約束事（@eliterundb/api-contract の reply.ts）のとおり。
//
// API を呼ぶ所は、窓口（client.ts）の呼び出しを、ここに包んで渡す。答えの状態や本文を、呼ぶ所ごとに、自分で読まない。
import { readReply, type ApiReply, type ReplySource } from '@eliterundb/api-contract';
import type { ClientResponse } from 'hono/client';
import type { SuccessStatusCode } from 'hono/utils/http-status';

/** 窓口の呼び出しが、うまくいったときに返る本文の型（サーバーの道が返す型から、取る）。 */
export type OkBody<R> = R extends ClientResponse<infer T, infer S, 'json'> ? (S extends SuccessStatusCode ? T : never) : never;

/** 答えを待つ限り（ミリ秒）。押した人を、これより長く待たせない。 */
export const REPLY_WAIT = 10_000;

/**
 * 窓口を呼んで、答えを読み分ける。投げない（届かない・呼び出しをやめた、は `offline`）。
 * `ok` の本文の型は、サーバーの道が返す型。値は、確かめていない（確かめが要る所は、受け取った側で、形に通す）。
 * within：これだけ待っても答えが無ければ、`offline`（ミリ秒）。届いてはいたかもしれないので、もう一度送ってもよい要求にだけ、付ける。
 *   call は、渡された init を、窓口に渡す：そのとき、要求もやめる（あとから届いて、次に送った分を、上書きしない）。
 * stop：限りの前に、やめる合図。同じに `offline`。
 */
export function ask<R extends ReplySource>(call: (init: RequestInit) => Promise<R>, within?: number, stop?: AbortSignal): Promise<ApiReply<OkBody<R>>> {
  const flight = new AbortController();
  return new Promise((done) => {
    const giveUp = () => {
      done({ type: 'offline' });
      flight.abort();
    };
    const limit = within === undefined ? undefined : setTimeout(giveUp, within);
    stop?.addEventListener('abort', giveUp, { once: true });
    void answerOf(() => call({ signal: flight.signal })).then((reply) => {
      clearTimeout(limit);
      done(reply);
    });
  });
}
async function answerOf<R extends ReplySource>(call: () => Promise<R>): Promise<ApiReply<OkBody<R>>> {
  let response: R;
  try {
    response = await call();
  } catch {
    return { type: 'offline' };
  }
  return (await readReply(response)) as ApiReply<OkBody<R>>;
}
