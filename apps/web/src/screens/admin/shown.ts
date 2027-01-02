// いま載っている記録の一覧（だれにでも見せる答え。DK-0143・DK-0144）を読む。管理の道ではない：サイトを止めているあいだと、入室の前は、読めない。
import type { ApiReply } from '@eliterundb/api-contract';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ask, REPLY_WAIT } from '../../api/ask.ts';
import { useClient } from '../../app/context.tsx';
import type { Dids } from './dids.ts';
import { after, type Entry, entryOf } from './find.ts';
import type { Did } from './record-words.ts';

export type Lack = Exclude<ApiReply<never>, { type: 'ok' }> | { readonly type: 'moving' };
type Table = {
  readonly entries: readonly Entry[];
  /** 終わりまで、読めているか。 */
  readonly whole: boolean;
  readonly reading: boolean;
  /** 読めなかった訳。moving：読むたびに、一覧が替わっていた。 */
  readonly miss: Lack | null;
};
/** 開き直したとき、前に読んでから、これだけたっていれば、読み直す（ミリ秒）。 */
const REST = 60_000;
/** 読んでいる途中で一覧が替わったら、はじめから聞き直す数。 */
const TRIES = 3;

/** active：この一覧が、画面に出ているか（出るまでは、読まない）。all：終わりまで要るか。要らなければ、はじめの1枚だけ。 */
export function useShown(active: boolean, all: boolean, dids: Dids) {
  const client = useClient();
  const [table, setTable] = useState<Table>({ entries: [], whole: false, reading: false, miss: null });
  /** at：いちばん後に、終わりまで読めた時刻。stale：手元の分が、もう違う。flying：いま読んでいる、いちばん後の1回（無ければ null）。 */
  const own = useRef({ turn: 0, at: 0, stale: true, whole: false, flying: null as { readonly all: boolean } | null });
  const load = useCallback(
    async (isAll: boolean) => {
      const mine = ++own.current.turn;
      own.current.flying = { all: isAll };
      setTable((was) => ({ ...was, reading: true, miss: null }));
      const end = (miss: Lack | null) => {
        own.current.flying = null;
        setTable((was) => ({ ...was, reading: false, miss }));
      };
      let got: readonly Entry[] = [];
      let next: string | null = null;
      for (let tries = 0; ; ) {
        const query: { after?: string } = next === null ? {} : { after: next };
        const reply = await ask((init) => client.api.records.shown.$get({ query }, { init }), REPLY_WAIT);
        if (mine !== own.current.turn) return;
        if (reply.type !== 'ok') return end(reply);
        if ('refused' in reply.body) {
          if (++tries === TRIES) return end({ type: 'moving' });
          [got, next] = [[], null];
          continue;
        }
        got = [...got, ...reply.body.records.map(entryOf)];
        next = reply.body.next;
        const [all, whole] = [got, next === null];
        const isOver = whole || !isAll;
        // 前に読めた分のほうが多いあいだは、そのまま出しておく（探した分が、読み直すあいだに、減って見えない）。
        setTable((was) => ({ ...was, entries: isOver || all.length >= was.entries.length ? all : was.entries, whole: isOver ? whole : was.whole }));
        if (!isOver) continue;
        Object.assign(own.current, { at: Date.now(), stale: false, whole });
        return end(null);
      }
    },
    [client],
  );
  useEffect(() => {
    const { at, stale, whole, flying } = own.current;
    if (!active || (flying !== null && (flying.all || !all))) return;
    if (stale || (all && !whole) || Date.now() - at >= REST) void load(all || whole);
  }, [active, all, load]);
  useEffect(() => {
    const own_ = own.current;
    return () => void Object.assign(own_, { turn: own_.turn + 1, flying: null });
  }, []);
  const heard = useCallback(
    (did: Did) => {
      setTable((was) => ({ ...was, entries: after(was.entries, did) }));
      if (did.what === 'hidden' && !did.hidden) own.current.stale = true;
      const { flying } = own.current;
      if (flying !== null) void load(flying.all); // 読んでいる途中の答えは、替わる前のものかもしれない
    },
    [load],
  );
  useEffect(() => dids.hear(heard), [dids, heard]);
  return { ...table, again: () => load(all) };
}
