import type { MapId, Route, RouteId, RouteStop } from '@eliterundb/domain';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { ROUTE_COLOR } from '../../map/route-paint.ts';
import { isInSight, isTaken, legsOf, nameTrouble, spreadWord, whenHere } from './says.ts';

const at = (map: string, x = 0, floor: string | null = null) => ({ map: map as MapId, floor, x, y: 0 }) as RouteStop['at'];
const warp = (map: string, name: string | null = null): RouteStop => ({ kind: 'warp', warp: 'w', at: at(map), name }) as RouteStop;
const enemy = (plannedCount: number, name: string | null = null, map = '1', floor: string | null = null): RouteStop => ({ kind: 'enemyGroup', at: at(map, plannedCount, floor), name, plannedCount }) as RouteStop;
const via = (): RouteStop => ({ kind: 'via', at: at('1') }) as RouteStop;

it('行程の行：ワープの名前（無ければ、区間の番号）・合計・敵地点ごとの数。曲がり目は、敵地点の番号に数えない', () => {
  const [first, second] = legsOf([warp('1', '北の入口'), enemy(12, '橋'), via(), enemy(9), warp('1'), enemy(5)]);
  expect([first?.name, first?.plannedCount, first?.counts]).toEqual(['北の入口', 21, [12, 9]]);
  expect(first?.stops.map(({ nth, name, count }) => [nth, name, count])).toEqual([[null, '北の入口', null], [1, '橋', 12], [null, '曲がり目', null], [2, '敵地点2', 9]]);
  expect([second?.name, second?.stops[0]?.name]).toEqual(['区間2', 'ワープ']);
});

it('行程の行：点の番号は、列の番号', () => {
  expect(legsOf([enemy(1), warp('1'), enemy(5), via(), warp('1')]).map(({ stops }) => stops.map(({ at }) => at))).toEqual([[0], [1, 2, 3], [4]]);
});

it('行程の行：はじめのワープが無くても、区間1。点が無ければ、行も無い', () => {
  expect(legsOf([enemy(3), enemy(4)]).map(({ segment, name, counts }) => [segment, name, counts])).toEqual([[0, '区間1', [3, 4]]]);
  expect(legsOf([])).toEqual([]);
});

it('行程の行：地図が替わった区間だけ、地図を言う', () => {
  expect(legsOf([warp('1'), warp('2'), warp('2'), warp('1')]).map(({ map }) => map)).toEqual([null, '2', null, '1']);
});

it('通る地図と階は、2つ以上のときだけ。名前が1つでも分からなければ、数で言う', () => {
  const names = [{ id: '1', name: '地上' }, { id: '2', name: '深い所' }] as never;
  const two = [warp('1'), warp('2')];
  expect(spreadWord([warp('1'), enemy(1)], names)).toBeNull();
  expect(spreadWord([], names)).toBeNull();
  expect(spreadWord(two, names)).toBe('地上・深い所');
  expect(spreadWord(two, [])).toBe('2つの地図');
  expect(spreadWord([warp('1'), enemy(1, null, '1', 'b1')], names)).toBe('2つの階');
  expect(spreadWord([...two, enemy(1, null, '2', 'b1')], names)).toBe('地上・深い所 · 3つの階');
});

it('名前：空・長すぎ・使えない字を言う。80字は、よい（絵文字も1字）', () => {
  expect([nameTrouble(''), nameTrouble('あ'), nameTrouble('𠮷'.repeat(80))]).toEqual(['名前を入れてください', null, null]);
  expect(nameTrouble('あ'.repeat(81))).toBe('80文字までにしてください');
  expect(nameTrouble('a\u0000b')).toBe('使えない文字が入っています');
});

it('同じ名前は、ほかのルートとだけ、くらべる', () => {
  const routes = [{ id: 'a', name: 'あ' }, { id: 'b', name: 'い' }] as unknown as Route[];
  expect([isTaken(routes, 'a' as RouteId, 'あ'), isTaken(routes, 'a' as RouteId, 'い'), isTaken(routes, 'a' as RouteId, 'う')]).toEqual([false, true, false]);
});

it('見えているか：同じ地図の、見えている範囲の中に、1つでもあれば', () => {
  const look = { map: '1' as MapId, box: [0, -1, 10, 1] as const };
  expect([isInSight([enemy(50), enemy(5)], look as never), isInSight([enemy(50)], look as never), isInSight([enemy(5, null, '2')], look as never), isInSight([], look as never)]).toEqual([true, false, false, false]);
  const box = (...sides: [number, number, number, number]) => isInSight([enemy(5)], { map: '1' as MapId, box: sides });
  expect([box(0, -1, 10, 1), box(6, -1, 10, 1), box(0, -1, 4, 1), box(0, 1, 10, 2), box(0, -2, 10, -1)]).toEqual([true, false, false, false, false]);
});

it('見えているか：点が1つも無くても、線が通っていれば', () => {
  const look = { map: '1' as MapId, box: [4, -1, 6, 1] as const };
  expect([isInSight([enemy(0), enemy(10)], look), isInSight([enemy(0), enemy(3)], look)]).toEqual([true, false]);
  // ほかの地図へ飛ぶ所に、線は無い。
  expect(isInSight([enemy(0), enemy(10, null, '2'), enemy(0)], look)).toBe(false);
});

it('受け取れない訳：つながれば出る・ログインが要る・アカウントの画面で見る', () => {
  expect((['offline', 'busy', 'stalled', 'signed-out', 'unlinked', 'store'] as const).map(whenHere)).toEqual([...Array(3).fill('つながると、ここに出ます。'), 'ログインすると、ここに出ます。', ...Array(2).fill('訳は、アカウントの画面で分かります。')]);
});

it('行程の印の色は、地図の線の色と同じ', () => {
  expect(readFileSync(new URL('./routes.module.css', import.meta.url), 'utf8')).toContain(`--route: ${ROUTE_COLOR};`);
});
