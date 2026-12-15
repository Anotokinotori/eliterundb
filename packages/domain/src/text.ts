// 本人が付ける、短い名前（DK-0035）。
import { z } from 'zod';

/** 短い名前。1文字以上で、前後に空白が無く、改行などの制御文字を含まない。長さは、UTF-16 の単位で数える。 */
export function labelSchema(maxLength: number) {
  return z
    .string()
    .min(1)
    .max(maxLength)
    .refine((text) => text === text.trim() && !/\p{Cc}/u.test(text));
}
