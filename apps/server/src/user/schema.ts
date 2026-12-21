// 利用者ごとの入れ物（Durable Object。SQLite。DK-0009）の、表の形の版（DK-0056・DK-0077）。
//
// - 版は、入れ物に1つ（`schema_version` の1行）。入れ物が動き始めるたびに、まだ当てていない分だけを、順に当てる。
// - 表を足す・形を変えるときは、`USER_SCHEMA` の後ろに、1つ足す（前の版は、書き換えない。もう当てた入れ物には、当たらない）。
import { DEVICE_TABLES } from './devices.ts';
import { SYNC_TABLES } from './sync-store.ts';

/** 表の形の版ごとの、当てる文（前から、1・2…）。 */
export const USER_SCHEMA: readonly (readonly string[])[] = [
  // 1：同期の台帳と、まとまり（DK-0056）。
  SYNC_TABLES,
  // 2：つないだ端末の一覧（DK-0077）。
  DEVICE_TABLES,
];

/**
 * 表を、いまの版まで進める。何回呼んでも、同じ。途中で止まれば、何も当たらない（1回の書き込みの中で、当てる）。
 * 入れ物の版が、ここの知っている版より新しいときは、何もしない（見分けて、止めることは、していない）。
 */
export function migrate(storage: DurableObjectStorage, steps: readonly (readonly string[])[] = USER_SCHEMA): void {
  const sql = storage.sql;
  storage.transactionSync(() => {
    sql.exec(`CREATE TABLE IF NOT EXISTS schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL) STRICT`);
    const at = sql.exec<{ version: number }>(`SELECT version FROM schema_version WHERE id = 1`).toArray()[0]?.version ?? 0;
    if (at >= steps.length) return;
    for (const step of steps.slice(at)) for (const statement of step) sql.exec(statement);
    sql.exec(`INSERT INTO schema_version (id, version) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET version = excluded.version`, steps.length);
  });
}
