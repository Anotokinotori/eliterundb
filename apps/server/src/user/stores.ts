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
// - 管理者が、相手の入れ物を引く道は、別の関数（`userStoreFor`。DK-0080）。受けるのは、入口が、管理の操作の道に渡した印
//   （`Admin`。login/admin.ts）と、相手のアカウントの番号。
//   - 型の確かめが止めるもの：管理者の印の無い値（本人の道のアカウント・パスキーの確かめの前の管理者）。
//   - 動かしたときに止めるもの：入口の、管理者の立場を決める所が、パスキーの確かめが効いている、と決めて作った値
//     （login/admin.ts の `isChecked`）でない値。`as` で、型を名乗らせた値・写して作り直した値・パスキーの確かめの前の
//     管理者の値。ここで見て、投げる（入れ物の束を、引かない）。
//   - 止めないもの：相手の番号が、ある人の番号か（見るのは、呼ぶ側。admin/copies.ts が、共有のデータで見てから、入れ物の口を
//     呼ぶ）。ここを通さない書き方と、わざと、守りを越えるコード（上と同じ）。
//   - 返すのは、管理者が呼べる口だけ（一覧・外す・写しを消す予約を置く・取り消す・同期を止める・戻す・写しの様子を見る・前の時点に
//     戻す・その復元の一覧）。同期の要求と、つなぐ口は、返さない。同期を止める・戻す口（DK-0081）と、写しを戻す口（DK-0094）は、逆に、
//     本人の道が受け取る型（`OwnStore`）に、無い。
// - 本人の道も、管理者の道も、呼ぶたびに、呼ぶ側（Worker）が読んだ、止める物から作った答えを、入れ物に渡す（`HaltSeen`）。
//   入れ物は、それと、自分に渡された `HALT` の、どちらかで、本人が予約を取り消すのに通る道の、どれかが止まっているか、分からなければ、
//   消さない（user-store.ts）。
// - 退会の期限が来た人の入れ物を消す道は、もう1つの、別の関数（`userStoreOfLeaving`。DK-0082）。受けるのは、期限の来た予約に、
//   消し始めた印を付けた所（account/withdrawal.ts の `takeDue`）が作った値だけ。動かしたときにも、その値そのものか（`isLeaving`）を見て、
//   違えば、投げる。返すのは、入れ物ごと消す口だけ（ほかの2つの関数が返す型には、この口は、無い）。呼ぶのは、時刻で動く処理
//   （scheduled.ts）だけ。止める切り替えは、呼ぶ側が、始める前に見る。
// - 写しを消す予約を置く・取り消す口は、本人の道のものも、管理者の道のものも、切ったもの・消したものの記録（recovery/cuts.ts。DK-0083）を
//   添えて、入れ物を呼ぶ（下の `copyCalls`）。入れ物そのものは、記録を知らない。
import type { DeviceTraits } from '@eliterundb/api-contract';
import { CANCELLING_AS, isLeaving, type Leaving } from '../account/withdrawal.ts';
import { type DeclaredList, type Halting, haltsAny, type Reading, type Stops } from '../halt.ts';
import { type Admin, isChecked } from '../login/admin.ts';
import type { Insider } from '../login/admit.ts';
import { isVerified } from '../login/session.ts';
import { type CopyOutcome, type CopyRestore, copyRestoresOf, type CutBindings, dropCut, mustNote } from '../recovery/cuts.ts';
import { type StopBindings, stopsOf } from '../stops.ts';
import type { RewindRefusal, RewindTarget } from './rewind.ts';

/**
 * 同期の要求への、入れ物の答え（DK-0076・DK-0077）。`text` は、同期の答え（`SyncResponse`）の、JSON の文字。
 * 受けなかったときは、断りの名前：読めない・形に合わなければ `bad-request`、その端末が、つないだ端末の一覧に無ければ `unlinked`
 * （写しを消す予約があるあいだは、一覧にある端末にも、`unlinked`。DK-0079）。一覧にある端末でも、管理者が、その人の同期を
 * 止めているあいだは、`sync-held`（DK-0081）。
 */
export type SyncReply = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly code: 'bad-request' | 'unlinked' | 'sync-held' };

/** つないだ端末の1つ（DK-0077）。`device` は、端末の保存の名前。`linkedAt` は、つないだ時刻（1970 年からのミリ秒）。`traits` は、端末が言った手がかり（分からなければ、無い。DK-0180）。 */
export type LinkedDevice = { readonly device: string; readonly linkedAt: number; readonly traits?: DeviceTraits };

/** サーバーの写しを消す予約（DK-0079）。`requestedAt` は、予約を置いた時刻（本人か、管理者が選んだ時。DK-0080）。`dueAt` は、消す時刻（どちらも、1970 年からのミリ秒）。 */
export type Erasing = { readonly requestedAt: number; readonly dueAt: number };

/**
 * つないだ端末の一覧（つないだ順）と、つないでおける数と、写しを消す予約（無ければ、null。DK-0079）と、管理者が、その人の同期を
 * 止めた時刻（1970 年からのミリ秒。止めていなければ、null。DK-0081）。
 */
export type DeviceListing = { readonly devices: readonly LinkedDevice[]; readonly limit: number; readonly erasing: Erasing | null; readonly heldSince: number | null };

/**
 * つなぐ口の答え。`linked`：一覧にある（もう、あったときも）。`full`：一覧が、いっぱいで、足せない。
 * `erasing`：写しを消す予約があるので、足さない（もう一覧にある端末でも。DK-0079）。
 */
export type LinkOutcome = 'linked' | 'full' | 'erasing';

/**
 * 本人が、写しを消す予約を取り消すのに通る道の、名乗り（DK-0079）：取り消す道（api.ts の `POST /sync/copy/keep`）と、退会の予約を
 * 取り消すのに通る道（account/withdrawal.ts の `CANCELLING_AS`。ログインし直す道も、ここに入る）。退会の予約がある人は、それを
 * 先に取り消さないと、取り消す道を通れない。ログインが切れた人は、ログインし直さないと、通れない。どれかが、止める切り替えで
 * 止まっているあいだは、退会の予約があるか・ログインが切れているかを見ずに、だれの写しも、消さない（試験が、道と、入れ物を、
 * 値ごとに比べる。api-devices.test.ts）。管理者の道が、取り消せるかは、見ない。
 */
export const ERASING_AS: DeclaredList = [{ feature: 'sync' }, ...CANCELLING_AS];

/**
 * 本人が写しを消す予約を取り消すのに通る道の、どれかが、止まっているか（`all`・`site`・機能 `sync`・`withdrawal`・`login`・`session`・
 * 読めない `HALT`。`later` では、止まらない）。入口（entry.ts）と、同じ決まり（halt.ts）で見る。
 */
export const erasureHalted = (stops: Reading): Halting => haltsAny(stops, ERASING_AS);

/**
 * 入れ物の口を呼ぶ側が見た、`erasureHalted` の答え（DK-0080）：止まっていれば true、動いていれば false、分からなければ null。
 * 入れ物が、期限の来た写しを消すのは、false のときだけ。
 * 本人の道も、渡す：機能 `withdrawal` などだけを止めているあいだ、本人の道（機能 `sync`）は、入口を通る。
 */
export type HaltSeen = { readonly halted: boolean | null };

/** 止める物を読んだ結果から、入れ物に渡す値を作る。 */
export function haltSeenIn(stops: Reading): HaltSeen {
  const halting = erasureHalted(stops);
  return { halted: halting === 'unknown' ? null : halting === 'halted' };
}

/**
 * 写しの様子（中身は、出さない。DK-0094）。`whole`：台帳が読めて、一覧・目次・中身が合い、同じ1件が、1か所だけにあるか。
 * `kinds`：種類ごとの、生きている1件（`live`）・消した印（`gone`）・今のコードの形に合わない1件（`odd`。`live` にも数える）の数。
 * `bytes`：中身の大きさ（保存量に数える大きさ）。`stray`：一覧に無い、はぐれた行の数（害は無い。どこからも読まれない）。
 * `changedAt`：最後に、端末の変更を受けた時刻（覚えている送りの、いちばん新しいもの。無ければ、null）。
 */
export type CopyShape = {
  readonly whole: boolean;
  readonly kinds: Readonly<Record<string, { readonly live: number; readonly gone: number; readonly odd: number }>>;
  readonly bytes: number;
  readonly stray: number;
  readonly changedAt: number | null;
};

/**
 * サーバーの写しの、今の様子（管理者に見せる。中身は、出さない。DK-0094）。`shape`：数と、壊れていないか。`erasedAt`：写しを、最後に消した
 * 時刻（無ければ、null）。`broken`：前の時点に戻った先の写しが、使えないか（使えないあいだ、同期の止めは、外せない）。`last`：この写しに
 * 残っている、いちばん新しい復元の、番号と結果（無ければ、null）。
 */
export type CopyState = { readonly shape: CopyShape; readonly devices: number; readonly erasing: Erasing | null; readonly heldSince: number | null; readonly erasedAt: number | null; readonly broken: boolean; readonly last: { readonly at: number; readonly outcome: CopyOutcome } | null };

/** 前の時点に戻す口の答え。`at`：今回の番号（次に起きるときに、戻る）。断ったら、訳。 */
export type RewindReply = { readonly at: number } | { readonly refused: RewindRefusal };

/** 利用者ごとの入れ物のうち、呼ぶ部分（user-store.ts の `UserStore`）。 */
export type UserStoreStub = {
  /**
   * 同期の要求を、1つ渡す。`body` は、受け口が読んだままのバイト（JSON の文字の、UTF-8。値にするのは、入れ物）。
   */
  sync(body: Uint8Array, seen: HaltSeen): Promise<SyncReply>;
  /** 端末を、つないだ端末の一覧に足す。 */
  linkDevice(device: string, seen: HaltSeen, traits: DeviceTraits | null): Promise<LinkOutcome>;
  /** 端末を、つないだ端末の一覧から外す。一覧にあって、外したら、true。 */
  unlinkDevice(device: string, seen: HaltSeen): Promise<boolean>;
  /** つないだ端末の一覧と、写しを消す予約と、同期を止めた時刻。 */
  listDevices(seen: HaltSeen): Promise<DeviceListing>;
  /** 写しを消す予約を置く。もう置いてあれば、何も変えずに、それを返す（DK-0079）。 */
  eraseCopy(seen: HaltSeen): Promise<Erasing>;
  /** 写しを消す予約を取り消す。置いてあって、取り消したら、true。無ければ（もう消したあとも）、false（DK-0079）。 */
  keepCopy(seen: HaltSeen): Promise<boolean>;
  /** その人の同期を止めて、止めた時刻を返す。もう止めてあれば、何も変えずに、前の時刻を返す（DK-0081）。 */
  holdSync(seen: HaltSeen): Promise<number>;
  /** 止めた同期を戻す。止めてあって、戻したら、true。止めていなければ、false（DK-0081）。写しが使えなければ、外さずに、`broken`（DK-0094）。 */
  releaseSync(seen: HaltSeen): Promise<boolean | 'broken'>;
  /** サーバーの写しの、今の様子（DK-0094）。 */
  copyState(seen: HaltSeen): Promise<CopyState>;
  /**
   * この入れ物だけを、前の時点に戻す（DK-0094）。`floor` は、写しを消すと決めた時刻の記録（無ければ、null）。`at` が返ったら、次に呼ばれた口は、
   * 入れ物を起き直させて、落ちる（引き直して、もう1度呼ぶ）。
   */
  rewindCopy(target: RewindTarget, floor: number | null, seen: HaltSeen): Promise<RewindReply>;
  /** 入れ物ごと消す（表も、表の形の版も、目覚ましも、残さない）。何回呼んでも、同じ（DK-0082）。 */
  wipe(): Promise<void>;
};

/**
 * 本人の道が、自分の入れ物に、呼べる口。どれも、入れ物の同じ名前の口を、呼ぶ側が読んだ、止める物の答えを付けて、呼ぶ。
 * 同期を止める・戻す口（本人が、自分で、止めを外す道を、書けないように。DK-0081）と、入れ物ごと消す口（退会の予約を通らずに、
 * 消す道を、書けないように。DK-0082）は、無い。
 */
export type OwnStore = {
  /** 同期の要求を、1つ渡す（`UserStoreStub` の `sync`）。 */
  sync(body: Uint8Array): Promise<SyncReply>;
  /** 端末を、つないだ端末の一覧に足す。 */
  linkDevice(device: string, traits: DeviceTraits | null): Promise<LinkOutcome>;
  /** 端末を、つないだ端末の一覧から外す。一覧にあって、外したら、true。 */
  unlinkDevice(device: string): Promise<boolean>;
  /** つないだ端末の一覧と、写しを消す予約と、同期を止めた時刻。 */
  listDevices(): Promise<DeviceListing>;
  /** 写しを消す予約を置く。もう置いてあれば、何も変えずに、それを返す。 */
  eraseCopy(): Promise<Erasing>;
  /** 写しを消す予約を取り消す。置いてあって、取り消したら、true。無ければ（もう消したあとも）、false。 */
  keepCopy(): Promise<boolean>;
};

/**
 * 管理者が、相手の入れ物に、呼べる口（DK-0080・DK-0081）。どれも、入れ物の同じ名前の口を、呼ぶ側が読んだ、止める切り替えを付けて、呼ぶ。
 * 同期の要求と、つなぐ口は、無い（管理者は、相手として、同期しない・端末を足さない）。
 */
export type AdminStore = {
  /** つないだ端末の一覧と、写しを消す予約と、同期を止めた時刻。 */
  listDevices(): Promise<DeviceListing>;
  /** 端末を、つないだ端末の一覧から外す。一覧にあって、外したら、true。 */
  unlinkDevice(device: string): Promise<boolean>;
  /** 写しを消す予約を置く。もう置いてあれば、何も変えずに、それを返す。 */
  eraseCopy(): Promise<Erasing>;
  /** 写しを消す予約を取り消す。置いてあって、取り消したら、true。無ければ（もう消したあとも）、false。 */
  keepCopy(): Promise<boolean>;
  /** その人の同期を止めて、止めた時刻を返す。もう止めてあれば、何も変えずに、前の時刻を返す。 */
  holdSync(): Promise<number>;
  /** 止めた同期を戻す。止めてあって、戻したら、true。止めていなければ、false。写しが使えなければ、外さずに、`broken`。 */
  releaseSync(): Promise<boolean | 'broken'>;
  /** サーバーの写しの、今の様子。落ちたら、入れ物を引き直して、もう2回まで、呼ぶ（起き直すときは、1回は、落ちる）。 */
  copyState(): Promise<CopyState>;
  /** この入れ物だけを、前の時点に戻す（`UserStoreStub` の `rewindCopy`）。断る決まりの半分は、呼ぶ側にある（admin/copies.ts）。 */
  rewindCopy(target: RewindTarget, floor: number | null): Promise<RewindReply>;
  /** この入れ物を、前の時点に戻した分（新しい順。記録の入れ物が持つ。DK-0094）。 */
  copyRestores(): Promise<readonly CopyRestore[]>;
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
 * 写しを消す予約の、2つの口。入れ物の口に、切ったもの・消したものの記録を添える（DK-0083）。
 * - 置く：記録が、先。書けなければ、投げて、予約を置かない（もう1度押せば、やり直せる）。もう予約があれば、その予約の時刻で書く
 *   （押した時刻で書くと、取り消しても、記録が残って、その時刻より前へは、写しを戻せなくなる。DK-0095）。
 * - 取り消す：置いてある予約の時刻を、先に読んでおき、取り消せたら、その時刻までの記録を消す。同じときに、別の所から置き直した
 *   予約の記録は、時刻が新しいので、残る（置く2つと、取り消す1つが重なると、残らないことがある。DK-0083）。
 */
function copyCalls(env: CutBindings | undefined, accountId: string, stub: UserStoreStub, seeing: HaltSeen | Promise<HaltSeen>): Pick<OwnStore, 'eraseCopy' | 'keepCopy'> {
  const note = (at: number) => mustNote(env, [{ kind: 'copy-erase', id: accountId, at, until: null }]);
  return {
    eraseCopy: async () => {
      // 時計は、予約を読む前に見る：読んだあとに、別の所から予約が置かれても、記録が、その予約より新しくならない。
      const now = Date.now();
      const seen = await seeing;
      const { erasing } = await stub.listDevices(seen);
      await note(erasing?.requestedAt ?? now);
      const placed = await stub.eraseCopy(seen);
      // 読んだあとに、別の所から取り消されて、新しい予約になった：取り消した側が、上の記録を消したかもしれない。
      if (erasing !== null && placed.requestedAt !== erasing.requestedAt) await note(placed.requestedAt);
      return placed;
    },
    keepCopy: async () => {
      const seen = await seeing;
      const { erasing } = await stub.listDevices(seen);
      const kept = await stub.keepCopy(seen);
      if (kept && erasing !== null) await dropCut(env, 'copy', accountId, erasing.requestedAt);
      return kept;
    },
  };
}

/**
 * そのアカウントの入れ物。ログインの確かめが作って、覚えた値（`isVerified`）でなければ、投げる。縛りが無ければ、
 * 投げる（確かめられないときは、通さない）。返す口は、どれも、`stops`（入口が読んだ、止める物。`c.var.stops`）から作った答えを、入れ物に渡す。
 */
export function userStore(env: (UserBindings & CutBindings) | undefined, account: Insider, stops: Stops): OwnStore {
  if (!isVerified(account)) throw new Error('account is not verified');
  const stores = env?.USER;
  if (stores === undefined) throw new Error('user stores are not bound');
  const stub = stores.get(stores.idFromName(account.id) as never);
  const seen = haltSeenIn(stops);
  return {
    sync: (body) => stub.sync(body, seen),
    linkDevice: (device, traits) => stub.linkDevice(device, seen, traits),
    unlinkDevice: (device) => stub.unlinkDevice(device, seen),
    listDevices: () => stub.listDevices(seen),
    ...copyCalls(env, account.id, stub, seen),
  };
}

/**
 * 管理者が、相手の入れ物を引く（DK-0080）。`by` が、パスキーの確かめが効いている、と入口が決めて作った値（`isChecked`）で
 * なければ、投げる。`accountId` は、相手のアカウントの番号（入れ物の名前）。その番号の人が、いるかは、見ない（呼ぶ側が、
 * 先に見る。無い番号で、返した口を呼ぶと、中身の無い入れ物が出来る）。縛りが無ければ、投げる。
 * 管理の道では、入口が、ボタンの分を読まないので、ここで1度読んで、返す口の、どれもが、それを入れ物に渡す。
 */
export function userStoreFor(env: (UserBindings & CutBindings & StopBindings) | undefined, by: Admin, accountId: string): AdminStore {
  if (!isChecked(by)) throw new Error('admin is not checked');
  const stores = env?.USER;
  if (stores === undefined) throw new Error('user stores are not bound');
  const id = stores.idFromName(accountId);
  const stub = stores.get(id as never);
  const seeing = stopsOf(env).then(haltSeenIn);
  const copyState = async (left: number): Promise<CopyState> => {
    try {
      return await stores.get(id as never).copyState(await seeing);
    } catch (error) {
      if (left === 0) throw error;
      return copyState(left - 1);
    }
  };
  return {
    listDevices: async () => stub.listDevices(await seeing),
    unlinkDevice: async (device) => stub.unlinkDevice(device, await seeing),
    ...copyCalls(env, accountId, stub, seeing),
    holdSync: async () => stub.holdSync(await seeing),
    releaseSync: async () => stub.releaseSync(await seeing),
    copyState: () => copyState(2),
    rewindCopy: async (target, floor) => stub.rewindCopy(target, floor, await seeing),
    copyRestores: () => copyRestoresOf(env, String(id)),
  };
}

/** 退会の期限が来た人の入れ物に、呼べる口（DK-0082）。 */
export type LeavingStore = Pick<UserStoreStub, 'wipe'>;

/**
 * 退会の期限が来て、消し始めた人の入れ物（DK-0082）。`leaving` が、`takeDue` の作った値（`isLeaving`）でなければ、投げる。
 * 縛りが無ければ、投げる。入れ物を、1度も使ったことの無い人でも、返した口を呼べる（そのときだけ出来て、すぐに消える）。
 */
export function userStoreOfLeaving(env: UserBindings | undefined, leaving: Leaving): LeavingStore {
  if (!isLeaving(leaving)) throw new Error('the withdrawal was not taken');
  const stores = env?.USER;
  if (stores === undefined) throw new Error('user stores are not bound');
  const stub = stores.get(stores.idFromName(leaving.id) as never);
  return { wipe: () => stub.wipe() };
}
