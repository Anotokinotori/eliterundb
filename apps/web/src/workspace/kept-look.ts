// 板の無い画面の地図（ホーム・記録の詳細など）で、見ていた所を、履歴の1件ごとに覚える（DK-0200）。作業の場所では、work.ts が、選びと一緒に覚える。
import { useEffect, useLayoutEffect, useRef } from 'react';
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
  const isReady = start !== null;
  useLayoutEffect(() => {
    if (!isReady || done.current === key) return;
    const kept = readLook(spots.kept(key, name));
    // 同じ画面のまま、`?` だけが替わった：覚えが無ければ、いまのまま。
    if (done.current === null || kept !== null) first.current?.(kept);
    done.current = key;
  }, [spots, key, name, isReady]);
  useEffect(() => {
    const save = () => {
      const look = lookOf(stage);
      if (look !== null) spots.keep(key, name, look);
    };
    save();
    return stage.onRest(save);
  }, [spots, stage, key, name]);
}
