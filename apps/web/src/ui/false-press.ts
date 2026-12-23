/**
 * 借りた部品は「外を押した」と言うが、閉じてはいけないときか。外を押すと閉じる部品は、どれも、閉じる前にこれを見る（DK-0097・DK-0102）。
 * - 押し始めた所と放した所が違うと、click は、両方を含む物（body など）に届く。中の字を選び取って、外で放しただけのとき。
 * - 出て消える知らせを押した（キーで、知らせのボタンを押したときも）。
 */
export function falsePress({ reason, event }: { reason: string; event: Event }): boolean {
  const at = reason === 'outside-press' ? event.target : null;
  return at instanceof Element && (at.contains(document.body) || at.closest('[data-notice]') !== null);
}
