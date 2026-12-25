// 端末の保存を読み、変わるたびに読み直す（同期で届いたとき・ほかのタブが書いたときも。DK-0158）。
// Dexie が入るので、画面の束からだけ使う（枠からは使わない）。
import { hasMark, RUN_SAVED_MARK } from '@eliterundb/domain';
import { Dexie, liveQuery } from 'dexie';
import { useCallback, useEffect, useState } from 'react';
import type { Records } from '../store/records.ts';
import { useDevice } from './device.tsx';

/** 読めなかったとき、見張り直すまでの間。 */
const AGAIN_MS = 5_000;

/** read：読む関数（描き直しても、同じ物を渡す）。failed：はじめから読めなかったときの値（あとで読めなくなったら、前の値のまま。間をあけて、また読む）。まだ読めていなければ undefined。 */
export function useLive<T>(read: () => Promise<T>, failed: T): T | undefined {
  // 保存の仕組みが無いブラウザでは、liveQuery は、読みに行かない。
  const [value, setValue] = useState<T | undefined>(() => (Dexie.dependencies.indexedDB ? undefined : failed));
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let wait: ReturnType<typeof setTimeout> | undefined;
    // 読めなかったことは、ここで受ける。保存を開けないとき、liveQuery は、値も誤りも、知らせない。
    const watching = liveQuery(() =>
      read().then(
        (now) => ({ now }),
        () => null,
      ),
    ).subscribe((got) => {
      setValue((before) => (got ? got.now : before === undefined ? failed : before));
      // 1度読めなかった見張りは、そのあと何が書かれても、読み直さない。
      clearTimeout(wait);
      if (!got) wait = setTimeout(() => setTurn((n) => n + 1), AGAIN_MS);
    });
    return () => {
      clearTimeout(wait);
      watching.unsubscribe();
    };
  }, [read, failed, turn]);
  return value;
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
