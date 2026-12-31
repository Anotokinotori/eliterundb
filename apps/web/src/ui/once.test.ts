import { expect, test, vi } from 'vitest';
import { once } from './once.ts';

/** キーを伝える。返すもの：ほかの部品まで、届いたか。 */
const reaches = (key: string, more: { repeat?: boolean; tagName?: string; isComposing?: boolean; keyCode?: number } = {}) => {
  const { tagName = 'BUTTON', ...rest } = more;
  const event = { key, repeat: true, isComposing: false, keyCode: 0, ...rest, target: { tagName }, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
  once(event as unknown as KeyboardEvent);
  expect(event.preventDefault.mock.calls.length).toBe(event.stopImmediatePropagation.mock.calls.length);
  return event.preventDefault.mock.calls.length === 0;
};

test('押したままの Enter・Esc は、2度めから、届かない', () => {
  expect(['Enter', 'Escape'].map((key) => [reaches(key, { repeat: false }), reaches(key)])).toEqual([
    [true, false],
    [true, false],
  ]);
});

test('ほかのキー・変換の途中・数行の欄の Enter は、くり返し届く', () => {
  expect([reaches('ArrowDown'), reaches(' '), reaches('Enter', { isComposing: true }), reaches('Escape', { keyCode: 229 }), reaches('Enter', { tagName: 'TEXTAREA' })]).toEqual(Array(5).fill(true));
  expect([reaches('Escape', { tagName: 'TEXTAREA' }), reaches('Enter', { tagName: 'INPUT' })]).toEqual([false, false]);
});
