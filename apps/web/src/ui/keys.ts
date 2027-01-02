import type { KeyboardEvent } from 'react';

/**
 * 日本語の変換の途中のキーか。変換を決める Enter で、送信や決定をしないために見る（DK-0088）。
 * Safari は、変換を決めた Enter を、変換が終わったあとのキーとして知らせるので、isComposing だけでは分からない（番号 229 で見る）。
 * キーを自分で受ける部品は、必ずこれを通す。
 */
export function isComposing(event: KeyboardEvent | globalThis.KeyboardEvent) {
  const key = 'nativeEvent' in event ? event.nativeEvent : event;
  return key.isComposing || key.keyCode === 229;
}

/** 押すキー（Enter・Space）か。ボタンでない物（欄・Picker の品）は、click を待たずに、下げたときに効く。 */
export function isPress(event: KeyboardEvent | globalThis.KeyboardEvent) {
  return (event.key === 'Enter' || event.key === ' ') && !isComposing(event);
}
