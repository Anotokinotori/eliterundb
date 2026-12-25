// 切ったもの・消したものの記録（DK-0083。SEC-DEC-0014 の5）への道。共有のデータ（D1）を、前の時点に戻したあとに、
// 切った・消した向きへ、当て直すための控え（当て直す所は、reapply.ts）。
//
// - 置き場所は、1つだけの Durable Object（cut-log.ts）。共有のデータを前の時点に戻しても、一緒には戻らない。
// - 入れるのは、種類・番号・時刻（止めの期限と、退会の消す時刻も）だけ。番号は、アカウントの番号・止めた相手の Discord の番号・
//   公開する記録の番号・走者の番号の、どれか（種類で決まる。`Cut`。走者の結び付け〔`runner-link`〕だけは、2つ）。ボタンで止めた物（`site-stop`）だけは、番号でなく、その名前。
//   1つの相手の、1つの事がら（`CutTopic`）に、1行。新しい時刻のものが、前の行を書き換える（cut-log.ts）。
// - 書く順（記録と、共有のデータと、利用者ごとの入れ物は、1つの取引にならない）：
//   - 切る・消す操作：記録が、先。途中で落ちると、記録だけが残る（当て直すと、切る・消す向きになる）。相手が、操作した人のものかは、
//     記録より前に見る（ほかの人のものを切る記録を、残さない）。
//   - 戻す操作（通す・外す・取り消す）：記録が、後。途中で落ちると、前の記録が残る（同じ向き）。
//   - ボタンで止める操作（admin/site.ts）と、走者を結び付ける・外す操作（records/src-link.ts。DK-0164）だけは、記録が、後：共有のデータに
//     書けなかった（効かなかった）操作を、記録に残さない。
// - 書けないとき：
//   - 入室の取り消し・利用の停止・退会の予約・公開した記録を引っ込める操作・ボタンで止める操作と、戻す操作は、記録を待つのを `NOTE_WAIT_MS` でやめて、進める
//     （`noteCut`・`dropCut`。落ちたことは、決まった語で、記録に出す）。足りない分は、時刻で動く処理が、共有のデータから入れ直す
//     （`refillCuts`）。
//   - 退会・取り下げの期限が来て消すとき・管理者が記録を消すとき・Discord の番号を外すときと、写しを消す予約は、記録が書けるまで、進めない（`mustNote`。待つ長さに、上限は無い。時刻で動く処理が呼ぶ
//     `refillCuts`・`sweepCuts` にも、無い：止まるのは、その回だけで、どの回も、ほかの段のあとに呼ぶ。scheduled.ts）。
// - 同じ入れ物が、共有のデータの印（`Seen`。前の時点に戻ったことに気づくための値と、これまでの復元）も、覚える（DK-0090。pulse.ts）。
// - 同じ入れ物が、利用者1人分の入れ物を、前の時点に戻した分（`CopyRestore`。DK-0094）も、覚える。利用者ごとの入れ物は、起きるたびに、
//   自分の分を聞いて、戻ったかを知る（user/user-store.ts）。名前は、入れ物の番号の文字（アカウントの番号ではない）。
// - 出来事を足すとき（AI との接続など）：`CUT_KINDS`・`TOPIC_OF` に足し（ほかの種類で書き換わらないものは、
//   `LAST_KINDS` にも）、当て直し方を、reapply.ts の `STEPS` に書く（足りないと、型の確かめで止まる）。前からある名前は、変えない。
//   知らない種類の記録があると、当て直しは、何も変えずに落ちる：足した版を載せて、その種類を1つでも書いたあとは、前の版では、当て直せない。
import { rowsOf } from '../admin/log.ts';
import { reportFailure } from '../refuse.ts';
import type { SharedDb } from '../shared/db.ts';

/**
 * 記録の種類。
 * - `revoke`：入室の許可を取り消した。`suspend`：利用を止めた（`until` は、期限。無ければ、null）。
 * - `withdraw`：退会の予約を置いた（`until` は、消す時刻）。`stay`：その予約を取り消した。`erase`：期限が来て、消し始めた。
 * - `copy-erase`：サーバーの写しを消す予約を置いた。
 * - `record-drop`：公開した記録を、本人が取り下げた。`record-return`：本人が、戻した。`record-erase`：記録を、消し始めた。
 * - `record-hide`：管理者が、記録を隠した。`record-narrow`：本人が、記録の出す範囲を狭めた。`record-fix`：承認した直しか、管理者の直しで、
 *   記録の中身が変わった。
 * - `runner-erase`：退会で、走者（公開する名前と番号）を、消し始めた。`runner-name`：管理者が、走者の名前を直した。
 * - `number-detach`：管理者が、アカウントから、Discord の番号を外した（番号は、入れない。止めた番号は、同じ時刻の `suspend` にある）。
 * - `site-stop`：管理者が、ボタンで、サイトか機能を止めた（admin/site.ts。DK-0159）。戻したら、消す。
 * - `runner-link`：管理者が、speedrun.com の走者を、アカウントに結び付けた（`other` は、そのアカウント）。`runner-part`：外した（records/src-link.ts。DK-0164）。
 */
export const CUT_KINDS = ['revoke', 'suspend', 'withdraw', 'stay', 'erase', 'copy-erase', 'record-drop', 'record-return', 'record-erase', 'record-hide', 'record-narrow', 'record-fix', 'runner-link', 'runner-part', 'runner-erase', 'runner-name', 'number-detach', 'site-stop'] as const;
export type CutKind = (typeof CUT_KINDS)[number];

/** 事がら。1つの相手に、事がらごとに1行。 */
export type CutTopic = 'admission' | 'suspension' | 'withdrawal' | 'copy' | 'record-life' | 'record-shown' | 'record-narrow' | 'record-content' | 'runner-link' | 'runner' | 'runner-name' | 'number' | 'site';

/** 種類が、どの事がらか。 */
export const TOPIC_OF: Readonly<Record<CutKind, CutTopic>> = {
  revoke: 'admission',
  suspend: 'suspension',
  withdraw: 'withdrawal',
  stay: 'withdrawal',
  erase: 'withdrawal',
  'copy-erase': 'copy',
  'record-drop': 'record-life',
  'record-return': 'record-life',
  'record-erase': 'record-life',
  'record-hide': 'record-shown',
  'record-narrow': 'record-narrow',
  'record-fix': 'record-content',
  'runner-link': 'runner-link',
  'runner-part': 'runner-link',
  'runner-erase': 'runner',
  'runner-name': 'runner-name',
  'number-detach': 'number',
  'site-stop': 'site',
};

/** 事がらの、最後の種類：入ったら、ほかの種類では、書き換わらない（消したものの番号は、もう使われない）。 */
export const LAST_KINDS = ['erase', 'record-erase', 'runner-erase'] as const satisfies readonly CutKind[];

/** 記録、1つ。 */
export type Cut = {
  readonly kind: CutKind;
  /** 相手。`suspend` は、Discord の番号。`record-…` は、公開する記録の番号。`runner-…` は、走者の番号。`site-stop` は、止めた物の名前。ほかは、アカウントの番号。 */
  readonly id: string;
  /** その操作の時刻（ミリ秒）。 */
  readonly at: number;
  /** 止めの期限か、退会の消す時刻（ミリ秒）。ほかの種類と、期限の無い止めは、null。 */
  readonly until: number | null;
  /** `runner-link` の、結び付けた先のアカウントの番号。ほかの種類では、無い。 */
  readonly other?: string;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 記録を残す長さ（操作の時刻から数える。DK-0083）。戻せる、いちばん古い時点より、長くする：戻す先が、その操作より後なら、
 * 戻したデータが、もう、その操作のあとの姿なので、記録は要らない。
 */
export const CUT_KEEP_MS = 42 * DAY_MS;

/** 止める操作が、記録を待つ長さの上限（ミリ秒）。過ぎたら、記録を待たずに、進める。 */
export const NOTE_WAIT_MS = 3000;

/** 復元の口が、記録の入れ物の答えを待つ長さの上限（ミリ秒）。過ぎたら、共有のデータを変えずに、落ちる。 */
export const ASK_WAIT_MS = 30_000;

/** 共有のデータの印（pulse.ts）。`to`・`restoredAt` は、最後に前の時点に戻したときの、戻した先と、戻した時刻（無ければ、null）。 */
export type Pulse = { readonly at: number; readonly to: number | null; readonly restoredAt: number | null };
/** 前の時点に戻した、1回分：戻した先・戻した時刻・そのあとに、サイトを開けたか（見たのは、時刻で動く処理か、写しを取る口）。 */
export type Restore = { readonly to: number; readonly at: number; readonly opened: boolean };
/**
 * 入れ物が覚えている、印のいちばん新しい値（まだ無ければ、null）と、そのうち、サイトを開けているのを見た、いちばん新しいもの（`openAt`。
 * まだ無ければ、null）と、復元の並び（新しい順。あとの復元の期間が、すっかり覆うものは、除く）。
 */
export type Seen = { readonly at: number | null; readonly openAt: number | null; readonly restores: readonly Restore[] };

/**
 * 戻したことの結果。`landed`：戻って、直し終えた。`broken`：戻った先の写しが、使えない（同期を、再開させない）。`stayed`：戻らなかった
 * （行は、残る。あとから戻っていれば、ほかの2つに変わる）。
 */
export type CopyOutcome = 'landed' | 'broken' | 'stayed';
/**
 * 利用者1人分の入れ物を、前の時点に戻した、1回分（DK-0094）。`at`：戻した時刻（1つの入れ物の中で、必ず大きくなる）。`to`：戻した先。
 * `erasedAt`：戻す前の入れ物が、最後に、写しを消した時刻（無ければ、null）。`undo`：戻す前へ戻る印（事業者の印。残せなければ、null）。
 * `outcome`：結果（まだなら、null）。`openedAt`：そのあとに、同期の止めを外した時刻（まだなら、null）。
 */
export type CopyRestore = { readonly at: number; readonly to: number; readonly erasedAt: number | null; readonly undo: string | null; readonly outcome: CopyOutcome | null; readonly openedAt: number | null };

/** 記録の入れ物のうち、呼ぶ部分（cut-log.ts の `CutLog`。型は、user/stores.ts と同じに、自分で書いた形）。 */
export type CutLogStub = {
  note(cuts: readonly Cut[]): Promise<void>;
  drop(topic: CutTopic, id: string, upTo: number): Promise<void>;
  list(): Promise<readonly Cut[]>;
  sweep(before: number, now: number): Promise<void>;
  seen(): Promise<Seen>;
  saw(pulse: Pulse, open: boolean): Promise<void>;
  copyRestores(store: string): Promise<readonly CopyRestore[]>;
  startCopyRestore(store: string, restore: Pick<CopyRestore, 'at' | 'to' | 'erasedAt'>): Promise<void>;
  undoOfCopyRestore(store: string, at: number, undo: string): Promise<void>;
  endCopyRestore(store: string, at: number, outcome: CopyOutcome): Promise<void>;
  openCopyRestores(store: string, now: number): Promise<void>;
};

export type CutBindings = {
  /** 切ったもの・消したものの記録（wrangler.jsonc の durable_objects）。 */
  CUTS?: { idFromName(name: string): unknown; get(id: never): CutLogStub };
};

/** 記録の入れ物の名前。1つだけ。変えると、前の記録を、読まなくなる。 */
export const CUT_LOG_NAME = 'cuts';

/** 記録の入れ物に、聞く。落ちたら、入れ物を引き直して、1回だけ、やり直す（どの口も、2回呼んで、同じ）。 */
async function ask<T>(env: CutBindings | undefined, run: (log: CutLogStub) => Promise<T>): Promise<T> {
  const cuts = env?.CUTS;
  if (cuts === undefined) throw new Error('cut log is not bound');
  const once = () => run(cuts.get(cuts.idFromName(CUT_LOG_NAME) as never));
  try {
    return await once();
  } catch {
    return once();
  }
}

/** 終わるのを、`NOTE_WAIT_MS` まで待つ。落ちても・間に合わなくても、投げずに、決まった語で、記録に出す。 */
async function forgiving(work: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('cut log timed out')), NOTE_WAIT_MS);
  });
  try {
    await Promise.race([work, late]);
  } catch (error) {
    reportFailure(error, 'cut log failed');
  } finally {
    clearTimeout(timer);
  }
}

/** 記録に入れる。書けなければ、投げる（消す前に呼ぶ。書けるまで、消さない）。 */
export async function mustNote(env: CutBindings | undefined, cuts: readonly Cut[]): Promise<void> {
  if (cuts.length > 0) await ask(env, (log) => log.note(cuts));
}

/** 記録に入れる（いくつでも、1回の呼び出しで）。書けなくても、投げない（止める操作を、記録のために、止めない）。 */
export async function noteCuts(env: CutBindings | undefined, cuts: readonly Cut[]): Promise<void> {
  await forgiving(mustNote(env, cuts));
}
/** 記録に、1つ入れる。書けなくても、投げない。 */
export const noteCut = (env: CutBindings | undefined, cut: Cut): Promise<void> => noteCuts(env, [cut]);

/** その相手の、その事がらの記録を消す。消すのは、`upTo` までのもの（それより新しい操作の記録は、残す）。消せなくても、投げない。 */
export async function dropCut(env: CutBindings | undefined, topic: CutTopic, id: string, upTo: number): Promise<void> {
  await forgiving(ask(env, (log) => log.drop(topic, id, upTo)));
}

/** 記録の、全部。読めなければ、投げる。 */
export async function listCuts(env: CutBindings | undefined): Promise<readonly Cut[]> {
  return ask(env, (log) => log.list());
}

/** 残す長さの過ぎた記録と、期限の過ぎた止めの記録を、消す（時刻で動く処理が呼ぶ）。 */
export async function sweepCuts(env: CutBindings | undefined, now: number): Promise<void> {
  await ask(env, (log) => log.sweep(now - CUT_KEEP_MS, now));
}

/** 入れ物が覚えている、共有のデータの印と、復元の並び（pulse.ts）。読めなければ、投げる。 */
export async function seenOf(env: CutBindings | undefined): Promise<Seen> {
  return ask(env, (log) => log.seen());
}

/** 共有のデータの印を、入れ物に覚えさせる（pulse.ts）。書けなければ、投げる。 */
export async function saw(env: CutBindings | undefined, pulse: Pulse, open: boolean): Promise<void> {
  await ask(env, (log) => log.saw(pulse, open));
}

/** その入れ物を、前の時点に戻した分（新しい順）。読めなければ、投げる。 */
export async function copyRestoresOf(env: CutBindings | undefined, store: string): Promise<readonly CopyRestore[]> {
  return ask(env, (log) => log.copyRestores(store));
}

/** 戻し始めたことを、書く（同じ `at` なら、何も変えない）。書けなければ、投げる（書けていることもある）。 */
export async function startCopyRestore(env: CutBindings | undefined, store: string, restore: Pick<CopyRestore, 'at' | 'to' | 'erasedAt'>): Promise<void> {
  await ask(env, (log) => log.startCopyRestore(store, restore));
}

/** 戻す前へ戻る印を、書き足す。書けなければ、投げる。 */
export async function undoOfCopyRestore(env: CutBindings | undefined, store: string, at: number, undo: string): Promise<void> {
  await ask(env, (log) => log.undoOfCopyRestore(store, at, undo));
}

/** 結果を書く。書けなければ、投げる。 */
export async function endCopyRestore(env: CutBindings | undefined, store: string, at: number, outcome: CopyOutcome): Promise<void> {
  await ask(env, (log) => log.endCopyRestore(store, at, outcome));
}

/** 同期の止めを外すことを、書く（その前の復元は、戻らなかった分を除いて、どれも、外したあとになる）。書けなければ、投げる（書けるまで、外さない）。 */
export async function openCopyRestores(env: CutBindings | undefined, store: string, now: number): Promise<void> {
  await ask(env, (log) => log.openCopyRestores(store, now));
}

// 共有のデータに残っている、切った跡（`?1` より新しいもの）。
// 入室の取り消しは、入室の欄からは時刻が分からないので、操作の履歴で、通すより後に、取り消した人。
const REVOKED = `SELECT 'revoke' AS kind, r.account_id AS id, MAX(r.at) AS at, NULL AS until FROM admin_log AS r WHERE r.action = 'revoke' AND r.at > ?1 AND NOT EXISTS (SELECT 1 FROM admin_log AS g WHERE g.action = 'grant' AND g.account_id = r.account_id AND g.id > r.id) GROUP BY r.account_id`;
const SUSPENDED = `SELECT 'suspend' AS kind, discord_id AS id, suspended_at AS at, ends_at AS until FROM suspensions WHERE suspended_at > ?1 AND (ends_at IS NULL OR ends_at > ?2)`;
const WITHDRAWN = `SELECT 'withdraw' AS kind, account_id AS id, requested_at AS at, due_at AS until FROM withdrawals WHERE requested_at > ?1`;
// 公開する記録の、取り下げ・戻した・隠した・狭めた跡と、走者の名前を直した跡（行に、時刻がある。引くのは、その行だけの索引）。消した跡と、
// 記録を直した跡は、残らない。
const DROPPED = `SELECT 'record-drop' AS kind, id, dropped_at AS at, NULL AS until FROM records WHERE due_at IS NOT NULL AND dropped_at > ?1`;
const RETURNED = `SELECT 'record-return' AS kind, id, returned_at AS at, NULL AS until FROM records WHERE returned_at > ?1 AND dropped_at IS NULL`;
const HIDDEN = `SELECT 'record-hide' AS kind, id, hidden_at AS at, NULL AS until FROM records WHERE hidden_at > ?1`;
const NARROWED = `SELECT 'record-narrow' AS kind, id, narrowed_at AS at, NULL AS until FROM records WHERE narrowed_at > ?1`;
const RENAMED = `SELECT 'runner-name' AS kind, id, renamed_at AS at, NULL AS until FROM runners WHERE renamed_at > ?1`;
// Discord の番号を外したか、付けた跡。付けた時刻でも、同じに効く：それより前の時点に戻したら、外す（付け直すのは、管理者）。
const RENUMBERED = `SELECT 'number-detach' AS kind, id, renumbered_at AS at, NULL AS until FROM accounts WHERE renumbered_at > ?1`;
// 走者を結び付けたか、外した跡（行にあるのは、最後のものだけ）。
const LINKED = `SELECT CASE WHEN linked_to IS NULL THEN 'runner-part' ELSE 'runner-link' END AS kind, id, linked_at AS at, NULL AS until, linked_to AS other FROM runners WHERE linked_at > ?1`;
const STOPPED = `SELECT 'site-stop' AS kind, name AS id, stopped_at AS at, NULL AS until FROM site_stops WHERE stopped_at > ?1`;

/**
 * 共有のデータに跡があって、記録に無い（書けなかった）分を、入れ直す（時刻で動く処理が呼ぶ）。足すだけ：共有のデータに
 * 無いことを理由に、記録を消したり、弱めたりしない（共有のデータが、前の時点に戻されたあとかもしれない）。
 */
export async function refillCuts(env: CutBindings | undefined, db: SharedDb, now: number): Promise<void> {
  const since = now - CUT_KEEP_MS;
  const found = await db.batch([db.prepare(REVOKED).bind(since), db.prepare(SUSPENDED).bind(since, now), ...[WITHDRAWN, DROPPED, RETURNED, HIDDEN, NARROWED, RENAMED, LINKED, RENUMBERED, STOPPED].map((sql) => db.prepare(sql).bind(since))]);
  await mustNote(env, found.flatMap((rows) => rowsOf<Cut>(rows)));
}
