import { Dialog } from '@base-ui/react/dialog';
import { type ReactNode, useEffect, useLayoutEffect, useRef } from 'react';
import { cx } from './cx.ts';
import styles from './drawer.module.css';
import { IconButton } from './icon-button.tsx';
import { CloseIcon } from './icons.tsx';
import { useWiderThan } from './media.ts';
import { WORDS } from './words.ts';

/** 後ろの一覧の、続けて選べる候補に付ける印（behind="swap" の入れ物が開いている間、押すのを通す）。 */
export const DRAWER_PICK = { 'data-drawer-pick': '' } as const;

export type DrawerProps = {
  open: boolean;
  /** 閉じようとしたとき（閉じるボタン・Esc・後ろを押した）。閉じるかは、使う側が決める。 */
  onClose: () => void;
  title: string;
  children: ReactNode;
  /** 下の端に留まる操作。 */
  foot?: ReactNode;
  size?: 's' | 'm' | 'l';
  /**
   * 後ろの画面を押したとき。
   * - close：閉じる（既定）。
   * - swap（UI-DEC-0128）：候補（DRAWER_PICK）だけは、押すのを通す。ほかの所を押すと、その所の操作はせずに、閉じる。
   *   スマホの幅では、後ろが見えないので close と同じ。
   * - stay：何もしない。入力の途中があるときに使う。
   */
  behind?: 'close' | 'swap' | 'stay';
  /** 中身が、別の物に替わったことの印（候補の id など）。替わると、頭から見せる。中の部品にあった焦点は、入れ物に移す。 */
  contentKey?: string;
};

/** 右から出る入れ物（UI-DEC-0052・DK-0088）。 */
export function Drawer({ open, onClose, title, children, foot, size = 'm', behind = 'close', contentKey }: DrawerProps) {
  const popup = useRef<HTMLDivElement>(null);
  const wide = useWiderThan('md');
  const swap = behind === 'swap' && wide;

  // 開いたまま、後ろの一覧から選べる形：入れ物の外を押すのを、画面の部品より先に受けて、候補だけを通す。
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    if (!open || !swap) return;
    const outside = (event: Event) => {
      const at = event.target instanceof Element ? event.target : null;
      // 画面の外に重ねた物（この入れ物・中から開いた吹き出し・知らせ）は、そのまま。
      return at !== null && at.closest('#root') !== null && at.closest('[data-drawer-pick]') === null;
    };
    const hold = (event: Event) => {
      if (!outside(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type === 'click') close.current();
    };
    const types = ['pointerdown', 'mousedown', 'click'];
    for (const type of types) document.addEventListener(type, hold, true);
    return () => {
      for (const type of types) document.removeEventListener(type, hold, true);
    };
  }, [open, swap]);

  // 中身が替わると、中の部品は作り直され、そこにあった焦点は、どこにも無くなる。入れ物に移して、続けてキーで使えるようにする。
  const inside = useRef(false);
  useLayoutEffect(() => {
    const box = popup.current;
    if (!box) return;
    box.scrollTo({ top: 0 });
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (inside.current && lost) box.focus({ preventScroll: true });
  }, [contentKey]);

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      modal={!swap}
      disablePointerDismissal={swap || behind === 'stay'}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className={cx(styles.backdrop, swap && styles.soft)} />
        <Dialog.Popup
          ref={popup}
          initialFocus={popup}
          onFocus={() => {
            inside.current = true;
          }}
          onBlur={(event) => {
            inside.current = event.currentTarget.contains(event.relatedTarget);
          }}
          className={cx(styles.popup, styles[size])}
        >
          <header className={styles.head}>
            <Dialog.Title className={styles.title}>{title}</Dialog.Title>
            <IconButton label={WORDS.close} icon={CloseIcon} onClick={onClose} />
          </header>
          <div key={contentKey} className={styles.body}>
            {children}
          </div>
          {foot ? <footer className={styles.foot}>{foot}</footer> : null}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
