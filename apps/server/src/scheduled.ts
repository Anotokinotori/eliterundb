// 時刻で動く処理（wrangler.jsonc の triggers.crons。1時間ごと）。Worker の入口（index.ts の `scheduled`）が呼ぶ。
//
// - することは、8つ。0〜5 と 7 は、この順で行う。6 は、始めに声をかけ、ほかと並べて進み、答えは、終わりに見る。
//   0. 共有のデータの印を進め、前の時点に戻っていないかを見る（recovery/pulse.ts の `beat`。DK-0090）。待つ長さに、上限がある。
//   1. 期限の来た、退会の予約を片付ける（DK-0082）：消し始めたことを、切ったもの・消したものの記録に入れ（走者の番号も）、その人の入れ物を
//      消し、共有のデータの行を消す（順と、落ちたときは、account/withdrawal.ts）。記録に書けなければ、だれも消さずに、次の回に回す（返らなければ、
//      その回は、ここで止まる）。0 で、戻っていないと確かめられた回だけ、行う。
//   2. 期限の過ぎた、利用を止める行を消す（admin/measures.ts。退会した人の Discord の番号を、効いていない止めのために、残さない）。
//      断られてから 30 日を過ぎた、記録の申請も消す（records/requests.ts の `sweepDeclined`。DK-0126）。1日に1回、だれにもつながらない
//      記録と、アカウントも記録も無い走者も消す（records/erase.ts の `sweepUnlinked`。DK-0133）。
//   3. 保存期間の過ぎた、操作の履歴の、Discord の番号の欄を空にする（admin/log.ts の `forgetNumbers`。残す長さが
//      null のあいだは、何もしない）。そのあと、取り下げの期限が来た、公開する記録を消す（records/erase.ts の `eraseDropped`。DK-0133。
//      1 と同じに、記録に書けなければ、消さず、0 で確かめられた回だけ、行う。戻す道が止まっていれば、消さない）。
//   4. 切ったもの・消したものの記録に、書けなかった分を、共有のデータから入れ直す（recovery/cuts.ts の `refillCuts`。DK-0083）。足すだけ。
//   5. 残す長さの過ぎた記録を消す（同じ所の `sweepCuts`）。
//   記録の入れ物を呼ぶ段は、呼ばない段の後ろ：3 の終わり・4・5 で、入れ物が返らなくても、2 と、3 の前の半分は、済んでいる（7 は、次の回）。
//   6. 週ごとの写しの入れ物に、声をかける（recovery/backups.ts の `visitBackups`。DK-0084）。取る・消すのは、入れ物の側。
//   先に声をかけるので、0〜5 のどれかが返らなくても、写しは取れる。待つのは終わりで、長さに上限があるので、写しが
//   返らなくても、ほかは、済んでいる。
//   7. ゲームの表の取得元を見に行く入れ物に、声をかける（catalog/watch.ts の `visitCatalog`。DK-0101）。見に行く間隔・休む切り替えも、
//   そこ。待つ長さに、上限がある。取得元の側で落ちたことは、共有のデータに残すだけで、この回の失敗には、しない。
// - 0 で、共有のデータが、前の時点に戻っている（中身を失っている）と分かったとき：サイトを止めていれば、戻している途中（下の、止まって
//   いる回と、同じことをする）。止めていなければ、記録を当て直さずに、開けている：予約と、取り下げた記録の、消す時刻を、後ろへずらし、4 を
//   行って、失敗として投げる（当て直すまで、毎回。だれも消さず、行も消さない）。
// - 道の入口を通らないので、止める物（halt.ts。DK-0065・DK-0159）は、ここが、始める前に、1回だけ読む。本人が、退会の予約を取り消す道の、どれかが
//   止まっていれば、先に、予約の、消す時刻を、後ろへずらし（account/withdrawal.ts の `postponeWithdrawals`）、そのあと、0 と 4 だけを
//   行う（サイトを止めたまま切ったものも、記録に残す）。1・2・3・5・7 は、行わない。本人が、取り下げた記録を戻す道の、どれかが止まっていれば、
//   何よりも先に、取り下げた記録の、消す時刻を、後ろへずらす（それだけが止まっているなら、ほかの段は、いつもどおり）。
//   6 は、別の決まり（サイトが止まっていれば、取らない。recovery/backups.ts）で、いつも声をかける。
//   見に来なかったあいだに、止めて、解いた分は、知らない。始めたあとに入れた切り替えは、次の回から効く。
// - 止まっているかが分からない回（共有のデータの、ボタンの分が読めない。stops.ts）は、0 と 4 だけを行い（サイトを開けているとは、覚えない）、
//   失敗として投げる。だれも消さず、消す時刻も動かさず、6 も声をかけない。`HALT` だけで止まると分かる分は、上のとおり、ずらす。
// - 何回動いても、重なって動いても、同じ結果になる。動かなかった回の分は、次の回が片付ける（期限を過ぎているかだけを見る）。
// - 1つが落ちても、ほかは続ける。落ちたことは、種類の名前と、位置だけを、記録に出し（refuse.ts）、最後に、決まった文の例外を投げる
//   （Worker の入口が、載せた先の履歴に、失敗と記録される形で渡す。index.ts）。
// - 要求では、ないので、数えない（usage.ts）。
import { cancellingHalted, eraseAccount, postponeWithdrawals, takeDue } from './account/withdrawal.ts';
import { forgetNumbers } from './admin/log.ts';
import { sweepSuspensions } from './admin/measures.ts';
import { type CatalogBindings, visitCatalog } from './catalog/watch.ts';
import { siteHalting } from './halt.ts';
import { eraseDropped, postponeDropped, returningHalted, runnersOf, sweepUnlinked } from './records/erase.ts';
import { sweepDeclined } from './records/requests.ts';
import { type BackupBindings, visitBackups, within } from './recovery/backups.ts';
import { type CutBindings, mustNote, refillCuts, sweepCuts } from './recovery/cuts.ts';
import { beat, type Standing } from './recovery/pulse.ts';
import { reportFailure, sealed } from './refuse.ts';
import { shared } from './shared/db.ts';
import { type StopBindings, stopsOf } from './stops.ts';
import { type UserBindings, userStoreOfLeaving } from './user/stores.ts';

/** Worker に渡される値のうち、ここで使う分。 */
export type ScheduledBindings = StopBindings & UserBindings & CutBindings & BackupBindings & CatalogBindings;

/** 共有のデータの印を進めるのを、待つ長さの上限（ミリ秒）。過ぎたら、確かめられなかったものとして、だれも消さずに、残りを行う。 */
export const PULSE_WAIT_MS = 10_000;

/** 1日に1回の段を行う回の、時（協定世界時）。 */
export const DAILY_HOUR = 18;
const hourOf = (now: number): number => Math.floor(now / 3_600_000) % 24;

/** 1回分を、行う。`now` は、今の時刻（ミリ秒）。どれかが落ちたら、残りを終えてから、投げる。 */
export async function runScheduled(env: ScheduledBindings | undefined, now: number): Promise<void> {
  const failures: Error[] = [];
  const step = async (work: () => Promise<void>): Promise<void> => {
    try {
      await work();
    } catch (error) {
      reportFailure(error, 'scheduled failed');
      failures.push(sealed(error));
    }
  };
  const stops = await stopsOf(env);
  // 待たずに、始める。落ちても、ここでは投げない（終わりに、ほかの段と同じに、受ける）。
  const visited = visitBackups(env, stops, now).then(
    () => null,
    (error: unknown) => ({ error }),
  );
  await step(async () => {
    const db = await shared.open(env);
    const open = siteHalting(stops) === 'running';
    const pulse = async (): Promise<Standing | null> => {
      let standing: Standing | null = null;
      await step(async () => {
        standing = await within(beat(env, db, now, open), PULSE_WAIT_MS);
        // サイトを止めているあいだは、戻している途中。止めていないのに戻っているのは、当て直さずに開けた。
        if (standing !== 'level' && open) throw new Error('shared data went back');
      });
      return standing;
    };
    // ずらすのが、先：記録の入れ物が返らないと、あとの段まで、進まない。
    const returnable = returningHalted(stops) === 'running';
    if (returningHalted(stops) === 'halted') await step(() => postponeDropped(db, now));
    const cancelling = cancellingHalted(stops);
    if (cancelling !== 'running') {
      if (cancelling === 'halted') await step(() => postponeWithdrawals(db, now));
      await pulse();
      await step(() => refillCuts(env, db, now));
      return;
    }
    const standing = await pulse();
    if (standing === 'back' || standing === 'lost') {
      await step(() => postponeWithdrawals(db, now));
      await step(() => postponeDropped(db, now));
      await step(() => refillCuts(env, db, now));
      return;
    }
    // 印を確かめられなかった回は、だれも消さない（消した人は、戻らない）。ほかの片付けは、行う。
    if (standing === 'level') {
      await step(async () => {
        const due = await takeDue(db, now);
        if (due.length === 0) return;
        const runners = await runnersOf(db, due.map(({ id }) => id));
        // 記録が、先：消したあとに落ちて、記録が無いと、前の時点に戻したときに、消した人が、戻ったままになる。
        await mustNote(env, [...due.map(({ id }) => ({ kind: 'erase', id, at: now, until: null }) as const), ...runners.map((id) => ({ kind: 'runner-erase', id, at: now, until: null }) as const)]);
        for (const leaving of due) {
          await step(async () => {
            // 順を、変えない：共有のデータの行（予約の行も）を先に消すと、入れ物が、だれのものか分からないまま、残りうる。
            await userStoreOfLeaving(env, leaving).wipe();
            await eraseAccount(db, leaving);
          });
        }
      });
    }
    await step(() => sweepSuspensions(db, now));
    await step(() => sweepDeclined(db, now));
    if (hourOf(now) === DAILY_HOUR) await step(() => sweepUnlinked(db));
    await step(() => forgetNumbers(db, now));
    if (standing === 'level' && returnable) await step(() => eraseDropped(env, db, now));
    await step(() => refillCuts(env, db, now));
    await step(() => sweepCuts(env, now));
    await step(() => visitCatalog(env, stops, now));
  });
  // 止まっているかが分からなかった（記録には、もう出した）。続けば、載せた先の履歴に、失敗が並ぶ。
  if ('secret' in stops) failures.push(sealed(stops.error));
  await step(async () => {
    const failed = await visited;
    if (failed !== null) throw failed.error;
  });
  const [first] = failures;
  if (first !== undefined) throw first;
}
