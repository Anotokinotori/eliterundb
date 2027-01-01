// 履歴の1件ごとの、見ていた所（DK-0139）：スクロールの位置と、押したリンク。戻ったとき・進んだとき・読み込み直したときに、もとの所へ。
//
// 位置は、動くたびに覚える。離れるときに読むと、中身が替わって短くなったあとの、詰まった値になる。
// タブの覚えに書くのは、止まったとき・移ったとき・見えなくなったとき（離れるときだけだと、ブラウザやタブの捨てられ方で、残らない）。
import { tabMemory, withoutHash } from './fresh.ts';
import { contentY, scrollOf } from './lead.ts';

type Spot = {
  /** 帯の分を除いた位置（lead.ts）。 */
  y: number;
  /** 中を流せる所（`data-pane` に名前を書いた物）の、位置。 */
  panes: Record<string, [left: number, top: number]>;
  /** ここから移るときに押したリンク。 */
  pressed?: Pressed;
  /** 画面が覚えておく物（地図の見ている所など。`keep`）。 */
  kept?: Record<string, unknown>;
};
/** 道（`#` は除く）・置いてある所（`whereIs`）の、同じ道のリンクのうちの何番目か・その所。 */
type Pressed = [href: string, nth: number, where: string];

/** 重ねて開いた入れ物の中の位置は、この頭の名前で覚える。閉じたら、忘れる（開き直したら、頭から）。 */
export const SHEET_PANE = 'sheet:';
const KEY = 'erd:spots';
const KEPT = 60;
/** 動かなくなってから、書くまで。 */
const RESTS = 200;
/** 中身が届くのを、追う限り。 */
const CHASE = 20_000;
/** 本人が、自分で動かし始めた印。 */
const TAKEN_OVER = ['wheel', 'touchstart', 'pointerdown', 'mousedown', 'keydown'] as const;

/** リンクの置いてある所：住所で開いた入れ物の中なら、その名前。画面の中なら、空。ほかの入れ物（総合メニューなど。戻ったときには閉じている）の中なら null。 */
const whereIs = (link: Element): string | null => {
  const box = link.closest<HTMLElement>('[role="dialog"]');
  if (!box) return '';
  const pane = box.dataset['pane'];
  return pane?.startsWith(SHEET_PANE) ? pane : null;
};
/**
 * その所にある、その道へのリンク。束を待つあいだ、前の画面が、見えない形で残るので、見えている物だけ。
 * 全部を通しては数えない：重ねた下の入れ物の中身が、上のリンクを押したあとに届くと、何番目かが、ずれる。
 */
const linksTo = (href: string, where: string) => [...document.querySelectorAll('a')].filter((a) => withoutHash(a.getAttribute('href') ?? '') === href && whereIs(a) === where && a.checkVisibility());
const linkOf = ([href, nth, where]: Pressed) => linksTo(href, where)[nth] ?? null;
const paneAt = (name: string) => document.querySelector(`[data-pane="${CSS.escape(name)}"]`);

export class Spots {
  readonly #spots: Map<string, Spot>;
  #now: string | null = null;
  #stop: (() => void) | null = null;
  #resting: ReturnType<typeof setTimeout> | undefined;
  readonly #late = new Set<() => void>();

  constructor() {
    this.#spots = new Map(kept());
    history.scrollRestoration = 'manual'; // ブラウザの復元は、中身が届く前に、短いページで詰まる
    window.addEventListener('scroll', this.#scrolled, { capture: true, passive: true });
    window.addEventListener('pagehide', this.#leaving);
    document.addEventListener('visibilitychange', this.#leaving);
  }

  readonly #scrolled = (event: Event) => {
    const spot = this.#spot();
    if (!spot || this.#stop) return; // 追っている途中の、詰まった位置は、覚えない
    if (event.target === document) spot.y = contentY();
    else if (event.target instanceof HTMLElement && event.target.dataset['pane']) spot.panes[event.target.dataset['pane']] = [event.target.scrollLeft, event.target.scrollTop];
    this.#later();
  };

  /** 止まったら、書く。 */
  #later() {
    clearTimeout(this.#resting);
    this.#resting = setTimeout(this.#keep, RESTS);
  }

  readonly #leaving = () => {
    for (const write of this.#late) write();
    this.#keep();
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

  /** 画面が、その1件に覚えておく物を、名前を付けて渡す（文字にできる物だけ）。もう無い1件なら、何もしない。 */
  keep(key: string, name: string, value: unknown) {
    const spot = this.#spots.get(key);
    if (!spot) return;
    spot.kept = { ...spot.kept, [name]: value };
    this.#later();
  }
  /** ページを離れる直前にも、`keep` で書く物（動いている途中の地図の、着く先）。返す関数で、外す。 */
  onLeave(write: () => void): () => void {
    this.#late.add(write);
    return () => void this.#late.delete(write);
  }
  /** その1件に覚えた物。無ければ undefined。形は、使う側が確かめる（前の版が書いた物かもしれない）。 */
  kept(key: string, name: string): unknown {
    return this.#spots.get(key)?.kept?.[name];
  }

  /** 押したリンクを、いまの所に覚える。住所を持たない入れ物（総合メニューなど）の中の物は、戻ったときには閉じているので、覚えない。 */
  press(link: HTMLAnchorElement) {
    const spot = this.#spot();
    const href = withoutHash(link.getAttribute('href') ?? '');
    if (!spot) return;
    const where = whereIs(link);
    if (where === null) delete spot.pressed;
    else spot.pressed = [href, linksTo(href, where).indexOf(link), where];
  }

  /** ここで押したリンク。いま、見えていれば。 */
  pressed(): HTMLAnchorElement | null {
    const pressed = this.#spot()?.pressed;
    return pressed ? linkOf(pressed) : null;
  }

  /**
   * 初めての所に来た。carry なら、同じ画面のまま（`?` だけが替わった）なので、位置を引き継ぐ。open：開いている入れ物の、位置の名前。
   * instead：前の1件を置き換えた。前の1件は、もう履歴に無いので、忘れる（置き換えるたびに、ほかの所の覚えを、押し出さない）。
   */
  start(key: string, carry: boolean, open: readonly string[] = [], instead = false) {
    const chasing = this.#stop !== null;
    this.#stop?.();
    const before = this.#spot();
    const pressed = carry ? this.#spots.get(key)?.pressed : undefined;
    if (instead && this.#now !== null) this.#spots.delete(this.#now);
    this.#now = key;
    this.#spots.delete(key);
    // もう無い所の位置は、引き継がない（戻ったときに、出てこない物を、待ち続ける）。
    const panes = Object.entries(before?.panes ?? {}).filter(([name]) => (name.startsWith(SHEET_PANE) ? open.includes(name) : paneAt(name) !== null));
    this.#spots.set(key, { ...(carry && before ? { y: before.y, panes: Object.fromEntries(panes), ...(before.kept && { kept: before.kept }) } : { y: 0, panes: {} }), ...(pressed && { pressed }) });
    for (const old of [...this.#spots.keys()].slice(0, -KEPT)) this.#spots.delete(old);
    this.#keep();
    if (carry && chasing) this.#chase(false); // 追っている途中で、入れ物だけが閉じた。後ろは、まだ着いていない
  }

  /**
   * 前に見ていた所へ戻す。中身がまだ届いていなければ、届くまで追う。本人が触ったら、そこでやめる（入れ物の中を触ったなら、その中だけ）。
   * focus：押したリンクへ、焦点も戻す（見つかるまでの焦点は、呼ぶ側が置く）。
   */
  restore(key: string, focus: boolean) {
    this.#stop?.();
    this.#now = key;
    const spot = this.#spot();
    if (spot && this.#spots.delete(key)) this.#spots.set(key, spot); // いま使った物は、いちばん新しい所へ（start が捨てるのは、古いほうから）
    this.#keep();
    this.#chase(focus);
  }

  #chase(focus: boolean) {
    const spot = this.#spot();
    if (!spot) return;
    /** 本人が触った入れ物（`data-pane`）。その中だけ、戻すのをやめる。 */
    const touched = new Set<string>();
    let looking = focus && spot.pressed !== undefined;
    const waitingAt = document.activeElement;
    const step = () => {
      const to = scrollOf(spot.y);
      window.scrollTo(0, to);
      let there = Math.abs(window.scrollY - to) < 1;
      for (const [name, [left, top]] of Object.entries(spot.panes)) {
        if (touched.has(name)) continue;
        const pane = paneAt(name);
        pane?.scrollTo(left, top);
        there &&= pane !== null && Math.abs(pane.scrollTop - top) < 1 && Math.abs(pane.scrollLeft - left) < 1;
      }
      if (looking && spot.pressed) {
        const link = linkOf(spot.pressed);
        const box = link?.closest('[role="dialog"]') ?? null;
        const now = document.activeElement;
        // 入れ物の中のリンクは、入れ物に焦点が来てから（開くとき、部品が、入れ物に焦点を置く）。
        if (link && (box === null || box.contains(now))) {
          // 待っているあいだに、本人が別の所へ移っていたら、動かさない。Tab では行けない所（入れ物・中身の面・本文の題）なら、着いた物が、とりあえず置いただけ。
          const isPut = now === waitingAt || (now instanceof HTMLElement && now.tabIndex < 0 && now.closest('[role="dialog"]') === box);
          if (isPut) link.focus({ preventScroll: true });
          looking = false;
        }
      }
      return there && !looking;
    };
    if (step()) return;
    const again = () => {
      if (step()) stop();
    };
    // 規格外：送る位置だけを書く（大きさは、変わらない）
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
      window.removeEventListener('focusin', again);
      for (const type of TAKEN_OVER) window.removeEventListener(type, taken, true);
    };
    const taken = ({ target }: Event) => {
      const box = target instanceof Element ? target.closest<HTMLElement>('[role="dialog"]') : null;
      if (box) touched.add(box.dataset['pane'] ?? '');
      else stop();
    };
    window.addEventListener('focusin', again);
    for (const type of TAKEN_OVER) window.addEventListener(type, taken, { capture: true, passive: true });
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
