// 縦のスクロールバーが、出る画面と出ない画面のあいだを移っても、枠の物が横にずれないようにする（UI-DEC-0080@r2。DK-0154）。
import { useLayoutEffect } from 'react';

/** スクロールバーが出ていないあいだ、その幅（場所を取らない端末では 0）を `--gone` に書く。枠は、その分だけ右を空ける（frame.module.css・dock.module.css）。 */
export function useSteady() {
  useLayoutEffect(() => {
    const { documentElement: root, body } = document;
    // ページの幅だけの、高さの無い物を見張る。根もとを見張ると、中身の高さが変わるたびに呼ばれ、ほかの見張りとも、ぶつかる。
    const strip = document.createElement('div');
    strip.style.cssText = 'position: absolute; inset: 0 0 auto; visibility: hidden';
    // バーの幅は、拡大の度合いで変わるので、そのつど、これで測る。
    const box = document.createElement('div');
    box.style.cssText = 'position: absolute; width: 100px; height: 100px; overflow: scroll';
    strip.append(box);
    body.append(strip);
    // 次の描画まで待たずに、ここで書く：待つと、バーが出入りしたときに、枠が一瞬ずれて見える。
    const watch = new ResizeObserver(() => {
      const bar = box.offsetWidth - box.clientWidth;
      root.style.setProperty('--gone', `${Math.max(0, bar - (window.innerWidth - root.clientWidth))}px`);
    });
    watch.observe(strip);
    return () => {
      watch.disconnect();
      strip.remove();
      root.style.removeProperty('--gone');
    };
  }, []);
}
