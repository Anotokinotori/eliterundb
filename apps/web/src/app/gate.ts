// 使おうとした、その場で言うこと（UI-DEC-0034・MOD-DEC-0014。DK-0165）：止めている・ログインが要る・PCのアプリが要る。
// 枠が、画面の中央の窓1つに出す（frame/gate.tsx）。続けて呼ぶと、同じ窓の中身が替わる。

import { pressed } from '../ui/false-press.ts';

export type Gate = {
  readonly why: 'stopped' | 'login' | 'app';
  /** 利用者に見せる、機能の名前（「記録の申請」）。後ろに「は」「には」が付く。 */
  readonly what: string;
  /** 画面ごと止めているとき：本人が閉じたら、前にいた所へ戻す。 */
  readonly back?: () => void;
};

let now: Gate | null = null;
/** 案内を出させた、リンクかボタン。押したのでなければ（裏の答えで出た）、そのとき焦点のあった物。 */
let from: HTMLElement | null = null;
/** 焦点のある、押せる物か欄（面や入れ物そのものは、入れない）。 */
const focused = () => document.activeElement?.closest<HTMLElement>('a, button, input, textarea, select') ?? null;
const watchers = new Set<() => void>();
function change(next: Gate | null) {
  if (now === null) from = pressed() ?? focused();
  now = next;
  for (const heard of watchers) heard();
}

export const gate = {
  subscribe: (heard: () => void) => {
    watchers.add(heard);
    return () => void watchers.delete(heard);
  },
  shown: () => now,
  /** 閉じたあと、焦点を戻す所。もう無いか、消えていく入れ物の中なら、null。 */
  from: () => (from?.isConnected && !from.closest('[data-closed]') ? from : null),
  /** 本人が閉じた。 */
  close: () => {
    const back = now?.back;
    change(null);
    back?.();
  },
  /** 言う訳が無くなったので、下げる。 */
  drop: () => change(null),
  /** 下の画面ごと替わったので、下げる。押した所へは、戻さない（まだ画面にあっても、これから消える）。 */
  forget: () => {
    change(null);
    from = null;
  },
};

/** 答えが「止めている」だったときに呼ぶ。 */
export const tellStopped = (what: string) => change({ why: 'stopped', what });
/** 画面1つが、まるごと、止めている機能のものだった（枠だけが呼ぶ）。返すもの：止めるのが終わったとき・離れたときに、下げる関数。 */
export const tellShut = (what: string, back: () => void) => {
  change({ why: 'stopped', what, back });
  return () => {
    if (now?.back === back) change(null);
  };
};
/** 答えが「ログインが切れている」だったときに呼ぶ。押す前から分かるときは、useNeedLogin（context.tsx）。 */
export const tellLogin = (what: string) => change({ why: 'login', what });
/** PCのアプリですることを、サイトで押したときに呼ぶ。 */
export const tellApp = (what: string) => change({ why: 'app', what });
