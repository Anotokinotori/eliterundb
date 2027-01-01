import { describe, expect, it } from 'vitest';
import { addStop, chooseStops, moveStops, removeStops, setPlannedCount, settleSeam, startWork, type StopsEdit, type RouteWork } from './routeEdit.ts';
import { EDIT_STEPS, recordEdit, redoEdit, startHistory, undoEdit, type EditHistory } from './routeHistory.ts';
import { plannedTotal, type RouteStop } from './route.ts';
import { lay, names, seeded } from './testing.ts';

const value = <Value>(answer: { readonly has: true; readonly value: Value } | { readonly has: false; readonly why: string }): Value => {
  if (!answer.has) throw new Error(answer.why);
  return answer.value;
};
const start = (text: string): EditHistory => startHistory(startWork(lay(text)));
/** 1手、直して記す。 */
const edit = (history: EditHistory, change: (now: RouteWork) => StopsEdit, mark?: string): EditHistory => recordEdit(history, value(change(history.now)), mark);
const choose = (history: EditHistory, first: number, last = first): EditHistory => recordEdit(history, value(chooseStops(history.now, { first, last })));
const count = (to: number) => (now: RouteWork) => setPlannedCount(now, 0, to);
const shown = ({ now }: EditHistory): string => names(now.stops);

describe('元に戻す・やり直す', () => {
  it('1手ずつ戻り、やり直せる。端では、そのまま', () => {
    const made = [3, 0].reduce((history, before) => edit(history, (now) => removeStops(now, { first: before, last: before })), start('a b c d'));
    expect(shown(made)).toBe('b c');
    const back = undoEdit(made);
    expect([shown(back), shown(undoEdit(back)), shown(undoEdit(undoEdit(back)))]).toEqual(['a b c', 'a b c d', 'a b c d']);
    expect([shown(redoEdit(undoEdit(back))), shown(redoEdit(redoEdit(undoEdit(back))))]).toEqual(['a b c', 'b c']);
    expect(undoEdit(start('a'))).toEqual(start('a'));
    expect(redoEdit(made)).toBe(made);
  });
  it('戻したあとで直すと、やり直す先は無くなる。選ぶだけなら、残る', () => {
    const back = undoEdit(edit(start('a b'), (now) => removeStops(now, { first: 0, last: 0 })));
    expect(shown(redoEdit(choose(back, 1)))).toBe('b');
    expect(shown(redoEdit(edit(back, count(5))))).toBe('a b');
  });
  it('選びも、その手の前に戻る。手のあとの選びは、やり直すと戻る', () => {
    const before = choose(start('a b c'), 2);
    const moved = edit(before, (now) => moveStops(now, { first: 2, last: 2 }, 0));
    expect(moved.now.chosen).toEqual({ first: 0, last: 0 });
    const later = choose(moved, 1, 2);
    const back = undoEdit(later);
    expect([shown(back), back.now.chosen, back.now.seams]).toEqual(['a b c', { first: 2, last: 2 }, []]);
    expect([redoEdit(back).now.chosen, redoEdit(back).now.seams]).toEqual([{ first: 1, last: 2 }, [0]]);
  });
  it('選びと継ぎ目だけの変わりは、段にしない', () => {
    const moved = edit(start('a b c'), (now) => moveStops(now, { first: 2, last: 2 }, 0));
    const settled = recordEdit(choose(moved, 1), settleSeam(moved.now, 0));
    expect([settled.past.length, settled.now.seams]).toEqual([1, []]);
    expect(settled.now.stops).toBe(moved.now.stops);
  });
  it('中身の変わらない手は、段にしない', () => {
    const still = edit(start('a b'), (now) => moveStops(now, { first: 0, last: 0 }, 1));
    expect(still.past).toEqual([]);
    expect(edit(start('a:4'), count(4)).past).toEqual([]);
  });
  it('覚えるのは、姿だけ', () => {
    expect(Object.keys(edit(start('a b'), count(3)).now).toSorted()).toEqual(['apart', 'chosen', 'seams', 'stops']);
    expect(Object.keys(startHistory(value(setPlannedCount(startWork(lay('a')), 0, 2))).now)).not.toContain('touched');
  });
  it('決めた段の数までを、覚える', () => {
    let history = start('a:0');
    for (let step = 1; step <= EDIT_STEPS + 5; step += 1) history = edit(history, count(step));
    expect(history.past).toHaveLength(EDIT_STEPS);
    while (history.past.length > 0) history = undoEdit(history);
    expect(plannedTotal(history.now.stops)).toBe(5);
  });
});

describe('同じ印の手は、1段にまとめる', () => {
  const totals = ({ past }: EditHistory): number[] => past.map(({ stops }) => plannedTotal(stops));
  it('続けて押した分は、1度で戻る', () => {
    const pressed = [2, 3, 4].reduce((history, to) => edit(history, count(to), 'count:0'), start('a:1 b'));
    expect(totals(pressed)).toEqual([2]);
    expect(plannedTotal(undoEdit(pressed).now.stops)).toBe(2);
    expect(plannedTotal(redoEdit(undoEdit(pressed)).now.stops)).toBe(5);
  });
  it('印が違うか、無ければ、分ける', () => {
    const first = edit(start('a:1 b:1'), count(2), 'count:0');
    expect(totals(edit(first, (now) => setPlannedCount(now, 1, 2), 'count:1'))).toEqual([2, 3]);
    expect(totals(edit(first, count(3)))).toEqual([2, 3]);
    expect(totals(edit(edit(start('a:1'), count(2)), count(3)))).toEqual([1, 2]);
  });
  it('あいだに、ほかの手・選び・戻す・やり直すが入れば、分ける', () => {
    const first = edit(start('a:1 b'), count(2), 'count:0');
    expect(totals(edit(edit(first, (now) => addStop(now, 2, lay('c')[0] as RouteStop)), count(3), 'count:0'))).toEqual([2, 3, 4]);
    expect(totals(edit(choose(first, 1), count(3), 'count:0'))).toEqual([2, 3]);
    const twice = edit(first, count(5));
    expect(totals(edit(undoEdit(twice), count(3), 'count:0'))).toEqual([2, 3]);
    expect(totals(edit(redoEdit(undoEdit(first)), count(3), 'count:0'))).toEqual([2, 3]);
    // 印の付いた手を戻したすぐあとに、同じ印で直しても、戻った姿は失わない。
    const again = edit(undoEdit(edit(first, count(6), 'count:1')), count(7), 'count:1');
    expect(totals(again)).toEqual([2, 3]);
  });
  it('同じ行き先の知らせが2回ずつ来ても、1段。やめれば、段は残らない', () => {
    // 一覧の行を引く形：いつも、引きはじめの姿から、行き先だけを替える。
    const first = start('a b c d e');
    const drag = (history: EditHistory, before: number) => recordEdit(history, value(moveStops(first.now, { first: 0, last: 0 }, before)), 'drag:1');
    const dragged = [2, 2, 3, 3, 4, 4, 5, 5].reduce(drag, first);
    expect([shown(dragged), dragged.past.length]).toEqual(['b c d e a', 1]);
    const given = recordEdit(dragged, first.now, 'drag:1');
    expect([shown(given), given.past.length, given.future.length]).toEqual(['a b c d e', 0, 0]);
  });
  it('ほかの手のすぐあとの、まだ動いていない知らせは、その手とは、まとまらない', () => {
    const pressed = edit(start('a:1 b c'), count(2), 'count:0');
    const drag = (history: EditHistory, before: number) => recordEdit(history, value(moveStops(pressed.now, { first: 0, last: 0 }, before)), 'drag:1');
    const dragged = [0, 2, 3].reduce(drag, pressed);
    expect([shown(dragged), dragged.past.length]).toEqual(['b c a', 2]);
  });
  it('押して、押し戻したら、段ごと無くなる', () => {
    const before = edit(start('a:1 b'), (now) => addStop(now, 2, lay('c')[0] as RouteStop));
    const back = edit(edit(before, count(2), 'count:0'), count(1), 'count:0');
    expect([totals(back), back.mark]).toEqual([[2], null]);
    expect(totals(edit(back, count(4), 'count:0'))).toEqual([2, 3]);
  });
});

it('でたらめな手を、全部戻すと、はじめの列に、全部やり直すと、さいごの列になる', () => {
  const random = seeded(0x0208_2027);
  let steps = 0;
  for (let round = 0; round < 200; round += 1) {
    let history = start('W a .1 b c V .2 d e');
    const states = [history.now];
    for (let step = 0; step < 30; step += 1) {
      const count_ = history.now.stops.length;
      const at = random.int(0, Math.max(count_ - 1, 0));
      const before = history.past.length;
      const act = random.int(0, 4);
      if (act === 0 && count_ > 3) history = edit(history, (now) => removeStops(now, { first: at, last: at }));
      else if (act === 1) history = edit(history, (now) => addStop(now, at, lay(random.pick(['x', '.y', 'Z']))[0] as RouteStop));
      else if (act === 2) history = edit(history, (now) => moveStops(now, { first: at, last: Math.min(at + 1, count_ - 1) }, random.int(0, count_)));
      else if (act === 3) history = choose(history, at);
      else if (random.chance(0.5)) history = redoEdit(undoEdit(history));
      if (history.past.length > before) states.push(history.now);
      else states[states.length - 1] = history.now;
    }
    steps += history.past.length;
    const last = history.now;
    for (const state of states.toReversed()) {
      expect(history.now).toEqual(state);
      history = undoEdit(history);
    }
    expect(names(history.now.stops)).toBe('W a .1 b c V .2 d e');
    for (let step = 0; step < states.length; step += 1) history = redoEdit(history);
    expect(history.now).toEqual(last);
  }
  expect(steps).toBeGreaterThan(2000);
});
