import styles from './overlay.module.css';

/** 入れ物の足の、操作の上で言う1行（押した結果・できなかった訳）。中身を、どこまで送っていても見える。foot の、はじめに置く。 */
export const Told = ({ role = 'alert', children }: { role?: 'alert' | 'status'; children: string | null }) => (
  <p role={role} className={styles.told}>
    {children}
  </p>
);
