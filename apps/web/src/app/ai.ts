// AI 相談のつなぎの今と、入口の行き先（AI-DEC-0002。DK-0157）。サーバーに聞いて `tell` で書くのは、AI 相談の画面の作業。
import type { PageKey } from '@eliterundb/domain';

let connected = false;
const watchers = new Set<() => void>();

export const aiLink = {
  subscribe: (heard: () => void) => {
    watchers.add(heard);
    return () => void watchers.delete(heard);
  },
  /** つながっているか。まだ分からないあいだは、つながっていないとみる。 */
  shown: () => connected,
  tell: (next: boolean) => {
    connected = next;
    for (const heard of watchers) heard();
  },
};

/** 入口（右下のピル）の行き先：つながっていなければ準備、つながっていれば許可の管理。その画面が、まだ作られていなければ null（入口を出さない）。 */
export function aiEntry(linked: boolean, made: (page: PageKey) => boolean): 'ai' | 'aiSetup' | null {
  const page = linked ? 'ai' : 'aiSetup';
  return made(page) ? page : null;
}
