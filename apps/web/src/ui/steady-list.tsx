// 押すと消える行・戻せない行の並び。上の行が増えたり消えたりして、ひとりでにずれた直後の押しを受けない（steady.ts）。
import { type ComponentProps, type RefObject, useRef } from 'react';
import { useSteady } from './steady.ts';

type SteadyListProps = Omit<ComponentProps<'ul'>, 'ref' | 'onClickCapture'> & { box?: RefObject<HTMLUListElement | null> };

/** 見張るのは、並びが出ているあいだだけ：出したり消したりする並びでは、外側の部品でなく、これを使う。 */
export function SteadyList({ box, ...list }: SteadyListProps) {
  const own = useRef<HTMLUListElement>(null);
  const at = box ?? own;
  return <ul {...list} ref={at} onClickCapture={useSteady(at)} />;
}
