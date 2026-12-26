import type { MapFloors } from '@eliterundb/domain';
import { expect, it } from 'vitest';
import { floorLabel, placeNear, placesOf } from './floors.ts';
import type { Box, View } from './view.ts';

// 階のある場所の、選び方（DK-0177）。

const floor = (id: string, name: string, short: string, box: Box | null) => ({ id, name, short, picture: null, box });
const PLACES = placesOf({
  groups: [
    { id: '1', floors: [floor('10', '試験の駅_B1', 'B1', [0, 0, 100, 100]), floor('11', '試験の駅_B2', 'B2', [-50, 20, 80, 160]), floor('12', '', '', null)] },
    { id: '2', floors: [floor('20', '小さな部屋', '', [20, 20, 60, 60])] },
    { id: '3', floors: [floor('30', '場所の分からない所_B1', 'B1', null)] },
    { id: '4', floors: [floor('40', 'となり_1F', '1F', [400, 0, 500, 100])] },
  ],
} as unknown as MapFloors);
const near = (x: number, y: number, zoom: number, picked = PLACES[9] ?? null) => {
  const half = 500 / 2 ** zoom;
  const view: View = { x, y, zoom };
  return placeNear(PLACES, view, [x - half, y - half, x + half, y + half], picked)?.id ?? null;
};

it('場所の名前から階を除き、枠は、階の全部を囲む。枠の1つも無い場所は、読まない', () => {
  expect(PLACES.map(({ id, name, box }) => [id, name, box])).toEqual([['1', '試験の駅', [-50, 0, 100, 160]], ['2', '小さな部屋', [20, 20, 60, 60]], ['4', 'となり', [400, 0, 500, 100]]]);
  expect(PLACES[0]?.floors.map(floorLabel)).toEqual(['B1', 'B2', '3つめ']);
});
it('真ん中を含む、いちばん狭い場所。無ければ、いちばん近い場所', () => {
  // (25, 59) は、広いほうの真ん中に、近い。
  expect([near(25, 59, 2), near(90, 90, 2), near(230, 50, 1), near(360, 50, 1)]).toEqual(['2', '1', '1', '4']);
});
it('小さくしか見えないときと、見えていないときは、出さない', () => {
  expect([near(40, 40, 1), near(40, 40, 0), near(40, 40, -1), near(2000, 0, 0)]).toEqual(['1', '1', null, null]);
});
it('階を選んである場所は、少しでも見えているあいだ、出したまま', () => {
  const [station = null] = PLACES;
  expect([near(40, 40, 2, station), near(450, 50, 0, station), near(40, 40, -5, station), near(5000, 0, 0, station)]).toEqual(['1', '1', '1', null]);
});
