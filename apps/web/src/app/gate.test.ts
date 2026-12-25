import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { gate, tellShut, tellStopped } from './gate.ts';

/** 焦点のあるボタンの代わり。closing：消えていく入れ物の中か。 */
const button = (closing = false) => ({ isConnected: true, closest: (selector: string) => (selector.includes('data-closed') ? (closing ? {} : null) : at) }) as unknown as HTMLElement;
let at: HTMLElement;
const focus = (el: HTMLElement) => vi.stubGlobal('document', { activeElement: (at = el) });
beforeEach(() => focus(button()));
afterEach(() => {
  gate.forget();
  vi.unstubAllGlobals();
});

test('画面ごと止めているとき：本人が閉じたら、戻す。裏で下げたときは、戻さない', () => {
  const back = vi.fn();
  tellShut('記録の申請', back);
  expect(gate.shown()).toMatchObject({ why: 'stopped', what: '記録の申請' });
  gate.drop();
  expect([gate.shown(), back.mock.calls.length]).toEqual([null, 0]);
  tellShut('記録の申請', back);
  gate.close();
  expect([gate.shown(), back.mock.calls.length]).toEqual([null, 1]);
  gate.close();
  expect(back).toHaveBeenCalledOnce();
});

test('離れたときに下げるのは、自分が出した知らせだけ', () => {
  const leave = tellShut('記録の申請', () => {});
  tellStopped('比べる');
  leave();
  expect(gate.shown()).toMatchObject({ what: '比べる' });
  const other = tellShut('ログイン', () => {});
  leave();
  expect(gate.shown()).toMatchObject({ what: 'ログイン' });
  other();
  expect(gate.shown()).toBeNull();
});

test('閉じたあとの焦点：出したときの物。消えていく入れ物の中・画面ごと替わったときは、無い', () => {
  tellStopped('比べる');
  const first = at;
  focus(button());
  tellStopped('同期'); // 続けて出しても、はじめの物
  gate.close();
  expect(gate.from()).toBe(first);
  tellStopped('比べる');
  gate.forget();
  expect(gate.from()).toBeNull();
  focus(button(true));
  tellStopped('比べる');
  gate.close();
  expect(gate.from()).toBeNull();
});
