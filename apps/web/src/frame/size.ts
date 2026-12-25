/** 物の大きさを見張り、変わったら、次の描画の前に write を呼ぶ。返すもの：やめる関数。
 *  見張りの中で、すぐ書くと、ページの高さが変わって、それを見張る物（navigation/spots.ts）とぶつかり、WebKit が注意を出す。 */
export function watchSize(el: Element, write: () => void): () => void {
  let turn = 0;
  const watch = new ResizeObserver(() => {
    cancelAnimationFrame(turn);
    turn = requestAnimationFrame(write);
  });
  watch.observe(el);
  return () => {
    watch.disconnect();
    cancelAnimationFrame(turn);
  };
}
