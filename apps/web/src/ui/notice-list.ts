// 出て消える知らせの並び（DK-0102）。画面の外（同期など）からも出せるように、React の外に、1つだけ持つ。
// 見せる側は Notices（notices.tsx。UiProvider が置く）。

export type Notice = {
  /** 1文。何が起きたか。 */
  text: string;
  /** done：済んだこと。読む時間が過ぎると消える。fail：うまくいかなかったこと。閉じるまで残る。 */
  tone?: 'done' | 'fail';
  /** その場でできること（取り消す・もう一度）。押すと、知らせは消える。 */
  action?: { label: string; onClick: () => void };
  /** 同じことの知らせの印。同じ印の fail が出ていれば、並べずに入れ替える。 */
  key?: string;
};
export type Shown = Notice & { id: number };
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
  return { ...list, fails: list.fails.with(at, old.text === item.text ? { ...item, id: old.id } : item) };
}

export function drop(list: List, id: number): List {
  if (list.next?.id === id) return { ...list, next: undefined };
  if (list.now?.id === id) return { ...list, now: list.next, next: undefined, held: false };
  return list.fails.some((f) => f.id === id) ? { ...list, fails: list.fails.filter((f) => f.id !== id) } : list;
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
let said: { id: number; text: string } | null = null;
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
  hold: (id: number, held: boolean) => change(hold(list, id, held)),
};

/** 知らせを出す。返す関数を呼ぶと、消える（もう要らなくなったとき）。 */
export function notify(notice: Notice) {
  const id = ++count;
  change(add(list, { ...notice, id }));
  return () => notices.drop(id);
}

/** 目には見せずに、読み上げだけに伝える（形や位置で分かることを、耳にも伝えるとき）。 */
export function announce(text: string) {
  said = { id: ++count, text };
  for (const tell of watchers) tell();
}
