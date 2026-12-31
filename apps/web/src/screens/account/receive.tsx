import { useState } from 'react';
import { useStatus } from '../../app/context.tsx';
import { useDevice } from '../../app/device.tsx';
import { isClosing } from '../../app/status.ts';
import { Button } from '../../ui/button.tsx';
import { clearFail, notify } from '../../ui/notice-list.ts';
import { useHoldings } from './erase-window.tsx';
import { saveFile, UNMADE } from './save-file.ts';
import styles from './sync.module.css';
import { hereWord, traitsOf } from './traits.ts';

/** 出すか：終える知らせがあり、受け取る物がある。 */
export function useReceivable() {
  const status = useStatus();
  const held = useHoldings();
  return isClosing(status) && held != null && held.made.length > 0;
}

export function Receive() {
  const { records } = useDevice();
  const [doing, setDoing] = useState(false);
  const receive = async () => {
    clearFail('receive');
    setDoing(true);
    await saveFile(records).catch(() => notify(UNMADE));
    setDoing(false);
  };
  return (
    <div className={styles.row}>
      <p className={styles.text}>
        {hereWord(traitsOf(navigator).kind)}のデータ<span className={styles.below}>作ったものの全部が、1つのファイルに入ります。</span>
      </p>
      <Button size="s" pending={doing} onClick={() => void receive()}>
        受け取る
      </Button>
    </div>
  );
}
