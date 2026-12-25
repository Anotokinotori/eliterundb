// 画面の右下（UI-DEC-0051・0009。DK-0155）：AI 相談の入口と、画面が置く固定のボタン。置くのは、この2つだけ。
import { addressOf } from '@eliterundb/domain';
import { createContext, type ReactNode, type RefObject, useContext, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { aiEntry, aiLink } from '../app/ai.ts';
import { useMade } from '../app/context.tsx';
import { Link } from '../navigation/link.tsx';
import { cx } from '../ui/cx.ts';
import { ForwardIcon } from '../ui/icons.tsx';
import styles from './dock.module.css';
import { watchSize } from './size.ts';

/** 固定のボタンが入る所（枠が渡す）。 */
export const DockSlot = createContext<HTMLElement | null>(null);

/** 枠が置く。ai：AI 相談の入口を出してよい所か。大きさを `--dock-w`・`--dock-h` に書く（下の表示と、送って見せる先が、その分を空ける）。 */
export function Dock({ ai, slot }: { ai: boolean; slot: (at: HTMLElement | null) => void }) {
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const { style } = document.documentElement;
    const stop = watchSize(el, () => {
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
  if (page === null) return null;
  return (
    <Link to={addressOf(page)} className={styles.pill} aria-label={`AI相談（${linked ? '接続中' : '未接続'}）`}>
      <span aria-hidden="true" className={cx(styles.dot, linked && styles.linked)} />
      AI相談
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
export function FixedLink({ badge, children, ...link }: FixedLinkProps) {
  const at = useContext(DockSlot);
  if (!at) return null;
  return createPortal(
    <Link {...link} data-calls="" className={styles.fixed}>
      <span aria-hidden="true" className={styles.badge}>
        {badge}
      </span>
      <span className={styles.word}>{children}</span>
      <ForwardIcon size="s" />
    </Link>,
    at,
  );
}

/** 画面の下の端に、いつも出ている操作（計測の開始など）があるとき、右下の物を、その上に上げる。bar：その操作の、下の端に付く面。 */
export function useAbove(bar: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    const { style } = document.documentElement;
    const stop = watchSize(el, () => style.setProperty('--lift', `${el.offsetHeight}px`));
    return () => {
      stop();
      style.removeProperty('--lift');
    };
  }, [bar]);
}
