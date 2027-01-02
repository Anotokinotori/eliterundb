import { type MapWarp, type RouteStop, startWork, removeStops, setPlannedCount } from '@eliterundb/domain';
import { expect, it } from 'vitest';
import { WHOLE } from '../../workspace/route-pick.ts';
import { changedPlace, changeWord, countOf, eraseWord, pickOf, printOf, shortName, sizeWord, slotOf, spanOf, viasOf, warpWord } from './edit-says.ts';

const at = (x: number, map = '1', floor: string | null = null) => ({ map, floor, x, y: 0 }) as RouteStop['at'];
const warp = (x = 0, name: string | null = null): RouteStop => ({ kind: 'warp', warp: 'w', at: at(x), name }) as RouteStop;
const enemy = (x = 0, plannedCount = 1, name: string | null = null): RouteStop => ({ kind: 'enemyGroup', at: at(x), name, plannedCount }) as RouteStop;
const via = (x = 0): RouteStop => ({ kind: 'via', at: at(x) }) as RouteStop;
/** 区間1：ワープ・敵・曲がり目・曲がり目・敵。区間2：ワープ・敵。 */
const setCount = (stops: readonly RouteStop[], at: number, count: number) => stops.map((stop, i) => (i === at ? { ...stop, plannedCount: count } : stop)) as RouteStop[];
const STOPS = [warp(0, '北の入口'), enemy(1, 4), via(2), via(3), enemy(4, 5, '橋'), warp(5), enemy(6)];

it('短い呼び名：名前があれば、名前。敵地点の番号は、曲がり目を数えない', () => {
  expect(STOPS.map((_, i) => shortName(STOPS, i))).toEqual(['区間1の「北の入口」', '区間1の敵地点1', '区間1の曲がり目', '区間1の曲がり目', '区間1の「橋」', '区間2のワープ', '区間2の敵地点1']);
  expect(shortName([...STOPS, enemy(7)], 7)).toBe('区間2の敵地点2');
  expect([shortName([enemy(0, 1, 'あ'.repeat(30))], 0), shortName(STOPS, 99)]).toEqual([`区間1の「${'あ'.repeat(14)}…」`, '']);
});

it('次に置く所：選んでいる地点のつぎ。区間なら、その終わり。何も選んでいなければ、ルートの終わり', () => {
  expect([slotOf({ kind: 'stop', at: 1 }, STOPS), slotOf({ kind: 'legs', first: 0, last: 0 }, STOPS), slotOf({ kind: 'legs', first: 0, last: 1 }, STOPS), slotOf(WHOLE, STOPS), slotOf(WHOLE, [])]).toEqual([2, 5, 7, 7, 0]);
});

it('選びと、点の範囲は、行って戻れる。1点の区間は、地点になる', () => {
  for (const pick of [WHOLE, { kind: 'stop', at: 4 }, { kind: 'legs', first: 0, last: 1 }, { kind: 'legs', first: 1, last: 1 }] as const) expect(pickOf(spanOf(pick, STOPS), STOPS)).toEqual(pick);
  expect(pickOf(spanOf({ kind: 'legs', first: 1, last: 1 }, [warp(), warp()]), [warp(), warp()])).toEqual({ kind: 'stop', at: 1 });
  expect(pickOf({ first: 9, last: 9 }, STOPS)).toEqual(WHOLE);
});

it('消す操作の名前は、一緒に消える曲がり目も言う', () => {
  expect([viasOf(STOPS, 4), viasOf(STOPS, 3), viasOf(STOPS, 1)]).toEqual([2, 0, 0]);
  expect([eraseWord(STOPS, 4), eraseWord(STOPS, 1), eraseWord(STOPS, 2)]).toEqual(['区間1の「橋」を消す（曲がり目2つも）', '区間1の敵地点1を消す', '区間1の曲がり目を消す']);
});

it('したことの言葉：足す・消す・数・動かす', () => {
  const removed = removeStops(startWork(STOPS), { first: 4, last: 4 });
  const counted = setPlannedCount(startWork(STOPS), 1, 9);
  if (!removed.has || !counted.has) throw new Error('直せない');
  expect(changeWord(STOPS, removed.value.stops)).toBe('区間1の「橋」を消す（曲がり目2つも）');
  expect(changeWord(removed.value.stops, STOPS)).toBe('区間1の「橋」を足す');
  expect(changeWord(STOPS, counted.value.stops)).toBe('区間1の敵地点1の数を4から9にする');
  const moved = STOPS.with(5, warp(50));
  expect([changeWord(STOPS, moved), changeWord(STOPS, [...STOPS].reverse())]).toEqual(['区間2のワープを動かす', '直したこと']);
});

it('違う所の場所：いまの姿にあれば、そこ。消えたなら、消える前の所', () => {
  expect(changedPlace(STOPS, [...STOPS, enemy(9)])).toEqual({ map: '1', box: [9, 0, 9, 0], floor: null });
  expect(changedPlace(STOPS, STOPS.slice(0, 5))).toEqual({ map: '1', box: [5, 0, 6, 0], floor: null });
  expect(changedPlace(STOPS, STOPS)).toBeNull();
  // 2つの地図にまたがって変わったら、はじめのほうの地図だけ。
  const far: RouteStop = { ...enemy(900), at: at(900, '2') };
  expect(changedPlace(STOPS, [...STOPS, enemy(9), far])).toEqual({ map: '1', box: [9, 0, 9, 0], floor: null });
});

it('ワープの名前：地名と種類と、真ん中からの向き', () => {
  const one = (x: number, y: number, place: string | null = '谷'): MapWarp => ({ id: 'w', kind: 'waypoint', x, y, depth: 0, floor: null, place }) as unknown as MapWarp;
  const words = [one(10, 0), one(0, 10), one(-10, 0), one(0, -10), one(10, -10), one(0, 0), one(-5, 5, null)].map((warp) => warpWord(warp, { x: 0, y: 0 }));
  expect(words).toEqual(['谷のワープポイント（右）', '谷のワープポイント（下）', '谷のワープポイント（左）', '谷のワープポイント（上）', '谷のワープポイント（右上）', '谷のワープポイント（真ん中）', 'ワープポイント（左下）']);
});

it('中身の大きさ', () => expect(sizeWord(STOPS)).toBe('2区間・予定10体'));

it('打った数：全角も読み、上限まで。数字が無ければ、替えない', () => expect(['12', '１２', '1234', '1,000', '999', '1.5', '-3', ' 7体', '0', '', '体'].map(countOf)).toEqual([12, 12, 999, 999, 999, 1, 3, 7, 0, null, null]));

it('点の列の印：同じ中身なら、欄の並び順が違っても、同じ。どの欄が違っても、別', () => {
  const turned = STOPS.map((stop) => Object.fromEntries(Object.entries(stop).reverse()) as unknown as RouteStop);
  expect(printOf(turned)).toBe(printOf(STOPS));
  const others = [[], STOPS.slice(1), [...STOPS].reverse(), ...[warp(1, '北の入口'), warp(0, '南の入口'), { ...warp(0, '北の入口'), warp: 'x' } as RouteStop, { ...warp(0, '北の入口'), at: at(0, '2') }, { ...warp(0, '北の入口'), at: at(0, '1', '7') }, enemy(0, 1, '北の入口')].map((first) => [first, ...STOPS.slice(1)]), setCount(STOPS, 1, 5)];
  expect(new Set([STOPS, ...others].map(printOf)).size).toBe(others.length + 1);
});
