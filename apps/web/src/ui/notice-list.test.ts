import { describe, expect, test, vi } from 'vitest';
import { add, announce, clearFail, drop, dropFail, EMPTY, hold, lasts, leave, type List, type Notice, notices, notify, recheck, visible } from './notice-list.ts';

const texts = (list: List) => visible(list).map((n) => n.text);
/** 続けて出す。id は、出した順。 */
const show = (list: List, ...items: Notice[]) => items.reduce((all, item) => add(all, { ...item, id: Math.max(0, ...visible(all).map((n) => n.id), ...all.fails.map((n) => n.id), all.next?.id ?? 0) + 1 }), list);
const fail = (text: string, key?: string): Notice => ({ tone: 'fail', text, ...(key && { key }) });

describe('済んだことの知らせ', () => {
  test('新しいものが、前のものと替わる', () => {
    expect(texts(show(EMPTY, { text: 'A' }, { text: 'B' }))).toEqual(['B']);
  });
  test('指しているあいだは替わらず、離れると、いちばん新しいものに替わる', () => {
    const held = show(hold(show(EMPTY, { text: 'A' }), 1, true), { text: 'B' }, { text: 'C' });
    expect(texts(held)).toEqual(['A']);
    expect(texts(hold(held, 1, false))).toEqual(['C']);
    expect(texts(drop(held, 1))).toEqual(['C']);
    expect(hold(held, 1, false).held).toBe(false);
  });
  test('待っているものを、出る前に消せる', () => {
    const held = show(hold(show(EMPTY, { text: 'A' }), 1, true), { text: 'B' });
    expect(texts(hold(drop(held, held.next?.id ?? 0), 1, false))).toEqual(['A']);
  });
  test('もう出ていない知らせを離れても、いまの知らせに効かない', () => {
    const list = show(EMPTY, { text: 'A' }, { text: 'B' });
    expect(hold(list, 1, true)).toBe(list);
  });
});

describe('うまくいかなかったことの知らせ', () => {
  test('済んだことの知らせが来ても、残る。古い順に並ぶ', () => {
    expect(texts(show(EMPTY, fail('A'), { text: 'B' }, fail('C'), { text: 'D' }))).toEqual(['A', 'C', 'D']);
  });
  test('見せるのは2つまで。閉じると、待っていたものが出る', () => {
    const list = show(EMPTY, fail('A'), fail('B'), fail('C'));
    expect(texts(list)).toEqual(['A', 'B']);
    expect(texts(drop(list, 1))).toEqual(['B', 'C']);
  });
  test('同じ印のものは、並べない。文が同じなら、出ているものを残す', () => {
    const list = show(EMPTY, fail('A', 'send'), fail('B'));
    const again = show(list, fail('A', 'send'));
    expect(visible(again).map((n) => n.id)).toEqual([1, 2]);
    const changed = show(list, fail('A2', 'send'));
    expect(texts(changed)).toEqual(['B', 'A2']);
    expect(changed.fails).toHaveLength(2);
  });
  test('消え始めたものと、同じ印なら、同じ文でも、新しいものが、その場で替わる', () => {
    const list = leave(show(EMPTY, fail('A', 'send'), fail('B'), fail('C')), 1);
    const again = show(list, fail('A', 'send'));
    // 待っているもの（C）より先に出る。押したことの答えだから。
    expect(visible(again).map((n) => [n.id, n.text, n.leaving])).toEqual([[2, 'B', undefined], [4, 'A', undefined]]);
    // 前のものが、あとから消え終わっても、残る。
    expect(drop(again, 1)).toBe(again);
    // もう1度、同じことが起きても、並べない。
    expect(show(again, fail('A', 'send')).fails.map((n) => n.id)).toEqual([4, 2, 3]);
  });
  test('消え始めるのは、1度だけ。もう無いものなら、並びは変わらない', () => {
    const list = show(EMPTY, fail('A'), { text: 'B' });
    for (const id of [1, 2]) {
      const gone = leave(list, id);
      expect(visible(gone).map((n) => n.leaving === true)).toEqual([id === 1, id === 2]);
      expect(leave(gone, id)).toBe(gone);
    }
    expect(leave(list, 3)).toBe(list);
  });
});

test('知らせを出して返る関数を呼ぶと、消える。同じ失敗が続いたあとの、どの回のものでも', () => {
  for (const which of [0, 1, 2]) {
    const close = ['A', 'A', 'A'].map((text) => notify(fail(text, 'send')));
    const other = notify({ text: 'B', key: 'send' });
    expect(texts(notices.list())).toEqual(['A', 'B']);
    close[which]?.();
    expect(texts(notices.list())).toEqual(['B']);
    other();
    expect(texts(notices.list())).toEqual([]);
  }
});

test('やり直すときに、前の失敗を下げる。見せている物は、消え始め、まだ見せていない物は、すぐ外れる。ほかの知らせは、そのまま', () => {
  const close = ['A', 'B', 'C'].map((text) => notify(fail(text, text)));
  close.push(notify({ text: 'D', key: 'A' }));
  const now = () => notices.list().fails.map(({ text, leaving }) => (leaving ? `${text}（消える途中）` : text));
  clearFail('A');
  clearFail('C');
  clearFail('無い物');
  expect(now()).toEqual(['A（消える途中）', 'B']);
  expect(notices.list().now?.text).toBe('D');
  // すぐに、また失敗したら、新しい知らせになる。
  const again = notify(fail('A', 'A'));
  expect(now()).toEqual(['A', 'B']);
  dropFail('A', '無い物'); // 見せている物も、すぐ外す
  expect(now()).toEqual(['B']);
  for (const one of [...close, again]) one();
  expect(texts(notices.list())).toEqual([]);
});

describe('まだ当たるか（still）', () => {
  test('出すときに、もう当たらなければ、出さない。返す関数を呼んでも、ほかの知らせは、そのまま', () => {
    const other = notify(fail('A', 'send'));
    const close = notify({ ...fail('B', 'send'), still: () => false });
    expect(texts(notices.list())).toEqual(['A']);
    close();
    expect(texts(notices.list())).toEqual(['A']);
    other();
    expect(texts(notices.list())).toEqual([]);
  });
  test('分かっていることが替わったら、もう当たらない物だけを下げる。見せている物は、消え始め、まだ見せていない物は、すぐ外れる', () => {
    const over = new Set<string>();
    const close = ['A', 'B', 'C', 'D'].map((text) => notify({ ...fail(text, text), still: () => !over.has(text) }));
    close.push(notify(fail('E', 'E')), notify({ text: 'F' }));
    const now = () => notices.list().fails.map(({ text, leaving }) => (leaving ? `${text}（消える途中）` : text));
    recheck();
    expect(now()).toEqual(['A', 'B', 'C', 'D', 'E']);
    for (const text of ['A', 'C', 'D', 'E']) over.add(text);
    recheck();
    recheck();
    expect(now(), '決めていない物（E）は、下げない').toEqual(['A（消える途中）', 'B', 'E']);
    expect(notices.list().now?.text).toBe('F');
    for (const one of close) one();
    expect(texts(notices.list())).toEqual([]);
  });
});

test('読み上げだけに伝える文は、同じときに2つ来ても、どちらも残り、しばらくすると外れる', () => {
  vi.useFakeTimers();
  try {
    const said = () => notices.said().map((one) => one.text);
    announce('送っています');
    announce('新しい版があります');
    expect(said()).toEqual(['送っています', '新しい版があります']);
    vi.advanceTimersByTime(3000);
    announce('送っています');
    vi.advanceTimersByTime(2000);
    expect(said()).toEqual(['送っています']);
    vi.advanceTimersByTime(3000);
    expect(said()).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

test('出ている長さは、読む字の数と、押せる物があるかで決まる', () => {
  expect(lasts({ text: '複製しました' })).toBe(4000);
  expect(lasts({ text: 'あ'.repeat(40) })).toBe(7500);
  expect(lasts({ text: '複製しました', action: { label: '取り消す', onClick: () => {} } })).toBe(8000);
});
