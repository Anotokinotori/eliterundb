// 機能ごとに数える（DK-0066。OPS-DEC-0025）。API の要求1つにつき、1点を、数える先（Workers Analytics Engine）に書く。
//
// - 書くのは、決めた名前と、数だけ。要求の中の値（アドレス・ヘッダー・本文・だれか）は、書かない。
// - 点の並び（足すときは、後ろに足す。前に書いた点と、読み方が、ずれない）：
//   - index1：機能の名前（道の無い要求は、`NO_ROUTE`）。
//   - blob1：結果（`USAGE_RESULTS`）。blob2：状態の番号（文字）。状態が 429 の点は、結果が `refused` なら、続けて送られる要求の
//     上限で断ったもの（DK-0096）、`failed` なら、共有のデータの、その日の枠が尽きたもの（DK-0068）。
//   - double1：待った時間（ミリ秒）。載せた先の時計は、入出力をまたがないと進まないので、計算だけの時間は、0 になる。
// - 数える先が無い・書くときに投げたときは、何もしない（数えることで、答えを落とさない）。
//   手元と、試験の実行環境の数える先は、書いても、何もしない、作り物。
// - Worker が答えた要求1つに、ちょうど1点。数える所は、道の入口（entry.ts）。入口を通らなかった要求（無い道・道に入る前に
//   落ちた）は、無い道の受け止め（api.ts）と、Worker の入口（index.ts）が、`NO_ROUTE` で数える。
//   載せた先が、途中で止めた要求（計算の時間・メモリの上限）は、数える所まで来ないので、点が無い。
import type { ApiFeature } from '@eliterundb/api-contract';

/** 数える先の、使う所だけ（Workers だけにある型を、API の型から辿れる所に、出さない。api.ts の注釈）。 */
export type UsageSink = { writeDataPoint(point: { indexes: string[]; blobs: string[]; doubles: number[] }): void };

export type UsageBindings = { USAGE?: UsageSink };

/** 道の無い要求を数える名前。機能の名前の形（英小文字の語を `-` でつなぐ）でないので、機能の名前と、重ならない。 */
export const NO_ROUTE = '_none';

/** 結果の種類。`halted`：止める切り替えで断った。`refused`：ほかの断り。`failed`：サーバーの側で、落ちた。 */
export const USAGE_RESULTS = ['ok', 'refused', 'halted', 'failed'] as const;
export type UsageResult = (typeof USAGE_RESULTS)[number];

/** 状態の番号から、結果を決める（入口が、自分で決めた結果を持たないとき）。 */
export function resultOf(status: number): UsageResult {
  if (status >= 500) return 'failed';
  return status >= 400 ? 'refused' : 'ok';
}

/** 1点を書く。 */
export function count(env: UsageBindings | undefined, feature: ApiFeature | typeof NO_ROUTE, result: UsageResult, status: number, waitedMs: number): void {
  try {
    env?.USAGE?.writeDataPoint({ indexes: [feature], blobs: [result, String(status)], doubles: [waitedMs] });
  } catch {
    // 数える先の不調で、答えを落とさない（縛りを読む所で、投げても）。
  }
}
