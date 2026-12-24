import { type ComponentProps, type MouseEvent, useContext } from 'react';
import { type Site, SiteContext } from './site.tsx';

export type LinkProps = Omit<ComponentProps<'a'>, 'href' | 'target'> & {
  /** サイトの中の住所。`addressOf()` で作る。 */
  to: string;
  /** 履歴を足さずに、置き換える（条件・並び・選んだまま別の物に替える）。 */
  replace?: boolean;
  /** 移り方を替える（枠の「← 戻る」だけ）。 */
  go?: (site: Site) => void;
  /** 動き出したときに呼ぶ（別のタブで開いたとき・書きかけがあって、やめたときは、呼ばない）。 */
  went?: () => void;
};

/** 別のタブ・別の窓で開く押し方か（ブラウザに任せる）。 */
const elsewhere = (event: MouseEvent) => event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;

/** ふつうに押したときだけ、画面の中で移る。 */
export function follow(event: MouseEvent<HTMLAnchorElement>, site: Site | null, { to, replace = false, go, went }: Pick<LinkProps, 'to' | 'replace' | 'go' | 'went'>) {
  if (!site || event.defaultPrevented || elsewhere(event)) return;
  event.preventDefault();
  site.press(event.currentTarget);
  if (go) go(site);
  else site.go(to, { replace, ...(went && { went }) });
}

/** サイトの中のリンク。ただの `<a>` なので、中ボタン・Ctrl・右クリックは、ブラウザのまま（DK-0138）。 */
export function Link({ to, replace, go, went, onClick, ...rest }: LinkProps) {
  const site = useContext(SiteContext);
  const ready = () => site?.preload(to);
  return (
    <a
      {...rest}
      href={to}
      onPointerEnter={(event) => {
        rest.onPointerEnter?.(event);
        ready();
      }}
      onFocus={(event) => {
        rest.onFocus?.(event);
        ready();
      }}
      onClick={(event) => {
        onClick?.(event);
        follow(event, site, { to, replace, go, went });
      }}
    />
  );
}

/** リンクでない所（送り終わったあとなど）から、移る。押して移る物は、Link にする。 */
export function useGo() {
  const site = useContext(SiteContext);
  if (!site) throw new Error('移る仕組みは、SiteView の中で使います。');
  return site.go;
}
