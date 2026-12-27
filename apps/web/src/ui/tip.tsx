import { Tooltip } from '@base-ui/react/tooltip';
import type { ReactElement } from 'react';
import styles from './icon-button.module.css';

type TipProps = {
  label: string;
  /** 入れ物を閉じるボタン。札が出ている間の Esc を、札だけで止めずに、入れ物にも届ける（2回押さなくて済む）。 */
  closes?: boolean | undefined;
  /** 札を付ける、ボタンかリンク。読み上げの名前（aria-label）は、こちらが持つ。 */
  children: ReactElement<Record<string, unknown>>;
};

/** 絵だけの物の、名前の札。マウスを乗せたとき・キーボードで移ったときに出る。目で見るためだけのもの。 */
export function Tip({ label, closes, children }: TipProps) {
  return (
    <Tooltip.Root
      onOpenChange={(_, details) => {
        if (closes && details.reason === 'escape-key') details.allowPropagation();
      }}
    >
      <Tooltip.Trigger delay={400} render={children} />
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={6} className={styles.positioner}>
          <Tooltip.Popup className={styles.tip} aria-hidden="true">
            {label}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
