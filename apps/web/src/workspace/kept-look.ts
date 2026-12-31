// 板の無い画面の地図（ホーム・記録の詳細など）で、見ていた所を、履歴の1件ごとに覚える（DK-0200）。作業の場所では、work.ts が、選びと一緒に覚える。
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useHere, useSite } from '../navigation/here.ts';
import { type Look, lookOf, putLook, readLook, type WorkStage } from './work.ts';

export { type Look, putLook };

/**
 * `name`：地図の名前（1つの画面に2つあれば、別の名前）。台は、`waits` で作る。
 * `start`：はじめに見せる。覚えていれば、それが渡る（使うかは、画面が決める：`kept ? putLook(stage, kept) : stage.show(…)`）。データを待つあいだは、null。
 */
export function useKeptLook(stage: WorkStage, name: string, start: ((kept: Look | null) => void) | null): void {
  const { spots } = useSite();
  const { key } = useHere();
  const first = useRef(start);
  const done = useRef<string | null>(null);
  useLayoutEffect(() => {
    first.current = start;
  });
  const save = useCallback(() => {
    const look = lookOf(stage);
    if (look !== null) spots.keep(key, name, look);
  }, [spots, stage, key, name]);
  // 離れるとき、動いている途中なら、着く先を。次の1件の覚えを戻すより、先に。
  useLayoutEffect(() => save, [save]);
  const isReady = start !== null;
  useLayoutEffect(() => {
    if (!isReady || done.current === key) return;
    const kept = readLook(spots.kept(key, name));
    // 同じ画面のまま、`?` だけが替わった：覚えが無ければ、いまのまま。
    if (done.current === null || kept !== null) first.current?.(kept);
    done.current = key;
  }, [spots, key, name, isReady]);
  useEffect(() => {
    save();
    const stops = [stage.onRest(save), spots.onLeave(save)];
    return () => {
      for (const stop of stops) stop();
    };
  }, [spots, stage, save]);
}
