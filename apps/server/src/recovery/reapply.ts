// 共有のデータ（D1）を、前の時点に戻したあとに、切ったもの・消したものの記録（cuts.ts）を、当て直す（DK-0083。SEC-DEC-0014 の5）。
// 道は、api.ts の `POST /admin/recovery/apply`（巻き戻したあと）。写しから戻す所（rebuild.ts）は、同じ文を、戻すのと同じ取引で送る。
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
// - 戻した先より後に出来たアカウントは、戻すと、いなくなる（利用者ごとの入れ物だけが残り、だれのものか、分からなくなる）。戻す前の写しに
//   いる人（compare.ts の `peopleOf`）を、同じ番号で、足し直す：入室の許可は、付けない。入室していた人・申請していた人には、
//   申請を1つ置く（管理者が、もう1度、通す）。足し直すのは、いちばん先：その人たちにも、上の記録が、当たる（DK-0088）。
// - 共有のデータの印（pulse.ts）を、同じ取引で、今にする。巻き戻していれば、戻した先と、戻した時刻も書く。次のときは、何も変えずに、断る：
//   - 印が無い（`lost`）：中身を失っている。当て直すと、空のまま、済んだことになる（先に、写しから戻す）。
//   - 前の復元で捨てた期間の時点へ、戻っている（`discarded`）。
//   - 戻っているのに、戻す前の写しが無い（`no-copy`）：足し直せない。`anyway` なら、足し直さずに、進む。
//   戻っていなければ（もう1度呼んだときなど）、足し直さずに、記録だけを当てる。
// - ログインの行は、全員分、消す（当て直した管理者も。前の時点に戻ると、終えたはずのログインが、戻っている）。
// - 写しを消す予約（`copy-erase`）は、当てない：利用者ごとの入れ物は、共有のデータと一緒には、戻らない。ここで当てると、消したあとに
//   つなぎ直した人の、新しい写しを、消してしまう。使うのは、入れ物のほうを、前の時点に戻すとき（DK-0083 の申し送り）。
import { POSTPONE, WITHDRAW_WAIT_MS } from '../account/withdrawal.ts';
import { logSql, rowsOf } from '../admin/log.ts';
import { type HaltBindings, haltOf } from '../halt.ts';
import type { Admin } from '../login/admin.ts';
import { reportFailure } from '../refuse.ts';
import { shared, type SharedBindings, type SharedDb, type SharedStatement } from '../shared/db.ts';
import { type BackupBindings, peopleAfter, within } from './backups.ts';
import type { Person } from './compare.ts';
import { ASK_WAIT_MS, type Cut, CUT_KINDS, type CutBindings, type CutKind, listCuts, NOTE_WAIT_MS, type Pulse, saw, seenOf } from './cuts.ts';
import { beatWith, isDiscarded, readPulse, RESTORED, standingOf, stillAt } from './pulse.ts';

// どの文も、`?1` は、記録の並び（JSON）。
const REVOKE = `UPDATE accounts SET admitted_at = NULL WHERE id IN (SELECT a.id FROM json_each(?1) AS j JOIN accounts AS a ON a.id = j.value ->> 'id' WHERE a.admitted_at <= j.value ->> 'at') RETURNING id`;
const SUSPEND = `INSERT INTO suspensions (discord_id, suspended_at, ends_at) SELECT j.value ->> 'id', j.value ->> 'at', j.value ->> 'until' FROM json_each(?1) AS j WHERE j.value ->> 'until' IS NULL OR j.value ->> 'until' > ?2 ON CONFLICT (discord_id) DO UPDATE SET suspended_at = excluded.suspended_at, ends_at = excluded.ends_at WHERE excluded.suspended_at > suspensions.suspended_at RETURNING discord_id`;
const WITHDRAW = `INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) SELECT a.id, j.value ->> 'at', COALESCE(j.value ->> 'until', j.value ->> 'at'), NULL FROM json_each(?1) AS j JOIN accounts AS a ON a.id = j.value ->> 'id' WHERE TRUE ON CONFLICT (account_id) DO NOTHING RETURNING account_id`;
const STAY = `DELETE FROM withdrawals WHERE erasing_at IS NULL AND account_id IN (SELECT w.account_id FROM json_each(?1) AS j JOIN withdrawals AS w ON w.account_id = j.value ->> 'id' WHERE w.requested_at <= j.value ->> 'at') RETURNING account_id`;
const ERASE = `INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) SELECT a.id, j.value ->> 'at', j.value ->> 'at', ?2 FROM json_each(?1) AS j JOIN accounts AS a ON a.id = j.value ->> 'id' WHERE TRUE ON CONFLICT (account_id) DO UPDATE SET due_at = MIN(withdrawals.due_at, excluded.due_at), erasing_at = excluded.erasing_at WHERE withdrawals.erasing_at IS NULL RETURNING account_id`;
const SIGN_OUT_ALL = `DELETE FROM sessions`;
const LOGS = { apply: logSql('recovery-apply', `NULL, NULL, NULL`), restore: logSql('recovery-restore', `NULL, NULL, NULL`) } as const;
// 足し直す（`?1` は、人の並び）。もういる人（番号か、Discord の番号が同じ）は、変えない。申請は、入室の欄も、申請も無い人にだけ、置く。
const RETURN_ACCOUNTS = `INSERT INTO accounts (id, discord_id, created_at, admitted_at) SELECT j.value ->> 'id', j.value ->> 'discordId', j.value ->> 'createdAt', NULL FROM json_each(?1) AS j WHERE TRUE ON CONFLICT DO NOTHING RETURNING id`;
const RETURN_APPLICATIONS = `INSERT INTO applications (account_id, discord_name, applied_at) SELECT a.id, j.value ->> 'name', j.value ->> 'appliedAt' FROM json_each(?1) AS j JOIN accounts AS a ON a.id = j.value ->> 'id' WHERE j.value ->> 'name' IS NOT NULL AND a.admitted_at IS NULL ON CONFLICT (account_id) DO NOTHING`;

/** 種類ごとの、当て直し方。null は、ここでは当てない種類。 */
const STEPS: Readonly<Record<CutKind, ((db: SharedDb, cuts: string, now: number) => SharedStatement) | null>> = {
  revoke: (db, cuts) => db.prepare(REVOKE).bind(cuts),
  suspend: (db, cuts, now) => db.prepare(SUSPEND).bind(cuts, now),
  withdraw: (db, cuts) => db.prepare(WITHDRAW).bind(cuts),
  stay: (db, cuts) => db.prepare(STAY).bind(cuts),
  erase: (db, cuts, now) => db.prepare(ERASE).bind(cuts, now),
  'copy-erase': null,
};

/**
 * 当て直した結果。`changed` は、種類ごとの、変わった行の数（もう、そのとおりだった分は、数えない）。`returned` は、足し直した人の数
 * （足し直す所を、通らなかったときは、null）。
 */
export type Applied = { readonly records: number; readonly changed: Readonly<Record<CutKind, number>>; readonly returned: number | null };

/**
 * 当て直す文の、全部（1つの取引で送る）と、その答えの読み方。`people` は、足し直す人（null なら、足し直さない）。この版の知らない種類の
 * 記録があれば、投げる。
 */
export function reapplySteps(
  db: SharedDb,
  { cuts, people, by, how }: { readonly cuts: readonly Cut[]; readonly people: readonly Person[] | null; readonly by: string; readonly how: keyof typeof LOGS },
  now: number,
): { readonly statements: readonly SharedStatement[]; readonly read: (results: readonly unknown[]) => Applied } {
  if (cuts.some((cut) => !Object.hasOwn(STEPS, cut.kind))) throw new Error('unknown cut');
  const of = (kind: CutKind): string => JSON.stringify(cuts.filter((cut: Cut) => cut.kind === kind));
  const steps = CUT_KINDS.flatMap((kind) => {
    const step = STEPS[kind];
    return step === null ? [] : [{ kind, statement: step(db, of(kind), now) }];
  });
  // 入室を取り消した記録のある人には、入室していたことだけを訳に、申請を置かない。
  const revoked = new Set(cuts.filter((cut) => cut.kind === 'revoke').map((cut) => cut.id));
  const returning = JSON.stringify((people ?? []).map((one) => (one.admitted && revoked.has(one.id) ? { ...one, name: null } : one)));
  const first = [db.prepare(RETURN_ACCOUNTS).bind(returning), db.prepare(RETURN_APPLICATIONS).bind(returning)];
  return {
    statements: [...first, ...steps.map(({ statement }) => statement), db.prepare(POSTPONE).bind(now + WITHDRAW_WAIT_MS), db.prepare(SIGN_OUT_ALL), db.prepare(LOGS[how]).bind(now, by)],
    read: (results) => {
      const changed = Object.fromEntries(CUT_KINDS.map((kind) => [kind, 0])) as Record<CutKind, number>;
      for (const [i, { kind }] of steps.entries()) changed[kind] = rowsOf(results[first.length + i]).length;
      return { records: cuts.length, changed, returned: people === null ? null : rowsOf(results[0]).length };
    },
  };
}

/** 当て直さなかった訳（上の説明）。 */
export type ApplyRefused = { readonly refused: 'lost' | 'discarded' | 'no-copy' };

/**
 * 記録を、全部、当て直す。サイトを止めていなければ、何も変えずに、null。断るとき（`ApplyRefused`）も、何も変えない。記録が読めない・
 * 共有のデータに書けないときは、何も変えずに、投げる。表の版が古い時点に戻していれば、先に、足りない直しを当てる（`shared.check`）。
 */
export async function reapplyCuts(env: (SharedBindings & CutBindings & BackupBindings & HaltBindings) | undefined, by: Admin, anyway: boolean, now: number): Promise<Applied | ApplyRefused | null> {
  if (!haltOf(env).site) return null;
  await shared.check(env);
  const db = await shared.open(env);
  const [seen, cuts] = await within(Promise.all([seenOf(env), listCuts(env)]), ASK_WAIT_MS);
  const pulse = await readPulse(db);
  const standing = standingOf(seen, pulse);
  if (standing === 'lost') return { refused: 'lost' };
  if (standing === 'level' || pulse === null || seen.at === null) {
    const { statements, read } = reapplySteps(db, { cuts, people: null, by: by.account, how: 'apply' }, now);
    return read(await db.batch([...statements, beatWith(db, now, seen.at)]));
  }
  if (isDiscarded(seen.restores, pulse.at)) return { refused: 'discarded' };
  // 戻した時刻は、覚えている印より、必ずあとにする（写しと印の、前後を、取り違えない）。
  const at = Math.max(now, seen.at + 1);
  // 写しの入れ物が読めないときも、写しが無いのと同じに、断る（`anyway` で、足し直さずに進める）。
  const people = await peopleAfter(env, { after: pulse.at, until: at, restores: seen.restores }).catch(() => null);
  if (people === null && !anyway) return { refused: 'no-copy' };
  const { statements, read } = reapplySteps(db, { cuts, people, by: by.account, how: 'apply' }, now);
  const [, ...results] = await db.batch([stillAt(db, pulse.at), ...statements, db.prepare(RESTORED).bind(at, pulse.at)]);
  const applied = read(results);
  await noteRestored(env, { at, to: pulse.at, restoredAt: at });
  return applied;
}

/** 戻したことを、入れ物にも覚えさせる。書けなくても、投げない（1時間ごとに進める印が、同じことを、伝え直す）。 */
export async function noteRestored(env: CutBindings | undefined, pulse: Pulse): Promise<void> {
  await within(saw(env, pulse, false), NOTE_WAIT_MS).catch((error: unknown) => reportFailure(error, 'cut log failed'));
}
