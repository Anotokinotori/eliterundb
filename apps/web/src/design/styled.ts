/**
 * 頁の CSS の全部が、届くか、届かないと決まるまで待つ。描き始める前に呼ぶ：Safari は、CSS を待たずに、束を走らせることがある（ほかのブラウザは、
 * 待つ）。そのまま描くと、幅の区切り（ui/media.ts）が読めず、枠ごと描けない。
 * 届かなかったときも、描いてよい：いちばん外の受け止め（frame/says.tsx の LastResort）が、読み込み直す口を出す。
 */
export const styled = () =>
  Promise.all(
    [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].map((link) => {
      if (link.sheet !== null || document.readyState === 'complete') return null;
      return new Promise((done) => {
        for (const type of ['load', 'error']) link.addEventListener(type, done, { once: true });
        window.addEventListener('load', done, { once: true }); // 届かないと、もう決まっていたとき
      });
    }),
  );
