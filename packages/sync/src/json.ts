// JSON の値と、その比べ方・大きさ（DK-0052）。
//
// 同期が運ぶ中身は、JSON にできる値だけ。端末とサーバーは、ここの同じ関数で、同じかどうかと大きさを決める。

/** JSON にできる値。 */
export type Json = null | boolean | number | string | readonly Json[] | JsonObject;

/** JSON のオブジェクト。 */
export interface JsonObject {
  readonly [key: string]: Json;
}

function isList(value: Json): value is readonly Json[] {
  return Array.isArray(value);
}

/**
 * 2つの値が、同じか。オブジェクトの、項目の並びの順は、問わない（並びの順は、作った場所で変わりうる）。
 * 配列は、並びの順も見る。
 */
export function sameJson(a: Json, b: Json): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (isList(a) || isList(b)) {
    return isList(a) && isList(b) && a.length === b.length && a.every((item, index) => sameJson(item, b[index] as Json));
  }
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && sameJson(a[key] as Json, b[key] as Json))
  );
}

/**
 * 文字を UTF-8 にしたときの、バイトの数。対になっていないサロゲートは、置き換えの文字（3バイト）として数える。
 * 実行環境の口（`TextEncoder`）は、使わない（DK-0035）。
 */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && isLowSurrogate(text.charCodeAt(index + 1))) {
      bytes += 4;
      index++;
    } else bytes += 3;
  }
  return bytes;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * 文字の列の、短い印（32 ビット。FNV-1a の形を、文字の符号の単位に当てたもの）。同じ文字なら、同じ印。
 * 違う文字が、同じ印になることは、まれ。見分けの目印に使う（守りには、使わない）。実行環境の口は、使わない。
 */
export function fingerprint(text: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** 値を JSON の文字にしたときの、大きさ（UTF-8 のバイト）。保存量と、1回の送りの区切りは、これで数える。 */
export function jsonSize(value: Json): number {
  return utf8Length(JSON.stringify(value));
}

/** 項目ごとの番号の表から、1つ読む。無ければ 0。親から受け継いだ名前（`constructor` など）は、読まない。 */
export function seqOf(table: Readonly<Record<string, number>>, field: string): number {
  return Object.hasOwn(table, field) ? (table[field] as number) : 0;
}
