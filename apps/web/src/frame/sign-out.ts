import { useState } from 'react';
import { useSession } from '../app/context.tsx';
import { clearFail, notify } from '../ui/notice-list.ts';

/** ログアウトする口（総合メニューと、入口）。done：できても、できなくても、終わったら呼ぶ。 */
export function useSignOut(done?: () => void) {
  const { signOut, stays } = useSession();
  const [leaving, setLeaving] = useState(false);
  const act = async () => {
    clearFail('sign-out');
    setLeaving(true);
    const still = stays();
    const out = await signOut();
    setLeaving(false);
    done?.();
    notify(out ? { text: 'ログアウトしました' } : { tone: 'fail', key: 'sign-out', still, text: 'ログアウトできませんでした。もう一度、押してください。' });
  };
  return { leaving, out: () => void act() };
}
