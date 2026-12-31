import { useState } from 'react';
import { useSession } from '../../app/context.tsx';
import { lostLogin } from '../../app/login.ts';
import { dueWord } from '../../frame/band-words.ts';
import { clearFail, notify } from '../../ui/notice-list.ts';

/** 退会の予約があることの言葉と、取り消し。入口の札と、関所の無い形のアカウントの画面の頭で、同じ物を出す。 */
export const WITHDRAWING = '退会の手続き中です';
export const CANCEL = '退会を取り消す';
/** dueAt：消える予定の時刻（まだ聞けていなければ、言わない）。 */
export const dueWords = (dueAt?: number) => `${dueAt === undefined ? '' : `${dueWord(dueAt)}に、`}サーバーのデータを消す予定です。それまでは、取り消せます。`;
/** 退会を選んで、離れたあと。 */
export const goneWords = (dueAt: number) => `${dueWord(dueAt)}に、サーバーのデータを消す予定です。それまでにログインし直すと、取り消せます。この端末のデータは、残っています。`;

/** cancel：取り消す道を呼ぶ。返すもの：断りの名前（届かなかった・ほかなら、それと分かる字。できたら、null）。 */
export function useCancelWithdrawal(cancel: () => Promise<string | null>) {
  const { changed, stays } = useSession();
  const [asking, setAsking] = useState(false);
  const press = async () => {
    clearFail('withdrawal', 'switched');
    setAsking(true);
    const still = stays(({ withdrawing }) => withdrawing !== null);
    const refused = await cancel();
    const lost = refused === null ? null : lostLogin(refused);
    // もう無かった（ほかの端末で、先に取り消した）ときも、いまを聞き直せば、合う。
    if (refused === null) await changed();
    else if (lost !== null) notify({ tone: 'fail', key: 'switched', text: `${lost}取り消していません。` });
    else notify({ tone: 'fail', key: 'withdrawal', still, text: '取り消せませんでした。もう一度、押してください。' });
    setAsking(false);
  };
  return { asking, press: () => void press() };
}
