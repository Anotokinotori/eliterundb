// 自分のデータを、1つのファイルで受け取るときの、中身を作る（OPS-DEC-0023@r2 の3。DK-0062）。
//
// ふだんは、使わない。サイトを終える知らせが出ているときにだけ、画面に出る。ファイルにする・渡すのは、呼ぶ側。
// 入れるのは、今の値だけ（消したもの・ごみ箱・退避・知らせ・同期の台帳は、入れない）。種類ごとに、ID の順。
import { DATA_FORMAT_VERSION } from '@eliterundb/domain';
import { SYNC_KINDS, type JsonObject, type SyncKindName, type SyncValues } from '@eliterundb/sync';
import type { LocalDb } from './db.ts';

/**
 * 受け取るファイルの中身。
 * - `format`：データの形の版（DK-0035）。読む側が、形を見分ける。
 * - `exportedAt`：作った時刻（ミリ秒）。
 * - `records`：種類の名前 → その種類の、今の値の並び（無い種類も、空の並びで入る）。
 */
export interface ExportFile {
  readonly app: 'eliterundb';
  readonly format: number;
  readonly exportedAt: number;
  readonly records: { readonly [Name in SyncKindName]: readonly SyncValues[Name][] };
}

/** この端末の、本人の作業データを、全部、1つの値にまとめる（1回の読み込みで読むので、途中の書き込みは、混ざらない）。 */
export async function exportRecords(db: LocalDb, now: number): Promise<ExportFile> {
  const records = new Map<string, JsonObject[]>(Object.keys(SYNC_KINDS).map((name) => [name, []]));
  // 主キー（種類 → ID）の順に、読まれる。
  for (const row of await db.items.toArray()) {
    if (row.value !== null) records.get(row.kind)?.push(row.value);
  }
  return {
    app: 'eliterundb',
    format: DATA_FORMAT_VERSION,
    exportedAt: now,
    records: Object.fromEntries(records) as unknown as ExportFile['records'],
  };
}
