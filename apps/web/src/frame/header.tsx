import { addressOf, type PageKey, PAGES } from '@eliterundb/domain';
import type { RefObject } from 'react';
import { Link } from '../navigation/link.tsx';
import { cx } from '../ui/cx.ts';
import { IconButton } from '../ui/icon-button.tsx';
import { AddIcon, MenuIcon } from '../ui/icons.tsx';
import { Tip } from '../ui/tip.tsx';
import { EntryIcon, type EntryName } from './entry-icon.tsx';
import styles from './frame.module.css';

/** 4つの入口（UI-DEC-0075・0082）。並びと名前は、総合メニューと同じ。 */
export const ENTRIES = [
  { page: 'routes', icon: 'route' },
  { page: 'wishes', icon: 'wish' },
  { page: 'bag', icon: 'bag' },
  { page: 'characters', icon: 'character' },
] as const satisfies readonly { page: PageKey; icon: EntryName }[];

const SUBMIT = '記録申請';

/** 選んでいる印：その画面なら page、その下の画面なら true。 */
export const currentOf = (page: PageKey, trail: readonly PageKey[]) => (trail.at(-1) === page ? 'page' : trail.includes(page) ? 'true' : undefined);

type HeaderProps = {
  head: RefObject<HTMLElement | null>;
  /** 上に留めて、出しているか。 */
  out: boolean;
  /** 起点から、いまの所まで。 */
  trail: readonly PageKey[];
  onMenu: () => void;
  menuOpen: boolean;
  menuButton: RefObject<HTMLButtonElement | null>;
};

/** サイトのヘッダー（UI-DEC-0075@r2・0076）。 */
export function Header({ head, out, trail, onMenu, menuOpen, menuButton }: HeaderProps) {
  return (
    <header ref={head} className={cx('on-ink', styles.head, out && styles.out)}>
      <div className={styles.bar}>
        <IconButton ref={menuButton} label="総合メニュー" icon={MenuIcon} onClick={onMenu} aria-haspopup="dialog" aria-expanded={menuOpen} className={styles.menu} />
        <Link to={addressOf('home')} className={styles.name} aria-label="EliteRunDB ホーム" aria-current={currentOf('home', trail.slice(-1))}>
          ELITERUNDB
        </Link>
        <nav aria-label="おもな入口" className={styles.entries}>
          <Tip label={SUBMIT}>
            <Link to={addressOf('submit')} className={styles.submit} aria-label={SUBMIT} aria-current={currentOf('submit', trail)}>
              <AddIcon size="s" />
              <span className={styles.wide}>{SUBMIT}</span>
            </Link>
          </Tip>
          {ENTRIES.map(({ page, icon }) => (
            <Tip key={page} label={PAGES[page].title}>
              <Link to={addressOf(page)} className={styles.entry} aria-label={PAGES[page].title} aria-current={currentOf(page, trail)}>
                <EntryIcon of={icon} />
              </Link>
            </Tip>
          ))}
        </nav>
      </div>
    </header>
  );
}
