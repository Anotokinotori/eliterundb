// 利用者ごとの入れ物（Durable Object。DK-0009）。1人に、1つ。持つのは、同期の部分（DK-0056）と、つないだ端末の一覧（DK-0077）と、
// サーバーの写しを消す予約（DK-0079）。
//
// - 呼べるのは、この Worker の中のコードだけ（外から、じかには届かない）。だれの入れ物を呼ぶかは、
//   呼ぶ側が、ログインから決める（要求の中身からは、取らない。user/stores.ts）。呼ぶのは、同期の道（api.ts。DK-0076・DK-0077）。
// - 表は、動き始めるたびに、まだ当てていない版だけを当てる（schema.ts）。初めて起こしたときは、どの口から起きても
//   （読むだけの口〔一覧〕でも、受けない同期の要求でも）、表を作って、版を書く。
// - どの口も、待つ所が無い（1つの呼び出しの途中に、ほかの呼び出しは、挟まらない）。目覚ましを掛ける・外すのも、
//   終わるのを待たずに、続ける。
// - 写しを消す予約（DK-0079）：予約があるあいだ、同期の要求は、どの端末のものも受けず、つなぐ口は、端末を足さない。
//   期限が来た予約は、目覚まし（`alarm`）か、そのあとに、最初に呼ばれた口が、片付ける（`#settle`）。
//   予約があるあいだは、口が呼ばれるたびに、目覚ましを、期限に掛け直す（目覚ましが、失われていても、次の呼び出しで、戻る）。
//   読めない同期の要求は、予約を見ない（片付けも、掛け直しも、しない）。
import { readRequest } from '@eliterundb/sync';
import { DurableObject } from 'cloudflare:workers';
import { parseJson } from '../body.ts';
import { reportFailure, sealed } from '../refuse.ts';
import { DeviceList } from './devices.ts';
import { Erasure } from './erasure.ts';
import { migrate } from './schema.ts';
import type { DeviceListing, Erasing, LinkOutcome, SyncReply } from './stores.ts';
import { SYNC_QUOTA, SyncStore } from './sync-store.ts';

const BAD_REQUEST: SyncReply = { ok: false, code: 'bad-request' };
const UNLINKED: SyncReply = { ok: false, code: 'unlinked' };

export class UserStore extends DurableObject {
  readonly #sync: SyncStore;
  readonly #devices: DeviceList;
  readonly #erasure: Erasure;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    migrate(ctx.storage);
    this.#sync = new SyncStore(ctx.storage, SYNC_QUOTA);
    this.#devices = new DeviceList(ctx.storage);
    this.#erasure = new Erasure(ctx.storage);
  }

  /**
   * 端末からの、同期の要求を、1つ受ける。`body` は、受け口が読んだままのバイト（JSON の文字の、UTF-8）。
   * 値にするのは、ここ（受け口の Worker は、大きい本文を、値にしない。DK-0076）。入れ子の深さと形も、ここで確かめる。
   * 読めない・形に合わなければ、`bad-request`（何も変えない）。
   * 形に合っていても、写しを消す予約があれば、どの端末の要求も、`unlinked`（DK-0079。期限が来ていれば、先に、消す）。
   * 要求の端末（`device`）が、つないだ端末の一覧に無ければ、`unlinked`（DK-0077）。どちらも、同期の台帳も、まとまりも、
   * 読まない・書かない（読むのは、予約の行と、一覧を、その名前で引く分だけ）。一覧に足すことも、しない。掃除も、しない。
   * （入れ物を、初めて起こした要求では、ここに来る前に、表を作って、版を書いている。schema.ts）
   * 受けたら、答え（`SyncResponse`）を、JSON の文字で返す（受け口は、そのまま返せる）。
   * 中で落ちたら（台帳が、形に合わない、など）、種類の名前と、位置だけを、記録に出してから、決まった文の例外に替えて、投げる
   * （受け口が、失敗として返す）。もとの例外は、外へ出さない（メッセージに、保存してある中身の一部が、入りうる。たとえば、
   * JSON として読めない行の、読めなかった所）。受け口に届く例外は、入れ物の中の位置を、持っていないので、位置は、ここで出す。
   * 答えを作ったあとで、期限の過ぎた、消した印を掃除する（先に掃除すると、長く離れていた端末が、まだ残っている印を、受け取れない）。
   * 掃除で落ちても、答えは返す（要求の分は、もう、書き終えている。ここで失敗にすると、端末は、入った変更の答えを、受け取れない）。
   * 落ちたことは、別の頭の語で、記録に出す。掃除は、次の要求で、また試す。
   */
  sync(body: Uint8Array): SyncReply {
    const now = Date.now();
    let text: string;
    try {
      const parsed = parseJson(body);
      if (parsed === null) return BAD_REQUEST;
      const request = readRequest(parsed.value);
      if (request === null) return BAD_REQUEST;
      if (this.#erasing(now) !== null) return UNLINKED;
      if (!this.#devices.has(request.device)) return UNLINKED;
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
   * 写しを消す予約があれば、一覧を見ずに、`erasing`（足さない。もう一覧にある端末でも。DK-0079）。
   */
  linkDevice(device: string): LinkOutcome {
    return this.#guarded(() => {
      const now = Date.now();
      if (this.#erasing(now) !== null) return 'erasing';
      return this.#devices.link(device, now) ? 'linked' : 'full';
    });
  }

  /**
   * 端末を、つないだ端末の一覧から外す（DK-0077）。一覧にあって、外したら、true。同期の中身（サーバーの写し）には、触らない。
   * 外した端末の、次の同期の要求は、`unlinked` で断る。写しを消す予約があっても、外せる。
   */
  unlinkDevice(device: string): boolean {
    return this.#guarded(() => {
      this.#erasing(Date.now());
      return this.#devices.unlink(device);
    });
  }

  /** つないだ端末の一覧（つないだ順）と、つないでおける数と、写しを消す予約（無ければ、null）。 */
  listDevices(): DeviceListing {
    return this.#guarded(() => {
      const erasing = this.#erasing(Date.now());
      return { ...this.#devices.list(), erasing };
    });
  }

  /**
   * 本人が、サーバーの写しを消す、と選んだ（DK-0079）。予約を置いて、返す。もう置いてあれば、何も変えずに、それを返す
   * （期限を、延ばさない）。ここでは、消さない（消すのは、期限が来てから）。目覚ましを、期限に掛ける。
   */
  eraseCopy(): Erasing {
    return this.#guarded(() => {
      const now = Date.now();
      // 期限の来た予約は、先に片付ける（そのあとの予約は、新しい予約）。
      this.#settle(now);
      const erasing = this.#erasure.request(now);
      void this.ctx.storage.setAlarm(erasing.dueAt);
      return erasing;
    });
  }

  /**
   * 本人が、写しを消す予約を、取り消した（DK-0079）。置いてあって、取り消したら、true（写しも、一覧も、そのまま。目覚ましも、外す）。
   * 予約が無ければ、false（期限が来ていた予約は、ここで片付けて、false。消したものは、戻らない）。
   */
  keepCopy(): boolean {
    return this.#guarded(() => {
      if (this.#settle(Date.now()) === null) return false;
      this.#erasure.cancel();
      void this.ctx.storage.deleteAlarm();
      return true;
    });
  }

  /**
   * 目覚まし（掛けるのは、予約を置いたときと、予約があるあいだに、口が呼ばれたとき）。期限の来た予約を、片付ける。
   * 期限の前に鳴ったら、消さずに、期限に掛け直す。予約が無ければ、何もしない。落ちたら、何も消さずに、投げる（鳴らし直すかは、
   * 実行環境に任せる。鳴らなくても、期限のあとに、最初に呼ばれた口が、片付ける）。
   */
  override alarm(): void {
    this.#guarded(() => {
      this.#erasing(Date.now());
    });
  }

  /**
   * 期限の来た予約があれば、写しと、つないだ端末の一覧と、予約を、1回の書き込みで消して、目覚ましを外す。
   * 返すのは、まだ期限の来ていない予約（無ければ・いま消したなら、null）。
   */
  #settle(now: number): Erasing | null {
    const pending = this.#erasure.pending();
    if (pending === null || now < pending.dueAt) return pending;
    this.#erasure.erase();
    void this.ctx.storage.deleteAlarm();
    return null;
  }

  /** `#settle` のあと、予約が残っていれば、目覚ましを、期限に掛け直して、予約を返す。 */
  #erasing(now: number): Erasing | null {
    const pending = this.#settle(now);
    if (pending !== null) void this.ctx.storage.setAlarm(pending.dueAt);
    return pending;
  }

  /** 中で落ちたら、`sync` と同じに、種類の名前と、位置だけを、記録に出してから、決まった文の例外に替えて、投げる。 */
  #guarded<T>(run: () => T): T {
    try {
      return run();
    } catch (error) {
      reportFailure(error, 'user store failed');
      throw sealed(error);
    }
  }
}
