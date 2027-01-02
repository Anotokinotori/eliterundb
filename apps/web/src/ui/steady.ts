// 押すまぎわに、上の何かが増えたり縮んだりして、指の下に来た操作を、受けない。
import { type MouseEvent, type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { FRESH, isKeyed } from './fresh.ts';
import { isPress } from './keys.ts';
import { watchSize } from './size.ts';

type Spot = { readonly x: number; readonly y: number };
/**
 * 操作のまん中。
 * laid：ページの中の、組み上がりの場所。送った分・滑らせている途中（transform・translate）・押したときに少し縮む動きでは、変わらない。
 * seen：画面の上の場所。上に何かが増えても、ブラウザが送りを合わせれば、変わらない。
 */
export type Place = { readonly laid: Spot; readonly seen: Spot };
/** 測った1回分。scrolls：送れる物（枠・ページ）ごとの、送った位置と、送れる限り。places：操作ごとの場所。 */
export type Look<K> = { readonly scrolls: readonly { readonly y: number; readonly most: number }[]; readonly places: ReadonlyMap<K, Place> };

const isApart = (one: Spot, two: Spot): boolean => Math.abs(one.x - two.x) > 1 || Math.abs(one.y - two.y) > 1;

/** 前に測ってから、ひとりでに動いた操作：組み上がりの場所も、画面の上の場所も、替わったもの。送っただけなら、動いていない。中身が縮んで、送った位置が戻されたら、どれも動いた。あとから出た操作も、数える（はじめに出た分は、数えない）。 */
export function shifted<K>(before: Look<K>, now: Look<K>): K[] {
  const pulled = before.scrolls.some(({ y }, i) => y > (now.scrolls[i]?.most ?? 0) + 1);
  return [...now.places].flatMap(([key, { laid, seen }]) => {
    const was = before.places.get(key);
    const isMoved = was === undefined ? before.places.size > 0 : isApart(was.seen, seen) && (pulled || isApart(was.laid, laid));
    return isMoved ? [key] : [];
  });
}

/** 押せる物。 */
const PRESS = 'button, a[href]';

/** 入れ物を送る物の全部：外側の、送れる枠と、ページ。 */
function scrollersOf(box: Element): Element[] {
  const all: Element[] = [document.documentElement];
  for (let up = box.parentElement; up !== null && up !== document.body; up = up.parentElement) if (/auto|scroll/.test(getComputedStyle(up).overflowY)) all.push(up);
  return all;
}

/** 外側の物（offsetParent）の、ページの中の場所。並びの行は、どれも外側が同じなので、1回の測りの中では、覚えて使い回す（行ごとにたどると、行が多いとき、送るたびに重い）。 */
function originOf(one: Element | null, known: Map<Element, Spot>): Spot {
  if (!(one instanceof HTMLElement)) return { x: 0, y: 0 };
  const was = known.get(one);
  if (was) return was;
  const { x, y } = originOf(one.offsetParent, known);
  const here = { x: x + one.offsetLeft + one.clientLeft, y: y + one.offsetTop + one.clientTop };
  known.set(one, here);
  return here;
}

function placeOf(one: HTMLElement, known: Map<Element, Spot>): Place {
  const { x, y } = originOf(one.offsetParent, known);
  const { left, top, width, height } = one.getBoundingClientRect();
  return { laid: { x: x + one.offsetLeft + one.offsetWidth / 2, y: y + one.offsetTop + one.offsetHeight / 2 }, seen: { x: left + width / 2, y: top + height / 2 } };
}

function lookAt(box: HTMLElement): Look<Element> {
  const scrolls = scrollersOf(box).map(({ scrollTop, scrollHeight, clientHeight }) => {
    const most = Math.max(0, scrollHeight - clientHeight);
    return { y: Math.min(scrollTop, most), most };
  });
  const known = new Map<Element, Spot>();
  return { scrolls, places: new Map([...box.querySelectorAll<HTMLElement>(PRESS)].map((one) => [one, placeOf(one, known)])) };
}

/** 画面の上の点から、いちばん近い操作。 */
function nearest(box: Element | null, x: number, y: number): Element | null {
  let [best, least]: [Element | null, number] = [null, Infinity];
  for (const one of box?.querySelectorAll(PRESS) ?? []) {
    const { left, right, top, bottom } = one.getBoundingClientRect();
    const far = Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom));
    if (far < least) [best, least] = [one, far];
  }
  return best;
}

/** 入れ物から上の、高さが変わると、中の操作がずれる物。 */
function around(box: Element): Set<Element> {
  const all = new Set([box]);
  for (let up = box.parentElement; up !== null; up = up.parentElement) for (const one of [up, ...up.children]) all.add(one);
  return all;
}

/**
 * box の中のボタン・リンクが、ひとりでに動いてから（あとから出てから）FRESH のあいだ、そこへの、指とマウスの押しを止める。返すもの：box の onClickCapture に渡す関数。
 * 指を置いたまま、場所が動いて、離したときに別のボタンが下にあると、そのボタンが押されたことになる。これは、どれだけ長く置いていても止める。
 * ボタンの少し外を触れたときは、ブラウザが近くのボタンに寄せることがある（iPhone など）：触れた所からいちばん近いボタンで、触れてから動いていなければ、受ける。
 * what：いま出している1件（同じボタンのまま、中身だけ替わる面で渡す）。置いているあいだに替わったら、同じボタンでも止める。
 * キーで押した分は、場所によらないので、通す。ただし、キー（Space は、離したときに押したことになる）を置いているあいだに、出している1件が替わったら、止める。
 * 見張りが知らせる前に押されることもあるので、押されたときにも測る。
 */
export function useSteady(box: RefObject<HTMLElement | null>, what: string | null = null) {
  const last = useRef<Look<Element> | null>(null);
  const moved = useRef(new WeakMap<Element, number>());
  /** いま置いている指（マウス）が、はじめに触れたボタン（ボタンでなければ、いちばん近いもの）と、そのときに出していた1件。still：これよりあとに動いていたら、受けない時刻。置いていなければ null。 */
  const held = useRef<{ readonly one: Element | null; readonly what: string | null; readonly still: number } | null>(null);
  /** いま置いているキー（Space・Enter）と、置いたときに出していた1件。置いていなければ（読み上げの道具の押しも） null。 */
  const keyed = useRef<{ readonly key: string; readonly what: string | null } | null>(null);
  /** いちばん後に来た知らせの、キー。置いているキーの押しかを、これで見る：離した知らせは、来ないことがある（Mac の ⌘ と一緒など）ので、置いたままに見えていても、ほかのキー（近道など）の押しは、止めない。 */
  const heard = useRef('');
  const look = useCallback(() => {
    if (box.current === null) return;
    const now = lookAt(box.current);
    if (last.current !== null) for (const one of shifted(last.current, now)) moved.current.set(one, performance.now());
    last.current = now;
  }, [box]);
  useLayoutEffect(look);
  useEffect(() => {
    if (box.current === null) return;
    const stop = watchSize(around(box.current), look);
    // 中の部品だけが作り直した操作は、大きさも、ここの描き直しも変えない。出たときに見ておかないと、押されたときに「いま出た」とみて断る。
    const born = new MutationObserver(look);
    born.observe(box.current, { childList: true, subtree: true });
    window.addEventListener('scroll', look, { passive: true, capture: true }); // 枠の中を送った分も
    return () => {
      stop();
      born.disconnect();
      window.removeEventListener('scroll', look, true);
    };
  }, [box, look]);
  useLayoutEffect(() => {
    const down = ({ target, clientX, clientY, timeStamp }: PointerEvent) => {
      const one = (target as Element).closest(PRESS);
      held.current = one ? { one, what, still: Infinity } : { one: nearest(box.current, clientX, clientY), what, still: timeStamp };
    };
    const cancel = () => {
      held.current = null;
    };
    const press = (event: KeyboardEvent) => {
      heard.current = event.key;
      if (isPress(event) && (!event.repeat || keyed.current === null)) keyed.current = { key: event.key, what }; // 置きなおしたら、替える
    };
    const drop = () => {
      keyed.current = null;
    };
    const release = ({ key }: KeyboardEvent) => {
      heard.current = key;
      if (key === keyed.current?.key) setTimeout(drop); // 押したことになるのは、離した知らせの、すぐあと
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointercancel', cancel, true);
    window.addEventListener('keydown', press, true);
    window.addEventListener('keyup', release, true);
    window.addEventListener('blur', drop);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointercancel', cancel, true);
      window.removeEventListener('keydown', press, true);
      window.removeEventListener('keyup', release, true);
      window.removeEventListener('blur', drop);
    };
  }, [box, what]);
  return (event: MouseEvent) => {
    const one = (event.target as Element).closest(PRESS);
    if (isKeyed(event)) {
      if (keyed.current === null || keyed.current.key !== heard.current || keyed.current.what === what) return;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const from = held.current;
    held.current = null;
    if (one === null) return;
    look();
    const at = moved.current.get(one) ?? -Infinity;
    const isSame = from === null || (from.one === one && from.what === what && at <= from.still);
    if (isSame && event.timeStamp - at >= FRESH) return;
    event.preventDefault();
    event.stopPropagation();
  };
}
