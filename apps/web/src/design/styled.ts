/**
 * 頁の CSS の全部が、届くか、届かないと決まるまで待つ。描き始める前に呼ぶ：Safari は、CSS を待たずに、束を走らせることがある（ほかのブラウザは、
 * 待つ）。そのまま描くと、幅の区切り（ui/media.ts）が読めず、枠ごと描けない。
 * 入口の最上位で await しない（then で続ける）：組み立てが、共通の部分を別の束に分け、CSS の層の順が変わる（scripts/bundle-guard.ts が止める）。
 * 届かなかったときも、描いてよい：いちばん外の受け止め（frame/says.tsx の LastResort）が、読み込み直す口を出す。
 */
export const styled = () =>
  Promise.all(
    [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')]
      .filter((link) => link.sheet === null && document.readyState !== 'complete')
      .map(
        (link) =>
          new Promise((done) => {
            for (const type of ['load', 'error']) link.addEventListener(type, done, { once: true });
            window.addEventListener('load', done, { once: true }); // 届かないと、もう決まっていたとき
          }),
      ),
  );
