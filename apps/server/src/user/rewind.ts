// 利用者ごとの入れ物（Durable Object。SQLite。DK-0009）を、1人分だけ、前の時点に戻すこと（DK-0094・DK-0095）の、決まり。起きたときに、戻ったかを
// 見分けることと、戻す先を断ること。どれも、値から値を出すだけ（入れ物の表は、読まない・書かない。表と、読み書きは、rewind-mark.ts）。
// 流れ（いつ・どの順に呼ぶか）は、user-store.ts。断る決まりの、残りの半分は、admin/copies.ts の `rewindCopyOf`。
//
// - 前の時点に戻すと、入れ物の表は、全部、戻る（印も）。なので、戻ったことは、入れ物の中だけを見ても、分からない。戻さない置き場所
//   （記録の入れ物。recovery/cuts.ts の `CopyRestore`）の行と、入れ物の印を、入れ物が起きるたびに、見比べる（`arrivalOf`）。
import type { CopyOutcome, CopyRestore } from '../recovery/cuts.ts';

/** 戻せる、いちばん古い時点（今から。事業者の文書では、30 日前まで。端で、戻し始めてから外れないように、1時間、内側にする）。 */
export const REWIND_MAX_MS = 30 * 24 * 60 * 60 * 1000 - 60 * 60 * 1000;

/** 印の今。まだ何も無ければ、`settled` は 0。 */
export type Mark = { readonly settled: number; readonly how: CopyOutcome; readonly broken: boolean; readonly leaving: number | null };

/** 戻す先：時刻か、前の復元（その `at`）の、戻す前。 */
export type RewindTarget = { readonly to: number } | { readonly undo: number };

/**
 * 入れ物が、戻すのを断る訳。`erasing`：写しを消す予約がある。`erased`：写しを消した時（か、消すと決めた時）より前。`discarded`：前の復元のあと、
 * 同期の止めを外した時より前（外したあとの端末が見た世代を、その時点の写しは、知らない）。`gone`：戻す前へ戻る印が、無い。
 */
export type RewindRefusal = 'erasing' | 'erased' | 'discarded' | 'gone';

/**
 * 起きたときの様子。`usual`：ふつう（言い直す結果があれば、`again`）。`stayed`：戻らなかった。`back`：戻っていて、まだ直していない
 * （前に、戻らなかった、と書いた行でも。事業者が、頼みを、あとから聞き入れたとき）。
 */
export type Arrival = { readonly is: 'usual'; readonly again: CopyOutcome | null } | { readonly is: 'stayed' | 'back'; readonly restore: CopyRestore };

/** 記録の入れ物の行（新しい順）と、印から、起きたときの様子を決める。 */
export function arrivalOf([latest]: readonly CopyRestore[], mark: Mark): Arrival {
  if (latest === undefined || mark.settled > latest.at) return { is: 'usual', again: null };
  if (mark.settled === latest.at) return { is: 'usual', again: latest.outcome === null ? mark.how : null };
  return { is: mark.leaving === latest.at ? 'stayed' : 'back', restore: latest };
}

/** 戻らなかった分（`stayed`）を、除いた並び。管理者に見せる・断る・戻す前へ戻るときは、こちらを見る（起きたときの見分けだけが、全部を見る）。 */
export const wentBack = (rows: readonly CopyRestore[]): readonly CopyRestore[] => rows.filter((row) => row.outcome !== 'stayed');

/** 前の復元のうち、そのあとに止めを外した、いちばん新しいもの。 */
const lastOpened = (rows: readonly CopyRestore[]) => wentBack(rows).find((row): row is CopyRestore & { readonly openedAt: number } => row.openedAt !== null);

/** 写しを消した時刻と、消すと決めた時刻の記録（どちらも、無ければ、null）の、あとのほう。 */
export const laterOf = (one: number | null, other: number | null): number | null => (one === null || other === null ? (one ?? other) : Math.max(one, other));

/** 断る訳（無ければ、null）。`to` は、戻す先の時刻。`erasedAt` は、写しを消した時刻（`laterOf`）。 */
export function refusalOf(rows: readonly CopyRestore[], to: number, erasedAt: number | null): RewindRefusal | null {
  if (erasedAt !== null && to <= erasedAt) return 'erased';
  const opened = lastOpened(rows);
  return opened !== undefined && to <= opened.openedAt ? 'discarded' : null;
}

/** 戻せる、いちばん古い時刻（管理者に見せる。決まりは、`refusalOf` と同じ）。 */
export const oldestOf = (rows: readonly CopyRestore[], erasedAt: number | null, now: number): number => Math.max(now - REWIND_MAX_MS, erasedAt ?? 0, lastOpened(rows)?.openedAt ?? 0) + 1;

/**
 * 戻った先が、断る決まりより前だったか（時刻から引く印は、およそなので、思ったより前に着くことがある）。
 * `erased`：写しを消す前に着いた。`discarded`：止めを外した復元より前に着いた。
 */
export function overshootOf(rows: readonly CopyRestore[], restore: CopyRestore, mark: Mark, erasedAt: number | null): 'erased' | 'discarded' | null {
  if (restore.erasedAt !== null && (erasedAt ?? 0) < restore.erasedAt) return 'erased';
  const opened = lastOpened(rows.filter((row) => row.at < restore.at));
  return opened !== undefined && mark.settled < opened.at ? 'discarded' : null;
}
