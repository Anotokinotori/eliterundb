// 記録の出どころ（DK-0162。DATA-DEC-0020・RANK-DEC-0008・RANK-DEC-0009）。ほかの場所から読んで載せた記録だけが、持つ。
//
// - 記録の中身（record.ts）とは、別に持つ。中身を直しても、変わらない。
// - 出どころの側で分かっていて、中身に入らないことも、ここに残す（編成の無い記録の、金数の計算〔`recordCost`〕と、札に使う）。
import { z } from 'zod';

/** もとの場所（speedrun.com）の、1つの走りの番号。 */
export const srcRunIdSchema = z.string().regex(/^[0-9a-z]{8}$/);

/**
 * 記録の出どころ。
 * - `site`：もとの場所。`src` は、speedrun.com。
 * - `id`：もとの場所での、走りの番号。
 * - `low`：もとの場所で、低凸の区分に入っているか。
 * - `mavuika`：もとの場所で、マーヴィカを使った走りとされているか。
 */
export const recordSourceSchema = z.strictObject({ site: z.literal('src'), id: srcRunIdSchema, low: z.boolean(), mavuika: z.boolean() });
export type RecordSource = z.infer<typeof recordSourceSchema>;

/** もとの記録のページ。 */
export const sourceUrl = ({ id }: Pick<RecordSource, 'site' | 'id'>): string => `https://www.speedrun.com/gi_EE/runs/${id}`;
