// 書きかけの守り（DK-0151）。書く所がするのは、useUnsaved に、書きかけがあるかを渡すことだけ。消える前に尋ねるのは、移る仕組み（site.tsx）がする。
import { useCallback, useContext, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { Button } from '../ui/button.tsx';
import { InClosing } from '../ui/layers.tsx';
import { Modal } from '../ui/modal.tsx';
import { SheetLevel, useSite } from './here.ts';
import { leaving } from './leaving.ts';

/** 書きかけを消してよいかを、尋ねる窓。枠が、1つだけ置く。 */
export function Leaving() {
  const asked = useSyncExternalStore(leaving.subscribe, leaving.shown);
  const act = asked?.level ? '閉じる' : '移る';
  const stay = () => leaving.answer(false);
  return (
    <Modal
      open={asked !== null}
      onClose={stay}
      behind="stay"
      title="入力の途中です"
      focusAfter={() => {
        leaving.settle();
        return false;
      }}
      foot={
        <>
          <Button tone="ghost" onClick={() => leaving.answer(true)}>
            消して{act}
          </Button>
          <Button onClick={stay}>入力を続ける</Button>
        </>
      }
    >
      <p>{act}と、入力した内容は消えます。</p>
    </Modal>
  );
}

/**
 * 書きかけがあるあいだ、true を渡す。画面でも、重ねた入れ物の中でも、同じ。閉じる・戻る・進む・移る・別の候補に替える・タブを閉じる前に、尋ねる。
 * `?` の条件と、入れ物の中の切り替えでは、尋ねない（中身は、そのまま残る）。住所を持たない窓（Modal）の中では、窓を閉じる前には、尋ねない。
 * 返すもの：保存し終わったときに、移る・閉じる前に呼ぶ（尋ねさせない）。続けて書ける画面では、保存し終わったら、false を渡す（次の書きかけから、また守る）。
 */
export function useUnsaved(dirty: boolean): () => void {
  const site = useSite();
  const level = useContext(SheetLevel);
  const guarded = !useContext(InClosing) && dirty; // 閉じていく入れ物の中の物は、消えるところなので、もう尋ねない
  const mine = useRef<ReturnType<typeof site.draft> | null>(null);
  useLayoutEffect(() => {
    if (!guarded) return;
    const draft = site.draft(level);
    mine.current = draft;
    return () => {
      mine.current = null;
      draft.drop();
    };
  }, [site, level, guarded]);
  return useCallback(() => {
    if (mine.current) mine.current.saved = true;
  }, []);
}
