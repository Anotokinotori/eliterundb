import { addressOf } from '@eliterundb/domain';
import { useEffect, useState } from 'react';
import { useSession } from '../../app/context.tsx';
import { useDevice } from '../../app/device.tsx';
import type { AdviceProps } from '../../app/keep.ts';
import type { Entered } from '../../app/status.ts';
import { Link, useGo } from '../../navigation/link.tsx';
import { BottomSheet } from '../../ui/bottom-sheet.tsx';
import { Button, buttonClass } from '../../ui/button.tsx';
import { clearFail, notify } from '../../ui/notice-list.ts';
import styles from './leave.module.css';
import { accountWord } from './sync-says.ts';
import { hereWord, traitsOf } from './traits.ts';
import { isAble, isTrouble, useTrouble } from './trouble.ts';

/** iPhone・iPad で、はじめに何かを作ったときに出す、残し方の勧め。出るのは、端末ごとに1回（AUTH-DEC-0004。DK-0192）。 */
export function KeepAdvice({ clear, due, told }: AdviceProps) {
  const { sync } = useDevice();
  const { session } = useSession();
  /** null：まだ出していない。 */
  const [open, setOpen] = useState<boolean | null>(null);
  const [how, setHow] = useState(false);
  if (open === null && clear) setOpen(due() && sync.status().link !== 'on'); // 待つあいだに、ほかのタブで出した・つないだ
  useEffect(() => {
    if (open === true) told();
  }, [open, told]);
  const close = () => setOpen(false);
  const here = hereWord(traitsOf(navigator).kind);
  const user = session.state === 'in' && isAble(session) ? session : null;
  return (
    <BottomSheet
      open={open === true}
      onClose={close}
      title={`${here}のデータを残す`}
      foot={
        <>
          <Button tone="ghost" onClick={close}>
            あとで
          </Button>
          <Button aria-disabled={how} onClick={() => setHow(true)}>
            ホーム画面に追加
          </Button>
          {user === null ? (
            <Link to={addressOf('account')} went={close} className={buttonClass({ tone: 'main' })}>
              {here}をつなぐ
            </Link>
          ) : (
            <Connect session={user} here={here} close={close} />
          )}
        </>
      }
    >
      <div className={styles.lines}>
        <p>iPhoneやiPadでは、長く開いていないサイトのデータを、ブラウザが消すことがあります。</p>
        <p>つなぐと、{user === null ? 'サーバー' : accountWord(user.name)}に写しが残り、消えても戻せます。</p>
        <p role="status">{how ? '共有ボタンから「ホーム画面に追加」を選び、次からは、そこから開きます。ここで作ったものは、移りません。' : null}</p>
      </div>
    </BottomSheet>
  );
}

function Connect({ session, here, close }: { session: Entered; here: string; close: () => void }) {
  const { sync } = useDevice();
  const go = useGo();
  const { staying, fail } = useTrouble(session);
  const [doing, setDoing] = useState(false);
  const connect = async () => {
    clearFail('sync', 'switched');
    setDoing(true);
    const still = staying(() => sync.status().link !== 'on');
    const got = await sync.connect(session.id, traitsOf(navigator));
    setDoing(false);
    if (isTrouble(got)) return fail('つなげませんでした', got, still);
    close();
    if (got.type === 'linked') notify({ text: `${here}を、つなぎました` });
    else go(addressOf('account')); // いっぱい・写しを消す予約・別のアカウントの物。同期の節が、そう言う
  };
  return (
    <Button tone="main" pending={doing} onClick={() => void connect()}>
      {here}をつなぐ
    </Button>
  );
}
