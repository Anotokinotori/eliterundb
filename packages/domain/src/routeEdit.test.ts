import { describe, expect, it } from 'vitest';
import type { MapPosition } from './map.ts';
import { plannedTotal, ROUTE_LIMITS, routeSegments, routeStopsSchema, type RouteStop } from './route.ts';
import {
  addStop,
  bringStops,
  chooseStops,
  moveStops,
  nameStop,
  placeStop,
  removeStops,
  replaceStops,
  sameStops,
  setPlannedCount,
  settleSeam,
  startWork,
  type EditedRoute,
  type StopsEdit,
  type RouteWork,
  type StopSpan,
} from './routeEdit.ts';
import { lay, names, seeded, type Random } from './testing.ts';

const span = (first: number, last = first): StopSpan => ({ first, last });
/** 直せた答え。 */
function done(edit: StopsEdit): EditedRoute {
  if (!edit.has) throw new Error(edit.why);
  return edit.value;
}
/** 名前で、範囲を選んだ、はじめの姿。`[a b]` の中が、選んだ範囲。 */
function work(text: string): RouteWork {
  const words = text.split(' ');
  const first = words.findIndex((word) => word.startsWith('['));
  const last = words.findIndex((word) => word.endsWith(']'));
  const start = startWork(lay(text.replaceAll(/[[\]]/g, '')));
  return first < 0 ? start : { ...start, chosen: span(first, last) };
}
/** 姿を、字にする：選んだ範囲は `[ ]`、継ぎ目は `|`。 */
function look({ stops, chosen, seams }: RouteWork): string {
  return names(stops)
    .split(' ')
    .map((word, at) => `${chosen?.first === at ? '[' : ''}${word}${chosen?.last === at ? ']' : ''}${seams.includes(at) ? ' |' : ''}`)
    .join(' ');
}
const one = (text: string): RouteStop => lay(text)[0] as RouteStop;

describe('手で、点を足す', () => {
  it('言われた番号の前に入り、終わりにも足せる。継ぎ目は、できない', () => {
    expect(look(done(addStop(work('W a b'), 1, one('x'))))).toBe('W x a b');
    const last = done(addStop(work('W a b'), 3, one('x')));
    expect([look(last), last.touched]).toEqual(['W a b x', span(3)]);
    expect(look(done(addStop(work(''), 0, one('x'))))).toBe('x');
  });
  it('通る所の途中にも、そのまま入る', () => {
    expect(look(done(addStop(work('a .1 .2 b'), 3, one('x'))))).toBe('a .1 .2 x b');
    expect(look(done(addStop(work('a .1 .2 b'), 2, one('x'))))).toBe('a .1 x .2 b');
  });
  it('選んでいる範囲は、前に足せばずれ、中に足せば広がり、すぐ前とすぐ後ろは、入らない', () => {
    expect([0, 1, 2, 3].map((before) => look(done(addStop(work('W [a b] c'), before, one('x')))))).toEqual(['x W [a b] c', 'W x [a b] c', 'W [a x b] c', 'W [a b] x c']);
  });
  it('足した点は、写し', () => {
    const stop = one('x:3');
    const { stops } = done(addStop(work('a'), 1, stop));
    (stop as { plannedCount: number }).plannedCount = 9;
    expect(stops[1]).toMatchObject({ plannedCount: 3 });
  });
  it('継ぎ目に足せば、その継ぎ目は無くなる', () => {
    const moved = done(moveStops(work('a b c d'), span(0), 3));
    expect(look(moved)).toBe('b c | a | d');
    expect(look(done(addStop(moved, 2, one('.1'))))).toBe('b c .1 a | d');
  });
});

describe('並べ替え', () => {
  it('前へも、後ろへも動き、行き先と、新しくとなり合った所が分かる', () => {
    const later = done(moveStops(work('W a [b] c d'), span(2), 4));
    expect([look(later), later.touched]).toEqual(['W a | c | [b] | d', span(3)]);
    const sooner = done(moveStops(work('W a b [c d]'), span(3, 4), 1));
    expect([look(sooner), sooner.touched]).toEqual(['W | [c d] | a b', span(1, 2)]);
    expect(look(done(moveStops(work('W a b'), span(1), 3)))).toBe('W | b | a');
  });
  it('ワープの境目をまたぐと、点が、ほかの区間に入る。ワープも動かせる', () => {
    const over = done(moveStops(work('W a:2 b:3 V c:4'), span(2), 4));
    expect(look(over)).toBe('W a V | b | c');
    expect(routeSegments(over.stops).map(({ plannedCount }) => plannedCount)).toEqual([2, 7]);
    expect(look(done(moveStops(work('W a V b'), span(2), 1)))).toBe('W V | a | b');
    expect(look(done(moveStops(work('W a V b X c'), span(2, 3), 6)))).toBe('W a X c V b');
  });
  it('点の前の通る所は、一緒に動く。次の点の通る所は、残る', () => {
    expect(look(done(moveStops(work('W .1 .2 [a] .3 b c'), span(3), 6)))).toBe('W | .3 b | .1 .2 [a] | c');
  });
  it('行き先の点に付く通る所の、前に入る', () => {
    const edit = done(moveStops(work('a .1 b .2 .3 c'), span(2), 5));
    expect([look(edit), edit.touched]).toEqual(['a .1 b .2 .3 c', span(2)]);
    expect(look(done(moveStops(work('a b .2 .3 c'), span(0), 4)))).toBe('b | a | .2 .3 c');
    expect(look(done(moveStops(work('a b .2 .3 c'), span(0), 3)))).toBe('b .2 | a | .3 c');
  });
  it('通る所で始まる範囲は、言われたとおりに動く。通る所だけなら、継ぎ目にしない', () => {
    expect(look(done(moveStops(work('a .1 .2 b c'), span(2, 3), 5)))).toBe('a .1 | c | .2 b');
    expect(look(done(moveStops(work('a .1 .2 b c'), span(1), 3)))).toBe('a .2 .1 b c');
  });
  it('その範囲の中と、すぐとなりへは、動かない', () => {
    for (const before of [1, 2, 3, 4]) {
      const edit = done(moveStops(work('a .1 b c d'), span(2, 3), before));
      expect([look(edit), edit.touched]).toEqual(['a .1 b c d', span(2, 3)]);
      expect(done(moveStops(edit, span(2, 3), before)).stops).toBe(edit.stops);
    }
  });
  it('通る所で始まる範囲も、その中と、すぐとなりへは、動かない', () => {
    for (const before of [2, 3, 4]) {
      const edit = done(moveStops(work('a .1 .2 b c'), span(2, 3), before));
      expect([look(edit), edit.touched]).toEqual(['a .1 .2 b c', span(2, 3)]);
    }
    expect(look(done(moveStops(work('a .1 .2 b c'), span(2, 3), 1)))).toBe('a | .2 b | .1 | c');
  });
  it('触った範囲は、頼まれた点だけ（付いてきた通る所は、入らない）', () => {
    expect(done(moveStops(work('W .1 .2 a b c'), span(3), 5)).touched).toEqual(span(4));
    expect(done(moveStops(work('W b c .1 .2 a'), span(5), 1)).touched).toEqual(span(3));
  });
  it('終わりの、行き先の無い通る所は、そのまま残る', () => {
    expect(look(done(moveStops(work('a b .1'), span(0), 3)))).toBe('b .1 | a');
  });
  it('動かして、もとの所へ戻せば、継ぎ目は残らない', () => {
    const away = done(moveStops(work('W a .1 b c'), span(3), 5));
    expect(look(away)).toBe('W a | c | .1 b');
    expect(look(done(moveStops(away, span(4), 2)))).toBe('W a .1 b c');
  });
  it('手で足した点も、動かして戻せば、継ぎ目は残らない。場所を動かしたら、残る', () => {
    const made = done(addStop(done(addStop(work('W a'), 2, one('b'))), 3, one('c')));
    const away = done(moveStops(made, span(1), 4));
    expect(look(away)).toBe('W | b c | a');
    expect(look(done(moveStops(away, span(3), 1)))).toBe('W a b c');
    expect(look(done(moveStops(done(placeStop(away, 3, one('z').at)), span(3), 1)))).toBe('W | z | b c');
    expect(look(done(moveStops(done(setPlannedCount(away, 3, 9)), span(3), 1)))).toBe('W a b c');
  });
  it('同じ場所の、ほかの種類の点に替えても、道筋は変わらない。ワープで飛んでいた所は、道筋が無かった所', () => {
    const inPlace = (name: string): RouteStop => ({ kind: 'via', at: one(name).at });
    expect(look(done(replaceStops(work('W a b c'), span(2), [inPlace('b')])))).toBe('W a b c');
    expect(look(done(replaceStops(work('W a V c'), span(2), [inPlace('V')])))).toBe('W a | V c');
  });
  it('離れた2点だけを、覚える', () => {
    expect(done(addStop(work('a b'), 2, one('x'))).apart).toEqual([]);
    expect(done(addStop(work('a b'), 1, one('x'))).apart).toEqual([lay('a b')]);
    expect(done(addStop(work('a V'), 1, one('x'))).apart).toEqual([]);
    // まとめて消した範囲の中どうしは、覚えない。同じ組は、1度だけ。
    expect(done(removeStops(work('a b c d'), span(1, 2))).apart).toEqual([lay('a b'), lay('c d')]);
    const there = (now: RouteWork) => done(moveStops(now, span(0), 2));
    expect(there(there(there(there(work('a b'))))).apart).toEqual([lay('a b')]);
  });
  it('見直していない継ぎ目は、離れて、またとなり合っても、継ぎ目', () => {
    const first = done(moveStops(work('a b c d'), span(0), 2));
    expect(look(first)).toBe('b | a | c d');
    const away = done(moveStops(first, span(1), 4));
    expect(look(away)).toBe('b c d | a');
    expect(look(done(moveStops(away, span(3), 1)))).toBe('b | a | c d');
  });
});

describe('選んでいる範囲の行き先', () => {
  it('範囲の外で動けば、ずれるだけ', () => {
    expect(look(done(moveStops(work('a b [c d] e f'), span(0), 6)))).toBe('b [c d] e f | a');
    expect(look(done(moveStops(work('a b [c d] e f'), span(5), 0)))).toBe('f | a b [c d] e');
  });
  it('範囲の中へ入った点は、範囲に入る', () => {
    expect(names(done(moveStops(work('a [b c] d'), span(3), 2)).stops.slice(1, 4))).toBe('b d c');
    expect(done(moveStops(work('a [b c] d'), span(3), 2)).chosen).toEqual(span(1, 3));
  });
  it('範囲の中で並べ替えても、同じ範囲。外へ出した点だけが、抜ける', () => {
    expect(done(moveStops(work('a [b c d] e'), span(1), 4)).chosen).toEqual(span(1, 3));
    expect(done(moveStops(work('a [b c d] e'), span(1), 5)).chosen).toEqual(span(1, 2));
    expect(done(moveStops(work('a [b c d] e'), span(2), 0)).chosen).toEqual(span(2, 3));
  });
  it('選んだ1点は、どこへ動いても、その点', () => {
    for (let before = 0; before <= 5; before += 1) {
      const { stops, chosen } = done(moveStops(work('a b [c] d e'), span(1, 3), before));
      expect(names(stops.slice(chosen?.first, (chosen?.last ?? -1) + 1))).toBe('c');
    }
  });
  it('消した分は抜け、全部が消えれば、無くなる', () => {
    expect(look(done(removeStops(work('a [b c d] e'), span(0, 1))))).toBe('[c d] e');
    expect(look(done(removeStops(work('a [b c d] e'), span(2))))).toBe('a [b | d] e');
    expect(done(removeStops(work('a [b c] d'), span(1, 2))).chosen).toBeNull();
  });
  it('置き換えたら、代わりに入った点。一部なら、残った点', () => {
    expect(look(done(replaceStops(work('a [b c] d'), span(1, 2), lay('x y z'))))).toBe('a | [x y z] | d');
    expect(look(done(replaceStops(work('a [b c] d'), span(2, 3), lay('x y'))))).toBe('a [b] | x y');
  });
  it('選び直せる。範囲の外は、断る', () => {
    expect(chooseStops(work('a b c'), span(1, 2))).toMatchObject({ has: true, value: { chosen: span(1, 2) } });
    expect(chooseStops(work('a [b] c'), null)).toMatchObject({ has: true, value: { chosen: null } });
    for (const wrong of [span(1, 3), span(2, 1), span(-1, 0), span(0.5, 1)]) expect(chooseStops(work('a b c'), wrong)).toEqual({ has: false, why: 'out-of-range' });
  });
});

describe('消す', () => {
  it('点の前の通る所も消え、となり合った所が、継ぎ目になる', () => {
    const edit = done(removeStops(work('W a .1 .2 b .3 c'), span(4)));
    expect([look(edit), edit.touched]).toEqual(['W a | .3 c', null]);
  });
  it('次がワープなら、継ぎ目は無い。はじめと終わりを消しても、無い', () => {
    expect(look(done(removeStops(work('W a b V c'), span(2))))).toBe('W a V c');
    expect(look(done(removeStops(work('W a b'), span(0))))).toBe('a b');
    expect(look(done(removeStops(work('W a b'), span(2))))).toBe('W a');
    expect(look(done(removeStops(work('W a V b'), span(2))))).toBe('W a | b');
  });
  it('通る所だけを消したら、継ぎ目にしない。点から選んだ範囲は、途中の通る所も消す', () => {
    expect(look(done(removeStops(work('a .1 .2 b'), span(1))))).toBe('a .2 b');
    expect(look(done(removeStops(work('a .1 .2 b'), span(1, 2))))).toBe('a b');
    expect(look(done(removeStops(work('a .1 .2 b c'), span(2, 3))))).toBe('a .1 | c');
  });
  it('手で足した点を消せば、もとの道筋に戻る', () => {
    expect(look(done(removeStops(done(addStop(work('a b'), 1, one('x'))), span(1))))).toBe('a b');
  });
  it('全部消せる', () => {
    expect(done(removeStops(work('W a'), span(0, 1))).stops).toEqual([]);
  });
});

describe('ほかの列から、入れる・置き換える', () => {
  it('入れた点の、両端だけが、継ぎ目になる', () => {
    const edit = done(bringStops(work('W a b'), 2, lay('x .5 y')));
    expect([look(edit), edit.touched]).toEqual(['W a | x .5 y | b', span(2, 4)]);
    expect(look(done(bringStops(work('W a'), 2, lay('V x'))))).toBe('W a V x');
    expect(look(done(bringStops(work(''), 0, lay('V x'))))).toBe('V x');
  });
  it('次の点に付く通る所の、前に入る', () => {
    const edit = done(bringStops(work('a .1 b'), 2, lay('x')));
    expect([look(edit), edit.touched]).toEqual(['a | x | .1 b', span(1)]);
  });
  it('置き換えると、前の点の通る所も、無くなる', () => {
    const edit = done(replaceStops(work('W a .1 b .2 c'), span(3), lay('x y')));
    expect([look(edit), edit.touched]).toEqual(['W a | x y | .2 c', span(2, 3)]);
  });
  it('入れた点は、写し。もとの列を書き換えても、変わらない', () => {
    const from = lay('x:3');
    const { stops } = done(bringStops(work('a'), 1, from));
    (from[0] as { plannedCount: number }).plannedCount = 9;
    expect(stops[1]).toMatchObject({ plannedCount: 3 });
  });
  it('写した範囲は、同じ列の中にも入れられる', () => {
    const { stops } = work('W a b V c');
    expect(look(done(bringStops(startWork(stops), 5, stops.slice(1, 3))))).toBe('W a b V c | a b');
  });
});

describe('点1つを直す', () => {
  const spot: MapPosition = { ...one('q').at, x: 7, y: -3.5 };
  it('敵群と通る所は、場所を動かせる。前後の通る所と、継ぎ目は、そのまま', () => {
    const moved = done(moveStops(work('a b .1 c'), span(0), 2));
    const edit = done(placeStop(moved, 1, spot));
    expect([edit.stops[1], edit.seams, edit.touched]).toEqual([{ ...one('a'), at: spot }, moved.seams, span(1)]);
    expect(edit.stops[2]).toBe(moved.stops[2]);
    expect(done(placeStop(moved, 2, spot)).stops[2]).toEqual({ kind: 'via', at: spot });
  });
  it('予定敵数と名前を直せる', () => {
    expect(done(setPlannedCount(work('W a'), 1, 0)).stops[1]).toMatchObject({ plannedCount: 0 });
    expect(done(nameStop(work('W a'), 1, '橋の下')).stops[1]).toMatchObject({ name: '橋の下' });
    expect(done(nameStop(work('W a'), 0, '北の門')).stops[0]).toMatchObject({ name: '北の門', warp: 'W' });
    expect(done(nameStop(done(nameStop(work('a'), 0, 'x')), 0, null)).stops[0]).toMatchObject({ name: null });
  });
  it('その種類に無い物は、直せない', () => {
    const list = work('W a .1');
    expect([placeStop(list, 0, spot), setPlannedCount(list, 0, 1), setPlannedCount(list, 2, 1), nameStop(list, 2, 'x')]).toEqual(Array(4).fill({ has: false, why: 'other-kind' }));
  });
  it('形に合わない値は、断る', () => {
    const list = work('a');
    const bad = { has: false, why: 'bad-value' };
    expect([-1, 1000, 1.5, Number.NaN].map((count) => setPlannedCount(list, 0, count))).toEqual(Array(4).fill(bad));
    expect(['', ' x', 'x'.repeat(81)].map((name) => nameStop(list, 0, name))).toEqual(Array(3).fill(bad));
    expect(placeStop(list, 0, { ...spot, x: Number.NaN })).toEqual(bad);
    expect(addStop(list, 0, { ...one('a'), plannedCount: -1 } as RouteStop)).toEqual(bad);
    expect(bringStops(list, 0, [one('b'), { ...one('a'), plannedCount: -1 } as RouteStop])).toEqual(bad);
  });
});

describe('できない頼み', () => {
  const out = { has: false, why: 'out-of-range' };
  it('列に無い番号と範囲', () => {
    const list = work('a b');
    for (const wrong of [-1, 2, 0.5, Number.NaN]) {
      expect([placeStop(list, wrong, one('a').at), setPlannedCount(list, wrong, 1), nameStop(list, wrong, null)]).toEqual([out, out, out]);
      expect([removeStops(list, span(0, wrong)), removeStops(list, span(wrong, 1)), replaceStops(list, span(0, wrong), lay('x')), moveStops(list, span(0, wrong), 0)]).toEqual([out, out, out, out]);
    }
    for (const wrong of [-1, 3, 0.5]) expect([addStop(list, wrong, one('x')), bringStops(list, wrong, lay('x')), moveStops(list, span(0), wrong)]).toEqual([out, out, out]);
    expect(removeStops(list, span(1, 0))).toEqual(out);
  });
  it('0 個と、上限を越える数', () => {
    const list = work('a b');
    expect([bringStops(list, 0, []), replaceStops(list, span(0), [])]).toEqual(Array(2).fill({ has: false, why: 'empty' }));
    const many = Array<RouteStop>(ROUTE_LIMITS.stops).fill(one('x'));
    const full = startWork(many);
    const over = { has: false, why: 'too-many' };
    expect([addStop(full, 0, one('a')), bringStops(full, 0, lay('a')), replaceStops(full, span(0), lay('a b')), bringStops(list, 0, many.slice(1))]).toEqual(Array(4).fill(over));
    expect(done(replaceStops(full, span(0), lay('a'))).stops).toHaveLength(ROUTE_LIMITS.stops);
    expect(done(bringStops(list, 0, many.slice(2))).stops).toHaveLength(ROUTE_LIMITS.stops);
    expect(done(addStop(startWork(many.slice(1)), 0, one('a'))).stops).toHaveLength(ROUTE_LIMITS.stops);
  });
});

it('継ぎ目を見直したら、消える。次に直しても、戻らない', () => {
  const moved = done(moveStops(work('a b c d'), span(0), 3));
  const settled = settleSeam(moved, 1);
  expect(look(settled)).toBe('b c a | d');
  expect(look(done(addStop(settled, 0, one('x'))))).toBe('x b c a | d');
});

it('中身が同じかは、点の順・場所・種類・ワープ・数・名前の、全部で見る', () => {
  const list = lay('W a:2 .1');
  expect([sameStops(list, lay('W a:2 .1')), sameStops([], [])]).toEqual([true, true]);
  const others: RouteStop[][] = [lay('W a:2'), lay('W a:2 .1 .1'), lay('a:2 W .1'), lay('W a:3 .1'), lay('W b:2 .1')];
  const change = (at: number, more: object) => list.map((stop, i) => (i === at ? ({ ...stop, ...more } as RouteStop) : stop));
  others.push(change(0, { warp: 'V' }), change(0, { name: 'x' }), change(1, { name: 'x' }), change(2, { at: { ...list[2]?.at, floor: 'f' } }), change(2, { at: { ...list[2]?.at, y: 1 } }), change(2, { at: { ...list[2]?.at, map: 'm' } }));
  // 同じ場所の、ちがう種類。
  others.push(change(2, { kind: 'enemyGroup', name: null, plannedCount: 1 }), change(1, { kind: 'via' }));
  for (const other of others) expect([sameStops(list, other), sameStops(other, list)]).toEqual([false, false]);
});

// ---- でたらめな続き ----
//
// 手本は、別の持ち方：1行が「点と、その前の通る所」。終わりの余った通る所は、点の無い行。並べ替え・消す・入れるは、行の出し入れになる。
// 継ぎ目の手本は、「続き方を知っている2点」の組を、全部覚えておく形。

interface Row {
  way: string[];
  point: string | null;
}
const rowsOf = (list: readonly string[]): Row[] => {
  const rows: Row[] = [];
  let way: string[] = [];
  for (const name of list) {
    if (name.startsWith('.')) way.push(name);
    else {
      rows.push({ way, point: name });
      way = [];
    }
  }
  return way.length === 0 ? rows : [...rows, { way, point: null }];
};
const flat = (rows: readonly Row[]): string[] => rows.flatMap(({ way, point }) => [...way, ...(point === null ? [] : [point])]);
const pairsOf = (list: readonly string[]): string[] => list.slice(1).map((name, i) => `${list[i]}>${name}`);

/** 1回分：でたらめな列から始めて、40 手。手ごとに、手本と見くらべる。 */
function wander(random: Random, seen: Record<string, number>): void {
  let made = 0;
  const fresh = (kind: string): string => `${kind}${(made += 1)}`;
  const word = (): string => fresh(random.pick(['W', '.', '.', 'e', 'e', 'e']));
  let list = Array.from({ length: random.int(0, 14) }, word);
  let now = startWork(lay(list.join(' ')));
  const known = new Set(pairsOf(list));
  for (let step = 0; step < 40; step += 1) {
    const rows = rowsOf(list);
    const points = rows.filter(({ point }) => point !== null).length;
    const total = plannedTotal(now.stops);
    const chosen = list.slice(now.chosen?.first ?? 0, (now.chosen?.last ?? -1) + 1);
    const act = random.pick(points === 0 ? ['add', 'bring'] : ['add', 'add', 'bring', 'move', 'move', 'move', 'remove', 'replace', 'place', 'count', 'choose', 'choose', 'settle']);
    seen[act] = (seen[act] ?? 0) + 1;
    /** 行の番号 → その行の点の番号（行の数なら、列の長さ）。 */
    const at = (row: number): number => (row >= points ? list.length : flat(rows.slice(0, row)).length + (rows[row]?.way.length ?? 0));
    const from = random.int(0, Math.max(points - 1, 0));
    const to = random.int(from, Math.min(from + 3, Math.max(points - 1, 0)));
    const some = Array.from({ length: random.int(1, 3) }, word);
    let next: EditedRoute;
    let wanted = list;
    let gained = 0;
    if (act === 'add') {
      const before = random.int(0, list.length);
      const name = word();
      next = done(addStop(now, before, one(name)));
      wanted = list.toSpliced(before, 0, name);
      for (const pair of pairsOf(wanted)) if (pair.startsWith(`${name}>`) || pair.endsWith(`>${name}`)) known.add(pair);
      gained = name.startsWith('e') ? 1 : 0;
    } else if (act === 'bring') {
      const before = random.int(0, points);
      next = done(bringStops(now, at(before), lay(some.join(' '))));
      wanted = before === points ? [...list, ...some] : flat([...rows.slice(0, before), ...rowsOf(some), ...rows.slice(before)]);
      for (const pair of pairsOf(some)) known.add(pair);
      gained = some.filter((name) => name.startsWith('e')).length;
    } else if (act === 'replace' || act === 'remove') {
      const range = span(at(from), at(to));
      const brought = act === 'replace' ? some : [];
      next = done(act === 'replace' ? replaceStops(now, range, lay(some.join(' '))) : removeStops(now, range));
      wanted = [...flat(rows.slice(0, from)), ...brought, ...flat(rows.slice(to + 1))];
      for (const pair of pairsOf(brought)) known.add(pair);
      gained = brought.filter((name) => name.startsWith('e')).length - rows.slice(from, to + 1).reduce((sum, { point }, i) => sum + (point?.startsWith('e') ? ((now.stops[at(from + i)] as { plannedCount: number }).plannedCount) : 0), 0);
    } else if (act === 'move') {
      const before = random.int(0, points);
      const range = span(at(from), at(to));
      next = done(moveStops(now, range, at(before)));
      const block = rows.slice(from, to + 1);
      if (before < from) wanted = flat([...rows.slice(0, before), ...block, ...rows.slice(before, from), ...rows.slice(to + 1)]);
      else if (before > to + 1) {
        wanted = before === points ? [...flat([...rows.slice(0, from), ...rows.slice(to + 1)]), ...flat(block)] : flat([...rows.slice(0, from), ...rows.slice(to + 1, before), ...block, ...rows.slice(before)]);
      } else if (before === points && rows.length > points) {
        // 終わりの、行き先の無い通る所の、後ろへ。
        wanted = [...flat([...rows.slice(0, from), ...rows.slice(to + 1)]), ...flat(block)];
      } else seen.still = (seen.still ?? 0) + 1;
      expect(next.stops).toHaveLength(list.length);
    } else if (act === 'place' || act === 'count') {
      const place = list.findIndex((name, i) => i >= at(from) && !name.startsWith('W'));
      if (place < 0) continue;
      const old = list[place] as string;
      if (act === 'place') {
        const name = fresh(old.startsWith('.') ? '.' : 'e');
        next = done(placeStop(now, place, one(name).at));
        wanted = list.with(place, name);
        // 継ぎ目でない所は、動かしても、続き方を知っている。
        for (const i of [place - 1, place]) if (i >= 0 && i + 1 < list.length && !now.seams.includes(i)) known.add(`${wanted[i]}>${wanted[i + 1]}`);
      } else {
        const count = random.int(0, 999);
        const stop = now.stops[place] as RouteStop;
        if (stop.kind !== 'enemyGroup') continue;
        next = done(setPlannedCount(now, place, count));
        gained = count - stop.plannedCount;
      }
    } else if (act === 'settle') {
      const seam = now.seams[random.int(0, Math.max(now.seams.length - 1, 0))];
      if (seam === undefined) continue;
      known.add(`${list[seam]}>${list[seam + 1]}`);
      now = settleSeam(now, seam);
      seen.settled = (seen.settled ?? 0) + 1;
      continue;
    } else {
      const first = random.int(0, list.length - 1);
      now = { ...now, chosen: random.chance(0.2) ? null : span(first, random.int(first, Math.min(first + 4, list.length - 1))) };
      continue;
    }
    expect(names(next.stops)).toBe(wanted.join(' '));
    expect(plannedTotal(next.stops)).toBe(total + gained);
    expect(routeStopsSchema.safeParse(next.stops).success).toBe(true);
    const open = pairsOf(wanted).flatMap((pair, i) => (next.stops[i + 1]?.kind === 'warp' || known.has(pair) ? [] : [i]));
    expect(next.seams).toEqual(open);
    if (now.chosen === null) expect(next.chosen).toBeNull();
    else {
      // 選んでいた点のうち残ったものの、はじめと終わりが、そのまま範囲の端になる。動かして抜けた点は、別。
      const kept = act === 'place' ? wanted.slice(next.chosen?.first, (next.chosen?.last ?? -1) + 1) : chosen.filter((name) => wanted.includes(name));
      const range = next.chosen === null ? [] : wanted.slice(next.chosen.first, next.chosen.last + 1);
      if (kept.length === 0) expect(range).toEqual(act === 'replace' ? some : []);
      else if (act === 'move') {
        const stayed = kept.filter((name) => !flat(rows.slice(from, to + 1)).includes(name));
        const places = (stayed.length === 0 ? kept : stayed).map((name) => wanted.indexOf(name));
        const all = kept.map((name) => wanted.indexOf(name));
        const isWhole = Math.max(...all) - Math.min(...all) + 1 === all.length;
        if (!isWhole) seen.torn = (seen.torn ?? 0) + 1;
        const ends = isWhole ? all : places;
        expect(next.chosen).toEqual(span(Math.min(...ends), Math.max(...ends)));
      } else {
        expect([range[0], range.at(-1)]).toEqual([kept[0], kept.at(-1)]);
        if (chosen.length === 1 && act !== 'place') expect(range).toEqual(chosen);
      }
    }
    if (next.touched !== null && (act === 'add' || act === 'bring' || act === 'replace')) expect(next.touched.last - next.touched.first + 1).toBe(act === 'add' ? 1 : some.length);
    seen.seam = (seen.seam ?? 0) + next.seams.length;
    list = wanted;
    now = next;
  }
}

// 4本に分けるのは、混んだ機械で、1本の限り（5秒）を越えないように。
it.each([0x0207_2027, 0x0207_2028, 0x0207_2029, 0x0207_202a])('でたらめな手を続けても、手本と同じ列・継ぎ目・選びになる（種 %i）', (seed) => {
  const seen: Record<string, number> = {};
  const random = seeded(seed);
  for (let round = 0; round < 100; round += 1) wander(random, seen);
  // 見たい場面が、本当に起きている。
  for (const name of ['add', 'bring', 'move', 'remove', 'replace', 'place', 'count', 'choose', 'settled', 'still', 'torn', 'seam']) expect([name, (seen[name] ?? 0) > 25]).toEqual([name, true]);
});
