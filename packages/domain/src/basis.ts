// 値の出どころの呼び方と、出せない値の返し方（DK-0035。TIME-DEC-0004・AI-DEC-0004@r2）。
//
// 画面と、AIとの接続（MCP）は、同じ呼び方・同じ計算を使う。別々に作らない。
import { z } from 'zod';

/**
 * 値の出どころ。
 * - `registered`：本人が入れた、事実の値（手で入れた総タイムなど）。
 * - `planned`：本人が入れた、予定の値（ルートの予定敵数など）。
 * - `measured`：計って取れた値（タイマー・ロードの検出・動画の印のあいだ）。
 * - `estimated`：計っていない所を、計算や推し量りで出した値。実測と混ぜない。
 * - `unknown`：分からない。0 や仮の値で埋めない。
 */
export const basisSchema = z.enum(['registered', 'planned', 'measured', 'estimated', 'unknown']);
export type Basis = z.infer<typeof basisSchema>;

/**
 * 計算で出す値。出せないときは、0 や仮の値にせず、出せない理由を返す。
 * 出す側（画面・MCP）は、`has` が偽のとき、値を出さない。
 */
export type Computed<Value, Why extends string> =
  | { readonly has: true; readonly value: Value }
  | { readonly has: false; readonly why: Why };

export function has<Value>(value: Value): { readonly has: true; readonly value: Value } {
  return { has: true, value };
}

export function hasNot<Why extends string>(why: Why): { readonly has: false; readonly why: Why } {
  return { has: false, why };
}
