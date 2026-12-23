// 重ねて開く入れ物の、共通の骨（DK-0097）。画面からは使わない（使うのは、Drawer・DrawerLayer・BottomSheet・Modal）。
import { Dialog } from '@base-ui/react/dialog';
import { createContext, memo, type ReactNode, type RefObject, type SyntheticEvent, useLayoutEffect, useRef } from 'react';
import { Button } from './button.tsx';
import { cx } from './cx.ts';
import { falsePress } from './false-press.ts';
import { IconButton } from './icon-button.tsx';
import { CloseIcon } from './icons.tsx';
import { isPress } from './keys.ts';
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
  /** 中身が、別の物に替わったことの印（候補の id・案内の番号など）。替わると、頭から見せる。中の部品にあった焦点は、入れ物に移す。 */
  contentKey?: string;
};

type PopupProps = OverlayProps & {
  className: string | undefined;
  /** 閉じるボタンの言葉（「スキップ」など）。省くと、× になる。 */
  closeWord?: string;
  /** 中身の全部を、読み上げの説明にする（短い知らせだけ）。 */
  describe?: boolean;
};

/** 閉じようとした知らせを、使う側に渡す（Dialog.Root の onOpenChange）。 */
export const closing = (onClose: () => void) => (next: boolean, details: Dialog.Root.ChangeEventDetails) => {
  if (next) return;
  if (falsePress(details)) details.cancel();
  else onClose();
};

/** 入れ物の中に、置かれているか。中から開く入れ物は、その入れ物の `children` か `foot` に書く（外に並べて書くと、分からない）。 */
export const InOverlay = createContext(false);

/** 枠（頭・中・足）と、焦点。Dialog.Portal の中に置く。 */
export function OverlayPopup({ className, ...props }: PopupProps) {
  const { open } = props;
  const popup = useRef<HTMLDivElement>(null);
  const inside = useRef(false);
  /** 消えていく途中に、続けて押されても、中の物に渡さない（2度押しで、することが2回走ったり、履歴を戻しすぎたりしないように）。 */
  const gone = (event: SyntheticEvent) => {
    if (open) return;
    event.preventDefault();
    event.stopPropagation();
  };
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
      onClickCapture={gone}
      onKeyDownCapture={(event) => {
        if (isPress(event)) gone(event); // 欄の Enter と、Picker の品は、click にならない
      }}
      className={cx(styles.popup, className)}
    >
      <Contents {...props} popup={popup} inside={inside} />
    </Dialog.Popup>
  );
}

type ContentsProps = Omit<PopupProps, 'className'> & { popup: RefObject<HTMLDivElement | null>; inside: RefObject<boolean> };

/** 頭・中・足。閉じてから消え終わるまでは、開いていたときのまま、替えない（使う側が、閉じるのと同時に、中身を渡さなくなるため）。 */
const Contents = memo(
  function Contents({ onClose, title, children, foot, closeWord, describe, contentKey, popup, inside }: ContentsProps) {
    // 中身が替わると、中の部品は作り直され、そこにあった焦点は、どこにも無くなる。入れ物に移して、続けてキーで使えるようにする。
    useLayoutEffect(() => {
      const box = popup.current;
      if (!box) return;
      box.scrollTo({ top: 0 });
      const lost = document.activeElement === null || document.activeElement === document.body;
      if (inside.current && lost) box.focus({ preventScroll: true });
    }, [contentKey, popup, inside]);
    // 題が折れると、頭が高くなる。中で上に留まる部品（Picker の探す欄）が、頭の下に隠れないように、高さを知らせる。
    const head = useRef<HTMLElement>(null);
    useLayoutEffect(() => {
      const el = head.current;
      if (!el) return;
      const watch = new ResizeObserver(() => popup.current?.style.setProperty('--stuck', `${el.offsetHeight}px`));
      watch.observe(el);
      return () => watch.disconnect();
    }, [popup]);
    return (
      <>
        <header ref={head} className={styles.head}>
          <Dialog.Title className={styles.title}>{title}</Dialog.Title>
          {closeWord ? (
            <Button tone="ghost" size="s" onClick={() => onClose()}>
              {closeWord}
            </Button>
          ) : (
            <IconButton label={WORDS.close} icon={CloseIcon} onClick={() => onClose()} closes />
          )}
        </header>
        <InOverlay value={true}>
          <div key={contentKey} className={styles.body}>
            {describe ? <Dialog.Description render={<div />}>{children}</Dialog.Description> : children}
          </div>
          {foot ? <footer className={styles.foot}>{foot}</footer> : null}
        </InOverlay>
      </>
    );
  },
  (_, next) => !next.open,
);

/**
 * 後ろの幕。
 * - ほかの入れ物の中から開いたときも出す（forceRender）。借りた部品は、既定では、いちばん下の1枚だけに出し、上の入れ物は、後ろを押しても閉じない。
 * - 押しても、中にあった焦点を動かさない。閉じない入れ物で、焦点が外れ、次の Tab が、下に隠れた入れ物へ入るのを防ぐ。
 */
export function Scrim({ className, onClick }: { className?: string | undefined; onClick?: () => void }) {
  return <Dialog.Backdrop forceRender className={cx(styles.backdrop, className)} onMouseDown={(event) => event.preventDefault()} onClick={onClick} />;
}

export type BehindProps = {
  /** 後ろの画面を押したとき。close：閉じる（既定）。stay：何もしない（入力の途中があるとき・答えてから進むとき）。 */
  behind?: 'close' | 'stay';
};

/** 画面の全部の上に、1枚だけ出る入れ物（下から・中央）。 */
export function PageOverlay({ behind = 'close', backdrop, ...popup }: PopupProps & BehindProps & { backdrop?: string }) {
  return (
    <Dialog.Root open={popup.open} onOpenChange={closing(popup.onClose)} disablePointerDismissal={behind === 'stay'}>
      <Dialog.Portal>
        <Scrim className={backdrop} />
        <OverlayPopup {...popup} />
      </Dialog.Portal>
    </Dialog.Root>
  );
}
