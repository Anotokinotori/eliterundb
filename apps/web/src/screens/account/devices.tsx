import { useCallback, useEffect, useRef, useState } from 'react';
import { useSession, useStatus } from '../../app/context.tsx';
import { useDevice } from '../../app/device.tsx';
import { dayOver } from '../../app/status.ts';
import { type Rest, Resting } from '../../frame/resting.tsx';
import { whenWord } from '../../frame/band-words.ts';
import type { ListedDevice, Trouble } from '../../sync/device-sync.ts';
import { Button } from '../../ui/button.tsx';
import { useHandOff } from '../../ui/hand-off.ts';
import { announce, clearFail } from '../../ui/notice-list.ts';
import { WORDS } from '../../ui/words.ts';
import { Again } from './again.tsx';
import { Fold } from './fold.tsx';
import { useOneByOne } from './fresh.ts';
import styles from './sync.module.css';
import { traitWords } from './traits.ts';

type DevicesProps = {
  account: string;
  open: boolean;
  setOpen: (open: boolean) => void;
  /** 1台、外した。 */
  freed: () => void;
  /** できなかったことを言う（知らせの印は、同期の節と同じ sync）。still：まだ当たるか。 */
  fail: (what: string, trouble: Trouble, still: () => boolean) => void;
};

/** 同じアカウントにつないだ、ほかの端末（DK-0077）。一覧を読むのは、開いたときだけ。なくした端末を外すため、つないでいない端末からも開ける。 */
export function Devices({ open, setOpen, ...rest }: DevicesProps) {
  return (
    <Fold title="ほかの端末" label="つないだ端末を見る" open={open} setOpen={setOpen}>
      <List {...rest} />
    </Fold>
  );
}

function List({ account, freed, fail }: Omit<DevicesProps, 'open' | 'setOpen'>) {
  const { sync } = useDevice();
  const { stays } = useSession();
  const { halted, features } = useStatus();
  const [read, setRead] = useState<readonly ListedDevice[] | Trouble | null>(null);
  const once = useOneByOne();
  const here = useRef(true);
  const load = useCallback(async () => {
    const got = await sync.devices(account);
    if (here.current) setRead(got.type === 'listed' ? got.devices.filter((one) => !one.here) : got);
  }, [sync, account]);
  useEffect(() => {
    here.current = true;
    void load();
    return () => void (here.current = false);
  }, [load]);

  if (read === null) return <p className={styles.more}>{WORDS.loading}</p>;
  if ('type' in read) {
    const why: Rest | null = read.type !== 'busy' || !dayOver(read.retryAfterMs) ? null : halted !== null || features.includes('sync') ? 'stopped' : 'busy';
    return why === null ? <Again says="つないだ端末を、いま読めません" act={load} /> : <Resting what="つないだ端末の一覧" why={why} />;
  }
  const remove = async (row: ListedDevice) => {
    clearFail('sync', 'switched');
    const still = stays(() => sync.seen(account).devices?.has(row.device) !== false);
    const got = await sync.remove(account, row.device);
    if (got.type !== 'removed') {
      fail('外せませんでした', got, still);
      return false;
    }
    setRead((now) => (now !== null && !('type' in now) ? now.filter(({ device }) => device !== row.device) : now));
    announce(`${traitWords(row.traits)}を外しました`);
    freed();
    return true;
  };
  return (
    <div data-devices="" tabIndex={-1} className={styles.devices}>
      {read.length === 0 ? (
        <p className={styles.more}>ほかにつないだ端末は、ありません</p>
      ) : (
        <>
          <ul>
            {read.map((row) => (
              <Row key={row.device} row={row} once={once} remove={() => remove(row)} />
            ))}
          </ul>
          <p className={styles.more}>外した端末は、同期が止まります。その端末のデータは、消えません。</p>
        </>
      )}
    </div>
  );
}

function Row({ row, once, remove }: { row: ListedDevice; once: ReturnType<typeof useOneByOne>; remove: () => Promise<boolean> }) {
  const self = useRef<HTMLLIElement>(null);
  useHandOff(self, '[data-devices]');
  const [leaving, setLeaving] = useState(false);
  const name = traitWords(row.traits);
  const linked = `${whenWord(row.linkedAt)} につないだ`;
  /** 受けたときだけ、送っていると言う。 */
  const press = async () => {
    setLeaving(true);
    try {
      return await remove();
    } finally {
      setLeaving(false);
    }
  };
  return (
    <li ref={self} className={styles.row}>
      <p className={styles.text}>
        <span className={styles.name}>{name}</span> <span className={styles.what}>{linked}</span>
      </p>
      <Button
        tone="ghost"
        size="s"
        aria-label={`${name}（${linked}）を外す`}
        pending={leaving}
        onClick={() => void once(press)}
      >
        外す
      </Button>
    </li>
  );
}
