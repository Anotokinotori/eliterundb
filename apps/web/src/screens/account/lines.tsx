import styles from './leave.module.css';
import type { Lines } from './leave-says.ts';

/** 確かめる窓の中身：見出しと、中身。writing：済むと、直している途中の名前も消えるか。 */
export function LineList({ lines, writing = false }: { lines: Lines; writing?: boolean }) {
  return (
    <>
      <dl className={styles.lines}>
        {lines.map(([title, says]) => (
          <div key={title}>
            <dt>{title}</dt>
            <dd>{says}</dd>
          </div>
        ))}
      </dl>
      {writing ? <p className={styles.blocked}>入力の途中の名前は、消えます。</p> : null}
    </>
  );
}
