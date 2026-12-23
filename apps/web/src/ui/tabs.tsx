import { Tabs as Base } from '@base-ui/react/tabs';
import type { ReactNode } from 'react';
import { cx } from './cx.ts';
import styles from './tabs.module.css';

export type TabItem<T extends string> = { value: T; label: string };
export type TabsProps<T extends string> = {
  /** 何を分けたタブか。見せないが、読み上げのために、必ず書く。 */
  label: string;
  value: T;
  onChange: (value: T) => void;
  items: readonly TabItem<T>[];
  /** 選んでいるタブの中身だけを渡す。ほかのタブへ移ると、中身は作り直される（入力の途中は、画面が持つ）。 */
  children: ReactNode;
  /** 横いっぱいに広げる。 */
  wide?: boolean;
  /** 並びと中身の、全体に付ける。 */
  className?: string;
  /** 中身の側に付ける（並びとの間の余白など）。 */
  panelClassName?: string;
};

/**
 * 横に並ぶタブ。押すと、下の中身が丸ごと入れ替わるときに使う（DK-0098）。矢印のキーで移ると、その場で替わる。
 * 値を1つ選ぶだけ（中身は入れ替わらない）なら Segmented、画面を移るならリンク。
 */
export function Tabs<T extends string>({ label, value, onChange, items, children, wide, className, panelClassName }: TabsProps<T>) {
  return (
    <Base.Root className={className} value={value} onValueChange={(next: T) => onChange(next)}>
      <Base.List className={cx(styles.list, wide && styles.wide)} aria-label={label} activateOnFocus>
        {items.map((item) => (
          <Base.Tab key={item.value} value={item.value} className={styles.tab}>
            {item.label}
          </Base.Tab>
        ))}
        <span className={styles.rail} role="presentation">
          <Base.Indicator className={styles.mark} />
        </span>
      </Base.List>
      <Base.Panel key={value} value={value} className={cx(styles.panel, panelClassName)}>
        {children}
      </Base.Panel>
    </Base.Root>
  );
}
