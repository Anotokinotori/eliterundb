import { type ReactNode, type RefCallback, type RefObject, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '../ui/button.tsx';
import { cx } from '../ui/cx.ts';
import { Empty } from '../ui/empty.tsx';
import { useHandOff } from '../ui/hand-off.ts';
import { WORDS } from '../ui/words.ts';
import { floorLabel } from './floors.ts';
import styles from './map.module.css';
import type { MapStage } from './stage.ts';
import type { Spot } from './view.ts';

export const useMapShown = (stage: MapStage) => useSyncExternalStore(stage.subscribe, stage.shown);

export type MapViewProps = {
  /** 画面が持つ、地図の台（stage.ts）。 */
  stage: MapStage;
  /** ページの一部として置く。1本の指と、ただの車輪は、ページの送りに譲る。省けば、置いた所の操作を、全部、地図が受ける。 */
  inPage?: boolean;
  /** 地図の上に重ねる物（板・道具・MapPin）。上での操作は、地図に届かない。置く場所は、className の position で決める。 */
  children?: ReactNode;
  /** 大きさは、ここで決める（置いた所いっぱいに広がる）。 */
  className?: string;
};

/** 地図1枚（DK-0174）。読み上げでは、1つの物として名前を持ち、焦点を受けて、キーで動く。 */
export function MapView({ stage, inPage = false, children, className }: MapViewProps) {
  const field = useRef<HTMLDivElement>(null);
  const help = useId();
  const { state, map, place, floor } = useMapShown(stage);
  useLayoutEffect(() => {
    if (field.current) return stage.attach(field.current, inPage);
  }, [stage, inPage]);
  const level = floor === null || place === null ? '' : `・${[place.name, floorLabel(floor, place.floors.indexOf(floor))].filter(Boolean).join(' ')}`;
  return (
    <div className={cx(styles.root, className)} data-map={state}>
      <div ref={field} role="application" aria-roledescription="地図" aria-label={map === null ? '地図' : `${map.name}${level}`} aria-describedby={help} tabIndex={0} className={cx(styles.field, inPage && styles.inPage)}>
        <canvas aria-hidden="true" className={styles.canvas} />
        <canvas aria-hidden="true" className={styles.canvas} />
      </div>
      <p id={help} hidden>
        矢印のキーで動かします。＋で拡大、−で縮小、0 で全体を見ます。
      </p>
      <div role="status" className={styles.status}>
        {/* key：「もう一度」が消えるときに、焦点を、近くの道具へ渡す。 */}
        {state === 'ready' ? null : <Says key={state} stage={stage} state={state} />}
      </div>
      {inPage ? <Hint field={field} /> : null}
      {children}
    </div>
  );
}

/** ページの一部の地図を、1本の指で動かそうとしたら、動かし方を、短く出す（ページのほうが送られて、地図は、動かないため）。 */
const HINT_MS = 1600;
function Hint({ field }: { field: RefObject<HTMLElement | null> }) {
  const [isShown, setShown] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    // ブラウザが、指を、ページの送りに使い始めた。
    const taken = ({ pointerType }: PointerEvent) => {
      if (pointerType !== 'touch') return;
      setShown(true);
      clearTimeout(timer);
      timer = setTimeout(() => setShown(false), HINT_MS);
    };
    const el = field.current;
    el?.addEventListener('pointercancel', taken);
    return () => {
      el?.removeEventListener('pointercancel', taken);
      clearTimeout(timer);
    };
  }, [field]);
  return (
    <p aria-hidden="true" data-shown={isShown || undefined} className={styles.hint}>
      地図は、2本の指で動かせます
    </p>
  );
}

/** 地図を出せないとき。まわりの道具と、画面のほかの所は、そのまま使える。 */
function Says({ stage, state }: { stage: MapStage; state: 'waiting' | 'offline' | 'stopped' | 'none' }) {
  const self = useRef<HTMLDivElement>(null);
  const [trying, setTrying] = useState(false);
  useHandOff(self, '[data-map]');
  const again = () => {
    setTrying(true);
    void stage.retry().finally(() => setTrying(false));
  };
  const says = { waiting: '', offline: '地図を読み込めませんでした', stopped: '地図は、メンテナンス中です', none: 'この地図は、いまありません' }[state];
  return (
    <div ref={self} className={styles.says}>
      {state === 'waiting' ? (
        <span className={styles.waiting}>
          <span className="sr-only">{WORDS.loading}</span>
        </span>
      ) : (
        <Empty
          className={styles.empty}
          action={
            state === 'offline' ? (
              <Button pending={trying} onClick={again}>
                もう一度
              </Button>
            ) : null
          }
        >
          {says}
        </Empty>
      )}
    </div>
  );
}

/** 地図の場所に留める、画面の部品（吹き出しなど）。左上の角が、その場所に来る。地図と、同じこまで動く。数の多い印は、層（MapLayer）で描く。 */
export function MapPin({ stage, x, y, children }: { stage: MapStage; children: ReactNode } & Spot) {
  const self = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => (self.current ? stage.pin(self.current, { x, y }) : undefined), [stage, x, y]);
  return (
    <div ref={self} className={styles.pin}>
      {children}
    </div>
  );
}

/** 地図の端を隠す板に付ける ref。隠れていない所の真ん中が、地図の中心になる。 */
export const useCover = (stage: MapStage, side: 'top' | 'right' | 'bottom' | 'left'): RefCallback<HTMLElement> => useCallback((el: HTMLElement | null) => (el === null ? undefined : stage.cover(el, side)), [stage, side]);
