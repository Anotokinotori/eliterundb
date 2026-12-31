import { type RefObject, useLayoutEffect } from 'react';

const PRESSABLE = ':is(a[href], button, input, select, textarea):not(:disabled)';

/**
 * 消える物の中に焦点があったとき、近くの物に渡す（渡さないと、焦点が、どこにも無くなる）。
 * 押してすぐ消えても、通信のあとで遅れて消えても、同じに働く。
 * @param within 渡す相手を探す範囲。相手が無ければ、この範囲の物そのものに渡す（tabIndex={-1} を付けておく）。
 */
export function useHandOff(self: RefObject<HTMLElement | null>, within: string) {
  useLayoutEffect(() => {
    const leaving = self.current;
    // 消える直前（まだ画面にあるうち）に、焦点と、まわりの物を見る。
    return () => {
      if (!leaving?.contains(document.activeElement)) return;
      const place = leaving.closest<HTMLElement>(within);
      const all = [...(place?.querySelectorAll<HTMLElement>(PRESSABLE) ?? [])];
      const after = all.filter((el) => leaving.compareDocumentPosition(el) === Node.DOCUMENT_POSITION_FOLLOWING);
      const before = all.filter((el) => leaving.compareDocumentPosition(el) === Node.DOCUMENT_POSITION_PRECEDING).reverse();
      const move = () => {
        // どこにも焦点が無いか、範囲を含む入れ物そのものにあるときだけ（ほかの物が取っていれば、奪わない）。
        // 隠れた物は、まだ焦点を持っていることがある（Chromium は、少しあとで外す）。無いのと同じにみる。
        const at = document.activeElement;
        if (at && at.getClientRects().length > 0 && !at.contains(place)) return;
        // 近くの物も、一緒に消えたか、押せなくなっているかもしれない。見えていない物は、焦点を受けない。
        for (const el of [...after, ...before, place]) {
          el?.focus({ preventScroll: true });
          if (el && document.activeElement === el) return;
        }
      };
      // 中の物が焦点ごと消えると、借りた入れ物の部品が、次のコマに、入れ物そのものへ焦点を移す。そのあとに移す。
      requestAnimationFrame(() => requestAnimationFrame(move));
    };
  }, [self, within]);
}
