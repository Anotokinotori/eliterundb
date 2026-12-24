// 週ごとの写し（DK-0084）の、1回分の形：共有のデータ（D1）を読む・字の並びにする・確かめて、もとに戻す。
// 入れ物（backup-store.ts）が使う。ここは、何も書かない。
//
// - 読むのは、1つの batch（1つの取引）。どの表も、同じ時点の姿になる。
// - 入れるのは、共有のデータに、実際にある表の全部。除くのは、`SHARED_TABLES`（shared/db.ts）に `skip` と書いた表だけ。
//   一覧に無い表（書き忘れ・新しい版のコードが作った表）も、入る。
// - 形が、その版の形と違うこと（入れると決めた表が無い・列が違う）は、`misfitOf` で分かる（見て、取るのをやめる・使えないと答える・
//   戻すのを断るのは、入れ物。前の版の共有のデータも、ここでは読める）。
// - 欠けたまま、できあがりにしない：受け取った行の数が、データベースの数えた数と違う・持てない形の値がある・読むあいだに表が増えた、の
//   どれでも、投げる（D1 の答えの上限を越えたときは、D1 が、誤りを返す、と文書にある）。
import { MIGRATIONS, SHARED_COLUMNS, SHARED_TABLES, type SharedDb } from '../shared/db.ts';

/** 1つの表の、行の全部（列の名前と、値）。 */
export type TableRows = { readonly name: string; readonly rows: readonly Record<string, unknown>[] };

/** 共有のデータの、1つの時点の姿。 */
export type SharedCopy = {
  /** 表の版（`schema_versions` の、いちばん大きい番号）。 */
  readonly version: number;
  readonly tables: readonly TableRows[];
};
/** その名前の表の、行の全部（表が無ければ、空）。 */
export const rowsIn = (copy: SharedCopy, name: string): TableRows['rows'] => copy.tables.find((table) => table.name === name)?.rows ?? [];

/** 写しの目次の、表1つ分。`parts` は、小分けの数。`sha256` は、表の版・表の名前・小分けをつないだ字の並びを、合わせたもの（`sealOf`）。 */
export type PackedTable = { readonly name: string; readonly rows: number; readonly parts: number; readonly sha256: string };

/** 入れ物に入れる形。`bodies` は、小分けの全部（目次の表の順に、前から）。 */
export type PackedCopy = { readonly version: number; readonly tables: readonly PackedTable[]; readonly bodies: readonly string[] };

/**
 * 小分け1つの、字の数の上限（UTF-16 で数える。UTF-8 では、多くて3倍の 1.5 MB）。入れ物の、1つの値の上限（文書では 8 MB。前は 2 MB）より、
 * 小さくする。
 */
export const PART_CHARS = 500_000;

// D1 と SQLite が、自分のために持つ表は、除く。
const TABLES = `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY name`;
const VERSIONS = 'schema_versions';

const isTaken = (name: string): boolean => !(Object.hasOwn(SHARED_TABLES, name) && SHARED_TABLES[name] === 'skip');

/** 共有のデータの、今の姿を読む。 */
export async function readShared(db: SharedDb): Promise<SharedCopy> {
  const found = (await db.prepare(TABLES).all<{ name: string }>()).results.map((row) => row.name);
  const names = found.filter(isTaken);
  if (!names.every((name) => /^\w+$/.test(name))) throw new Error('shared data has a table with an unexpected name');
  const [listed, ...answers] = (await db.batch([db.prepare(TABLES), ...names.flatMap((name) => [db.prepare(`SELECT COUNT(*) AS rows FROM ${name}`), db.prepare(`SELECT * FROM ${name}`)])])) as { results: Record<string, unknown>[] }[];
  // 名前を読んでから、中身を読むまでに、表が増えた（表の直しが当たった）なら、足りない。次の回が、取り直す。
  if (JSON.stringify(listed?.results.map((row) => row['name'])) !== JSON.stringify(found)) throw new Error('shared data changed its tables');
  const tables = names.map((name, i) => {
    const rows = answers[2 * i + 1]?.results;
    // 数は、同じ取引の中で、データベースが数えたもの。
    if (rows === undefined || answers[2 * i]?.results[0]?.['rows'] !== rows.length) throw new Error('shared data gave fewer rows than it has');
    return { name, rows };
  });
  const versions = tables.find((table) => table.name === VERSIONS)?.rows.map((row) => Number(row['version'])) ?? [];
  if (versions.length === 0) throw new Error('shared data has no version');
  return { version: Math.max(...versions), tables };
}

/**
 * 写しの形が、その版の形（`SHARED_COLUMNS`）と違う表の名前。どれも合っていれば、空。
 * - その版にあるはずの表が無い。まだ無いはずの表がある。
 * - 列が違う（足りない・余る・名前が違う）。行のある表だけ、行ごとに見る（行の無い表は、失うものが無い）。
 * - 表の版が、このコードの知っているものより新しいときは、余る列だけは、数えない（新しい版が足した列）。
 * 一覧（`SHARED_TABLES`）に無い表は、見ない。
 */
export function misfitOf({ version, tables }: SharedCopy): string[] {
  const known = Math.min(version, MIGRATIONS.length);
  return Object.entries(SHARED_COLUMNS)
    .filter(([name, since]) => {
      const columns = Object.keys(since).filter((column) => (since[column] ?? 0) <= known);
      const rows = tables.find((table) => table.name === name)?.rows;
      if (rows === undefined || columns.length === 0) return (rows === undefined) !== (columns.length === 0);
      return !rows.every((row) => columns.every((column) => Object.hasOwn(row, column)) && (version > known || Object.keys(row).length === columns.length));
    })
    .map(([name]) => name);
}

/** 1つの文に渡す、行の並び（JSON）の大きさの上限（UTF-8 のバイト）。D1 の、1つの値の上限（文書では 2,000,000）より、小さくする。 */
export const CHUNK_BYTES = 1_500_000;
export const bytesOf = (text: string): number => new TextEncoder().encode(text).length;

/** 字の並びにして、もとに戻せる値か（文字・決まった数・NULL。大きすぎる整数は、D1 から読んだ時点で、ずれている）。 */
const holds = (value: unknown): boolean => value === null || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)));

/** 字の並びを、小分けにする。1つの字（UTF-16 の2つ組）の途中では、切らない（切ると、片割れが、別の字に置き換わる）。 */
function split(text: string): string[] {
  const parts: string[] = [];
  for (let from = 0; from < text.length; ) {
    let to = Math.min(from + PART_CHARS, text.length);
    if (to < text.length && /[\uD800-\uDBFF]/.test(text.charAt(to - 1))) to -= 1;
    parts.push(text.slice(from, to));
    from = to;
  }
  return parts;
}

/** 表1つ分の SHA-256。版と名前も入れる（中身がそのままでも、目次の版か名前が変われば、合わなくなる）。 */
async function sealOf(version: number, name: string, text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${version} ${name}\n${text}`));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** 入れ物に入れる形にする。 */
export async function pack(copy: SharedCopy): Promise<PackedCopy> {
  const tables: PackedTable[] = [];
  const bodies: string[] = [];
  for (const { name, rows } of copy.tables) {
    if (!rows.every((row) => Object.values(row).every(holds))) throw new Error('shared data has a value that a backup cannot hold');
    const text = JSON.stringify(rows);
    const parts = split(text);
    bodies.push(...parts);
    tables.push({ name, rows: rows.length, parts: parts.length, sha256: await sealOf(copy.version, name, text) });
  }
  return { version: copy.version, tables, bodies };
}

/** もとの姿に戻す。小分けが足りない・余る・中身が違う・行の数が合わない・表の版か名前が違う、のどれでも、投げる。 */
export async function unpack({ version, tables, bodies }: PackedCopy): Promise<SharedCopy> {
  const out: TableRows[] = [];
  let at = 0;
  for (const { name, rows: count, parts, sha256: expected } of tables) {
    const text = bodies.slice(at, at + parts).join('');
    at += parts;
    if ((await sealOf(version, name, text)) !== expected) throw new Error('backup is broken');
    const rows = JSON.parse(text) as Record<string, unknown>[];
    if (rows.length !== count) throw new Error('backup is broken');
    out.push({ name, rows });
  }
  if (at !== bodies.length || out.length === 0) throw new Error('backup is broken');
  return { version, tables: out };
}
