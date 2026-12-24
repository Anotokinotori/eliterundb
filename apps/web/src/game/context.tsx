import type { Catalog } from '@eliterundb/domain';
import { createContext, type ReactNode, useContext, useMemo } from 'react';
import type { PicturesShown } from '../sync/pictures.ts';

/** ゲームの物の部品が使う、表と、絵の場所の引き方。 */
export type Game = { catalog: Catalog; src: PicturesShown['src'] };

const Context = createContext<Game | null>(null);

/**
 * ゲームの物の部品（src/game/）に、表と、絵の引き方を渡す（DK-0125）。画面の入口に、1つ置く。
 * 部品は、名前（番号）だけを受けて、残りをここから引く。止めている・届いていない・承認の前、の違いは、`src` が空かどうかに、まとまっている。
 */
export function GameProvider({ catalog, src, children }: Game & { children: ReactNode }) {
  const game = useMemo(() => ({ catalog, src }), [catalog, src]);
  return <Context value={game}>{children}</Context>;
}

export function useGame(): Game {
  const game = useContext(Context);
  if (!game) throw new Error('ゲームの物の部品は、GameProvider の中に置きます。');
  return game;
}
