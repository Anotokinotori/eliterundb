// 書きかけを消す前の問い（DK-0151）と、閉じたあとの焦点の置き場所。問いを出すのは site.tsx、窓は unsaved.tsx。

/** 焦点が、どこにも無いか。 */
export function nowhere(): boolean {
  const at = document.activeElement;
  return at === null || at === document.body;
}
const OPEN = '[role="dialog"]:not([data-closed])';
const last = (boxes: string) => [...document.querySelectorAll<HTMLElement>(boxes)].at(-1);
/** 画面の全部を覆う1枚を除いて、いちばん上の、開いている入れ物。 */
export const topBox = () => last(`${OPEN}:not([data-cover])`);
/** 焦点を、いちばん上の開いている入れ物か、無ければ、中身の面に置く。 */
export function rest() {
  (last(OPEN) ?? document.querySelector('main'))?.focus({ preventScroll: true });
}

/** 閉じていく入れ物が消え終わってから、焦点がどこにも無ければ、at（無ければ、rest と同じ所）に置く。消えるまでは、後ろの物が、焦点を受けないことがある。 */
export function restSoon(at: () => HTMLElement | null = () => null, tries = 120) {
  requestAnimationFrame(() => {
    if (tries > 0 && document.querySelector('[role="dialog"][data-closed]')) restSoon(at, tries - 1);
    else if (nowhere()) {
      at()?.focus({ preventScroll: true });
      if (nowhere()) rest();
    }
  });
}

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
