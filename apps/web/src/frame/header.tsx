import { addressOf, type PageKey, PAGES } from '@eliterundb/domain';
import type { RefObject } from 'react';
import { useFirsts, useNews } from '../app/context.tsx';
import { Link } from '../navigation/link.tsx';
import { cx } from '../ui/cx.ts';
import { FirstMark } from '../ui/first-mark.tsx';
import { IconButton } from '../ui/icon-button.tsx';
import { AddIcon, MenuIcon } from '../ui/icons.tsx';
import { Tip } from '../ui/tip.tsx';
import { WORDS } from '../ui/words.ts';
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
const MENU_FIRST = '（まだ開いていない入口があります）';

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
  /** 総合メニューの中にしか無い、まだ開いていない入口があるか。 */
  menuFirst: boolean;
  menuButton: RefObject<HTMLButtonElement | null>;
  /** 入室していない人に見せるか：サイトの名前（入口へ戻る）だけにする。 */
  outside: boolean;
};

/** サイトのヘッダー（UI-DEC-0075@r2・0076）。 */
export function Header({ head, out, trail, onMenu, menuOpen, menuFirst, menuButton, outside }: HeaderProps) {
  const { fresh } = useFirsts();
  const news = useNews();
  if (outside) {
    return (
      <header ref={head} className={cx('on-ink', styles.head, out && styles.out)}>
        <div className={styles.bar}>
          <Link to={addressOf('enter')} className={cx(styles.name, styles.alone)} aria-label="EliteRunDB の入口">
            ELITERUNDB
          </Link>
        </div>
      </header>
    );
  }
  const named = (page: PageKey, label: string) => `${label}${fresh.has(page) ? WORDS.unopened : ''}`;
  return (
    <header ref={head} className={cx('on-ink', styles.head, out && styles.out)}>
      <div className={styles.bar}>
        <IconButton ref={menuButton} label="総合メニュー" first={menuFirst ? MENU_FIRST : ''} news={news.fresh} icon={MenuIcon} onClick={onMenu} aria-haspopup="dialog" aria-expanded={menuOpen} className={styles.menu} />
        <Link to={addressOf('home')} className={styles.name} aria-label="EliteRunDB ホーム" aria-current={currentOf('home', trail.slice(-1))}>
          ELITERUNDB
        </Link>
        <nav aria-label="おもな入口" className={styles.entries}>
          <Tip label={SUBMIT}>
            <Link to={addressOf('submit')} className={styles.submit} aria-label={named('submit', SUBMIT)} aria-current={currentOf('submit', trail)}>
              <AddIcon size="s" />
              <span className={styles.wide}>{SUBMIT}</span>
              {fresh.has('submit') ? <FirstMark className={styles.onRound} /> : null}
            </Link>
          </Tip>
          {ENTRIES.map(({ page, icon }) => (
            <Tip key={page} label={PAGES[page].title}>
              <Link to={addressOf(page)} className={styles.entry} aria-label={named(page, PAGES[page].title)} aria-current={currentOf(page, trail)}>
                <EntryIcon of={icon} />
                {fresh.has(page) ? <FirstMark className={styles.onIcon} /> : null}
              </Link>
            </Tip>
          ))}
        </nav>
      </div>
    </header>
  );
}
