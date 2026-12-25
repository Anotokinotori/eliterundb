// 措置の、管理の操作（DK-0074。MOD-DEC-0011）：利用を止める（一時停止・BAN）・外す・アカウントごとに、ログインを切る。道は、api.ts。
//
// - どの操作も、パスキーの確かめが効いている管理者（`Admin`。login/admin.ts）として、入口が通した道からだけ、呼ぶ。
// - 止める相手は、Discord の番号（表 `suspensions`）。アカウントを、指さない：アカウントの無い番号も、止められる。
//   アカウントを消しても、行は、残る（止めた人が、退会して、作り直すことを、防ぐ。DATA-DEC-0018@r3）。
// - 期限（`endsAt`）があれば、一時停止（過ぎたら、効かない）。null なら、期限が無い（BAN）。同じ番号を、もう1度止めると、
//   期限と、止めた時刻を、書き換える（行は、番号に、1つ。時刻は、必ず、前の止めよりあと）。
// - 効かせる所は、入口（login/session.ts の読みと、login/admit.ts の表）と、アカウントを作る所・申請を入れ直す所
//   （login/accounts.ts）。ここは、行を、入れる・消すだけ。止めても、その人のログインは、切らない（切るのは、下の `signOut`）。
// - 期限の過ぎた行は、止める・外す操作のついでと、時刻で動く処理（scheduled.ts）が、消す（効いていない番号を、置いたままにしない）。
// - 何かを変えるときは、同じ取引で、操作の履歴に、1行入れる（admin/log.ts）。
// - 止めたことは、共有のデータを変える前に、切ったもの・消したものの記録（recovery/cuts.ts。DK-0083）にも入れる。外したら、共有の
//   データを変えたあとに、外した止めまでの記録を消す。記録に書けなくても、操作は、進める。ログインを切ったことは、入れない
//   （当て直すときは、全員のログインを切る。recovery/reapply.ts）。
import type { Admin } from '../login/admin.ts';
import { type CutBindings, dropCut, noteCut } from '../recovery/cuts.ts';
import type { SharedDb } from '../shared/db.ts';
import { LIST_MAX, listOf, logSql, rowsOf } from './log.ts';

/** 効いている止め、1つ。 */
export type Suspension = {
  /** 止めた人の、Discord の番号。 */
  readonly discordId: string;
  /** 止めた時刻（ミリ秒）。 */
  readonly suspendedAt: number;
  /** 期限（ミリ秒）。期限が無ければ、null。 */
  readonly endsAt: number | null;
  /** その番号の、アカウントの番号（アカウントが無ければ、null）。 */
  readonly accountId: string | null;
};

// 効いている止め（期限が無いか、過ぎていない）。`?1` は、今の時刻。
const SUSPENSIONS = `SELECT u.discord_id AS discord_id, u.suspended_at AS suspended_at, u.ends_at AS ends_at, a.id AS account_id FROM suspensions AS u LEFT JOIN accounts AS a ON a.discord_id = u.discord_id WHERE u.ends_at IS NULL OR u.ends_at > ?1 ORDER BY u.suspended_at, u.discord_id LIMIT ${LIST_MAX}`;
const SUSPENSIONS_TOTAL = `SELECT COUNT(*) AS total FROM suspensions AS u WHERE u.ends_at IS NULL OR u.ends_at > ?1`;
// 期限の過ぎた行を消す。
const SWEEP = `DELETE FROM suspensions WHERE ends_at IS NOT NULL AND ends_at <= ?1`;
const SUSPEND_LOG = logSql('suspend', `NULL, ?3, ?4`);
/**
 * 前からある止めを、書き換える所。期限は、あとから書いたほうにし、時刻は、前の止めより、必ずあとにする（時計が戻っていても・止めるのが重なっても）。
 * 切ったものの記録には、先に入れた、別の止めが残っていることがある：時刻で動く処理が、新しいほうの、この行を、入れ直す。
 */
export const STOP_AGAIN = `ON CONFLICT (discord_id) DO UPDATE SET suspended_at = MAX(excluded.suspended_at, suspensions.suspended_at + 1), ends_at = excluded.ends_at`;
const SUSPEND = `INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES (?1, ?2, ?3) ${STOP_AGAIN}`;
// 外す。履歴に入るのも、行が消えるのも、効いている止めが、あるときだけ。
const LIFT_LOG = logSql('lift', `NULL, u.discord_id, NULL FROM suspensions AS u WHERE u.discord_id = ?3 AND (u.ends_at IS NULL OR u.ends_at > ?1)`);
const LIFT = `DELETE FROM suspensions WHERE discord_id = ?1 AND (ends_at IS NULL OR ends_at > ?2) RETURNING suspended_at`;
// ログインを切る。履歴に入るのは、そのアカウントに、ログインの行が、あるときだけ。
const SIGN_OUT_LOG = logSql('sign-out', `a.id, NULL, NULL FROM accounts AS a WHERE a.id = ?3 AND EXISTS (SELECT 1 FROM sessions AS s WHERE s.account_id = a.id)`);
const SIGN_OUT = `DELETE FROM sessions WHERE account_id = ? RETURNING account_id`;

/** 効いている止めの一覧（止めた順）。 */
export async function listSuspensions(db: SharedDb, _by: Admin, now: number): Promise<{ readonly suspensions: readonly Suspension[]; readonly total: number }> {
  const { rows, total } = await listOf<{ discord_id: string; suspended_at: number; ends_at: number | null; account_id: string | null }>(db, SUSPENSIONS, SUSPENSIONS_TOTAL, now);
  return { suspensions: rows.map((row) => ({ discordId: row.discord_id, suspendedAt: row.suspended_at, endsAt: row.ends_at, accountId: row.account_id })), total };
}

/**
 * その Discord の番号の人の、利用を止める。`endsAt` は、期限（ミリ秒）。null なら、期限が無い。
 * 期限が、今より先でなければ、何も変えずに、false。前から止めていれば、期限と、止めた時刻を、書き換える。
 */
export async function suspend(env: CutBindings | undefined, db: SharedDb, by: Admin, discordId: string, endsAt: number | null, now: number): Promise<boolean> {
  if (endsAt !== null && endsAt <= now) return false;
  await noteCut(env, { kind: 'suspend', id: discordId, at: now, until: endsAt });
  await db.batch([db.prepare(SWEEP).bind(now), db.prepare(SUSPEND_LOG).bind(now, by.account, discordId, endsAt), db.prepare(SUSPEND).bind(discordId, now, endsAt)]);
  return true;
}

/** その Discord の番号の人の、止めを外す。効いている止めが無ければ、false。 */
export async function lift(env: CutBindings | undefined, db: SharedDb, by: Admin, discordId: string, now: number): Promise<boolean> {
  const [, lifted] = await db.batch([db.prepare(LIFT_LOG).bind(now, by.account, discordId), db.prepare(LIFT).bind(discordId, now), db.prepare(SWEEP).bind(now)]);
  const [ended] = rowsOf<{ suspended_at: number }>(lifted);
  if (ended === undefined) return false;
  await dropCut(env, 'suspension', discordId, ended.suspended_at);
  return true;
}

/** 期限の過ぎた止めの行を消す（時刻で動く処理が呼ぶ。操作では、ないので、履歴には、入れない）。 */
export async function sweepSuspensions(db: SharedDb, now: number): Promise<void> {
  await db.prepare(SWEEP).bind(now).run();
}

/**
 * そのアカウントの、ログインを、全部切る（期限の切れた行も、消す。管理の確かめの行も、一緒に消える）。アカウントも、入室の欄も、
 * そのままで、本人は、ログインし直せる。ログインの行が無ければ（アカウントが無いときも）、false。
 */
export async function signOut(db: SharedDb, by: Admin, accountId: string, now: number): Promise<boolean> {
  const [, ended] = await db.batch([db.prepare(SIGN_OUT_LOG).bind(now, by.account, accountId), db.prepare(SIGN_OUT).bind(accountId)]);
  return rowsOf(ended).length > 0;
}
