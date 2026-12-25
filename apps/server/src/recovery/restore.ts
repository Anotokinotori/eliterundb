// 共有のデータ（D1）を、前の時点に戻すときの、管理者の口（DK-0091・DK-0092。SEC-DEC-0014 の5）。道は、api.ts の `/admin/recovery/…`。
// 順（だれが・いつ・何を）は、決め事の手順の文書。ここは、1つずつの口と、順を違えたときの断り。
//
// - 見る（`lookAt`）：いつでも。今の様子の、全部。開ける前と、開けたあとに、これを見る。
// - 支度（`prepareRollback`）：巻き戻しの前。印を今にし（戻ったことに、必ず気づけるように。pulse.ts）、記録に書けなかった分を足し、今の姿を写す。
// - 当て直す（reapply.ts の `reapplyCuts`）：巻き戻しのあと。
// - 写しから戻す（`restoreBackup`）：支度・戻す・当て直しを、1回で行う。
// - 今すぐ写しを取る（`takeNow`）：いつでも。
// 支度・当て直す・写しから戻すのは、サイトを止めているあいだだけ（`HALT` に `site`）。止めていなければ、何も変えずに、null。
import { type HaltBindings, haltSecretOf, siteHalting } from '../halt.ts';
import type { Admin } from '../login/admin.ts';
import { reportFailure } from '../refuse.ts';
import { shared, type SharedBindings, type SharedDb } from '../shared/db.ts';
import { stopsOf } from '../stops.ts';
import { type Backup, BACKUP_USABLE_MS, type BackupBindings, type BackupList, type Compared, compareShared, listBackups, type Restored, restoreShared, type Taken, takeBackup, within } from './backups.ts';
import { ASK_WAIT_MS, type CutBindings, listCuts, refillCuts, type Restore, type Seen, seenOf } from './cuts.ts';
import { beat, isDiscarded, readPulse, type Standing, standingOf } from './pulse.ts';
import { noteRestored } from './reapply.ts';

type RestoreBindings = SharedBindings & CutBindings & BackupBindings & HaltBindings;

/** 今の様子。 */
export type Look = {
  /** `HALT` で、サイトを止めているか（`all`・`site`・読めない値）。ボタンの分は、入らない（下の3つの口は、`HALT` で止めているあいだだけ動く）。 */
  readonly halted: boolean;
  /** 共有のデータが、前の時点に戻っていて、まだ当て直していないか（`back`）・中身を失っているか（`lost`）・どちらでもないか（`level`）。 */
  readonly standing: Standing;
  /** 共有のデータの印（`back` のときは、戻った先の、およその時刻。1時間までの、前）。無ければ、null。 */
  readonly pulseAt: number | null;
  /** これまでの復元（新しい順。あとの復元が、その前まで戻していれば、開けたあとに、並びから消える）。 */
  readonly restores: readonly Restore[];
  /** 写しの一覧（新しい順）。`discarded`：前の復元で、捨てた期間のもの（戻す先に使えない）。 */
  readonly backups: readonly (Backup & { readonly discarded: boolean })[];
  readonly late: BackupList['late'];
} & Compared;

/** 比べる写しを、どこから選ぶか：戻っていれば、戻った先より後。戻したあとなら、最後の復元で、捨てた期間。どちらでもなければ、無い。 */
function rangeOf(standing: Standing, pulseAt: number | null, restores: readonly Restore[], now: number): { readonly after: number; readonly until: number } | null {
  if (standing === 'back' && pulseAt !== null) return { after: pulseAt, until: now + 1 };
  const [last] = restores;
  return standing === 'level' && last !== undefined ? { after: last.to, until: last.at } : null;
}

/** 今の様子を、読む。共有のデータの中身は、変えない（表の直しが、当たっていなければ、当てる）。`against` は、比べる写しの時刻（省けば、選ぶ）。 */
export async function lookAt(env: RestoreBindings | undefined, by: Admin, against: number | undefined, now: number): Promise<Look> {
  await shared.check(env);
  const [seen, pulse] = await Promise.all([within(seenOf(env), ASK_WAIT_MS), readPulse(await shared.open(env))]);
  const standing = standingOf(seen, pulse);
  const range = against === undefined ? rangeOf(standing, pulse?.at ?? null, seen.restores, now) : { takenAt: against };
  const [list, compared] = await Promise.all([listBackups(env, by, now), compareShared(env, by, range, now)]);
  const halt = haltSecretOf(env);
  return {
    halted: halt.all || halt.site,
    standing,
    pulseAt: pulse?.at ?? null,
    restores: seen.restores,
    backups: list.backups.map((backup) => ({ ...backup, discarded: isDiscarded(seen.restores, backup.takenAt) })),
    late: list.late,
    ...compared,
  };
}

/** 支度の結果。`noted`：記録に書けなかった分を、足せたか。`before`：今の姿を写した時刻（写せなければ、null）。 */
export type Prepared = { readonly noted: boolean; readonly before: number | null };
/** 支度をしなかった訳：もう戻っている（`back`）・中身を失っている（`lost`）・戻す先の時刻が、先か、古すぎる（`time`）・捨てた期間（`discarded`）。 */
export type PrepareRefused = { readonly refused: 'back' | 'lost' | 'time' | 'discarded' };

/** 記録に書けなかった分を足し、今の姿を写す。どちらも、落ちても、投げない（足りないことを、答える）。 */
async function readyFor(env: RestoreBindings | undefined, db: SharedDb, by: Admin, now: number): Promise<Prepared> {
  const noted = await within(refillCuts(env, db, now), ASK_WAIT_MS).then(
    () => true,
    (error: unknown) => {
      reportFailure(error, 'cut log failed');
      return false;
    },
  );
  const taken: Taken | null = await takeBackup(env, by, now).catch((error: unknown) => {
    reportFailure(error, 'backup failed');
    return null;
  });
  return { noted, before: taken !== null && 'takenAt' in taken ? taken.takenAt : null };
}

/** 巻き戻す前の、支度。`to` は、戻す先の時刻。 */
export async function prepareRollback(env: RestoreBindings | undefined, by: Admin, to: number, now: number): Promise<Prepared | PrepareRefused | null> {
  if (!haltSecretOf(env).site) return null;
  if (to >= now || to <= now - BACKUP_USABLE_MS) return { refused: 'time' };
  await shared.check(env);
  const db = await shared.open(env);
  const standing = await within(beat(env, db, now, false), ASK_WAIT_MS);
  if (standing !== 'level') return { refused: standing };
  if (isDiscarded((await within(seenOf(env), ASK_WAIT_MS)).restores, to)) return { refused: 'discarded' };
  return readyFor(env, db, by, now);
}

/**
 * 写しから戻さなかった訳：写しが無い（`gone`）・使えない（`unusable`）・前の復元で捨てた期間のもの（`discarded`）・支度が、そろわない
 * （`unready`。`anyway` なら、進む）。
 */
export type RestoreRefused = { readonly refused: 'gone' | 'unusable' | 'discarded' | 'unready' };
export type RestoredShared = Extract<Restored, { restored: unknown }>['restored'] & { readonly prepared: Prepared | null };

/**
 * `takenAt` に取った写しから、共有のデータを戻す。支度・戻す・当て直しの全部。断るときと、落ちたときは、共有のデータは、変わらない
 * （答えが返らないときだけは、分からない。`lookAt` の、復元の並びで見る）。もう1度呼んでよい。
 * 共有のデータが、もう戻っている・中身を失っているときは、支度をしない（今の姿は、戻す前の姿でない）。
 */
export async function restoreBackup(env: RestoreBindings | undefined, by: Admin, { takenAt, anyway }: { readonly takenAt: number; readonly anyway: boolean }, now: number): Promise<RestoredShared | RestoreRefused | null> {
  if (!haltSecretOf(env).site) return null;
  await shared.check(env);
  const db = await shared.open(env);
  const standing = await within(beat(env, db, now, false), ASK_WAIT_MS);
  const seen: Seen = await within(seenOf(env), ASK_WAIT_MS);
  if (isDiscarded(seen.restores, takenAt)) return { refused: 'discarded' };
  const prepared = standing === 'level' ? await readyFor(env, db, by, now) : null;
  if (prepared !== null && (!prepared.noted || prepared.before === null) && !anyway) return { refused: 'unready' };
  const [cuts, pulse] = [await within(listCuts(env), ASK_WAIT_MS), await readPulse(db)];
  // 戻した時刻は、覚えている印・共有のデータの印（支度のあいだに、時刻で動く処理が進めることがある）・支度の写しより、必ずあとにする。
  const at = Math.max(now, seen.at ?? 0, pulse?.at ?? 0) + 1;
  const done = await restoreShared(env, takenAt, { cuts, restores: seen.restores, openAt: seen.openAt, by: by.account, at, pulseAt: pulse?.at ?? null }, now);
  if ('refused' in done) return done;
  // 入れ物が書いた先が、ここから見える共有のデータと、同じか（縛りを付け替えたすぐあとは、入れ物だけが、前のものを見ていることがある）。
  if ((await readPulse(db))?.restoredAt !== at) throw new Error('another database was restored');
  await noteRestored(env, { at, to: takenAt, restoredAt: at });
  return { ...done.restored, prepared };
}

/**
 * 今すぐ、写しを取る。サイトを止めていなければ、前の復元を、開けたものとして覚える（その前の期間へは、もう戻さない）。ボタンで止めているときと、
 * 止めているかが分からないときは、覚えない。
 */
export async function takeNow(env: RestoreBindings | undefined, by: Admin, now: number): Promise<Taken> {
  await shared.check(env);
  const open = siteHalting(await stopsOf(env)) === 'running';
  await within(beat(env, await shared.open(env), now, open), ASK_WAIT_MS);
  // 前の時点に戻ったまま・中身を失っているときは、入れ物が、断る。
  return takeBackup(env, by, now);
}
