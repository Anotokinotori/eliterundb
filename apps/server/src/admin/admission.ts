// 入室を許可する、管理の操作（DK-0073。GTM-DEC-0006・GTM-DEC-0010）。道は、api.ts。
//
// - どの操作も、パスキーの確かめが効いている管理者（`Admin`。login/admin.ts）として、入口が通した道からだけ、呼ぶ
//   （型で受ける。`by` は、その印で、中身は、使わない）。
// - 入室の欄（`accounts.admitted_at`）を付けるのは、申請の行（`applications`）のある人だけ。許可を決めたら（通す・断る）、
//   申請の行を消す（Discord のユーザー名を、残さない。GTM-DEC-0006）。通すときは、同じ取引で、声をかけた人の控えも消す。
// - 断っても、アカウントは、残る（その人には、確認中のまま見える。GTM-DEC-0008）。もう1度、鍵を出してログインすると、
//   申請が、入り直る（login/accounts.ts の `re-apply`）。
// - 許可の取り消しは、入室の欄を消すだけ（GTM-DEC-0010）。その人のログインも、データも、消さない。
// - 一覧は、古い順に、`LIST_MAX` 件まで。全部の数（`total`）も返す。
// - 声をかけた人の控え（`invitations`。SEC-DEC-0018 の5）：管理者が、先に入れておく、Discord の番号。申請の一覧で、
//   番号が合えば、`invited` が true。名前は、置かない。
import type { Admin } from '../login/admin.ts';
import type { SharedDb } from '../shared/db.ts';

/** 一覧で、1回に返す数の上限。 */
export const LIST_MAX = 200;

/** 申請1つ。 */
export type Application = {
  /** 申請した人の、アカウントの番号。 */
  readonly accountId: string;
  /** その人の、Discord の番号（変えられない番号）。 */
  readonly discordId: string;
  /** 申請したときの、Discord のユーザー名（受け取れなかったときは、空）。 */
  readonly discordName: string;
  /** 申請した時刻（ミリ秒）。 */
  readonly appliedAt: number;
  /** 声をかけた人の控えに、その Discord の番号があるか。 */
  readonly invited: boolean;
};

/** 入室を許可された人、1人。 */
export type Member = { readonly accountId: string; readonly discordId: string; readonly admittedAt: number };

/** 声をかけた人の控え、1つ。 */
export type Invitation = { readonly discordId: string; readonly invitedAt: number };

const APPLICATIONS = `SELECT p.account_id AS account_id, a.discord_id AS discord_id, p.discord_name AS discord_name, p.applied_at AS applied_at, i.discord_id IS NOT NULL AS invited FROM applications AS p JOIN accounts AS a ON a.id = p.account_id LEFT JOIN invitations AS i ON i.discord_id = a.discord_id ORDER BY p.applied_at, p.account_id LIMIT ${LIST_MAX}`;
const APPLICATIONS_TOTAL = `SELECT COUNT(*) AS total FROM applications`;
// 通す。3つの文は、1つの取引。入室の欄が付くのは、申請の行があるときだけ（前から付いている時刻は、変えない）。
const GRANT_INVITATION = `DELETE FROM invitations WHERE discord_id IN (SELECT a.discord_id FROM accounts AS a JOIN applications AS p ON p.account_id = a.id WHERE a.id = ?)`;
const GRANT = `UPDATE accounts SET admitted_at = COALESCE(admitted_at, ?) WHERE id = ? AND EXISTS (SELECT 1 FROM applications WHERE account_id = accounts.id) RETURNING id`;
const GRANT_APPLICATION = `DELETE FROM applications WHERE account_id = ?`;
const REFUSE = `DELETE FROM applications WHERE account_id = ? RETURNING account_id`;
const MEMBERS = `SELECT id AS account_id, discord_id, admitted_at FROM accounts WHERE admitted_at IS NOT NULL ORDER BY admitted_at, id LIMIT ${LIST_MAX}`;
const MEMBERS_TOTAL = `SELECT COUNT(*) AS total FROM accounts WHERE admitted_at IS NOT NULL`;
const REVOKE = `UPDATE accounts SET admitted_at = NULL WHERE id = ? AND admitted_at IS NOT NULL RETURNING id`;
const INVITATIONS = `SELECT discord_id, invited_at FROM invitations ORDER BY invited_at, discord_id LIMIT ${LIST_MAX}`;
const INVITATIONS_TOTAL = `SELECT COUNT(*) AS total FROM invitations`;
const INVITE = `INSERT INTO invitations (discord_id, invited_at) VALUES (?, ?) ON CONFLICT (discord_id) DO NOTHING RETURNING discord_id`;
const UNINVITE = `DELETE FROM invitations WHERE discord_id = ? RETURNING discord_id`;

/** 取引の中の、1つの文の結果から、返ってきた行を読む。 */
function rowsOf<T>(result: unknown): readonly T[] {
  const rows = (result as { readonly results?: unknown } | null | undefined)?.results;
  if (!Array.isArray(rows)) throw new Error('the statement returned no rows');
  return rows as readonly T[];
}

/** 一覧と、全部の数を、1つの取引で読む。 */
async function listOf<R>(db: SharedDb, list: string, count: string): Promise<{ readonly rows: readonly R[]; readonly total: number }> {
  const [rows, totals] = await db.batch([db.prepare(list), db.prepare(count)]);
  const total = rowsOf<{ total: number }>(totals)[0]?.total;
  if (typeof total !== 'number') throw new Error('the count was not read');
  return { rows: rowsOf<R>(rows), total };
}

/** 申請の一覧（古い順）。 */
export async function listApplications(db: SharedDb, _by: Admin): Promise<{ readonly applications: readonly Application[]; readonly total: number }> {
  const { rows, total } = await listOf<{ account_id: string; discord_id: string; discord_name: string; applied_at: number; invited: number }>(db, APPLICATIONS, APPLICATIONS_TOTAL);
  return { applications: rows.map((row) => ({ accountId: row.account_id, discordId: row.discord_id, discordName: row.discord_name, appliedAt: row.applied_at, invited: row.invited === 1 })), total };
}

/** 申請を、通す。入室の欄を付けて、申請の行と、その人の控えを消す。申請が無ければ、何も変えずに、false。 */
export async function grant(db: SharedDb, _by: Admin, accountId: string, now: number): Promise<boolean> {
  const [, granted] = await db.batch([db.prepare(GRANT_INVITATION).bind(accountId), db.prepare(GRANT).bind(now, accountId), db.prepare(GRANT_APPLICATION).bind(accountId)]);
  return rowsOf(granted).length === 1;
}

/** 申請を、断る。申請の行を消す（アカウントは、残る）。申請が無ければ、false。 */
export async function refuse(db: SharedDb, _by: Admin, accountId: string): Promise<boolean> {
  return (await db.prepare(REFUSE).bind(accountId).first()) !== null;
}

/** 入室を許可された人の一覧（許可の古い順）。 */
export async function listMembers(db: SharedDb, _by: Admin): Promise<{ readonly members: readonly Member[]; readonly total: number }> {
  const { rows, total } = await listOf<{ account_id: string; discord_id: string; admitted_at: number }>(db, MEMBERS, MEMBERS_TOTAL);
  return { members: rows.map((row) => ({ accountId: row.account_id, discordId: row.discord_id, admittedAt: row.admitted_at })), total };
}

/** 入室の許可を、取り消す。許可されていなければ（アカウントが無いときも）、false。 */
export async function revoke(db: SharedDb, _by: Admin, accountId: string): Promise<boolean> {
  return (await db.prepare(REVOKE).bind(accountId).first()) !== null;
}

/** 声をかけた人の控えの一覧（入れた順）。 */
export async function listInvitations(db: SharedDb, _by: Admin): Promise<{ readonly invitations: readonly Invitation[]; readonly total: number }> {
  const { rows, total } = await listOf<{ discord_id: string; invited_at: number }>(db, INVITATIONS, INVITATIONS_TOTAL);
  return { invitations: rows.map((row) => ({ discordId: row.discord_id, invitedAt: row.invited_at })), total };
}

/** 声をかけた人の番号を、控えに入れる。前からあれば、何も変えずに、false。 */
export async function invite(db: SharedDb, _by: Admin, discordId: string, now: number): Promise<boolean> {
  return (await db.prepare(INVITE).bind(discordId, now).first()) !== null;
}

/** 声をかけた人の番号を、控えから消す。無ければ、false。 */
export async function uninvite(db: SharedDb, _by: Admin, discordId: string): Promise<boolean> {
  return (await db.prepare(UNINVITE).bind(discordId).first()) !== null;
}
