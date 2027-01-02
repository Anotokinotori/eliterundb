// 作業の場所の、地図の側（DK-0200）。地図の束と一緒に、あとから届く（workspace.tsx が読む）。
import { useLayoutEffect, useRef, useState } from 'react';
import { MapArea, MapAreaTool, MapFloors, MapMarkMenu, MapMarks, MapRoute, MapSelect, MapStage, MapView, MapZoom, type MarkShow, RouteStopTool, useMapMarks, useMapRoute } from '../map/index.ts';
import type { MarkSource } from '../map/map-marks.ts';
import type { MapSource } from '../map/stage.ts';
import { tabMemory } from '../navigation/fresh.ts';
import type { Work } from './work.ts';
import styles from './workspace.module.css';

/** 地図のデータの口（端末の側の `maps`）。 */
export type WorkMaps = MapSource & MarkSource;
/** 地図の物。本文は、`useSide` で受け取る。 */
export interface Side {
  readonly stage: MapStage;
  readonly marks: MapMarks;
  readonly route: MapRoute;
  readonly area: MapArea;
}
/** `what`：この場所で選べる印。`first`：はじめに出すもの。省けば、ワープだけ。 */
export interface WorkMarks {
  readonly what?: readonly (keyof MarkShow)[];
  readonly first?: Partial<MarkShow>;
}

const FIRST: MarkShow = { waypoint: true, statue: true, domain: true, enemies: false, places: false, uses: false };
/** 出す印の選びは、画面の種類ごとに、タブを閉じるまで覚える。 */
const keyOf = (name: string) => `erd:marks.${name}`;
function marksOf(name: string, first: Partial<MarkShow>): MarkShow {
  const show = { ...FIRST, ...first };
  try {
    const kept = JSON.parse(tabMemory()?.getItem(keyOf(name)) ?? '{}') as Record<string, unknown>;
    for (const what of Object.keys(show) as (keyof MarkShow)[]) if (typeof kept[what] === 'boolean') show[what] = kept[what];
  } catch {
    // 形の違う覚えは、使わない
  }
  return show;
}

type MapSideProps = {
  work: Work;
  maps: WorkMaps;
  marks: WorkMarks;
  /** 地図の端を隠す板と、その端。 */
  panel: HTMLElement | null;
  edge: 'left' | 'bottom';
  onReady: (side: Side | null) => void;
  /** 本文が、地図の上に置く物の入る所。 */
  slot: (at: HTMLElement | null) => void;
};
export function MapSide({ work, maps, marks: { what, first = {} }, panel, edge, onReady, slot }: MapSideProps) {
  const [side] = useState((): Side => {
    const stage = new MapStage(maps, { waits: true });
    return { stage, marks: new MapMarks(stage, maps, marksOf(work.name, first)), route: new MapRoute(stage, maps), area: new MapArea(stage) };
  });
  const { stage, marks, route, area } = side;
  const { show } = useMapMarks(marks);
  useMapRoute(route);
  useLayoutEffect(() => {
    try {
      tabMemory()?.setItem(keyOf(work.name), JSON.stringify(show));
    } catch {
      // 覚えられなければ、次も、はじめの形から
    }
  }, [work, show]);
  // 離れるときは、板に隠れる分を外すより先に、覚える（後片づけは、書いた順に動く）：外したあとに数えると、動いている途中の、着く先の真ん中が、板の半分だけずれる。
  const leave = useRef<() => void>(undefined);
  useLayoutEffect(() => () => leave.current?.(), []);
  // 板に隠れる分を、先に測る：はじめの1枚から、見えている所の真ん中に出す。
  useLayoutEffect(() => (panel ? stage.cover(panel, edge) : undefined), [stage, panel, edge]);
  useLayoutEffect(() => {
    leave.current = work.join(stage);
    onReady(side);
    return () => {
      onReady(null);
      leave.current?.(); // 2度めは、同じ物を、書き直すだけ
    };
  }, [work, stage, side, onReady]);
  return (
    <MapView stage={stage}>
      <RouteStopTool route={route} />
      <div ref={slot} className={styles.over} />
      <div className={styles.tools}>
        <MapSelect stage={stage} />
        <MapZoom stage={stage} className={styles.zoom ?? ''} />
        {what?.length === 0 ? null : <MapMarkMenu marks={marks} what={what} className={styles.marks ?? ''} />}
        <MapFloors stage={stage} className={styles.floors ?? ''} />
      </div>
      <MapAreaTool area={area} className={styles.area ?? ''} />
    </MapView>
  );
}
