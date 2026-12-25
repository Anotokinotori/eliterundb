// 端末の保存を、画面から読む（DK-0158）。Dexie が入るので、画面の束からだけ使う（枠からは使わない）。
import { hasMark, RUN_SAVED_MARK } from '@eliterundb/domain';
import { Dexie } from 'dexie';
import { useCallback, useEffect, useState } from 'react';
import type { Records } from '../store/records.ts';
import { useDevice } from './device.tsx';
import { watchLive } from './watch.ts';

/**
 * read：読む関数（同じ物を読むあいだは、描き直しても、同じ関数を渡す）。別の関数を渡したら、それが読めるまで undefined（前の関数の値は、出さない）。
 * failed：その関数で、はじめから読めなかったときの値（あとで読めなくなったら、前の値のまま。間をあけて、また読む）。
 */
export function useLive<T>(read: () => Promise<T>, failed: T): T | undefined {
  const [held, setHeld] = useState<{ readonly read: typeof read; readonly value: T } | null>(null);
  useEffect(
    () =>
      watchLive(read, (got) =>
        setHeld((before) => {
          const mine = before?.read === read ? before : null;
          if (!got) return mine ?? { read, value: failed };
          return mine && Object.is(mine.value, got.now) ? mine : { read, value: got.now };
        }),
      ),
    [read, failed],
  );
  if (held?.read === read) return held.value;
  // 保存の仕組みが無いブラウザでは、見張りは、読みに行かない。
  return Dexie.dependencies.indexedDB ? undefined : failed;
}

/** 1走でも残したことがあるか（中断も数える）。消したあとも、覚えている。受け取りの途中の端末では、印より先に、実走が届く（DK-0063）。 */
export const ranOnce = async (records: Pick<Records, 'firstTimes' | 'list'>) => hasMark(await records.firstTimes(), RUN_SAVED_MARK) || (await records.list('run')).length > 0;

/** 読めないときは、残したことがあるとみる（始める人だけに向けた言葉を、使い込んだ人に見せない）。 */
export function useRanOnce(): boolean | undefined {
  const { records } = useDevice();
  return useLive(
    useCallback(() => ranOnce(records), [records]),
    true,
  );
}
