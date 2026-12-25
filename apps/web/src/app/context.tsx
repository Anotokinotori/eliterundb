// サイトの今を、枠と画面から読む口（DK-0140）。
import type { PageKey } from '@eliterundb/domain';
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';
import type { SiteStatus, Status } from './status.ts';

export type AppParts = {
  status: SiteStatus;
  /** ログインを始める。返すもの：Discord へ移り始めたか。 */
  signIn: () => Promise<boolean>;
  /** その画面が、もう作られているか。 */
  made: (page: PageKey) => boolean;
};
export const AppContext = createContext<AppParts | null>(null);
function useParts() {
  const parts = useContext(AppContext);
  if (!parts) throw new Error('サイトの今は、App の中で使います。');
  return parts;
}

/** サイトの今（ログイン・止めている物・混んでいるか・端末の保存）。 */
export function useStatus(): Status {
  const { status } = useParts();
  return useSyncExternalStore(status.subscribe, status.shown);
}
/** ログインのことで、枠と画面が、することの口。signOut が返すもの：できたか。 */
export function useSession() {
  const { status } = useParts();
  return { session: useStatus().session, askSession: () => status.askSession(), signOut: () => status.signOut() };
}

/** 画面が、もう作られているかを見る口（まだ無い画面への入口を、出さないため）。 */
export const useMade = () => useParts().made;

/** ログインを始める。leaving：Discord へ移っている途中（戻ってくるまで、続けて押させない）。 */
export function useSignIn() {
  const parts = useParts();
  const [leaving, setLeaving] = useState(false);
  // 移りかけて、ブラウザの戻るで戻ると、このページが、そのまま生き返ることがある。
  useEffect(() => {
    const back = () => setLeaving(false);
    window.addEventListener('pageshow', back);
    return () => window.removeEventListener('pageshow', back);
  }, []);
  return {
    leaving,
    start: async () => {
      setLeaving(true);
      if (!(await parts.signIn())) setLeaving(false);
    },
  };
}
