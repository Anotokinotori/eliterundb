// まるごと、1つの機能のものである画面（MOD-DEC-0014。DK-0166）。その機能を止めているあいだは、開いたときに知らせて、前の画面へ戻す。
// 画面を作ったら、screens.ts の行と一緒に、ここに1行足す。画面の一部だけが使う機能は、書かない（その場所に、frame/resting.tsx の Resting を出す）。
import type { NewsEntry } from '../app/news.ts';
import type { PageFeatures } from '../app/status.ts';

export const PAGE_FEATURES: PageFeatures = {};

/** 本人への知らせの中身を見せる所（DK-0167）。その画面を作ったら、`{ to: addressOf(…), label: '申請の状況' }` に替える。 */
export const NEWS: NewsEntry | null = null;
