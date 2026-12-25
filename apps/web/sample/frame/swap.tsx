// 端末の保存を読む口（src/app/live.ts）に、替わる関数を渡す画面。Dexie が入るので、分けた束で届ける。
import { addressOf, hasMark } from '@eliterundb/domain';
import { useCallback, useState } from 'react';
import { useDevice } from '../../src/app/device.tsx';
import { useLive } from '../../src/app/live.ts';
import { FixedLink } from '../../src/frame/dock.tsx';
import { Button } from '../../src/ui/button.tsx';

const WHICH = ['甲', '乙', '読めない'];
/** 描いた値を、全部書き留める。 */
const drawn: string[] = [];

export function Swap() {
  const { records } = useDevice();
  const [which, setWhich] = useState('甲');
  const read = useCallback(async () => {
    const times = await records.firstTimes();
    if (which === '読めない') throw new Error(which);
    return `${which}の${hasMark(times, 'look.swap') ? '後' : '前'}`;
  }, [records, which]);
  drawn.push(`${which}：${useLive(read, 'だめ') ?? 'まだ'}`);
  Object.assign(globalThis, { records, drawn });
  return (
    <>
      <h1 className="sr-only">読む口</h1>
      {WHICH.map((name) => (
        <Button key={name} onClick={() => setWhich(name)}>
          {name}
        </Button>
      ))}
      {/* 文が、まだ決まらない、固定のボタン。 */}
      <FixedLink to={addressOf('guide')} badge="GUIDE" aria-label="使い方">
        {null}
      </FixedLink>
    </>
  );
}
