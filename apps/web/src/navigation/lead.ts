// 枠のいちばん上に積んだ帯（frame/bands.tsx）の高さ（DK-0166）。
// 見ていた位置・ヘッダーの出入りは、この分を除いて数える：帯が増えても減っても、読んでいる所は、同じ所。
// 高さは、そのたびに測る：覚えておくと、替わってから数え直すまでのあいだ、ずれる。
let measure = () => 0;

/** いちばん上なら 0。ほかは、帯の下からの位置（帯の途中は、いちばん上とみる）。 */
export const contentY = () => Math.max(window.scrollY - measure(), 0);
/** contentY で覚えた位置の、いまの送り。 */
export const scrollOf = (y: number) => (y > 0 ? y + measure() : 0);
export const leadHeight = () => measure();
export const setLead = (next: () => number) => void (measure = next);
