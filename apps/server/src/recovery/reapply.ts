// 共有のデータ（D1）を、前の時点に戻したあとに、切ったもの・消したものの記録（cuts.ts）を、当て直す（DK-0083。SEC-DEC-0014 の5）。
// 道は、api.ts の `POST /admin/recovery/apply`。
//
// - 当て直すのは、サイトを止めているあいだだけ（`HALT` に `site`。halt.ts）。止めていなければ、何も変えない。
// - 変えるのは、共有のデータだけで、1つの取引。落ちたら、何も変わらない。もう1度呼べば、はじめから、やり直す。何回当てても、同じ
//   （予約の消す時刻だけは、当てるたびに、今から数え直す）。
// - 共有のデータと、時刻を比べるのは、比べる相手の行が、あるときだけ。
//   - 入室の取り消し（`revoke`）・退会の取り消し（`stay`）：入室の欄・予約の時刻が、記録と同じか、前のときだけ、当てる。
//   - 止め（`suspend`）：行があれば、記録のほうが新しいときだけ、書き換える。行が無ければ、比べずに、入れる（期限の過ぎた止めは、入れない）。
//   - 退会の予約（`withdraw`）：行があれば、変えない。行が無ければ、比べずに、入れる。
//   比べずに入れるので、戻した先が、外した・取り消したあとの時点でも、その記録が残っていれば、止め・予約が、また入る。
// - 消し始めた人（`erase`）は、ここでは消さず、消し始めた印の付いた予約を置く（本人は、もう取り消せず、入口が、中の道を断る）。
//   消すのは、サイトを開けたあとの、時刻で動く処理（scheduled.ts）：入れ物と、共有のデータの行を、いつもの順で消す。
// - まだ消し始めていない予約は、どれも、消す時刻を、今から `WITHDRAW_WAIT_MS` あとより前にしない（開けた直後に消えて、取り消せない、に
//   ならないように。account/withdrawal.ts の `postponeWithdrawals` と同じ文）。
// - ログインの行は、全員分、消す（当て直した管理者も。前の時点に戻ると、終えたはずのログインが、戻っている）。
// - 写しを消す予約（`copy-erase`）は、当てない：利用者ごとの入れ物は、共有のデータと一緒には、戻らない。ここで当てると、消したあとに
//   つなぎ直した人の、新しい写しを、消してしまう。使うのは、入れ物のほうを、前の時点に戻すとき（DK-0083 の申し送り）。
import { POSTPONE, WITHDRAW_WAIT_MS } from '../account/withdrawal.ts';
import { logSql, rowsOf } from '../admin/log.ts';
import { type HaltBindings, haltOf } from '../halt.ts';
import type { Admin } from '../login/admin.ts';
import { shared, type SharedBindings, type SharedDb, type SharedStatement } from '../shared/db.ts';
import { type Cut, CUT_KINDS, type CutBindings, type CutKind, listCuts } from './cuts.ts';

// どの文も、`?1` は、記録の並び（JSON）。
const REVOKE = `UPDATE accounts SET admitted_at = NULL WHERE id IN (SELECT a.id FROM json_each(?1) AS j JOIN accounts AS a ON a.id = j.value ->> 'id' WHERE a.admitted_at <= j.value ->> 'at') RETURNING id`;
const SUSPEND = `INSERT INTO suspensions (discord_id, suspended_at, ends_at) SELECT j.value ->> 'id', j.value ->> 'at', j.value ->> 'until' FROM json_each(?1) AS j WHERE j.value ->> 'until' IS NULL OR j.value ->> 'until' > ?2 ON CONFLICT (discord_id) DO UPDATE SET suspended_at = excluded.suspended_at, ends_at = excluded.ends_at WHERE excluded.suspended_at > suspensions.suspended_at RETURNING discord_id`;
const WITHDRAW = `INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) SELECT a.id, j.value ->> 'at', COALESCE(j.value ->> 'until', j.value ->> 'at'), NULL FROM json_each(?1) AS j JOIN accounts AS a ON a.id = j.value ->> 'id' WHERE TRUE ON CONFLICT (account_id) DO NOTHING RETURNING account_id`;
const STAY = `DELETE FROM withdrawals WHERE erasing_at IS NULL AND account_id IN (SELECT w.account_id FROM json_each(?1) AS j JOIN withdrawals AS w ON w.account_id = j.value ->> 'id' WHERE w.requested_at <= j.value ->> 'at') RETURNING account_id`;
const ERASE = `INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) SELECT a.id, j.value ->> 'at', j.value ->> 'at', ?2 FROM json_each(?1) AS j JOIN accounts AS a ON a.id = j.value ->> 'id' WHERE TRUE ON CONFLICT (account_id) DO UPDATE SET due_at = MIN(withdrawals.due_at, excluded.due_at), erasing_at = excluded.erasing_at WHERE withdrawals.erasing_at IS NULL RETURNING account_id`;
const SIGN_OUT_ALL = `DELETE FROM sessions`;
const APPLY_LOG = logSql('recovery-apply', `NULL, NULL, NULL`);

/** 種類ごとの、当て直し方。null は、ここでは当てない種類。 */
const STEPS: Readonly<Record<CutKind, ((db: SharedDb, cuts: string, now: number) => SharedStatement) | null>> = {
  revoke: (db, cuts) => db.prepare(REVOKE).bind(cuts),
  suspend: (db, cuts, now) => db.prepare(SUSPEND).bind(cuts, now),
  withdraw: (db, cuts) => db.prepare(WITHDRAW).bind(cuts),
  stay: (db, cuts) => db.prepare(STAY).bind(cuts),
  erase: (db, cuts, now) => db.prepare(ERASE).bind(cuts, now),
  'copy-erase': null,
};

/** 当て直した結果。`changed` は、種類ごとの、変わった行の数（もう、そのとおりだった分は、数えない）。 */
export type Applied = { readonly records: number; readonly changed: Readonly<Record<CutKind, number>> };

/**
 * 記録を、全部、当て直す。サイトを止めていなければ、何も変えずに、null。記録が読めない・この版の知らない種類がある・共有のデータに
 * 書けないときは、何も変えずに、投げる。表の版が古い写しから戻していれば、先に、足りない直しを当てる（`shared.check`）。
 */
export async function reapplyCuts(env: (SharedBindings & CutBindings & HaltBindings) | undefined, by: Admin, now: number): Promise<Applied | null> {
  if (!haltOf(env).site) return null;
  await shared.check(env);
  const db = await shared.open(env);
  const cuts = await listCuts(env);
  if (cuts.some((cut) => !Object.hasOwn(STEPS, cut.kind))) throw new Error('unknown cut');
  const of = (kind: CutKind): string => JSON.stringify(cuts.filter((cut: Cut) => cut.kind === kind));
  const steps = CUT_KINDS.flatMap((kind) => {
    const step = STEPS[kind];
    return step === null ? [] : [{ kind, statement: step(db, of(kind), now) }];
  });
  const results = await db.batch([
    ...steps.map(({ statement }) => statement),
    db.prepare(POSTPONE).bind(now + WITHDRAW_WAIT_MS),
    db.prepare(SIGN_OUT_ALL),
    db.prepare(APPLY_LOG).bind(now, by.account),
  ]);
  const changed = Object.fromEntries(CUT_KINDS.map((kind) => [kind, 0])) as Record<CutKind, number>;
  for (const [i, { kind }] of steps.entries()) changed[kind] = rowsOf(results[i]).length;
  return { records: cuts.length, changed };
}
