import { type CSSProperties, type ReactNode, useId } from 'react';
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

export type SegmentedOption<T extends string> = { value: T; label: ReactNode; disabled?: boolean };
export type SegmentedProps<T extends string> = {
  /** 何を選ぶ切替か。見せないときも、読み上げのために、必ず書く。 */
  label: string;
  hideLabel?: boolean;
  value: T;
  onChange: (value: T) => void;
  options: readonly SegmentedOption<T>[];
  /** quiet：灰色の溝に白い面。strong：インクの面（1つの画面に1つまで。UI-DEC-0112）。 */
  tone?: 'quiet' | 'strong';
  /** 横いっぱいに広げる。 */
  wide?: boolean;
  className?: string;
};

/** 2〜4つから、見比べて1つを選ぶ切替。中身は、ブラウザの、1つを選ぶ input（矢印のキーで選び直せる）。 */
export function Segmented<T extends string>({ label, hideLabel, value, onChange, options, tone = 'quiet', wide, className }: SegmentedProps<T>) {
  const name = useId();
  const at = options.findIndex((o) => o.value === value);
  return (
    <fieldset className={cx(styles.group, className)}>
      <legend className={hideLabel ? 'sr-only' : styles.groupLabel}>{label}</legend>
      <div className={cx(styles.track, styles[tone], wide && styles.wide)} style={{ '--count': options.length, '--at': Math.max(at, 0) } as CSSProperties}>
        {at >= 0 ? <span className={styles.mark} aria-hidden="true" /> : null}
        {options.map((o) => (
          <label key={o.value} className={styles.option}>
            <input type="radio" name={name} value={o.value} checked={o.value === value} disabled={o.disabled} onChange={() => onChange(o.value)} />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
