// 本人が付ける、短い名前（DK-0035）と、複数行の文章（DK-0046）。
import { z } from 'zod';

/** 旗の絵文字（黒い旗に、タグ文字の並びが続くもの）。タグ文字は、この並びの中でだけ通す。 */
const FLAG_TAGS = /\u{1F3F4}[\u{E0030}-\u{E0039}\u{E0061}-\u{E007A}]+\u{E007F}/gu;
/**
 * 名前に入れられない文字：制御文字・行と段落の区切り・対になっていないサロゲート・文字ではない符号位置・行間の注の印・
 * 出すときに無いものとして扱われる文字（文字の向きを変える印・幅の無い空白・埋め草など）。
 * 文字を切る印とつなぐ印（U+200C・U+200D）と、異体字を選ぶ印は、通す。
 */
const NOT_IN_LABEL =
  /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}\p{Noncharacter_Code_Point}\uFFF9-\uFFFB]|(?![\u200C\u200D]|\p{Variation_Selector})\p{Default_Ignorable_Code_Point}/u;
/** それだけでは何も見えない文字：空白・切る印とつなぐ印・結合する印（異体字を選ぶ印を含む）・点字の空白。 */
const BLANK = /[\u200D\u200C\p{Z}\p{M}\u2800]/gu;
/** 前の文字に付く文字（結合する印・切る印とつなぐ印）で始まる。名前の前に置かれた、ほかの文字に付いてしまう。 */
const STARTS_ATTACHED = /^[\u200D\u200C\p{M}]/u;

/**
 * 短い名前。前後に空白が無く、前の文字に付く文字で始まらず、入れられない文字を含まず、何も見えない文字だけではない。
 * 長さは、符号位置で数える（絵文字の1つを、2つと数えない）。
 * 「見える文字」を種類で数え上げない（実行環境がまだ知らない新しい文字で、端末とサーバーの答えが分かれないように）。
 */
export function labelSchema(maxLength: number) {
  return z.string().refine((text) => isLabel(text, maxLength));
}

/**
 * 複数行の文章。行の区切り（LF）を通すほかは、短い名前と同じ決まり：
 * 前後に空白や行の区切りが無く、前の文字に付く文字で始まらず、入れられない文字を含まず、何も見えない文字だけではない。
 * 行の区切りは、LF だけ（CR とタブは、通さない。入れる側が、そろえる）。長さは、行の区切りも入れて、符号位置で数える。
 */
export function noteSchema(maxLength: number) {
  return z.string().refine((text) => isLabel(text.replaceAll('\n', ' '), maxLength));
}

function isLabel(text: string, maxLength: number): boolean {
  const plain = text.replace(FLAG_TAGS, '\u{1F3F4}');
  return (
    codePointLength(text) <= maxLength &&
    text === text.trim() &&
    !STARTS_ATTACHED.test(text) &&
    !NOT_IN_LABEL.test(plain) &&
    plain.replace(BLANK, '') !== ''
  );
}

/** 符号位置の数。対になったサロゲート（UTF-16 では2つ）を、1つと数える。 */
function codePointLength(text: string): number {
  return text.length - (text.match(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g)?.length ?? 0);
}
