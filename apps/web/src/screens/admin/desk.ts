// 管理の画面から、管理の道を呼ぶ口。答えは、画面のメモリだけに持つ（端末の保存・履歴・題に入れない）。
import { ACCOUNT_HEADER, type ApiReply, type ReplySource } from '@eliterundb/api-contract';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ask, type OkBody, REPLY_WAIT } from '../../api/ask.ts';
import type { ApiClient } from '../../api/client.ts';
import { useClient, useSession } from '../../app/context.tsx';
import { dayOver } from '../../app/status.ts';
import { dropFail, notify } from '../../ui/notice-list.ts';
import { type Caller, type Miss, pass } from './pass.ts';

/** 窓口の呼び出し1つ。 */
export type Send<R extends ReplySource> = (client: ApiClient, options: { init: RequestInit; headers: Record<string, string> }) => Promise<R>;

export const usePass = () => useSyncExternalStore(pass.subscribe, pass.shown);
/** いまの管理者の、アカウントの番号。 */
export function useWho(): string {
  const { session } = useSession();
  return session.state === 'in' ? session.id : '';
}
/** 押したときに呼ぶ：そのときの管理者が、まだ入っているかを答える関数（知らせには、人の名前や番号が入る）。 */
export function useStill(): () => () => boolean {
  const { stays } = useSession();
  return () => stays(({ admin }) => admin);
}
/** ページから出ているか。true のあいだは、前の答えを出さない。出るときに、前の答えと、できなかった知らせを捨てる。「戻る」でページごと生き返ったら、ログインの今を聞いてから、戻す。 */
export function useAway(): boolean {
  const { askSession } = useSession();
  useEffect(() => {
    const hide = () => {
      pass.hide();
      dropFail(DESK, CARD);
    };
    const back = ({ persisted }: PageTransitionEvent) => {
      if (persisted) void askSession().then(pass.back);
    };
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', back);
    return () => {
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', back);
    };
  }, [askSession]);
  return usePass().away;
}
/** いまの管理者として、窓口を呼ぶ形。 */
export function useCaller(): Caller {
  const client = useClient();
  const id = useWho();
  return useMemo(() => ({ client, headers: { [ACCOUNT_HEADER]: id } }), [client, id]);
}

/** 管理の道を呼ぶ関数。acts：押した操作（読むだけではない）。 */
export function useCall() {
  const caller = useCaller();
  return useCallback(
    async <R extends ReplySource>(send: Send<R>, acts = false) => {
      await pass.quiet();
      const sent = pass.shown();
      return pass.heard(await ask((init) => send(caller.client, { init, headers: caller.headers }), REPLY_WAIT), sent, acts);
    },
    [caller],
  );
}

/** 画面に戻ったとき、前に読んでから、これだけたっていれば、読み直す（ミリ秒）。ほかの端末で、済ませたり、止めたりしていることがある。 */
const REST = 60_000;
/** もう、この人には開かない、という断り（言うのは、枠）。 */
const isOut = (miss: Miss) => miss.type === 'refused' && ['signed-out', 'not-admin', 'other-account'].includes(miss.code);

/** 管理の道を読む。開いたとき・確かめが通ったとき・画面に戻ったときに読む。send は、描くたびに替わらない物。読めなくても、前に読めた分は残す（もう開かない人なら、枠が外すのを待たずに、捨てる）。doubt：残した分が、もう違うかもしれない（押した操作の答えが来ず、読み直しもできていない）。画面は、それを今だと言い切らない。join：読み直した答えを、前の分につなぐ（渡さなければ、替える）。これも、描くたびに替わらない物。 */
export function useRead<R extends ReplySource>(send: Send<R>, join?: (was: OkBody<R>, next: OkBody<R>) => OkBody<R>) {
  type Body = OkBody<R>;
  const call = useCall();
  const { turn } = usePass();
  const [now, setNow] = useState<{ body: Body | null; miss: Miss | null; doubt: boolean }>({ body: null, miss: null, doubt: false });
  /** いちばん後に送った番号と、まだ答えの来ていない数。body：いま映している物。 */
  const last = useRef({ sent: 0, flying: 0, at: 0, body: null as Body | null, doubt: false });
  /** 読み直す。doubt：押した操作が、できたか分からないので読む。 */
  const again = useCallback(async (doubt = false) => {
    last.current.doubt ||= doubt;
    const mine = ++last.current.sent;
    last.current.flying += 1;
    last.current.at = Date.now();
    const reply = await call(send);
    last.current.flying -= 1;
    if (mine !== last.current.sent) return reply; // あとから送ったほうを使う
    if (reply.type === 'ok') {
      last.current.doubt = false;
      last.current.body = join && last.current.body !== null ? join(last.current.body, reply.body) : reply.body;
    } else if (isOut(reply)) last.current.body = null;
    setNow({ body: last.current.body, miss: reply.type === 'ok' ? null : reply, doubt: last.current.doubt });
    return reply;
  }, [call, send, join]);
  /** 操作で変わった分を、映す。まだ読めていないか、読んでいる途中か（変わる前の答えかもしれない）、ほかの分が分からないままなら、読み直す。 */
  const change = useCallback(
    (to: (body: Body) => Body) => {
      const { body, flying, doubt } = last.current;
      if (body !== null) {
        last.current.body = to(body);
        setNow((was) => ({ ...was, body: last.current.body }));
      }
      if (body === null || flying > 0 || doubt) void again();
    },
    [again],
  );
  useEffect(() => {
    const own = last.current;
    void again();
    return () => void (own.sent += 1);
  }, [again, turn]);
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === 'visible' && Date.now() - last.current.at >= REST) void again();
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [again]);
  return { ...now, again, change };
}

/** できなかった訳と、すること。null：確かめの窓か、枠が、もう言っている。 */
export function missWord(miss: Miss): string | null {
  if (miss.type === 'busy') return dayOver(miss.retryAfterMs) ? '1日の枠が尽きています。戻るのは、朝9時ごろです。' : '混んでいます。少し待って、もう一度、押してください。';
  if (miss.type === 'offline') return '答えが来ませんでした。もう一度、押してください。';
  const told = miss.code === 'passkey-needed' ? pass.shown().at === 'needed' : isOut(miss);
  return told ? null : 'もう一度、押してください。';
}
/** 操作の、できなかった知らせの印（やり直すときに、clearFail で下げる）。 */
export const DESK = 'desk';
/** 開いている1件の、できなかった知らせの印（次の1件に替わったら、下げる）。 */
export const CARD = 'desk.card';
/** 確認待ちの画面が、いま開いている1件。画面が出ていないか、何も開いていなければ、null。 */
let opened: string | null = null;
export const tellOpened = (key: string | null) => {
  opened = key;
};
export const isOpen = (key: string) => opened === key;
/** この1件の「もう一度」を、いま言ってよいか：画面を出て、戻って、ほかの1件を開いたあとに、前の答えが来ることがある。 */
export const isTold = (key: string) => opened === null || opened === key;
/** 操作ができなかったことを言う。what：「許可」。答えだけが来なかったなら、できたかは分からない。still：`useStill` の答え。 */
export function tellMiss(what: string, miss: Miss, still: () => boolean, key = DESK) {
  const why = missWord(miss);
  if (why !== null) notify({ tone: 'fail', key, still, text: miss.type === 'offline' ? `${what}できたか、分かりません。${why}` : `${what}できませんでした。${why}` });
}

// ---- 画面と頭が、同じ今を見るための、小さな置き場所。人の名前や番号の入る答えは、置かない ----
function shelf<T>(first: T) {
  let now = first;
  const heard = new Set<() => void>();
  const watch = (one: () => void) => {
    heard.add(one);
    return () => void heard.delete(one);
  };
  const tell = (next: T) => {
    now = next;
    for (const one of heard) one();
  };
  return [tell, () => useSyncExternalStore(watch, () => now)] as const;
}
/** 確認待ちの数。一覧を読んだ画面が言い、頭が見せる。 */
export const [tellWaiting, useWaiting] = shelf<number | null>(null);
/** 緊急停止の面を、開いているか。開くのは、頭。 */
export const [tellStopOpen, useStopOpen] = shelf(false);
/** 1日1投稿の今。頭が読み、運用の画面も、同じ物を見て、替える。null：まだ読んでいない。 */
export type Daily = { readonly body: { readonly since: number | null } | null; readonly miss: Miss | null; readonly doubt: boolean; readonly again: (doubt?: boolean) => Promise<ApiReply<{ since: number | null }>>; readonly change: (to: () => { since: number | null }) => void };
export const [tellDaily, useDaily] = shelf<Daily | null>(null);
