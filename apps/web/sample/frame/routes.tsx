// 自分のルートの画面（src/screens/routes/）の、確かめ用の外側：画面は本物で、地図の絵だけが作り物。
import { type ReactNode, useEffect } from 'react';
import { useDevice } from '../../src/app/device.tsx';
import { PlaceOn } from '../../src/screens/routes/place.tsx';
import { useHalf } from '../../src/workspace/workspace.tsx';
import { SampleMaps } from '../map.tsx';

const maps = new SampleMaps(0);
export const RoutesPlace = ({ children }: { children: ReactNode }) => (
  <PlaceOn maps={maps}>
    <Hand />
    {children}
  </PlaceOn>
);
/** 確かめが、地図と、端末の保存を触る口。 */
function Hand() {
  const { side, work } = useHalf();
  const { records, sync } = useDevice();
  useEffect(() => {
    Object.assign(window, { records, sync });
  }, [records, sync]);
  useEffect(() => {
    if (side) Object.assign(window, { sampleMap: { maps, ...side, work } });
  }, [side, work]);
  return null;
}
