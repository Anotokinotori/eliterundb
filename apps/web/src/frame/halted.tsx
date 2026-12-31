// サイトの全部を止めているあいだの画面（MOD-DEC-0014。DK-0168）。戻る時刻は、約束しない。
import { addressOf } from '@eliterundb/domain';
import { useRef } from 'react';
import { useMade, useStatus } from '../app/context.tsx';
import { isChief } from '../app/entrance.ts';
import { useSite } from '../navigation/here.ts';
import { Link } from '../navigation/link.tsx';
import { useHandOff } from '../ui/hand-off.ts';
import styles from './halted.module.css';
import { HALTED } from './says.tsx';

/** over：使っている途中の画面の上に、出しているか（下の画面は、残っている）。 */
export function Halted({ over = false }: { over?: boolean }) {
  const self = useRef<HTMLDivElement>(null);
  useHandOff(self, '[role=dialog], main');
  const made = useMade();
  const { halted, session } = useStatus();
  const writing = useSite().writing() && over;
  // 全部を止めているあいだは、管理者の画面も止まる。
  const admin = halted === 'site' && isChief(session) && made('adminQueue');
  return (
    <div ref={self} className={styles.halted}>
      <p className={styles.brand}>ELITERUNDB</p>
      <h1 className={styles.title}>{HALTED}</h1>
      <p className={styles.wait}>しばらくお待ちください</p>
      <p className={styles.kept}>
        この端末に保存したデータは、消えていません。
        {writing ? '入力の途中のものも、このタブを開いたままにしておけば、残ります。' : null}
      </p>
      {/* サイトの外で動く物が、配ってあるときだけ。無ければ、題と同じことの、くり返しになる。 */}
      {made('app') ? (
        <dl className={styles.split}>
          <div>
            <dt>いまも使える</dt>
            <dd>計測（PCのアプリ）</dd>
          </div>
          <div>
            <dt>止まっている</dt>
            <dd>このサイトの全部</dd>
          </div>
        </dl>
      ) : null}
      {admin ? (
        <Link to={addressOf('adminQueue')} className={styles.admin}>
          管理者の画面へ
        </Link>
      ) : null}
    </div>
  );
}
