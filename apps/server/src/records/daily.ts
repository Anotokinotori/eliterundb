// 1日1投稿の切り替え（DK-0148。MOD-DEC-0010）：効かせているあいだは、新しい記録の申請を、1人1日1つまでにする。道は、api.ts。
//
// - 効かせるかは、共有のデータの表 `daily_limit` に、行があるか、だけ（無ければ、外してある。はじめは、無い）。
// - 見る所は、申請を受ける文（requests.ts。条件は、rules.ts の `postedOn`）。外してあるあいだは、申請した日を、書かない：効かせた日に、
//   その前に申請してあった人も、もう1つ申請できる。
// - 効かせる・外すと、同じ取引で、操作の履歴に、1行入れる。もうそのとおりなら、何も変えない。
import { logSql, rowsOf } from '../admin/log.ts';
import type { Admin } from '../login/admin.ts';
import type { SharedDb } from '../shared/db.ts';

/** 1日1投稿を、効かせた時刻（外してあれば、null）。 */
export type DailyLimit = { readonly since: number | null };

const SINCE = `SELECT since FROM daily_limit`;
const ON_LOG = logSql('post-limit-on', `NULL, NULL, NULL WHERE NOT EXISTS (SELECT 1 FROM daily_limit)`);
const ON = `INSERT INTO daily_limit (one, since) VALUES (1, ?1) ON CONFLICT (one) DO NOTHING`;
const OFF_LOG = logSql('post-limit-off', `NULL, NULL, NULL WHERE EXISTS (SELECT 1 FROM daily_limit)`);
const OFF = `DELETE FROM daily_limit`;

/** 今、効かせているか。 */
export async function dailyLimit(db: SharedDb, _by: Admin): Promise<DailyLimit> {
  return (await db.prepare(SINCE).first<{ since: number }>()) ?? { since: null };
}

/** 効かせる・外す。返すのは、そのあとの姿。 */
export async function setDailyLimit(db: SharedDb, by: Admin, on: boolean, now: number): Promise<DailyLimit> {
  const change = on ? [db.prepare(ON_LOG).bind(now, by.account), db.prepare(ON).bind(now)] : [db.prepare(OFF_LOG).bind(now, by.account), db.prepare(OFF)];
  const [, , after] = await db.batch([...change, db.prepare(SINCE)]);
  return rowsOf<{ since: number }>(after)[0] ?? { since: null };
}
