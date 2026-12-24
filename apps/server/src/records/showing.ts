// だれにでも返す道の、答えの作り方（DK-0143）。
//
// - 公開する記録を、だれにでも返す道は、`showing` で作る（ほかの作り方の道があると、試験が止まる。api-shown-records.test.ts）。
// - `read` が返せるのは、shown.ts が読んだ値・組み立てた文字と、決まった断りだけ（型が決め、答えに出すときに、もう1度確かめる）。
// - `read` に渡すのは、共有のデータと、要求の決まった所だけ。聞いた人（アカウント）は渡さないので、答えは、人では変わらない。
import type { Context, TypedResponse } from 'hono';
import { commitOf, type CommitBindings } from '../commit.ts';
import { refusal } from '../refuse.ts';
import { shared, type SharedBindings, type SharedDb } from '../shared/db.ts';
import { publicBody, type Shown, type ShownText } from './shown.ts';

/** 決まった断り。`gone`：無い（見せない訳は、分けない）。`changed`：一覧が変わった（はじめから聞き直す）。 */
const REFUSED = ['gone', 'changed'] as const;
export type PublicRefusal = (typeof REFUSED)[number];

/**
 * 道の答え。
 * - `show`：出す値。`tag` は、付ける `ETag`（null なら付けない）。
 * - `unchanged`：聞いた側が持っている答えと同じ（304）。値は、その `ETag`。
 */
export type PublicReply<T extends object, R extends PublicRefusal> = { readonly refused: R } | { readonly show: Shown<T> | ShownText<T>; readonly tag: string | null } | { readonly unchanged: string };

/** 要求のうち、`read` に渡す分。`held` は、`If-None-Match`。 */
export type PublicAsk = { readonly query: Record<string, string>; readonly commit: string | null; readonly held: string | null };

/** 出してよい `ETag` の形（shown-mark.ts の `tagOf` が作る、要約だけ）。 */
const TAG = /^W\/"[0-9a-f]{32}"$/;
/** 端末に置いてよいが、使う前に、毎回、聞き直させる（`ETag` を付けた答えだけ。ほかは、headers.ts の既定で、置かせない）。 */
function tagged(tag: string) {
  if (!TAG.test(tag)) throw new Error('the tag is not public');
  return { ETag: tag, 'Cache-Control': 'private, no-cache' };
}

const MADE = new WeakSet<object>();
/** `showing` が作った、道の中身か。 */
export const isShowing = (handler: unknown): boolean => typeof handler === 'function' && MADE.has(handler);

/** 道の中身を作る。`read` が null を返したら、形の誤り（`bad-request`）。 */
export function showing<T extends object, R extends PublicRefusal>(read: (db: SharedDb, ask: PublicAsk) => Promise<PublicReply<T, R> | null>) {
  const handler = async (c: Context<{ Bindings: SharedBindings & CommitBindings }>): Promise<Response & TypedResponse<T | { readonly refused: R }, 200, 'json'>> => {
    const reply = await read(await shared.open(c.env), { query: c.req.query(), commit: commitOf(c.env), held: c.req.header('if-none-match') ?? null });
    return answer(reply) as Response & TypedResponse<T | { readonly refused: R }, 200, 'json'>;
  };
  MADE.add(handler);
  return handler;
}

function answer(reply: PublicReply<object, PublicRefusal> | null): Response {
  if (reply === null) return refusal('bad-request');
  if ('unchanged' in reply) return new Response(null, { status: 304, headers: tagged(reply.unchanged) });
  if ('refused' in reply) {
    if (!REFUSED.includes(reply.refused)) throw new Error('the refusal is not public');
    return Response.json({ refused: reply.refused });
  }
  const { show, tag } = reply;
  return new Response(publicBody(show), { headers: { 'Content-Type': 'application/json', ...(tag === null ? {} : tagged(tag)) } });
}
