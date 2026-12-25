// 画面の一部だけが、止まっている・休んでいるとき、その場所に出す小さな知らせ（DK-0166）。画面の、ほかの所は、そのまま使える。
import type { ApiReply } from '@eliterundb/api-contract';
import { useStatus } from '../app/context.tsx';
import { dayOver } from '../app/status.ts';
import { Empty } from '../ui/empty.tsx';
import { backWord } from './band-words.ts';

/** stopped：止めている。resting：使う量を抑えるために、休んでいる。busy：1日の枠が尽きた。 */
export type Rest = 'stopped' | 'resting' | 'busy';

/** 答えから、休んでいる訳を読む。休んでいるのでなければ、null（うまくいった・届かなかった・ほかの断り。その人の要求が続きすぎただけのときも）。 */
export function restOf(reply: ApiReply<unknown>): Rest | null {
  if (reply.type === 'busy') return dayOver(reply.retryAfterMs) ? 'busy' : null;
  if (reply.type !== 'refused') return null;
  if (reply.code === 'feature-stopped' || reply.code === 'maintenance') return 'stopped';
  return reply.code === 'feature-resting' ? 'resting' : null;
}

/** what：その場所にあるはずの物の名前（「公開記録の一覧」）。後ろに「は」が付く。className：中身が入る所の大きさ。 */
export function Resting({ what, why, className }: { what: string; why: Rest; className?: string }) {
  const { busy } = useStatus();
  const says = why === 'stopped' ? 'メンテナンス中です' : why === 'busy' && busy ? `${backWord(busy, busy.at)}に戻ります` : 'いま休んでいます';
  return (
    <Empty {...(className !== undefined && { className })}>
      {what}は、{says}
    </Empty>
  );
}
