import type { ReactNode } from 'react';
import { cx } from './cx.ts';
import styles from './empty.module.css';

/** まだ何も無い所（UI-DEC-0040。DK-0103）。中身が入る所の大きさは、className で渡す。 */
export function Empty({ children, action, className }: { children?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cx(styles.vacant, styles.empty, className)}>
      {children ? <p>{children}</p> : null}
      {action}
    </div>
  );
}

/** 中身が入る枠。1つずつの形（札・行・絵）を、className で渡して、並べる。読み上げない。 */
export function EmptySlot({ className }: { className?: string }) {
  return <div aria-hidden="true" className={cx(styles.vacant, className)} />;
}
