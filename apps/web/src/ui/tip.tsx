import { Tooltip } from '@base-ui/react/tooltip';
import { type PointerEvent, type ReactElement, useRef } from 'react';
import { flushSync } from 'react-dom';
import styles from './icon-button.module.css';

type TipProps = {
  label: string;
  /** 入れ物を閉じるボタン。札が出ている間の Esc を、札だけで止めずに、入れ物にも届ける（2回押さなくて済む）。 */
  closes?: boolean | undefined;
  /** 札を付ける、ボタンかリンク。読み上げの名前（aria-label）は、こちらが持つ。 */
  children: ReactElement<Record<string, unknown>>;
};

/** 押せる物。ブラウザの部品でない物（一覧の品・地図）は、読み上げの役で分かる。 */
const PRESSABLE = 'a, button, input, select, textarea, label, [role="option"], [role="button"], [role="application"]';

/** 絵だけの物の、名前の札。マウスを乗せたとき・キーボードで移ったときに出る。目で見るためだけのもの。 */
export function Tip({ label, closes, children }: TipProps) {
  const tip = useRef<Tooltip.Root.Actions>(null);
  /**
   * 札に隠れた、押せる物の上に来たら、どく（どかないと、押しても、札が受けてしまう）。ほかの所では、マウスを乗せているあいだ、出したまま（WCAG 2.2 の 1.4.13）。
   * 指は、動かずに押す。マウスを置いたままの所に、キーで札が出ただけでは、どかない（キーで使う人が、名前を読めない）。
   */
  const giveWay = ({ currentTarget, clientX, clientY }: PointerEvent) => {
    const under = document.elementsFromPoint(clientX, clientY).find((el) => !el.contains(currentTarget) && !currentTarget.contains(el));
    if (under?.closest(PRESSABLE)) flushSync(() => tip.current?.close()); // 動かしてすぐ押しても、下の物に届くように
  };
  return (
    <Tooltip.Root
      actionsRef={tip}
      onOpenChange={(_, details) => {
        if (closes && details.reason === 'escape-key') details.allowPropagation();
      }}
    >
      <Tooltip.Trigger delay={400} render={children} />
      <Tooltip.Portal>
        <Tooltip.Positioner sideOffset={6} className={styles.positioner}>
          <Tooltip.Popup onPointerMove={giveWay} onPointerDown={giveWay} className={styles.tip} aria-hidden="true">
            {label}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
