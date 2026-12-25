import { cx } from './cx.ts';
import styles from './first-mark.module.css';

/**
 * まだ開いていない入口の印（UI-DEC-0008。DK-0162）。目で見るためだけのもの：読み上げの名前には、`WORDS.unopened` を足す。
 * 入口の角に重ねるので、付いても外れても、入口の位置と幅は変わらない（入口の側に `position: relative` が要る）。
 */
export function FirstMark({ className }: { className?: string | undefined }) {
  return <span aria-hidden="true" className={cx(styles.mark, className)} />;
}
