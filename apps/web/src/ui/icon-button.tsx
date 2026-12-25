import type { ComponentPropsWithRef } from 'react';
import { cx } from './cx.ts';
import styles from './icon-button.module.css';
import { FirstMark } from './first-mark.tsx';
import type { Icon } from './icons.tsx';
import { Tip } from './tip.tsx';

export type IconButtonProps = Omit<ComponentPropsWithRef<'button'>, 'style' | 'children' | 'type' | 'aria-label' | 'title'> & {
  /** 何をするボタンか。読み上げの名前と、マウスを乗せたとき・キーボードで移ったときに出る札の、両方になる。 */
  label: string;
  icon: Icon;
  /** ring：丸い枠を付ける（まわりに並ぶ物が無く、押せることが分かりにくい所）。 */
  tone?: 'plain' | 'ring';
  /** 入れ物を閉じるボタン。札が出ている間の Esc を、入れ物にも届ける。 */
  closes?: boolean;
  /** この先に、まだ開いていない物があるときの言葉。角に印が付き、読み上げの名前の、後ろに付く。 */
  first?: string | undefined;
};

/** アイコンだけのボタン。脇の操作に使う。主の操作は、文のあるボタン（Button）にする（UI-DEC-0113）。 */
export function IconButton({ label, icon: Of, tone = 'plain', closes, first = '', className, ...rest }: IconButtonProps) {
  return (
    <Tip label={label} closes={closes}>
      <button {...rest} type="button" aria-label={`${label}${first}`} className={cx(styles.button, tone === 'ring' && styles.ring, className)}>
        <Of />
        {first ? <FirstMark /> : null}
      </button>
    </Tip>
  );
}
