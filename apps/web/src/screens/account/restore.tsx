// 戻す（DATA-DEC-0012@r2・DATA-DEC-0036。DK-0182）：この端末に残っている、消した物と、書き換わる前の物。ログインによらず使える。
import { useCallback, useRef, useState } from 'react';
import { useDevice } from '../../app/device.tsx';
import { useLive } from '../../app/live.ts';
import { useGame } from '../../game/context.tsx';
import type { Leftovers } from '../../store/records.ts';
import { Button } from '../../ui/button.tsx';
import { cx } from '../../ui/cx.ts';
import { useHandOff } from '../../ui/hand-off.ts';
import { announce, notify } from '../../ui/notice-list.ts';
import { Fold } from './fold.tsx';
import { FRESH } from './fresh.ts';
import { isMissed, KEPT_DAYS, type Leftover, leftWords, STUCK } from './left-words.ts';
import styles from './sync.module.css';

/** 1度に見せる行。残りは、押すと足す。 */
const FIRST = 20;
const MORE = 100;

export function useLeftovers(): Leftovers | null | undefined {
  const { records } = useDevice();
  return useLive(
    useCallback(() => records.leftovers(), [records]),
    null,
  );
}

export function Restore({ left }: { left: Leftovers | null | undefined }) {
  if (left === null) return <p className={styles.row}>端末の保存を使えないので、読めません</p>;
  return (
    <div className={cx(left === undefined && 'invisible')}>
      <Bin from="trash" title="この端末のごみ箱" none="空です" rows={left?.trash ?? []} />
      <Bin from="stash" title="書き換わる前のもの" none="ありません" rows={left?.stash ?? []} />
    </div>
  );
}

type BinProps = { from: 'trash' | 'stash'; title: string; none: string; rows: readonly Leftover[] };

function Bin({ from, title, none, rows }: BinProps) {
  const [open, setOpen] = useState(false);
  const [most, setMost] = useState(FIRST);
  const list = useRef<HTMLUListElement>(null);
  /** この時刻までは、押しても受けない：1行が消えると、次の行の操作が、同じ所に上がってくる。 */
  const calm = useRef(0);
  const once = async (act: () => Promise<void>) => {
    if (performance.now() < calm.current) return;
    await act();
    calm.current = performance.now() + FRESH;
  };
  const missed = rows.filter(isMissed).length;
  const more = () => {
    setMost(most + MORE);
    requestAnimationFrame(() => list.current?.children[most]?.querySelector('button')?.focus());
  };
  return (
    <div data-left={from} tabIndex={-1} className={styles.here}>
      <Fold
        title={title}
        state={rows.length === 0 ? none : `${rows.length}件${missed === 0 ? '' : `（入らなかった変更 ${missed}件）`}`}
        label={rows.length === 0 ? null : '見る'}
        open={open}
        setOpen={setOpen}
      >
        <ul ref={list}>
          {rows.slice(0, most).map((row) => (
            <Row key={row.n} from={from} row={row} once={once} />
          ))}
        </ul>
        {rows.length > most ? (
          <Button size="s" onClick={more}>
            残りの{rows.length - most}件を見る
          </Button>
        ) : null}
        <p className={styles.more}>{KEPT_DAYS}日たつと、消えます。</p>
      </Fold>
    </div>
  );
}

function Row({ from, row, once }: { from: BinProps['from']; row: Leftover; once: (act: () => Promise<void>) => Promise<void> }) {
  const { records } = useDevice();
  const { catalog } = useGame();
  const self = useRef<HTMLLIElement>(null);
  useHandOff(self, '[data-left]');
  const [stuck, setStuck] = useState<(typeof STUCK)[keyof typeof STUCK] | null>(null);
  const [doing, setDoing] = useState(false);
  const { name, more } = leftWords(row, catalog);
  /** 戻しようのない行は、捨てるだけ。 */
  const drop = stuck !== null && !stuck.again;
  const act = async () => {
    if (drop) {
      await records.discard(from, row.n);
      return announce('捨てました');
    }
    const got = await (from === 'trash' ? records.restoreTrash(row.n) : records.restoreStash(row.n));
    if (got === 'done') return notify({ text: `${name}を戻しました` });
    if (got === 'missing') return announce('もう、戻してあるか、消えています'); // 行は、保存を読み直すと消える
    setStuck(STUCK[got]);
    announce(STUCK[got].says);
  };
  const press = async () => {
    setDoing(true);
    await act().catch(() => notify({ tone: 'fail', key: 'restore', text: `${drop ? '捨てられ' : '戻せ'}ませんでした。もう一度、押してください。` }));
    setDoing(false);
  };
  const label = drop ? '捨てる' : '戻す';
  return (
    <li ref={self} className={styles.row}>
      <p className={styles.text}>
        {name} <span className={styles.below}>{more}</span>
        {stuck === null ? null : <span className={cx(styles.below, styles.stuck)}>{stuck.says}</span>}
      </p>
      <Button tone="ghost" size="s" aria-label={`${name}（${more}）を${label}`} pending={doing} onClick={() => void once(press)}>
        {label}
      </Button>
    </li>
  );
}
