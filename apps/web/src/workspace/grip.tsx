// 狭い画面の、下の板（DK-0200）：たたむ・半分・いっぱい。ボタンでも、つまみを引っ張っても、同じ。
import { type PointerEvent, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useHandOff } from '../ui/hand-off.ts';
import { IconButton } from '../ui/icon-button.tsx';
import { OpenBelowIcon, RaiseIcon } from '../ui/icons.tsx';
import { motionOf } from '../ui/motion.ts';
import styles from './workspace.module.css';

/** low：題と、下の操作だけ。half：半分。full：いっぱい（地図は、下に隠れる）。 */
export type Open = 'low' | 'half' | 'full';
const STEPS: readonly Open[] = ['low', 'half', 'full'];
const NAMES: Readonly<Record<Open, string>> = { low: 'たたんだ形', half: '半分', full: 'いっぱい' };
/** `by` 段だけ、広げる（負なら、たたむ）。 */
export const stepped = (open: Open, by: number): Open => STEPS[Math.min(Math.max(STEPS.indexOf(open) + by, 0), STEPS.length - 1)] as Open;
/** つまみを、下へ `down` px 動かして離したときの段。`room`：板の置ける高さ。 */
export function dropped(open: Open, down: number, room: number): Open {
  const far = Math.abs(down);
  return far < 32 ? open : stepped(open, -Math.sign(down) * (far > room * 0.55 ? 2 : 1));
}

/** 板の段と、替わるときの動き。高さは、その場で替え（地図は、置き終わった所で数える）、見た目だけを、前の所から動かす。3つめ：引っ張っているあいだ、下へずらす（null：ずらさない）。 */
export function useSlide(panel: HTMLElement | null): [Open, (open: Open) => void, (down: number | null) => void] {
  const [open, setOpen] = useState<Open>('half');
  /** 替わる前の、上の端。 */
  const from = useRef<number | null>(null);
  const [turn, setTurn] = useState(0);
  const change = useCallback(
    (next: Open) => {
      from.current = panel?.getBoundingClientRect().top ?? null;
      setOpen(next);
      setTurn((n) => n + 1); // 同じ段へ戻すときも、動かす
    },
    [panel],
  );
  useLayoutEffect(() => {
    if (from.current === null || !panel) return;
    for (const one of panel.getAnimations()) one.cancel();
    panel.style.removeProperty('translate');
    const by = from.current - panel.getBoundingClientRect().top;
    from.current = null;
    const { ease, move } = motionOf(panel);
    if (Math.abs(by) > 1) panel.animate({ translate: [`0 ${by}px`, '0 0'] }, { duration: move * 1000, easing: ease });
  }, [panel, open, turn]);
  const slide = useCallback(
    (down: number | null) => {
      if (down === null) panel?.style.removeProperty('translate');
      else panel?.style.setProperty('translate', `0 ${down}px`);
    },
    [panel],
  );
  return [open, change, slide];
}

type GripProps = { open: Open; onOpen: (open: Open) => void; onSlide: (down: number | null) => void };
export function Grip({ open, onOpen, onSlide }: GripProps) {
  const self = useRef<HTMLDivElement>(null);
  const start = useRef<{ readonly id: number; readonly y: number } | null>(null);
  const roomOf = (el: HTMLElement) => el.closest<HTMLElement>('[data-open]')?.clientHeight ?? 0;
  const down = ({ clientY }: PointerEvent) => clientY - (start.current?.y ?? clientY);
  const drop = (event: PointerEvent<HTMLElement>, isDropped: boolean) => {
    if (start.current?.id !== event.pointerId) return;
    const by = down(event);
    start.current = null;
    if (by === 0) onSlide(null);
    else onOpen(isDropped ? dropped(open, by, roomOf(event.currentTarget)) : open);
  };
  // 向きを変えて、左の板になると、つまみごと消える：引っ張っている途中でも、ずらしたままにしない。ここにあった焦点は、板の、近くの物へ。
  useLayoutEffect(() => () => onSlide(null), [onSlide]);
  useHandOff(self, 'main');
  return (
    <div
      ref={self}
      role="group"
      aria-label={`板の広さ：${NAMES[open]}`}
      className={styles.grip}
      // 文の選択や、絵の持ち出しを、始めない（始まると、引っ張りが、途中で取り上げられる）。
      onMouseDown={(event) => {
        if (!(event.target as Element).closest('button')) event.preventDefault();
      }}
      onPointerDown={(event) => {
        const other = start.current !== null && start.current.id !== event.pointerId; // 2本めの指は、受けない
        if (other || event.button !== 0 || (event.target as Element).closest('button')) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = { id: event.pointerId, y: event.clientY };
      }}
      onPointerMove={(event) => {
        if (start.current?.id !== event.pointerId) return;
        // いっぱいより上へは、引っ張れない。
        onSlide(Math.max(open === 'full' ? 0 : -roomOf(event.currentTarget), down(event)));
      }}
      onPointerUp={(event) => drop(event, true)}
      onPointerCancel={(event) => drop(event, false)}
      // 離した知らせが来ないまま、つかみだけが外れることもある。
      onLostPointerCapture={(event) => drop(event, false)}
    >
      <IconButton label="板をたたむ" icon={OpenBelowIcon} aria-disabled={open === 'low'} onClick={() => onOpen(stepped(open, -1))} />
      <span aria-hidden="true" className={styles.bar} />
      <IconButton label="板を広げる" icon={RaiseIcon} aria-disabled={open === 'full'} onClick={() => onOpen(stepped(open, 1))} />
    </div>
  );
}
