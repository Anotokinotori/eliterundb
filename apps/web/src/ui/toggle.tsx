import type { ReactNode } from 'react';
import { cx } from './cx.ts';
import styles from './toggle.module.css';

type OnOffProps = {
  label: ReactNode;
  hint?: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  className?: string;
};

export type CheckboxProps = OnOffProps & {
  /** 一覧の行の頭など、隣の文で分かる所では、名前を見せない（読み上げのためには、必ず書く）。 */
  hideLabel?: boolean;
};

/** 選ぶ・選ばない。まとめて送る項目や、一覧から何件かを選ぶとき。その場で効く入り切りは、Switch。 */
export function Checkbox({ label, hideLabel, hint, checked, onChange, disabled, className }: CheckboxProps) {
  return (
    <label className={cx(styles.row, hideLabel && styles.alone, className)}>
      <input type="checkbox" className={styles.check} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className={hideLabel ? 'sr-only' : styles.text}>
        {label}
        {hint ? <span className={styles.hint}>{hint}</span> : null}
      </span>
    </label>
  );
}

/** 押した時に、その場で効く入り切り。 */
export function Switch({ label, hint, checked, onChange, disabled, className }: OnOffProps) {
  return (
    <label className={cx(styles.row, styles.switchRow, className)}>
      <span className={styles.text}>
        {label}
        {hint ? <span className={styles.hint}>{hint}</span> : null}
      </span>
      <input type="checkbox" role="switch" className={styles.switch} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}
