// ログインの今（`/api/session`）に出す、自分の名前と、管理者か（DK-0161）。
//
// - `admin` は、画面の見せ方にだけ使う。管理の道を通すかは、入口が、道ごとに、確かめる（login/admit.ts）。
// - Discord の番号は、比べるだけで、外へ出さない。
import type { RunnerName } from '@eliterundb/domain';
import type { SharedDb } from '../shared/db.ts';
import { type AdminBindings, isAdminDiscordId } from './admin.ts';

/** `name`：走者の名前（決めていなければ、null）。`admin`：サーバーの設定にある管理者か。 */
export type Self = { readonly name: RunnerName | null; readonly admin: boolean };

const SELF = `SELECT a.discord_id AS discord_id, r.ja AS ja, r.romaji AS romaji FROM accounts AS a LEFT JOIN runners AS r ON r.account_id = a.id WHERE a.id = ?1`;

/** そのアカウントの、名前と、管理者か。`accountId` は、入口が通したアカウントの番号。 */
export async function selfIn(env: AdminBindings | undefined, db: SharedDb, accountId: string): Promise<Self> {
  const row = await db.prepare(SELF).bind(accountId).first<{ discord_id: string; ja: string | null; romaji: string | null }>();
  if (row === null) return { name: null, admin: false };
  return { name: row.ja === null || row.romaji === null ? null : { ja: row.ja, romaji: row.romaji }, admin: isAdminDiscordId(env, row.discord_id) };
}
