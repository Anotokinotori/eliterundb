import type { ReactNode } from 'react';
import styles from './board.module.css';
import { cx } from './cx.ts';

/** 地図の上に置く、すりガラスの板（UI-DEC-0079@r3・0090。DK-0104）。置く場所と幅は、画面が className で決める。 */
export function Board({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <section aria-label={label} className={cx(styles.board, className)}>
      {children}
    </section>
  );
}
