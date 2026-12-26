import { useEffect, useRef, useState } from 'react';
import { Button } from '../../ui/button.tsx';
import { useHandOff } from '../../ui/hand-off.ts';
import { announce } from '../../ui/notice-list.ts';
import styles from './account.module.css';

/** 読めなかった所の、1行の知らせと「もう一度」。act：読み直して、答えが来たら済む（読めたら、使う側が、これを外す）。 */
export function Again({ says, act }: { says: string; act: () => Promise<void> }) {
  const self = useRef<HTMLParagraphElement>(null);
  useHandOff(self, 'main');
  const [trying, setTrying] = useState(false);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  const press = async () => {
    setTrying(true);
    await act();
    if (!here.current) return;
    setTrying(false);
    announce(says); // また読めなかった。文は替わらないので、読み上げには、ここで伝える
  };
  return (
    <p ref={self} className={styles.again}>
      <span>{says}</span>
      <Button size="s" pending={trying} onClick={() => void press()}>
        もう一度
      </Button>
    </p>
  );
}
