// 縦のスクロールバーが、出る画面と出ない画面のあいだを移っても、枠の物が横にずれないようにする（UI-DEC-0080@r2。DK-0157）。
import { useLayoutEffect } from 'react';

const BOX = 100;

/** スクロールバーが出ていないあいだ、その幅（場所を取らない端末では 0）を `--gone` に書く。枠は、その分だけ右を空ける（frame.module.css・dock.module.css）。 */
export function useSteady() {
  useLayoutEffect(() => {
    const { documentElement: root, body } = document;
    // ページの幅だけの、高さの無い物を見張る。根もとを見張ると、中身の高さが変わるたびに呼ばれ、ほかの見張りとも、ぶつかる。
    // 根もとの `clientWidth` は、使わない：メニューなどが送りを止めているあいだは、空けてあるバーの幅まで、ページの幅に数える。
    const strip = document.createElement('div');
    strip.style.cssText = 'position: absolute; inset: 0 0 auto; visibility: hidden';
    // バーの幅は、拡大の度合いで変わる。いつもバーを出す箱の、中に残った幅で分かる。
    const box = document.createElement('div');
    box.style.cssText = `position: absolute; width: ${BOX}px; height: ${BOX}px; overflow: scroll`;
    const rest = document.createElement('div');
    box.append(rest);
    strip.append(box);
    body.append(strip);
    let page = 0;
    let inside = BOX;
    let gone = 0;
    // 次の描画まで待たずに、ここで書く：待つと、バーが出入りしたときに、枠が一瞬ずれて見える。
    // 規格外：大きさは、渡された物だけを使う。ここで測りに行くと、ページをその場で組み直すことになり、WebKit が、注意を出すことがある。
    const watch = new ResizeObserver((sizes) => {
      for (const { target, contentRect } of sizes) {
        if (target === strip) page = contentRect.width;
        else inside = contentRect.width;
      }
      const bar = BOX - inside;
      // バーが、いま場所を取っているか。`innerWidth` は、端数を落とすので、バーの半分でくらべる。書く値は、丸めない：画面の倍率が 125% などのとき、バーの幅は、半端になる。
      const next = window.innerWidth - page > bar / 2 ? 0 : bar;
      if (next === gone) return;
      gone = next;
      root.style.setProperty('--gone', `${next}px`);
    });
    watch.observe(strip);
    watch.observe(rest);
    return () => {
      watch.disconnect();
      strip.remove();
      root.style.removeProperty('--gone');
    };
  }, []);
}
