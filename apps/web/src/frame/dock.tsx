// 画面の右下（UI-DEC-0051・0009。DK-0158）：AI 相談の入口と、画面が置く固定のボタン。置くのは、この2つだけ。
import { addressOf, readAddress } from '@eliterundb/domain';
import { createContext, type ReactNode, type RefCallback, useContext, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { aiEntry, aiLink } from '../app/ai.ts';
import { useFirsts, useMade } from '../app/context.tsx';
import { Link } from '../navigation/link.tsx';
import { cx } from '../ui/cx.ts';
import { FirstMark } from '../ui/first-mark.tsx';
import { ForwardIcon } from '../ui/icons.tsx';
import { watchSize } from '../ui/size.ts';
import { WORDS } from '../ui/words.ts';
import styles from './dock.module.css';
import { First } from './first.tsx';

/** 固定のボタンが入る所（枠が渡す）。 */
export const DockSlot = createContext<HTMLElement | null>(null);

/** 枠が置く。ai：AI 相談の入口を出してよい所か。大きさを `--dock-w`・`--dock-h` に書く（下の表示と、送って見せる先が、その分を空ける）。 */
export function Dock({ ai, slot }: { ai: boolean; slot: (at: HTMLElement | null) => void }) {
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const { style } = document.documentElement;
    const stop = watchSize([el], () => {
      style.setProperty('--dock-w', `${el.offsetWidth}px`);
      style.setProperty('--dock-h', `${el.offsetHeight}px`);
    });
    return () => {
      stop();
      style.removeProperty('--dock-w');
      style.removeProperty('--dock-h');
    };
  }, []);
  return (
    <div className={styles.dock}>
      <div ref={row} className={styles.row}>
        {ai ? <AiPill /> : null}
        <div ref={slot} className={styles.slot} />
      </div>
    </div>
  );
}

/** AI 相談の入口。つながっているかは、丸の形で分ける。 */
function AiPill() {
  const linked = useSyncExternalStore(aiLink.subscribe, aiLink.shown);
  const page = aiEntry(linked, useMade());
  const { fresh } = useFirsts();
  if (page === null) return null;
  const first = fresh.has(page);
  return (
    <Link to={addressOf(page)} className={styles.pill} aria-label={`AI相談（${linked ? '接続中' : '未接続'}）${first ? WORDS.unopened : ''}`}>
      <span aria-hidden="true" className={cx(styles.dot, linked && styles.linked)} />
      AI相談
      {first ? <FirstMark className={styles.first} /> : null}
    </Link>
  );
}

type FixedLinkProps = {
  to: string;
  /** 英字の札。着いた先の大きな英字と、同じ言葉（着いた先の `BigWord` の `answers` に、`useCame() === 'called'` を渡す）。 */
  badge: string;
  /** 文が、まだ決まらないあいだの、読み上げの名前。 */
  'aria-label'?: string;
  children: ReactNode;
};

/** 画面の右下に固定する、行き先のボタン。1つの画面に1つ。画面の、どこに書いてもよい。 */
export function FixedLink({ badge, children, 'aria-label': label, ...link }: FixedLinkProps) {
  const at = useContext(DockSlot);
  const { fresh } = useFirsts();
  if (!at) return null;
  const { page } = readAddress(link.to);
  const named = label !== undefined && { 'aria-label': `${label}${page && fresh.has(page) ? WORDS.unopened : ''}` };
  return createPortal(
    <Link {...link} {...named} data-calls="" className={styles.fixed}>
      <span aria-hidden="true" className={styles.badge}>
        {badge}
      </span>
      <span className={styles.word}>{children}</span>
      {page ? <First of={page} className={styles.first} /> : null}
      <ForwardIcon size="s" />
    </Link>,
    at,
  );
}

/** いま出ている、下の端の面。 */
const bars = new Set<HTMLElement>();
function lift() {
  const { style } = document.documentElement;
  if (bars.size === 0) style.removeProperty('--lift');
  else style.setProperty('--lift', `${Math.max(...[...bars].map((bar) => bar.offsetHeight))}px`);
}
/** 画面の下の端に、いつも出ている操作（計測の開始など）の面に、`ref={liftDock}` と渡す。その面が出ているあいだ（あとから出ても）、右下の物を、その上に上げる。2つ以上なら、いちばん高い面の上。 */
export const liftDock: RefCallback<HTMLElement> = (bar) => {
  if (!bar) return;
  bars.add(bar);
  lift(); // 面を入れ替えたときに、間の1コマだけ下りて見えないように、その場で書く
  const stop = watchSize([bar], lift);
  return () => {
    stop();
    bars.delete(bar);
    lift();
  };
};
