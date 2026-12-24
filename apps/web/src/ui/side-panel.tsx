import { Dialog } from '@base-ui/react/dialog';
import { type ReactNode, useContext, useRef } from 'react';
import { cx } from './cx.ts';
import { IconButton } from './icon-button.tsx';
import { CloseIcon } from './icons.tsx';
import { InOverlay, TopSlot, useLayer } from './layers.tsx';
import { closing, Scrim } from './overlay.tsx';
import styles from './side-panel.module.css';
import { WORDS } from './words.ts';

export type SidePanelProps = {
  open: boolean;
  onClose: () => void;
  /** 読み上げの名前。 */
  title: string;
  children: ReactNode;
  /** 下の端に、いつも見える物。 */
  foot?: ReactNode;
  /**
   * 閉じたあとに、焦点を置く、押せる物（開いたボタンなど）。閉じるときに聞く。WebKit は、押したボタンに焦点を移さないので、いつも名指しする。
   * false：もう別の所に置いてあるので、動かさない。押せない物を返すと、その中の、はじめの押せる物に移ってしまう。
   */
  focusAfter: () => HTMLElement | null | false;
};

/**
 * 左から出る、黒い面（総合メニュー。UI-DEC-0076・DK-0140）。閉じるボタンは、開くボタンと同じ場所（左の上）に出る。
 * 右から出る入れ物（Drawer）とは別の物：中身は、行き先の一覧だけで、見出しも、足の操作も無い。
 */
export function SidePanel({ open, onClose, title, children, foot, focusAfter }: SidePanelProps) {
  const popup = useRef<HTMLDivElement>(null);
  const deep = useContext(InOverlay);
  const layer = useLayer(open, onClose, false);
  return (
    <Dialog.Root open={open} onOpenChange={closing(onClose)}>
      <Dialog.Portal>
        <Scrim />
        <Dialog.Popup ref={popup} initialFocus={popup} finalFocus={() => focusAfter() ?? true} className={cx('on-ink', styles.panel)}>
          <Dialog.Title className="sr-only">{title}</Dialog.Title>
          <div className={styles.head}>
            <IconButton label={WORDS.close} icon={CloseIcon} onClick={() => onClose()} closes className={styles.close} />
          </div>
          <InOverlay value={deep + 1}>
            <div className={styles.body}>{children}</div>
            {foot ? <div className={styles.foot}>{foot}</div> : null}
            <TopSlot layer={layer} />
          </InOverlay>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
