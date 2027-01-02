// 行程（DK-0219）：区間1つが1行。選んだ区間だけ、中の地点が1点1行で開く。地図の線と、同じ順・同じ選び。
import type { RouteStop } from '@eliterundb/domain';
import { memo, type Ref, useMemo } from 'react';
import { cx } from '../../ui/cx.ts';
import { useChosenRow } from '../../workspace/body.tsx';
import { rangeOf, type RoutePick, rowsOf } from '../../workspace/route-pick.ts';
import styles from './routes.module.css';
import { type Leg, legsOf, type LegStop } from './says.ts';

type ItineraryProps = {
  stops: readonly RouteStop[];
  pick: RoutePick;
  onLeg: (segment: number, isShift: boolean) => void;
  onStop: (at: number) => void;
  /** 地図の番号 → 名前。まだ分からなければ undefined。 */
  mapName: (id: string) => string | undefined;
};
export function Itinerary({ stops, pick, onLeg, onStop, mapName }: ItineraryProps) {
  const legs = useMemo(() => legsOf(rowsOf(stops), stops), [stops]);
  const range = rangeOf(pick, stops);
  const row = useChosenRow<HTMLButtonElement>(range !== null);
  /** 地図で選んだとき、見える所へ流す行：地点なら、その行。区間なら、いちばん前。 */
  const first = pick.kind === 'stop' ? null : (range?.first ?? null);
  return (
    <ol aria-label="行程" className={styles.legs}>
      {legs.map((leg) => {
        const isChosen = range !== null && leg.segment >= range.first && leg.segment <= range.last;
        // 続けていくつも選んだときは、どれが選んであるかを、見渡せることが先。
        const isOpen = isChosen && range.first === range.last;
        return (
          <li key={leg.segment} className={cx(styles.leg, isChosen && styles.chosen)}>
            <LegRow leg={leg} isChosen={isChosen} map={leg.map === null ? null : (mapName(leg.map) ?? 'ほかの地図')} ref={leg.segment === first ? row : undefined} onPress={onLeg} />
            {isOpen && leg.stops.some(({ kind }) => kind === 'enemyGroup') ? (
              <ol aria-label={`区間${leg.segment + 1}の中`} className={styles.stops}>
                {leg.stops.map((stop) => (stop.kind === 'enemyGroup' || (pick.kind === 'stop' && pick.at === stop.at) ? <StopRow key={stop.at} stop={stop} isChosen={pick.kind === 'stop' && pick.at === stop.at} row={row} onPress={onStop} /> : null))}
              </ol>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

/** 選んだ行だけを、描き直す。 */
const LegRow = memo(function LegRow({ leg: { segment, name, plannedCount, counts }, isChosen, map, ref, onPress }: { leg: Leg; isChosen: boolean; map: string | null; ref: Ref<HTMLButtonElement> | undefined; onPress: ItineraryProps['onLeg'] }) {
  const label = `区間${segment + 1}`;
  return (
    <button ref={ref} type="button" aria-pressed={isChosen} className={styles.press} onClick={(event) => onPress(segment, event.shiftKey)}>
      <span aria-hidden="true" className={styles.mark}>
        <span>{segment + 1}</span>
      </span>
      <span className={styles.name}>
        {name === label ? null : <span className="sr-only">{label}：</span>}
        {name}
      </span>
      <span className={styles.count}>
        <span className="sr-only">予定</span>
        {plannedCount}
        <span className="sr-only">体</span>
      </span>
      {counts.length > 1 || map ? (
        <span className={styles.sub}>
          {map}
          {map && counts.length > 1 ? ' · ' : null}
          {counts.length > 1 ? (
            <span className={styles.counts}>
              <span className="sr-only">敵地点ごとに </span>
              {counts.join(' · ')}
            </span>
          ) : null}
        </span>
      ) : null}
    </button>
  );
});

function StopRow({ stop: { at, nth, name, count, said }, isChosen, row, onPress }: { stop: LegStop; isChosen: boolean; row: Ref<HTMLButtonElement>; onPress: (at: number) => void }) {
  return (
    <li>
      <button ref={isChosen ? row : undefined} type="button" aria-pressed={isChosen} aria-label={said} className={cx(styles.press, styles.stop)} onClick={() => onPress(at)}>
        <span className={styles.nth}>{nth}</span>
        <span className={styles.name}>{name}</span>
        <span className={styles.count}>{count}</span>
      </button>
    </li>
  );
}
