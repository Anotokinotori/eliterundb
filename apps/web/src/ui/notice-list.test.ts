import { describe, expect, test } from 'vitest';
import { add, drop, EMPTY, hold, lasts, type List, type Notice, visible } from './notice-list.ts';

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
});

test('出ている長さは、読む字の数と、押せる物があるかで決まる', () => {
  expect(lasts({ text: '複製しました' })).toBe(4000);
  expect(lasts({ text: 'あ'.repeat(40) })).toBe(7500);
  expect(lasts({ text: '複製しました', action: { label: '取り消す', onClick: () => {} } })).toBe(8000);
});
