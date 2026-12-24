// 領域の頭：自分の狩り（MY HUNT）と、管理者。
import { addressOf, type PageKey, PAGES } from '@eliterundb/domain';
import type { ReactNode } from 'react';
import { Link } from '../navigation/link.tsx';
import { BigWord } from '../ui/big-word.tsx';
import { currentOf } from './header.tsx';
import styles from './frame.module.css';

/** 自分の狩りの4つ（UI-DEC-0108@r3・0030@r4）。カレンダーは、ホームの下（UI-DEC-0038@r5）。 */
const HUNT: readonly { page: PageKey; label: string }[] = [
  { page: 'hunt', label: 'ホーム' },
  { page: 'huntHistory', label: PAGES.huntHistory.title },
  { page: 'huntRoutes', label: PAGES.huntRoutes.title },
  { page: 'huntCompare', label: PAGES.huntCompare.title },
];

/** 自分の狩りの頭。4つの切り替えの見た目は、次の単位（BS02 の2つめ）で作る。いまは、置き場と、行けること。 */
export function HuntHead({ title, trail, covered }: { title: string; trail: readonly PageKey[]; covered: boolean }) {
  const inOthers = HUNT.some(({ page }) => page !== 'hunt' && trail.includes(page));
  return (
    <BigWord word="MY HUNT" title={title} edge={covered ? 'covered' : 'line'} className={styles.region}>
      <nav aria-label="自分の狩り" className={styles.tabs}>
        {HUNT.map(({ page, label }) => (
          <Link key={page} to={addressOf(page as 'hunt')} className={styles.tab} aria-current={page === 'hunt' && inOthers ? undefined : currentOf(page, trail)}>
            {label}
          </Link>
        ))}
      </nav>
    </BigWord>
  );
}

const ADMIN: readonly PageKey[] = ['adminQueue', 'adminReports', 'adminRecords', 'adminOps'];

/** 管理者の画面の頭。一般の枠は使わない。中身と、入れるかの確かめは、管理者の画面の作業。 */
export function AdminHead({ trail }: { trail: readonly PageKey[] }): ReactNode {
  return (
    <header className={`on-ink ${styles.admin}`}>
      <Link to={addressOf('home')} className={styles.name} aria-label="EliteRunDB ホーム">
        ELITERUNDB
      </Link>
      <nav aria-label="管理者の画面" className={styles.tabs}>
        {ADMIN.map((page) => (
          <Link key={page} to={addressOf(page as 'adminQueue')} className={styles.tab} aria-current={currentOf(page, trail)}>
            {PAGES[page].title}
          </Link>
        ))}
      </nav>
    </header>
  );
}
