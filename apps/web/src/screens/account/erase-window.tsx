import { useCallback, useState } from 'react';
import { useDevice } from '../../app/device.tsx';
import { eraseDevice } from '../../app/erase.ts';
import { useLive } from '../../app/live.ts';
import type { Gone } from '../../app/status.ts';
import { tabMemory } from '../../navigation/fresh.ts';
import { useSite } from '../../navigation/here.ts';
import { Button } from '../../ui/button.tsx';
import { Modal } from '../../ui/modal.tsx';
import { clearFail, notify } from '../../ui/notice-list.ts';
import { useFresh } from '../../ui/fresh.ts';
import styles from './leave.module.css';
import { eraseLines, isEmpty } from './leave-says.ts';
import { LineList } from './lines.tsx';
import { hereWord, traitsOf } from './traits.ts';

export type EraseWindowProps = {
  open: boolean;
  onClose: () => void;
  /** いま入っている人。入っていなければ、null。 */
  account: string | null;
  /** 退会を選んだ人（手続き中で入っているか、いま離れた）。 */
  gone?: Gone | undefined;
  /** 直している途中の名前があるか（一緒に消える）。 */
  writing?: boolean;
  focusAfter?: () => HTMLElement | null;
};

/** この端末にある物の数。まだ読めていなければ undefined、使えなければ null。 */
export function useHoldings() {
  const { records } = useDevice();
  return useLive(
    useCallback(() => records.holdings(), [records]),
    null,
  );
}

/** この端末のデータを消す前に、確かめる窓（DK-0195）。アカウントの画面と、入口（ログインしていない人）から開く。 */
export function EraseWindow({ open, onClose, account, gone, writing = false, focusAfter }: EraseWindowProps) {
  const { sync } = useDevice();
  const { fresh: page } = useSite();
  const held = useHoldings();
  const [at, setAt] = useState<'ask' | 'going' | 'blocked'>('ask');
  const shown = open && held !== undefined;
  const fresh = useFresh(shown ? '開いた' : '閉じた');
  const here = hereWord(traitsOf(navigator).kind);
  const title = `${here}のデータを消す`;
  const erase = async () => {
    clearFail('erase');
    setAt('going');
    // 消せたら、この窓ごと、画面が外れる。続きは、向こうがする。
    const got = await eraseDevice({ sync, fresh: page, memory: tabMemory(), account, blocked: () => setAt('blocked') });
    if (got === 'erased') return;
    setAt('ask');
    onClose();
    notify({ tone: 'fail', key: 'erase', still: () => sync.status().displaced !== 'deleted', text: `消せませんでした。${got === 'unlinked' ? '同期だけが、止まっています。' : ''}ページを読み込み直して、もう一度、押してください。` });
  };
  const empty = held && isEmpty(held);
  return (
    <Modal
      open={shown}
      onClose={() => at === 'ask' && onClose()}
      title={title}
      {...(focusAfter && { focusAfter })}
      foot={
        empty ? (
          <Button onClick={onClose}>閉じる</Button>
        ) : (
          <>
            <Button tone="ghost" aria-disabled={at !== 'ask'} onClick={() => at === 'ask' && onClose()}>
              やめる
            </Button>
            <Button pending={at !== 'ask'} onClick={({ timeStamp }) => fresh(timeStamp) || void erase()}>
              {title}
            </Button>
          </>
        )
      }
    >
      {empty ? <p>{here}には、まだ何もありません。</p> : held === undefined ? null : <LineList lines={eraseLines(held, here, { account, gone, erasing: sync.seen(account ?? '').erasing })} writing={writing} />}
      <p role="status" className={styles.blocked}>
        {at === 'blocked' ? 'ほかのタブが、このデータを使っています。そのタブを閉じると、消し終わります。' : null}
      </p>
    </Modal>
  );
}
