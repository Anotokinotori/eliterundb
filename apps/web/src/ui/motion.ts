/** 動きの規格（theme.css の --transition-duration-* と --ease-settle）を、CSS から読む。動きを、CSS で書けない所（時刻に合わせて動かす絵など）だけで使う。 */
export function motionOf(el: Element) {
  const css = getComputedStyle(el);
  const read = (name: string) => css.getPropertyValue(name).trim();
  const seconds = (name: string) => Number.parseFloat(read(name)) / (read(name).endsWith('ms') ? 1000 : 1) || 0;
  return { ease: read('--ease-settle') || 'linear', press: seconds('--transition-duration-press'), exit: seconds('--transition-duration-exit'), move: seconds('--transition-duration-move') };
}
