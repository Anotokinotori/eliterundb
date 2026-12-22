import type { ComponentPropsWithRef, MouseEvent, ReactNode } from 'react';
import styles from './chip.module.css';
import { cx } from './cx.ts';
import { CheckIcon, CloseIcon, OpenBelowIcon } from './icons.tsx';
import { WORDS } from './words.ts';

/** 押せる札の並び。何の札かを、読み上げに伝える。 */
export function ChipGroup({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div role="group" aria-label={label} tabIndex={-1} className={cx(styles.group, className)}>
      {children}
    </div>
  );
}

type Rest = Omit<ComponentPropsWithRef<'button'>, 'type' | 'style' | 'children' | 'onChange' | 'aria-pressed'>;

export type ChipProps = Omit<Rest, 'onClick'> & { children: ReactNode; checked: boolean; onChange: (checked: boolean) => void };

/** 押すと、絞り込みなどが入り切りする札。いくつでも選べる。必ず1つを選ぶなら Segmented、まとめて送る項目なら Checkbox。 */
export function Chip({ children, checked, onChange, className, ...rest }: ChipProps) {
  return (
    <button {...rest} type="button" aria-pressed={checked} className={cx(styles.chip, className)} onClick={() => onChange(!checked)}>
      {checked ? <CheckIcon size="s" /> : null}
      <span>{children}</span>
    </button>
  );
}

/** 効いている絞り込みの札。押すと外れる。ChipGroup の中に置く（外れた札にあった焦点を、隣の札か、並びに移す）。 */
export function RemoveChip({ children, onRemove, className, ...rest }: Omit<Rest, 'onClick'> & { children: ReactNode; onRemove: () => void }) {
  const press = (event: MouseEvent<HTMLButtonElement>) => {
    const chip = event.currentTarget;
    const group = chip.closest<HTMLElement>('[role=group]');
    const all = [...(group?.querySelectorAll<HTMLElement>('button:enabled') ?? [])];
    const at = all.indexOf(chip);
    const next = all[at + 1] ?? all[at - 1] ?? group;
    onRemove();
    requestAnimationFrame(() => {
      if (!chip.isConnected && document.activeElement === document.body) next?.focus();
    });
  };
  return (
    <button {...rest} type="button" className={cx(styles.chip, styles.more, className)} onClick={press}>
      <span>
        {children}
        <span className="sr-only">{WORDS.remove}</span>
      </span>
      <CloseIcon size="s" />
    </button>
  );
}

/** 効いている絞り込みの札。押すと、選び直す入れ物が開く。Popover の trigger にも渡せる。 */
export function OpenChip({ children, className, ...rest }: Rest & { children: ReactNode }) {
  return (
    <button aria-haspopup="dialog" {...rest} type="button" className={cx(styles.chip, styles.more, className)}>
      <span>{children}</span>
      <OpenBelowIcon size="s" />
    </button>
  );
}

export type TagProps = {
  children: ReactNode;
  /** fix：黒い面。直してほしいときだけ（UI-DEC-0112）。none：点線。値が無いときだけ（「未確認」など）。 */
  tone?: 'plain' | 'fix' | 'none';
  className?: string;
};

/** 読むだけの札。押せる札（丸い）と、形で見分ける。 */
export function Tag({ children, tone = 'plain', className }: TagProps) {
  return (
    <span className={cx(styles.tag, tone !== 'plain' && styles[tone], className)}>
      <span>{children}</span>
    </span>
  );
}
