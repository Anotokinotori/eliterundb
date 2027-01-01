import { STOP_NAMES } from '@eliterundb/api-contract';
import { expect, test } from 'vitest';
import { idIn } from './id-in.ts';
import { doesOf, GROUPS, haltWith, heldIn, nameOf, WORDS } from './stop-words.ts';

test('ボタンで止められる物は、どれも1度ずつ並ぶ。英字の名前は、見せない', () => {
  expect(['site', ...GROUPS.flatMap(({ names }) => names)].sort()).toEqual([...STOP_NAMES].sort());
  for (const { name, does } of Object.values(WORDS)) expect(`${name}${does}`).not.toMatch(/[a-z]/i);
  expect(new Set(Object.values(WORDS).map(({ name }) => name)).size).toBe(STOP_NAMES.length);
  expect([nameOf('pictures'), nameOf('gone')]).toEqual(['ゲームの画像', 'いまの版に無いもの（gone）']);
  expect([doesOf('map'), doesOf('gone')]).toEqual([WORDS.map.does, 'この名前が残っているあいだは、サイト全体が止まったままです。']);
});

test('設定に入れる値：いま入っている物を消さずに、並べる', () => {
  const held = heldIn({ site: false, later: true, features: ['sync', 'login'] });
  expect([haltWith(held, 'pictures'), haltWith(held, 'sync'), haltWith([], 'site')]).toEqual(['later sync login pictures', 'later sync login', 'site']);
  expect(heldIn({ site: true, later: false, features: [] })).toEqual(['site']);
});

test('打った字を、Discord の番号として読む', () => {
  expect(['123456789012345678', ' １２３４５６７８９０１２３４５ ', '12345678901234', '123456789012345678901', '12345678901234567a', ''].map(idIn)).toEqual(['123456789012345678', '123456789012345', null, null, null, null]);
});
