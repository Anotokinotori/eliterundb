// ゲームの中のもの（キャラ・武器・聖遺物のセット）の表の、管理の操作（DK-0099。OPS-DEC-0028・MOD-DEC-0008）。道は、api.ts。
//
// - どの操作も、パスキーの確かめが効いている管理者（`Admin`。login/admin.ts）として、入口が通した道からだけ、呼ぶ。
// - 並べるのは、取得元を見に行く所（catalog/watch.ts）。ここは、並んだものを、表に載せる（`approveFound`）・載せないと決める（`declineFound`）・
//   載せたものを外す（`withdrawEntry`）・金数の分けを直す（`setCost`）。
// - 承認と、断るのは、見た中身（`foundAt`）に対して：見たあとに、取得元で中身が変わっていれば、何も変えずに false（見直してもらう）。
// - 断ったものも、あとから承認できる（断ったものの一覧に残る）。
// - 外すと、はじめの表にあるものは、はじめの表の中身に戻る。無いものは、表から消えて、確認待ちに戻る。記録に残った名前（鍵）は、
//   そのままなので、もう1度承認すれば、前と同じに出る。
// - 金数の分けを選ぶのは、★5 の、キャラと武器だけ（ほかは、いつも `other`。選んでいれば、断る）。
// - 何かを変えるときは、同じ取引で、操作の履歴に、1行入れる（admin/log.ts）。
import { type CatalogEntry, catalogEntrySchema, type CatalogFacts, catalogId, type CatalogKind, catalogOf, type CostClass } from '@eliterundb/domain';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import { entryOf, factsOf, factsText } from '../catalog/entries.ts';
import { CATALOG_LATE_MS, type CatalogFailure } from '../catalog/watch.ts';
import type { Admin } from '../login/admin.ts';
import type { SharedDb } from '../shared/db.ts';
import { LIST_MAX, logItemSql, rowsOf } from './log.ts';

/** 表のものを、1つ指す。 */
export type CatalogItem = { readonly kind: CatalogKind; readonly key: string };

/** 確認待ち（か、断ったもの）、1つ。 */
export type FoundItem = {
  /** 見つけた時刻（ミリ秒）。承認する・断るときに、見た中身を指す。 */
  readonly foundAt: number;
  /** 取得元の中身。 */
  readonly found: CatalogFacts;
  /** 今、表にある中身（新しいものなら、null）。 */
  readonly current: CatalogEntry | null;
};

/** 取得元の様子。 */
export type SourceState = {
  /** さいごに、見終えた時刻（ミリ秒。まだなら、null）。 */
  readonly checkedAt: number | null;
  /** 見終えてから、長くたっている（取得元を、見られていない）。 */
  readonly late: boolean;
  /** 今、落ち続けている訳と、落ち始めた時刻（落ちていなければ、null）。 */
  readonly failure: CatalogFailure | null;
  readonly failedAt: number | null;
  /** さいごに読めたとき、表か確認待ちにあるのに、取得元に無かったもの（確認待ちのものが、先）・取得元で、読めなかったもの（はじめの、いくつか）。 */
  readonly missing: readonly string[];
  readonly unreadable: readonly string[];
};

export type CatalogReview = {
  readonly waiting: readonly FoundItem[];
  readonly waitingTotal: number;
  readonly declined: readonly FoundItem[];
  readonly declinedTotal: number;
  /** 承認した中身（はじめの表と違うもの）。種類ごとに、番号の大きい順（新しいものが、先）。 */
  readonly approved: readonly CatalogEntry[];
  readonly approvedTotal: number;
  /** 表にある、★5 の、キャラと武器の全部（金数の分けを選べるもの。承認したものも、はじめの表のものも）。それぞれ、番号の順。 */
  readonly fiveStars: readonly CatalogEntry[];
  readonly source: SourceState;
};

type EntryRow = { kind: string; key: string; entry: string | null; found: string | null; found_at: number | null; declined_at: number | null };
type StateRow = { checked_at: number | null; failure: string | null; failed_at: number | null; missing: string | null; unreadable: string | null };

const BASE: ReadonlyMap<string, CatalogEntry> = new Map(CATALOG_BASE.map((entry) => [catalogId(entry), entry]));

const ROWS = `SELECT kind, key, entry, found, found_at, declined_at FROM catalog_entries ORDER BY found_at, kind, key`;
const STATE = `SELECT checked_at, failure, failed_at, missing, unreadable FROM catalog_state WHERE id = 1`;
const ONE = `SELECT kind, key, entry, found, found_at, declined_at FROM catalog_entries WHERE kind = ?1 AND key = ?2`;

// 見つけた中身が、見たときのまま、残っている。
const STILL_FOUND = `kind = ?1 AND key = ?2 AND found IS NOT NULL AND found_at = ?3`;
const STILL_FOUND_LOG = `FROM catalog_entries WHERE kind = ?4 AND key = ?5 AND found IS NOT NULL AND found_at = ?6`;
const APPROVE_LOG = logItemSql('catalog-approve', STILL_FOUND_LOG);
const APPROVE = `UPDATE catalog_entries SET entry = ?4, found = NULL, found_at = NULL, declined_at = NULL WHERE ${STILL_FOUND} RETURNING key`;
const DECLINE_LOG = logItemSql('catalog-decline', `${STILL_FOUND_LOG} AND declined_at IS NULL`);
const DECLINE = `UPDATE catalog_entries SET declined_at = ?4 WHERE ${STILL_FOUND} AND declined_at IS NULL RETURNING key`;
// 外す。待っている、もっと新しい中身があれば、それを残す。
const WITHDRAW_LOG = logItemSql('catalog-withdraw', `FROM catalog_entries WHERE kind = ?4 AND key = ?5 AND entry = ?6`);
const WITHDRAW = `UPDATE catalog_entries SET entry = NULL, found = COALESCE(found, ?4), found_at = COALESCE(found_at, ?5), declined_at = NULL WHERE kind = ?1 AND key = ?2 AND entry = ?3 RETURNING key`;
// 分けを直す。前の中身（無ければ、NULL）が、読んだときのままのときだけ。
const COST_LOG = logItemSql('catalog-cost', `WHERE (SELECT entry FROM catalog_entries WHERE kind = ?4 AND key = ?5) IS ?6`);
const COST = `INSERT INTO catalog_entries (kind, key, entry) SELECT ?1, ?2, ?4 WHERE (SELECT entry FROM catalog_entries WHERE kind = ?1 AND key = ?2) IS ?3 ON CONFLICT (kind, key) DO UPDATE SET entry = excluded.entry RETURNING key`;

const idsOf = (text: string | null | undefined): readonly string[] => (text === null || text === undefined ? [] : (JSON.parse(text) as readonly string[]));

/** 確認待ちと、断ったもの（どちらも、見つけた順）と、承認したものと、分けを選べるものと、取得元の様子。 */
export async function reviewCatalog(db: SharedDb, _by: Admin, now: number): Promise<CatalogReview> {
  const [table, states] = await db.batch([db.prepare(ROWS), db.prepare(STATE)]);
  const rows = rowsOf<EntryRow>(table);
  const approved = rows.flatMap((row) => entryOf(row.entry) ?? []).sort((a, b) => (catalogId(a) < catalogId(b) ? 1 : -1));
  const items = rows.flatMap((row) => {
    const facts = factsOf(row.found);
    if (facts === null || row.found_at === null) return [];
    const current = entryOf(row.entry) ?? BASE.get(catalogId(facts)) ?? null;
    // 見に行っているあいだに承認されると、同じ中身が残りうる。見せない（次に見に行ったときに、外れる）。
    if (current !== null && factsText(current) === factsText(facts)) return [];
    return [{ declined: row.declined_at !== null, item: { foundAt: row.found_at, found: facts, current } }];
  });
  const [waiting, declined] = [false, true].map((which) => items.filter((one) => one.declined === which).map(({ item }) => item)) as [FoundItem[], FoundItem[]];
  const { characters, weapons } = catalogOf(CATALOG_BASE, approved);
  const state = rowsOf<StateRow>(states)[0];
  const checkedAt = state?.checked_at ?? null;
  return {
    waiting: waiting.slice(0, LIST_MAX),
    waitingTotal: waiting.length,
    declined: declined.slice(0, LIST_MAX),
    declinedTotal: declined.length,
    approved: approved.slice(0, LIST_MAX),
    approvedTotal: approved.length,
    fiveStars: [...characters, ...weapons].filter(({ rarity }) => rarity === 5),
    source: {
      checkedAt,
      late: checkedAt === null || now - checkedAt > CATALOG_LATE_MS,
      failure: (state?.failure ?? null) as CatalogFailure | null,
      failedAt: state?.failed_at ?? null,
      missing: idsOf(state?.missing),
      unreadable: idsOf(state?.unreadable),
    },
  };
}

const rowOf = (db: SharedDb, { kind, key }: CatalogItem): Promise<EntryRow | null> => db.prepare(ONE).bind(kind, key).first<EntryRow>();
const changed = (results: readonly unknown[]): boolean => rowsOf(results[1]).length > 0;

/** 分けを付けて、表の1行にする。★5 の、キャラと武器なのに分けが無い・ほかのものに分けを選んだ、なら null。 */
function withCost(facts: CatalogFacts, cost: CostClass | null): CatalogEntry | null {
  const counted = facts.kind !== 'artifactSet' && facts.rarity === 5;
  if (counted ? cost === null : cost !== null) return null;
  return catalogEntrySchema.parse(facts.kind === 'artifactSet' ? facts : { ...facts, cost: cost ?? 'other' });
}

/**
 * 見つけた中身を、表に載せる。`cost` は、金数の分け（★5 の、キャラと武器だけ。ほかは、null）。
 * 見たときの中身が、もう無ければ（変わった・もう承認した）、false。分けの選び方が合わなければ、`cost`。
 */
export async function approveFound(db: SharedDb, by: Admin, item: CatalogItem, foundAt: number, cost: CostClass | null, now: number): Promise<boolean | 'cost'> {
  const row = await rowOf(db, item);
  const facts = factsOf(row?.found ?? null);
  if (row === null || facts === null || row.found_at !== foundAt) return false;
  const entry = withCost(facts, cost);
  if (entry === null) return 'cost';
  const subject = cost === null ? catalogId(item) : `${catalogId(item)}:${cost}`;
  return changed(await db.batch([db.prepare(APPROVE_LOG).bind(now, by.account, subject, item.kind, item.key, foundAt), db.prepare(APPROVE).bind(item.kind, item.key, foundAt, JSON.stringify(entry))]));
}

/** 見つけた中身を、載せないと決める。表にあるものなら、今の中身のまま。見たときの中身が、もう無い・もう断ってある、なら false。 */
export async function declineFound(db: SharedDb, by: Admin, item: CatalogItem, foundAt: number, now: number): Promise<boolean> {
  return changed(await db.batch([db.prepare(DECLINE_LOG).bind(now, by.account, catalogId(item), item.kind, item.key, foundAt), db.prepare(DECLINE).bind(item.kind, item.key, foundAt, now)]));
}

/** 承認した中身を外す（上の説明）。承認した中身が無ければ（はじめの表のままのものも）、false。 */
export async function withdrawEntry(db: SharedDb, by: Admin, item: CatalogItem, now: number): Promise<boolean> {
  const row = await rowOf(db, item);
  const entry = entryOf(row?.entry ?? null);
  if (row === null || entry === null) return false;
  return changed(await db.batch([db.prepare(WITHDRAW_LOG).bind(now, by.account, catalogId(item), item.kind, item.key, row.entry), db.prepare(WITHDRAW).bind(item.kind, item.key, row.entry, factsText(entry), now)]));
}

/**
 * 表にあるものの、金数の分けを直す（はじめの表のものも）。もう、その分けなら、何も変えずに true。
 * 表に無い・直しているあいだに変わった、なら false。分けを選べないもの（★4 以下・セット）なら、`cost`。
 */
export async function setCost(db: SharedDb, by: Admin, item: CatalogItem, cost: CostClass, now: number): Promise<boolean | 'cost'> {
  const row = await rowOf(db, item);
  const current = entryOf(row?.entry ?? null) ?? BASE.get(catalogId(item)) ?? null;
  if (current === null) return false;
  const entry = withCost(current, cost);
  if (entry === null) return 'cost';
  if (current.kind !== 'artifactSet' && current.cost === cost) return true;
  const before = row?.entry ?? null;
  return changed(await db.batch([db.prepare(COST_LOG).bind(now, by.account, `${catalogId(item)}:${cost}`, item.kind, item.key, before), db.prepare(COST).bind(item.kind, item.key, before, JSON.stringify(entry))]));
}
