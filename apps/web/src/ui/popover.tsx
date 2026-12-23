import { Popover as Base } from '@base-ui/react/popover';
import { type ReactElement, type ReactNode, type SyntheticEvent, useRef } from 'react';
import { cx } from './cx.ts';
import { falsePress } from './false-press.ts';
import { isPress } from './keys.ts';
import styles from './popover.module.css';

export type PopoverProps = {
  /** 押すと開く部品（Button か IconButton）。 */
  trigger: ReactElement;
  /** 何の吹き出しか。見せないときも、読み上げのために、必ず書く。 */
  title: string;
  hideTitle?: boolean;
  children: ReactNode;
  /** 幅を、中身の長さで決めずに、いっぱいに広げる（Picker を入れるとき）。 */
  wide?: boolean;
  side?: 'top' | 'bottom' | 'left' | 'right';
  align?: 'start' | 'center' | 'end';
  /** 開閉を、使う側で持つとき。 */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

/** 消えていく途中に、続けて押されても、中の物に渡さない（1つ選ぶと閉じる一覧で、2度押しの2回めが、別の物を選んだり、同じ物をもう1度知らせたりしないように）。 */
const gone = (event: SyntheticEvent) => {
  if (!event.currentTarget.hasAttribute('data-closed')) return;
  event.preventDefault();
  event.stopPropagation();
};

/** 押した所のそばに出る、小さな吹き出し。後ろの画面は、そのまま使える。外を押すか Esc で閉じる。 */
export function Popover({ trigger, title, hideTitle, children, wide, side = 'bottom', align = 'start', open, onOpenChange }: PopoverProps) {
  const popup = useRef<HTMLDivElement>(null);
  return (
    <Base.Root
      open={open}
      onOpenChange={(next, details) => {
        if (falsePress(details)) details.cancel();
        else onOpenChange?.(next);
      }}
    >
      <Base.Trigger render={trigger} />
      <Base.Portal>
        <Base.Positioner side={side} align={align} sideOffset={8} collisionPadding={12} className={styles.positioner}>
          <Base.Popup
            ref={popup}
            initialFocus={popup}
            onClickCapture={gone}
            onKeyDownCapture={(event) => {
              if (isPress(event)) gone(event);
            }}
            className={cx(styles.popup, wide && styles.wide)}
          >
            <div className={styles.body}>
              <Base.Title className={hideTitle ? 'sr-only' : styles.title}>{title}</Base.Title>
              {children}
            </div>
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}
