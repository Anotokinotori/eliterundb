import type { CSSProperties, ReactNode } from 'react';
import styles from './big-word.module.css';
import { cx } from './cx.ts';

export type BigWordProps = {
  /** 英字。目で見るだけのもので、読み上げない。U のある語は、丸みが残るように、少し多く見せる。 */
  word: string;
  /** 画面の名前（h1）。目には見せず、読み上げる。 */
  title: string;
  size?: 'm' | 'l';
  /**
   * 下の端（UI-DEC-0088・0140）。
   * - line：切れ目に、線を引く（既定）。
   * - covered：線を引かない。
   * - whole：切らずに、全部見せる。
   */
  edge?: 'line' | 'covered' | 'whole';
  /** 同じ英字の付いたボタンを押して、着いた（UI-DEC-0098。DK-0155）。はじめだけ濃く出て、いつもの薄さに落ち着く。 */
  answers?: boolean;
  /** 英字の上に重ねて、下の端にそろえる物（切替・絞り込みなど）。狭いときは、英字の下に並ぶ。 */
  children?: ReactNode;
  className?: string;
};

/** 大きな薄い英字の帯（UI-DEC-0072。DK-0109）。 */
export function BigWord({ word, title, size = 'm', edge = 'line', answers = false, children, className }: BigWordProps) {
  const round = word.includes('U') && styles.round;
  return (
    <div className={cx(styles.bar, styles[size], round, styles[edge], answers && styles.answers, className)} style={{ '--letters': word.length } as CSSProperties}>
      <h1 className="sr-only">{title}</h1>
      <div aria-hidden="true" className={styles.clip}>
        <span className={cx('voice-figure', styles.word)}>{word}</span>
      </div>
      {children ? <div className={styles.over}>{children}</div> : null}
    </div>
  );
}
