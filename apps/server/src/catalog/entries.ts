// ゲームの中のもの（キャラ・武器・聖遺物のセット）の表の、サーバーの側（DK-0099）。
//
// - 表は、2つを重ねたもの：はじめの表（コードの中。@eliterundb/domain/catalogBase）と、その上の、管理者が承認した分（共有のデータの表
//   `catalog_entries` の `entry`）。共有のデータに置くのは、はじめの表と違うものだけ。
// - 画面には、承認した分と、表の版だけを答える（はじめの表は、画面も、同じものを持つ）。サーバーの計算は、`readCatalog` で引く。
// - 表の版（`version`）は、中身から作る（同じ中身なら、同じ値。`catalogVersionOf`）。共有のデータを前の時点に戻しても、同じ版が、違う中身を指さない。
// - 読めない行（新しい版のコードが書いた、知らない形）は、飛ばす。
import { type Catalog, type CatalogEntry, type CatalogFacts, catalogEntrySchema, catalogFactsSchema, catalogOf, catalogVersionOf, type CostCatalog } from '@eliterundb/domain';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import type { SharedDb } from '../shared/db.ts';

/** 画面に答える表：承認した分と、表の版。 */
export type ApprovedCatalog = { readonly version: string; readonly entries: readonly CatalogEntry[] };

const APPROVED = `SELECT entry FROM catalog_entries WHERE entry IS NOT NULL ORDER BY kind, key`;

const valueOf = (text: string | null): unknown => {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** 承認した中身を、読む。無い・読めないなら、null。 */
export const entryOf = (text: string | null): CatalogEntry | null => catalogEntrySchema.safeParse(valueOf(text)).data ?? null;
/** 見つけた中身を、読む。無い・読めないなら、null。 */
export const factsOf = (text: string | null): CatalogFacts | null => catalogFactsSchema.safeParse(valueOf(text)).data ?? null;
/** 中身を比べる・置くときの、文字。金数の分けは、入らない。同じ中身なら、同じ文字。 */
export const factsText = (value: CatalogFacts | CatalogEntry): string => JSON.stringify(catalogFactsSchema.parse(value));

async function approvedEntries(db: SharedDb): Promise<CatalogEntry[]> {
  const { results } = await db.prepare(APPROVED).all<{ entry: string }>();
  return results.flatMap(({ entry }) => entryOf(entry) ?? []);
}

/** 承認した分と、表の版。 */
export async function approvedCatalog(db: SharedDb): Promise<ApprovedCatalog> {
  const entries = await approvedEntries(db);
  return { version: await catalogVersionOf(CATALOG_BASE, entries), entries };
}

/** サーバーの計算が引く表と、その版（計算の結果に、版を添えておけば、表が変わったことが分かる）。 */
export async function readCatalog(db: SharedDb): Promise<{ readonly version: string; readonly catalog: Catalog }> {
  const { version, entries } = await approvedCatalog(db);
  return { version, catalog: catalogOf(CATALOG_BASE, entries) };
}

/** 金数だけを引く表。版は、作らない（版を作るには、表の全部を文字にする。答えを残さない確かめには、要らない）。 */
export async function readCosts(db: SharedDb): Promise<CostCatalog> {
  return catalogOf(CATALOG_BASE, await approvedEntries(db)).costs;
}
