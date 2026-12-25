// 領域の頭：自分の狩り（MY HUNT）と、管理者。
import { addressOf, type PageKey, PAGES } from '@eliterundb/domain';
import type { CSSProperties, ReactNode } from 'react';
import { Link } from '../navigation/link.tsx';
import { BigWord } from '../ui/big-word.tsx';
import { cx } from '../ui/cx.ts';
import { CompareIcon, HistoryIcon, HuntHomeIcon, type Icon, OwnRouteIcon } from '../ui/icons.tsx';
import { First } from './first.tsx';
import { currentOf } from './header.tsx';
import hunt from './areas.module.css';
import styles from './frame.module.css';

/** 自分の狩りの4つ（UI-DEC-0108@r3・0030@r4）。カレンダーは、ホームの下（UI-DEC-0038@r5）。 */
const HUNT: readonly { page: PageKey; label: string; Icon: Icon }[] = [
  { page: 'hunt', label: 'ホーム', Icon: HuntHomeIcon },
  { page: 'huntHistory', label: PAGES.huntHistory.title, Icon: HistoryIcon },
  { page: 'huntRoutes', label: PAGES.huntRoutes.title, Icon: OwnRouteIcon },
  { page: 'huntCompare', label: PAGES.huntCompare.title, Icon: CompareIcon },
];

type HuntHeadProps = {
  title: string;
  /** 起点から、いまの所まで。 */
  trail: readonly PageKey[];
  /** すぐ下の中身（地図など）が、英字の切れ目を隠すか。 */
  covered: boolean;
  /** 「MY HUNT」のボタンを押して、着いたか。 */
  answers: boolean;
};

/** 自分の狩りの頭（UI-DEC-0080@r2。DK-0157）。4つの画面のあいだでは、この1つが残り、選んだ印だけが動く。 */
export function HuntHead({ title, trail, covered, answers }: HuntHeadProps) {
  // カレンダーなど、4つに無い画面は、ホームの下（UI-DEC-0038@r5）。
  const at = Math.max(
    0,
    HUNT.findIndex(({ page }) => page !== 'hunt' && trail.includes(page)),
  );
  return (
    <BigWord word="MY HUNT" title={title} edge={covered ? 'covered' : 'line'} answers={answers} className={cx(styles.lane, hunt.region)}>
      <nav aria-label="自分の狩り" className={hunt.ways} style={{ '--at': at, '--col': at % 2, '--row': Math.floor(at / 2) } as CSSProperties}>
        {HUNT.map(({ page, label, Icon }, i) => (
          <Link key={page} to={addressOf(page as 'hunt')} className={hunt.way} aria-current={i === at ? currentOf(page, trail) : undefined}>
            <Icon size="s" />
            <span className={hunt.name}>
              {label}
              <First of={page} className={hunt.first} />
            </span>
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
