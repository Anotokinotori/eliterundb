// 重ねて開く入れ物の、共通の骨（DK-0094）。画面からは使わない（使うのは、Drawer・DrawerLayer・BottomSheet・Modal）。
import { Dialog } from '@base-ui/react/dialog';
import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { Button } from './button.tsx';
import { cx } from './cx.ts';
import { IconButton } from './icon-button.tsx';
import { CloseIcon } from './icons.tsx';
import styles from './overlay.module.css';
import { WORDS } from './words.ts';

/** 4つの入れ物で同じもの。 */
export type OverlayProps = {
  /** 開いているか。戻る操作で閉じるときは、URL から決める（部品は、履歴に触らない）。 */
  open: boolean;
  /** 閉じようとしたとき（閉じるボタン・Esc・後ろを押した）。閉じるかは、使う側が決める。 */
  onClose: () => void;
  /** 見出し。読み上げの名前にもなる。 */
  title: string;
  children: ReactNode;
  /** 下の端に留まる操作。 */
  foot?: ReactNode;
};

type PopupProps = Omit<OverlayProps, 'open'> & {
  className: string | undefined;
  /** 閉じるボタンの言葉（「スキップ」など）。省くと、× になる。 */
  closeWord?: string;
  /** 中身の全部を、読み上げの説明にする（短い知らせだけ）。 */
  describe?: boolean;
  contentKey?: string;
};

/** 枠（頭・中・足）と、焦点。Dialog.Portal の中に置く。 */
export function OverlayPopup({ onClose, title, children, foot, className, closeWord, describe, contentKey }: PopupProps) {
  const popup = useRef<HTMLDivElement>(null);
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
    <Dialog.Popup
      ref={popup}
      initialFocus={popup}
      onFocus={() => {
        inside.current = true;
      }}
      onBlur={(event) => {
        inside.current = event.currentTarget.contains(event.relatedTarget);
      }}
      className={cx(styles.popup, className)}
    >
      <header className={styles.head}>
        <Dialog.Title className={styles.title}>{title}</Dialog.Title>
        {closeWord ? (
          <Button tone="ghost" size="s" onClick={onClose}>
            {closeWord}
          </Button>
        ) : (
          <IconButton label={WORDS.close} icon={CloseIcon} onClick={onClose} closes />
        )}
      </header>
      <div key={contentKey} className={styles.body}>
        {describe ? <Dialog.Description render={<div />}>{children}</Dialog.Description> : children}
      </div>
      {foot ? <footer className={styles.foot}>{foot}</footer> : null}
    </Dialog.Popup>
  );
}

export type BehindProps = {
  /** 後ろの画面を押したとき。close：閉じる（既定）。stay：何もしない（入力の途中があるとき・答えてから進むとき）。 */
  behind?: 'close' | 'stay';
};

/** 画面の全部の上に、1枚だけ出る入れ物（下から・中央）。 */
export function PageOverlay({ open, behind = 'close', backdrop, ...popup }: PopupProps & BehindProps & { open: boolean; backdrop?: string }) {
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) popup.onClose();
      }}
      disablePointerDismissal={behind === 'stay'}
    >
      <Dialog.Portal>
        <Dialog.Backdrop forceRender className={cx(styles.backdrop, backdrop)} />
        <OverlayPopup {...popup} />
      </Dialog.Portal>
    </Dialog.Root>
  );
}
