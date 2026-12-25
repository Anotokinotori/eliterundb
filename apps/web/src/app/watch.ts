// 端末の保存を読み、変わるたびに読み直す（同期で届いたとき・ほかのタブが書いたときも。DK-0158）。
// Dexie が入るので、あとから読む束からだけ使う（枠からは使わない）。
import { liveQuery } from 'dexie';

/** 読めなかったとき、見張り直すまでの間。 */
const AGAIN_MS = 5_000;

/** 読むたびに heard を呼ぶ（読めなければ null を渡し、間をあけて、また読む）。保存の仕組みが無いブラウザでは、1度も呼ばない。返すもの：やめる関数。 */
export function watchLive<T>(read: () => Promise<T>, heard: (got: { readonly now: T } | null) => void): () => void {
  let wait: ReturnType<typeof setTimeout> | undefined;
  let watching: { unsubscribe: () => void } | undefined;
  const look = () => {
    watching?.unsubscribe();
    // 読めなかったことは、ここで受ける。保存を開けないとき、liveQuery は、値も誤りも、知らせない。
    watching = liveQuery(() =>
      read().then(
        (now) => ({ now }),
        () => null,
      ),
    ).subscribe((got) => {
      heard(got);
      // 1度読めなかった見張りは、そのあと何が書かれても、読み直さない。
      clearTimeout(wait);
      if (!got) wait = setTimeout(look, AGAIN_MS);
    });
  };
  look();
  return () => {
    clearTimeout(wait);
    watching?.unsubscribe();
  };
}
