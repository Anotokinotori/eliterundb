// 記録・利用者の画面の中で、1件を隠す・見せる・消す。済んだことは、ほかの面（重ねて残してある一覧）にも伝える。記録の中身や名前は、この画面が出ているあいだだけ持つ。
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ApiClient } from '../../api/client.ts';
import { nowhere } from '../../ui/hand-off.ts';
import { clearFail, notify } from '../../ui/notice-list.ts';
import { CARD, DESK, type Send, tellMiss, useCall, useStill } from './desk.ts';
import type { Miss } from './pass.ts';
import type { Did } from './record-words.ts';

export type Dids = { readonly tell: (did: Did) => void; readonly hear: (one: (did: Did) => void) => () => void };
export function useDids(): Dids {
  const [dids] = useState<Dids>(() => {
    const all = new Set<(did: Did) => void>();
    return {
      tell: (did) => {
        for (const one of all) one(did);
      },
      hear: (one) => {
        all.add(one);
        return () => void all.delete(one);
      },
    };
  });
  return dids;
}

/** 後ろに残してあった面が、また前に出たときに、読み直す。 */
export function useReturn(active: boolean, again: () => unknown) {
  const was = useRef(active);
  useEffect(() => {
    if (active && !was.current) void again();
    was.current = active;
  }, [active, again]);
}

/**
 * 押すと、別の意味の操作に替わるボタン（「隠す」⇔「見せる」）のため。ボタンには、意味ごとに `key` を付け、what が替わって、焦点が、押したボタンと一緒に消えたら、box に置く：
 * Enter を続けた手が、替わったあとの操作や、となりの操作を動かさない。返すもの：押したときに呼ぶ関数。
 */
export function useStop(box: RefObject<HTMLElement | null>, what: string) {
  const pressed = useRef(false);
  useLayoutEffect(() => {
    if (pressed.current && nowhere()) box.current?.focus({ preventScroll: true });
    pressed.current = false;
  }, [box, what]);
  return () => {
    pressed.current = true;
  };
}

type Options = Parameters<Send<never>>[1];
/** 1件の全部を読む。 */
export const readOne = (id: string) => (client: ApiClient, options: Options) => client.api.admin.records.one.$get({ query: { id } }, options);

export type Move = 'hide' | 'show' | 'erase';
/** 押したときに見えていた1件。 */
export type Mark = { readonly id: string; readonly revision: number };
const CANS: Record<Move, string> = { hide: '隠すことが', show: '見せることが', erase: '消すことが' };
/** どうなったか。done：済んだ（もう、そうなっていた分も）。gone：その記録は、もう無い。changed：見えていた中身と、違っていた。waiting：直す申請が待っているので、見せられない。missed：できなかったか、分からない。 */
export type Moved = { readonly how: 'done' | 'gone' | 'changed' | 'waiting' } | { readonly how: 'missed'; readonly miss: Miss };

/** 1件を、隠す・見せる・消す関数。答えだけが来なかったときは、1件を読み直して、できていたかを決める。 */
export function useMove({ tell }: Dids) {
  const call = useCall();
  return useCallback(
    async (move: Move, { id, revision }: Mark): Promise<Moved> => {
      const send = async (): Promise<Moved> => {
        const reply = await (move === 'hide'
          ? call((client, options) => client.api.admin.records.hide.$post({ json: { id } }, options), true)
          : move === 'show'
            ? call((client, options) => client.api.admin.records.show.$post({ json: { id, revision } }, options), true)
            : call((client, options) => client.api.admin.records.erase.$post({ json: { id } }, options), true));
        if (reply.type === 'ok') {
          if (!('refused' in reply.body)) return { how: 'done' };
          const why = reply.body.refused;
          return { how: why === 'gone' || why === 'waiting' ? why : 'changed' };
        }
        if (reply.type !== 'offline') return { how: 'missed', miss: reply };
        const now = await call(readOne(id));
        if (now.type !== 'ok') return { how: 'missed', miss: reply };
        const record = 'refused' in now.body ? null : now.body.record;
        if (record === null) return { how: move === 'erase' ? 'done' : 'gone' };
        return move !== 'erase' && record.hidden === (move === 'hide') ? { how: 'done' } : { how: 'missed', miss: reply };
      };
      const moved = await send();
      if (moved.how === 'gone' || (moved.how === 'done' && move === 'erase')) tell({ what: 'erased', id });
      else if (moved.how === 'done') tell({ what: 'hidden', id, hidden: move === 'hide' });
      return moved;
    },
    [call, tell],
  );
}

/** できなかったことを、言う関数。name：何を（「20:01.34 の記録」）。この面を離れたあとに来た答えは、言わない。 */
export function useTold() {
  const staying = useStill();
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
      clearFail(CARD);
    };
  }, []);
  /** 押したときに呼ぶ：前の知らせを下げて、答えが来たときに言う関数を返す。 */
  return () => {
    clearFail(DESK, CARD);
    const still = staying();
    const isHere = () => still() && here.current;
    return (name: string, move: Move, moved: Moved) => {
      if (moved.how === 'done' || !isHere()) return;
      if (moved.how === 'missed') return tellMiss(`${name}を、${CANS[move]}`, moved.miss, isHere, CARD);
      const why = { gone: 'は、もうありません', changed: 'は、中身が変わりました。もう1度見てから、押してください', waiting: 'は、直す申請が待っているので、見せられません' }[moved.how];
      notify({ tone: 'fail', key: CARD, still: isHere, text: `${name}${why}。` });
    };
  };
}
