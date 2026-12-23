import { type ReactNode, useEffect, useRef } from 'react';
import { cx } from './cx.ts';
import { useHandOff } from './hand-off.ts';
import { IconButton } from './icon-button.tsx';
import { AlertIcon, CheckIcon, CloseIcon } from './icons.tsx';
import { announce } from './notice-list.ts';
import styles from './notice.module.css';
import { WORDS } from './words.ts';

export type CalloutProps = {
  /** info：印の欄が無い。done：✓。fix：印の欄が黒い（UI-DEC-0112）。 */
  tone?: 'info' | 'done' | 'fix';
  title?: string;
  children?: ReactNode;
  /** できること（ボタンか、buttonClass を付けたリンク）。 */
  action?: ReactNode;
  /** 渡すと、閉じるボタンが出る。 */
  onClose?: () => void;
  /** 開いたあとで出てきたときに、読み上げに伝える文。はじめから画面にあるものには、渡さない。 */
  say?: string;
  className?: string;
};

/** 画面の中に残る知らせ（DK-0102）。 */
export function Callout({ tone = 'info', title, children, action, onClose, say, className }: CalloutProps) {
  const self = useRef<HTMLDivElement>(null);
  useHandOff(self, '[role=dialog], main, body');
  useEffect(() => {
    if (say) announce(say);
  }, [say]);
  return (
    <div ref={self} className={cx(styles.plate, tone === 'fix' && styles.strong, className)}>
      {tone === 'info' ? null : <span className={styles.mark}>{tone === 'fix' ? <AlertIcon /> : <CheckIcon />}</span>}
      <div className={styles.main}>
        <div className={styles.text}>
          {title ? <p>{title}</p> : null}
          {children ? <div className={styles.more}>{children}</div> : null}
        </div>
        {action || onClose ? (
          <div className={styles.acts}>
            {action}
            {onClose ? <IconButton label={WORDS.close} icon={CloseIcon} onClick={onClose} /> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
