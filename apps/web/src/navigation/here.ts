// いまの所（DK-0134・DK-0135）。枠と画面が使う。
import { Outlet, useRouteContext } from '@tanstack/react-router';
import { type RefObject, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { type Here, SiteContext } from './site.tsx';

export type { Here };

/** 枠の中で、画面が入る所。 */
export const Screen = Outlet;

/** いまの所。出ている画面と、いつも一緒に替わる（住所が先に替わって、束を待っているあいだは、前の所）。 */
export const useHere = (): Here => useRouteContext({ from: '__root__', select: (context) => (context as { here: Here }).here });

export function useSite() {
  const site = useContext(SiteContext);
  if (!site) throw new Error('移る仕組みは、SiteView の中で使います。');
  return site;
}

// ---- 名前が、中身で決まる画面の、題 ----
let given: { name: string; owner: symbol } | null = null;
const watchers = new Set<() => void>();
const tell = () => {
  for (const heard of watchers) heard();
};
const watch = (heard: () => void) => {
  watchers.add(heard);
  return () => void watchers.delete(heard);
};

/** 番号で選んだ物の名前を、パンくずと題に出す（画面が、名前が分かったら呼ぶ。分からないあいだは null）。住所と履歴には、入れない。 */
export function useName(name: string | null) {
  useLayoutEffect(() => {
    if (name === null) return;
    const owner = Symbol('name');
    given = { name, owner };
    tell();
    return () => {
      if (given?.owner !== owner) return;
      given = null;
      tell();
    };
  }, [name]);
}
export const useGivenName = () => useSyncExternalStore(watch, () => given?.name ?? null);

const SITE = 'EliteRunDB';

/**
 * 枠が呼ぶ：移ったときの、題・焦点・スクロール。plain：画面の名前（番号で選んだ物の名前が分かれば、頭に付ける）。
 * moved：別の場所に来たときに呼ぶ。返すもの：題（中身の面に、読み上げの名前として付ける）。
 */
export function useArrival(main: RefObject<HTMLElement | null>, plain: string, moved: () => void) {
  const site = useSite();
  const here = useHere();
  const name = useGivenName();
  const title = name === null ? plain : `${name} - ${plain}`;
  const told = useRef(moved);
  useLayoutEffect(() => {
    told.current = moved;
  });
  // 面の名前（aria-label）が、先に付いてから、焦点を移す（読まれるのが、新しい名前になる）。
  useLayoutEffect(() => {
    if (site.arrive(here, main.current)) told.current();
  }, [site, here, main]);
  useEffect(() => {
    document.title = here.page === 'home' ? SITE : `${title} - ${SITE}`;
  }, [here.page, title]);
  return title;
}

/** 開いた住所に、この版の知らない物があるか。新しい版があれば、読み込み直す。見終わるまで、true を返す。 */
export function useLooking(): boolean {
  const { fresh } = useSite();
  const { href, strange } = useHere();
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    if (!strange) return;
    let gone = false;
    void fresh.reloadOnce(href).then((reloading) => {
      if (!reloading && !gone) setSettled(href);
    });
    return () => {
      gone = true;
    };
  }, [fresh, href, strange]);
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
