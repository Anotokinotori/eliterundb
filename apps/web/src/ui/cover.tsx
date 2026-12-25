import { Dialog } from '@base-ui/react/dialog';
import { type ReactNode, useContext, useRef } from 'react';
import styles from './cover.module.css';
import { InOverlay, useLayer } from './layers.tsx';

type CoverProps = {
  open: boolean;
  /** 読み上げの名前。 */
  title: string;
  /** この上に出す窓（枠の、いつも1つの置き場所にある物）。開いているあいだは、この中に置く。 */
  windows: ReactNode;
  children: ReactNode;
};
const stay = () => {};

/**
 * 画面の全部を覆う1枚（DK-0166）。下の画面・重ねた入れ物・書きかけの字・送った位置を、そのまま残して、見えなくする。
 * 本人が閉じる物ではない：Esc では閉じず、戻る操作は、住所のほうに効く。枠だけが使う。
 * 外れたあとの焦点は、枠が置く（借りた部品は、中身の面や入れ物の面にあった焦点を、その中の、はじめの押せる物へ移す）。
 */
export function Cover({ open, title, windows, children }: CoverProps) {
  const popup = useRef<HTMLDivElement>(null);
  const deep = useContext(InOverlay);
  useLayer(open, stay, true);
  return (
    <>
      <Dialog.Root open={open} disablePointerDismissal>
        <Dialog.Portal className={styles.stack}>
          <Dialog.Popup ref={popup} initialFocus={popup} finalFocus={false} aria-label={title} data-cover="" className={styles.cover}>
            <InOverlay value={deep + 1}>
              {children}
              {open ? windows : null}
            </InOverlay>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
      {open ? null : windows}
    </>
  );
}
