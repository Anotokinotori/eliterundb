import { type ReactNode, useId } from 'react';
import { Button } from '../../ui/button.tsx';
import { cx } from '../../ui/cx.ts';
import { OpenBelowIcon } from '../../ui/icons.tsx';
import styles from './sync.module.css';

type FoldProps = {
  title: string;
  /** 開かなくても分かること（件数など）。 */
  state?: string;
  /** 開く操作の言葉。null：開く物が、無い。 */
  label: string | null;
  open: boolean;
  setOpen: (open: boolean) => void;
  children: ReactNode;
};

/** 押すと、下に開く行。中身は、開いているあいだだけ作る。 */
export function Fold({ title, state, label, open, setOpen, children }: FoldProps) {
  const id = useId();
  return (
    <div>
      <div className={styles.row}>
        <p className={styles.text}>
          <span className={styles.name}>{title}</span> {state === undefined ? null : <span className={styles.what}>{state}</span>}
        </p>
        {label === null ? null : (
          <Button tone="ghost" size="s" aria-expanded={open} aria-controls={id} aria-label={state === undefined ? undefined : `${title}を${label}`} onClick={() => setOpen(!open)}>
            {label}
            <OpenBelowIcon size="s" className={cx(styles.arrow, open && styles.up)} />
          </Button>
        )}
      </div>
      <div id={id} hidden={!open || label === null} className={styles.inner}>
        {open && label !== null ? children : null}
      </div>
    </div>
  );
}
