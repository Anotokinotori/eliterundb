// 利用者ごとの入れ物（Durable Object。DK-0009・DK-0056）への道（DK-0070）。
//
// - だれの入れ物かは、確かめたログイン（`Account`。login/session.ts）からだけ決める。要求の中身（本文・アドレス・ヘッダー）から、
//   番号を取らない。`Account` を作れるのは、ログインの確かめだけなので、ここを通る限り、ほかの人の入れ物には、届かない。
// - 入れ物の名前は、アカウントの番号（Discord の番号を付け替えても、変わらない。AUTH-DEC-0006）。
// - 型は、入れ物のうち、ここで使う部分だけを、自分で書いた形（Workers だけにある型を、画面の型の確かめに出さない。api.ts の注釈）。
import type { Account } from '../login/session.ts';

/** 利用者ごとの入れ物のうち、呼ぶ部分（user-store.ts の `UserStore`）。 */
export type UserStoreStub = {
  /** 同期の要求を、1つ渡す。形に合わなければ、null。答えは、JSON の文字。 */
  sync(body: unknown): Promise<string | null>;
};

/** 利用者ごとの入れ物の束（wrangler.jsonc の durable_objects の縛り `USER`）のうち、使う部分。 */
export type UserStores = {
  idFromName(name: string): unknown;
  get(id: never): UserStoreStub;
};

export type UserBindings = {
  /** 利用者ごとの入れ物（wrangler.jsonc の durable_objects）。 */
  USER?: UserStores;
};

/** そのアカウントの入れ物。縛りが無ければ、投げる（確かめられないときは、通さない）。 */
export function userStore(env: UserBindings | undefined, account: Account): UserStoreStub {
  const stores = env?.USER;
  if (stores === undefined) throw new Error('user stores are not bound');
  return stores.get(stores.idFromName(account.id) as never);
}
