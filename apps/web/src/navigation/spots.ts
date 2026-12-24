// 履歴の1件ごとの、見ていた所（DK-0137）：スクロールの位置と、押したリンク。戻ったとき・進んだとき・読み込み直したときに、もとの所へ。
//
// 位置は、動くたびに覚える。離れるときに読むと、中身が替わって短くなったあとの、詰まった値になる。
// タブの覚えに書くのは、止まったとき・移ったとき・見えなくなったとき（離れるときだけだと、ブラウザやタブの捨てられ方で、残らない）。
import { tabMemory, withoutHash } from './fresh.ts';

type Spot = {
  y: number;
  /** 中を流せる所（`data-pane` に名前を書いた物）の、位置。 */
  panes: Record<string, [left: number, top: number]>;
  /** ここから移るときに押したリンクの、道（`#` は除く）と、同じ道のリンクのうちの何番目か。 */
  pressed?: [href: string, nth: number];
};

const KEY = 'erd:spots';
const KEPT = 60;
/** 動かなくなってから、書くまで。 */
const RESTS = 200;
/** 中身が届くのを、追う限り。 */
const CHASE = 20_000;
/** 本人が、自分で動かし始めた印。 */
const TAKEN_OVER = ['wheel', 'touchstart', 'pointerdown', 'mousedown', 'keydown'] as const;

/** その道へのリンク。束を待つあいだ、前の画面が、見えない形で残るので、見えている物だけ。 */
const linksTo = (href: string) => [...document.querySelectorAll('a')].filter((a) => withoutHash(a.getAttribute('href') ?? '') === href && a.checkVisibility());

export class Spots {
  readonly #spots: Map<string, Spot>;
  #now: string | null = null;
  #stop: (() => void) | null = null;
  #resting: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    this.#spots = new Map(kept());
    history.scrollRestoration = 'manual'; // ブラウザの復元は、中身が届く前に、短いページで詰まる
    window.addEventListener('scroll', this.#scrolled, { capture: true, passive: true });
    window.addEventListener('pagehide', this.#keep);
    document.addEventListener('visibilitychange', this.#keep);
  }

  readonly #scrolled = (event: Event) => {
    const spot = this.#spot();
    if (!spot || this.#stop) return; // 追っている途中の、詰まった位置は、覚えない
    if (event.target === document) spot.y = window.scrollY;
    else if (event.target instanceof HTMLElement && event.target.dataset['pane']) spot.panes[event.target.dataset['pane']] = [event.target.scrollLeft, event.target.scrollTop];
    clearTimeout(this.#resting);
    this.#resting = setTimeout(this.#keep, RESTS);
  };

  readonly #keep = () => {
    try {
      tabMemory()?.setItem(KEY, JSON.stringify([...this.#spots]));
    } catch {
      // 覚えられなければ、読み込み直したときに、上から始まるだけ。
    }
  };

  #spot() {
    return this.#now === null ? undefined : this.#spots.get(this.#now);
  }

  has(key: string) {
    return this.#spots.has(key);
  }

  /** 押したリンクを、いまの所に覚える。重ねた入れ物（総合メニューなど）の中の物は、戻ったときには閉じているので、覚えない。 */
  press(link: HTMLAnchorElement) {
    const spot = this.#spot();
    const href = withoutHash(link.getAttribute('href') ?? '');
    if (!spot) return;
    if (link.closest('[role="dialog"]')) delete spot.pressed;
    else spot.pressed = [href, linksTo(href).indexOf(link)];
  }

  /** 初めての所に来た。carry なら、同じ画面のまま（`?` だけが替わった）なので、位置を引き継ぐ。 */
  start(key: string, carry: boolean) {
    this.#stop?.();
    const before = this.#spot();
    this.#now = key;
    this.#spots.delete(key);
    this.#spots.set(key, carry && before ? { y: before.y, panes: { ...before.panes } } : { y: 0, panes: {} });
    for (const old of [...this.#spots.keys()].slice(0, -KEPT)) this.#spots.delete(old);
    this.#keep();
  }

  /**
   * 前に見ていた所へ戻す。中身がまだ届いていなければ、届くまで追う。本人が触ったら、そこでやめる。
   * focus：押したリンクへ、焦点も戻す（見つかるまでの焦点は、呼ぶ側が置く）。
   */
  restore(key: string, focus: boolean) {
    this.#stop?.();
    this.#now = key;
    this.#keep();
    const spot = this.#spots.get(key);
    if (!spot) return;
    let looking = focus && spot.pressed !== undefined;
    const waitingAt = document.activeElement;
    const step = () => {
      window.scrollTo(0, spot.y);
      let there = Math.abs(window.scrollY - spot.y) < 1;
      for (const [name, [left, top]] of Object.entries(spot.panes)) {
        const pane = document.querySelector(`[data-pane="${CSS.escape(name)}"]`);
        pane?.scrollTo(left, top);
        there &&= pane !== null && Math.abs(pane.scrollTop - top) < 1 && Math.abs(pane.scrollLeft - left) < 1;
      }
      if (looking && spot.pressed) {
        const link = linksTo(spot.pressed[0])[spot.pressed[1]];
        // 待っているあいだに、焦点が別の所へ移っていたら、動かさない。
        if (link && document.activeElement === waitingAt) link.focus({ preventScroll: true });
        if (link) looking = false;
      }
      return there && !looking;
    };
    if (step()) return;
    const again = () => {
      if (step()) stop();
    };
    const size = new ResizeObserver(again);
    size.observe(document.body);
    const parts = new MutationObserver(again);
    parts.observe(document.body, { childList: true, subtree: true });
    const timer = setTimeout(() => stop(), CHASE);
    const stop = () => {
      this.#stop = null;
      size.disconnect();
      parts.disconnect();
      clearTimeout(timer);
      for (const type of TAKEN_OVER) window.removeEventListener(type, stop, true);
    };
    for (const type of TAKEN_OVER) window.addEventListener(type, stop, { capture: true, passive: true });
    this.#stop = stop;
  }
}

/** 前の読み込みで覚えたもの。形が違えば、使わない。 */
function kept(): [string, Spot][] {
  try {
    const all: unknown = JSON.parse(tabMemory()?.getItem(KEY) ?? '[]');
    if (!Array.isArray(all)) return [];
    return all.filter((one): one is [string, Spot] => Array.isArray(one) && typeof one[0] === 'string' && typeof one[1]?.y === 'number' && typeof one[1]?.panes === 'object');
  } catch {
    return [];
  }
}
