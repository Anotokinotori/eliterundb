// 本人が付ける、短い名前（DK-0035）。
import { z } from 'zod';

/** 制御文字・行と段落の区切り・対になっていないサロゲート。 */
const NOT_IN_LABEL = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}]/u;

/**
 * 短い名前。1文字以上で、前後に空白が無く、改行などの制御文字と、壊れた文字を含まない。
 * 長さは、符号位置で数える（絵文字の1つを、2つと数えない）。
 */
export function labelSchema(maxLength: number) {
  return z.string().refine((text) => {
    const length = codePointLength(text);
    return length >= 1 && length <= maxLength && text === text.trim() && !NOT_IN_LABEL.test(text);
  });
}

/** 符号位置の数。対になったサロゲート（UTF-16 では2つ）を、1つと数える。 */
function codePointLength(text: string): number {
  return text.length - (text.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length ?? 0);
}
