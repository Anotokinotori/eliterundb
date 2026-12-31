import type { ComponentPropsWithRef } from 'react';
import styles from './board.module.css';
import { cx } from './cx.ts';

/** 地図の上に置く、すりガラスの板（UI-DEC-0079@r3・0090。DK-0109）。置く場所と幅は、画面が className で決める。名前は `label` か、中の題を指す `aria-labelledby`。 */
export function Board({ label, className, ...rest }: { label?: string } & Omit<ComponentPropsWithRef<'section'>, 'aria-label'>) {
  return <section {...rest} aria-label={label} className={cx(styles.board, className)} />;
}
