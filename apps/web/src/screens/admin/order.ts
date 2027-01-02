// 確認待ちの並び：どの種類も混ぜて、古い順。

/** 並びに要る分。upTo：まだ読んでいない続きがあるとき、読んである分の終わりの時刻。 */
type Kind<T> = { readonly what: string; readonly items: readonly T[] | null; readonly upTo: number | null };

/**
 * 古い順に並べ、後回しにした分は、後回しにした順に、後ろへ。
 * どれかの種類に、まだ読んでいない続きがあれば、読んである分の終わりより新しいものは、どの種類も、まだ出さない（あとから、古いものが割り込む）。
 * open：いま開いている1件。いつも残す。
 */
export function lineUp<T extends { readonly key: string; readonly at: number }>(kinds: readonly Kind<T>[], later: readonly string[], open: string | null): (T & { readonly what: string })[] {
  const end = Math.min(...kinds.map(({ upTo }) => upTo ?? Infinity));
  const turn = ({ key }: T) => later.indexOf(key); // 後回しでないものは、-1
  return kinds
    .flatMap(({ what, items }) => items?.map((item) => ({ ...item, what })) ?? [])
    .filter(({ key, at }) => at <= end || key === open)
    .sort((a, b) => turn(a) - turn(b) || a.at - b.at);
}
