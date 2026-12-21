// 利用者ごとの入れ物（Durable Object。DK-0009）。1人に、1つ。持つのは、同期の部分（DK-0056）と、つないだ端末の一覧（DK-0077）。
//
// - 呼べるのは、この Worker の中のコードだけ（外から、じかには届かない）。だれの入れ物を呼ぶかは、
//   呼ぶ側が、ログインから決める（要求の中身からは、取らない。user/stores.ts）。呼ぶのは、同期の道（api.ts。DK-0076・DK-0077）。
// - 表は、動き始めるたびに、まだ当てていない版だけを当てる（schema.ts）。初めて起こしたときは、どの口から起きても
//   （読むだけの口〔一覧〕でも、受けない同期の要求でも）、表を作って、版を書く。
// - どの口も、待つ所が無い（1つの呼び出しの途中に、ほかの呼び出しは、挟まらない）。
import { readRequest } from '@eliterundb/sync';
import { DurableObject } from 'cloudflare:workers';
import { parseJson } from '../body.ts';
import { reportFailure, sealed } from '../refuse.ts';
import { DeviceList } from './devices.ts';
import { migrate } from './schema.ts';
import type { DeviceListing, SyncReply } from './stores.ts';
import { SYNC_QUOTA, SyncStore } from './sync-store.ts';

const BAD_REQUEST: SyncReply = { ok: false, code: 'bad-request' };
const UNLINKED: SyncReply = { ok: false, code: 'unlinked' };

export class UserStore extends DurableObject {
  readonly #sync: SyncStore;
  readonly #devices: DeviceList;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    migrate(ctx.storage);
    this.#sync = new SyncStore(ctx.storage, SYNC_QUOTA);
    this.#devices = new DeviceList(ctx.storage);
  }

  /**
   * 端末からの、同期の要求を、1つ受ける。`body` は、受け口が読んだままのバイト（JSON の文字の、UTF-8）。
   * 値にするのは、ここ（受け口の Worker は、大きい本文を、値にしない。DK-0076）。入れ子の深さと形も、ここで確かめる。
   * 読めない・形に合わなければ、`bad-request`（何も変えない）。
   * 形に合っていても、要求の端末（`device`）が、つないだ端末の一覧に無ければ、`unlinked`（DK-0077）。同期の台帳も、まとまりも、
   * 読まない・書かない（読むのは、一覧を、その名前で引く分だけ）。一覧に足すことも、しない。掃除も、しない。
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
   * 一覧にあれば（もう、あったときも）、true。一覧が、いっぱいで、足せなければ、false。同期の中身には、触らない。
   */
  linkDevice(device: string): boolean {
    return this.#guarded(() => this.#devices.link(device, Date.now()));
  }

  /**
   * 端末を、つないだ端末の一覧から外す（DK-0077）。一覧にあって、外したら、true。同期の中身（サーバーの写し）には、触らない。
   * 外した端末の、次の同期の要求は、`unlinked` で断る。
   */
  unlinkDevice(device: string): boolean {
    return this.#guarded(() => this.#devices.unlink(device));
  }

  /** つないだ端末の一覧（つないだ順）と、つないでおける数。 */
  listDevices(): DeviceListing {
    return this.#guarded(() => this.#devices.list());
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
