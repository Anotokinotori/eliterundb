import { BagIcon, CharacterIcon, type Icon, type IconProps, RouteIcon, WishIcon } from '../ui/icons.tsx';

export type EntryName = 'route' | 'wish' | 'bag' | 'character';
const LINES: Record<EntryName, Icon> = { route: RouteIcon, wish: WishIcon, bag: BagIcon, character: CharacterIcon };

/**
 * ヘッダーと総合メニューの、4つの入口の絵。
 * 本家の絵（UI-DEC-0082）は、画像の置き場所に、まだ無い（BS07 の作業）。載ったら、ここだけを直す：届くまで・止めているあいだは、この線の絵のまま。
 */
export function EntryIcon({ of, size = 'l' }: { of: EntryName; size?: IconProps['size'] }) {
  const Line = LINES[of];
  return <Line {...(size ? { size } : {})} />;
}
