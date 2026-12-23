// 要求の本文を読む（DK-0064）。本文のある道は、`entry` の次に、`body` を通す（形の確かめを、別の所で行う道は、`readJson`）。
//
// - 大きさは、道が決めた上限まで。越えたら、読むのをやめて、断る（`Content-Length` は、先に断るためにだけ使い、信じない）。
// - 受けるのは、JSON と名乗った本文だけ（ほかのサイトのページからは、確かめなしには、送れない種類。送り元の確かめに重ねる）。
// - 入れ子は、決めた深さまで（深すぎる値は、形の確かめや、道の中身が、入れ子を辿るときに、積み重ねを使い切る）。
// - 読めない・形に合わないときは、訳を言わずに断る（本文の中身を、答えにも、記録にも出さない）。
// - 本文を、利用者ごとの入れ物に、そのまま渡す道（同期の受け口。DK-0076）は、`rawBody`。ここでは、バイトのまま読むだけで、
//   値にするのも、深さと形の確かめも、道の先（入れ物）がする。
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
  const read = await readRaw(request, maxBytes);
  if (!read.ok) return read;
  const parsed = parseJson(read.bytes);
  return parsed !== null && withinDepth(parsed.value, BODY_DEPTH) ? { ok: true, value: parsed.value } : BAD;
}

/** バイトのまま読んだ結果。 */
export type ReadRaw = { readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false; readonly code: 'bad-request' | 'too-large' };

/**
 * JSON と名乗った本文を、`maxBytes` バイトまで、バイトのまま読む（文字にも、値にも、しない）。
 * 送られてきたものの誤りでは、投げない。本文が、すでに読まれていたら、投げる（道の書き方の誤り。送った側のせいにしない）。
 */
export async function readRaw(request: Request, maxBytes: number): Promise<ReadRaw> {
  if (request.bodyUsed) throw new Error('body already read');
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return BAD;
  const declared = request.headers.get('content-length')?.trim() ?? '';
  if (/^\d+$/.test(declared) && Number(declared) > maxBytes) return LARGE;
  try {
    const bytes = await readBytes(request.body, maxBytes);
    return bytes === null ? LARGE : { ok: true, bytes };
  } catch {
    return BAD;
  }
}

/**
 * バイト（JSON の文字の、UTF-8）を、値にする。読めなければ（壊れた UTF-8・壊れた JSON・空）、null。投げない。
 * 値そのものが null のこともあるので、包んで返す。入れ子の深さは、見ない（とても深い値も、そのまま返る。辿る前に、呼ぶ側が、深さを見る）。
 */
export function parseJson(bytes: Uint8Array): { readonly value: unknown } | null {
  try {
    return { value: JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)) };
  } catch {
    return null;
  }
}

/** 流れを、`maxBytes` バイトまで読む。越えたら、読むのをやめて、null。 */
export async function readBytes(stream: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<Uint8Array<ArrayBuffer> | null> {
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

/**
 * 本文を、バイトのまま読んで、道に渡す（`c.var.body`）。値にするのも、深さと形の確かめも、しない（道の先が、する）。
 * 画面の窓口には、送る形の型（`T`）が渡る。型だけの約束で、ここでは、何も確かめていない。
 */
export function rawBody<T extends object>(maxBytes: number) {
  return createMiddleware<{ Variables: { body: Uint8Array } }, string, { in: { json: T } }>(async (c, next) => {
    const read = await readRaw(c.req.raw, maxBytes);
    if (!read.ok) return refusal(read.code);
    c.set('body', read.bytes);
    await next();
  });
}
