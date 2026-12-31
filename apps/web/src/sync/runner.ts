// 端末の側で、同期を回す仕掛け（DK-0058）。
//
// 入れ物（`DeviceStore`。DK-0057）の `outgoing` → 通信 → `incoming` を、送るものも、受け取る続きも無くなるまで、くり返す。
// 何が残り、何が負けるかは、決めない（`@eliterundb/sync` の決まりを、入れ物が当てる）。ここが決めるのは、いつ・だれが・どれだけ、やりとりするか。
// - 回すのは、同じ保存を開いているタブのうち、1つだけ（`hold`。DK-0005）。ほかのタブは、順番を待つ。
//   画面に出ているタブに、やりとりの用ができたら、そのタブが、持ち主を引き取る（裏に回って、ブラウザに止められたタブが、順番を握ったままにしない）。
// - 始めるのは、`start`。いつ呼んでよいかは、DATA-DEC-0004 に従う（呼ぶ側が、守る）。
// - きっかけ：始めたとき・手元で書いたとき（`poke`）・画面に戻った、つながったとき（`wake`）・失敗のあとの待ち。時計で、定期には回さない。
//   本人が「今すぐ試す」を選んだとき（`retry`）は、どの待ちも、待たない。
// - 計測中は、止められる（`pause`。飛んでいる通信も、やめる）。止めていた分は、`resume` のあとで、片付ける。
// - サーバーが「上限」と答えたら、その回りでは、もう送らない（受け取る続きは、受け取る）。
// - サーバーが言った待ちと、進まない1回りのあとの待ち・最後に済んだ時刻は、入れ物に覚える（どのタブでも、読み込み直しても、同じ）。
// - 進まない1回りは、やめて、長く待つ（同じ要求が、3回続くことになった・往復の数が、上限に達した。サーバーか、ここの誤りなので、待っても、すぐには直らない）。
// 通信・時計・タブを1つにする仕掛け・タブのあいだの知らせは、外から渡す（試験は、模型のサーバーと、にせの時計を渡す）。
import type { SyncRequest } from '@eliterundb/sync';
import type { DeviceStore } from '../store/sync-store.ts';

/**
 * 通信の結果。HTTP の答えを、どれに当てるかは、通信を作る側（transport.ts。DK-0076）が決める。
 * - `answer`：サーバーの答え。`body` は、形の確かめの前の値（確かめるのは、入れ物）。
 * - `offline`：届かなかった（圏外・時間切れ・サーバーの不調）。間隔を伸ばしながら、やり直す。
 * - `busy`：サーバーが、今は受けない（その日の枠が尽きた・要求が続きすぎた、など）。`retryAfterMs` は、サーバーが言った待ち時間（無ければ null）。
 *   数でない値（NaN・無限）は、言われなかったものとして扱う。
 * - `rejected`：サーバーが、この要求を、受け取らずに断った（読めない・大きすぎる、など。同じ要求を送り直しても、通らない）。
 *   進まない1回りと同じに、長く待つ（サーバーか、ここの誤りなので、待っても、すぐには直らない）。
 * - `signed-out`：ログインが切れている。本人が、ログインし直すまで、止まる。
 * - `not-admitted`：ログインはしているが、入室を許可されていない（取り消された）。止まる。
 * - `suspended`：利用を、止められている。止まる（期限のある止めが、期限で解けても、`start` し直すまで、試さない）。
 * - `withdrawing`：退会の予約がある（DK-0082）。止まる（取り消されても、`start` し直すまで、試さない）。
 * - `unlinked`：この端末は、もう、つながれていない（写しを消した・外された）。止まる。
 * - `sync-held`：管理者が、この人の同期を止めている（DK-0081）。止まる（戻されても、`start` し直すまで、試さない）。
 */
export type Reply =
  | { readonly type: 'answer'; readonly body: unknown }
  | { readonly type: 'offline' }
  | { readonly type: 'busy'; readonly retryAfterMs: number | null }
  | { readonly type: 'rejected' }
  | { readonly type: 'signed-out' }
  | { readonly type: 'not-admitted' }
  | { readonly type: 'suspended' }
  | { readonly type: 'withdrawing' }
  | { readonly type: 'unlinked' }
  | { readonly type: 'sync-held' };

/**
 * サーバーへ、要求を1つ送る。`signal` が切られたら、やめる。投げた例外は、`offline` として扱う。
 * 切ったあとは、仕掛けは、終わるのを待たず、結果も使わない（通信が、`signal` に従わなくても、止める・やめる・引き渡すは、進む）。
 */
export type Transport = (request: SyncRequest, signal: AbortSignal) => Promise<Reply>;

/**
 * `work` を、この保存の、ただ1つの持ち主として走らせる。`work` が終わったら、次のタブに渡る。
 * - `take` が偽：持てるまで、待つ。`signal` が切られたら、待つのをやめて、失敗で終わる（走り始めたあとは、切っても、何も起きない）。
 * - `take` が真：待たずに、今の持ち主から、取り上げる。
 * 持っているあいだに、ほかのタブに取り上げられたら、失敗で終わる（`work` は、走り続ける。止めるのは、取り上げられた側）。
 */
export type Hold = (work: () => Promise<void>, signal: AbortSignal, take: boolean) => Promise<void>;

/** ほかのタブへ、「手元で書いた」と知らせる道。自分が鳴らしたものは、自分には聞こえない。 */
export interface Bell {
  ring(): void;
  /** 聞き始める。返す関数で、やめる。 */
  listen(heard: () => void): () => void;
}

/** 時計。`after` は、`ms` ミリ秒あとに `run` を呼ぶ。返す関数で、取り消す。 */
export interface Clock {
  now(): number;
  after(ms: number, run: () => void): () => void;
}

/**
 * 画面に出すための、様子。
 * - `stopped`：回していない（同期を選んでいない・止めた）。
 * - `standby`：ほかのタブが、回している（順番を待っている）。画面に出ているタブは、用ができたときに、持ち主を引き取るので、長くは続かない。
 * - `ready`：待機。`syncedAt` は、この回（`start` から）で、最後に、1回りが済んだ時刻（まだなら null）。
 *   読み込み直しても・どのタブでも、変わらない時刻は、入れ物の `state()` で読む（AUTH-DEC-0008 の画面は、そちら）。
 * - `syncing`：やりとり中。
 * - `paused`：止めてある（計測中）。持ち主でなくても、止めてあれば、こう出す。
 * - `retrying`：失敗した。`at` に、やり直す。`offline`：届かなかった。`busy`：サーバーが、今は受けない。
 *   `stalled`：答えを使えなかった・1回りが進まなかった・サーバーが、要求を、受け取らずに断った。`store`：端末の保存を、読み書きできなかった。
 *   `busy` と、進まなかった1回り・受け取らずに断られた要求は、`at` まで、どのきっかけでも試さない（止めて、戻しても・読み込み直しても・ほかのタブでも。入れ物に覚える）。
 *   待たずに試すのは、本人が選んだとき（`retry`）だけ。
 *   ほかは、画面に戻った・つながった、で、すぐに試す。
 * - `blocked`：本人か、時が、片付けるまで、進まない。`quota`：保存量の上限（消せば、空く）。`unreadable`：サーバーの中身を、この画面が読めない。
 *   `reload`：画面が古い（読み込み直す）。`signed-out`：ログインが切れた。`not-admitted`：入室を許可されていない。
 *   `suspended`：利用を、止められている。`withdrawing`：退会の予約がある。`unlinked`：この端末は、もう、つながれていない。`sync-held`：同期を、止められている。
 *   `quota` と `unreadable` は、次のきっかけで、もう一度試す。あとの7つは、`start` し直すまで、試さない。
 *
 * 手元にだけあって、まだ届いていないものがあるか（DATA-DEC-0013 の知らせ）は、ここではなく、入れ物の `unsent`（その1件の数）で見る
 * （どの様子でも、どのタブでも、同じ答えになる）。
 */
export type SyncStatus =
  | { readonly state: 'stopped' | 'standby' | 'syncing' | 'paused' }
  | { readonly state: 'ready'; readonly syncedAt: number | null }
  | { readonly state: 'retrying'; readonly why: 'offline' | 'busy' | 'stalled' | 'store'; readonly at: number }
  | { readonly state: 'blocked'; readonly why: 'quota' | 'unreadable' | 'reload' | 'signed-out' | 'not-admitted' | 'suspended' | 'withdrawing' | 'unlinked' | 'sync-held' };

type RetryWhy = Extract<SyncStatus, { state: 'retrying' }>['why'];
type BlockWhy = Extract<SyncStatus, { state: 'blocked' }>['why'];

/**
 * 1回りの終わり方。
 * - `rested`：終わった（済んだ・進まない理由が分かった）。様子は、もう出してある。
 * - `failed`：失敗した。待って、やり直す。`until` は、決まった時刻（その時刻までは、どのきっかけでも、試さない）。
 *   null なら、間隔を伸ばしながら、やり直す。
 * - `dropped`：途中で、止められた・やめた。何もしない。
 */
type Ending =
  | { readonly type: 'rested' | 'dropped' }
  | { readonly type: 'failed'; readonly why: RetryWhy; readonly until: number | null };

const RESTED: Ending = { type: 'rested' };
const DROPPED: Ending = { type: 'dropped' };

/**
 * 間隔と上限（DK-0058。どれも、根拠の無い決め。実際の使われ方を見て、見直す）。
 * - `pokeDelayMs`：手元で書いてから、送るまでの待ち（続けて書いた分を、1回にまとめる）。最初の1回から数える（書き続けても、延びない）。
 * - `wakeGapMs`：画面に戻った・つながった、で受け取りに行くのは、前の1回りが終わってから、これだけ経っているときだけ。
 * - `retryFirstMs`・`retryMaxMs`：失敗のあとの待ち。失敗が続くたびに、2倍（上限まで）。`retryJitter` の割合で、前後にずらす。
 * - `busyWaitMs`：サーバーが「今は受けない」と答えて、待ち時間を言わなかったときの待ち。言ったときは、`busyMinMs` から `busyMaxMs` に収める。
 * - `roundsMax`：1回りの、往復の数の上限。
 * - `stuckWaitMs`：進まない1回り（同じ要求が、3回続くことになった・往復の数が、上限に達した）と、受け取らずに断られた要求のあとの待ち。
 */
export const RUNNER_TIMING = {
  pokeDelayMs: 2_000,
  wakeGapMs: 5 * 60_000,
  retryFirstMs: 5_000,
  retryMaxMs: 5 * 60_000,
  retryJitter: 0.2,
  busyWaitMs: 15 * 60_000,
  busyMinMs: 60_000,
  busyMaxMs: 6 * 60 * 60_000,
  roundsMax: 600,
  stuckWaitMs: 6 * 60 * 60_000,
} as const;

export interface SyncRunnerOptions {
  readonly store: Pick<DeviceStore, 'outgoing' | 'incoming' | 'state' | 'settle'>;
  readonly transport: Transport;
  readonly hold: Hold;
  readonly bell: Bell;
  readonly clock: Clock;
  /** 0 以上 1 未満の、でたらめな数（待ちを、ずらす）。 */
  readonly random?: () => number;
  /** このタブが、画面に出ているか。渡さなければ、`document.visibilityState` で見る。 */
  readonly visible?: () => boolean;
}

/** 順番に並んだ、1回分（待っているあいだと、持っているあいだ）。 */
interface Turn {
  /** 並ぶのを、やめる。 */
  readonly cancel: AbortController;
  /** 持ち主を、降りる。 */
  readonly release: () => void;
  /** 取り上げる形で、並んだか。 */
  readonly take: boolean;
}

/** `start` から `stop` までの、1回分。 */
interface Session {
  /** 今の順番（並んでいなければ null）。 */
  turn: Turn | null;
  /** この保存の、持ち主になっているか。 */
  leading: boolean;
  /** `start` し直すまで、試さない理由（無ければ null）。こうなったら、持ち主を降りる（ほかのタブが、試せる）。 */
  halted: BlockWhy | null;
  /** 飛んでいる通信。 */
  flight: AbortController | null;
  /** 予定した、次の1回りの取り消しと、その時刻。 */
  timer: { readonly cancel: () => void; readonly at: number } | null;
  /** 回っている最中の、1回り。 */
  running: Promise<void> | null;
  /** 回っている最中に、きっかけが来た。 */
  again: boolean;
  /** 続けて失敗した数。 */
  failures: number;
  /** 本人が「今すぐ試す」を選んだ。次の1回りは、入れ物に残っている待ちを、見ない（その1回りで、消す）。 */
  forced: boolean;
  /**
   * 決まった時刻までの待ち（サーバーが、今は受けない・1回りが、進まなかった）。その時刻までは、どのきっかけでも、回さない。
   * 正本は、入れ物の覚え（`state()`）。これは、持ち主でいるあいだの、写し（予定と、様子を、待たずに決めるため）。
   * 次の1回りを始めるときと、持ち主になったときに、消す（1回りの頭で、入れ物から、読み直す）。
   */
  held: { readonly why: RetryWhy; readonly until: number } | null;
  /** 最後に、1回りが済んだ時刻。 */
  syncedAt: number | null;
  /** 最後に、1回りが終わった時刻（済んでいなくても）。 */
  restedAt: number | null;
  /** 最後の1回りが、どう終わったか（待機のあいだ・止めて、戻したあとに出す様子）。 */
  rest: Extract<SyncStatus, { state: 'ready' | 'blocked' }>;
  /** 知らせを聞くのを、やめる。 */
  deaf: () => void;
}

export class SyncRunner {
  readonly #store: Pick<DeviceStore, 'outgoing' | 'incoming' | 'state' | 'settle'>;
  readonly #transport: Transport;
  readonly #hold: Hold;
  readonly #bell: Bell;
  readonly #clock: Clock;
  readonly #random: () => number;
  readonly #visible: () => boolean;
  readonly #listeners = new Set<(status: SyncStatus) => void>();
  #status: SyncStatus = { state: 'stopped' };
  /** 止めてあるか（計測中）。`start`・`stop` をまたいで、`resume` するまで、続く。 */
  #paused = false;
  #session: Session | null = null;

  constructor(options: SyncRunnerOptions) {
    this.#store = options.store;
    this.#transport = options.transport;
    this.#hold = options.hold;
    this.#bell = options.bell;
    this.#clock = options.clock;
    this.#random = options.random ?? Math.random;
    this.#visible = options.visible ?? (() => globalThis.document?.visibilityState !== 'hidden');
  }

  /** 今の様子。 */
  status(): SyncStatus {
    return this.#status;
  }

  /** 様子が変わるたびに、呼ぶ。返す関数で、やめる。 */
  subscribe(listener: (status: SyncStatus) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /**
   * 回し始める（いつ呼んでよいかは、DATA-DEC-0004）。もう始めていたら、何もしない（止まっていたら、始め直す）。
   * 持ち主になれたら、すぐに、1回りする。画面に出ているタブは、今の持ち主から、引き取る。裏のタブは、ほかのタブが持っているあいだ、待つ。
   */
  start(): void {
    const current = this.#session;
    if (current !== null) {
      // 止まった理由（ログインが切れた、など）が片付いたあとの、始め直し。
      if (current.halted === null) return;
      this.#end(current);
    }
    const session: Session = {
      turn: null,
      leading: false,
      halted: null,
      flight: null,
      timer: null,
      running: null,
      again: false,
      failures: 0,
      forced: false,
      held: null,
      syncedAt: null,
      restedAt: null,
      rest: { state: 'ready', syncedAt: null },
      deaf: () => {},
    };
    this.#session = session;
    // 裏のタブで書いた、という知らせ。聞いて動くのは、持ち主だけ。
    session.deaf = this.#bell.listen(() => {
      this.#poked(session);
    });
    // 待っているあいだの様子（止めてあれば、paused）。
    this.#show(session);
    // 止めてあるあいだは、引き取らない（待つだけ。持ち主になっても、`resume` するまで、回さない）。
    this.#queue(session, !this.#paused && this.#visible(), 0);
  }

  /** 回すのを、やめる。飛んでいる通信も、やめる。回っている最中の書き込みが終わったら、済む。 */
  async stop(): Promise<void> {
    const session = this.#session;
    if (session === null) return;
    this.#end(session);
    await session.running;
  }

  /**
   * 手元で、書いた・消した。少し待って、送る。
   * 持ち主でなければ、画面に出ているタブは、持ち主を引き取って、同じだけ待って、送る。裏のタブは、持ち主のタブに知らせる。
   */
  poke(): void {
    const session = this.#session;
    if (session === null) return;
    if (session.leading) this.#poked(session);
    // 引き取れないタブ（裏・止めてある・止まった）は、持ち主のタブに知らせる。
    else if (!this.#claim(session, RUNNER_TIMING.pokeDelayMs)) this.#bell.ring();
  }

  /**
   * 画面に戻った・つながった。前の1回りから、間が空いていれば、受け取りに行く。待っている、やり直しは、すぐに試す
   * （決まった時刻までの待ちは、その時刻を待つ）。回っている最中は、何もしない。
   * 持ち主でなければ、画面に出ているタブは、持ち主を引き取る（引き取ったら、すぐに、1回りする）。裏のタブは、何もしない。
   */
  wake(): void {
    const session = this.#session;
    if (session === null) return;
    if (session.leading) this.#woken(session);
    else this.#claim(session, 0);
  }

  /**
   * 本人が「今すぐ試す」を選んだ。やり直しの待ちも、決まった時刻までの待ちも、待たずに、1回りする。
   * 回っている最中なら、その1回りが、どう終わっても、続けて、もう1回りする
   * （その1回りが、まだ、要求を出す前で、入れ物の覚えを読んでいる所なら、その1回りが、待ちを見ずに試す。もう1回りは、足さない）。
   * 持ち主でなければ、画面に出ているタブは、持ち主を引き取る（もう、引き取っている最中なら、その引き取りの待ちのあと。長くて `pokeDelayMs`）。
   * 止めてあるあいだと、止まったあと（`start` し直すまで）は、何もしない。選んだあとで、1回りを始める前に、止められたら、戻したときに、その1回りをする。
   * 本人の操作にだけ、つなぐ（時計や、画面の出入りからは、呼ばない。待ちは、要求を出し続けないためにある）。
   */
  retry(): void {
    const session = this.#session;
    if (session === null || this.#paused || session.halted !== null) return;
    if (session.leading) {
      session.forced = true;
      session.held = null;
      this.#plan(session, 0);
    } else if (this.#claim(session, 0)) session.forced = true;
  }

  /**
   * 止める（計測中）。次の往復を始めない。飛んでいる通信も、やめる（その送りは、あとで、同じ番号で送り直す）。
   * 始める前に呼んでも、効く。`start`・`stop` をしても、`resume` するまで、止めたまま。
   */
  pause(): void {
    if (this.#paused) return;
    this.#paused = true;
    const session = this.#session;
    if (session === null) return;
    this.#unplan(session);
    session.flight?.abort();
    this.#show(session);
  }

  /** 止めたのを、戻す。止めていた分を、すぐに片付ける（決まった時刻までの待ちは、その時刻を待つ）。 */
  resume(): void {
    if (!this.#paused) return;
    this.#paused = false;
    const session = this.#session;
    if (session === null) return;
    // 止める前の1回りが、まだ、端末に書いている最中なら、その1回りが、そのまま続く。
    if (session.leading && session.running !== null) this.#set({ state: 'syncing' });
    else this.#show(session);
    if (session.leading) this.#plan(session, 0);
    else this.#claim(session, 0);
  }

  // ---- 順番 ----

  /** 順番に並ぶ（`take` なら、今の持ち主から、取り上げる）。前の順番は、やめる。持ち主になったら、`delay` ミリ秒あとに、1回りする。 */
  #queue(session: Session, take: boolean, delay: number): void {
    this.#leave(session);
    const cancel = new AbortController();
    let release = (): void => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const turn: Turn = { cancel, release, take };
    session.turn = turn;
    void this.#hold(
      async () => {
        // 待っているあいだに、やめた・並び直した。すぐに、次のタブに渡す。
        if (session.turn !== turn) return;
        session.leading = true;
        // 待っているあいだに、ほかのタブが、済ませた・待ちを決めた、かもしれない。写しは捨てて、1回りの頭で、入れ物から読む。
        session.held = null;
        this.#show(session);
        this.#plan(session, delay);
        await released;
        // 回っている最中の1回りが、入れ物を書き終えるまで、次のタブに渡さない。
        await session.running;
      },
      cancel.signal,
      take,
    ).catch((error: unknown) => {
      // もう、この順番ではない（やめた・並び直した）。
      if (session.turn !== turn) return;
      // 持ち主だったなら、ほかのタブに、取り上げられた。Safari の仕組みでは、取り上げられた断り（AbortError）が、持った知らせより先に届くことがある。
      // ほかの断りが、持つ前に来たなら、タブを1つにする仕掛けが、使えない（回さない）。
      if (session.leading || (error instanceof DOMException && error.name === 'AbortError')) this.#lost(session);
      else this.#end(session);
    });
  }

  /** 今の順番を、やめる（待っていれば、並ぶのをやめる。持っていれば、降りる）。 */
  #leave(session: Session): void {
    const turn = session.turn;
    if (turn === null) return;
    session.turn = null;
    session.leading = false;
    turn.cancel.abort();
    turn.release();
  }

  /**
   * 持ち主でないタブに、やりとりの用ができた。画面に出ていれば、持ち主を引き取る（引き取ったか、引き取っている最中なら、真）。
   * 止めてあるあいだは、引き取らない。引き取ったら、`delay` ミリ秒あとに、1回りする（引き取っている最中に、もう1回呼ばれても、先の `delay` のまま）。
   */
  #claim(session: Session, delay: number): boolean {
    if (this.#paused || session.halted !== null || !this.#visible()) return false;
    if (session.turn === null || !session.turn.take) this.#queue(session, true, delay);
    return true;
  }

  /** 持ち主を、ほかのタブに取り上げられた。やりかけを、やめて、順番に並び直す（飛んでいた送りは、次の持ち主が、同じ番号で送り直す）。 */
  #lost(session: Session): void {
    this.#unplan(session);
    session.flight?.abort();
    // 「今すぐ試す」は、持ち主でいるあいだの話（戻ったときに、待ちを破らない）。
    session.forced = false;
    this.#queue(session, false, 0);
    this.#show(session);
  }

  // ---- きっかけ ----

  #poked(session: Session): void {
    // やり直しを待っているあいだは、その時刻を待つ（書くたびに、失敗した要求を、出し直さない）。
    if (this.#status.state === 'retrying') return;
    this.#plan(session, RUNNER_TIMING.pokeDelayMs);
  }

  #woken(session: Session): void {
    // 回っている最中は、今、受け取りに行っている（終わったあとで、もう1回りは、しない）。
    if (session.running !== null) return;
    if (this.#status.state === 'retrying') {
      // つながったかもしれないので、すぐに試す（決まった時刻までの待ちは、`#plan` が、その時刻まで延ばす）。
      this.#plan(session, 0);
      return;
    }
    const since = session.restedAt === null ? Infinity : this.#clock.now() - session.restedAt;
    if (since >= RUNNER_TIMING.wakeGapMs) this.#plan(session, 0);
  }

  // ---- 予定 ----

  /** 回してよいか。 */
  #may(session: Session): boolean {
    return this.#session === session && session.leading && !this.#paused && session.halted === null;
  }

  /**
   * `ms` ミリ秒あとに、1回りする。もっと早い予定があれば、そのまま。回っている最中なら、終わったあとで、もう1回りする。
   * 決まった時刻までの待ち（`held`）があれば、その時刻より早くは、しない。
   */
  #plan(session: Session, ms: number): void {
    if (!this.#may(session)) return;
    if (session.running !== null) {
      session.again = true;
      return;
    }
    const now = this.#clock.now();
    const at = Math.max(now + ms, session.held?.until ?? 0);
    if (session.timer !== null) {
      if (session.timer.at <= at) return;
      session.timer.cancel();
    }
    const cancel = this.#clock.after(at - now, () => {
      session.timer = null;
      this.#run(session);
    });
    session.timer = { cancel, at };
  }

  #unplan(session: Session): void {
    session.timer?.cancel();
    session.timer = null;
  }

  #run(session: Session): void {
    if (!this.#may(session) || session.running !== null) return;
    session.again = false;
    session.held = null;
    session.running = this.#cycle(session)
      // 入れ物が、読み書きできなかった。
      .catch((): Ending => ({ type: 'failed', why: 'store', until: null }))
      .then((ending) => {
        session.running = null;
        const again = session.again;
        session.again = false;
        if (ending.type === 'failed') {
          // 止められていたら、待ちを予定しない（戻したときに、すぐ試す）。
          if (!this.#may(session)) return;
          // 回っている最中に、本人が「今すぐ試す」を選んでいた。待たずに、もう1回りする（その1回りが、待ちを見ない）。
          if (session.forced) this.#plan(session, 0);
          else this.#retry(session, ending.why, ending.until);
        } else if (again) {
          // 回っている最中に、きっかけが来た（手元で書いた・止めたあとで、戻した）。
          this.#plan(session, 0);
        }
      });
  }

  // ---- 1回り ----

  /** 送るものも、受け取る続きも無くなるまで、往復する。最初の往復は、送るものが無くても、する（受け取りに行く）。 */
  async #cycle(session: Session): Promise<Ending> {
    // 前の回・ほかのタブが決めた待ちが、まだ残っていれば、要求を出さずに、その時刻まで待つ。
    const state = await this.#store.state();
    if (!this.#may(session)) return DROPPED;
    if (session.forced) {
      // 本人が「今すぐ試す」を選んだ。残っている待ちは、この1回りだけ、見ない。
      // 済めば、消える。決まった時刻までの待ちで終われば、書き換わる。ほかの終わり方では、残って、次の1回りが、守る。
      session.forced = false;
    } else {
      const held = state.held;
      const ahead = held === null ? 0 : held.until - this.#clock.now();
      // いちばん長い待ちより先の時刻は、信じない（端末の時計が、狂っていた・戻された）。待たずに、試す。
      if (held !== null && ahead > 0 && ahead <= LONGEST_HOLD_MS) return { type: 'failed', why: held.why, until: held.until };
    }
    let pushing = true;
    let more = false;
    let quota = false;
    // 前の往復の要求と、同じ要求が、続いた数。
    let asked: string | null = null;
    let repeats = 0;
    for (let round = 0; ; round += 1) {
      if (!this.#may(session)) return DROPPED;
      const request = await this.#store.outgoing(pushing, this.#clock.now());
      if (!this.#may(session)) return DROPPED;
      if (round > 0 && !more && request.changes.length === 0) break;
      // 往復の数が、上限に達したのに、まだ、続きがある（ちょうど上限で終わった1回りは、上の行で、済んでいる）。
      if (round >= RUNNER_TIMING.roundsMax) return this.#held('stalled', RUNNER_TIMING.stuckWaitMs);
      // 答えを使ったのに、同じ要求が、3回続くことになった（進んでいない）。3回めは、出さない。
      // 1回は、出し直す（タブを1つにする仕掛けが無い環境で、ほかのタブが、台帳を、受け取り直しの最初に戻すと、正しい動きでも、同じ要求が、2回続きうる）。
      const asking = JSON.stringify(request);
      repeats = asking === asked ? repeats + 1 : 0;
      asked = asking;
      if (repeats >= 2) return this.#held('stalled', RUNNER_TIMING.stuckWaitMs);
      this.#set({ state: 'syncing' });
      // 様子の聞き手が、その場で、止めた・やめた。
      if (!this.#may(session)) return DROPPED;

      const flight = new AbortController();
      session.flight = flight;
      // 通信が投げた例外（すぐに投げたものも）は、届かなかった、として扱う。
      const sent = Promise.resolve()
        .then(() => this.#transport(request, flight.signal))
        .catch((): Reply => ({ type: 'offline' }));
      // 切ったら、通信が終わるのを、待たない（`signal` に従わない通信でも、止める・やめる・引き渡すが、進む）。
      const reply = await Promise.race([sent, whenAborted(flight.signal)]);
      session.flight = null;
      // やめた通信の結果は、使わない（止めた・やめた、のあと。様子は、もう、そちらが出している）。
      if (reply === null || !this.#may(session)) return DROPPED;
      if (reply.type === 'busy') return this.#held('busy', busyWait(reply.retryAfterMs));
      if (reply.type === 'offline') return { type: 'failed', why: 'offline', until: null };
      // 受け取らずに断られた。同じ要求を、すぐに送り直しても、通らないので、進まない1回りと同じに、長く待つ。
      if (reply.type === 'rejected') return this.#held('stalled', RUNNER_TIMING.stuckWaitMs);
      // ほかは、いつ通るようになるかが、ここからは、分からない断り（ログインが切れた・入室を許可されていない・止められている・
      // つながれていない）。待って試し直さずに、止まる（期限のある止めは、期限で解けるが、その時刻は、断りに載らない）。
      // 試し直すのは、`start` し直したとき。
      if (reply.type !== 'answer') return this.#halt(session, reply.type);

      const received = await this.#store.incoming(request, reply.body, this.#clock.now());
      // ここから先は、入れ物に書き終えている。止められていても、分かったことは、覚える（戻したときに、出す）。
      if (received.signals.includes('reload')) return this.#halt(session, 'reload');
      if (received.signals.includes('unreadable')) return this.#rested(session, { state: 'blocked', why: 'unreadable' });
      if (!received.used) return { type: 'failed', why: 'stalled', until: null };
      if (received.signals.includes('quota')) {
        quota = true;
        pushing = false;
      }
      more = received.more;
    }
    session.failures = 0;
    session.syncedAt = this.#clock.now();
    // 済んだ時刻を覚え、待ちを消す（ほかのタブが決めた待ちも。もう、済んだ）。
    await this.#note({ syncedAt: session.syncedAt, held: null });
    return this.#rested(session, quota ? { state: 'blocked', why: 'quota' } : { state: 'ready', syncedAt: session.syncedAt });
  }

  /** 決まった時刻まで、待つ。入れ物に覚えてから（読み込み直しても・ほかのタブでも、その時刻まで、試さない）、失敗として終わる。 */
  async #held(why: 'busy' | 'stalled', wait: number): Promise<Ending> {
    const until = this.#clock.now() + wait;
    await this.#note({ held: { why, until } });
    return { type: 'failed', why, until };
  }

  /**
   * 入れ物に、覚えを書く。書けなくても、1回りの結果は、変えない（`console.error` に出す）。
   * 待ちを書けなかったときも、このタブは、その時刻まで待つ（保存に書けないあいだに、待たずに、出し続けない）。
   * 済んだことを書けなかったときは、前の覚え（古い時刻・古い待ち）が、残る。
   */
  async #note(change: Parameters<DeviceStore['settle']>[0]): Promise<void> {
    try {
      await this.#store.settle(change);
    } catch (error) {
      console.error(error);
    }
  }

  /** 1回りが、終わった（済んだ・本人が片付けるまで、進まない）。 */
  #rested(session: Session, rest: Session['rest']): Ending {
    session.rest = rest;
    session.restedAt = this.#clock.now();
    this.#show(session);
    return RESTED;
  }

  /**
   * `start` し直すまで、試さない。持ち主も、降りる（古い画面のタブが、順番を握ったままにしない。読み込み直したタブが、試せる）。
   */
  #halt(session: Session, why: BlockWhy): Ending {
    session.halted = why;
    this.#unplan(session);
    this.#leave(session);
    this.#show(session);
    return RESTED;
  }

  /** 失敗した。待って、やり直す。`until` は、決まった時刻（null なら、間隔を伸ばしながら）。 */
  #retry(session: Session, why: RetryWhy, until: number | null): void {
    const T = RUNNER_TIMING;
    const now = this.#clock.now();
    let wait: number;
    if (until !== null) {
      // 続けて失敗した数には、数えない（戻しもしない）。数を戻すのは、1回りが済んだときだけ。
      wait = Math.max(until - now, 0);
      session.held = { why, until };
    } else {
      session.failures += 1;
      const base = Math.min(T.retryFirstMs * 2 ** (session.failures - 1), T.retryMaxMs);
      wait = Math.round(base * (1 - T.retryJitter + 2 * T.retryJitter * this.#random()));
    }
    this.#unplan(session);
    this.#plan(session, wait);
    this.#set({ state: 'retrying', why, at: now + wait });
  }

  // ---- 様子 ----

  /** 回っていないときの様子を、出す。 */
  #show(session: Session): void {
    if (this.#session !== session) return;
    if (session.halted !== null) this.#set({ state: 'blocked', why: session.halted });
    else if (this.#paused) this.#set({ state: 'paused' });
    else if (!session.leading) this.#set({ state: 'standby' });
    // 決まった時刻までの待ちが、まだ残っている（止めて、戻した・持ち主に戻った）。
    else if (session.held !== null && session.held.until > this.#clock.now()) {
      this.#set({ state: 'retrying', why: session.held.why, at: session.held.until });
    } else this.#set(session.rest);
  }

  #set(status: SyncStatus): void {
    const before = this.#status;
    if (JSON.stringify(before) === JSON.stringify(status)) return;
    this.#status = status;
    for (const listener of this.#listeners) {
      // 聞き手の誤りで、同期を止めない（1回りの途中で呼ぶので、投げさせると、端末の保存の失敗として扱われる）。
      try {
        listener(status);
      } catch (error) {
        console.error(error);
      }
      // 聞き手が、その場で、止めた・やめた、などで、様子が、また変わった。新しい様子は、もう、全員に渡してある（古い様子を、あとから渡さない）。
      if (this.#status !== status) return;
    }
  }

  #end(session: Session): void {
    if (this.#session !== session) return;
    this.#session = null;
    session.deaf();
    this.#unplan(session);
    session.flight?.abort();
    this.#leave(session);
    this.#set({ state: 'stopped' });
  }
}

/** いちばん長い、決まった時刻までの待ち。入れ物に残っていた待ちが、これより先なら、信じない。 */
const LONGEST_HOLD_MS = Math.max(RUNNER_TIMING.busyMaxMs, RUNNER_TIMING.stuckWaitMs);

/** サーバーが「今は受けない」と答えたときの、待ち。言われた時間を、`busyMinMs` から `busyMaxMs` に収める。 */
function busyWait(said: number | null): number {
  const T = RUNNER_TIMING;
  // 数でない値（日付の形の待ち時間を、数に直しそこねた NaN など）を、そのまま時計に渡すと、待たずに、出し続ける。
  const wait = said !== null && Number.isFinite(said) ? said : T.busyWaitMs;
  return Math.min(Math.max(wait, T.busyMinMs), T.busyMaxMs);
}

/** `signal` が切られたら、null で済む。 */
function whenAborted(signal: AbortSignal): Promise<null> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve(null);
    else {
      signal.addEventListener(
        'abort',
        () => {
          resolve(null);
        },
        { once: true },
      );
    }
  });
}

/**
 * タブを1つにする仕掛け（Web Locks）。取り上げるのは、`steal`（前の持ち主の `request` は、失敗で終わる）。
 * `locks` に null を渡すか、Web Locks の無い環境では、そのまま走らせる（二重に送っても、入れ物とサーバーが、同じ送りとして扱う）。
 */
export function webLocksHold(name: string, locks: LockManager | null = globalThis.navigator?.locks ?? null): Hold {
  if (locks === null) return (work) => work();
  return async (work, signal, take) => {
    // `steal` と `signal` は、一緒には渡せない。取り上げると決めたあとは、やめられない
    // （すぐに `stop` しても、いったん取り上げて、すぐに手放す。前の持ち主は、並び直して、持ち直す）。
    await locks.request(name, take ? { steal: true } : { signal }, work);
  };
}

/**
 * タブのあいだの知らせ（BroadcastChannel）。通り道は、聞き始めたときに開き、聞くのをやめたときに閉じる。
 * 鳴らせるのは、聞いているあいだだけ（仕掛けは、`start` から `stop` まで、聞いている）。聞き手は、1つ。
 */
export function channelBell(name: string): Bell {
  let open: BroadcastChannel | null = null;
  return {
    ring: () => {
      open?.postMessage('poke');
    },
    listen: (heard) => {
      const channel = new BroadcastChannel(name);
      const on = (event: MessageEvent): void => {
        if (event.data === 'poke') heard();
      };
      channel.addEventListener('message', on);
      open?.close();
      open = channel;
      return () => {
        channel.removeEventListener('message', on);
        channel.close();
        if (open === channel) open = null;
      };
    },
  };
}

/** ふつうの時計。 */
export const systemClock: Clock = {
  now: () => Date.now(),
  after: (ms, run) => {
    const id = setTimeout(run, ms);
    return () => {
      clearTimeout(id);
    };
  },
};
