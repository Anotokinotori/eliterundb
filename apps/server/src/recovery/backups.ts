// 週ごとの写し（DK-0084。SEC-DEC-0014 の4）への道。共有のデータ（D1）の全部を、週に1回、別の場所に写して、数回分を残す。
// 事業者の巻き戻し（7日）より前に戻すとき・データベースそのものを失ったときの、控え。
//
// - 置き場所は、1つだけの Durable Object（backup-store.ts）。共有のデータを前の時点に戻しても・別のデータベースにつなぎ替えても、残る。
// - 取る・消すのは、入れ物の側：時刻で動く処理（scheduled.ts）は、1時間ごとに、声をかけるだけ（`visitBackups`）。入れ物が、
//   前の写しから1週間たっていれば、自分で、共有のデータを読む。取れなかった回の分は、次の1時間後の回が、取り直す。
//   入れると決めた表（shared/db.ts の `SHARED_TABLES`）が無い・列が、版の形と違う・共有のデータが、前の時点に戻って、まだ当て直して
//   いない（pulse.ts）ときは、その回は、取らない。
// - 管理者は、手で、今すぐ取れる（`takeBackup`。復元の支度と、開けたあとに使う。restore.ts）。週の数え方には、入れない。
//   置けるのは、`BACKUPS_BY_HAND` 個まで。残す長さは、週ごとのものと、同じ。
// - 残すのは、取った時刻から数えて `BACKUP_KEEP_MS`。回数では、消さない（中身の減った共有のデータの写しが、前の写しを、押し出さない）。
//   取れない週が続けば、古いものから無くなる（それより長く残しても、記録〔cuts.ts〕が覆わず、切ったものを、当て直せない）。
// - 使えるのは、取ってから `BACKUP_USABLE_MS` まで。消すのが遅れても、それより古いものは、使えない、と答える。
// - サイトを止めているあいだ（halt.ts の `siteHalting`）は、取らない（戻している途中の姿を、写しにしない）。
//   `BACKUP_KEEP_MS` では消さず、使えなくなったものだけを消す（どれに戻すかを、選んでいるあいだに、減らさない）。
//   ほかの切り替え（`later`・機能の名前）では、休まない。止めているかが、分からない回は、声をかけない（取りも、消しもしない）。
// - 写しの中身（行）を、そのまま返す道は、無い。管理者に見せるのは、時刻・表の版・表ごとの行の数・そろっているか・使えるか（`listBackups`）と、
//   今の共有のデータとの違いの、相手の番号（`compareShared`。DK-0092）。
import { type Reading, siteHalting } from '../halt.ts';
import type { Admin } from '../login/admin.ts';
import type { Differences } from './compare.ts';
import { type Cut, CUT_KEEP_MS, type Restore } from './cuts.ts';
import type { Applied } from './reapply.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/** 写しを取る間隔。 */
export const BACKUP_EVERY_MS = 7 * DAY_MS;
/** 写しを残す長さ（取った時刻から数える）。 */
export const BACKUP_KEEP_MS = 35 * DAY_MS;
/** 写しを、戻す先に使ってよい長さ。切ったもの・消したものの記録（`CUT_KEEP_MS`）が、取ったあとの全部を覆うあいだより、1日短くする。 */
export const BACKUP_USABLE_MS = CUT_KEEP_MS - DAY_MS;
/** いちばん新しい、使える写しが、これより古ければ、遅れている（取れていない）と見せる。 */
export const BACKUP_LATE_MS = BACKUP_EVERY_MS + DAY_MS;

/** 入れ物が、共有のデータを読むのを待つ長さの上限（ミリ秒）。過ぎたら、その回は、取らない。 */
export const BACKUP_READ_WAIT_MS = 60_000;
/** 入れ物の答えを待つ長さの上限（ミリ秒）。入れ物の側の上限より、長くする。 */
export const BACKUP_VISIT_WAIT_MS = 90_000;
/** 手で取った写しを、置ける数。 */
export const BACKUPS_BY_HAND = 10;

/** 写し1つの、様子（中身は、入らない）。 */
export type Backup = {
  /** 取り始めた時刻（ミリ秒）。これより前に終わった操作は、どれも、この写しに入っている。 */
  readonly takenAt: number;
  /** 取ったときの、表の版。 */
  readonly version: number;
  /** 手で取ったものか（週ごとのものは、false）。 */
  readonly byHand: boolean;
  /** 表ごとの、行の数（読めないものは、空）。 */
  readonly tables: readonly { readonly name: string; readonly rows: number }[];
  /** 中身を読んで、取ったときのまま（表の版・表の名前も）と、確かめられたか。 */
  readonly whole: boolean;
  /** 戻す先に使えるか：そろっていて、`BACKUP_USABLE_MS` より新しく、形（表・列）が、その版の形と同じで、版が、このコードの知っているもの。 */
  readonly usable: boolean;
};

/** 手で取った結果。取らなかったら、その訳（いっぱい・共有のデータが戻っていて、まだ当て直していない・中身を失っている）。 */
export type Taken = { readonly takenAt: number } | { readonly refused: 'full' | 'back' | 'lost' };
/** 今の、表ごとの行の数と、戻す前の写し（`takenAt`）との違い（比べる写しが無ければ、null）。 */
export type Compared = { readonly tables: Backup['tables']; readonly differences: (Differences & { readonly takenAt: number }) | null };
/**
 * 記録を当て直すときに、入れ物に渡すもの。`at` は、戻した時刻として書く値。`pulseAt` は、始める前に読んだ、共有のデータの印（＝戻した先）。
 * `openAt` は、サイトを開けているのを見た、いちばん新しい時刻（見たことが無ければ、null）。
 */
export type ReapplyOrder = { readonly cuts: readonly Cut[]; readonly by: string; readonly at: number; readonly pulseAt: number; readonly openAt: number | null };
/** 写しから戻すときに、入れ物に渡すもの。`pulseAt` は、印が無ければ、null。 */
export type RestoreOrder = Omit<ReapplyOrder, 'pulseAt'> & { readonly restores: readonly Restore[]; readonly pulseAt: number | null };
/** 写しから戻した結果。`leftOut`：戻さなかった表。`peopleFrom`：足し直した人を選んだ写し（無ければ、null）。戻さなかったら、その訳。 */
export type Restored =
  | { readonly restored: { readonly takenAt: number; readonly at: number; readonly applied: Applied; readonly leftOut: readonly string[]; readonly peopleFrom: number | null } }
  | { readonly refused: 'gone' | 'unusable' };

/** 管理者に見せる一覧。`late`：使える写しが無いか、いちばん新しいものが `BACKUP_LATE_MS` より古い。 */
export type BackupList = { readonly backups: readonly Backup[]; readonly late: boolean };

/** 写しの入れ物のうち、呼ぶ部分（backup-store.ts の `BackupStore`。型は、cuts.ts と同じに、自分で書いた形）。 */
export type BackupStoreStub = {
  visit(now: number, paused: boolean): Promise<void>;
  list(now: number): Promise<readonly Backup[]>;
  take(now: number): Promise<Taken>;
  newest(after: number, until: number, restores: readonly Restore[]): Promise<number | null>;
  reapplyFrom(takenAt: number, order: ReapplyOrder, now: number): Promise<Applied>;
  compare(now: number, against: { readonly takenAt: number } | { readonly after: number; readonly until: number } | null): Promise<Compared>;
  restoreFrom(takenAt: number, order: RestoreOrder, now: number): Promise<Restored>;
};

export type BackupBindings = {
  /** 週ごとの写し（wrangler.jsonc の durable_objects）。 */
  BACKUPS?: { idFromName(name: string): unknown; get(id: never): BackupStoreStub };
};

/** 写しの入れ物の名前。1つだけ。変えると、前の写しを、読まなくなる。 */
export const BACKUP_STORE_NAME = 'weekly';

function storeOf(env: BackupBindings | undefined): BackupStoreStub {
  const backups = env?.BACKUPS;
  if (backups === undefined) throw new Error('backups are not bound');
  return backups.get(backups.idFromName(BACKUP_STORE_NAME) as never);
}

/** 決めた長さまで待つ。過ぎたら、投げる（待っていたものは、止まらない。その答えは、使わない）。 */
export async function within<T>(work: Promise<T>, limitMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('timed out')), limitMs);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** 入れ物に、声をかける（時刻で動く処理が、1時間ごとに呼ぶ）。取れなかった・消せなかった・答えが返らないときは、投げる。 */
export async function visitBackups(env: BackupBindings | undefined, stops: Reading, now: number): Promise<void> {
  const halting = siteHalting(stops);
  if (halting === 'unknown') return;
  await within(storeOf(env).visit(now, halting === 'halted'), BACKUP_VISIT_WAIT_MS);
}

/** 写しの一覧（新しい順）。どれも、中身を読んで、そろっているかを確かめてから、答える。 */
export async function listBackups(env: BackupBindings | undefined, _by: Admin, now: number): Promise<BackupList> {
  const backups = await within(storeOf(env).list(now), BACKUP_VISIT_WAIT_MS);
  const newest = backups.find((backup) => backup.usable);
  return { backups, late: newest === undefined || now - newest.takenAt > BACKUP_LATE_MS };
}

/** 手で、今すぐ、写しを取る。落ちた・答えが返らないときは、投げる。 */
export async function takeBackup(env: BackupBindings | undefined, _by: Admin, now: number): Promise<Taken> {
  return within(storeOf(env).take(now), BACKUP_VISIT_WAIT_MS);
}

/** `after` より後・`until` より前に取った、足し直すもとに使える、いちばん新しい写しの時刻。無ければ、null。 */
export async function newestBackup(env: BackupBindings | undefined, { after, until, restores }: { readonly after: number; readonly until: number; readonly restores: readonly Restore[] }): Promise<number | null> {
  return within(storeOf(env).newest(after, until, restores), BACKUP_VISIT_WAIT_MS);
}

/** 前の時点に戻っている共有のデータに、`takenAt` の写しから足し直して、記録を当て直す（呼ぶのは、reapply.ts だけ）。答えが返らないときは、投げる。 */
export async function reapplyShared(env: BackupBindings | undefined, takenAt: number, order: ReapplyOrder, now: number): Promise<Applied> {
  return within(storeOf(env).reapplyFrom(takenAt, order, now), BACKUP_VISIT_WAIT_MS);
}

/** 今の共有のデータと、戻す前の写しの違い。 */
export async function compareShared(env: BackupBindings | undefined, _by: Admin, against: { readonly takenAt: number } | { readonly after: number; readonly until: number } | null, now: number): Promise<Compared> {
  return within(storeOf(env).compare(now, against), BACKUP_VISIT_WAIT_MS);
}

/**
 * 写しから、共有のデータを戻す（呼ぶのは、restore.ts だけ。止めているか・捨てた期間でないかは、そこが見る）。答えが返らないときは、
 * 投げる（入れ物の中では、進んでいるかもしれない。終わったかは、共有のデータの印に残る）。
 */
export async function restoreShared(env: BackupBindings | undefined, takenAt: number, order: RestoreOrder, now: number): Promise<Restored> {
  return within(storeOf(env).restoreFrom(takenAt, order, now), BACKUP_VISIT_WAIT_MS);
}
