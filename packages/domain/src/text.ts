// 本人が付ける、短い名前（DK-0035）。
import { z } from 'zod';

/**
 * 名前に入れられない文字：制御文字・行と段落の区切り・対になっていないサロゲート・見えない書式の文字
 * （文字の向きを変える印・幅の無い空白など）。絵文字をつなぐ印（U+200D）だけは、通す。
 * 字や記号の仲間に入っているが、何も見えない文字（ハングルの埋め草と、点字の空白）も、入れられない。
 */
const NOT_IN_LABEL = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}\u115F\u1160\u3164\uFFA0\u2800]|(?!\u200D)\p{Cf}/u;
/** 見える文字（字・数・記号・絵文字）。 */
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;

/**
 * 短い名前。見える文字を1つ以上含み、前後に空白が無く、入れられない文字を含まない。
 * 長さは、符号位置で数える（絵文字の1つを、2つと数えない）。
 */
export function labelSchema(maxLength: number) {
  return z.string().refine((text) => {
    const length = codePointLength(text);
    return length <= maxLength && VISIBLE.test(text) && text === text.trim() && !NOT_IN_LABEL.test(text);
  });
}

/** 符号位置の数。対になったサロゲート（UTF-16 では2つ）を、1つと数える。 */
function codePointLength(text: string): number {
  return text.length - (text.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length ?? 0);
}
