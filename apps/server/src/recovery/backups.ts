// 週ごとの写し（DK-0084。SEC-DEC-0014 の4）への道。共有のデータ（D1）の全部を、週に1回、別の場所に写して、数回分を残す。
// 事業者の巻き戻し（7日）より前に戻すとき・データベースそのものを失ったときの、控え。
//
// - 置き場所は、1つだけの Durable Object（backup-store.ts）。共有のデータを前の時点に戻しても・別のデータベースにつなぎ替えても、残る。
// - 取る・消すのは、入れ物の側：時刻で動く処理（scheduled.ts）は、1時間ごとに、声をかけるだけ（`visitBackups`）。入れ物が、
//   前の写しから1週間たっていれば、自分で、共有のデータを読む。取れなかった回の分は、次の1時間後の回が、取り直す。
//   入れると決めた表（shared/db.ts の `SHARED_TABLES`）が無ければ、その回は、取らない。
// - 残すのは、取った時刻から数えて `BACKUP_KEEP_MS`。回数では、消さない（中身の減った共有のデータの写しが、前の写しを、押し出さない）。
//   取れない週が続けば、古いものから無くなる（それより長く残しても、記録〔cuts.ts〕が覆わず、切ったものを、当て直せない）。
// - 使えるのは、取ってから `BACKUP_USABLE_MS` まで。消すのが遅れても、それより古いものは、使えない、と答える。
// - サイトを止めているあいだ（`HALT` の `all`・`site`・読めない値）は、取らない（戻している途中の姿を、写しにしない）。
//   `BACKUP_KEEP_MS` では消さず、使えなくなったものだけを消す（どれに戻すかを、選んでいるあいだに、減らさない）。
//   ほかの切り替え（`later`・機能の名前）では、休まない。
// - 中身（行）を返す道は、無い。管理者に見せるのは、時刻・表の版・表ごとの行の数・そろっているか・使えるか（`listBackups`）。
import { haltOf } from '../halt.ts';
import type { Admin } from '../login/admin.ts';
import { CUT_KEEP_MS } from './cuts.ts';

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
/** 時刻で動く処理が、入れ物の答えを待つ長さの上限（ミリ秒）。入れ物の側の上限より、長くする。 */
export const BACKUP_VISIT_WAIT_MS = 90_000;

/** 写し1つの、様子（中身は、入らない）。 */
export type Backup = {
  /** 取り始めた時刻（ミリ秒）。これより前に終わった操作は、どれも、この写しに入っている。 */
  readonly takenAt: number;
  /** 取ったときの、表の版。 */
  readonly version: number;
  /** 表ごとの、行の数。 */
  readonly tables: readonly { readonly name: string; readonly rows: number }[];
  /** 中身を読んで、取ったときのまま（表の版・表の名前も）と、確かめられたか。 */
  readonly whole: boolean;
  /** そろっていて、`BACKUP_USABLE_MS` より新しいか。見るのは、この2つだけ（戻す先の選び方は、DK-0084）。 */
  readonly usable: boolean;
};

/** 管理者に見せる一覧。`late`：使える写しが無いか、いちばん新しいものが `BACKUP_LATE_MS` より古い。 */
export type BackupList = { readonly backups: readonly Backup[]; readonly late: boolean };

/** 写しの入れ物のうち、呼ぶ部分（backup-store.ts の `BackupStore`。型は、cuts.ts と同じに、自分で書いた形）。 */
export type BackupStoreStub = {
  visit(now: number, paused: boolean): Promise<void>;
  list(now: number): Promise<readonly Backup[]>;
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
export async function visitBackups(env: (BackupBindings & { readonly HALT?: unknown }) | undefined, now: number): Promise<void> {
  const halt = haltOf(env);
  await within(storeOf(env).visit(now, halt.all || halt.site), BACKUP_VISIT_WAIT_MS);
}

/** 写しの一覧（新しい順）。どれも、中身を読んで、そろっているかを確かめてから、答える。 */
export async function listBackups(env: BackupBindings | undefined, _by: Admin, now: number): Promise<BackupList> {
  const backups = await storeOf(env).list(now);
  const newest = backups.find((backup) => backup.usable);
  return { backups, late: newest === undefined || now - newest.takenAt > BACKUP_LATE_MS };
}
