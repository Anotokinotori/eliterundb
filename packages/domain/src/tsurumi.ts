// 鶴観の配置の書き方（DK-0045。TIME-DEC-0003・0022、UI-DEC-0053@r2、ECO-DEC-0004）。
//
// - 鶴観の精鋭は、10 の地点（A〜J）に分かれ、地点ごとに、3 通りの配置（A・B・C）のどれかになっている。
// - 配置は、10 文字で書く。1 文字目が地点 A、10 文字目が地点 J。書き方は、この 1 通りだけ。
// - 走者が使う、その日の呼び方（「B」「C」など）は、別のもの（実走の `tsurumi.cycle`）。呼び方から、配置を決めない。
// - 地点の場所・拡大図・ロードの操作が動かす地点・手順の計算は、ここに無い。鶴観の計画の作業が持つ。
import { z } from 'zod';

/** 地点。もとの道具と同じ呼び方。 */
export const TSURUMI_SPOTS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'] as const;
export type TsurumiSpot = (typeof TSURUMI_SPOTS)[number];

/** 地点ごとの、配置の種類。 */
export const TSURUMI_PATTERNS = ['A', 'B', 'C'] as const;
export type TsurumiPattern = (typeof TSURUMI_PATTERNS)[number];

/** 鶴観の配置。地点 A〜J の順に、配置の種類を並べた 10 文字。 */
export const tsurumiLayoutSchema = z
  .string()
  .regex(/^[ABC]{10}$/)
  .brand<'TsurumiLayout'>();
export type TsurumiLayout = z.infer<typeof tsurumiLayoutSchema>;

/** 配置の、その地点の種類。 */
export function tsurumiPatternAt(layout: TsurumiLayout, spot: TsurumiSpot): TsurumiPattern {
  return layout.charAt(TSURUMI_SPOTS.indexOf(spot)) as TsurumiPattern;
}

/** 地点ごとの種類から、配置を作る。 */
export function tsurumiLayoutOf(patterns: Readonly<Record<TsurumiSpot, TsurumiPattern>>): TsurumiLayout {
  return TSURUMI_SPOTS.map((spot) => patterns[spot]).join('') as TsurumiLayout;
}
