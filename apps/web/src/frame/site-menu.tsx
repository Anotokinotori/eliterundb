import { addressOf, type PageKey, PAGES } from '@eliterundb/domain';
import { type ReactNode, useState } from 'react';
import { useEntrance, useFirsts, useMade, useNews, useSession, useSignIn } from '../app/context.tsx';
import type { FirstKey } from '../app/firsts.ts';
import { useSite } from '../navigation/here.ts';
import { Link } from '../navigation/link.tsx';
import { Button } from '../ui/button.tsx';
import { pressed } from '../ui/false-press.ts';
import { AdminIcon, AppIcon, GuideIcon, HuntIcon, RecordsIcon, SettingsIcon, SignOutIcon, TsurumiIcon } from '../ui/icons.tsx';
import { NewsMark } from '../ui/news-mark.tsx';
import { SidePanel, type SidePanelProps } from '../ui/side-panel.tsx';
import { WORDS } from '../ui/words.ts';
import { EntryIcon } from './entry-icon.tsx';
import { First } from './first.tsx';
import { RIGHTS } from './foot.tsx';
import { currentOf, ENTRIES } from './header.tsx';
import { useSignOut } from './sign-out.ts';
import styles from './site-menu.module.css';

type To = { page: PageKey; label?: string };

/** 主な行き先（UI-DEC-0076・0121）。ヘッダーの4つを、同じ並びで含む。 */
const TILES: readonly (To & { icon: ReactNode })[] = [
  { page: 'home', icon: <RecordsIcon size="l" /> },
  { page: 'hunt', icon: <HuntIcon size="l" /> },
  ...ENTRIES.map(({ page, icon }) => ({ page, icon: <EntryIcon of={icon} /> })),
  { page: 'tsurumi', label: '鶴観調整', icon: <TsurumiIcon size="l" /> },
  { page: 'guide', icon: <GuideIcon size="l" /> },
];

/** 区切り線の下：主な行き先ではない物（UI-DEC-0121）。住所のある画面だけ。画面を足した作業が、ここにも足す。 */
const MORE: readonly To[] = [
  { page: 'huntHistory' },
  { page: 'huntCompare' },
  { page: 'huntCalendar' },
  { page: 'huntRoutes' },
  { page: 'submit', label: '記録を申請' },
  { page: 'wishPlan' },
  { page: 'ai' },
];

/** 主な入口のうち、ヘッダーに無く、このメニューを開かないと見えない物。どれかに印があるあいだは、メニューのボタンにも付ける。 */
const HERE_ONLY: readonly FirstKey[] = ['login', 'app', ...TILES.map(({ page }) => page).filter((page) => !ENTRIES.some((entry) => entry.page === page))];
export function useMenuFirst(): boolean {
  const { fresh } = useFirsts();
  return HERE_ONLY.some((key) => fresh.has(key));
}

const nameIn = ({ page, label }: To) => label ?? PAGES[page].alone ?? PAGES[page].title;
/** 番号の要らない画面の住所。 */
const hrefOf = (page: PageKey) => addressOf(page as 'home');

type SiteMenuProps = { open: boolean; onClose: () => void; trail: readonly PageKey[]; focusAfter: SidePanelProps['focusAfter'] };

/** 総合メニュー。行き先を押すと、すぐ閉じる。 */
export function SiteMenu({ open, onClose, trail, focusAfter }: SiteMenuProps) {
  const { session } = useSession();
  const { entrance } = useEntrance();
  const site = useSite();
  const made = useMade();
  const { leaving, out } = useSignOut(onClose);
  // 関所があるあいだは、ログアウトすると、使っていた画面が、入口に替わる。書きかけがあれば、尋ねてから。
  const askOut = () => (entrance.mode === 'open' ? out() : void site.away(out, pressed));
  return (
    <SidePanel open={open} onClose={onClose} title="総合メニュー" foot={RIGHTS} focusAfter={focusAfter}>
      <Account open={open} onClose={onClose} trail={trail} />
      <nav aria-label="主な行き先" className={styles.tiles}>
        {TILES.map((tile) => (
          <Link key={tile.page} to={hrefOf(tile.page)} went={onClose} className={styles.tile} aria-current={tile.page === 'home' ? currentOf('home', trail.slice(-1)) : currentOf(tile.page, trail)}>
            {tile.icon}
            <span>{nameIn(tile)}</span>
            <First of={tile.page} />
          </Link>
        ))}
      </nav>
      <nav aria-label="そのほか" className={styles.more}>
        {MORE.map((item) => (
          <Link key={item.page} to={hrefOf(item.page)} went={onClose} className={styles.item} aria-current={currentOf(item.page, trail.slice(-1))}>
            {nameIn(item)}
            <First of={item.page} className={styles.beside} />
          </Link>
        ))}
      </nav>
      <div className={styles.rows}>
        <Link to={hrefOf('app')} went={onClose} className={styles.row} aria-current={currentOf('app', trail)}>
          <AppIcon />
          {PAGES.app.title}
          <First of="app" className={styles.beside} />
        </Link>
        {session.state === 'in' && session.admin && made('adminQueue') ? (
          <Link to={hrefOf('adminQueue')} went={onClose} className={styles.row}>
            <AdminIcon />
            管理者の画面
          </Link>
        ) : null}
        {session.state === 'in' ? (
          <Button tone="ghost" pending={leaving} onClick={askOut} className={styles.row}>
            <SignOutIcon />
            ログアウト
          </Button>
        ) : null}
      </div>
    </SidePanel>
  );
}

/** だれでログインしているかと、本人への知らせ。名前を決めていない人には、入口の名前だけを出す。 */
function Account({ open, onClose, trail }: Pick<SiteMenuProps, 'open' | 'onClose' | 'trail'>) {
  const { session, askSession } = useSession();
  const news = useNews();
  const { start, leaving } = useSignIn(open && session.state === 'out'); // 待つあいだに、ほかのタブで入ったら、出かけない
  const [asking, setAsking] = useState(false);
  return (
    <div className={styles.account}>
      {session.state === 'in' ? (
        <>
          <Link to={hrefOf('account')} went={onClose} className={styles.mine} aria-current={currentOf('account', trail)}>
            <SettingsIcon />
            {session.name === null ? (
              'アカウント・設定'
            ) : (
              <span className={styles.who}>
                <span>{session.name.ja}</span> <small>アカウント・設定</small>
              </span>
            )}
            <First of="account" className={styles.beside} />
          </Link>
          {news.entry === null ? null : (
            <Link to={news.entry.to} went={onClose} className={styles.news}>
              {news.entry.label}
              {news.fresh ? (
                <>
                  <span className="sr-only">{WORDS.news}</span>
                  <span aria-hidden="true" className={styles.arrived}>
                    新しい知らせ
                    <NewsMark className={styles.dot} />
                  </span>
                </>
              ) : null}
            </Link>
          )}
        </>
      ) : session.state === 'out' ? (
        // メニューは閉じない：止めている知らせ・書きかけを尋ねる窓が、この上に出て、閉じると、このボタンに戻る。
        <Button tone="quiet" pending={leaving} onClick={() => void start()}>
          ログイン
          <First of="login" className={styles.onWhite} />
        </Button>
      ) : session.state === 'unknown' ? (
        <>
          <span>つながりません</span>
          <Button
            tone="quiet"
            size="s"
            pending={asking}
            onClick={() => {
              setAsking(true);
              void askSession().finally(() => setAsking(false));
            }}
          >
            もう一度
          </Button>
        </>
      ) : (
        <span className="sr-only">ログインを確かめています</span>
      )}
    </div>
  );
}
