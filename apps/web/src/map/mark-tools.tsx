import { ENOUGH_PEOPLE } from '@eliterundb/domain';
import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { Board } from '../ui/board.tsx';
import { Chip, ChipGroup } from '../ui/chip.tsx';
import { cx } from '../ui/cx.ts';
import { IconButton } from '../ui/icon-button.tsx';
import { LayersIcon } from '../ui/icons.tsx';
import { Popover } from '../ui/popover.tsx';
import tools from './map.module.css';
import type { MapMarks, MarkShow, MarksShown } from './map-marks.ts';
import { useMapShown } from './map-view.tsx';
import { levelText, type UseLevel } from './marks.ts';
import styles from './marks.module.css';
import { paintInto, paintRing, paintUse, USES } from './sprites.ts';

// 地図の印の、切り替えと凡例（DK-0183・DK-0184）。すりガラスの板（Board）には、入っていない：地図の上に置くなら、画面が Board で包む。

const useShown = (marks: MapMarks): MarksShown => useSyncExternalStore(marks.subscribe, marks.shown);
/** 印を、台に載せておく。返すもの：いま出しているもの。 */
export function useMapMarks(marks: MapMarks): MarksShown {
  useLayoutEffect(() => marks.attach(), [marks]);
  return useShown(marks);
}

const NAMES = { waypoint: 'ワープポイント', statue: '七天神像', domain: '秘境', enemies: '公式マップの敵', places: 'みんなの敵群', uses: 'ワープの採用率' } as const satisfies Record<keyof MarkShow, string>;
type What = keyof MarkShow;
/** ワープの種類の名前。一覧（`MapMarks.inSight`）を出す画面も、これを使う。 */
export const WARP_NAMES = { waypoint: NAMES.waypoint, statue: NAMES.statue, domain: NAMES.domain } as const;

/** 印を、種類ごとに出す・消す札。`what`：この画面で選べるもの（省けば、全部）。 */
export function MapMarkSwitch({ marks, what = Object.keys(NAMES) as What[], className }: { marks: MapMarks; what?: readonly What[]; className?: string }) {
  const { show, isLost } = useShown(marks);
  return (
    <div className={cx(styles.switch, className)}>
      <ChipGroup label="地図に出す印">
        {what.map((one) => (
          <Chip key={one} checked={show[one]} onChange={(checked) => marks.show({ [one]: checked })}>
            {NAMES[one]}
          </Chip>
        ))}
      </ChipGroup>
      <p role="status" className={styles.note}>
        {isLost ? '印を読み込めませんでした。つながると、出ます。' : null}
      </p>
    </div>
  );
}

/** 印の切り替えと凡例を、押すと開く吹き出しに入れたもの。地図の道具の並びに置く。 */
export function MapMarkMenu({ marks, what, className }: { marks: MapMarks; what?: readonly What[] | undefined; className?: string }) {
  return (
    <Board label="地図に出す印" className={cx(tools.tools, className)}>
      <Popover title="地図に出す印" side="left" trigger={<IconButton label="地図に出す印" icon={LayersIcon} className={tools.tool} />}>
        <div className={styles.menu}>
          <MapMarkSwitch marks={marks} {...(what && { what })} />
          <MapUseLegend marks={marks} />
        </div>
      </Popover>
    </Board>
  );
}

/** 採用率の色の、凡例。採用率の色も、みんなの敵群も出していないときと、いまの地図の割合が、まだ渡っていないあいだは、出ない。 */
export function MapUseLegend({ marks, className }: { marks: MapMarks; className?: string }) {
  const { show, uses } = useShown(marks);
  const { map } = useMapShown(marks.stage);
  if (uses === null || uses.map !== map?.id || !(show.uses || show.places)) return null;
  const { warps, places } = uses;
  return (
    <section aria-label="採用率の凡例" className={cx(styles.legend, className)}>
      <p className={styles.title}>採用率（使っている人の割合）</p>
      {warps.has && places.has ? (
        <>
          <ul className={styles.levels}>
            {([0, 1, 2, 3] as const).map((level) => (
              <li key={level}>
                <span className={styles.swatches}>
                  {show.uses ? <Swatch level={level} isRing /> : null}
                  {show.places ? <Swatch level={level} /> : null}
                </span>
                {levelText(level)}
              </li>
            ))}
          </ul>
          <p className={styles.note}>{[show.uses && '丸：ワープ', show.places && 'ひし形：みんなの敵群'].filter(Boolean).join('　')}</p>
          <p className={styles.note}>このごろ、この地図の公開ルートで走った {warps.value.people}人から</p>
        </>
      ) : (
        <p className={styles.note}>
          このごろ、この地図の公開ルートで走った人が、{ENOUGH_PEOPLE}人より少ないので、まだ出せません。
        </p>
      )}
    </section>
  );
}

/** 1px に描く画素の数。細かい画面で、字を大きくしても、にじまない。隠れているあいだに載っても、描ける（大きさを測らない）。 */
const FINE = 4;
/** 地図に出るものと、同じ絵。 */
function Swatch({ level, isRing = false }: { level: UseLevel; isRing?: boolean }) {
  const self = useRef<HTMLCanvasElement>(null);
  const side = isRing ? USES[level].ring + 2 : USES[level].mark + 10;
  useLayoutEffect(() => {
    if (self.current !== null) paintInto(self.current, side, FINE, isRing ? paintRing(level) : paintUse(level));
  }, [level, side, isRing]);
  return <canvas ref={self} aria-hidden="true" style={{ width: `${side / 16}rem`, height: `${side / 16}rem` }} />;
}
