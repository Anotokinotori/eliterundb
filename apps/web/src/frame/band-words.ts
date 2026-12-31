// 枠の帯の言葉（DK-0168）。
import type { PageKey } from '@eliterundb/domain';
import type { Busy, BusyPart } from '../app/status.ts';

/** 使い道の名前。page：その画面ができるまでは、言わない（無い物が止まっているとは、言わない）。 */
const PARTS: Record<BusyPart, { word: string; page?: PageKey }> = {
  shown: { word: '公開記録', page: 'home' },
  login: { word: 'ログイン' },
  sync: { word: '同期' },
  submit: { word: '記録の申請', page: 'submit' },
  ai: { word: 'AI相談', page: 'ai' },
};
/** 止まっている物の並び。 */
export const stoppedWords = (parts: readonly BusyPart[], made: (page: PageKey) => boolean) =>
  parts
    .map((part) => PARTS[part])
    .filter(({ page }) => page === undefined || made(page))
    .map(({ word }) => word)
    .join('・');

/** 戻る見込み：「朝9時ごろ」「あすの朝9時ごろ」。時刻は、見ている人の時計で言う。 */
export function backWord({ back }: Pick<Busy, 'back'>, now: number): string {
  const at = new Date(back + 30 * 60_000); // いちばん近い、ちょうどの時刻
  const hour = at.getHours();
  const today = at.toDateString() === new Date(now).toDateString();
  return `${today ? '' : 'あすの'}${hour >= 4 && hour < 12 ? '朝' : ''}${hour}時ごろ`;
}

/** 消える日：「1月3日（日）」。後ろへずれることがあるので、文では「予定」と言う（DK-0079・DK-0082）。 */
export function dueWord(at: number): string {
  const day = new Date(at);
  return `${day.getMonth() + 1}月${day.getDate()}日（${'日月火水木金土'[day.getDay()]}）`;
}

/** いつの知らせか：「12月25日 14:05」。 */
export function whenWord(at: number): string {
  const time = new Date(at);
  return `${time.getMonth() + 1}月${time.getDate()}日 ${time.getHours()}:${String(time.getMinutes()).padStart(2, '0')}`;
}
