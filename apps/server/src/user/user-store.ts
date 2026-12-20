// 利用者ごとの入れ物（Durable Object。DK-0009）。1人に、1つ。いまは、同期の部分だけを持つ（DK-0056）。
//
// - 呼べるのは、この Worker の中のコードだけ（外から、じかには届かない）。だれの入れ物を呼ぶかは、
//   呼ぶ側が、ログインから決める（要求の中身からは、取らない。user/stores.ts）。呼ぶのは、同期の受け口（api.ts。DK-0076）。
// - 表は、初めて動いたときに作る。
import { DurableObject } from 'cloudflare:workers';
import { parseJson } from '../body.ts';
import { reportFailure, sealed } from '../refuse.ts';
import { SYNC_QUOTA, SyncStore } from './sync-store.ts';

export class UserStore extends DurableObject {
  readonly #sync: SyncStore;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.#sync = new SyncStore(ctx.storage, SYNC_QUOTA);
    this.#sync.migrate();
  }

  /**
   * 端末からの、同期の要求を、1つ受ける。`body` は、受け口が読んだままのバイト（JSON の文字の、UTF-8）。
   * 値にするのは、ここ（受け口の Worker は、大きい本文を、値にしない。DK-0076）。入れ子の深さと形は、`serve` が確かめる。
   * 読めない・形に合わなければ、null（何も変えない）。答え（`SyncResponse`）は、JSON の文字で返す（受け口は、そのまま返せる）。
   * 中で落ちたら（台帳が、形に合わない、など）、種類の名前と、位置だけを、記録に出してから、決まった文の例外に替えて、投げる
   * （受け口が、失敗として返す）。もとの例外は、外へ出さない（メッセージに、保存してある中身の一部が、入りうる。たとえば、
   * JSON として読めない行の、読めなかった所）。受け口に届く例外は、入れ物の中の位置を、持っていないので、位置は、ここで出す。
   * 答えを作ったあとで、期限の過ぎた、消した印を掃除する（先に掃除すると、長く離れていた端末が、まだ残っている印を、受け取れない）。
   * 掃除で落ちても、答えは返す（要求の分は、もう、書き終えている。ここで失敗にすると、端末は、入った変更の答えを、受け取れない）。
   * 落ちたことは、別の頭の語で、記録に出す。掃除は、次の要求で、また試す。
   */
  sync(body: Uint8Array): string | null {
    const now = Date.now();
    let answer: string;
    try {
      const parsed = parseJson(body);
      if (parsed === null) return null;
      const response = this.#sync.serve(parsed.value, now);
      if (response === null) return null;
      answer = JSON.stringify(response);
    } catch (error) {
      reportFailure(error, 'user store failed');
      throw sealed(error);
    }
    try {
      this.#sync.purge(now);
    } catch (error) {
      reportFailure(error, 'user store cleanup failed');
    }
    return answer;
  }
}
