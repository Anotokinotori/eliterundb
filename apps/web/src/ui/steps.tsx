import { useEffect, useRef } from 'react';
import { Button } from './button.tsx';
import { cx } from './cx.ts';
import { BackIcon, CheckIcon } from './icons.tsx';
import { NameBreaks } from './name-breaks.tsx';
import { announce } from './notice-list.ts';
import styles from './steps.module.css';
import { WORDS } from './words.ts';

export type StepsProps = {
  /** 何の手順か。読み上げの名前になる。 */
  label: string;
  /** 段階の名前。3つまで。 */
  steps: readonly [string, string] | readonly [string, string, string];
  /** いまの段階（0 から）。 */
  at: number;
  /** 前の段階に戻る。1つめの段階では、出ない。 */
  onBack?: () => void;
  className?: string;
};

/** 手順の進み具合（UI-DEC-0043。DK-0108）。 */
export function Steps({ label, steps, at, onBack, className }: StepsProps) {
  const here = useRef<HTMLLIElement>(null);
  const was = useRef(at);
  const name = steps[at];
  // 段階が替わると、押したボタン（次へ・戻る）は、中身ごと消えることが多い。焦点が無くなっていたら、いまの段階に移す。残っていれば、読み上げにだけ伝える。
  useEffect(() => {
    if (was.current === at) return;
    was.current = at;
    const tell = () => {
      if (document.activeElement?.contains(here.current)) here.current?.focus();
      else if (name) announce(name);
    };
    // 借りた入れ物の部品が、入れ物へ焦点を移したあとに見る。
    const wait = requestAnimationFrame(() => requestAnimationFrame(tell));
    return () => cancelAnimationFrame(wait);
  }, [at, name]);
  const before = steps[at - 1];
  return (
    <div className={cx(styles.steps, className)}>
      <div className={cx(styles.row, onBack && styles.backs)}>
        {onBack && before ? (
          <Button tone="ghost" size="s" aria-label={before + WORDS.back} onClick={onBack} className={styles.back}>
            <BackIcon size="s" />
            <span className={styles.name}>
              <NameBreaks>{before}</NameBreaks>
            </span>
          </Button>
        ) : null}
        <ol aria-label={label} className={styles.list}>
          {steps.map((step, i) => (
            <li key={step} ref={i === at ? here : undefined} tabIndex={i === at ? -1 : undefined} aria-current={i === at ? 'step' : undefined} className={cx(styles.step, i < at && styles.done, i === at && styles.now)}>
              <span className="voice-figure">0{i + 1}</span>
              <span className={styles.dot}>{i < at ? <CheckIcon size="s" /> : null}</span>
              <span className={styles.name}>
                <NameBreaks>{step}</NameBreaks>
                {i < at ? <span className="sr-only">{WORDS.passed}</span> : null}
              </span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
