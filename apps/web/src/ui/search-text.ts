import { plainName } from '@eliterundb/domain';

/** 名前を探すための、字のそろえ。幅・大文字・空白・記号は plainName（DK-0100）。ここでは、ひらがなを、カタカナにそろえるのを足す（変換せずに打っても、見つかるように）。 */
export const searchable = (text: string) => plainName(text).replace(/[ぁ-ゖ]/g, (kana) => String.fromCharCode(kana.charCodeAt(0) + 0x60));

/** 名前のどれかに、打った字が、続けて入っているか。`names` と `typed` は、searchable を通したもの。 */
export const finds = (names: readonly string[], typed: string) => names.some((name) => name.includes(typed));
