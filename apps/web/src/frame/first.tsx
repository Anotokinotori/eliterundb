// 初回発見の印と、初めて開いた画面の吹き出し（UI-DEC-0008・0010。DK-0164）。どの入口に付けるかは app/firsts.ts が決める。
import { useEffect, useLayoutEffect, useRef } from 'react';
import { useFirsts } from '../app/context.tsx';
import type { FirstKey } from '../app/firsts.ts';
import { FirstMark } from '../ui/first-mark.tsx';
import { useHandOff } from '../ui/hand-off.ts';
import { IconButton } from '../ui/icon-button.tsx';
import { CloseIcon } from '../ui/icons.tsx';
import { announce } from '../ui/notice-list.ts';
import { watchSize } from '../ui/size.ts';
import { WORDS } from '../ui/words.ts';
import styles from './first.module.css';

/** 入口の中（名前の文の、すぐ後ろ）に置く。まだ開いていなければ、印と、読み上げの言葉を出す。名前を `aria-label` で付ける入口では、useFirsts と FirstMark を使う。 */
export function First({ of, className }: { of: FirstKey; className?: string | undefined }) {
  const { fresh } = useFirsts();
  if (!fresh.has(of)) return null;
  return (
    <>
      <span className="sr-only">{WORDS.unopened}</span>
      <FirstMark className={className} />
    </>
  );
}

/** 初めて開いた画面で、できることを1文で言う。流れの中に置くので、中身にも、画面の端に留まる物にも重ならない。焦点は動かさない。 */
export function FirstNote({ says, onClose }: { says: string; onClose: () => void }) {
  const self = useRef<HTMLDivElement>(null);
  useHandOff(self, '#root');
  useEffect(() => announce(says), [says]);
  // 尾を、いまの所の名前に向ける：同じ行に並んでいれば横へ、次の行に落ちていれば上へ。
  const point = () => {
    const el = self.current;
    const name = el?.parentElement?.querySelector('[aria-current="page"]')?.getBoundingClientRect();
    if (!el || !name) return;
    const box = el.getBoundingClientRect();
    el.toggleAttribute('data-below', box.top + box.height / 2 > name.bottom);
    el.style.setProperty('--tail', `${Math.max(16, Math.min(name.left + name.width / 2 - box.left, box.width - 28))}px`);
  };
  useLayoutEffect(point);
  // 見張るのは、行のほう：窓の幅が変わると、自分の大きさは同じまま、次の行へ落ちることがある。
  useLayoutEffect(() => (self.current?.parentElement ? watchSize([self.current.parentElement], point) : undefined), []);
  return (
    <div ref={self} role="note" className={styles.note}>
      <p>{says}</p>
      <IconButton label="この案内を閉じる" icon={CloseIcon} onClick={onClose} className={styles.shut} />
    </div>
  );
}
