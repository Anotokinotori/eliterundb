import { Tooltip } from '@base-ui/react/tooltip';
import type { ComponentPropsWithRef } from 'react';
import { cx } from './cx.ts';
import styles from './icon-button.module.css';
import type { Icon } from './icons.tsx';

export type IconButtonProps = Omit<ComponentPropsWithRef<'button'>, 'style' | 'children' | 'type' | 'aria-label' | 'title'> & {
  /** 何をするボタンか。読み上げの名前と、マウスを乗せたとき・キーボードで移ったときに出る札の、両方になる。 */
  label: string;
  icon: Icon;
  /** ring：丸い枠を付ける（まわりに並ぶ物が無く、押せることが分かりにくい所）。 */
  tone?: 'plain' | 'ring';
  /** 入れ物を閉じるボタン。札が出ている間の Esc を、札だけで止めずに、入れ物にも届ける（2回押さなくて済む）。 */
  closes?: boolean;
};

/** アイコンだけのボタン。脇の操作に使う。主の操作は、文のあるボタン（Button）にする（UI-DEC-0113）。 */
export function IconButton({ label, icon: Of, tone = 'plain', closes, className, ...rest }: IconButtonProps) {
  return (
    <Tooltip.Root
      onOpenChange={(_, details) => {
        if (closes && details.reason === 'escape-key') details.allowPropagation();
      }}
    >
      <Tooltip.Trigger
        delay={400}
        render={<button {...rest} type="button" aria-label={label} className={cx(styles.button, tone === 'ring' && styles.ring, className)} />}
      >
        <Of />
      </Tooltip.Trigger>
      <Tooltip.Portal>
        {/* 名前は、ボタンが持っている。札は、目で見るためだけのもの。 */}
        <Tooltip.Positioner sideOffset={6} className={styles.positioner}>
          <Tooltip.Popup className={styles.tip} aria-hidden="true">
            {label}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
