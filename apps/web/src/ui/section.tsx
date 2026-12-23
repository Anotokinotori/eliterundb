import { type ReactNode, useId } from 'react';
import { cx } from './cx.ts';
import styles from './section.module.css';

export type SectionProps = {
  title: ReactNode;
  /** 見出しの横の、補助の文。 */
  note?: ReactNode;
  /** 右の端に置く物（切替・ボタン・リンク）。 */
  side?: ReactNode;
  /** 見出しの段。3：節の中の節・重ねて開く入れ物の中。 */
  level?: 2 | 3;
  /** 頭の下に、濃い線を引く。中身が、線で区切った並び（設定・よくある質問など）のとき。 */
  lined?: boolean;
  children: ReactNode;
  className?: string;
};

/** 節（DK-0109）。頭（見出し・補助・脇の物）と、中身。 */
export function Section({ title, note, side, level = 2, lined = false, children, className }: SectionProps) {
  const id = useId();
  const Heading = level === 2 ? 'h2' : 'h3';
  return (
    <section aria-labelledby={id} className={cx(styles.section, lined && styles.lined, className)}>
      <div className={styles.head}>
        <Heading id={id} className={cx(styles.title, level === 3 && styles.sub)}>
          {title}
        </Heading>
        {note ? <p className={styles.note}>{note}</p> : null}
        {side ? <div className={styles.side}>{side}</div> : null}
      </div>
      {children}
    </section>
  );
}
