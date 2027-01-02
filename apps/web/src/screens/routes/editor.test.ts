import { type RouteStop, ROUTE_LIMITS } from '@eliterundb/domain';
import { expect, it, vi } from 'vitest';
import type { Kept } from '../../routes/route-keeper.ts';
import { type RoutePick, WHOLE } from '../../workspace/route-pick.ts';
import { type EditorShown, RouteEditor } from './editor.ts';

const at = (x: number) => ({ map: '1', floor: null, x, y: 0 }) as unknown as RouteStop['at'];
const warp = (x = 0): RouteStop => ({ kind: 'warp', warp: 'w', at: at(x), name: null }) as RouteStop;
const enemy = (x = 0, plannedCount = 1): RouteStop => ({ kind: 'enemyGroup', at: at(x), name: null, plannedCount }) as RouteStop;
const via = (x = 0): RouteStop => ({ kind: 'via', at: at(x) }) as RouteStop;
const xs = ({ stops }: Pick<EditorShown, 'stops'>) => stops.map((stop) => stop.at.x);

/** 選びは、作業の場所のかわりに、ここが持つ。 */
function open(stops: readonly RouteStop[], { base = stops, keep = async (): Promise<Kept> => 'kept' }: { base?: readonly RouteStop[] | null; keep?: (stops: readonly RouteStop[]) => Promise<Kept> } = {}) {
  const now = { pick: WHOLE as RoutePick, time: 0, told: [] as string[], backs: [] as boolean[], seen: [] as number[], changes: 0, wrote: [] as Kept[] };
  const kept = vi.fn(keep);
  const editor = new RouteEditor({
    keeper: { keep: kept },
    stops,
    base,
    version: 'v1',
    clock: () => now.time,
  });
  editor.attend({
    pick: () => now.pick,
    change: (_, pick) => {
      now.pick = pick;
      now.changes += 1;
    },
    say: (text, isBack = false) => {
      now.told.push(text);
      now.backs.push(isBack);
    },
    see: ({ box }) => void now.seen.push(box[0]),
    wrote: (answer) => void now.wrote.push(answer),
  });
  return { editor, now, kept };
}

it('置くたびに、置いた点を選ぶので、続けて置ける。途中を選べば、そのつぎに入る', () => {
  const { editor, now } = open([warp(0), enemy(9)]);
  for (const x of [10, 11]) editor.put(enemy(x));
  now.pick = { kind: 'stop', at: 0 };
  for (const x of [1, 2]) editor.put(enemy(x));
  expect([xs(editor.shown()), now.pick]).toEqual([[0, 1, 2, 9, 10, 11], { kind: 'stop', at: 2 }]);
});

it('中身が替わると、別の印。同じ中身なら、開き直しても、同じ印。はじめの中身は、渡した印', () => {
  const { editor } = open([warp(0)]);
  const seen = [editor.shown().version];
  for (const act of [() => editor.put(enemy(1)), () => editor.put(enemy(2)), () => editor.undo(), () => editor.undo()]) {
    act();
    seen.push(editor.shown().version);
  }
  expect([seen[0], seen[4], seen[1] === seen[3], new Set(seen).size]).toEqual(['v1', 'v1', true, 3]);
  const other = open([warp(0), enemy(3)]).editor;
  other.move(1, at(1));
  expect(other.shown().version).toBe(seen[1]);
});

it('いちばん前を消すと、次は、いちばん前へ。そのあとは、置いた点のつぎ。元に戻しても、いちばん前のまま', () => {
  const { editor, now } = open([warp(0), enemy(1), enemy(2)]);
  const slot = () => editor.slot(now.pick);
  editor.erase(0);
  expect([now.pick, slot()]).toEqual([{ kind: 'stop', at: 0 }, 0]);
  editor.put(warp(8));
  editor.undo();
  expect([xs(editor.shown()), slot()]).toEqual([[1, 2], 0]);
  editor.put(warp(9));
  editor.put(enemy(10));
  expect([xs(editor.shown()), slot()]).toEqual([[9, 10, 1, 2], 2]);
  now.pick = editor.toFront();
  editor.put(enemy(7));
  expect(xs(editor.shown())).toEqual([7, 9, 10, 1, 2]);
});

it('いちばん前へ入れるのは、選び直すまで。同じ点を選び直しても、そのつぎになる', () => {
  const { editor, now } = open([warp(0), enemy(1)]);
  now.pick = editor.toFront();
  editor.move(1, at(5), now.pick);
  expect(editor.slot(now.pick)).toBe(0);
  now.pick = { kind: 'stop', at: 0 };
  expect(editor.slot(now.pick)).toBe(1);
  editor.erase(0);
  editor.undo();
  expect([now.pick, editor.slot(now.pick)]).toEqual([{ kind: 'stop', at: 0 }, 1]);
});

it('欄に打つあいだは、間が空いても、元に戻す1段。打つ前の数に戻したら、段も無い', () => {
  const { editor, now } = open([warp(0), enemy(1, 5)]);
  const counts = () => editor.shown().stops.flatMap((stop) => (stop.kind === 'enemyGroup' ? [stop.plannedCount] : []));
  now.pick = { kind: 'legs', first: 0, last: 0 };
  for (const count of [1, 12, 120]) {
    now.time += 5000;
    editor.type(1, count, 77);
  }
  expect([counts(), now.pick]).toEqual([[120], { kind: 'legs', first: 0, last: 0 }]);
  editor.undo();
  expect([counts(), editor.shown().canUndo]).toEqual([[5], false]);
  editor.type(1, 3, 78);
  editor.type(1, 5, 78);
  expect([counts(), editor.shown().canUndo]).toEqual([[5], false]);
  editor.type(1, 3, 78);
  editor.type(1, 4, 79);
  editor.undo();
  expect(counts()).toEqual([3]);
});

it('元に戻すと、そのときの選びにも戻る。いちばん前まで戻しても、やり直せる', () => {
  const { editor, now } = open([warp(0), enemy(1), warp(2)]);
  now.pick = { kind: 'legs', first: 0, last: 0 };
  editor.put(enemy(5));
  now.pick = { kind: 'stop', at: 3 };
  editor.erase(3);
  expect([xs(editor.shown()), now.pick]).toEqual([[0, 1, 5], { kind: 'stop', at: 2 }]);
  editor.undo();
  expect([xs(editor.shown()), now.pick]).toEqual([[0, 1, 5, 2], { kind: 'stop', at: 3 }]);
  editor.undo();
  editor.undo();
  expect([xs(editor.shown()), now.pick, editor.shown().canUndo, editor.shown().canRedo]).toEqual([[0, 1, 2], { kind: 'legs', first: 0, last: 0 }, false, true]);
  editor.redo();
  editor.redo();
  editor.redo();
  expect([xs(editor.shown()), editor.shown().canRedo]).toEqual([[0, 1, 5], false]);
  expect(now.told.slice(1)).toEqual(['「区間2のワープを消す」を、元に戻しました', '「区間1の敵地点2を足す」を、元に戻しました', '「区間1の敵地点2を足す」を、やり直しました', '「区間2のワープを消す」を、やり直しました']);
  expect(now.seen).toEqual([2, 5, 5, 2]);
});

it('数は、続けて押すと、元に戻す1段。間が空くか、別の点なら、別の段', () => {
  const { editor, now } = open([warp(0), enemy(1, 1), enemy(2, 1)]);
  for (const count of [2, 3, 4]) {
    now.time += 300;
    editor.count(1, count);
  }
  now.time += 300;
  editor.count(2, 7);
  now.time += 2000;
  editor.count(2, 8);
  const counts = () => editor.shown().stops.flatMap((stop) => (stop.kind === 'enemyGroup' ? [stop.plannedCount] : []));
  const seen = [counts()];
  while (editor.shown().canUndo) {
    editor.undo();
    seen.push(counts());
  }
  expect(seen).toEqual([[4, 8], [4, 7], [4, 1], [1, 1]]);
});

it('消すと、前の点を選ぶ。付いている曲がり目も消え、そう言う', () => {
  const { editor, now } = open([warp(0), enemy(1), via(2), enemy(3), enemy(4)]);
  editor.erase(3);
  expect([xs(editor.shown()), now.pick, now.told, now.backs]).toEqual([[0, 1, 4], { kind: 'stop', at: 1 }, ['区間1の敵地点2と、曲がり目1つを消しました。前後は、まっすぐつながります'], [true]]);
  editor.erase(0);
  expect([xs(editor.shown()), now.pick, now.told.at(-1)]).toEqual([[1, 4], { kind: 'stop', at: 0 }, '区間1のワープを消しました']); // 端なら、つながる所は無い
  editor.erase(0);
  editor.erase(0);
  editor.erase(0);
  expect([xs(editor.shown()), now.pick]).toEqual([[], WHOLE]);
});

it('動かしても、渡した選びのまま。上限に着いたら、置かずに、そう言う', () => {
  const { editor, now } = open([warp(0), enemy(1)]);
  now.pick = { kind: 'stop', at: 0 };
  editor.move(1, at(20), now.pick);
  expect([xs(editor.shown()), now.pick]).toEqual([[0, 20], { kind: 'stop', at: 0 }]);
  const full = open(Array.from({ length: ROUTE_LIMITS.stops }, (_, i) => enemy(i)));
  full.editor.put(enemy(1));
  expect([full.editor.shown().stops.length, full.now.changes, full.now.told]).toEqual([2000, 0, ['地点は、2,000か所までです']]);
});

it('下書き：1手ごとに書く。書けなければ、そう持ち、もう1度書けたら、消える', async () => {
  let isBroken = true;
  const { editor, now, kept } = open([warp(0)], { keep: async () => (isBroken ? Promise.reject(new Error('書けない')) : 'kept') });
  editor.put(enemy(1));
  await vi.waitFor(() => expect(editor.shown().kept).toBe('lost'));
  isBroken = false;
  await editor.keep();
  expect([editor.shown().kept, now.wrote, kept.mock.calls.map(([stops]) => stops.length)]).toEqual(['kept', ['kept'], [2, 2]]);
});

it('直しはじめた形に戻したら、変わっていない。手元に無い形からなら、いつも、変わっている', async () => {
  const { editor } = open([warp(0)]);
  expect(editor.shown().isClean).toBe(true);
  editor.put(enemy(1));
  expect(editor.shown().isClean).toBe(false);
  editor.undo();
  await vi.waitFor(() => expect(editor.shown()).toMatchObject({ isClean: true, kept: 'none' }));
  expect(open([warp(0)], { base: null }).editor.shown().isClean).toBe(false);
});
