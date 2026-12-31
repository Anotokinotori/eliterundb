// 画面の中身のかわりに、枠が出す物（DK-0140）：待っている・見つからない・届かない・描けない・端末のデータを消した。
import { addressOf, PAGES } from '@eliterundb/domain';
import { Component, type ReactNode, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ERASED, erasing } from '../app/erase.ts';
import { SheetLevel, useHere } from '../navigation/here.ts';
import { Link } from '../navigation/link.tsx';
import { useSheet } from '../navigation/sheet.tsx';
import { Unreached } from '../navigation/site.tsx';
import { Button, buttonClass } from '../ui/button.tsx';
import { cx } from '../ui/cx.ts';
import { useHandOff } from '../ui/hand-off.ts';
import { announce } from '../ui/notice-list.ts';
import { WORDS } from '../ui/words.ts';
import styles from './says.module.css';

/** 画面が届くのを、待っている。すぐ届くことが多いので、少したってから見える。 */
export function Waiting() {
  return (
    <div role="status" className={styles.waiting}>
      <span className="sr-only">{WORDS.loading}</span>
    </div>
  );
}

type SaysProps = { title: string; children?: ReactNode; acts?: ReactNode };
function Says({ title, children, acts }: SaysProps) {
  const self = useRef<HTMLDivElement>(null);
  const inSheet = useContext(SheetLevel) > 0;
  useHandOff(self, inSheet ? '[role="dialog"]' : 'main');
  const Title = inSheet ? 'h2' : 'h1'; // 入れ物には、見出しが、もうある
  return (
    <div ref={self} className={cx(styles.says, inSheet && styles.within)}>
      <Title className={styles.title}>{title}</Title>
      {children ? <div className={styles.more}>{children}</div> : null}
      {acts ? <div className={styles.acts}>{acts}</div> : null}
    </div>
  );
}

const Home = () => (
  <Link to={addressOf('home')} className={buttonClass({ tone: 'quiet' })}>
    ホームへ
  </Link>
);

/** 住所の表に無い道。 */
export function Missing() {
  return <Says title={MISSING} acts={<Home />} />;
}
export const MISSING = 'ページが見つかりません';
/** 束か、答えが、届かなかった。 */
export const UNREAD = '読み込めませんでした';

/** 画面か、重ねた入れ物の中身の束が届かなかった・描けなかった。枠と、ほかの画面は、そのまま使える。 */
export function Failed({ error, again }: { error: unknown; again: () => Promise<void> }) {
  const [trying, setTrying] = useState(false);
  const inSheet = useContext(SheetLevel) > 0;
  const far = error instanceof Unreached;
  const title = far ? UNREAD : '表示できませんでした';
  useEffect(() => {
    announce(title);
  }, [title]);
  return (
    <Says
      title={title}
      acts={
        <>
          <Button
            pending={trying}
            onClick={() => {
              setTrying(true);
              void again().finally(() => setTrying(false));
            }}
          >
            もう一度
          </Button>
          {inSheet ? null : <Home />}
        </>
      }
    >
      <p>{far ? '電波の届く所で、もう一度、押してください。' : 'ほかの画面は、そのまま使えます。'}</p>
    </Says>
  );
}

/**
 * 入れ物の中身が出す：指した物が、無い。
 * 公開のページの上で、自分の物が無いときは、何も言わずに閉じる（貼られた住所を、ほかの人が開いた）。だれの物かは、どこでも言わない。
 */
export function SheetGone() {
  const { close, own } = useSheet();
  const { page } = useHere();
  const quiet = own && page !== null && PAGES[page].frame === 'public';
  useEffect(() => {
    if (quiet) close();
  });
  return quiet ? null : <Says title={own ? 'この端末には、ありません' : '見つかりません'} />;
}

/** サイトの全部を止めているあいだの、題（中身は halted.tsx）。 */
export const HALTED = 'メンテナンス中です';

/** この端末のデータを、消したあと（DK-0061）。読み込み直すまで、このタブでは、何も保存できない。このタブが消したなら、開き直すのを待つ（app/erase.ts）。 */
export function Erased() {
  return useSyncExternalStore(erasing.subscribe, erasing.shown) ? (
    <Waiting />
  ) : (
    <Says title={ERASED} acts={<Button onClick={() => location.reload()}>読み込み直す</Button>}>
      <p>続けて使うには、読み込み直してください。</p>
    </Says>
  );
}
/** 枠ごと描けなかったとき。ほかの部品を使わない（それが壊れているのかもしれない）。 */
export class LastResort extends Component<{ children: ReactNode }, { fell: boolean }> {
  override state = { fell: false };
  static getDerivedStateFromError() {
    return { fell: true };
  }
  override render() {
    if (!this.state.fell) return this.props.children;
    return (
      <main className={styles.bare}>
        <h1 className={styles.title}>表示できませんでした</h1>
        <p className={styles.acts}>
          {/* 規格外：ページごと読み込み直す（移る仕組みも、壊れているかもしれない） */}
          <a href="/" className={buttonClass()}>
            読み込み直す
          </a>
        </p>
      </main>
    );
  }
}
