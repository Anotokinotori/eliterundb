// 記録の一覧の答え（DK-0144）と、集計に使う分の答え（DK-0171）。作り方は、同じ。変わっていなければ、印の1行だけを読んで答える。
//
// - 先に、今の印を読む。続きの値が、今の印のものでなければ、一覧の表を読まずに断る（`changed`。はじめから聞き直す）。
//   聞いた側が、今の `ETag` を持っていれば、「変わっていない」とだけ答える。
// - 出来上がった答えを、実行環境のメモリに覚える。使うのは、今の印が、覚えたときの印と同じあいだだけ。覚えるときの印は、一覧と同じ取引で
//   読んだもの（先に読んだ印では、覚えない）。覚えの鍵になる続きの値は、サーバーが作ったものだけ。数にも、上限がある。
// - 印が無ければ、`ETag` を付けず、覚えず、毎回読む。
// - 要求をまたいで持つのは、出来上がった答えだけ（読んでいる途中の処理は、持たない）。
import type { SharedDb } from '../shared/db.ts';
import type { PublicReply } from './showing.ts';
import { partsPage, shownPage, type ShownText } from './shown.ts';
import { holds, nextOf, type Place, placeOf, readMark, tagOf } from './shown-mark.ts';

/** 1回の答えに入れる記録の数：一覧と、集計に使う分（ルートの点が入るので、少ない）。 */
export const PAGE_SIZE = 500;
export const PARTS_PAGE_SIZE = 200;
/** 覚える答えの数の上限。越えた分は、覚えずに、毎回読む。 */
export const HELD_PAGES = 16;

export type ListAsk = { /** 続きの値（はじめからなら null）。 */ readonly after: string | null; /** 載せた版。 */ readonly commit: string | null; /** 送られてきた `If-None-Match`。 */ readonly held: string | null };

/** 1回分ずつ答える所を、1つ作る（覚えは、ここに1つ）。`read` は、1回分を、印と一緒に読む所。 */
function inPages<Page extends object>(read: (db: SharedDb, after: Place | null, size: number) => Promise<{ readonly mark: string | null; readonly page: ShownText<Page> }>, size: number, most: number) {
  let kept: { readonly mark: string; readonly pages: Map<string, ShownText<Page>> } | null = null;
  return async (db: SharedDb, { after, commit, held }: ListAsk): Promise<PublicReply<Page, 'changed'> | null> => {
    let place: Place | null = null;
    if (after !== null && (place = placeOf(after)) === null) return null;
    const now = await readMark(db);
    if (place !== null && after !== (await nextOf(now, place))) return { refused: 'changed' };
    const tag = await tagOf(commit, now);
    if (tag !== null && holds(held, tag)) return { unchanged: tag };
    const key = after ?? '';
    const known = kept !== null && kept.mark === now ? kept.pages.get(key) : undefined;
    if (known !== undefined) return { show: known, tag };
    const { mark, page } = await read(db, place, size);
    if (after !== null && mark !== now) return { refused: 'changed' };
    if (mark !== null) {
      if (kept?.mark !== mark) kept = { mark, pages: new Map() };
      if (kept.pages.size < most) kept.pages.set(key, page);
    }
    return { show: page, tag: await tagOf(commit, mark) };
  };
}

/** 一覧の答えを作る所・集計に使う分の答えを作る所（試験は、件数と上限を小さくして作る）。 */
export const shownList = (size = PAGE_SIZE, most = HELD_PAGES) => inPages(shownPage, size, most);
export const shownParts = (size = PARTS_PAGE_SIZE, most = HELD_PAGES) => inPages(partsPage, size, most);
/** この Worker の、一覧の答えと、集計に使う分の答え。 */
export const listShown = shownList();
export const listParts = shownParts();
