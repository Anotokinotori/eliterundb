import type { ReactNode } from 'react';
import { useDevice } from '../../app/device.tsx';
import type { WorkMaps, WorkMarks } from '../../workspace/map-side.tsx';
import { Workspace } from '../../workspace/workspace.tsx';

/** 見るあいだは、自分の線だけを出す（ワープの印は、地図を埋める）。線の上のワープは、線の側が描く。 */
const MARKS: WorkMarks = { what: ['waypoint', 'statue', 'domain', 'enemies', 'places'], first: { waypoint: false, statue: false, domain: false } };

/** 自分のルートの画面の、外側（DK-0214）。一覧・見る・作る・直すのあいだ、地図と板は、そのまま残る。 */
export function OwnRoutesPlace({ children }: { children: ReactNode }) {
  return <PlaceOn maps={useDevice().maps}>{children}</PlaceOn>;
}
/** 地図のデータの口を、渡す形（見本が使う）。 */
export function PlaceOn({ maps, children }: { maps: WorkMaps; children: ReactNode }) {
  return (
    <Workspace maps={maps} marks={MARKS}>
      {children}
    </Workspace>
  );
}
