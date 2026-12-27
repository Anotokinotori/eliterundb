// 自分の記録が、公開の記録の一覧に、どう載っているか（UI-DEC-0111。DK-0179）。何も読みに行かない（読むのは use-listing.ts）。
import { type CostDivision, isFrontCategory, type ListedRecord, type Ranked, rankingOf, type RecordCategory, type RecordList, type RecordSource, type RecordSummary, type RunnerName } from '@eliterundb/domain';

/** 自分の記録と申請を見る道（`/api/records/own`）の答えのうち、ここが使う分。 */
export type Own = {
  readonly runner: { readonly id: string; readonly name: RunnerName } | null;
  readonly records: readonly { readonly id: string; readonly hidden: boolean; readonly dropped: object | null; readonly source: RecordSource | null; readonly summary: RecordSummary }[];
};
/** rank：順位。付かない記録（古い決まり）と、一覧を読めていないときは、null。low：低凸。 */
export type Listing = Omit<ListedRecord, 'publishedAt'> & { readonly rank: number | null; readonly low: boolean };

/** 数えるのは、ホームが、はじめに出す一覧（全部の部門）。どの記録も、必ず入る。 */
const DIVISION: CostDivision = 'unlimited';

export const onShow = ({ records }: Own) => records.filter(({ hidden, dropped }) => !hidden && dropped === null);

/** 出ている記録が、1つも無い訳。 */
export type NoneWhy = 'none' | 'dropped' | 'hidden';
export const noneWhy = ({ records }: Own): NoneWhy => (records.some(({ hidden, dropped }) => hidden && dropped === null) ? 'hidden' : records.length > 0 ? 'dropped' : 'none');

/** ホームで、先に見つかる順：前面の区分 → ほかの区分 → 古い決まり。 */
const reach = ({ summary: { rules } }: Listing) => (rules.kind === 'legacy' ? 2 : isFrontCategory(rules.category) ? 0 : 1);
const best = (a: Listing, b: Listing) => reach(a) - reach(b) || (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.summary.totalMs - b.summary.totalMs || (a.id < b.id ? -1 : 1);

/**
 * 見せる1行：出ている記録のうち、ホームで、いちばん上に載っている物。
 * list が null（一覧を読めない）なら、順位なしで、自分の記録の答えだけから作る。一覧の中に、自分の記録が1つも無ければ、null。
 */
export function listingOf(own: Own, list: RecordList | null): Listing | null {
  const mine = onShow(own);
  const ids = new Set(mine.map(({ id }) => id));
  const runners = own.runner === null ? [] : [own.runner];
  const found = list === null ? mine.map((record) => ({ ...record, runners, loadExcludedMs: null })) : list.records.filter(({ id }) => ids.has(id));
  /** 順位は、区分ごとに1度だけ数える（一覧の全部を並べるので、記録の多い人では、その数だけ重くなる）。 */
  const counted = new Map<string, readonly Ranked[]>();
  const rankingIn = (all: RecordList, category: RecordCategory) => {
    const key = JSON.stringify(category);
    const ranking = counted.get(key) ?? rankingOf(all, category, DIVISION);
    counted.set(key, ranking);
    return ranking;
  };
  const rows = found.map(({ id, runners, loadExcludedMs, source, summary }): Listing => {
    const { rules } = summary;
    const ranked = list === null || rules.kind === 'legacy' ? undefined : rankingIn(list, rules.category).find(({ record }) => record.id === id);
    return { id, runners, loadExcludedMs, source, summary, rank: ranked?.rank ?? null, low: ranked?.cost.lowConstellationTag ?? false };
  });
  return rows.reduce<Listing | null>((top, row) => (top === null || best(row, top) < 0 ? row : top), null);
}
