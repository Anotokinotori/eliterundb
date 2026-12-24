// 退会の予約（DK-0082。DATA-DEC-0018@r3）。本人が、予約を置く・取り消す所と、期限の来た人を、共有のデータから消す所。道は、api.ts。
// 期限を見て、消すのは、時刻で動く処理（scheduled.ts）。管理者の口は、admin/withdrawals.ts。
//
// - 予約は、共有のデータの表 `withdrawals` に、1人に1行。置くと、同じ取引で、その人のログインを、全部切る（クッキーは、道が消す）。
//   予約があるあいだ、入口が、中の道を断る（login/admit.ts の `withdrawing`）。ほかのデータは、期限まで、そのまま。
// - 本人は、Discord でログインし直して、取り消せる。取り消すと、予約の行だけが消え、入室の欄も、サーバーの写しも、
//   つないだ端末の一覧も、もとのまま（ログインは、し直したものだけ）。
// - 消すのは、2つの置き場所：利用者ごとの入れ物（user/user-store.ts の `wipe`）と、共有のデータ（ここの `eraseAccount`）。
//   1つの取引にならないので、順を決める：
//   1. 期限の来た行に、消し始めた時刻（`erasing_at`）を付ける（`takeDue`）。付いた予約は、取り消せない。付けるのも、取り消すのも、
//      同じ行への、1つの文なので、どちらか片方だけが、効く（入れ物だけが消えて、取り消せた、にならない）。
//   2. 入れ物を、入れ物ごと消す。
//   3. 共有のデータの、その人の行を消す（1つの取引。予約の行も、ここで消える）。
//   途中で落ちたら、予約の行が、印の付いたまま残る。次に動いた処理が、2 からやり直す（どれも、何回行っても、同じ）。
//   予約の行が消えるのは、いちばん後ろなので、入れ物だけが残って、だれのものか分からなくなることが、無い。
// - 切ったもの・消したものの記録（recovery/cuts.ts。DK-0083）にも、入れる：予約を置く前（書けなくても、置く）・取り消したあと
//   （書けなくても、取り消したまま）・消し始めて、入れ物を消す前（書けるまで、消さない。scheduled.ts。走者の番号も、一緒に）。
// - 公開する記録（DK-0133）：その人のほかに、つながる走者のいない記録は、3 の取引で、一緒に消す（records/erase.ts）。名前・申請・公開した
//   ルートは、アカウントの行と一緒に消える。
// - 管理者が消した席（records/place.ts。DK-0150）は、消し始めた印の付いた予約になって来て、同じ順で消える。`discord_id` は、もう Discord の番号
//   ではないので、声をかけた人の控えは、残る。
// - 残すもの：利用を止める表（`suspensions`）と、管理者の操作の履歴（`admin_log`）は、アカウントを指さないので、残る（DATA-DEC-0018@r3 の2・3）。
import { rowsOf } from '../admin/log.ts';
import { type DeclaredList, haltsAny } from '../halt.ts';
import { type Account, isVerified, type Withdrawing } from '../login/session.ts';
import { type CutBindings, noteCut } from '../recovery/cuts.ts';
import { erasingRecordsOf } from '../records/erase.ts';
import type { SharedDb } from '../shared/db.ts';

/** 予約してから、消すまでに、空ける間（DATA-DEC-0018@r3）。取り消す道が止まっているのを見たら、そこから、数え直す。 */
export const WITHDRAW_WAIT_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * 時刻で動く処理が、1回に消す人数の上限（無料の枠の、1回の実行で呼べる回数に収める。取引の中の文を、1つずつ数えても：DK-0133）。
 * 残りは、次の回。
 */
export const WITHDRAWALS_PER_RUN = 5;

/**
 * 本人が、予約を取り消すのに通る道の、名乗り（ログインは、切ってあるので、ログインし直す道も要る）：取り消す道（api.ts の
 * `POST /withdrawal/cancel`）・Discord でのログインの2つの道・ログインの今。どれかが、止める切り替え（DK-0065）で止まっている
 * あいだは、消さない（試験が、道の名乗りと比べる。api-withdrawal.test.ts）。写しを消す予約（DK-0079）も、これを使う
 * （user/stores.ts の `ERASING_AS`）。
 */
export const CANCELLING_AS: DeclaredList = [
  { feature: 'withdrawal' },
  { feature: 'login', open: 'maintenance' },
  { feature: 'session', open: 'maintenance' },
];

/** 渡された値が、本人が予約を取り消す道の、どれかを止める値か。入口（entry.ts）と、同じ読み方（halt.ts）で読む。 */
export function cancellingHalted(env: { readonly HALT?: unknown } | undefined): boolean {
  return haltsAny(env, CANCELLING_AS);
}

const REQUEST = `INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) SELECT id, ?2, ?3, NULL FROM accounts WHERE id = ?1 ON CONFLICT (account_id) DO NOTHING`;
const SIGN_OUT = `DELETE FROM sessions WHERE account_id = ?1`;
const READ = `SELECT requested_at, due_at FROM withdrawals WHERE account_id = ?1`;
/** 予約を取り消す（消し始めていない予約だけ。取り消したら、行を返す）。管理者の口（admin/withdrawals.ts）も、この文を使う。 */
export const CANCEL = `DELETE FROM withdrawals WHERE account_id = ?1 AND erasing_at IS NULL RETURNING account_id`;
/** まだ消し始めていない予約の、消す時刻を、`?1` より前にならないようにする。記録の当て直し（recovery/reapply.ts）も、この文を使う。 */
export const POSTPONE = `UPDATE withdrawals SET due_at = ?1 WHERE erasing_at IS NULL AND due_at < ?1`;
// 期限の来た予約に、消し始めた時刻を付けて、返す。前に消し始めて、終わらなかったものも、もう1度、付け直して返す（消し始めたのが古い順。
// まだのものは、NULL なので、先に来る。消せない人がいても、ほかの人の番が、回ってくる）。
const TAKE = `UPDATE withdrawals SET erasing_at = ?1 WHERE account_id IN (SELECT account_id FROM withdrawals WHERE due_at <= ?1 ORDER BY erasing_at, due_at, account_id LIMIT ?2) RETURNING account_id`;
// 声をかけた人の控えは、アカウントを指さないので、番号で消す。アカウントの行を消すと、ログイン・申請・管理の確かめ・予約の行も、一緒に消える。
// どちらも、消し始めた印のある人だけ。
const ERASE_INVITATION = `DELETE FROM invitations WHERE discord_id IN (SELECT a.discord_id FROM accounts AS a JOIN withdrawals AS w ON w.account_id = a.id WHERE a.id = ?1 AND w.erasing_at IS NOT NULL)`;
const ERASE_ACCOUNT = `DELETE FROM accounts WHERE id IN (SELECT account_id FROM withdrawals WHERE account_id = ?1 AND erasing_at IS NOT NULL)`;

/**
 * 本人が、退会を選んだ。予約を置いて、その人のログインを、全部切る（1つの取引）。返すのは、置いてある予約。
 * もう置いてあれば、予約は変えずに（期限を、延ばさない）、ログインだけを切る。ログインの確かめが作った値でなければ、投げる。
 */
export async function requestWithdrawal(env: CutBindings | undefined, db: SharedDb, account: Account, now: number): Promise<Withdrawing> {
  if (!isVerified(account)) throw new Error('account is not verified');
  await noteCut(env, { kind: 'withdraw', id: account.id, at: now, until: now + WITHDRAW_WAIT_MS });
  const [, , placed] = await db.batch([db.prepare(REQUEST).bind(account.id, now, now + WITHDRAW_WAIT_MS), db.prepare(SIGN_OUT).bind(account.id), db.prepare(READ).bind(account.id)]);
  const row = rowsOf<{ requested_at: number; due_at: number }>(placed)[0];
  if (row === undefined) throw new Error('the withdrawal was not placed');
  return { requestedAt: row.requested_at, dueAt: row.due_at };
}

/**
 * 本人が、予約を取り消した。置いてあって、取り消したら、true。予約が無ければ・もう消し始めていれば、何も変えずに、false。
 * 期限を過ぎていても、まだ消し始めていなければ、取り消せる。ログインの確かめが作った値でなければ、投げる。
 */
export async function cancelWithdrawal(env: CutBindings | undefined, db: SharedDb, account: Account, now: number): Promise<boolean> {
  if (!isVerified(account)) throw new Error('account is not verified');
  if ((await db.prepare(CANCEL).bind(account.id).first()) === null) return false;
  await noteCut(env, { kind: 'stay', id: account.id, at: now, until: null });
  return true;
}

/**
 * 取り消す道が止まっているのを見た：まだ消し始めていない予約の、消す時刻を、今から `WITHDRAW_WAIT_MS` あとより前にならないように、
 * 後ろへずらす（止めが解けてから、取り消せる間を、残す。選んだ時刻は、変えない）。
 */
export async function postponeWithdrawals(db: SharedDb, now: number): Promise<void> {
  await db.prepare(POSTPONE).bind(now + WITHDRAW_WAIT_MS).run();
}

declare const LEAVING: unique symbol;

/** 期限が来て、消し始めた人（`takeDue` が作る）。入れ物を消す口（user/stores.ts の `userStoreOfLeaving`）と、`eraseAccount` が受ける。 */
export type Leaving = { readonly id: string; readonly [LEAVING]: true };

/** `takeDue` が作った値の、覚え。足すのは、`takeDue` だけ（このファイルの外には、出さない）。 */
const TAKEN = new WeakSet<object>();

/** `takeDue` が作った値、そのものか（型を名乗らせた値・写して作り直した値は、違う）。止めるのは、書き方の誤り（login/session.ts の `isVerified` と同じ）。 */
export function isLeaving(value: unknown): value is Leaving {
  return typeof value === 'object' && value !== null && TAKEN.has(value);
}

/** 期限の来た予約（前に消し始めて、終わらなかったものも）に、消し始めた印を付けて、返す（`limit` 人まで）。ここから、取り消せない。 */
export async function takeDue(db: SharedDb, now: number, limit: number = WITHDRAWALS_PER_RUN): Promise<readonly Leaving[]> {
  const { results } = await db.prepare(TAKE).bind(now, limit).all<{ account_id: string }>();
  return results.map((row) => {
    const leaving = Object.freeze({ id: row.account_id }) as Leaving;
    TAKEN.add(leaving);
    return leaving;
  });
}

/** 共有のデータの、その人の行を消す（1つの取引）。入れ物を消したあとに、呼ぶ。もう消えていれば、何もしない。`takeDue` が作った値でなければ、投げる。 */
export async function eraseAccount(db: SharedDb, leaving: Leaving): Promise<void> {
  if (!isLeaving(leaving)) throw new Error('the withdrawal was not taken');
  await db.batch([db.prepare(ERASE_INVITATION).bind(leaving.id), ...erasingRecordsOf(db, leaving.id), db.prepare(ERASE_ACCOUNT).bind(leaving.id)]);
}
