// 行程（DK-0219・DK-0228）：区間1つが1行。選んだ区間だけ、中の地点が1点1行で開く。地図の線と、同じ順・同じ選び。
import { ROUTE_LIMITS, type RouteStop } from '@eliterundb/domain';
import { type FocusEvent, type KeyboardEvent, memo, type MouseEvent, type Ref, useMemo, useState } from 'react';
import { stopName } from '../../map/route-shape.ts';
import { cx } from '../../ui/cx.ts';
import { IconButton } from '../../ui/icon-button.tsx';
import { AddIcon, EraseIcon, LessIcon } from '../../ui/icons.tsx';
import { isComposing } from '../../ui/keys.ts';
import { useChosenRow } from '../../workspace/body.tsx';
import { rangeOf, type RoutePick } from '../../workspace/route-pick.ts';
import { countOf, eraseWord } from './edit-says.ts';
import styles from './routes.module.css';
import { type Leg, legsOf, type LegStop } from './says.ts';

type ItineraryProps = {
  stops: readonly RouteStop[];
  pick: RoutePick;
  onLeg: (segment: number, isShift: boolean) => void;
  onStop: (at: number) => void;
  /** 地図の番号 → 名前。まだ分からなければ undefined。 */
  mapName: (id: string) => string | undefined;
  /** 直す画面だけ：開いた区間の中で、数を替え、消せる。 */
  edit?: RowEdit;
};
export interface RowEdit {
  /** 予定の数を、−＋で替えた。 */
  readonly onCount: (at: number, count: number) => void;
  /** 欄に打っている。`run`：打ち始めから終わりまで、同じ印。 */
  readonly onType: (at: number, count: number, run: number) => void;
  readonly onErase: (at: number, event: MouseEvent) => void;
}
export function Itinerary({ stops, pick, onLeg, onStop, mapName, edit }: ItineraryProps) {
  const legs = useMemo(() => legsOf(stops), [stops]);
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
            <LegRow segment={leg.segment} name={leg.name} plannedCount={leg.plannedCount} counts={leg.counts.length > 1 ? leg.counts.join(' · ') : null} isChosen={isChosen} map={leg.map === null ? null : (mapName(leg.map) ?? 'ほかの地図')} ref={leg.segment === first ? row : undefined} onPress={onLeg} />
            {isOpen && (edit || leg.stops.some(({ kind }) => kind === 'enemyGroup')) ? (
              <ol aria-label={`区間${leg.segment + 1}の中`} className={styles.stops}>
                {leg.stops.map((stop) => {
                  const isPicked = pick.kind === 'stop' && pick.at === stop.at;
                  if (!edit && stop.kind !== 'enemyGroup' && !isPicked) return null;
                  const own = { stop, said: stopName(stops, stop.at), isChosen: isPicked, row, onPress: onStop };
                  return edit ? <EditRow key={stop.at} {...own} edit={edit} erase={eraseWord(stops, stop.at)} /> : <StopRow key={stop.at} {...own} />;
                })}
              </ol>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

type LegRowProps = Pick<Leg, 'segment' | 'name' | 'plannedCount'> & { counts: string | null; isChosen: boolean; map: string | null; ref: Ref<HTMLButtonElement> | undefined; onPress: ItineraryProps['onLeg'] };
/** 出すものが変わった行だけを、描き直す。 */
const LegRow = memo(function LegRow({ segment, name, plannedCount, counts, isChosen, map, ref, onPress }: LegRowProps) {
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
      {counts || map ? (
        <span className={styles.sub}>
          {map}
          {map && counts ? ' · ' : null}
          {counts ? (
            <span className={styles.counts}>
              <span className="sr-only">敵地点ごとに </span>
              {counts}
            </span>
          ) : null}
        </span>
      ) : null}
    </button>
  );
});

/** `said`：読み上げの名前（地図の地点と同じ）。 */
type StopRowProps = { stop: LegStop; said: string; isChosen: boolean; row: Ref<HTMLButtonElement>; onPress: (at: number) => void };
function StopRow({ stop: { at, nth, name, count }, said, isChosen, row, onPress }: StopRowProps) {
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

/** 直す行：名前を押すと選ぶ。選んだ行にだけ、減らす・増やす・消すが出る（場所は、どの行も、空けてある）。 */
function EditRow({ stop: { at, kind, nth, name, count }, said, isChosen, row, onPress, edit, erase }: StopRowProps & { edit: RowEdit; erase: string }) {
  return (
    <li className={cx(styles.edited, isChosen && styles.picked)}>
      <button ref={isChosen ? row : undefined} type="button" aria-pressed={isChosen} aria-label={said} className={cx(styles.press, styles.stop)} onClick={() => onPress(at)}>
        <span className={styles.nth}>{nth}</span>
        <span className={styles.name}>{kind === 'warp' ? 'ワープ' : name}</span>
      </button>
      {count === null ? null : (
        <div role="group" aria-label={`${name}の予定の数`} className={styles.counter}>
          {isChosen ? <IconButton label="1体減らす" icon={LessIcon} aria-disabled={count <= 0} onClick={() => count > 0 && edit.onCount(at, count - 1)} /> : null}
          <Count count={count} onType={(next, run) => edit.onType(at, next, run)} onFocus={() => isChosen || onPress(at)} />
          {isChosen ? <IconButton label="1体増やす" icon={AddIcon} aria-disabled={count >= ROUTE_LIMITS.plannedCount} onClick={() => count < ROUTE_LIMITS.plannedCount && edit.onCount(at, count + 1)} /> : null}
        </div>
      )}
      {isChosen ? <IconButton label={erase} icon={EraseIcon} className={styles.erase} onClick={(event) => edit.onErase(at, event)} /> : null}
    </li>
  );
}
/** 数の欄。打つたびに、入る（打ちかけのまま、画面を離れても、読み込み直しても、残る）。数字が無いあいだと、Esc では、打つ前の数。 */
function Count({ count, onType, onFocus }: { count: number; onType: (count: number, run: number) => void; onFocus: () => void }) {
  /** 打っている字と、打つ前の数。 */
  const [typing, setTyping] = useState<{ readonly text: string; readonly from: number; readonly run: number } | null>(null);
  const put = (next: number, run: number) => next !== count && onType(next, run);
  const type = (text: string, time: number) => {
    const { from, run } = typing ?? { from: count, run: time };
    setTyping({ text, from, run });
    put(countOf(text) ?? from, run);
  };
  return (
    <input
      type="text"
      inputMode="numeric"
      autoComplete="off"
      aria-label="予定の数"
      value={typing?.text ?? count}
      className={styles.number}
      onFocus={(event: FocusEvent<HTMLInputElement>) => {
        event.currentTarget.select();
        onFocus();
      }}
      onChange={(event) => type(event.target.value, event.timeStamp)}
      onBlur={() => setTyping(null)}
      onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
        if (isComposing(event)) return;
        if (event.key === 'Escape' && typing !== null) put(typing.from, typing.run);
        else if (event.key !== 'Enter') return;
        else event.currentTarget.select(); // 続けて打てば、次の数に替わる
        setTyping(null);
        event.preventDefault();
        event.stopPropagation();
      }}
    />
  );
}
