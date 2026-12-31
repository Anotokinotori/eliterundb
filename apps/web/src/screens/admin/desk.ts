// 管理の画面から、管理の道を呼ぶ口。答えは、画面のメモリだけに持つ（端末の保存・履歴・題に入れない）。
import { ACCOUNT_HEADER, type ReplySource } from '@eliterundb/api-contract';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ask, type OkBody, REPLY_WAIT } from '../../api/ask.ts';
import type { ApiClient } from '../../api/client.ts';
import { useClient, useSession } from '../../app/context.tsx';
import { dayOver } from '../../app/status.ts';
import { notify } from '../../ui/notice-list.ts';
import { type Caller, type Miss, pass } from './pass.ts';

/** 窓口の呼び出し1つ。 */
export type Send<R extends ReplySource> = (client: ApiClient, options: { init: RequestInit; headers: Record<string, string> }) => Promise<R>;

export const usePass = () => useSyncExternalStore(pass.subscribe, pass.shown);
/** いまの管理者の、アカウントの番号。 */
export function useWho(): string {
  const { session } = useSession();
  return session.state === 'in' ? session.id : '';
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
      const { turn } = pass.shown();
      return pass.heard(await ask((init) => send(caller.client, { init, headers: caller.headers }), REPLY_WAIT), turn, acts);
    },
    [caller],
  );
}

/** 管理の道を読む。開いたときと、確かめが通ったときに読む。send は、描くたびに替わらない物。読めなくても、前に読めた分は残す。 */
export function useRead<R extends ReplySource>(send: Send<R>) {
  type Body = OkBody<R>;
  const call = useCall();
  const { turn } = usePass();
  const [now, setNow] = useState<{ body: Body | null; miss: Miss | null }>({ body: null, miss: null });
  /** いちばん後に送った番号と、まだ答えの来ていない数。body：いま映している物。 */
  const last = useRef({ sent: 0, flying: 0, body: null as Body | null });
  const again = useCallback(async () => {
    const mine = ++last.current.sent;
    last.current.flying += 1;
    const reply = await call(send);
    last.current.flying -= 1;
    if (mine !== last.current.sent) return reply; // あとから送ったほうを使う
    if (reply.type === 'ok') last.current.body = reply.body;
    setNow({ body: last.current.body, miss: reply.type === 'ok' ? null : reply });
    return reply;
  }, [call, send]);
  /** 操作で変わった分を、映す。まだ読めていないか、読んでいる途中なら（変わる前の答えかもしれない）、読み直す。 */
  const change = useCallback(
    (to: (body: Body) => Body) => {
      const { body, flying } = last.current;
      if (body !== null) {
        last.current.body = to(body);
        setNow((was) => ({ ...was, body: last.current.body }));
      }
      if (body === null || flying > 0) void again();
    },
    [again],
  );
  useEffect(() => {
    const own = last.current;
    void again();
    return () => void (own.sent += 1);
  }, [again, turn]);
  return { ...now, again, change };
}

/** できなかった訳と、すること。null：確かめの窓か、枠が、もう言っている。 */
export function missWord(miss: Miss): string | null {
  if (miss.type === 'busy') return dayOver(miss.retryAfterMs) ? '1日の枠が尽きています。戻るのは、朝9時ごろです。' : '混んでいます。少し待って、もう一度、押してください。';
  if (miss.type === 'offline') return '答えが来ませんでした。もう一度、押してください。';
  const told = miss.code === 'passkey-needed' ? pass.shown().at === 'needed' : ['signed-out', 'not-admin', 'other-account'].includes(miss.code);
  return told ? null : 'もう一度、押してください。';
}
/** 操作の、できなかった知らせの印（やり直すときに、clearFail で下げる）。 */
export const DESK = 'desk';
/** 操作ができなかったことを言う。what：「許可」。答えだけが来なかったなら、できたかは分からない。 */
export function tellMiss(what: string, miss: Miss) {
  const why = missWord(miss);
  if (why !== null) notify({ tone: 'fail', key: DESK, text: miss.type === 'offline' ? `${what}できたか、分かりません。${why}` : `${what}できませんでした。${why}` });
}

// ---- 確認待ちの数。一覧を読んだ画面が言い、頭が見せる ----
let waiting: number | null = null;
const heard = new Set<() => void>();
export function tellWaiting(count: number | null) {
  waiting = count;
  for (const one of heard) one();
}
const watch = (one: () => void) => {
  heard.add(one);
  return () => void heard.delete(one);
};
export const useWaiting = () => useSyncExternalStore(watch, () => waiting);
