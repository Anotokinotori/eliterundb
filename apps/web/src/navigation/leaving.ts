// 書きかけを消す前の問い（DK-0151）と、答えたあとの焦点。問いを出すのは site.tsx、窓は unsaved.tsx。
import { nowhere, rest } from '../ui/hand-off.ts';

type Question = {
  /** 下から何枚目から上の中身が、消えるか（0 は、画面から）。 */
  level: number;
  /** 尋ねる前に、焦点のあった物か、押した物。 */
  from: HTMLElement | null;
  /** 消してよいと、答えた。 */
  go: () => void;
};
let question: Question | null = null;
/** 終わった問いの、あとの焦点。窓が閉じ終わったときに、窓が呼ぶ。 */
let after: () => void = () => {};
const watchers = new Set<() => void>();
function change(next: Question | null) {
  question = next;
  for (const heard of watchers) heard();
}

export const leaving = {
  subscribe: (heard: () => void) => {
    watchers.add(heard);
    return () => void watchers.delete(heard);
  },
  shown: () => question,
  ask: (next: Question) => change(next),
  settle: () => after(),
  answer: (go: boolean) => {
    const asked = question;
    if (!asked) return;
    after = go
      ? // 移った先か、閉じる入れ物が、焦点を置く。どちらも置かなかったときだけ。
        () => void requestAnimationFrame(() => nowhere() && !document.querySelector('[role="dialog"][data-closed]') && rest())
      : () => (asked.from?.isConnected && asked.from !== document.body && asked.from.checkVisibility() ? asked.from.focus({ preventScroll: true }) : rest());
    change(null);
    if (go) asked.go();
  },
};
