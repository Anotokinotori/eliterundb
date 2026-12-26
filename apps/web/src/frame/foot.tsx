import { addressOf, type PageKey, PAGES } from '@eliterundb/domain';
import { Link } from '../navigation/link.tsx';
import styles from './frame.module.css';

/** 非公式であることと、権利の表示（DATA-DEC-0029）。画面の下と、総合メニューの下に出す（作業の場所は、画面の高さに収めるので、総合メニューだけ）。 */
export const RIGHTS = '原神の非公式ファンサイトです。ゲームの画像・地図の権利は ©COGNOSPHERE に帰属します。';

const LINKS: readonly { page: PageKey; label: string }[] = [
  ...(['terms', 'privacy', 'credits'] as const).map((page) => ({ page, label: PAGES[page].title })),
  { page: 'app', label: 'コード署名の方針' }, // SEC-DEC-0011
];

/** outside：入室していない人に見せるか（中の画面へのリンクを、出さない）。 */
export function Foot({ outside = false }: { outside?: boolean }) {
  return (
    <footer className={styles.foot}>
      <p>
        <b>ELITERUNDB</b>
        {RIGHTS}
      </p>
      <nav aria-label="このサイトについて" className={styles.about}>
        {LINKS.filter(({ page }) => !outside || PAGES[page].open).map(({ page, label }) => (
          <Link key={page} to={addressOf(page as 'terms')}>
            {label}
          </Link>
        ))}
      </nav>
    </footer>
  );
}
