// 枠のいちばん上の帯（DK-0138）：混んでいる・新しい版がある・端末の保存が使えない。事故の知らせ・終了の知らせも、ここに足す。
import { type ReactNode, useEffect } from 'react';
import { useStatus } from '../app/context.tsx';
import type { Status } from '../app/status.ts';
import { useNewer } from '../navigation/here.ts';
import { Button } from '../ui/button.tsx';
import { Callout } from '../ui/callout.tsx';
import { notify } from '../ui/notice-list.ts';
import styles from './frame.module.css';

const reload = () => location.reload();
const Reload = () => (
  <Button size="s" onClick={reload}>
    読み込み直す
  </Button>
);

/** 端末の保存が使えないときの文。書いている途中の字を残すため、中身は、そのまま。消したとき（deleted）だけは、中身を外して、そこで知らせる（Erased）。 */
const STORAGE: Record<Exclude<Status['storage'], 'deleted' | null>, string> = {
  upgraded: 'サイトが新しくなりました。このタブで書いたことは、もう保存されません。',
  newer: 'サイトが新しくなりました。このタブで書いたことは、もう保存されません。',
  closed: 'この端末にデータを保存できません。ブラウザの設定か、空き容量を確かめてください。',
};

export function Bands() {
  const { busy, storage: why } = useStatus();
  const storage = why === 'deleted' ? null : why;
  const newer = useNewer();
  // 途中まで送って読んでいる人にも、すぐ分かるように、知らせでも出す（帯は、上に残る）。
  useEffect(() => {
    if (storage) return notify({ tone: 'fail', key: 'storage', text: STORAGE[storage], action: { label: '読み込み直す', onClick: reload } });
  }, [storage]);

  const bands: ReactNode[] = [];
  if (storage) bands.push(<Callout key="storage" tone="fix" title={STORAGE[storage]} action={<Reload />} />);
  if (busy)
    bands.push(
      <Callout key="busy" tone="fix" title="アクセスが集中しています">
        公開記録・ログイン・同期は、朝9時ごろに戻ります。この端末のデータは、いつもどおり使えます。
      </Callout>,
    );
  if (newer && !why) bands.push(<Callout key="newer" title="サイトが新しくなりました" action={<Reload />} />);
  return bands.length ? <div className={styles.bands}>{bands}</div> : null;
}
