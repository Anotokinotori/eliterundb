// 地図の印の見本（DK-0180）：/sample/?map&marks。印 5,000・ワープ 822・割合の付いた場所。どれも、決まった種からの、でたらめ。
// 場所の空いた所（`CLEAR`）に、確かめに使う印だけを、決まった所に置く。
import { MAP_DEPTHS, type MapEnemies, type MapEntry, type MapWarps } from '@eliterundb/domain';
import { useEffect } from 'react';
import { type MapMarks, MapMarkSwitch, type MapStage, MapUseLegend, useMapMarks, useMapShown } from '../src/map/index.ts';
import { randomOf } from '../src/map/fakes.ts';
import type { MapUses } from '../src/map/map-marks.ts';
import type { MarkSource } from '../src/map/map-marks.ts';
import { Board } from '../src/ui/board.tsx';

const HASH = '0123456789abcdef';
const KINDS = 76;
const CLEAR = [-4000, 1000, -2000, 3000] as const;
/** 見本の地図1の、陸のあたり。 */
const LAND = [-7600, -3000, 7600, 10200] as const;
const isClear = ([x, y]: readonly [number, number]): boolean => x > CLEAR[0] && x < CLEAR[2] && y > CLEAR[1] && y < CLEAR[3];
const spots = (count: number, random: () => number): [number, number][] => {
  const all: [number, number][] = [];
  while (all.length < count) {
    const at: [number, number] = [Math.round(LAND[0] + random() * (LAND[2] - LAND[0])), Math.round(LAND[1] + random() * (LAND[3] - LAND[1]))];
    if (!isClear(at)) all.push(at);
  }
  return all;
};

const WARPS = [
  { id: 'a', kind: 'waypoint', x: -3000, y: 2000 },
  { id: 'near', kind: 'waypoint', x: -2985, y: 2000 },
  { id: 'b', kind: 'statue', x: -2700, y: 2000 },
  { id: 'c', kind: 'domain', x: -3300, y: 2000 },
  { id: 'below', kind: 'waypoint', x: -100, y: 250, depth: 'underground', floor: '10', place: '試験の遺跡' },
  { id: 'yard', kind: 'waypoint', x: -250, y: 200 },
  { id: 'pile', kind: 'statue', x: -2600, y: 2800 },
] as const;
/** 地図1の、822 のワープ。地図3には、地図1と同じ場所・同じ番号の1つだけ。ほかの地図には、無い。 */
export function warpsOf(map: string): MapWarps {
  const random = randomOf(1);
  const more = map !== '1' ? [] : spots(822 - WARPS.length, random).map(([x, y], at) => ({ id: `${at}`, kind: at % 20 === 0 ? 'statue' : at % 6 === 0 ? 'domain' : 'waypoint', x, y, depth: MAP_DEPTHS[at % 9 === 0 ? 1 : 0] }));
  const fixed = map === '1' ? WARPS : map === '3' ? WARPS.slice(0, 1) : [];
  return { warps: [...fixed, ...more].map((warp) => ({ depth: 'surface', floor: null, place: `試験の地名${warp.id}`, ...warp })), pictures: { waypoint: `/pictures/waypoint-${HASH}.webp`, statue: `/pictures/statue-${HASH}.webp`, domain: `/pictures/domain-${HASH}.webp` } } as unknown as MapWarps;
}

/**
 * 5つずつ固まった、敵の印。1つめの種類には、確かめに使うもの（離れた1つ・同じ場所の7つ・地下の1つと、その地上・神像と同じ場所の1つ）が、混ざる。
 * `version` が上がると、いちばん前に、種類が1つ増える（あとの種類の順番が、ずれる）。
 */
export function enemiesOf(version: number): MapEnemies {
  const random = randomOf(2);
  const camps = spots(1000, random).flatMap(([x, y]) => Array.from({ length: 5 }, () => ({ kind: Math.floor(random() * KINDS), at: [x + Math.round(random() * 40), y + Math.round(random() * 40)] })));
  const marks = (kind: number): unknown[] => (kind === 0 ? [[-3000, 2400], ...Array.from({ length: 7 }, () => [-2200, 1300]), [-150, 300, 1, '10'], [-150, 200], [-2600, 2800]] : []);
  const kinds = Array.from({ length: KINDS }, (_, kind) => ({ id: `${kind}`, name: `試験の敵${kind}`, elite: true, picture: kind === KINDS - 1 ? null : `/pictures/enemy${kind}-${HASH}.webp`, marks: [...marks(kind), ...camps.filter((one) => one.kind === kind).map(({ at }) => at)] }));
  const added = { id: 'new', name: '試験の、新しい敵', elite: true, picture: `/pictures/enemy90-${HASH}.webp`, marks: [[-3200, 2400]] };
  return { kinds: version > 1 ? [added, ...kinds] : kinds } as unknown as MapEnemies;
}

/** 種類の絵（その場で描く）。ワープは、種類ごとの色の丸。敵は、色の面と番号。ほかの道なら null。 */
export function iconOf(path: string): ((pen: CanvasRenderingContext2D) => void) | null {
  const [, name = ''] = /^\/pictures\/([a-z]+\d*)-/.exec(path) ?? [];
  const hue = { waypoint: 180, statue: 210, domain: 20 }[name];
  if (hue === undefined && !name.startsWith('enemy')) return null;
  return (pen) => {
    pen.canvas.width = pen.canvas.height = 128;
    pen.fillStyle = `hsl(${hue ?? Number(name.slice(5)) * 47} 70% 50%)`; /* 規格外：見本の絵 */
    pen.beginPath();
    if (hue === undefined) pen.rect(0, 0, 128, 128);
    else pen.arc(64, 64, 60, 0, 7);
    pen.fill();
    pen.fillStyle = 'white'; /* 規格外：見本の絵 */
    pen.font = '64px sans-serif';
    pen.textAlign = 'center';
    pen.fillText(hue === undefined ? name.slice(5) : '', 64, 86);
  };
}

/** 割合の付いた、ワープと場所。値は、その場で作る。`&few`：人が少ない。 */
async function usesFor(maps: MarkSource, map: MapEntry): Promise<MapUses> {
  if (new URLSearchParams(location.search).has('few')) return { map: map.id, warps: { has: false, why: 'few' }, places: { has: false, why: 'few' } };
  const [warps, enemies] = await Promise.all([maps.warps(map), maps.enemies(map)]);
  const random = randomOf(3);
  const known: Record<string, number> = { a: 0.62, b: 0.3, c: 0.12, below: 0.05 };
  const byShare = <T extends { share: number }>(all: T[]): T[] => all.sort((a, b) => b.share - a.share);
  const share = (): number => Math.round(random() ** 4 * 900) / 1000 + 0.001;
  const used = byShare((warps.type === 'ok' ? warps.value.warps : []).flatMap(({ id }) => (id === 'near' || (known[id] === undefined && random() > 0.4) ? [] : [{ what: id, share: known[id] ?? share(), people: 1 }])));
  const fixed = [[-3000, 1600, 0.7], [-2985, 1610, 0.4], [-2700, 1600, 0.3], [-3300, 1600, 0.05], [-2600, 2800, 0.95], [-20, 330, 0.95, '10'], [-250, 330, 0.95]] as const;
  const marks = (enemies.type === 'ok' ? enemies.value.kinds : []).flatMap((kind) => kind.marks).filter(([x, y]) => !isClear([x, y]));
  const places = marks.filter(() => random() < 0.12).map(([x, y]) => ({ what: { map: map.id, floor: null, x: x + 6, y: y - 6 }, share: share(), people: 1 }));
  const all = byShare([...places, ...(map.id === '1' ? fixed.map(([x, y, of, floor = null]) => ({ what: { map: map.id, floor, x, y }, share: of, people: 9 })) : [])]);
  return { map: map.id, warps: { has: true, value: { people: 42, uses: used } }, places: { has: true, value: { people: 42, uses: all } } } as unknown as MapUses;
}

/** 切り替えと凡例。割合は、出すときにだけ作る。 */
export function MarkPanel({ stage, maps, marks }: { stage: MapStage; maps: MarkSource; marks: MapMarks }) {
  const { map } = useMapShown(stage);
  const { show, uses } = useMapMarks(marks);
  const isWanted = map !== null && (show.uses || show.places) && uses?.map !== map.id;
  useEffect(() => {
    if (map === null || !isWanted) return undefined;
    let isOn = true;
    void usesFor(maps, map).then((made) => {
      if (isOn) marks.use(made);
    });
    return () => void (isOn = false);
  }, [map, maps, marks, isWanted]);
  return (
    <div data-testid="marks" className="absolute bottom-3 left-3 w-90 max-w-11/12">
      <Board label="地図の印" className="flex flex-col gap-3 p-3">
        <MapMarkSwitch marks={marks} />
        <MapUseLegend marks={marks} />
      </Board>
    </div>
  );
}
