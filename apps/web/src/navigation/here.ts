// いまの所（DK-0138・DK-0139）。枠と画面が使う。
import { type Sheet, SHEETS } from '@eliterundb/domain';
import { Outlet, useRouteContext } from '@tanstack/react-router';
import { createContext, type RefObject, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { withoutHash } from './fresh.ts';
import { type Came, type Here, SiteContext } from './site.tsx';

export type { Came, Here };

/** 枠の中で、画面が入る所。 */
export const Screen = Outlet;

/** いまの所。出ている画面と、いつも一緒に替わる（住所が先に替わって、束を待っているあいだは、前の所）。 */
export const useHere = (): Here => useRouteContext({ from: '__root__', select: (context) => (context as { here: Here }).here });

export function useSite() {
  const site = useContext(SiteContext);
  if (!site) throw new Error('移る仕組みは、SiteView の中で使います。');
  return site;
}

/** いまの画面に、どう着いたか（DK-0156）。同じ画面にいるあいだは、替わらない（条件・入れ物・選んだ物が替わっても）。 */
export const useCame = (): Came => useSite().came(useHere());

/** いま描いている所：0 は画面、1・2 は、重ねた入れ物（下から）。 */
export const SheetLevel = createContext(0);

// ---- 名前が、中身で決まる画面と入れ物の、題 ----
const given = new Map<number, { name: string; owner: symbol }>();
const watchers = new Set<() => void>();
const tell = () => {
  for (const heard of watchers) heard();
};
const watch = (heard: () => void) => {
  watchers.add(heard);
  return () => void watchers.delete(heard);
};

/**
 * 番号で選んだ物の名前を、パンくずと題に出す（画面が、名前が分かったら呼ぶ。分からないあいだは null）。住所と履歴には、入れない。
 * 重ねた入れ物の中で呼ぶと、その入れ物の見出しの全部になる（「Mavuika の詳細」）。
 */
export function useName(name: string | null) {
  const level = useContext(SheetLevel);
  useLayoutEffect(() => {
    if (name === null) return;
    const owner = Symbol('name');
    given.set(level, { name, owner });
    tell();
    return () => {
      if (given.get(level)?.owner !== owner) return;
      given.delete(level);
      tell();
    };
  }, [name, level]);
}
export const useGivenName = (level = 0) => useSyncExternalStore(watch, () => given.get(level)?.name ?? null);

/** いちばん上の入れ物の、見出し。無ければ null。 */
export function useTopTitle(sheets: readonly Sheet[]): string | null {
  const name = useGivenName(sheets.length);
  const top = sheets.at(-1);
  return top ? (name ?? SHEETS[top.name]?.title ?? null) : null;
}

const SITE = 'EliteRunDB';

/**
 * 枠が呼ぶ：移ったときの、題・焦点・スクロール。plain：画面の名前（番号で選んだ物の名前が分かれば、頭に付ける）。
 * over：重ねた入れ物の見出し（ブラウザの題の、頭に付ける）。moved：別の場所に来たときに呼ぶ。
 * alone：画面のかわりの物を見せている（題は plain だけにし、残っている画面と入れ物の名前を、付けない）。返すもの：題（中身の面に、読み上げの名前として付ける）。
 */
export function useArrival(main: RefObject<HTMLElement | null>, plain: string, over: string | null, moved: () => void, alone: boolean) {
  const site = useSite();
  const here = useHere();
  const name = useGivenName();
  const title = name === null || alone ? plain : `${name} - ${plain}`;
  const told = useRef(moved);
  useLayoutEffect(() => {
    told.current = moved;
  });
  // 面の名前（aria-label）が、先に付いてから、焦点を移す（読まれるのが、新しい名前になる）。
  useLayoutEffect(() => {
    if (site.arrive(here, main.current)) told.current();
  }, [site, here, main]);
  useEffect(() => {
    document.title = (alone ? [title, SITE] : [over, here.page === 'home' ? null : title, SITE]).filter((part) => part !== null).join(' - ');
    if (over !== null) site.names.set(withoutHash(here.href), over);
  }, [site, here, title, over, alone]);
  return title;
}

/** 開いた住所に、この版の知らない物があるか。新しい版があれば、読み込み直す（書きかけがあれば、しない）。見終わるまで、true を返す。 */
export function useLooking(): boolean {
  const { reloadOnce } = useSite();
  const { href, strange } = useHere();
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    if (!strange) return;
    let gone = false;
    void reloadOnce(href).then((reloading) => {
      if (!reloading && !gone) setSettled(href);
    });
    return () => {
      gone = true;
    };
  }, [reloadOnce, href, strange]);
  return strange && settled !== href;
}

/** サイトの新しい版が、載っているか。画面に戻ってきたときに、間を空けて、見に行く。 */
export function useNewer(): boolean {
  const { fresh } = useSite();
  useEffect(() => {
    let last = Date.now();
    const back = () => {
      if (document.visibilityState === 'hidden' || Date.now() - last < 30 * 60_000) return;
      last = Date.now();
      void fresh.look();
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [fresh]);
  return useSyncExternalStore(fresh.subscribe, fresh.newer);
}
