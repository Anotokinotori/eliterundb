import { Dialog } from '@base-ui/react/dialog';
import { createContext, type RefObject, useContext, useEffect, useMemo, useRef } from 'react';
import { cx } from './cx.ts';
import { falsePress } from './false-press.ts';
import { InOverlay } from './layers.tsx';
import { useWiderThan } from './media.ts';
import { closing, OverlayPopup, type OverlayProps, Scrim } from './overlay.tsx';
import styles from './overlay.module.css';

/** 後ろの一覧の、続けて選べる候補に付ける印（behind="swap" の入れ物が開いている間、押すのを通す）。 */
export const DRAWER_PICK = { 'data-drawer-pick': '' } as const;

export type DrawerProps = OverlayProps & {
  size?: 's' | 'm' | 'l';
  /**
   * 後ろの画面を押したとき。
   * - close：閉じる（既定）。
   * - swap（UI-DEC-0128）：候補（DRAWER_PICK）だけは、押すのを通す。ほかの所を押すと、その所の操作はせずに、閉じる。
   *   スマホの幅と、ほかの入れ物の中から開いたときは、close と同じ。
   * - stay：何もしない。入力の途中があるときに使う。
   */
  behind?: 'close' | 'swap' | 'stay';
};

/** 中に重ねた面が、下の入れ物について知ること。layeredRef には、面が開いているかを、面が書く。 */
const Under = createContext<{ open: boolean; size: 's' | 'm' | 'l'; layeredRef: RefObject<boolean> } | null>(null);

/** 右から出る入れ物（UI-DEC-0052・DK-0097）。 */
export function Drawer({ open, onClose, size = 'm', behind: asked = 'close', ...rest }: DrawerProps) {
  const wide = useWiderThan('md');
  const inside = useContext(InOverlay) > 0;
  const behind = asked === 'swap' && (!wide || inside) ? 'close' : asked;
  const swap = behind === 'swap';

  // 開いたまま、後ろの一覧から選べる形：入れ物の外を押すのを、画面の部品より先に受けて、候補だけを通す。
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    if (!open || !swap) return;
    const outside = (event: Event) => {
      const at = event.target instanceof Element ? event.target : null;
      // 画面の外に重ねた物（この入れ物・中から開いた吹き出し・知らせ）と、body に届いた click（overlay.tsx の closing）は、そのまま。
      return at !== null && at.closest('#root') !== null && at.closest('[data-drawer-pick]') === null;
    };
    const hold = (event: Event) => {
      if (!outside(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type === 'click' && !falsePress({ reason: 'outside-press', event })) close.current();
    };
    // window で受けて、document で受ける借りた部品にも渡さない。document で止めると、借りた部品が押した所に付けた聞き手だけが残り、次にそこを押したとき、もう無い面を閉じようとする。
    const types = ['pointerdown', 'mousedown', 'click'];
    for (const type of types) window.addEventListener(type, hold, true);
    return () => {
      for (const type of types) window.removeEventListener(type, hold, true);
    };
  }, [open, swap]);

  const layeredRef = useRef(false);
  const under = useMemo(() => ({ open, size, layeredRef }), [open, size]);
  return (
    <Dialog.Root open={open} onOpenChange={closing(onClose)} modal={!swap} disablePointerDismissal={behind !== 'close'}>
      <Dialog.Portal>
        <Scrim
          className={cx(swap && styles.soft)}
          // 面を重ねている間は、借りた部品が、後ろを押したことを、下の入れ物に知らせない。面があっても、後ろを押したときのことは同じにする。
          // 2度押しは、見なくてよい：面を開くボタンは、この入れ物の中にあるので、続けて押しても、この幕には当たらない。
          onClick={() => {
            if (layeredRef.current && behind === 'close') onClose();
          }}
        />
        <Under value={under}>
          <OverlayPopup {...rest} open={open} onClose={onClose} className={cx(styles.right, styles[size])} />
        </Under>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * 横から出る入れ物の中に、もう1枚重ねる面（UI-DEC-0129・DK-0097）。
 * Drawer の中身（children）の中に置く。Esc と、面の外（下の入れ物の見えている所）を押すと、この面だけが閉じる。
 * 開いているかは、Drawer の中身の部品か、URL が持つ（Drawer の外の部品が持つと、開き直したときに、面が出たままになる）。
 */
export function DrawerLayer({ open, onClose, ...rest }: OverlayProps) {
  const under = useContext(Under);
  if (!under) throw new Error('DrawerLayer は、Drawer の中に置きます。');
  // 下の入れ物が閉じるときは、一緒に消える。
  const shown = open && under.open;
  const { layeredRef } = under;
  useEffect(() => {
    if (!shown) return;
    layeredRef.current = true;
    return () => {
      layeredRef.current = false;
    };
  }, [shown, layeredRef]);
  return (
    <Dialog.Root
      open={shown}
      onOpenChange={closing(onClose)}
      // 焦点だけを、この面に留める。後ろの画面を押したときのことは、下の入れ物が決める。
      modal="trap-focus"
    >
      <Dialog.Portal>
        <Scrim className={cx(styles.veil, styles[under.size])} />
        <OverlayPopup {...rest} open={shown} onClose={onClose} className={cx(styles.layer, styles[under.size])} />
      </Dialog.Portal>
    </Dialog.Root>
  );
}
