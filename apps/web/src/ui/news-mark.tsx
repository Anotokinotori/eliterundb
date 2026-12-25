import { cx } from './cx.ts';
import styles from './news-mark.module.css';

/** 本人への、まだ見ていない知らせがある印（DK-0167）。目で見るためだけのもの：読み上げの名前には、`WORDS.news` を足す。入口の側に `position: relative` が要る。 */
export function NewsMark({ className }: { className?: string | undefined }) {
  return <span aria-hidden="true" data-news="" className={cx(styles.mark, className)} />;
}
