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
//   - Discord の番号を外した（`number-detach`。DK-0155）：行の、番号を替えた時刻（`renumbered_at`）が、記録より前か、無いときだけ、外す
//     （その番号の控えも、消す）。新しい番号は、付けない（付け直すのは、管理者）。
//   - ボタンで止めた物（`site-stop`。DK-0159）：行が無ければ、入れる。あれば、止めた時刻を、新しいほうに。戻したことは、記録に無いので、止めて
//     あった時点へ戻すと、また止まっている。
// - 消し始めた人（`erase`）は、ここでは消さず、消し始めた印の付いた予約を置く（本人は、もう取り消せず、入口が、中の道を断る）。Discord の番号は、
//   ここで外す（同じ番号で来た人は、はじめての人になる）。消すのは、サイトを開けたあとの、時刻で動く処理（scheduled.ts）：入れ物と、共有のデータの行を、いつもの順で消す。
// - まだ消し始めていない予約は、どれも、消す時刻を、今から `WITHDRAW_WAIT_MS` あとより前にしない（開けた直後に消えて、取り消せない、に
//   ならないように。account/withdrawal.ts の `postponeWithdrawals` と同じ文）。
// - 戻した先より後に出来たアカウントは、戻すと、いなくなる（利用者ごとの入れ物だけが残り、だれのものか、分からなくなる）。戻す前の写しに
//   いる人（compare.ts の `peopleOf`）を、同じ番号で、足し直す：入室の許可は、付けない。入室していた人・申請していた人には、
//   申請を1つ置く（管理者が、もう1度、通す）。足し直すのは、いちばん先：その人たちにも、上の記録が、当たる（DK-0092）。
// - 席（記録を置くために管理者が作った、本人が、まだログインしていない行。DK-0153）は、席のまま足し直す。写しで、もうログインした人が、戻した先で
//   席のままなら、席でなくする。入室を取り消した・退会の予約を置いた・番号を外したことの記録（`revoke`・`withdraw`・`stay`・`number-detach`）がある人も、同じ（写しが無くても）。どちらも無ければ、席のまま：本人は、
//   もう1度、はじめてのログインから。
// - 公開する記録（DK-0134）：種類ごとの当て直し方と、足し直すもの（走者の名前・申請・公開に使ったルートの番号）は、records.ts。
//   戻っているときは、戻した先にある申請を、いつも、全部消す（戻す前の写しが無ければ、空のまま）。戻っていなければ、申請には、触らない。
// - 戻す前の写しの中身は、Worker を通さない（申請の中身が入り、大きい）。写しを使う当て直しは、写しの入れ物の中で、行う
//   （backup-store.ts の `reapplyFrom`）。
// - 共有のデータの印（pulse.ts）を、同じ取引で、今にする。巻き戻していれば、戻した先と、戻した時刻も書く。次のときは、何も変えずに、断る：
//   - 印が無い（`lost`）：中身を失っている。当て直すと、空のまま、済んだことになる（先に、写しから戻す）。
//   - 前の復元で捨てた期間の時点へ、戻っている（`discarded`）。
//   - 戻っているのに、戻す前の写しが無い（`no-copy`）：足し直せない。`anyway` なら、足し直さずに、進む（申請は、空になる）。
//   戻っていなければ（もう1度呼んだときなど）、足し直さずに、記録だけを当てる。
// - ログインの行は、全員分、消す（当て直した管理者も。前の時点に戻ると、終えたはずのログインが、戻っている）。
// - 写しを消す予約（`copy-erase`）は、当てない：利用者ごとの入れ物は、共有のデータと一緒には、戻らない。ここで当てると、消したあとに
//   つなぎ直した人の、新しい写しを、消してしまう。使うのは、入れ物のほうを、前の時点に戻すとき（DK-0083 の申し送り）。
import { POSTPONE, WITHDRAW_WAIT_MS } from '../account/withdrawal.ts';
import { logSql, rowsOf } from '../admin/log.ts';
import { type HaltBindings, haltSecretOf } from '../halt.ts';
import { leftNumber, movedNumber } from '../login/accounts.ts';
import type { Admin } from '../login/admin.ts';
import { POSTPONE_DROPPED } from '../records/erase.ts';
import { DROP_WAIT_MS } from '../records/published.ts';
import { reportFailure } from '../refuse.ts';
import { shared, type SharedBindings, type SharedDb, type SharedStatement } from '../shared/db.ts';
import { type BackupBindings, newestBackup, reapplyShared, type ReapplyOrder, within } from './backups.ts';
import type { Person } from './compare.ts';
import { ASK_WAIT_MS, type Cut, CUT_KINDS, type CutBindings, type CutKind, listCuts, NOTE_WAIT_MS, type Pulse, saw, seenOf } from './cuts.ts';
import { beatWith, isDiscarded, readPulse, RESTORED, standingOf, stillAt } from './pulse.ts';
import { RECORD_STEPS, type RecordsBefore, returningRequests, returningRunners } from './records.ts';

// どの文も、`?1` は、記録の並び（JSON）。
const REVOKE = `UPDATE accounts SET admitted_at = NULL WHERE id IN (SELECT a.id FROM json_each(?1) AS j JOIN accounts AS a ON a.id = j.value ->> 'id' WHERE a.admitted_at <= j.value ->> 'at') RETURNING id`;
const SUSPEND = `INSERT INTO suspensions (discord_id, suspended_at, ends_at) SELECT j.value ->> 'id', j.value ->> 'at', j.value ->> 'until' FROM json_each(?1) AS j WHERE j.value ->> 'until' IS NULL OR j.value ->> 'until' > ?2 ON CONFLICT (discord_id) DO UPDATE SET suspended_at = excluded.suspended_at, ends_at = excluded.ends_at WHERE excluded.suspended_at > suspensions.suspended_at RETURNING discord_id`;
const WITHDRAW = `INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) SELECT a.id, j.value ->> 'at', COALESCE(j.value ->> 'until', j.value ->> 'at'), NULL FROM json_each(?1) AS j JOIN accounts AS a ON a.id = j.value ->> 'id' WHERE TRUE ON CONFLICT (account_id) DO NOTHING RETURNING account_id`;
const STAY = `DELETE FROM withdrawals WHERE erasing_at IS NULL AND account_id IN (SELECT w.account_id FROM json_each(?1) AS j JOIN withdrawals AS w ON w.account_id = j.value ->> 'id' WHERE w.requested_at <= j.value ->> 'at') RETURNING account_id`;
const ERASE = `INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) SELECT a.id, j.value ->> 'at', j.value ->> 'at', ?2 FROM json_each(?1) AS j JOIN accounts AS a ON a.id = j.value ->> 'id' WHERE TRUE ON CONFLICT (account_id) DO UPDATE SET due_at = MIN(withdrawals.due_at, excluded.due_at), erasing_at = excluded.erasing_at WHERE withdrawals.erasing_at IS NULL RETURNING account_id`;
const STOP = `INSERT INTO site_stops (name, stopped_at) SELECT j.value ->> 'id', j.value ->> 'at' FROM json_each(?1) AS j WHERE TRUE ON CONFLICT (name) DO UPDATE SET stopped_at = excluded.stopped_at WHERE excluded.stopped_at > site_stops.stopped_at RETURNING name`;
const SIGN_OUT_ALL = `DELETE FROM sessions`;
const LOGS = { apply: logSql('recovery-apply', `NULL, NULL, NULL`), restore: logSql('recovery-restore', `NULL, NULL, NULL`) } as const;
// 足し直す（`?1` は、人の並び）。もういる人（番号か、Discord の番号が同じ）は、変えない。申請は、入室の欄も、申請も無い人にだけ、置く。
const RETURN_ACCOUNTS = `INSERT INTO accounts (id, discord_id, created_at, admitted_at, reserved_at, renumbered_at) SELECT j.value ->> 'id', j.value ->> 'discordId', j.value ->> 'createdAt', NULL, j.value ->> 'reservedAt', j.value ->> 'renumberedAt' FROM json_each(?1) AS j WHERE TRUE ON CONFLICT DO NOTHING RETURNING id`;
const RETURN_APPLICATIONS = `INSERT INTO applications (account_id, discord_name, applied_at) SELECT a.id, j.value ->> 'name', j.value ->> 'appliedAt' FROM json_each(?1) AS j JOIN accounts AS a ON a.id = j.value ->> 'id' WHERE j.value ->> 'name' IS NOT NULL AND a.admitted_at IS NULL ON CONFLICT (account_id) DO NOTHING`;
// 席（login/accounts.ts の `seatOnly`）を、戻す前の姿にそろえる。`SETTLE` の `?1` は、もうログインしたことのある人の番号の並び。
const SETTLE = `UPDATE accounts SET reserved_at = NULL WHERE reserved_at IS NOT NULL AND id IN (SELECT value FROM json_each(?1))`;
/** 1つの文で送る、番号の数の上限（1つの値の大きさの上限に、余裕をもって収まる数）。 */
const SETTLE_AT_ONCE = 10_000;
// Discord の番号を外す文。足し直す前にも、あとにも、この順で送る：前に送るのは、あとから、同じ番号で作った行を、足し直せるように。あとに
// 送るのは、足し直した人にも、当たるように。どちらも、先に、その番号の控えを消す（外したとき・消したときと同じ。戻す前の写しに、控えが
// あれば、違いの一覧に出る）。
// - `RENUMBER`：管理者が、番号を外した記録（`?1`）のあるアカウント。
// - `LEAVE`：消し始めた記録（`?1`）のあるアカウント。同じ番号で来た人が、消える行に入らないように。
const takenOff = (account: string): string => `${account}.id = j.value ->> 'id' AND COALESCE(${account}.renumbered_at, 0) < j.value ->> 'at'`;
const OFF_INVITATIONS = `DELETE FROM invitations WHERE discord_id IN (SELECT a.discord_id FROM json_each(?1) AS j JOIN accounts AS a ON ${takenOff('a')})`;
const RENUMBER = `UPDATE accounts SET discord_id = ${movedNumber('accounts.id')}, renumbered_at = j.value ->> 'at' FROM json_each(?1) AS j WHERE ${takenOff('accounts')} RETURNING id`;
const LEFT_ONES = `FROM json_each(?1) AS j JOIN accounts AS a ON a.id = j.value ->> 'id'`;
const LEFT_INVITATIONS = `DELETE FROM invitations WHERE discord_id IN (SELECT a.discord_id ${LEFT_ONES})`;
const LEAVE = `UPDATE accounts SET discord_id = ${leftNumber('id')} WHERE id IN (SELECT a.id ${LEFT_ONES})`;

/** 種類ごとの、当て直し方。null は、ここでは当てない種類（`number-detach` は、`RENUMBER` で、先に当てる）。 */
const STEPS: Readonly<Record<CutKind, ((db: SharedDb, cuts: string, now: number) => SharedStatement) | null>> = {
  revoke: (db, cuts) => db.prepare(REVOKE).bind(cuts),
  suspend: (db, cuts, now) => db.prepare(SUSPEND).bind(cuts, now),
  withdraw: (db, cuts) => db.prepare(WITHDRAW).bind(cuts),
  stay: (db, cuts) => db.prepare(STAY).bind(cuts),
  erase: (db, cuts, now) => db.prepare(ERASE).bind(cuts, now),
  'copy-erase': null,
  'number-detach': null,
  'site-stop': (db, cuts) => db.prepare(STOP).bind(cuts),
  ...RECORD_STEPS,
};

/** 戻す前の姿から、足し直すもの：人と、公開する記録の側。`settled` は、もう席でないアカウントの番号。 */
export type Before = { readonly people: readonly Person[]; readonly settled: readonly string[]; readonly records: RecordsBefore };

/**
 * 当て直した結果。`changed` は、種類ごとの、変わった行の数（もう、そのとおりだった分は、数えない）。`returned` は、足し直した人の数・
 * `requests` は、入れ直した申請の数（どちらも、足し直す所を、通らなかったときは、null）。
 */
export type Applied = { readonly records: number; readonly changed: Readonly<Record<CutKind, number>>; readonly returned: number | null; readonly requests: number | null };

/**
 * 当て直す文の、全部（1つの取引で送る）と、その答えの読み方。`back` は、前の時点に戻ったときだけ渡す（`before` は、足し直すもの。戻す前の
 * 写しが無ければ、null）。この版の知らない種類の記録があれば、投げる。
 */
export function reapplySteps(
  db: SharedDb,
  { cuts, back, by, how }: { readonly cuts: readonly Cut[]; readonly back: { readonly before: Before | null } | null; readonly by: string; readonly how: keyof typeof LOGS },
  now: number,
): { readonly statements: readonly SharedStatement[]; readonly read: (results: readonly unknown[]) => Applied } {
  if (cuts.some((cut) => !Object.hasOwn(STEPS, cut.kind))) throw new Error('unknown cut');
  const of = (kind: CutKind): string => JSON.stringify(cuts.filter((cut: Cut) => cut.kind === kind));
  type Step = { readonly as: CutKind | 'people' | 'requests' | null; readonly statement: SharedStatement };
  const plain = (statements: readonly SharedStatement[], as: Step['as'] = null): readonly Step[] => statements.map((statement) => ({ as, statement }));
  const before = back?.before ?? null;
  const steps: Step[] = [];
  const settled = before?.settled ?? [];
  for (let from = 0; from < settled.length; from += SETTLE_AT_ONCE) steps.push(...plain([db.prepare(SETTLE).bind(JSON.stringify(settled.slice(from, from + SETTLE_AT_ONCE)))]));
  const leaving = () => [
    ...plain([db.prepare(OFF_INVITATIONS).bind(of('number-detach'))]),
    ...plain([db.prepare(RENUMBER).bind(of('number-detach'))], 'number-detach'),
    ...plain([LEFT_INVITATIONS, LEAVE].map((sql) => db.prepare(sql).bind(of('erase')))),
  ];
  steps.push(...leaving());
  if (before !== null) {
    // 入室を取り消した記録のある人には、入室していたことだけを訳に、申請を置かない。
    const revoked = new Set(cuts.filter((cut) => cut.kind === 'revoke').map((cut) => cut.id));
    const people = JSON.stringify(before.people.map((one) => (one.admitted && revoked.has(one.id) ? { ...one, name: null } : one)));
    steps.push(...plain([db.prepare(RETURN_ACCOUNTS).bind(people)], 'people'), ...leaving(), ...plain([db.prepare(RETURN_APPLICATIONS).bind(people), ...returningRunners(db, before.records)]));
  }
  // 入室の許可も、退会の予約も、番号を外すのも、ログインした人にしか無い。取り消したあとも、席には戻さない（席に戻すと、入口の鍵で、また入室が付くことがある）。
  const came: readonly CutKind[] = ['revoke', 'withdraw', 'stay', 'number-detach'];
  steps.push(...plain([db.prepare(SETTLE).bind(JSON.stringify(cuts.filter((cut) => came.includes(cut.kind)).map((cut) => cut.id)))]));
  for (const kind of CUT_KINDS) steps.push(...plain([STEPS[kind]?.(db, of(kind), now)].filter((statement) => statement !== undefined), kind));
  steps.push(...plain([db.prepare(POSTPONE).bind(now + WITHDRAW_WAIT_MS), db.prepare(POSTPONE_DROPPED).bind(now + DROP_WAIT_MS)]));
  if (back !== null) {
    const { first, asked, rest } = returningRequests(db, before?.records ?? null, now);
    steps.push(...plain(first), ...plain(asked, 'requests'), ...plain(rest));
  }
  steps.push(...plain([db.prepare(SIGN_OUT_ALL), db.prepare(LOGS[how]).bind(now, by)]));
  return {
    statements: steps.map(({ statement }) => statement),
    read: (results) => {
      const count = (as: Step['as']): number => steps.reduce((sum, step, i) => (step.as === as ? sum + rowsOf(results[i]).length : sum), 0);
      const changed = Object.fromEntries(CUT_KINDS.map((kind) => [kind, count(kind)])) as Record<CutKind, number>;
      return { records: cuts.length, changed, returned: before === null ? null : count('people'), requests: before === null ? null : count('requests') };
    },
  };
}

/** 前の時点に戻っている共有のデータに、当て直す（1つの取引）。`before` は、戻す前の写しから足し直すもの（写しが無ければ、null）。 */
export async function reapplyOnto(db: SharedDb, { cuts, by, at, pulseAt }: ReapplyOrder, before: Before | null, now: number): Promise<Applied> {
  const { statements, read } = reapplySteps(db, { cuts, back: { before }, by, how: 'apply' }, now);
  const [, ...results] = await db.batch([stillAt(db, pulseAt), ...statements, db.prepare(RESTORED).bind(at, pulseAt)]);
  return read(results);
}

/** 当て直さなかった訳（上の説明）。 */
export type ApplyRefused = { readonly refused: 'lost' | 'discarded' | 'no-copy' };

/**
 * 記録を、全部、当て直す。サイトを止めていなければ、何も変えずに、null。断るとき（`ApplyRefused`）も、何も変えない。記録が読めない・
 * 共有のデータに書けないときは、何も変えずに、投げる。表の版が古い時点に戻していれば、先に、足りない直しを当てる（`shared.check`）。
 */
export async function reapplyCuts(env: (SharedBindings & CutBindings & BackupBindings & HaltBindings) | undefined, by: Admin, anyway: boolean, now: number): Promise<Applied | ApplyRefused | null> {
  if (!haltSecretOf(env).site) return null;
  await shared.check(env);
  const db = await shared.open(env);
  const [seen, cuts] = await within(Promise.all([seenOf(env), listCuts(env)]), ASK_WAIT_MS);
  const pulse = await readPulse(db);
  const standing = standingOf(seen, pulse);
  if (standing === 'lost') return { refused: 'lost' };
  if (standing === 'level' || pulse === null || seen.at === null) {
    const { statements, read } = reapplySteps(db, { cuts, back: null, by: by.account, how: 'apply' }, now);
    return read(await db.batch([...statements, beatWith(db, now, seen.at)]));
  }
  if (isDiscarded(seen.restores, pulse.at)) return { refused: 'discarded' };
  // 戻した時刻は、覚えている印より、必ずあとにする（写しと印の、前後を、取り違えない）。
  const at = Math.max(now, seen.at + 1);
  // 写しの入れ物が読めないときも、写しが無いのと同じに、断る（`anyway` で、足し直さずに進める）。
  const from = await newestBackup(env, { after: pulse.at, until: at, restores: seen.restores }).catch(() => null);
  if (from === null && !anyway) return { refused: 'no-copy' };
  const order: ReapplyOrder = { cuts, by: by.account, at, pulseAt: pulse.at, openAt: seen.openAt };
  const applied = from === null ? await reapplyOnto(db, order, null, now) : await reapplyShared(env, from, order, now);
  // 入れ物が書いた先が、ここから見える共有のデータと、同じか（restore.ts の `restoreBackup` と同じ）。
  if ((await readPulse(db))?.restoredAt !== at) throw new Error('another database was restored');
  await noteRestored(env, { at, to: pulse.at, restoredAt: at });
  return applied;
}

/** 戻したことを、入れ物にも覚えさせる。書けなくても、投げない（1時間ごとに進める印が、同じことを、伝え直す）。 */
export async function noteRestored(env: CutBindings | undefined, pulse: Pulse): Promise<void> {
  await within(saw(env, pulse, false), NOTE_WAIT_MS).catch((error: unknown) => reportFailure(error, 'cut log failed'));
}
