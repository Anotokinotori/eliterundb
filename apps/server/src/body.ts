// 要求の本文を読む（DK-0064）。本文のある道は、`entry` の次に、`body` を通す（形の確かめを、別の所で行う道は、`readJson`）。
//
// - 大きさは、道が決めた上限まで。越えたら、読むのをやめて、断る（`Content-Length` は、先に断るためにだけ使い、信じない）。
// - 受けるのは、JSON と名乗った本文だけ（ほかのサイトのページからは、確かめなしには、送れない種類。送り元の確かめに重ねる）。
// - 入れ子は、決めた深さまで（深すぎる値は、形の確かめや、道の中身が、入れ子を辿るときに、積み重ねを使い切る）。
// - 読めない・形に合わないときは、訳を言わずに断る（本文の中身を、答えにも、記録にも出さない）。
import { withinDepth } from '@eliterundb/sync';
import { createMiddleware } from 'hono/factory';
import type { z } from 'zod';
import { refusal } from './refuse.ts';

/** 読んだ結果。`value` は、形の確かめの前の値。 */
export type ReadJson = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly code: 'bad-request' | 'too-large' };

/** 本文の入れ子の深さの上限。数え方は、同期の約束事（`withinDepth`）と同じ。同期が受ける深さより、小さくしない。 */
export const BODY_DEPTH = 32;

const BAD = { ok: false, code: 'bad-request' } as const;
const LARGE = { ok: false, code: 'too-large' } as const;

/**
 * 本文を、`maxBytes` バイトまで読んで、JSON の値にする。入れ子が深すぎる値は、読めないものとして扱う。
 * 送られてきたものの誤りでは、投げない。本文が、すでに読まれていたら、投げる（道の書き方の誤り。送った側のせいにしない）。
 */
export async function readJson(request: Request, maxBytes: number): Promise<ReadJson> {
  if (request.bodyUsed) throw new Error('body already read');
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return BAD;
  const declared = request.headers.get('content-length')?.trim() ?? '';
  if (/^\d+$/.test(declared) && Number(declared) > maxBytes) return LARGE;
  try {
    const bytes = await readBytes(request.body, maxBytes);
    if (bytes === null) return LARGE;
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes));
    return withinDepth(value, BODY_DEPTH) ? { ok: true, value } : BAD;
  } catch {
    return BAD;
  }
}

/** 流れを、`maxBytes` バイトまで読む。越えたら、読むのをやめて、null。 */
async function readBytes(stream: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<Uint8Array | null> {
  if (stream === null) return new Uint8Array(0);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // やめられなくても、断るのは、同じ。
      }
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

/**
 * 本文を読んで、形を確かめる。通ったら、道は、`c.req.valid('json')` で受け取る。画面の窓口には、送る形の型が渡る。
 * 本文は、いつも、JSON の入れ物（文字や数だけの本文は、受けない）。
 */
export function body<S extends z.ZodType<object>>(schema: S, maxBytes: number) {
  return createMiddleware<object, string, { in: { json: z.input<S> }; out: { json: z.output<S> } }>(async (c, next) => {
    const read = await readJson(c.req.raw, maxBytes);
    if (!read.ok) return refusal(read.code);
    const parsed = schema.safeParse(read.value);
    if (!parsed.success) return refusal('bad-request');
    c.req.addValidatedData('json', parsed.data);
    await next();
  });
}
