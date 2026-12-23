// ゲームの中の名前を、読み取った文字から引く（DK-0100。GA-DEC-0019）。画面から読んだ文字は、幅・空白・記号が、そろわず、読み違いも混ざる。
//
// - そろえて、同じになれば、`same`。同じ名前のものが2つ以上あれば（旅人）、全部を返す。
// - 同じにならなければ、`near`：近い順の候補を返す（無ければ、空）。1つしか無くても、決めつけない。選ぶのは、呼ぶ側か、本人。
// - 日本語の名前と、英語の名前の、どちらでも引ける。どちらで引けたかは、返さない。
import type { GameName } from './catalog.ts';

/** 候補の数の上限。 */
export const NEAR_MAX = 5;

/** 読み取った文字の長さの上限。越えるものは、名前ではない（何も返さない）。 */
export const READ_NAME_MAX = 100;

/** 引いた結果。 */
export type NameMatch<T> = { readonly type: 'same' | 'near'; readonly entries: readonly T[] };

// 仮名のあとの、横棒に見える字（長音・ハイフン・ダッシュ・マイナス・漢字の一・罫線）は、どれも、長音にそろえる。
const BARS = /(?<=[\p{Script=Hiragana}\p{Script=Katakana}])[-‐-―−ー─━一]/gu;
// 名前の中の、区切りと、囲み（中黒・点・引用符・括弧）と、空白。読み取りで、落ちたり、増えたりする。
const MARKS = /[\p{P}\p{S}\p{Z}\p{C}]/gu;

/** 幅・大文字と小文字・空白・記号を、そろえる。 */
export function plainName(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(BARS, 'ー').replace(MARKS, '');
}

// 見た目が、ほとんど同じで、読み違えやすい字。左を、右にそろえる。
const LOOKS: Readonly<Record<string, string>> = Object.fromEntries(
  ['ヘへ', 'ベべ', 'ペぺ', 'リり', 'ニ二', 'ロ口', 'カ力', 'タ夕', 'ト卜', 'ハ八', 'エ工', 'ミ三', 'チ千', 'オ才', 'l1', 'i1', 'o0'].map((pair) => Array.from(pair)),
);
const SMALL: Readonly<Record<string, string>> = Object.fromEntries(['ァア', 'ィイ', 'ゥウ', 'ェエ', 'ォオ', 'ッツ', 'ャヤ', 'ュユ', 'ョヨ', 'ヮワ', 'っつ', 'ゃや', 'ゅゆ', 'ょよ'].map((pair) => Array.from(pair)));

/** 見た目が同じ字を、そろえる（近さを測るときだけに使う）。 */
const looksOf = (plain: string): readonly string[] =>
  Array.from(plain, (char) => {
    const large = SMALL[char] ?? char;
    return LOOKS[large] ?? large;
  });

/** 2つの字の並びの違い（足す・消す・替える、の回数）。 */
function distance(a: readonly string[], b: readonly string[]): number {
  let above = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (const [i, from] of a.entries()) {
    const row = [i + 1];
    for (const [j, to] of b.entries()) row.push(Math.min((row[j] ?? 0) + 1, (above[j + 1] ?? 0) + 1, (above[j] ?? 0) + (from === to ? 0 : 1)));
    above = row;
  }
  return above[b.length] ?? 0;
}

/** 候補に入れる、違いの上限。短い名前（2〜3字）でも、1字の読み違いは、拾う。 */
const reach = (length: number): number => Math.max(1, Math.floor(length / 3));

/** 読み取った文字 `text` から、`entries` の中のものを引く。 */
export function matchName<T extends { readonly key: string; readonly name: GameName }>(text: string, entries: readonly T[]): NameMatch<T> {
  const nothing = { type: 'near', entries: [] } as const;
  if (text.length > READ_NAME_MAX) return nothing;
  const read = plainName(text);
  if (read === '') return nothing;
  const same = entries.filter(({ name }) => plainName(name.ja) === read || plainName(name.en) === read);
  if (same.length > 0) return { type: 'same', entries: same };
  const looks = looksOf(read);
  const near = entries.flatMap((entry) => {
    const gaps = [entry.name.ja, entry.name.en].flatMap((name) => {
      const other = looksOf(plainName(name));
      const gap = distance(looks, other);
      return gap <= reach(Math.max(looks.length, other.length)) ? [gap] : [];
    });
    return gaps.length > 0 ? [{ entry, gap: Math.min(...gaps) }] : [];
  });
  near.sort((a, b) => a.gap - b.gap || (a.entry.key < b.entry.key ? -1 : 1));
  return { type: 'near', entries: near.slice(0, NEAR_MAX).map(({ entry }) => entry) };
}
