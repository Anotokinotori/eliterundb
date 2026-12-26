// 公開の記録の一覧と、順位の計算（DK-0143・DK-0145。RANK-DEC-0005・0007@r2・0008・0010・0012、UI-DEC-0024@r2・0110@r2）。
//
// - 順位は、サーバーの一覧の答え（記録と、付いてきた金数の表）だけから計算する。サーバーは、順位を持たない。画面と、AI との接続は、
//   同じここの計算を使う。
// - 計算が受けるのは、全部のページをそろえた一覧（`recordListOf` が作ったもの）だけ。金数の表は、一覧の中にある。
// - 「どの記録を入れるか」（`entrantsOf`・`onePerRunner`）と、「数字を付ける」（`numbered`）は、別。
// - 渡した一覧は、書き換えない。投げない。
import { categoryKey, rankingKey, type RecordCategory } from './category.ts';
import type { Catalog } from './catalog.ts';
import { COST_CLASSES, COST_DIVISIONS, type CostCatalog, type CostClass, type CostDivision } from './cost.ts';
import { recordCost, type RecordCost } from './record.ts';
import { coreTeam, type RecordSummary } from './recordParts.ts';
import type { RecordSource } from './source.ts';

/** 送れる形の、金数の表：分けごとの、名前（鍵）の並び。 */
export type CostTable = { readonly [Kind in 'characters' | 'weapons']: Readonly<Record<CostClass, readonly string[]>> };

/** 表から、金数の分けだけを、送れる形にする。 */
export function costTableOf({ characters, weapons }: Pick<Catalog, 'characters' | 'weapons'>): CostTable {
  const grouped = (entries: readonly { readonly key: string; readonly cost: CostClass }[]) => Object.fromEntries(COST_CLASSES.map((cost) => [cost, entries.flatMap((entry) => (entry.cost === cost ? [entry.key] : []))])) as Record<CostClass, string[]>;
  return { characters: grouped(characters), weapons: grouped(weapons) };
}

/** 送れる形の表を、金数の計算に渡す形に戻す。 */
export function costsOf(table: CostTable): CostCatalog {
  const classes = (kind: keyof CostTable) => new Map(COST_CLASSES.flatMap((cost) => table[kind][cost].map((key) => [key, cost] as const)));
  const [characters, weapons] = [classes('characters'), classes('weapons')];
  return { character: (key) => characters.get(key) ?? null, weapon: (key) => weapons.get(key) ?? null };
}

/**
 * 一覧の1件。
 * - `runners`：走者の、公開する番号と名前（席の順）。
 * - `publishedAt`：掲載した時刻。
 * - `loadExcludedMs`：ロード除外タイム（参考の値）。出していなければ null。
 * - `source`：出どころ。ほかの場所から読んだ記録でなければ null。
 * - `summary`：いつも出すものと、引っ込められる部分の、どれが出ているか。
 */
export type ListedRecord = {
  readonly id: string;
  readonly runners: readonly { readonly id: string; readonly name: { readonly ja: string; readonly romaji: string } }[];
  readonly publishedAt: number;
  readonly loadExcludedMs: number | null;
  readonly source: RecordSource | null;
  readonly summary: RecordSummary;
};

/**
 * 一覧の、1回の答え。
 * - `records`：掲載の新しい順。
 * - `costs`：金数の表。1回めの答えにだけ付く（続きの答えでは null）。
 * - `after`：この答えを聞いたときの、続きの値。1回めなら null。前の答えの `next` と、同じはず。
 * - `next`：続きを聞くときに渡す値。もう無ければ null。
 */
export type RecordListPage = { readonly records: readonly ListedRecord[]; readonly costs: CostTable | null; readonly after: string | null; readonly next: string | null };

declare const WHOLE: unique symbol;
/** 全部のページをそろえた一覧。 */
export type RecordList = { readonly records: readonly ListedRecord[]; readonly costs: CostTable; readonly [WHOLE]: true };

/** 受け取ったページ（聞いた順）が、はじめから終わりまで、続きの順にそろっているか（どのページも、前のページの続き）。 */
export const isWhole = (pages: readonly Pick<RecordListPage, 'after' | 'next'>[]): boolean =>
  pages.at(-1)?.next === null && pages.every((page, at) => (at === 0 ? page.after === null : page.after !== null && page.after === pages[at - 1]?.next));

/** 受け取ったページを、1つの一覧にする。そろっていない（`isWhole`。抜け・重なり・入れ替わり・違う一覧の混ざり）か、金数の表が無ければ、null。 */
export function recordListOf(pages: readonly RecordListPage[]): RecordList | null {
  const costs = pages[0]?.costs ?? null;
  if (costs === null || !isWhole(pages)) return null;
  return { records: pages.flatMap((page) => page.records), costs } as unknown as RecordList;
}

/** 順位の一覧に並ぶ記録と、その金数。 */
export type Entrant = { readonly record: ListedRecord; readonly cost: RecordCost };

const older = (a: string | number, b: string | number): number => (a < b ? -1 : a > b ? 1 : 0);
/** 並べる順：タイム → 走った日（早いほう。無いものは、後ろ） → 掲載した時刻（早いほう） → 番号。 */
function inOrder({ record: a }: Entrant, { record: b }: Entrant): number {
  const dated = (record: ListedRecord): number => (record.summary.date === null ? 1 : 0);
  return (
    a.summary.totalMs - b.summary.totalMs || dated(a) - dated(b) || older(a.summary.date ?? '', b.summary.date ?? '') || a.publishedAt - b.publishedAt || older(a.id, b.id)
  );
}

/** その区分の記録の全部を、並べる順に。金数も、ここで数える。区分の無い記録（古い決まり）は、どの区分にも入らない。 */
function inCategory(list: RecordList, category: RecordCategory): Entrant[] {
  const key = categoryKey(category);
  const costs = costsOf(list.costs);
  return list.records
    .filter(({ summary }) => rankingKey(summary.rules) === key)
    .map((record) => ({ record, cost: recordCost({ rules: record.summary.rules, team: coreTeam(record.summary) }, costs, record.source) }))
    .sort(inOrder);
}

/** その区分と部門に入る記録の全部を、並べる順に。軽い編成は、上の部門にも入る。 */
export function entrantsOf(list: RecordList, category: RecordCategory, division: CostDivision): readonly Entrant[] {
  return inCategory(list, category).filter(({ cost }) => cost.divisions.includes(division));
}

/** 並べた記録から、同じ走者（Co-op は、同じ組）の、いちばん上だけを残す。 */
export function onePerRunner(entrants: readonly Entrant[]): readonly Entrant[] {
  const seen = new Set<string>();
  return entrants.filter(({ record }) => {
    const who = record.runners
      .map((runner) => runner.id)
      .sort()
      .join(' ');
    return !seen.has(who) && seen.add(who);
  });
}

/** 順位の付いた記録。 */
export type Ranked = Entrant & { readonly rank: number };

/** 並べた記録に、順位を付ける。同じタイムは、同じ順位で、次は、その数だけ飛ぶ（1・2・2・4）。 */
export function numbered(entrants: readonly Entrant[]): readonly Ranked[] {
  let rank = 0;
  let last: number | null = null;
  return entrants.map((entrant, at) => {
    const { totalMs } = entrant.record.summary;
    if (totalMs !== last) [rank, last] = [at + 1, totalMs];
    return { ...entrant, rank };
  });
}

/** その区分と部門の、順位の一覧。同じ人の記録も、全部に順位を付ける。 */
export function rankingOf(list: RecordList, category: RecordCategory, division: CostDivision): readonly Ranked[] {
  return numbered(entrantsOf(list, category, division));
}

/** Solo の区分。 */
export type SoloCategory = RecordCategory & { readonly mode: 'solo' };

/**
 * その区分の、部門ごとの TOP（いちばん上の記録。無ければ null）。
 * 記録は、合う部門のうち、いちばん軽い1つにだけ入る。部門の一覧（`rankingOf`）の1位とは、違うことがある。
 */
export function topOf(list: RecordList, category: SoloCategory): Readonly<Record<CostDivision, Entrant | null>> {
  const entrants = inCategory(list, category);
  return Object.fromEntries(COST_DIVISIONS.map((division) => [division, entrants.find(({ cost }) => cost.divisions[0] === division) ?? null])) as Record<CostDivision, Entrant | null>;
}
