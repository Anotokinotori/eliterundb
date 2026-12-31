// ルートの見本（DK-0185）：/sample/?map&route。画面の代わりに、点の列を持ち、直した値を受け取って、渡し直す。
//
// 場所の空いた所（map-marks.tsx の `CLEAR`）に、1つずつの形を、決まった所に置く。`&route=many`：敵地点 150・区間 40（重さと、混み合い）。`/sample/?map&pictures`：絵1枚ずつの一覧。
import type { RouteStop } from '@eliterundb/domain';
import { useEffect, useState } from 'react';
import { type MapRoute, type MapStage, RoutePicture, type RoutePictures, RouteStopTool, useMapRoute } from '../src/map/index.ts';
import { randomOf } from '../src/map/fakes.ts';
import { Board } from '../src/ui/board.tsx';

const at = (x: number, y: number, floor: string | null = null, map = '1') => ({ map, floor, x, y });
const warp = (id: string, where: ReturnType<typeof at>, name: string | null = null) => ({ kind: 'warp', warp: id, at: where, name });
const group = (where: ReturnType<typeof at>, plannedCount: number, name: string | null = null) => ({ kind: 'enemyGroup', at: where, name, plannedCount });
const via = (where: ReturnType<typeof at>) => ({ kind: 'via', at: where });

/** 区間1：曲がり目。2：0 と 999。3：3桁。4：ほかの地図。5：いまの地図に無いワープ。6：地下の階。7：1と同じワープから。 */
export const STOPS = [
  warp('a', at(-3000, 2000), '試験の広場'),
  group(at(-2820, 2200), 4, '門の前'),
  via(at(-2700, 2380)),
  group(at(-2480, 2300), 12),
  warp('b', at(-2700, 2000)),
  group(at(-2400, 1820), 0),
  group(at(-2250, 1600), 999),
  warp('c', at(-3300, 2000), '試験の戸口'),
  group(at(-3520, 1700), 120),
  warp('a', at(-3000, 2000, null, '3'), '別の地図の広場'),
  group(at(-2800, 2100, null, '3'), 6),
  warp('gone', at(-3700, 2700)),
  group(at(-3500, 2500), 8),
  warp('below', at(-100, 250, '10')),
  group(at(-60, 330, '10'), 3),
  warp('a', at(-3000, 2000)),
  group(at(-3150, 1600), 7),
] as unknown as RouteStop[];
/** もとにした、ほかのルート。 */
const OTHER = [warp('a', at(-3000, 2000)), group(at(-2900, 2300), 5), group(at(-2500, 2500), 9), warp('c', at(-3300, 2000)), group(at(-3300, 1700), 9), group(at(-3000, 1500), 9)] as unknown as RouteStop[];

/** 陸のあたりに、まんべんなく。1つの区間は、ワープから、少しずつ歩く。 */
function manyStops(): RouteStop[] {
  const random = randomOf(7);
  const stops: unknown[] = [];
  for (let segment = 0; segment < 40; segment++) {
    let [x, y] = [-6500 + random() * 13000, -2000 + random() * 11000];
    stops.push(warp(`many${segment}`, at(x, y)));
    for (let one = 0; one < (segment % 4 === 3 ? 3 : 4); one++) {
      [x, y] = [x + (random() - 0.5) * 500, y + (random() - 0.5) * 500];
      stops.push(group(at(x, y), Math.floor(random() * 20)));
    }
  }
  return stops as RouteStop[];
}

const QUERY = new URLSearchParams(location.search);
export function RoutePanel({ stage, route }: { stage: MapStage; route: MapRoute }) {
  const { stops, chosen, mode, moving } = useMapRoute(route);
  const [said, setSaid] = useState('');
  useEffect(() => {
    const [first, range] = [QUERY.get('route') === 'many' ? manyStops() : STOPS, QUERY.get('range')?.split('-').map(Number)];
    route.show({ stops: first, range: range === undefined ? null : { first: range[0] ?? 0, last: range[1] ?? range[0] ?? 0 }, others: QUERY.has('other') ? [OTHER] : [], mode: (QUERY.get('mode') ?? 'look') as typeof mode });
    const stops_ = [
      route.onPress((hit) => {
        setSaid(`${hit.kind === 'stop' ? '地点' : '線'} ${hit.at} 区間${hit.segment + 1}`);
        if (hit.kind === 'stop') route.show({ chosen: hit.at });
      }),
      route.onEdit((edit) => {
        const all = [...route.shown().stops];
        const one = all[edit.stop];
        if (one === undefined) return;
        setSaid(edit.kind === 'move' ? `動かした ${edit.stop} ${edit.at.x}, ${edit.at.y}` : `数 ${edit.stop} ${edit.count}`);
        all[edit.stop] = (edit.kind === 'move' ? { ...one, at: edit.at } : { ...one, plannedCount: edit.count }) as RouteStop;
        route.show({ stops: all, chosen: edit.stop });
      }),
      stage.onPress(({ spot, hit }) => {
        if (hit !== null) return;
        const { stops: had, mode: how } = route.shown();
        setSaid('地面');
        if (how !== 'place') return route.show({ chosen: null });
        // どこを押しても、置ける。
        route.show({ stops: [...had, group(at(Math.round(spot.x), Math.round(spot.y)), 1) as unknown as RouteStop], chosen: had.length });
      }),
    ];
    return () => {
      for (const stop of stops_) stop();
    };
  }, [stage, route]);
  return (
    <>
      <RouteStopTool route={route} />
      <div data-testid="route" className="absolute bottom-3 left-3">
        <Board label="見本のルート" className="p-3">
          <p data-testid="said">{said || 'まだ何もしていない'}</p>
          <p>
            点 {stops.length}・選んだ地点 {chosen ?? 'なし'}・{mode}
            {moving === null ? null : '・引っ張っている'}
          </p>
        </Board>
      </div>
    </>
  );
}

const FIRST = { first: 0, last: 0 };
/** ルートの絵の一覧：全体・区間1つ・小さな絵が 48（はじめは全体、あとは区間1つずつ）。 */
export function RoutePicturesPage({ pictures }: { pictures: RoutePictures }) {
  const [many] = useState(manyStops);
  return (
    <main className="wrap-page flex flex-col gap-6 py-6">
      <h1>ルートの絵</h1>
      <RoutePicture pictures={pictures} stops={STOPS} label="ルートの全体" className="h-80 w-full" />
      <RoutePicture pictures={pictures} stops={STOPS} range={FIRST} label="区間1" className="size-60" />
      <ul data-testid="pictures" className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {Array.from({ length: 48 }, (_, one) => (
          <li key={one} className="flex flex-col gap-1">
            <RoutePicture pictures={pictures} stops={one === 0 ? STOPS : many} range={one === 0 ? null : { first: one % 40, last: one % 40 }} label="" className="h-30 w-full" />
            {one === 0 ? '全体' : `区間 ${(one % 40) + 1}`}
          </li>
        ))}
      </ul>
    </main>
  );
}
