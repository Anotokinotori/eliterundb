/** 続けて2度押したとみる、間と、ずれ。 */
const AGAIN = { ms: 500, px: 24 };
type Press = Pick<MouseEvent, 'timeStamp' | 'clientX' | 'clientY'>;
let last: Press = { timeStamp: -Infinity, clientX: 0, clientY: 0 };
/** 1つ前に押したこと。 */
let before = last;
let at: HTMLElement | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener(
    'click',
    ({ timeStamp, clientX, clientY, detail, target }) => {
      before = last;
      last = { timeStamp, clientX, clientY };
      const { activeElement } = document;
      // 欄で Enter を押すと、ブラウザが、送るボタンを押したことにする（detail は 0）。焦点は、欄のまま。
      const typed = detail === 0 && activeElement instanceof HTMLInputElement ? activeElement : null;
      at = typed ?? (target instanceof Element ? target.closest<HTMLElement>('a, button') : null);
    },
    true,
  );
  window.addEventListener('focusin', ({ target }) => {
    if (target !== at) at = null;
  });
}

/** いちばん後に押したリンクかボタン（キーで押したときも）。欄で Enter を押したときは、その欄。そのあと焦点がほかへ移っていれば、null。
 *  窓を閉じたとき、焦点を戻す先に使う：WebKit は、押したリンク（Mac では、ボタンも）に、焦点を置かない。 */
export const pressed = () => at;

/**
 * 借りた部品は「外を押した」と言うが、閉じてはいけないときか。外を押すと閉じる部品は、どれも、閉じる前にこれを見る（DK-0097・DK-0107）。
 * - 押し始めた所と放した所が違うと、click は、両方を含む物（body など）に届く。中の字を選び取って、外で放しただけのとき。
 * - 出て消える知らせを押した（キーで、知らせのボタンを押したときも）。
 * - 開くボタンを、続けて2度押した。2度めは、いま出てきた幕に当たる（iOS の Safari は、2度めだと知らせないので、時刻と場所で見る）。
 */
export function falsePress({ reason, event }: { reason: string; event: Event }): boolean {
  const hit = reason === 'outside-press' ? event.target : null;
  if (!(hit instanceof Element)) return false;
  const again = event.type === 'click' && last.timeStamp - before.timeStamp < AGAIN.ms && Math.hypot(last.clientX - before.clientX, last.clientY - before.clientY) < AGAIN.px;
  return again || hit.contains(document.body) || hit.closest('[data-notice]') !== null;
}
