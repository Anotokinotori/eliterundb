import { useSession, useStatus } from '../../app/context.tsx';
import { lostLogin } from '../../app/login.ts';
import type { Entered } from '../../app/status.ts';
import { backWord } from '../../frame/band-words.ts';
import type { Connected, Trouble } from '../../sync/device-sync.ts';
import { notify } from '../../ui/notice-list.ts';

/** このアカウントで、同期の道が通るか。 */
export const isAble = ({ withdrawing, suspended }: Entered) => withdrawing === null && !suspended;

/** つなげなかったか（いっぱい・写しを消す予約・別のアカウントの物は、節の文が、そう言う）。 */
export const isTrouble = (got: Connected): got is Trouble => !['linked', 'full', 'erasing', 'other-account'].includes(got.type);

/** 同期と、離れる・消す操作の、できなかった知らせ。feature：呼んだ道の機能（知らせの印にもなる）。 */
export function useTrouble(session: Entered, feature: 'sync' | 'withdrawal' = 'sync') {
  const { halted, features, busy } = useStatus();
  const { stays } = useSession();
  const stopped = halted !== null || features.includes(feature);
  /** 押したときのまま（人と、道が通るか）で、is のままか。 */
  const staying = (...is: (() => boolean)[]) => stays((now) => isAble(now) === isAble(session), ...is);
  /** still：まだ当たるか。done：断られる前に、済んだこと。 */
  const fail = (what: string, { type }: Trouble, still: () => boolean, done = ''): void => {
    const lost = lostLogin(type === 'switched' ? 'other-account' : type); // いまの人は、断りを聞いた所（app/status.ts）が聞き直す
    if (lost !== null) {
      notify({ tone: 'fail', key: 'switched', text: `${done}${lost}${done === '' ? '何も変えて' : 'つないで'}いません。` });
      return;
    }
    const why = {
      offline: 'つながりません。もう一度、押してください。',
      busy: stopped ? 'メンテナンス中です。' : feature === 'sync' && busy?.parts.includes('sync') ? `${backWord(busy, busy.at)}に戻ります。` : 'いま混んでいます。少し待って、もう一度、押してください。',
      failed: 'ページを読み込み直して、もう一度、押してください。',
    };
    notify({ tone: 'fail', key: feature, still, text: `${done}${what}。${type in why ? why[type as keyof typeof why] : 'もう一度、押してください。'}` });
  };
  return { stopped, staying, fail };
}
