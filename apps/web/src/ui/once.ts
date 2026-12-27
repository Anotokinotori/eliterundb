import { isComposing } from './keys.ts';

/**
 * 押したままの Enter・Esc は、1度の押しとみる（DK-0108）。ブラウザは、押しているあいだ、押したことを、くり返し伝える。押すと消えて、焦点が
 * ほかの物へ移る所（並びの行・札・知らせ・重ねた入れ物）では、移った先まで、次々に押したことになる。どの部品よりも先に、ここで止める。
 */
export function once(event: KeyboardEvent) {
  if (!event.repeat || isComposing(event) || (event.key !== 'Enter' && event.key !== 'Escape')) return;
  if (event.key === 'Enter' && (event.target as Partial<Element> | null)?.tagName === 'TEXTAREA') return; // 数行の欄では、行を足し続ける
  event.preventDefault();
  event.stopImmediatePropagation();
}
