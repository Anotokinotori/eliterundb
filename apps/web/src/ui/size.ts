/** 物の大きさを見張り、見始めたときと、どれかが変わったときに、次の描画の前に fit を呼ぶ。返すもの：やめる関数。
 *  見張りの中で、すぐ測ったり書いたりすると、ページをその場で組み直すことになり、ページの高さを見張る物（navigation/spots.ts）とぶつかって、WebKit が注意を出す。 */
export function watchSize(els: Iterable<Element>, fit: () => void): () => void {
  let turn = 0;
  const watch = new ResizeObserver(() => {
    cancelAnimationFrame(turn);
    turn = requestAnimationFrame(fit);
  });
  for (const el of els) watch.observe(el);
  return () => {
    watch.disconnect();
    cancelAnimationFrame(turn);
  };
}
