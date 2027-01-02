// キーの近道。ボタンに印（aria-keyshortcuts）を付けておき、キーが来たら、そのボタンを押す：押したときの守りは、ボタンが持つ物が、そのまま効く。
import { useEffect } from 'react';
import { isComposing } from './keys.ts';
import styles from './shortcut.module.css';

/** 打つ所。ここに居るあいだは、効かない。 */
const TYPES = 'input, textarea, select, [contenteditable]';
const WINDOW = '[role="dialog"]:not([data-closed]), [role="alertdialog"]:not([data-closed])';
const MARKS: Readonly<Record<string, string>> = { ArrowLeft: '←', ArrowRight: '→' };

/** ボタンの字の後ろに置く、キーの印。押せる所には、同じ字の aria-keyshortcuts を付ける。 */
export const Key = ({ of }: { of: string }) => (
  <kbd aria-hidden="true" className={styles.key}>
    {MARKS[of] ?? of}
  </kbd>
);

type Pressed = Pick<globalThis.KeyboardEvent, 'key' | 'repeat' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'keyCode' | 'defaultPrevented' | 'target'>;
/** Shift と一緒か。字を出すのに Shift が要る物（数字・記号。配列で違う）では、数えない。 */
const isShifted = ({ key, shiftKey }: Pressed) => shiftKey && (key.length > 1 || key.toUpperCase() !== key.toLowerCase());
/** 近道として受けるキー（aria-keyshortcuts の字）。受けないなら、null：打つ所に居る・押しっぱなし・ほかのキーと一緒。 */
export function shortcutOf(event: Pressed): string | null {
  if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || isShifted(event) || event.defaultPrevented || isComposing(event as globalThis.KeyboardEvent)) return null;
  if ((event.target as Partial<Element> | null)?.closest?.(TYPES)) return null;
  return event.key.length === 1 ? event.key.toUpperCase() : event.key;
}

/** この画面が出ているあいだ、近道を受ける。窓が開いているあいだは、受けない。 */
export function useShortcuts() {
  useEffect(() => {
    const press = (event: globalThis.KeyboardEvent) => {
      const key = shortcutOf(event);
      if (key === null || document.querySelector(WINDOW) !== null) return;
      const button = [...document.querySelectorAll<HTMLElement>('button[aria-keyshortcuts]')].find((one) => one.getAttribute('aria-keyshortcuts') === key);
      if (button === undefined) return;
      event.preventDefault();
      button.click();
    };
    document.addEventListener('keydown', press);
    return () => document.removeEventListener('keydown', press);
  }, []);
}
