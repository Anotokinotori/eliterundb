// 利用者ごとの入れ物（Durable Object。DK-0009）。1人に、1つ。いまは、同期の部分だけを持つ（DK-0056）。
//
// - 呼べるのは、この Worker の中のコードだけ（外から、じかには届かない）。だれの入れ物を呼ぶかは、
//   呼ぶ側が、ログインから決める（要求の中身からは、取らない）。HTTP の受け口は、ログインの作業で足す。
// - 表は、初めて動いたときに作る。
import { DurableObject } from 'cloudflare:workers';
import { SYNC_QUOTA, SyncStore } from './sync-store.ts';

export class UserStore extends DurableObject {
  readonly #sync: SyncStore;

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.#sync = new SyncStore(ctx.storage, SYNC_QUOTA);
    this.#sync.migrate();
  }

  /**
   * 端末からの、同期の要求を、1つ受ける。`body` は、形の確かめの前の値。
   * 形に合わなければ、null（何も変えない）。答え（`SyncResponse`）は、JSON の文字で返す（受け口は、そのまま返せる）。
   * 答えたあとで、期限の過ぎた、消した印を掃除する（先に掃除すると、長く離れていた端末が、まだ残っている印を、受け取れない）。
   */
  sync(body: unknown): string | null {
    const now = Date.now();
    const response = this.#sync.serve(body, now);
    if (response === null) return null;
    this.#sync.purge(now);
    return JSON.stringify(response);
  }
}
