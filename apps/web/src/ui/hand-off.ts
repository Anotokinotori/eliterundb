// 物が消えたあとの、焦点の置き場所。
import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react';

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

/** 閉じていく入れ物が、消え終わってから。 */
function gone(then: () => void, tries = 120) {
  requestAnimationFrame(() => {
    if (tries > 0 && document.querySelector('[role="dialog"][data-closed]')) gone(then, tries - 1);
    else then();
  });
}
/** 閉じていく入れ物が消え終わってから、焦点がどこにも無ければ、at（無ければ、rest と同じ所）に置く。消えるまでは、後ろの物が、焦点を受けないことがある。 */
export function restSoon(at: () => HTMLElement | null = () => null) {
  gone(() => {
    if (!nowhere()) return;
    at()?.focus({ preventScroll: true });
    if (nowhere()) rest();
  });
}

/**
 * いま焦点のある物が、このあと消えて、ほかの物も受け取らなければ、入れ物か、中身の面に置く。はじめから焦点が無ければ、何もしない。
 * 覆われただけの物は、残っている：何もしない（すぐ外れたときに、もとの所へ戻す枠より、先に置いてしまう）。
 * いつも、いちばん後：下の useHandOff（2こま後）にも、覆いが外れたあとの枠（消え終わった、そのこま）にも、先を譲る。
 */
export function restIfLost() {
  const at = document.activeElement;
  if (!nowhere()) gone(() => requestAnimationFrame(() => at?.isConnected || restSoon()));
}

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

/**
 * box の中で、焦点のあった物が消えて、ほかの物も受け取らなければ、at に置く。近くの操作には、渡さない：続けて押すと、それが動く。
 * 中の部品だけが作り直した分も、まとめて見つけるので、消える物ごとに付けなくてよい（動画の枠の中に居たときも）。
 */
export function useCatch(box: RefObject<HTMLElement | null>, at: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = box.current;
    if (root === null) return;
    let last: Element | null = null;
    const look = () => {
      const now = document.activeElement;
      if (root.contains(now)) last = now;
      if (last === null || last.isConnected) return;
      last = null;
      requestAnimationFrame(() => requestAnimationFrame(() => restSoon(() => at.current))); // 上の useHandOff（2こま後）に、先を譲る
    };
    root.addEventListener('focusin', look);
    const watch = new MutationObserver(look);
    watch.observe(root, { childList: true, subtree: true });
    return () => {
      root.removeEventListener('focusin', look);
      watch.disconnect();
    };
  }, [box, at]);
}

/** 開いている入れ物が残っているのに、焦点が、その後ろか、どこにも無いか。後ろかは、借りた部品が、読み上げから隠す印で見る（続けて選べる一覧の入れ物は、後ろを隠さない）。 */
function isStray(): boolean {
  const [box, at] = [last(OPEN), document.activeElement];
  return box !== undefined && !box.contains(at) && (nowhere() || at?.closest('[aria-hidden="true"]') !== null);
}

/**
 * 重ねて開いた物が、消えたあとの焦点。
 * - 開いたまま、持ち主ごと消えたとき（ほかのタブで、別の人が入ったなど）：残っている入れ物か、中身の面に置く。ほかの物（上の useHandOff など）が置くのは、2こま後。そのあとも、どこにも無ければ。
 * - 閉じてから消えたとき：借りた部品が、開いた所へ戻す。下の1枚が焦点を受け取る前に、上が開いていると、開いた所は、下の1枚の後ろになる：残っている入れ物に置く。
 *   どこにも無いときは、一緒に閉じた物（尋ねる窓と、その下の書きかけの入れ物など）が、これから、開いた所へ戻すかもしれない：消え終わるのを待つ。
 * @param open 開いているか。
 */
export function useRest(open: boolean) {
  const shown = useRef(open);
  useEffect(() => {
    shown.current = open;
  });
  useEffect(
    () => () => {
      if (shown.current) requestAnimationFrame(() => requestAnimationFrame(() => restSoon()));
      else queueMicrotask(() => isStray() && (nowhere() ? restSoon() : rest())); // 借りた部品が戻した、すぐあと
    },
    [],
  );
}
