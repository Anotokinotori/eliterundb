import { addressOf } from '@eliterundb/domain';
import { useRanOnce } from '../app/live.ts';
import { FixedLink } from './dock.tsx';

const HUNT = '自分の狩り';

/** 公開記録のホームの、固定のボタン（UI-DEC-0009・0131）。ホームの画面が置く。実走を残したことが無ければ、始めることを言う。 */
export function HuntButton() {
  const ran = useRanOnce();
  // 読めるまでは、文を空けておく（あとから替わって見えないように）。行けることは、はじめから同じ。
  return (
    <FixedLink to={addressOf('hunt')} badge="MY HUNT" {...(ran === undefined && { 'aria-label': HUNT })}>
      {ran === undefined ? null : ran ? HUNT : '狩りを始める'}
    </FixedLink>
  );
}
