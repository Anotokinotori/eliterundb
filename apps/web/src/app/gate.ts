// 使おうとした、その場で言うこと（UI-DEC-0034・MOD-DEC-0014。DK-0163）：止めている・ログインが要る・PCのアプリが要る。
// 枠が、画面の中央の窓1つに出す（frame/gate.tsx）。続けて呼ぶと、同じ窓の中身が替わる。

import { pressed } from '../ui/false-press.ts';

export type Gate = {
  readonly why: 'stopped' | 'login' | 'app';
  /** 利用者に見せる、機能の名前（「記録の申請」）。後ろに「は」「には」が付く。 */
  readonly what: string;
};

let now: Gate | null = null;
/** 案内を出させた、リンクかボタン。 */
let from: HTMLElement | null = null;
const watchers = new Set<() => void>();
function change(next: Gate | null) {
  if (now === null) from = pressed();
  now = next;
  for (const heard of watchers) heard();
}

export const gate = {
  subscribe: (heard: () => void) => {
    watchers.add(heard);
    return () => void watchers.delete(heard);
  },
  shown: () => now,
  /** 閉じたあと、焦点を戻す所（null：借りた部品に任せる）。 */
  from: () => (from?.isConnected ? from : null),
  close: () => change(null),
};

/** 答えが「止めている」だったときに呼ぶ。 */
export const tellStopped = (what: string) => change({ why: 'stopped', what });
/** 答えが「ログインが切れている」だったときに呼ぶ。押す前から分かるときは、useNeedLogin（context.tsx）。 */
export const tellLogin = (what: string) => change({ why: 'login', what });
/** PCのアプリですることを、サイトで押したときに呼ぶ。 */
export const tellApp = (what: string) => change({ why: 'app', what });
