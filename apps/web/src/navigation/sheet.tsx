// 重ねて開く入れ物（DK-0143）を、開く側と、中身が使う口。入れ物そのもの（枠・幕・閉じ方）は、frame/sheets.tsx が、表から出す。
import { changeSheets, type Sheet, SHEETS, type SheetTo } from '@eliterundb/domain';
import { createContext, type ReactNode, useContext, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { withoutHash } from './fresh.ts';
import { SheetLevel, useHere, useSite } from './here.ts';

/**
 * いまの画面の上に、入れ物を開く住所を作る：`<Link to={over({ name, id })}>`。押すと開き、別のタブでも、同じ形で開く。
 * 入れ物の中で使うと、その上に重ねる（2つまで。3つめは、上の1つと入れ替わる）。
 * 開いたまま、同じ段の別の物へ行くリンクを押すと、中身だけが替わる（後ろの一覧から続けて選ばせるなら、表の behind を swap にして、候補に DRAWER_PICK を付ける）。
 */
export function useOver(): (sheet: SheetTo) => string {
  const { href, sheets } = useHere();
  const level = useContext(SheetLevel);
  return (sheet) => changeSheets(withoutHash(href), [...sheets.slice(0, Math.min(level, 1)), sheet]);
}

export type SheetShown = {
  readonly sheet: Sheet;
  readonly level: number;
  /** 足（操作の並び）を置く所。 */
  readonly foot: { readonly at: HTMLElement | null; readonly claim: () => () => void };
};
export const SheetContext = createContext<SheetShown | null>(null);
function useShown() {
  const shown = useContext(SheetContext);
  if (!shown) throw new Error('入れ物の中身の口は、重ねて開いた入れ物の中で使います。');
  return shown;
}

/** 入れ物の中身が使う：指した物・中の切り替え・閉じ方。見出しは useName()、足は <SheetFoot>。 */
export function useSheet() {
  const { sheet, level } = useShown();
  const { href, sheets } = useHere();
  const site = useSite();
  return {
    /** 指すのが、自分の物か（この端末にだけある）。 */
    own: SHEETS[sheet.name]?.of === 'own',
    id: sheet.id,
    step: sheet.step,
    /** 中の切り替えの住所（null は、ふだんの面）。押すと、履歴を足さずに置き換える。 */
    stepTo: (step: string | null) => changeSheets(withoutHash(href), sheets.map((one, i) => (i === level - 1 ? { ...one, step } : one))),
    /** 閉じる。✕ と同じ。 */
    close: () => site.close(level),
  };
}

/** 入れ物の下の端に留まる操作。中身の、どこに書いてもよい。 */
export function SheetFoot({ children }: { children: ReactNode }) {
  const { at, claim } = useShown().foot;
  useLayoutEffect(claim, [claim]);
  return at ? createPortal(children, at) : null;
}
