// 入室を許可する、管理の操作（DK-0073。GTM-DEC-0006・GTM-DEC-0010）。道は、api.ts。
//
// - どの操作も、パスキーの確かめが効いている管理者（`Admin`。login/admin.ts）として、入口が通した道からだけ、呼ぶ
//   （型で受ける）。変える操作は、何かを変えるときに、同じ取引で、操作の履歴に、1行入れる（admin/log.ts。DK-0075。
//   だれが、は、`by` の、アカウントの番号）。
// - 入室の欄（`accounts.admitted_at`）を付けるのは、申請の行（`applications`）のある人だけ。許可を決めたら（通す・断る）、
//   申請の行を消す（Discord のユーザー名を、残さない。GTM-DEC-0006）。通すときは、同じ取引で、声をかけた人の控えも消す。
// - 断っても、アカウントは、残る（その人には、確認中のまま見える。GTM-DEC-0008）。もう1度、鍵を出してログインすると、
//   申請が、入り直る（login/accounts.ts の `re-apply`）。
// - 許可の取り消しは、入室の欄を消すだけ（GTM-DEC-0010）。その人のログインも、データも、消さない。
// - 取り消したことは、共有のデータを変える前に、切ったもの・消したものの記録（recovery/cuts.ts。DK-0083）にも入れる。通したら、
//   共有のデータを変えたあとに、その記録を消す。記録に書けなくても、操作は、進める。席だけの行（本人が、まだログインしていない）では、
//   記録に入れずに、終わる：取り消したことの記録は、本人が来たことの印になる（recovery/reapply.ts）。
// - Discord の番号が外れているアカウント（admin/numbers.ts。DK-0155）の申請は、通さない（断ることは、できる）。一覧には、`detached` を付けて出す。
// - 一覧は、古い順に、`LIST_MAX` 件まで。全部の数（`total`）も返す。
// - 声をかけた人の控え（`invitations`。SEC-DEC-0018 の5）：管理者が、先に入れておく、Discord の番号。申請の一覧で、
//   番号が合えば、`invited` が true。名前は、置かない。
import { detached, isDetached, isSeat, numberIn } from '../login/accounts.ts';
import type { Admin } from '../login/admin.ts';
import { type CutBindings, dropCut, noteCut } from '../recovery/cuts.ts';
import type { SharedDb } from '../shared/db.ts';
import { LIST_MAX, listOf, logSql, rowsOf } from './log.ts';

export { LIST_MAX };

/** 申請1つ。 */
export type Application = {
  /** 申請した人の、アカウントの番号。 */
  readonly accountId: string;
  /** その人の、Discord の番号（変えられない番号）。外れているか、消し始めたアカウントなら、null。 */
  readonly discordId: string | null;
  /** 管理者が、Discord の番号を外していて、まだ、新しい番号が付いていない。 */
  readonly detached: boolean;
  /** 申請したときの、Discord のユーザー名（受け取れなかったときは、空）。 */
  readonly discordName: string;
  /** 申請した時刻（ミリ秒）。 */
  readonly appliedAt: number;
  /** 声をかけた人の控えに、その Discord の番号があるか。 */
  readonly invited: boolean;
};

/** 入室を許可された人、1人（`discordId`・`detached` は、`Application` と同じ）。 */
export type Member = { readonly accountId: string; readonly discordId: string | null; readonly detached: boolean; readonly admittedAt: number };

/** 声をかけた人の控え、1つ。 */
export type Invitation = { readonly discordId: string; readonly invitedAt: number };

const APPLICATIONS = `SELECT p.account_id AS account_id, a.discord_id AS discord_id, p.discord_name AS discord_name, p.applied_at AS applied_at, i.discord_id IS NOT NULL AS invited FROM applications AS p JOIN accounts AS a ON a.id = p.account_id LEFT JOIN invitations AS i ON i.discord_id = a.discord_id ORDER BY p.applied_at, p.account_id LIMIT ${LIST_MAX}`;
const APPLICATIONS_TOTAL = `SELECT COUNT(*) AS total FROM applications`;
// 通す。履歴の文と、3つの文は、1つの取引。入室の欄が付くのも、履歴に入るのも、申請の行があって、番号が外れていないときだけ
// （前から付いている時刻は、変えない）。
const GRANT_LOG = logSql('grant', `p.account_id, NULL, NULL FROM applications AS p JOIN accounts AS a ON a.id = p.account_id WHERE p.account_id = ?3 AND NOT ${detached('a')}`);
const GRANT_INVITATION = `DELETE FROM invitations WHERE discord_id IN (SELECT a.discord_id FROM accounts AS a JOIN applications AS p ON p.account_id = a.id WHERE a.id = ?)`;
const GRANT = `UPDATE accounts SET admitted_at = COALESCE(admitted_at, ?) WHERE id = ? AND EXISTS (SELECT 1 FROM applications WHERE account_id = accounts.id) AND NOT ${detached('accounts')} RETURNING id`;
const GRANT_APPLICATION = `DELETE FROM applications WHERE account_id IN (SELECT a.id FROM accounts AS a WHERE a.id = ? AND NOT ${detached('a')})`;
const REFUSE_LOG = logSql('refuse', `p.account_id, NULL, NULL FROM applications AS p WHERE p.account_id = ?3`);
const REFUSE = `DELETE FROM applications WHERE account_id = ? RETURNING account_id`;
const MEMBERS = `SELECT id AS account_id, discord_id, admitted_at FROM accounts WHERE admitted_at IS NOT NULL ORDER BY admitted_at, id LIMIT ${LIST_MAX}`;
const MEMBERS_TOTAL = `SELECT COUNT(*) AS total FROM accounts WHERE admitted_at IS NOT NULL`;
const REVOKE_LOG = logSql('revoke', `a.id, NULL, NULL FROM accounts AS a WHERE a.id = ?3 AND a.admitted_at IS NOT NULL`);
const REVOKE = `UPDATE accounts SET admitted_at = NULL WHERE id = ? AND admitted_at IS NOT NULL RETURNING id`;
const INVITATIONS = `SELECT discord_id, invited_at FROM invitations ORDER BY invited_at, discord_id LIMIT ${LIST_MAX}`;
const INVITATIONS_TOTAL = `SELECT COUNT(*) AS total FROM invitations`;
const INVITE_LOG = logSql('invite', `NULL, ?3, NULL WHERE NOT EXISTS (SELECT 1 FROM invitations WHERE discord_id = ?3)`);
const INVITE = `INSERT INTO invitations (discord_id, invited_at) VALUES (?, ?) ON CONFLICT (discord_id) DO NOTHING RETURNING discord_id`;
const UNINVITE_LOG = logSql('uninvite', `NULL, i.discord_id, NULL FROM invitations AS i WHERE i.discord_id = ?3`);
const UNINVITE = `DELETE FROM invitations WHERE discord_id = ? RETURNING discord_id`;

/** 履歴の文と、変える文を、1つの取引で送る。返すのは、変える文が、行を返したか（変わったか）。`target` は、相手の番号。 */
async function logged(db: SharedDb, by: Admin, log: string, change: string, target: string, now: number, ...values: readonly unknown[]): Promise<boolean> {
  const [, changed] = await db.batch([db.prepare(log).bind(now, by.account, target), db.prepare(change).bind(...values)]);
  return rowsOf(changed).length === 1;
}

/** 申請の一覧（古い順）。 */
export async function listApplications(db: SharedDb, _by: Admin): Promise<{ readonly applications: readonly Application[]; readonly total: number }> {
  const { rows, total } = await listOf<{ account_id: string; discord_id: string; discord_name: string; applied_at: number; invited: number }>(db, APPLICATIONS, APPLICATIONS_TOTAL);
  return { applications: rows.map((row) => ({ accountId: row.account_id, discordId: numberIn(row.discord_id), detached: isDetached(row.discord_id), discordName: row.discord_name, appliedAt: row.applied_at, invited: row.invited === 1 })), total };
}

/** 申請を、通す。入室の欄を付けて、申請の行と、その人の控えを消す。申請が無ければ・Discord の番号が外れていれば、何も変えずに、false。 */
export async function grant(env: CutBindings | undefined, db: SharedDb, by: Admin, accountId: string, now: number): Promise<boolean> {
  const [, , granted] = await db.batch([db.prepare(GRANT_LOG).bind(now, by.account, accountId), db.prepare(GRANT_INVITATION).bind(accountId), db.prepare(GRANT).bind(now, accountId), db.prepare(GRANT_APPLICATION).bind(accountId)]);
  if (rowsOf(granted).length !== 1) return false;
  await dropCut(env, 'admission', accountId, now);
  return true;
}

/** 申請を、断る。申請の行を消す（アカウントは、残る）。申請が無ければ、false。 */
export async function refuse(db: SharedDb, by: Admin, accountId: string, now: number): Promise<boolean> {
  return logged(db, by, REFUSE_LOG, REFUSE, accountId, now, accountId);
}

/** 入室を許可された人の一覧（許可の古い順）。 */
export async function listMembers(db: SharedDb, _by: Admin): Promise<{ readonly members: readonly Member[]; readonly total: number }> {
  const { rows, total } = await listOf<{ account_id: string; discord_id: string; admitted_at: number }>(db, MEMBERS, MEMBERS_TOTAL);
  return { members: rows.map((row) => ({ accountId: row.account_id, discordId: numberIn(row.discord_id), detached: isDetached(row.discord_id), admittedAt: row.admitted_at })), total };
}

/** 入室の許可を、取り消す。許可されていなければ（席だけの行・アカウントが無いときも）、false。 */
export async function revoke(env: CutBindings | undefined, db: SharedDb, by: Admin, accountId: string, now: number): Promise<boolean> {
  if (await isSeat(db, accountId)) return false;
  await noteCut(env, { kind: 'revoke', id: accountId, at: now, until: null });
  return logged(db, by, REVOKE_LOG, REVOKE, accountId, now, accountId);
}

/** 声をかけた人の控えの一覧（入れた順）。 */
export async function listInvitations(db: SharedDb, _by: Admin): Promise<{ readonly invitations: readonly Invitation[]; readonly total: number }> {
  const { rows, total } = await listOf<{ discord_id: string; invited_at: number }>(db, INVITATIONS, INVITATIONS_TOTAL);
  return { invitations: rows.map((row) => ({ discordId: row.discord_id, invitedAt: row.invited_at })), total };
}

/** 声をかけた人の番号を、控えに入れる。前からあれば、何も変えずに、false。 */
export async function invite(db: SharedDb, by: Admin, discordId: string, now: number): Promise<boolean> {
  return logged(db, by, INVITE_LOG, INVITE, discordId, now, discordId, now);
}

/** 声をかけた人の番号を、控えから消す。無ければ、false。 */
export async function uninvite(db: SharedDb, by: Admin, discordId: string, now: number): Promise<boolean> {
  return logged(db, by, UNINVITE_LOG, UNINVITE, discordId, now, discordId);
}
