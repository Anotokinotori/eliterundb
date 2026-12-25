import { useSyncExternalStore } from 'react';

/** 幅の区切り（theme.css の --breakpoint-*）。値は CSS から読む（ここに写さない）。 */
export type Breakpoint = 'md' | 'lg';

const lists = new Map<Breakpoint, MediaQueryList>();
function list(at: Breakpoint) {
  let found = lists.get(at);
  if (!found) {
    const width = getComputedStyle(document.documentElement).getPropertyValue(`--breakpoint-${at}`).trim();
    if (!width) throw new Error(`幅の区切り（--breakpoint-${at}）が読めません。design/index.css を先に読み込みます。`);
    found = window.matchMedia(`(width >= ${width})`);
    lists.set(at, found);
  }
  return found;
}

/**
 * 画面の幅が、区切りより広いか。並べ方だけの違いは、CSS（md: と lg:）で書く。
 * これを使うのは、幅で、動きや読み上げの形が変わるときだけ。
 */
export function useWiderThan(at: Breakpoint) {
  return useSyncExternalStore(
    (changed) => {
      list(at).addEventListener('change', changed);
      return () => list(at).removeEventListener('change', changed);
    },
    () => list(at).matches,
  );
}

const useMedia = (query: string) =>
  useSyncExternalStore(
    (changed) => {
      const media = window.matchMedia(query);
      media.addEventListener('change', changed);
      return () => media.removeEventListener('change', changed);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );

/** 動きを減らす設定か。長さは base.css が 0 にする。これを使うのは、動く物の代わりに、止めた物を並べるなど、形が変わるときだけ。 */
export const useLessMotion = () => useMedia('(prefers-reduced-motion: reduce)');

/** 指だけで使う端末か（スマホとタブレット）。画面の並びは、これでなく、幅で決める。使うのは、その端末では出来ないことを、言い分けるときだけ。 */
export const useTouchOnly = () => useMedia('(hover: none) and (pointer: coarse)');
