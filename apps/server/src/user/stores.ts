// 利用者ごとの入れ物（Durable Object。DK-0009・DK-0056）への道（DK-0070）。
//
// - だれの入れ物かは、入口が、関所の中に通したアカウント（`Insider`。login/admit.ts）からだけ決める。要求の中身
//   （本文・アドレス・ヘッダー）から、番号を取らない。
//   - 型の確かめが止めるもの：番号だけの値・番号と欄だけの値・アカウントを広げて、番号を替えた値（login/session.ts）。
//   - 動かしたときに止めるもの：ログインの確かめが作って、覚えた値（login/session.ts の `isVerified`）でない値。
//     `as` で、型を名乗らせた値・写して作り直した値など。ここで見て、投げる。作られた値は、書き換えられない。
//   - 止めないもの：ここを通さない書き方（入れ物の束〔`USER`〕を、直に引く）と、わざと、守りを越えるコード。
//     止めるのは、道の書き方の誤り。
// - 受けるのは、`reader`・`member` の道のアカウントだけ。`signed-in` の道のアカウント（入室の前の人も来る）は、型の確かめで
//   止まる（入室の前の人を、入れ物に届かせない。GTM-DEC-0010・DATA-DEC-0032）。こちらの印は、型だけ（login/admit.ts）。
// - 入れ物の名前は、アカウントの番号（Discord の番号を付け替えても、変わらない。AUTH-DEC-0006）。
// - 型は、入れ物のうち、ここで使う部分だけを、自分で書いた形（Workers だけにある型を、画面の型の確かめに出さない。api.ts の注釈）。
import type { Insider } from '../login/admit.ts';
import { isVerified } from '../login/session.ts';

/**
 * 同期の要求への、入れ物の答え（DK-0076・DK-0077）。`text` は、同期の答え（`SyncResponse`）の、JSON の文字。
 * 受けなかったときは、断りの名前：読めない・形に合わなければ `bad-request`、その端末が、つないだ端末の一覧に無ければ `unlinked`
 * （写しを消す予約があるあいだは、一覧にある端末にも、`unlinked`。DK-0079）。
 */
export type SyncReply = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly code: 'bad-request' | 'unlinked' };

/** つないだ端末の1つ（DK-0077）。`device` は、端末の保存の名前。`linkedAt` は、つないだ時刻（1970 年からのミリ秒）。 */
export type LinkedDevice = { readonly device: string; readonly linkedAt: number };

/** サーバーの写しを消す予約（DK-0079）。`requestedAt` は、本人が選んだ時刻。`dueAt` は、消す時刻（どちらも、1970 年からのミリ秒）。 */
export type Erasing = { readonly requestedAt: number; readonly dueAt: number };

/** つないだ端末の一覧（つないだ順）と、つないでおける数と、写しを消す予約（無ければ、null。DK-0079）。 */
export type DeviceListing = { readonly devices: readonly LinkedDevice[]; readonly limit: number; readonly erasing: Erasing | null };

/**
 * つなぐ口の答え。`linked`：一覧にある（もう、あったときも）。`full`：一覧が、いっぱいで、足せない。
 * `erasing`：写しを消す予約があるので、足さない（もう一覧にある端末でも。DK-0079）。
 */
export type LinkOutcome = 'linked' | 'full' | 'erasing';

/** 利用者ごとの入れ物のうち、呼ぶ部分（user-store.ts の `UserStore`）。 */
export type UserStoreStub = {
  /**
   * 同期の要求を、1つ渡す。`body` は、受け口が読んだままのバイト（JSON の文字の、UTF-8。値にするのは、入れ物）。
   */
  sync(body: Uint8Array): Promise<SyncReply>;
  /** 端末を、つないだ端末の一覧に足す。 */
  linkDevice(device: string): Promise<LinkOutcome>;
  /** 端末を、つないだ端末の一覧から外す。一覧にあって、外したら、true。 */
  unlinkDevice(device: string): Promise<boolean>;
  /** つないだ端末の一覧と、写しを消す予約。 */
  listDevices(): Promise<DeviceListing>;
  /** 写しを消す予約を置く。もう置いてあれば、何も変えずに、それを返す（DK-0079）。 */
  eraseCopy(): Promise<Erasing>;
  /** 写しを消す予約を取り消す。置いてあって、取り消したら、true。無ければ（もう消したあとも）、false（DK-0079）。 */
  keepCopy(): Promise<boolean>;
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

/**
 * そのアカウントの入れ物。ログインの確かめが作って、覚えた値（`isVerified`）でなければ、投げる。縛りが無ければ、
 * 投げる（確かめられないときは、通さない）。
 */
export function userStore(env: UserBindings | undefined, account: Insider): UserStoreStub {
  if (!isVerified(account)) throw new Error('account is not verified');
  const stores = env?.USER;
  if (stores === undefined) throw new Error('user stores are not bound');
  return stores.get(stores.idFromName(account.id) as never);
}
