// 出て消える知らせの並び（DK-0107）。画面の外（同期など）からも出せるように、React の外に、1つだけ持つ。
// 見せる側は Notices（notices.tsx。UiProvider が置く）。

export type Notice = {
  /** 1文。何が起きたか。 */
  text: string;
  /** done：済んだこと。読む時間が過ぎると消える。fail：うまくいかなかったこと。閉じるまで残る。 */
  tone?: 'done' | 'fail';
  /** その場でできること（取り消す・もう一度）。押すと、知らせは消える。 */
  action?: { label: string; onClick: () => void };
  /** 同じことの知らせの印。同じ印の fail が出ていれば（消えていく途中でも）、並べずに入れ替える。やり直せることなら、付けて、やり直すときに clearFail で下げる。 */
  key?: string;
  /** まだ当たるか（fail だけ）。出すときと、分かっていることが替わったとき（recheck）に見て、もう当たらなければ、出さない・下げる：ほかのタブや端末で済んだ、できたのに答えだけが届かなかった。 */
  still?: () => boolean;
};
export type Shown = Notice & {
  id: number;
  /** 消え始めた。消え終わるまでは、並びに残る。 */
  leaving?: true;
};
export type List = {
  /** 出ている done。1つだけ。 */
  now?: Shown | undefined;
  /** now を指しているあいだに来た done。離れると、now と替わる。 */
  next?: Shown | undefined;
  held: boolean;
  fails: readonly Shown[];
};

/** 1度に見せる fail の数。残りは、閉じるのを待つ。 */
const FAILS = 2;
export const EMPTY: List = { held: false, fails: [] };

export function add(list: List, item: Shown): List {
  if (item.tone !== 'fail') return list.now && list.held ? { ...list, next: item } : { ...list, now: item, next: undefined, held: false };
  const at = item.key === undefined ? -1 : list.fails.findIndex((f) => f.key === item.key);
  const old = list.fails[at];
  if (!old) return { ...list, fails: [...list.fails, item] };
  // 同じ文なら、出ているものを残す（読み上げ直さない。押しかけたボタンも、動かない）。
  // 消え始めたものは、同じ文でも、新しいものに替える（残すと、一緒に消える。並べると、下に出てから、上へ跳ねる）。
  return { ...list, fails: list.fails.with(at, old.text === item.text && !old.leaving ? { ...item, id: old.id } : item) };
}

export function drop(list: List, id: number): List {
  if (list.next?.id === id) return { ...list, next: undefined };
  if (list.now?.id === id) return { ...list, now: list.next, next: undefined, held: false };
  return list.fails.some((f) => f.id === id) ? { ...list, fails: list.fails.filter((f) => f.id !== id) } : list;
}

/** 消え始める。消え終わったら、drop する。もう消え始めているか、無ければ、並びは変わらない。 */
export function leave(list: List, id: number): List {
  if (list.now?.id === id) return list.now.leaving ? list : { ...list, now: { ...list.now, leaving: true } };
  return list.fails.some((f) => f.id === id && !f.leaving) ? { ...list, fails: list.fails.map((f) => (f.id === id ? { ...f, leaving: true } : f)) } : list;
}

export function hold(list: List, id: number, held: boolean): List {
  if (list.now?.id !== id || list.held === held) return list;
  return held || !list.next ? { ...list, held } : { ...list, now: list.next, next: undefined, held: false };
}

/** 見せるもの。古い順（出ているものの位置が、新しいもので動かない）。 */
export const visible = ({ now, fails }: List) => [...fails.slice(0, FAILS), ...(now ? [now] : [])].sort((a, b) => a.id - b.id);

/** 消えるまでの長さ（ミリ秒）。気づいて目を移すまでと、読む時間（1秒に8字）。押せる物があるときは、決めて押すまでの分を足す。 */
export const lasts = ({ text, action }: Notice) => Math.max(4000, 2500 + text.length * 125) + (action ? 4000 : 0);

let list = EMPTY;
let said: readonly { id: number; text: string }[] = [];
let count = 0;
const watchers = new Set<() => void>();
function change(next: List) {
  if (next === list) return;
  list = next;
  for (const tell of watchers) tell();
}

export const notices = {
  subscribe: (tell: () => void) => {
    watchers.add(tell);
    return () => void watchers.delete(tell);
  },
  list: () => list,
  said: () => said,
  drop: (id: number) => change(drop(list, id)),
  /** 消え始めさせる。返すのは、いま消え始めたか（前から消え始めていれば、false）。 */
  leave: (id: number) => {
    const before = list;
    change(leave(list, id));
    return list !== before;
  },
  hold: (id: number, held: boolean) => change(hold(list, id, held)),
};

/** 知らせを出す。返す関数を呼ぶと、消える（もう要らなくなったとき）。 */
export function notify(notice: Notice) {
  const { tone, key, still } = notice;
  if (still?.() === false) return () => {};
  const id = ++count;
  change(add(list, { ...notice, id }));
  // 同じ文の失敗がもう出ていれば、出ているほう（前の id）が、この知らせになる。
  const same = tone === 'fail' && key !== undefined ? list.fails.find((f) => f.key === key) : undefined;
  return () => notices.drop(same?.id ?? id);
}

/** やり直すときに、前の失敗の知らせ（同じ印の fail）を下げる。閉じるまで残る知らせなので、下げないと、できたあとも残る。 */
export const clearFail = (...keys: string[]) => takeDown(({ key }) => key !== undefined && keys.includes(key));

/** clearFail と同じ。消えていく動きを見せずに、すぐ外す（ページから出るとき：止まったページには、動きの途中が残る）。 */
export const dropFail = (...keys: string[]) => takeDown(({ key }) => key !== undefined && keys.includes(key), true);

/** 分かっていることが替わるたびに呼ぶ（ログインの今・同期のつなぎ・サーバーの一覧）。もう当たらない失敗の知らせ（still）を下げる。 */
export const recheck = () => takeDown(({ still }) => still?.() === false);

function takeDown(isOver: (one: Shown) => boolean, isNow = false) {
  for (const [at, one] of list.fails.entries()) {
    if (!isOver(one)) continue;
    if (at < FAILS && !isNow) notices.leave(one.id);
    else notices.drop(one.id); // すぐ外すか、まだ、見せていない
  }
}

function say(next: typeof said) {
  said = next;
  for (const tell of watchers) tell();
}

/** 目には見せずに、読み上げだけに伝える（形や位置で分かることを、耳にも伝えるとき）。5秒で外す（あとから画面を読み進めた人に、済んだことを読ませない）。 */
export function announce(text: string) {
  const one = { id: ++count, text };
  say([...said, one]); // 同じときに2つ来ても、前のものを消さない
  setTimeout(() => say(said.filter((other) => other !== one)), 5000);
}
