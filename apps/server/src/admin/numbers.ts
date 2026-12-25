// アカウントの Discord の番号を、管理者が付け替える（DK-0155。AUTH-DEC-0006）：外す・付ける・外れているアカウントの一覧。道は、api.ts。
//
// - どの操作も、パスキーの確かめが効いている管理者（`Admin`。login/admin.ts）として、入口が通した道からだけ、呼ぶ。
// - 外す（`detachNumber`）：1つの取引で、`accounts.discord_id` を、番号ではない値（login/accounts.ts の `movedNumber`）に替え、その人の
//   ログインを全部消し、前の番号の利用を、期限なしで止め、前の番号の控え（`invitations`）を消し、操作の履歴に1行入れる。アカウント・
//   走者・記録・同期の写しは、そのまま。新しい番号が付くまで、だれも、このアカウントに入れない。
// - 付ける（`attachNumber`）：外れているアカウントに、番号を入れる。同じ取引で、その番号の控えを消す。その番号の人は、次の
//   ログインから、このアカウントに入る。前の番号も、止めを外してからなら、付けられる。
// - 番号を替えた時刻（`accounts.renumbered_at`）は、1つのアカウントの中で、必ず大きくなる。前の時点に戻したあとの当て直し
//   （recovery/reapply.ts）が、切ったものの記録と、比べる。
// - 切ったものの記録（recovery/cuts.ts）：外すときは、共有のデータを変える前に、`number-detach` と、前の番号の `suspend` を入れる。
//   書けなければ、外さない。書いたのに外せなかったら、記録を、共有のデータの今の姿に合わせ直す（`matchCuts`）。付けるときは、何も入れない。
// - 控えは、退会して消すときにも、その時の番号の分しか、消えない（account/withdrawal.ts）。前の番号の分は、外すときに、消しておく。
import { detached, isDetached, movedNumber, notSuspended, seatOnly } from '../login/accounts.ts';
import { type Admin, type AdminBindings, isAdminDiscordId } from '../login/admin.ts';
import type { Withdrawing } from '../login/session.ts';
import { type Runner, runnerOf, type RunnerRow } from '../records/names.ts';
import { type Cut, type CutBindings, dropCut, listCuts, mustNote, noteCuts, seenOf, TOPIC_OF } from '../recovery/cuts.ts';
import { readPulse, standingOf } from '../recovery/pulse.ts';
import { reportFailure } from '../refuse.ts';
import type { SharedDb } from '../shared/db.ts';
import { LIST_MAX, listOf, logSql, rowsOf } from './log.ts';

/** アカウントの番号と、Discord の番号（外すときは、画面で見た、今の番号。付けるときは、新しい番号）。 */
export type Numbered = { readonly accountId: string; readonly discordId: string };
/** 外したか、付けた時刻と、そのアカウントの退会の予約（無ければ、null。だれが置いたかは、分からない）。 */
export type Renumbered = { readonly at: number; readonly withdrawing: Withdrawing | null };
/**
 * 外さなかった訳。
 * - `gone`：アカウントが無い。`erasing`：退会の期限が来て、消し始めた。`detached`：もう外れている。
 * - `seat`：本人が、まだログインしていない（席だけ。席を消すか、置き直す。records/place.ts）。
 * - `changed`：見た番号と、違う。`admin`：管理者の設定の番号（替えるのは、設定）。
 */
export type NotDetached = { readonly refused: 'gone' | 'erasing' | 'detached' | 'seat' | 'changed' | 'admin' };
/**
 * 付けなかった訳。
 * - `gone`・`erasing`：上と同じ。`not-detached`：外れていない。
 * - `taken`：その番号のアカウントが、もうある。`seat`：その番号の席が、ある（席だけ）。`suspended`：その番号は、利用を止められている。
 */
export type NotAttached = { readonly refused: 'gone' | 'erasing' | 'not-detached' | 'taken' | 'seat' | 'suspended' };

type Standing = {
  readonly discord_id: string;
  readonly renumbered_at: number | null;
  readonly seat: number;
  readonly requested_at: number | null;
  readonly due_at: number | null;
  readonly erasing_at: number | null;
  /** 渡した番号（`?2`）の、止めた時刻（行が無ければ、NULL）・止められていないか・アカウントの行（無ければ NULL、席だけなら 1、ほかは 0）。 */
  readonly suspended_at: number | null;
  readonly clear: number;
  readonly holder: number | null;
};
const STANDING = `SELECT a.discord_id, a.renumbered_at, ${seatOnly('a')} AS seat, w.requested_at, w.due_at, w.erasing_at, (SELECT u.suspended_at FROM suspensions AS u WHERE u.discord_id = ?2) AS suspended_at, ${notSuspended('?2', '?3')} AS clear, (SELECT ${seatOnly('b')} FROM accounts AS b WHERE b.discord_id = ?2) AS holder FROM accounts AS a LEFT JOIN withdrawals AS w ON w.account_id = a.id WHERE a.id = ?1`;
const looking = (db: SharedDb, { accountId, discordId }: Numbered, now: number) => db.prepare(STANDING).bind(accountId, discordId, now);

const withdrawingIn = ({ requested_at: requestedAt, due_at: dueAt }: Pick<Standing, 'requested_at' | 'due_at'>): Withdrawing | null => (requestedAt === null || dueAt === null ? null : { requestedAt, dueAt });

const NOT_ERASING = `NOT EXISTS (SELECT 1 FROM withdrawals AS e WHERE e.account_id = a.id AND e.erasing_at IS NOT NULL)`;
/** 渡した番号（`?2`）の、控えを消す文。`when` は、アカウント（`a`）の条件。 */
const uninviting = (when: string): string => `DELETE FROM invitations WHERE discord_id = ?2 AND EXISTS (SELECT 1 FROM accounts AS a WHERE ${when})`;

// 外せる：見た番号のままで、席だけでなく、消し始めていず、番号を替えた時刻が、今度の時刻より前。値の場所は、アカウントの番号・見た番号・今度の時刻。
const held = (account: string, number: string, at: string): string => `a.id = ${account} AND a.discord_id = ${number} AND COALESCE(a.renumbered_at, 0) < ${at} AND NOT ${seatOnly('a')} AND ${NOT_ERASING}`;
const DETACH_LOG = logSql('number-detach', `a.id, a.discord_id, NULL FROM accounts AS a WHERE ${held('?3', '?4', '?1')}`);
// どの文も、`?1` はアカウントの番号、`?2` は見た番号、`?3` は今度の時刻。番号を替えるのは、いちばん後ろ。
// 止めた時刻は、見てから書くまでに、ほかの操作が止めていれば、それよりあとにする：記録には、その止めが残り、時刻で動く処理が、新しいほうを入れる。
const STOP = `INSERT INTO suspensions (discord_id, suspended_at, ends_at) SELECT a.discord_id, ?3, NULL FROM accounts AS a WHERE ${held('?1', '?2', '?3')} ON CONFLICT (discord_id) DO UPDATE SET suspended_at = MAX(excluded.suspended_at, suspensions.suspended_at + 1), ends_at = excluded.ends_at`;
const SIGN_OUT = `DELETE FROM sessions WHERE account_id IN (SELECT a.id FROM accounts AS a WHERE ${held('?1', '?2', '?3')})`;
const FORGET = uninviting(held('?1', '?2', '?3'));
const DETACH = `UPDATE accounts AS a SET discord_id = ${movedNumber('a.id')}, renumbered_at = ?3 WHERE ${held('?1', '?2', '?3')} RETURNING id`;

/** 外せない訳（外せるなら、null）。 */
function whyNotDetached(env: AdminBindings | undefined, row: Standing | undefined, discordId: string): NotDetached['refused'] | null {
  if (row === undefined) return 'gone';
  if (row.erasing_at !== null) return 'erasing';
  if (isDetached(row.discord_id)) return 'detached';
  if (row.seat !== 0) return 'seat';
  if (row.discord_id !== discordId) return 'changed';
  return isAdminDiscordId(env, discordId) ? 'admin' : null;
}

// 共有のデータに残っている、そのアカウント（`?1`）の番号を替えた跡と、その番号（`?2`）の、効いている止め。
const TRACES = `SELECT 'number-detach' AS kind, a.id AS id, a.renumbered_at AS at, NULL AS until FROM accounts AS a WHERE a.id = ?1 AND a.renumbered_at IS NOT NULL UNION ALL SELECT 'suspend', u.discord_id, u.suspended_at, u.ends_at FROM suspensions AS u WHERE u.discord_id = ?2 AND (u.ends_at IS NULL OR u.ends_at > ?3)`;

/**
 * 外せたか、分からないときと、外せなかったとき：先に入れた記録（`noted`）を、共有のデータの今の姿に合わせる。跡の無いものを消し、跡のあるもの
 * （先に入れた記録で、書き換わった分も）を、入れ直す。共有のデータが、前の時点に戻っているあいだは、消さない：前に外したことも、跡が無く、
 * いま書き換えた1行しか、残っていないことがある。落ちても、投げない：残った分は、外した向き。消したままの分は、時刻で動く処理が、入れ直す。
 */
async function matchCuts(env: CutBindings | undefined, db: SharedDb, noted: readonly Cut[], { accountId, discordId }: Numbered, now: number): Promise<void> {
  try {
    const { results: traces } = await db.prepare(TRACES).bind(accountId, discordId, now).all<Cut>();
    // 入っている記録が、先に入れたものと、同じときだけ、消す（入らなかったのに消すと、前からの記録が、無くなる）。
    const held = standingOf(await seenOf(env), await readPulse(db)) === 'level' ? await listCuts(env) : [];
    const has = (list: readonly Cut[], { kind, id, at }: Cut) => list.some((one) => one.kind === kind && one.id === id && one.at === at);
    for (const cut of noted) if (has(held, cut) && !has(traces, cut)) await dropCut(env, TOPIC_OF[cut.kind], cut.id, cut.at);
    await noteCuts(env, traces);
  } catch (error) {
    reportFailure(error, 'cut log failed');
  }
}

/** アカウントから、Discord の番号を外す。外さなかったら、その訳。記録に書けない・共有のデータに書けないときは、投げる（もう1度、呼べる）。 */
export async function detachNumber(env: (CutBindings & AdminBindings) | undefined, db: SharedDb, by: Admin, target: Numbered, now: number): Promise<{ readonly detached: Renumbered } | NotDetached> {
  const { accountId, discordId } = target;
  const row = (await looking(db, target, now).first<Standing>()) ?? undefined;
  const refused = whyNotDetached(env, row, discordId);
  if (row === undefined || refused !== null) return { refused: refused ?? 'gone' };
  // 前に替えた時刻・前からある止めの時刻より、必ずあとにする（記録は、新しい時刻のものが、前の行を書き換える）。
  const at = Math.max(now, (row.renumbered_at ?? 0) + 1, (row.suspended_at ?? 0) + 1);
  const noted: readonly Cut[] = [
    { kind: 'number-detach', id: accountId, at, until: null },
    { kind: 'suspend', id: discordId, at, until: null },
  ];
  try {
    await mustNote(env, noted);
    const results = await db.batch([
      db.prepare(DETACH_LOG).bind(at, by.account, accountId, discordId),
      ...[STOP, SIGN_OUT, FORGET, DETACH].map((sql) => db.prepare(sql).bind(accountId, discordId, at)),
      looking(db, target, now),
    ]);
    const [after] = rowsOf<Standing>(results[5]);
    if (rowsOf(results[4]).length === 1 && after !== undefined) return { detached: { at, withdrawing: withdrawingIn(after) } };
    await matchCuts(env, db, noted, target, now);
    return { refused: whyNotDetached(env, after, discordId) ?? 'changed' };
  } catch (error) {
    await matchCuts(env, db, noted, target, now);
    throw error;
  }
}

// 付けられる：外れていて、消し始めていず、その番号のアカウントの行が無く、その番号が止められていない。値の場所は、アカウントの番号・新しい番号・今の時刻。
const open = (account: string, number: string, now: string): string => `a.id = ${account} AND ${detached('a')} AND ${NOT_ERASING} AND NOT EXISTS (SELECT 1 FROM accounts AS b WHERE b.discord_id = ${number}) AND ${notSuspended(number, now)}`;
const ATTACH_LOG = logSql('number-attach', `a.id, ?4, NULL FROM accounts AS a WHERE ${open('?3', '?4', '?1')}`);
const UNINVITE = uninviting(open('?1', '?2', '?3'));
const ATTACH = `UPDATE accounts AS a SET discord_id = ?2, renumbered_at = MAX(?3, COALESCE(a.renumbered_at, 0) + 1) WHERE ${open('?1', '?2', '?3')} RETURNING renumbered_at`;

function whyNotAttached(row: Standing | undefined): NotAttached['refused'] {
  if (row === undefined) return 'gone';
  if (row.erasing_at !== null) return 'erasing';
  if (!isDetached(row.discord_id)) return 'not-detached';
  if (row.holder !== null) return row.holder === 0 ? 'taken' : 'seat';
  if (row.clear !== 1) return 'suspended';
  throw new Error('the number was not attached');
}

/** 外れているアカウントに、Discord の番号を付ける。付けなかったら、何も変えずに、その訳。 */
export async function attachNumber(db: SharedDb, by: Admin, target: Numbered, now: number): Promise<{ readonly attached: Renumbered } | NotAttached> {
  const { accountId, discordId } = target;
  const results = await db.batch([db.prepare(ATTACH_LOG).bind(now, by.account, accountId, discordId), ...[UNINVITE, ATTACH].map((sql) => db.prepare(sql).bind(accountId, discordId, now)), looking(db, target, now)]);
  const [row] = rowsOf<Standing>(results[3]);
  const [attached] = rowsOf<{ renumbered_at: number }>(results[2]);
  return attached === undefined || row === undefined ? { refused: whyNotAttached(row) } : { attached: { at: attached.renumbered_at, withdrawing: withdrawingIn(row) } };
}

/** 番号が外れているアカウント、1つ。`runner` は、走者（名前を決めていなければ、null）。前の番号は、操作の履歴にある（log.ts の `number-detach`）。 */
export type Detached = { readonly accountId: string; readonly runner: Runner | null; readonly detachedAt: number; readonly withdrawing: Withdrawing | null };

const ACCOUNTS = `accounts AS a LEFT JOIN withdrawals AS w ON w.account_id = a.id`;
const OFF = `${detached('a')} AND w.erasing_at IS NULL`;
const DETACHED = `SELECT a.id AS account_id, a.renumbered_at, w.requested_at, w.due_at, p.id, p.ja, p.romaji FROM ${ACCOUNTS} LEFT JOIN runners AS p ON p.account_id = a.id WHERE ${OFF} ORDER BY a.renumbered_at, a.id LIMIT ${LIST_MAX}`;
const DETACHED_TOTAL = `SELECT COUNT(*) AS total FROM ${ACCOUNTS} WHERE ${OFF}`;

/** 番号が外れているアカウントの一覧（外した順に、`LIST_MAX` 件まで。`total` は、全部の数）。消し始めたものは、出ない。 */
export async function listDetached(db: SharedDb, _by: Admin): Promise<{ readonly detached: readonly Detached[]; readonly total: number }> {
  const { rows, total } = await listOf<Omit<RunnerRow, 'id'> & Pick<Standing, 'requested_at' | 'due_at'> & { account_id: string; renumbered_at: number; id: string | null }>(db, DETACHED, DETACHED_TOTAL);
  return {
    detached: rows.map(({ id, ja, romaji, ...row }) => ({ accountId: row.account_id, runner: id === null ? null : runnerOf({ id, ja, romaji }), detachedAt: row.renumbered_at, withdrawing: withdrawingIn(row) })),
    total,
  };
}
