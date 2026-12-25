// 公開の一覧（取得元）を見に行き、表と違うものを、確認待ちに並べる（DK-0101。OPS-DEC-0028・UI-DEC-0069）。
//
// - 見に行くのは、自分の入れ物（catalog-watch.ts の `CatalogWatch`）。一覧を読むのに、1つの要求に許される計算の時間（無料の枠で 10 ミリ秒）を
//   越えるので、道や、時刻で動く処理の中では、しない。時刻で動く処理（scheduled.ts）が、1時間ごとに声をかけ、前に見終えてから
//   `CATALOG_EVERY_MS` たっていれば、見に行く。落ちた回の分は、次の1時間で、やり直す。
// - するのは、並べることだけ。表（承認した分）は、変えない。表に載るのは、管理者が承認したとき（admin/catalog.ts）。
//   新しいもの・名前や絵や★が変わったものは、`found` に置く。承認するまで、前の中身のまま。取得元が、表と同じ中身に戻ったら、外す。
//   断ったものは、中身が変わったときだけ、もう1度、並べる。
// - 取得元から消えたものは、表からも、確認待ちからも、消さない（様子に、番号を出すだけ。確認待ちのものを、先に出す）。
// - 取得元がおかしいときは、何も並べずに、様子（`catalog_state`）に残す：
//   `unreachable`（届かない・200 でない・大きすぎる）、`broken`（JSON でない・上の作りが違う）、
//   `jump`（表にあるものの、種類ごとに 1割より多くが、無いか読めない。または、並べるものが `CHANGES_MAX` より多い）。
// - ここで要求に入れる字は、決まったアドレスと、決まった欄（Accept・User-Agent）だけ（利用者の値も、連絡先も、入れない）。
import { CATALOG_KINDS, type CatalogEntry, catalogId } from '@eliterundb/domain';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import { parseJson, readBytes } from '../body.ts';
import { haltsAny, type Reading } from '../halt.ts';
import type { Admin } from '../login/admin.ts';
import { within } from '../recovery/backups.ts';
import type { SharedDb } from '../shared/db.ts';
import { entryOf, factsOf, factsText } from './entries.ts';
import { readSource, SOURCE_FILES, type SourceData, type SourceFile, type SourceRead } from './source.ts';

/** 取得元（UI-DEC-0069）。 */
export const SOURCE_URL = 'https://raw.githubusercontent.com/EnkaNetwork/API-docs/master/store/gi';
const USER_AGENT = 'game-catalog-check/1.0';
/** 1つのファイルの、大きさの上限（バイト）。今の、いちばん大きいもの（約 72 万）の、5倍より大きい。 */
export const SOURCE_MAX_BYTES = 4_000_000;
/** 取得元の答えを待つ、いちばん長い時間（ミリ秒。4つを、並べて待つ）。 */
const SOURCE_WAIT_MS = 30_000;
/** 入れ物の答えを待つ、いちばん長い時間（ミリ秒）。取得元を待つ時間より、長くする。 */
export const CATALOG_VISIT_WAIT_MS = 60_000;

const HOUR_MS = 60 * 60 * 1000;
/** 見に行く間隔。1時間ごとの声かけに、少しのずれがあっても、6回めで見に行けるように、半端を引く。 */
export const CATALOG_EVERY_MS = 6 * HOUR_MS - HOUR_MS / 2;
/** 見終えてから、これより長くたったら、遅れている（取得元を見られていない）と見せる。 */
export const CATALOG_LATE_MS = 48 * HOUR_MS;

/** 1回に並べる数の上限。1回の更新で増えるのは、多くて十数。これより多ければ、取得元か、読み方が、変わったと見る。 */
export const CHANGES_MAX = 100;
/** 様子に残す、番号の数の上限。 */
const NOTED_MAX = 50;

/** 見に行って、並べなかった訳。 */
export type CatalogFailure = 'unreachable' | 'broken' | 'jump';

/** 見に行く入れ物のうち、呼ぶ部分（型は、recovery/backups.ts と同じに、自分で書いた形）。 */
export type CatalogWatchStub = { visit(now: number, force: boolean): Promise<CatalogFailure | null> };
export type CatalogBindings = {
  /** 取得元を見に行く入れ物（wrangler.jsonc の durable_objects）。 */
  CATALOG?: { idFromName(name: string): unknown; get(id: never): CatalogWatchStub };
};

/** 入れ物の名前。1つだけ。 */
export const CATALOG_WATCH_NAME = 'watch';

function watchOf(env: CatalogBindings | undefined): CatalogWatchStub {
  const watch = env?.CATALOG;
  if (watch === undefined) throw new Error('the catalog watch is not bound');
  return watch.get(watch.idFromName(CATALOG_WATCH_NAME) as never);
}

/** 入れ物に、声をかける（時刻で動く処理が呼ぶ）。`catalog` の道が休むとき（止める・あとでよいものを休む）と、それが分からないときは、何もしない。 */
export async function visitCatalog(env: CatalogBindings | undefined, stops: Reading, now: number): Promise<void> {
  if (haltsAny(stops, [{ feature: 'catalog', later: true }]) !== 'running') return;
  await within(watchOf(env).visit(now, false), CATALOG_VISIT_WAIT_MS);
}

/** 今すぐ、見に行く（管理者が呼ぶ）。 */
export async function checkNow(env: CatalogBindings | undefined, _by: Admin, now: number): Promise<CatalogFailure | null> {
  return within(watchOf(env).visit(now, true), CATALOG_VISIT_WAIT_MS);
}

/** 取りに行く関数（`fetch`。試験は、作り物を渡す）。 */
export type Get = (url: string, init: { headers: Record<string, string>; redirect: 'manual'; signal: AbortSignal }) => Promise<Response>;

/** 4つのファイルを取って、読む。 */
async function readFiles(get: Get): Promise<SourceRead | 'unreachable' | 'broken'> {
  const signal = AbortSignal.timeout(SOURCE_WAIT_MS);
  const fileOf = async (file: SourceFile): Promise<Uint8Array | null> => {
    const response = await get(`${SOURCE_URL}/${file}.json`, { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT }, redirect: 'manual', signal });
    return response.status === 200 ? readBytes(response.body, SOURCE_MAX_BYTES) : null;
  };
  let files: readonly (Uint8Array | null)[];
  try {
    files = await Promise.all(SOURCE_FILES.map(fileOf));
  } catch {
    return 'unreachable';
  }
  const data: Partial<Record<SourceFile, unknown>> = {};
  for (const [i, file] of SOURCE_FILES.entries()) {
    const bytes = files[i];
    if (bytes === null || bytes === undefined) return 'unreachable';
    const parsed = parseJson(bytes);
    if (parsed === null) return 'broken';
    data[file] = parsed.value;
  }
  return readSource(data as SourceData) ?? 'broken';
}

const DUE = `SELECT checked_at FROM catalog_state WHERE id = 1`;
const ROWS = `SELECT kind, key, entry, found FROM catalog_entries`;
// 並べる・外す（`found` が NULL）。中身が同じなら、触らない（見つけた時刻と、断ったことを、残す）。
const PUT = `INSERT INTO catalog_entries (kind, key, found, found_at) SELECT j.value ->> 0, j.value ->> 1, j.value ->> 2, iif(j.value ->> 2 IS NULL, NULL, ?2) FROM json_each(?1) AS j WHERE TRUE ON CONFLICT (kind, key) DO UPDATE SET found = excluded.found, found_at = excluded.found_at, declined_at = NULL WHERE catalog_entries.found IS NOT excluded.found`;
const SWEEP = `DELETE FROM catalog_entries WHERE entry IS NULL AND found IS NULL`;
const SEEN = `INSERT INTO catalog_state (id, checked_at, missing, unreadable) VALUES (1, ?1, ?2, ?3) ON CONFLICT (id) DO UPDATE SET checked_at = excluded.checked_at, failure = NULL, failed_at = NULL, missing = excluded.missing, unreadable = excluded.unreadable`;
// 落ちた時刻は、続けて落ちている、はじめの回のもの。番号の一覧は、読めた回（`jump`）だけ、書き換える。
const FAILED = `INSERT INTO catalog_state (id, failure, failed_at, missing, unreadable) VALUES (1, ?1, ?2, ?3, ?4) ON CONFLICT (id) DO UPDATE SET failure = excluded.failure, failed_at = COALESCE(catalog_state.failed_at, excluded.failed_at), missing = COALESCE(excluded.missing, catalog_state.missing), unreadable = COALESCE(excluded.unreadable, catalog_state.unreadable)`;

const noted = (ids: readonly string[]): string => JSON.stringify(ids.slice(0, NOTED_MAX));

/** 見に行く時か（見終えたことが無い・前に見終えてから、`CATALOG_EVERY_MS` たった）。 */
export async function isDue(db: SharedDb, now: number): Promise<boolean> {
  const checkedAt = (await db.prepare(DUE).first<{ checked_at: number | null }>())?.checked_at ?? null;
  return checkedAt === null || now - checkedAt >= CATALOG_EVERY_MS;
}

/** 見に行って、表と違うものを並べる（呼ぶのは、入れ物だけ）。並べなかったら、その訳。共有のデータの側で落ちたら、投げる。 */
export async function look(db: SharedDb, get: Get, now: number): Promise<CatalogFailure | null> {
  const read = await readFiles(get);
  if (typeof read === 'string') {
    await db.prepare(FAILED).bind(read, now, null, null).run();
    return read;
  }
  const { results } = await db.prepare(ROWS).all<{ kind: string; key: string; entry: string | null; found: string | null }>();
  const rows = new Map(results.map((row) => [`${row.kind}:${row.key}`, row]));
  const approved = new Map<string, CatalogEntry>([...CATALOG_BASE, ...results.flatMap((row) => entryOf(row.entry) ?? [])].map((entry) => [catalogId(entry), entry]));
  const seen = new Set(read.facts.map(catalogId));
  const missing = [...approved.keys()].filter((id) => !seen.has(id));
  // 表に無い、確認待ちのもの（と、断ったもの）で、消えたもの。取得元が、取り下げたのかもしれない。
  const dropped = [...rows].filter(([id, { found }]) => found !== null && !approved.has(id) && !seen.has(id)).map(([id]) => id);
  const gone = noted([...dropped, ...missing]);
  const changes = read.facts.flatMap((facts): (readonly (string | null)[])[] => {
    const [entry, text, before] = [approved.get(catalogId(facts)), factsText(facts), rows.get(catalogId(facts))?.found ?? null];
    if (entry !== undefined && factsText(entry) === text) return before === null ? [] : [[facts.kind, facts.key, null]];
    // 置いてある文字は、今の形に通してから比べる（前の版のコードが、違う並びで書いていても、同じ中身なら、同じ）。
    const known = factsOf(before);
    return known !== null && factsText(known) === text ? [] : [[facts.kind, facts.key, text]];
  });
  const lost = CATALOG_KINDS.some((kind) => {
    const of = (ids: Iterable<string>) => [...ids].filter((id) => id.startsWith(`${kind}:`)).length;
    return of(missing) * 10 > of(approved.keys());
  });
  if (lost || changes.length > CHANGES_MAX) {
    await db.prepare(FAILED).bind('jump', now, gone, noted(read.unreadable)).run();
    return 'jump';
  }
  await db.batch([db.prepare(PUT).bind(JSON.stringify(changes), now), db.prepare(SWEEP), db.prepare(SEEN).bind(now, gone, noted(read.unreadable))]);
  return null;
}
