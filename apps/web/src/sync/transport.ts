// 同期の通信の実物（DK-0076）。回す仕掛け（runner.ts。DK-0058）に渡す `Transport`。
//
// - 送り先は、同期の受け口（POST /api/sync）。窓口（api/client.ts）を通し、答えは、約束事の読み方（api/ask.ts）で読む。
// - 読んだ答えを、回す仕掛けの `Reply` に当てる（`replyOf`）。当て方は、下の表。断りの名前が、約束事に増えたら、
//   表に足すまで、型の確かめで止まる（どう扱うかを、決めずに、通さない）。
// - この保存が、どのアカウントの写しにつないであるかを、送るたびに読んで、要求に書く（@eliterundb/api-contract の account.ts）。
//   ほかのタブで、ログインが入れ替わっていたら、サーバーが断る（この保存の中身が、ほかの人の写しに入らない）。
// - 1回の通信（送って、答えの本文を読み終えるまで）に、時間の上限を置く（`SYNC_TIMEOUT_MS`）。過ぎたら、やめて、届かなかったものとして返す。
// - いつ呼んでよいか（同期を選んだあとだけ。DATA-DEC-0004）は、回す仕掛けを `start` する側が、守る。ここは、呼ばれたら、送る。
import { ACCOUNT_HEADER, type ApiReply, type RefusedCode } from '@eliterundb/api-contract';
import { ask } from '../api/ask.ts';
import type { ApiClient } from '../api/client.ts';
import { systemClock, type Clock, type Reply, type Transport } from './runner.ts';

/**
 * 1回の通信の、時間の上限（根拠の無い決め。DK-0076）。受け口が受ける、いちばん大きい本文（受け口の、本文の上限いっぱい）を、
 * 細い回線で送っても、終わる長さにした。短くすると、大きい1件を持つ端末が、いつまでも、送り終えられない。
 */
export const SYNC_TIMEOUT_MS = 120_000;

const OFFLINE: Reply = { type: 'offline' };
/** 直るまで、待つ（待ち時間は、言われない）。 */
const WAIT: Reply = { type: 'busy', retryAfterMs: null };
const REJECTED: Reply = { type: 'rejected' };

/** 断りの名前ごとの、当て方。 */
const REFUSED: Readonly<Record<RefusedCode | 'unknown', Reply>> = {
  // 止めている・休んでいる：運営が戻すまで、通らない。すぐに送り直さずに、待つ。
  maintenance: WAIT,
  'feature-stopped': WAIT,
  'feature-resting': WAIT,
  // いつ通るようになるかが、ここからは、分からない：止まる（画面が、訳を出す）。本人のログインし直し・運営の操作のほか、
  // 期限のある止めは、期限で解ける。断りには、その期限が載らないので、待つ長さを、決められない。
  // 止まったあと、いつ試し直すかは、回す仕掛けを `start` する側が決める。
  'signed-out': { type: 'signed-out' },
  'not-admitted': { type: 'not-admitted' },
  suspended: { type: 'suspended' },
  // 退会の予約がある（DK-0082）。本人か、管理者が、取り消すまで、通らない（取り消されずに、消えたあとは、ログインが切れる）。
  withdrawing: { type: 'withdrawing' },
  // 管理者が、この人の同期を止めている（DK-0081）。戻されたことは、端末には、知らされない。
  'sync-held': { type: 'sync-held' },
  // この端末は、つないだ端末の一覧に無い（つないでいない・外された。DK-0077）か、サーバーの写しを消す予約がある（DK-0079）：
  // 本人が、この端末を、つなぐまで、通らない（予約があるあいだは、取り消すまで、つなげない）。止まる。
  unlinked: { type: 'unlinked' },
  // 今のログインは、この保存をつないだ人ではない。今の人の一覧に、この端末が無いときと、同じに扱う（止まる。この保存を、また回すのは、
  // つないだ人が、つなぎ直したとき）。
  'other-account': { type: 'unlinked' },
  // 要求を、受け取らずに断った：同じ要求を送り直しても、通らない（ここか、サーバーの誤り・画面とサーバーの版の食い違い）。長く待つ。
  'bad-request': REJECTED,
  'too-large': REJECTED,
  'cross-origin': REJECTED,
  'not-found': REJECTED,
  // 同期の受け口は、返さない名前。返ってきたら、受け取らずに断られたものとして扱う。
  'not-admin': REJECTED,
  'passkey-needed': REJECTED,
  // この版の知らない断り（サーバーのほうが、新しい）。
  unknown: REJECTED,
};

/** 読み分けた答えを、回す仕掛けの `Reply` に当てる。`ok` の本文は、形の確かめの前の値のまま渡す（確かめるのは、端末の入れ物）。 */
export function replyOf(reply: ApiReply<unknown>): Reply {
  if (reply.type === 'ok') return { type: 'answer', body: reply.body };
  if (reply.type === 'busy') return { type: 'busy', retryAfterMs: reply.retryAfterMs };
  if (reply.type === 'offline') return OFFLINE;
  // 表に無い名前（型の外の値）は、知らない断りとして扱う。
  return Object.hasOwn(REFUSED, reply.code) ? REFUSED[reply.code] : REJECTED;
}

export interface HttpTransportOptions {
  /** API の窓口。 */
  readonly client: ApiClient;
  /** この保存が、どのアカウントの写しにつないであるか（アカウントの番号。つないでいなければ null）。送るたびに、読む。 */
  readonly account: () => Promise<string | null>;
  /** 時間の上限を計る時計。渡さなければ、本物の時計。 */
  readonly clock?: Clock;
  /** 1回の通信の、時間の上限（ミリ秒）。渡さなければ、`SYNC_TIMEOUT_MS`。 */
  readonly timeoutMs?: number;
}

/**
 * 同期の受け口へ送る `Transport` を作る。投げない（届かない・時間切れ・やめた、は `offline`）。
 * どのアカウントの写しにつないであるかを、読めない・つないでいないときは、送らずに、`offline`。
 * 回す仕掛けが `signal` を切ったら、通信をやめる。時間の上限を過ぎたときも、やめる。
 */
export function httpTransport(options: HttpTransportOptions): Transport {
  const { client } = options;
  const clock = options.clock ?? systemClock;
  const timeoutMs = options.timeoutMs ?? SYNC_TIMEOUT_MS;
  return async (request, signal) => {
    let account: string | null;
    try {
      account = await options.account();
    } catch (error) {
      console.error(error);
      return OFFLINE;
    }
    if (account === null || signal.aborted) return OFFLINE;
    const headers = { [ACCOUNT_HEADER]: account };
    // 回す仕掛けの合図と、時間切れの、どちらでも切れる合図を、手で作る（時間は、渡された時計で計る。合図を束ねる
    // `AbortSignal.any` は、主なブラウザにそろったのが、2024 年 3 月で、それより前の版には、無い）。
    const flight = new AbortController();
    const abort = (): void => flight.abort();
    signal.addEventListener('abort', abort, { once: true });
    const cancel = clock.after(timeoutMs, abort);
    try {
      return replyOf(await ask(() => client.api.sync.$post({ json: request }, { headers, init: { signal: flight.signal } })));
    } finally {
      cancel();
      signal.removeEventListener('abort', abort);
    }
  };
}
