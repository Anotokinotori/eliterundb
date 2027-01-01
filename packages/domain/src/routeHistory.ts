// 直しているあいだの、元に戻す・やり直す（DK-0208）。
//
// 1段は、点の列の中身が変わった1手。選びと継ぎ目だけの変わりは、段にせず、いまの姿を書き換える（戻すと、選びも、その手の前の姿になる）。
import { sameStops, type RouteWork } from './routeEdit.ts';

/** 戻せる段の数。越えたら、古い段から忘れる。 */
export const EDIT_STEPS = 200;

/**
 * 直しているあいだの、姿の並び。
 * - `past`：戻る先（古い順）。`future`：やり直す先（次にやり直すものが、終わり）。
 * - `mark`：さいごの手の印。同じ印の手が続いたら、1段にまとめる。
 */
export interface EditHistory {
  readonly past: readonly RouteWork[];
  readonly now: RouteWork;
  readonly future: readonly RouteWork[];
  readonly mark: string | null;
}

export function startHistory(work: RouteWork): EditHistory {
  return { past: [], now: plain(work), future: [], mark: null };
}

/** 答えに付いた、ほかの欄（`touched`）を、覚えに残さない。 */
const plain = ({ stops, chosen, seams, apart }: RouteWork): RouteWork => ({ stops, chosen, seams, apart });

/**
 * 直したあとの姿を、いまの姿にする。やり直す先は、捨てる。
 * `mark`：まとめる手の印（同じ点の＋を続けて押す・引っ張っている途中、など）。すぐ前の手と同じなら、段を足さない。
 * まとめた結果が、その段の前と同じ中身になったら、段ごと無くす。あいだに、選びを変えるか、戻すか、やり直せば、まとめない。
 * 中身の変わらない姿が、同じ印で来ても（引っ張っている途中の、同じ行き先の知らせ）、分けない。
 */
export function recordEdit(history: EditHistory, work: RouteWork, mark: string | null = null): EditHistory {
  const { past, now } = history;
  const next = plain(work);
  if (sameStops(now.stops, next.stops)) return { ...history, now: next, mark: mark === history.mark ? mark : null };
  if (mark === null || mark !== history.mark) return { past: [...past, now].slice(-EDIT_STEPS), now: next, future: [], mark };
  const before = past.at(-1);
  if (before !== undefined && sameStops(before.stops, next.stops)) return { past: past.slice(0, -1), now: next, future: [], mark: null };
  return { past, now: next, future: [], mark };
}

/** 1段、元に戻す。戻る先が無ければ、そのまま。 */
export function undoEdit(history: EditHistory): EditHistory {
  const before = history.past.at(-1);
  if (before === undefined) return history;
  return { past: history.past.slice(0, -1), now: before, future: [...history.future, history.now], mark: null };
}

/** 1段、やり直す。やり直す先が無ければ、そのまま。 */
export function redoEdit(history: EditHistory): EditHistory {
  const after = history.future.at(-1);
  if (after === undefined) return history;
  return { past: [...history.past, history.now], now: after, future: history.future.slice(0, -1), mark: null };
}
