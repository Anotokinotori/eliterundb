// 週ごとの写し（DK-0084）から、共有のデータ（D1）を、組み直す（DK-0087）。呼ぶのは、写しの入れ物（backup-store.ts の `restoreFrom`）だけ。
//
// - 1つの取引（batch）で、送る：今ある表を、どれも消し、写しの版の表を作り、行を入れ、数を確かめ、今の版まで直し、切ったもの・消したものの
//   記録を当て直し（reapply.ts と、同じ文）、共有のデータの印（pulse.ts）に、戻したことを書く。どこで落ちても、何も変わらない。
//   途中の姿（行が半分・戻したのに、当て直していない）は、できない。
// - 戻す先の、今の姿には、頼らない：足りない表・余る表・列の違う表があっても、どれも消して、作り直す。
// - 表を消す文は、サーバーのコードの、ここだけ（操作の履歴も、消して、写しの中身に入れ替わる。apps/server/scripts/sql.test.mjs が、数える）。
// - このコードの知らない表（`SHARED_TABLES` に無い表）が、写しにあれば、戻さずに、名前を答える（`leftOut`）。作り方を、知らない。
// - 行は、まとめて入れる（1つの文に、`CHUNK_BYTES` まで。1つの取引の、文の数を、少なくする）。
import { CREATE_VERSIONS, MIGRATIONS, SHARED_COLUMNS, SHARED_TABLES, type SharedDb, type SharedStatement, WRITE_VERSION } from '../shared/db.ts';
import type { SharedCopy, TableRows } from './backup-format.ts';
import type { Person } from './compare.ts';
import type { Cut } from './cuts.ts';
import { RESTORED, stillAt } from './pulse.ts';
import { type Applied, reapplySteps } from './reapply.ts';

/** 1つの文に渡す、行の並び（JSON）の大きさの上限（UTF-8 のバイト）。D1 の、1つの値の上限（文書では 2,000,000）より、小さくする。 */
export const CHUNK_BYTES = 1_500_000;

/** 戻した結果。`leftOut`：写しにあって、戻さなかった表。 */
export type Rebuilt = { readonly applied: Applied; readonly leftOut: readonly string[] };

/**
 * 戻すときに、一緒に使うもの。`takenAt` は、その写しを取った時刻。`at` は、戻した時刻。`pulseAt` は、始める前に読んだ印（無ければ、null。
 * 変わっていれば、落ちる）。
 */
export type RebuildWith = { readonly takenAt: number; readonly cuts: readonly Cut[]; readonly people: readonly Person[]; readonly by: string; readonly at: number; readonly pulseAt: number | null };

// D1 と SQLite が、自分のために持つ表は、除く。あとに作った表から消す（指す側の表が、先に消える）。
const PRESENT = `SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY rowid DESC`;
const DEFER_KEYS = `PRAGMA defer_foreign_keys = on`;
const dropOf = (name: string): string => `DROP TABLE "${name.replaceAll('"', '""')}"`;
// 数が違えば、取引ごと、落とす（版の表の、主キーが重なる）。
const countOf = (name: string): string => `INSERT INTO schema_versions (version) SELECT 1 WHERE (SELECT COUNT(*) FROM ${name}) <> ?1`;

const bytesOf = (text: string): number => new TextEncoder().encode(text).length;

/** 表1つ分の行を、入れる文。列は、その版の列（`SHARED_COLUMNS`。写しの行の列と同じことは、呼ぶ前に、確かめてある）。 */
function insertsOf(db: SharedDb, { name, rows }: TableRows, version: number, chunkBytes: number): SharedStatement[] {
  const columns = Object.entries(SHARED_COLUMNS[name] ?? {}).flatMap(([column, since]) => (since <= version ? [column] : []));
  const into = `INSERT INTO ${name} (${columns.join(', ')})`;
  const many = `${into} SELECT ${columns.map((_column, i) => `j.value ->> ${i}`).join(', ')} FROM json_each(?1) AS j`;
  const statements: SharedStatement[] = [];
  let chunk: string[] = [];
  let size = 0;
  const flush = () => {
    if (chunk.length > 0) statements.push(db.prepare(many).bind(`[${chunk.join(',')}]`));
    chunk = [];
    size = 0;
  };
  for (const row of rows) {
    const values = columns.map((column) => row[column]);
    const text = JSON.stringify(values);
    const bytes = bytesOf(text) + 1;
    if (size + bytes > chunkBytes) flush();
    if (bytes > chunkBytes) {
      // 1行だけで、上限を越える：値を、1つずつ渡す（どの値も、D1 から読んだものなので、1つの値の上限には、収まる）。
      statements.push(db.prepare(`${into} VALUES (${columns.map(() => '?').join(', ')})`).bind(...values));
    } else {
      chunk.push(text);
      size += bytes;
    }
  }
  flush();
  return statements;
}

/** 写しから、組み直す（上の説明）。写しの形と、版は、呼ぶ前に、確かめておく。`chunkBytes` は、試験が、小さくする。 */
export async function rebuildFrom(db: SharedDb, copy: SharedCopy, { takenAt, cuts, people, by, at, pulseAt }: RebuildWith, chunkBytes: number = CHUNK_BYTES): Promise<Rebuilt> {
  const present = (await db.prepare(PRESENT).all<{ name: string }>()).results.map((row) => row.name);
  const steps = MIGRATIONS.map((migration, i) => [db.prepare(WRITE_VERSION).bind(i + 1), ...migration.map((statement) => db.prepare(statement))]);
  const tables = copy.tables.filter(({ name }) => name !== 'schema_versions' && Object.hasOwn(SHARED_TABLES, name));
  const before = [
    stillAt(db, pulseAt),
    db.prepare(DEFER_KEYS),
    ...present.map((name) => db.prepare(dropOf(name))),
    db.prepare(CREATE_VERSIONS),
    ...steps.slice(0, copy.version).flat(),
    ...tables.flatMap((table) => insertsOf(db, table, copy.version, chunkBytes)),
    ...tables.map(({ name, rows }) => db.prepare(countOf(name)).bind(rows.length)),
    ...steps.slice(copy.version).flat(),
  ];
  const { statements, read } = reapplySteps(db, { cuts, people, by, how: 'restore' }, at);
  const results = await db.batch([...before, ...statements, db.prepare(RESTORED).bind(at, takenAt)]);
  return { applied: read(results.slice(before.length)), leftOut: copy.tables.map(({ name }) => name).filter((name) => !Object.hasOwn(SHARED_TABLES, name)) };
}
