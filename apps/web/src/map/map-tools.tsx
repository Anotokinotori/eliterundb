import { type ReactNode, useRef } from 'react';
import { Board } from '../ui/board.tsx';
import { cx } from '../ui/cx.ts';
import { SelectField } from '../ui/field.tsx';
import { useHandOff } from '../ui/hand-off.ts';
import { IconButton } from '../ui/icon-button.tsx';
import { WholeIcon, ZoomInIcon, ZoomOutIcon } from '../ui/icons.tsx';
import { Segmented } from '../ui/segmented.tsx';
import { floorLabel } from './floors.ts';
import { useMapShown } from './map-view.tsx';
import styles from './map.module.css';
import type { MapStage } from './stage.ts';

// 地図の道具（DK-0177）。置く場所は、画面が className で決める。
type ToolProps = { stage: MapStage; className?: string };

/** 出たり消えたりする道具を包む。使っている途中で消えるときは、焦点を、地図の中の、近くの道具に渡す。 */
function Passing({ children }: { children: ReactNode }) {
  const self = useRef<HTMLDivElement>(null);
  useHandOff(self, '[data-map]');
  return (
    <div ref={self} className={styles.passing}>
      {children}
    </div>
  );
}

/** 拡大・縮小・全体を見る。 */
export function MapZoom({ stage, className }: ToolProps) {
  const { canZoomIn, canZoomOut } = useMapShown(stage);
  // 限りまで寄っても、焦点が無くならないように、disabled にはしない。
  return (
    <Board label="地図の大きさ" className={cx(styles.tools, className)}>
      <IconButton label="拡大" icon={ZoomInIcon} aria-disabled={!canZoomIn} className={styles.tool} onClick={() => stage.zoom(1)} />
      <IconButton label="縮小" icon={ZoomOutIcon} aria-disabled={!canZoomOut} className={styles.tool} onClick={() => stage.zoom(-1)} />
      <IconButton label="全体を見る" icon={WholeIcon} className={styles.tool} onClick={() => stage.whole()} />
    </Board>
  );
}

/** 地図の切り替え。名前は、公式のもの。前に見ていた所へ戻る。一覧が無いあいだ（止めている・届かない）は、出ない。 */
export function MapSelect({ stage, className }: ToolProps) {
  const { maps, map } = useMapShown(stage);
  if (maps.length === 0) return null;
  const options = maps.map(({ id, name }) => ({ value: id as string, label: name }));
  // 一覧に無い地図を頼まれているとき。
  if (map === null) options.unshift({ value: '', label: '地図を選ぶ' });
  return (
    <Passing>
      <SelectField label="地図" hideLabel value={map?.id ?? ''} options={options} onChange={(id) => stage.show(id)} className={cx(styles.select, className)} />
    </Passing>
  );
}

const GROUND = 'ground';
/** 階の切り替え。階のある場所を見ているときだけ、出る。 */
export function MapFloors({ stage, className }: ToolProps) {
  const { state, place, floor } = useMapShown(stage);
  if (state !== 'ready' || place === null) return null;
  const options = [{ value: GROUND, label: '地上' }, ...place.floors.map((one, at) => ({ value: one.id as string, label: floorLabel(one, at) }))];
  return (
    <Passing key={place.id}>
      <Board label="階" className={cx(styles.floors, className)}>
        {place.name === '' ? null : <p className={styles.place}>{place.name}</p>}
        <Segmented label={place.name === '' ? '階' : `${place.name}の階`} hideLabel wide size="s" value={floor?.id ?? GROUND} options={options} onChange={(id) => stage.pick(id === GROUND ? null : id)} />
      </Board>
    </Passing>
  );
}
