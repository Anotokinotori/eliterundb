import { expect, test } from 'vitest';
import { shortcutOf } from './shortcut.tsx';

const press = (key: string, more: object = {}, inside = '') => shortcutOf({ key, repeat: false, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, keyCode: 0, defaultPrevented: false, target: { closest: (of: string) => (inside !== '' && of.includes(inside) ? {} : null) } as unknown as EventTarget, ...more });

test('字は、大文字にそろえる（大文字で打つ設定でも、同じに効く）', () => {
  expect([press('a'), press('A'), press('1'), press('ArrowLeft')]).toEqual(['A', 'A', '1', 'ArrowLeft']);
});

test('打つ所・押しっぱなし・ほかのキーと一緒・変換の途中では、効かない', () => {
  expect([press('a', {}, 'input'), press('a', {}, 'textarea'), press('a', {}, 'select'), press('a', {}, 'contenteditable')]).toEqual([null, null, null, null]);
  expect([{ repeat: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }].map((more) => press('a', more))).toEqual(Array(7).fill(null));
  expect(press('a', { target: null })).toBe('A');
});

test('Shift と一緒でも、効かない。字を出すのに Shift が要る物（配列で違う）は、数えない', () => {
  expect([press('A', { shiftKey: true }), press('a', { shiftKey: true }), press('ArrowLeft', { shiftKey: true })]).toEqual([null, null, null]);
  expect(press('1', { shiftKey: true })).toBe('1');
});
