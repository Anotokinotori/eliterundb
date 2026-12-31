import { PUBLISH_ITEMS, type PublishChoices, type PublishItem } from '@eliterundb/domain';
import { useCallback, useState } from 'react';
import { useSession } from '../../app/context.tsx';
import { useDevice } from '../../app/device.tsx';
import { useLive } from '../../app/live.ts';
import { cx } from '../../ui/cx.ts';
import { clearFail, notify } from '../../ui/notice-list.ts';
import { Checkbox } from '../../ui/toggle.tsx';
import styles from './account.module.css';
import { PUBLISH_NAMES } from './publish-names.ts';

/** 申請で、最初から公開するもの（REC-DEC-0004。DK-0178）。押したら、すぐ端末に残す。前に出した申請と記録は、変わらない。 */
export function Publish() {
  const { records } = useDevice();
  const { stays } = useSession();
  const kept = useLive(
    useCallback(() => records.publishChoices(), [records]),
    null,
  );
  /** 押した分。保存から、書いたあとの値が届くまで、これを見せる。writing：書いている数。at：押したときの、保存の値。 */
  const [mine, setMine] = useState<{ readonly chosen: Partial<PublishChoices>; readonly writing: number; readonly at: typeof kept }>({ chosen: {}, writing: 0, at: kept });
  if (mine.writing === 0 && mine.at !== kept) setMine({ chosen: {}, writing: 0, at: kept });
  if (kept === null) return <p className={styles.line}>この端末の保存を、いま使えません</p>;
  const choose = async (item: PublishItem, on: boolean) => {
    clearFail('publish');
    const still = stays();
    setMine((now) => ({ chosen: { ...now.chosen, [item]: on }, writing: now.writing + 1, at: now.writing === 0 ? kept : now.at }));
    const failed = await records.choosePublish(item, on).then(
      () => false,
      () => true,
    );
    if (failed) notify({ tone: 'fail', key: 'publish', still, text: '変えられませんでした。もう一度、押してください。' });
    setMine((now) => ({ ...now, chosen: failed ? {} : now.chosen, writing: now.writing - 1 }));
  };
  return (
    <div className={cx(styles.checks, kept === undefined && 'invisible')}>
      {PUBLISH_ITEMS.map((item) => (
        <Checkbox key={item} label={PUBLISH_NAMES[item]} checked={mine.chosen[item] ?? kept?.[item] ?? true} onChange={(on) => void choose(item, on)} />
      ))}
    </div>
  );
}
