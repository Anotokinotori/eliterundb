import { type ComponentPropsWithRef, type KeyboardEvent, type ReactNode, type Ref, useId } from 'react';
import { cx } from './cx.ts';
import styles from './field.module.css';
import { AlertIcon, OpenBelowIcon } from './icons.tsx';
import { isComposing } from './keys.ts';

type FrameProps = {
  /** 欄の名前。見せないときも、読み上げのために、必ず書く。 */
  label: string;
  hideLabel?: boolean;
  /** 書き方の助け。要るときだけ。 */
  hint?: ReactNode;
  /** 誤りと、直し方。渡している間、欄は誤りの見た目になる。 */
  error?: ReactNode;
  size?: 'm' | 's';
  /** 欄の全体（名前・助け・誤りを含む）に付ける。 */
  className?: string;
};
type ControlProps = { id: string; className: string; 'aria-describedby': string | undefined; 'aria-invalid': true | undefined };

/** 名前・助け・誤りを、欄につなぐ。 */
function Frame({ label, hideLabel, hint, error, size, className, children }: FrameProps & { children: (control: ControlProps) => ReactNode }) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [hint ? hintId : '', error ? errorId : ''].filter(Boolean).join(' ');
  return (
    <div className={cx(styles.field, className)}>
      <label htmlFor={id} className={hideLabel ? 'sr-only' : styles.label}>
        {label}
      </label>
      {children({ id, className: cx(styles.control, size === 's' && styles.small), 'aria-describedby': describedBy || undefined, 'aria-invalid': error ? true : undefined })}
      {hint ? (
        <p id={hintId} className={styles.hint}>
          {hint}
        </p>
      ) : null}
      {/* 入れ物は、いつも置く。誤りが出たときに、読み上げが知らせる。 */}
      <div role="alert" className={error ? undefined : 'sr-only'}>
        {error ? (
          <p id={errorId} className={styles.error}>
            <AlertIcon size="s" />
            <span>{error}</span>
          </p>
        ) : null}
      </div>
    </div>
  );
}

type Handled = 'value' | 'defaultValue' | 'onChange' | 'size' | 'id' | 'className' | 'style' | 'children' | 'ref' | 'aria-describedby' | 'aria-invalid' | 'aria-label';
export type TextFieldProps = FrameProps &
  Omit<ComponentPropsWithRef<'input'>, Handled> & {
    value: string;
    onChange: (value: string) => void;
    /** 1行の欄で Enter を押したとき。日本語の変換を決める Enter では、呼ばない。 */
    onEnter?: () => void;
    /** 数行の欄にするときの、はじめの行の数。 */
    rows?: number;
    ref?: Ref<HTMLInputElement & HTMLTextAreaElement>;
  };

/** 文字を入れる欄。 */
export function TextField({ label, hideLabel, hint, error, size, className, value, onChange, onEnter, onKeyDown, rows, ref, ...rest }: TextFieldProps) {
  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    onKeyDown?.(event);
    if (onEnter && event.key === 'Enter' && !isComposing(event) && !event.defaultPrevented) {
      event.preventDefault();
      onEnter();
    }
  };
  return (
    <Frame label={label} hideLabel={hideLabel} hint={hint} error={error} size={size} className={className}>
      {(control) =>
        rows ? (
          <textarea ref={ref} rows={rows} value={value} onChange={(e) => onChange(e.target.value)} {...({ ...rest, onKeyDown } as ComponentPropsWithRef<'textarea'>)} {...control} />
        ) : (
          <input ref={ref} type="text" value={value} onChange={(e) => onChange(e.target.value)} onKeyDown={keyDown} {...rest} {...control} />
        )
      }
    </Frame>
  );
}

export type SelectOption<T extends string> = { value: T; label: string; disabled?: boolean };
export type SelectFieldProps<T extends string> = FrameProps & {
  value: T;
  onChange: (value: T) => void;
  options: readonly SelectOption<T>[];
  disabled?: boolean;
  name?: string;
  ref?: Ref<HTMLSelectElement>;
};

/**
 * 文だけの選択肢から、1つを選ぶ欄。開いた一覧は、ブラウザのもの（スマホでは、端末の選ぶ画面が出る）。
 * 見比べて選ぶときは Segmented（7つくらいまで）。絵のある選択肢（キャラ・武器）は、別の部品にする。
 */
export function SelectField<T extends string>({ label, hideLabel, hint, error, size, className, value, onChange, options, ...rest }: SelectFieldProps<T>) {
  return (
    <Frame label={label} hideLabel={hideLabel} hint={hint} error={error} size={size} className={className}>
      {(control) => (
        <div className={styles.pick}>
          <select
            value={value}
            onChange={(e) => {
              const picked = options.find((o) => o.value === e.target.value);
              if (picked) onChange(picked.value);
            }}
            {...rest}
            {...control}
          >
            {options.map((o) => (
              <option key={o.value} value={o.value} disabled={o.disabled}>
                {o.label}
              </option>
            ))}
          </select>
          <OpenBelowIcon size="s" />
        </div>
      )}
    </Frame>
  );
}
