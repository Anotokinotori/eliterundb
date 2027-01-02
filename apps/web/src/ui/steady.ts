// 押すまぎわに、上の何かが増えたり縮んだりして、指の下に来た操作を、受けない。
import { type MouseEvent, type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { FRESH } from './fresh.ts';
import { watchSize } from './size.ts';

/** ページの中の場所（まん中。押したときに少し縮む動きでは、変わらない）。 */
export type Place = { readonly x: number; readonly y: number };
/** 測った1回分。y・most：送った位置と、送れる限り。places：操作ごとの場所。 */
export type Look<K> = { readonly y: number; readonly most: number; readonly places: ReadonlyMap<K, Place> };

/** 前に測ってから、ひとりでに動いた操作。送っただけなら、動いていない。ページが縮んで、送った位置が戻されたら、どれも動いた。はじめて見る操作は、数えない。 */
export function shifted<K>(before: Look<K>, now: Look<K>): K[] {
  const pulled = before.y > now.most + 1;
  return [...now.places].flatMap(([key, { x, y }]) => {
    const was = before.places.get(key);
    return was !== undefined && (pulled || Math.abs(was.x - x) > 1 || Math.abs(was.y - y) > 1) ? [key] : [];
  });
}

function lookAt(box: HTMLElement): Look<Element> {
  const most = Math.max(0, document.documentElement.scrollHeight - innerHeight);
  const places = [...box.querySelectorAll('button')].map((one) => {
    const { left, top, width, height } = one.getBoundingClientRect();
    return [one, { x: left + width / 2 + scrollX, y: top + height / 2 + scrollY }] as const;
  });
  return { y: Math.min(scrollY, most), most, places: new Map(places) };
}

/** 入れ物から上の、高さが変わると、中の操作がずれる物。 */
function around(box: Element): Set<Element> {
  const all = new Set([box]);
  for (let up = box.parentElement; up !== null; up = up.parentElement) for (const one of [up, ...up.children]) all.add(one);
  return all;
}

/**
 * box の中のボタンが、ひとりでに動いてから FRESH のあいだ、そのボタンへの、指とマウスの押しを止める。返すもの：box の onClickCapture に渡す関数。
 * 指を置いたまま、場所が動いて、離したときに別のボタンが下にあると、そのボタンが押されたことになる。これは、どれだけ長く置いていても止める。
 * キーで押した分は、場所によらないので、通す。見張りが知らせる前に押されることもあるので、押されたときにも測る。
 */
export function useSteady(box: RefObject<HTMLElement | null>) {
  const last = useRef<Look<Element> | null>(null);
  const moved = useRef(new WeakMap<Element, number>());
  /** いま置いている指（マウス）が、はじめに触れたボタン（ボタンでなければ null）。置いていなければ undefined。 */
  const held = useRef<Element | null | undefined>(undefined);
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
    const down = ({ target }: Event) => {
      held.current = (target as Element).closest('button');
    };
    const cancel = () => {
      held.current = undefined;
    };
    window.addEventListener('scroll', look, { passive: true });
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointercancel', cancel, true);
    return () => {
      stop();
      window.removeEventListener('scroll', look);
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointercancel', cancel, true);
    };
  }, [box, look]);
  return (event: MouseEvent) => {
    const one = (event.target as Element).closest('button');
    const from = held.current;
    held.current = undefined;
    if (event.detail === 0 || one === null) return;
    look();
    const isSame = from === undefined || from === one;
    if (isSame && event.timeStamp - (moved.current.get(one) ?? -Infinity) >= FRESH) return;
    event.preventDefault();
    event.stopPropagation();
  };
}
