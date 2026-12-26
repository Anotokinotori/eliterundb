// 自分の記録と、一覧の中の順位を、読みに行く所（DK-0175）。一覧の全部を読むのは、出ている記録があるときだけ。
import { ACCOUNT_HEADER } from '@eliterundb/api-contract';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ask, REPLY_WAIT } from '../../api/ask.ts';
import type { ApiClient } from '../../api/client.ts';
import { useClient } from '../../app/context.tsx';
import { type Rest, restOf } from '../../frame/resting.tsx';
import { type Clock, systemClock } from '../../sync/runner.ts';
import { readList } from '../../sync/shown.ts';
import { type Listing, listingOf, type NoneWhy, noneWhy, onShow } from './listing.ts';

/** 読めなかった訳：far は、届かなかった・ほかの断り（もう一度、読める）。 */
export type Miss = Rest | 'far';
export type Read =
  | { readonly at: 'reading' }
  /** 自分の記録を、読めなかった。 */
  | { readonly at: 'unread'; readonly miss: Miss }
  /** 出ている記録が、無い。 */
  | { readonly at: 'none'; readonly why: NoneWhy }
  /** me：走者の並びの中の、自分の番号。miss：順位を読めなかった訳。 */
  | { readonly at: 'listed'; readonly listing: Listing; readonly me: string | null; readonly miss: Miss | null };

/** 投げない。一覧に、自分の記録がまだ無いとき（載ったばかり・読むあいだに変わった）は、1度だけ、両方を読み直す。 */
export async function readListing(client: ApiClient, clock: Clock, account: string, retried = false): Promise<Read> {
  const mine = await ask((init) => client.api.records.own.$get({}, { init, headers: { [ACCOUNT_HEADER]: account } }), REPLY_WAIT);
  if (mine.type !== 'ok') return { at: 'unread', miss: restOf(mine) ?? 'far' };
  const own = mine.body;
  if (onShow(own).length === 0) return { at: 'none', why: noneWhy(own) };
  const all = await readList({ client, clock });
  const listing = listingOf(own, all.type === 'ok' ? all.body : null);
  if (listing === null && !retried) return readListing(client, clock, account, true);
  const shown = listing ?? listingOf(own, null);
  if (shown === null) return { at: 'none', why: 'none' };
  return { at: 'listed', listing: shown, me: own.runner?.id ?? null, miss: all.type !== 'ok' ? (restOf(all) ?? 'far') : listing === null ? 'far' : null };
}

/** again：もう一度、読む。答えが来るまで、前の様子のまま。 */
export function useListing(account: string): { read: Read; again: () => Promise<void> } {
  const client = useClient();
  const [read, setRead] = useState<Read>({ at: 'reading' });
  const here = useRef(true);
  const again = useCallback(async () => {
    const now = await readListing(client, systemClock, account);
    if (here.current) setRead(now);
  }, [client, account]);
  useEffect(() => {
    here.current = true;
    void again();
    return () => void (here.current = false);
  }, [again]);
  return { read, again };
}
