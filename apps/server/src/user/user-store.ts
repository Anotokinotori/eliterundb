// 利用者ごとの入れ物（Durable Object。DK-0009）。1人に、1つ。持つのは、同期の部分（DK-0056）と、つないだ端末の一覧（DK-0077）と、
// サーバーの写しを消す予約（DK-0079）と、同期を止める印（DK-0081）。
//
// - 呼べるのは、この Worker の中のコードだけ（外から、じかには届かない）。だれの入れ物を呼ぶかは、
//   呼ぶ側が、ログインから決める（要求の中身からは、取らない。user/stores.ts）。呼ぶのは、同期の道（api.ts。DK-0076・DK-0077）。
//   管理者の道（DK-0080）は、相手のアカウントの番号で、入れ物を引く（user/stores.ts の `userStoreFor`。呼べる口は、
//   一覧・外す・写しを消す予約を置く・取り消す・同期を止める・戻す・写しの様子を見る・前の時点に戻す、の8つ）。
// - 表は、動き始めるたびに、まだ当てていない版だけを当てる（schema.ts）。初めて起こしたときは、どの口から起きても
//   （読むだけの口〔一覧〕でも、受けない同期の要求でも）、表を作って、版を書く。
// - 入れ物ごと消す口（`wipe`）・前の時点に戻す口（`rewindCopy`）・同期を戻す口（`releaseSync`）のほかは、どの口も、待つ所が無い
//   （1つの呼び出しの途中に、ほかの呼び出しは、挟まらない）。目覚ましを掛ける・外すのも、終わるのを待たずに、続ける。
//   目覚まし（`alarm`）は、止める物を読むあいだだけ、待つ。そのあいだに、ほかの呼び出しが挟まるので、読んだあとに、予約と時刻を、見直す。
//   戻す2つの口が待っているあいだは、ほかの呼び出しを、待たせる（`#alone`）。
// - 前の時点に戻す（DK-0094。印と、断る決まりは、rewind.ts）：入れ物は、起きるたびに、ほかの呼び出しを受ける前に、記録の入れ物
//   （recovery/cuts.ts の `CopyRestore`）に、自分を戻した分を聞く（`#arrive`）。戻っていて、まだ直していなければ、1回の書き込みで：世代を変える
//   （DK-0053）・つないだ端末の一覧と、写しを消す予約を空にする・同期を止める印を、今で付ける・済ませた印を書く。だから、戻ったのに
//   直していない姿で、呼び出しを受けることは、無い。聞けなければ、起きない（その呼び出しは、落ちる。次の呼び出しで、また聞く）。
// - 退会の期限が来たら、入れ物ごと消す（`wipe`。DK-0082）。呼ぶのは、時刻で動く処理（scheduled.ts）が、期限の来た人の分だけ
//   （user/stores.ts の `userStoreOfLeaving`）。退会の予約そのものは、共有のデータが持つ（この入れ物は、知らない）。
// - 写しを消す予約（DK-0079）：予約があるあいだ、同期の要求は、どの端末のものも受けず、つなぐ口は、端末を足さない。
//   期限が来た予約は、目覚まし（`alarm`）か、そのあとに、最初に呼ばれた口が、片付ける（`#settle`）。
//   予約があるあいだは、口が呼ばれるたびに、目覚ましを、掛け直す（目覚ましが、失われていても、次の呼び出しで、戻る）。
//   読めない同期の要求は、予約を見ない（片付けも、掛け直しも、しない）。予約を置いたことを、切ったもの・消したものの記録に入れるのは、
//   呼ぶ側（user/stores.ts。DK-0083）。この入れ物は、記録を知らない。
// - 止める切り替え（halt.ts。DK-0065・DK-0159）：目覚ましは、道の入口を通らないので、鳴るたびに、自分で読む（予約があるときだけ）。
//   道から呼ぶときは、本人の道も、管理者の道も、呼ぶ側（Worker）が読んだ答えを、口に渡す（`HaltSeen`）。
//   消す所（`#settle`）は、それと、この入れ物に渡された `HALT`（`this.env`）の、どちらかで、本人が予約を取り消すのに通る道の、どれかが
//   止まっていれば（ログインし直す道も、数える。stores.ts の `ERASING_AS`）、期限が来ていても、消さずに、消す時刻を、そこから
//   `ERASE_WAIT_MS` あとへ、ずらす。分からなければ、消さず、ずらしもせずに、次の目覚まし（`ERASE_WATCH_MS` あと）で、見直す。
//   見るのは、`#settle` に来たとき（目覚ましが鳴ったとき・口が呼ばれたとき）だけ。
//   そのために、予約があるあいだ、目覚ましを、`ERASE_WATCH_MS` ごとに鳴らす。見に来なかったあいだ（分からなかった回も）に、止めて、
//   解いたものは、知らない（ずらさない）。秘密を変えたあと、動いている入れ物に、新しい値が、いつ渡るかは、実行環境が決める。
// - 同期を止める印（DK-0081）：管理者が置く。印があるあいだ、つないだ端末の、同期の要求を、`sync-held` で断る（同期の台帳も、
//   まとまりも、読まない・書かない）。ほかの口は、印があっても、同じに動く。期限の来た写しは、印があっても、消す（印は、残る）。
import type { DeviceTraits } from '@eliterundb/api-contract';
import { readRequest } from '@eliterundb/sync';
import { DurableObject } from 'cloudflare:workers';
import { parseJson } from '../body.ts';
import { type HaltBindings, haltedBySecret } from '../halt.ts';
import { within } from '../recovery/backups.ts';
import { type CopyOutcome, copyRestoresOf, endCopyRestore, openCopyRestores, startCopyRestore, undoOfCopyRestore } from '../recovery/cuts.ts';
import { reportFailure, sealed } from '../refuse.ts';
import { stopsOf } from '../stops.ts';
import { DeviceList } from './devices.ts';
import { ERASE_WAIT_MS, Erasure, ringAt } from './erasure.ts';
import { Hold } from './hold.ts';
import { arrivalOf, laterOf, overshootOf, refusalOf, type RewindTarget, wentBack } from './rewind.ts';
import { RewindMark } from './rewind-mark.ts';
import { migrate } from './schema.ts';
import { type CopyState, type DeviceListing, type Erasing, ERASING_AS, type HaltSeen, haltSeenIn, type LinkOutcome, type RewindReply, type SyncReply } from './stores.ts';
import { SYNC_QUOTA, SyncStore } from './sync-store.ts';

const BAD_REQUEST: SyncReply = { ok: false, code: 'bad-request' };
const UNLINKED: SyncReply = { ok: false, code: 'unlinked' };
const SYNC_HELD: SyncReply = { ok: false, code: 'sync-held' };

/** この入れ物に渡される値。止める切り替え（載せた先の秘密。ふだんは、無い）は、設定ファイルに無いので、ここで足す。 */
type StoreEnv = Cloudflare.Env & HaltBindings;

/** ほかの呼び出しを待たせているあいだに、1つの返事を待つ長さの上限（ミリ秒。待たせる長さの、実行環境の上限は、合わせて 30 秒）。 */
export const STEP_WAIT_MS = 10_000;

export class UserStore extends DurableObject<StoreEnv> {
  readonly #sync: SyncStore;
  readonly #devices: DeviceList;
  readonly #erasure: Erasure;
  readonly #hold: Hold;
  readonly #mark: RewindMark;
  /** 前の時点に戻す支度を始めたか（次の呼び出しが、入れ物を、起き直させる。戻ったかは、起きてから、決まる）。 */
  #armed = false;
  /** 入れ物ごと消したあとか（表が無い。次に使うときに、作り直す）。 */
  #wiped = false;

  constructor(ctx: DurableObjectState, env: StoreEnv) {
    super(ctx, env);
    migrate(ctx.storage);
    this.#sync = new SyncStore(ctx.storage, SYNC_QUOTA);
    this.#devices = new DeviceList(ctx.storage);
    this.#erasure = new Erasure(ctx.storage);
    this.#hold = new Hold(ctx.storage);
    this.#mark = new RewindMark(ctx.storage);
    // 投げたら、実行環境が、この入れ物を捨てて、待っていた呼び出しを、落とす（ここで受けるのは、だれも受けない例外にしないため）。
    ctx.blockConcurrencyWhile(() => this.#arrive()).catch(() => undefined);
  }

  /** 起きたときに、ほかの呼び出しより先に、前の時点に戻ったかを見て、戻っていれば、直す。聞けなければ・直せなければ、投げて、起きない。 */
  async #arrive(): Promise<void> {
    const store = this.ctx.id.toString();
    try {
      const ended = this.#landed(await within(copyRestoresOf(this.env, store), STEP_WAIT_MS));
      if (ended === null) return;
      // 書けなくても、進める（済ませた印は、入れ物の中にある。次に起きたときに、また書く）。
      await within(endCopyRestore(this.env, store, ended.at, ended.outcome), STEP_WAIT_MS).catch((error: unknown) => reportFailure(error, 'cut log failed'));
    } catch (error) {
      reportFailure(error, 'user store failed');
      throw sealed(error);
    }
  }

  /** 記録の入れ物の行と、印を見比べて、戻っていれば、1回の書き込みで直す。返すのは、記録の入れ物に書く結果（無ければ、null）。 */
  #landed(rows: Awaited<ReturnType<typeof copyRestoresOf>>): { readonly at: number; readonly outcome: CopyOutcome } | null {
    const mark = this.#mark.read();
    const arrival = arrivalOf(rows, mark);
    if (arrival.is === 'usual') return arrival.again === null ? null : { at: mark.settled, outcome: arrival.again };
    const { restore } = arrival;
    if (arrival.is === 'stayed') {
      this.#mark.stay(restore.at);
      return { at: restore.at, outcome: 'stayed' };
    }
    const outcome = this.ctx.storage.transactionSync(() => {
      const over = overshootOf(rows, restore, mark, this.#mark.erasedAt());
      // 消す前に着いた：消した写しを、残さない。
      if (over === 'erased') this.#eraseNow(restore.erasedAt ?? 0);
      this.#devices.clear();
      this.#erasure.cancel();
      this.#hold.release();
      this.#hold.put(Date.now());
      const how = over !== 'discarded' && this.#revive() ? 'landed' : 'broken';
      this.#mark.land(restore.at, how);
      return how;
    });
    void this.ctx.storage.deleteAlarm();
    return { at: restore.at, outcome };
  }

  /** 戻った先の写しの、世代を変える。写しが壊れていれば、変えずに、false。 */
  #revive(): boolean {
    try {
      if (!this.#sync.inspect().whole) return false;
      this.#sync.markRestored();
      return true;
    } catch (error) {
      reportFailure(error, 'user store failed');
      return false;
    }
  }

  /** 写しと、つないだ端末の一覧と、予約を、1回の書き込みで消す。`at` は、消した時刻として残す値。 */
  #eraseNow(at: number): void {
    this.ctx.storage.transactionSync(() => {
      this.#erasure.erase();
      this.#mark.erased(at);
    });
  }

  /**
   * 端末からの、同期の要求を、1つ受ける。`body` は、受け口が読んだままのバイト（JSON の文字の、UTF-8）。
   * 値にするのは、ここ（受け口の Worker は、大きい本文を、値にしない。DK-0076）。入れ子の深さと形も、ここで確かめる。
   * 読めない・形に合わなければ、`bad-request`（何も変えない）。
   * 形に合っていても、写しを消す予約があれば、どの端末の要求も、`unlinked`（DK-0079。期限が来ていれば、先に、消す）。
   * 要求の端末（`device`）が、つないだ端末の一覧に無ければ、`unlinked`（DK-0077）。一覧にあっても、管理者が、この人の同期を
   * 止めていれば、`sync-held`（DK-0081）。どれも、同期の台帳も、まとまりも、読まない・書かない（読むのは、予約の行と、一覧を、
   * その名前で引く分と、止める印の行だけ）。一覧に足すことも、しない。掃除も、しない。
   * （入れ物を、初めて起こした要求では、ここに来る前に、表を作って、版を書いている。schema.ts）
   * 受けたら、答え（`SyncResponse`）を、JSON の文字で返す（受け口は、そのまま返せる）。
   * 中で落ちたら（台帳が、形に合わない、など）、種類の名前と、位置だけを、記録に出してから、決まった文の例外に替えて、投げる
   * （受け口が、失敗として返す）。もとの例外は、外へ出さない（メッセージに、保存してある中身の一部が、入りうる。たとえば、
   * JSON として読めない行の、読めなかった所）。受け口に届く例外は、入れ物の中の位置を、持っていないので、位置は、ここで出す。
   * 答えを作ったあとで、期限の過ぎた、消した印を掃除する（先に掃除すると、長く離れていた端末が、まだ残っている印を、受け取れない）。
   * 掃除で落ちても、答えは返す（要求の分は、もう、書き終えている。ここで失敗にすると、端末は、入った変更の答えを、受け取れない）。
   * 落ちたことは、別の頭の語で、記録に出す。掃除は、次の要求で、また試す。
   * `seen` は、呼ぶ側が見た、止まっているかの答え（`#settle`。どの口でも、同じ）。
   */
  sync(body: Uint8Array, seen: HaltSeen): SyncReply {
    const now = Date.now();
    let text: string;
    try {
      this.#ready();
      const parsed = parseJson(body);
      if (parsed === null) return BAD_REQUEST;
      const request = readRequest(parsed.value);
      if (request === null) return BAD_REQUEST;
      if (this.#erasing(now, seen) !== null) return UNLINKED;
      if (!this.#devices.has(request.device)) return UNLINKED;
      if (this.#hold.since() !== null) return SYNC_HELD;
      text = JSON.stringify(this.#sync.answer(request, now));
    } catch (error) {
      reportFailure(error, 'user store failed');
      throw sealed(error);
    }
    try {
      this.#sync.purge(now);
    } catch (error) {
      reportFailure(error, 'user store cleanup failed');
    }
    return { ok: true, text };
  }

  /**
   * 端末を、つないだ端末の一覧に足す（DK-0077）。`device` は、端末の保存の名前（形は、道が、先に確かめる）。
   * 一覧にあれば（もう、あったときも）、`linked`。一覧が、いっぱいで、足せなければ、`full`。同期の中身には、触らない。
   * 写しを消す予約があれば、一覧を見ずに、`erasing`（足さない。もう一覧にある端末でも。DK-0079）。`seen` は、`sync` と同じ。
   * `traits` は、端末が言った手がかり（DK-0185）。終わりに置き、無くてもよくする：載せ替えの途中は、前の版の受け口が、これを渡さずに呼ぶ。
   */
  linkDevice(device: string, seen: HaltSeen, traits: DeviceTraits | null = null): LinkOutcome {
    return this.#guarded(() => {
      const now = Date.now();
      if (this.#erasing(now, seen) !== null) return 'erasing';
      return this.#devices.link(device, now, traits) ? 'linked' : 'full';
    });
  }

  /**
   * 端末を、つないだ端末の一覧から外す（DK-0077）。一覧にあって、外したら、true。同期の中身（サーバーの写し）には、触らない。
   * 外した端末の、次の同期の要求は、`unlinked` で断る。写しを消す予約があっても、外せる。
   * `seen` は、`sync` と同じ。
   */
  unlinkDevice(device: string, seen: HaltSeen): boolean {
    return this.#guarded(() => {
      this.#erasing(Date.now(), seen);
      return this.#devices.unlink(device);
    });
  }

  /**
   * つないだ端末の一覧（つないだ順）と、つないでおける数と、写しを消す予約（無ければ、null）と、同期を止めた時刻（止めていなければ、null）。
   * `seen` は、`sync` と同じ。
   */
  listDevices(seen: HaltSeen): DeviceListing {
    return this.#guarded(() => {
      const erasing = this.#erasing(Date.now(), seen);
      return { ...this.#devices.list(), erasing, heldSince: this.#hold.since() };
    });
  }

  /**
   * 本人が、サーバーの写しを消す、と選んだ（DK-0079。管理者が、相手の予約を置くときも、この口。DK-0080）。予約を置いて、返す。
   * もう置いてあれば、何も変えずに、それを返す（期限を、延ばさない。だれが置いたかは、持たない）。ここでは、消さない
   * （消すのは、期限が来てから）。目覚ましを、掛ける（`ringAt`）。`seen` は、`sync` と同じ。
   */
  eraseCopy(seen: HaltSeen): Erasing {
    return this.#guarded(() => {
      const now = Date.now();
      // 期限の来た予約は、先に片付ける（そのあとの予約は、新しい予約）。
      this.#settle(now, seen);
      const erasing = this.#erasure.request(now);
      void this.ctx.storage.setAlarm(ringAt(erasing, now));
      return erasing;
    });
  }

  /**
   * 本人が、写しを消す予約を、取り消した（DK-0079。管理者が、相手の予約を取り消すときも、この口。DK-0080）。置いてあって、
   * 取り消したら、true（写しも、一覧も、そのまま。目覚ましも、外す）。だれが置いた予約でも、取り消す。
   * 予約が無ければ、false（期限が来ていた予約は、ここで片付けて、false。消したものは、戻らない）。`seen` は、`sync` と同じ。
   */
  keepCopy(seen: HaltSeen): boolean {
    return this.#guarded(() => {
      if (this.#settle(Date.now(), seen) === null) return false;
      this.#erasure.cancel();
      void this.ctx.storage.deleteAlarm();
      return true;
    });
  }

  /**
   * 管理者が、この人の同期を止めた（DK-0081）。印を置いて、止めた時刻を返す。もう止めてあれば、何も変えずに、前の時刻を返す。
   * 同期の中身にも、つないだ端末の一覧にも、写しを消す予約にも、触らない（期限の来ていた予約は、ほかの口と同じに、先に片付ける）。
   * 呼ぶのは、管理者の道だけ（stores.ts の `userStoreFor`）。`seen` は、`sync` と同じ。
   */
  holdSync(seen: HaltSeen): number {
    return this.#guarded(() => {
      const now = Date.now();
      this.#erasing(now, seen);
      return this.#hold.put(now);
    });
  }

  /**
   * 管理者が、止めた同期を戻した（DK-0081）。止めてあって、戻したら、true。止めていなければ、false。次の同期の要求から、
   * つないだ端末は、続きから通る。呼ぶのは、管理者の道だけ。`seen` は、`sync` と同じ。
   * 前の時点に戻った先の写しが、使えなければ、外さずに、`broken`。外す前に、外すことを、記録の入れ物に書く（書けなければ、外さない）：
   * 外したあとの端末は、新しい世代を見るので、もう、その前の時点へは、戻さない（DK-0094）。
   */
  async releaseSync(seen: HaltSeen): Promise<boolean | 'broken'> {
    const may = this.#guarded(() => {
      this.#erasing(Date.now(), seen);
      if (this.#hold.since() === null) return false;
      return this.#mark.read().broken ? 'broken' : true;
    });
    if (may !== true) return may;
    return this.#alone(async () => {
      await within(openCopyRestores(this.env, this.ctx.id.toString(), Date.now()), STEP_WAIT_MS);
      return this.#hold.release();
    });
  }

  /** サーバーの写しの、今の様子（管理者に見せる。中身は、出さない。DK-0094）。`seen` は、`sync` と同じ。 */
  copyState(seen: HaltSeen): CopyState {
    return this.#guarded(() => {
      const erasing = this.#erasing(Date.now(), seen);
      const { settled, how, broken } = this.#mark.read();
      return { shape: this.#sync.inspect(), devices: this.#devices.list().devices.length, erasing, heldSince: this.#hold.since(), erasedAt: this.#mark.erasedAt(), broken, last: settled === 0 ? null : { at: settled, outcome: how } };
    });
  }

  /**
   * 管理者が、この入れ物だけを、前の時点に戻す（DK-0094）。`floor` は、写しを消すと決めた時刻の記録（無ければ、null）。断るときと、
   * 投げたときは、何も変わっていない。`at` を返したら、次に起きるときに、戻る（戻ったかは、起きてから、`#arrive` が決める）。
   * 順：戻す先の印を引く → 「離れる」印を、入れ物に書く → 記録の入れ物に行を書く → 次に起きるときに戻る、と頼む → 戻す前へ戻る印を、行に足す。
   * 「離れる」印を書いたあとは、どこで落ちても、`at` を返して、起き直す：頼みが、通ったかは、起き直さないと、分からない。
   */
  async rewindCopy(target: RewindTarget, floor: number | null, seen: HaltSeen): Promise<RewindReply> {
    if (this.#guarded(() => this.#erasing(Date.now(), seen)) !== null) return { refused: 'erasing' };
    return this.#alone(async () => {
      const store = this.ctx.id.toString();
      const { storage } = this.ctx;
      const rows = await within(copyRestoresOf(this.env, store), STEP_WAIT_MS);
      const to = 'to' in target ? target.to : target.undo;
      const erasedAt = this.#mark.erasedAt();
      const refused = refusalOf(rows, to, laterOf(erasedAt, floor));
      if (refused !== null) return { refused };
      const before = 'undo' in target ? (wentBack(rows).find((row) => row.at === target.undo)?.undo ?? null) : await within(storage.getBookmarkForTime(to), STEP_WAIT_MS);
      if (before === null) return { refused: 'gone' };
      const mark = this.#mark.read();
      // 前に使った番号より、必ず大きくする（時計が、前に戻っても）。
      const at = Math.max(Date.now(), mark.settled + 1, (mark.leaving ?? 0) + 1, (rows[0]?.at ?? 0) + 1);
      this.#mark.leave(at);
      this.#armed = true;
      try {
        // 「離れる」印が、確かに残ってから、記録の入れ物に書く。
        await within(storage.sync(), STEP_WAIT_MS);
        await within(startCopyRestore(this.env, store, { at, to, erasedAt }), STEP_WAIT_MS);
        const undo = await within(storage.onNextSessionRestoreBookmark(before), STEP_WAIT_MS);
        await within(undoOfCopyRestore(this.env, store, at, undo), STEP_WAIT_MS);
      } catch (error) {
        reportFailure(error, 'user store failed');
      }
      return { at };
    });
  }

  /**
   * 退会の期限が来た（DK-0082）。入れ物ごと消す：全部の表（表の形の版も、同期を止める印も）と、目覚まし。途中で止まれば、何も
   * 消えない。何回呼んでも、同じ。写しを消す予約（DK-0079）の期限も、同期を止める印も、止める切り替えも、見ない（退会の期限と、
   * 切り替えは、呼ぶ側が見る。scheduled.ts）。呼べるのは、`userStoreOfLeaving`（stores.ts）からだけ。
   * 消し終えるのを待ってから、答える（この口だけ、待つ所がある）。このあと、同じ入れ物が、もう1度呼ばれたら、空の表を作り直して、動く。
   */
  async wipe(): Promise<void> {
    // 印は、消す前と、消し終えたあとの、両方で立てる：待っているあいだに挟まった呼び出しが、消える前の表を見て、印を下ろしても、
    // 次の呼び出しが、表を確かめ直す（表があれば、作り直しは、何もしない）。
    // 前の時点に戻す途中なら、消さずに、投げる（消しても、起きたときに、戻る）。次の回が、また試す。
    try {
      this.#still();
      this.#wiped = true;
      await this.ctx.storage.deleteAll();
    } catch (error) {
      reportFailure(error, 'user store failed');
      throw sealed(error);
    } finally {
      this.#wiped = true;
    }
  }

  /**
   * 目覚まし（掛けるのは、予約を置いたときと、予約があるあいだに、口が呼ばれたとき・目覚ましが鳴ったとき）。
   * 予約があるあいだ、`ERASE_WATCH_MS` ごとに（期限のほうが近ければ、期限に）鳴って、止める物を読んで、期限の来た予約を、片付ける。
   * 期限の前に鳴ったら・止まっているかが分からなければ、消さずに、掛け直す。予約が無ければ、読みもしない。入れ物の中で落ちたら、何も消さずに、
   * 投げる（鳴らし直すかは、実行環境に任せる。鳴らなくても、期限のあとに、最初に呼ばれた口が、片付ける）。
   */
  override async alarm(): Promise<void> {
    if (this.#guarded(() => this.#erasure.pending()) === null) return;
    const seen = haltSeenIn(await stopsOf(this.env));
    // 読むあいだに、入れ物ごと消していた：表を、作り直さない。
    if (this.#wiped) return;
    // 予約も、時刻も、読んだあとのものを見る（読むあいだに、取り消されたり、置き直されたりする）。
    this.#guarded(() => this.#erasing(Date.now(), seen));
  }

  /**
   * 期限の来た予約があれば、写しと、つないだ端末の一覧と、予約を、1回の書き込みで消して、目覚ましを外す。
   * 返すのは、まだ消していない予約（無ければ・いま消したなら、null）。期限で消すのは、ここだけ（目覚ましも、どの口も、ここを通る。
   * ほかに消すのは、前の時点に戻って、写しを消す前に着いたとき〔`#landed`〕だけ）。
   * 本人が取り消すのに通る道の、どれかが止まっていれば（呼ぶ側が見た〔`seen.halted` が true。DK-0080〕か、この入れ物に渡された `HALT` が
   * 止める値〔`#halted`〕）、期限が来ていても、消さない。消す時刻を、今から `ERASE_WAIT_MS` あとより前にならないように、後ろへずらす
   * （期限の前に見たときも。止めが解けてから、取り消せる間を、残すため）。
   * 消すのは、止まっていない、と渡されたとき（`seen.halted` が false）だけ。分からなければ、期限が来ていても、予約を、そのまま返す。
   */
  #settle(now: number, seen: HaltSeen): Erasing | null {
    const pending = this.#erasure.pending();
    if (pending === null) return null;
    // 版の違う Worker が呼ぶと、欄が無いことがある（分からない、として扱う）。
    const { halted } = (seen as Partial<HaltSeen> | null | undefined) ?? {};
    if (halted === true || this.#halted()) return this.#erasure.postpone(now + ERASE_WAIT_MS);
    if (now < pending.dueAt || halted !== false) return pending;
    this.#eraseNow(now);
    void this.ctx.storage.deleteAlarm();
    return null;
  }

  /** この入れ物に渡された `HALT` だけで、本人が予約を取り消すのに通る道の、どれかが止まるか。 */
  #halted(): boolean {
    return ERASING_AS.some((declared) => haltedBySecret(this.env, declared) !== null);
  }

  /** `#settle` のあと、予約が残っていれば、目覚ましを、掛け直して（`ringAt`）、予約を返す。 */
  #erasing(now: number, seen: HaltSeen): Erasing | null {
    const pending = this.#settle(now, seen);
    if (pending !== null) void this.ctx.storage.setAlarm(ringAt(pending, now));
    return pending;
  }

  /**
   * 待つ所のある仕事を、ほかの呼び出しを待たせて、行う。中で落ちたら、`#guarded` と同じに、投げる（実行環境の口の中では、投げない：
   * 投げると、入れ物ごと、作り直される）。
   */
  async #alone<T>(run: () => Promise<T>): Promise<T> {
    const done = await this.ctx.blockConcurrencyWhile(async (): Promise<{ readonly value: T } | { readonly error: unknown }> => {
      try {
        return { value: await run() };
      } catch (error) {
        return { error };
      }
    });
    if ('value' in done) return done.value;
    reportFailure(done.error, 'user store failed');
    throw sealed(done.error);
  }

  /** 前の時点に戻す支度を始めたあとなら、起き直す（この呼び出しは、落ちる。次の呼び出しは、起き直した入れ物に届く）。 */
  #still(): void {
    if (!this.#armed) return;
    this.ctx.abort('user store restarts');
    // 起き直すのを待つあいだに、続きを、動かさない。
    throw new Error('user store restarts');
  }

  /** 入れ物ごと消したあとなら、表を、作り直す（動き始めたときと、同じ）。どの口も、先に、ここを通る。 */
  #ready(): void {
    this.#still();
    if (!this.#wiped) return;
    migrate(this.ctx.storage);
    this.#wiped = false;
  }

  /** 中で落ちたら、`sync` と同じに、種類の名前と、位置だけを、記録に出してから、決まった文の例外に替えて、投げる。 */
  #guarded<T>(run: () => T): T {
    try {
      this.#ready();
      return run();
    } catch (error) {
      reportFailure(error, 'user store failed');
      throw sealed(error);
    }
  }
}
