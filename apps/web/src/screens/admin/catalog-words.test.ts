import type { CatalogEntry, CatalogFacts } from '@eliterundb/domain';
import { expect, test } from 'vitest';
import { changesIn, type Found, findIn, goneWord, isCounted, type Review, sortWord, taken } from './catalog-words.ts';

const hero = { kind: 'character', key: '19999991', name: { ja: '試験の人', en: 'Test Hero' }, rarity: 5, element: 'pyro', weaponType: 'sword', icon: 'UI_Test_Hero' } as CatalogFacts;
const blade = { kind: 'weapon', key: '19991', name: { ja: '試験の剣', en: 'Test Blade' }, rarity: 4, weaponType: 'sword', icon: 'UI_Test_Blade' } as CatalogFacts;
const set = { kind: 'artifactSet', key: '19999', name: { ja: '試験のセット', en: 'Test Set' }, icon: 'UI_Test_Set' } as CatalogFacts;
const row = (found: CatalogFacts, foundAt = 1, current: CatalogEntry | null = null): Found => ({ foundAt, found, current });
const review = (waiting: readonly Found[], declined: readonly Found[] = [], waitingTotal = waiting.length) => ({ waiting, waitingTotal, declined, declinedTotal: declined.length }) as unknown as Review;

test('種類と、決まっているものだけを、1行で。分けを選ぶのは、★5 のキャラと武器だけ', () => {
  const traveler = { ...hero, element: null, weaponType: null } as CatalogFacts;
  expect([hero, traveler, blade, set].map((one) => [sortWord(one), isCounted(one)])).toEqual([['キャラ・★5・炎・片手剣', true], ['キャラ・★5', true], ['武器・★4・片手剣', false], ['聖遺物のセット', false]]);
});

test('いまの表と違う所だけを、前と後で。まだ表に無ければ、null', () => {
  const was = { ...hero, name: { ja: '試験の人', en: 'Old Hero' }, element: null, icon: 'UI_Old', cost: 'limited5' } as CatalogEntry;
  expect(changesIn(row(hero))).toBeNull();
  expect(changesIn(row(hero, 1, was))).toEqual([{ what: '英語の名前', was: 'Old Hero', now: 'Test Hero' }, { what: '元素', was: '決まっていない', now: '炎' }, { what: '絵', was: 'UI_Old', now: 'UI_Test_Hero' }]);
});

test('済ませた1件は、並びと数から外れる。載せないと決めた分は、決め直せるように残る', () => {
  const all = review([row(hero, 1), row(blade, 2)], [row(set, 3)], 9);
  const approved = taken(all, row(hero, 1), false);
  expect([approved.waiting.map(({ found }) => found.key), approved.waitingTotal, approved.declined.length]).toEqual([['19991'], 8, 1]);
  const declined = taken(all, row(hero, 1), true);
  expect([findIn(declined, 'character:19999991', false), findIn(declined, 'character:19999991', true)?.foundAt]).toEqual([undefined, 1]);
  const again = taken(declined, row(hero, 1), false); // 決め直して、承認した
  expect([again.waitingTotal, again.declined.map(({ found }) => found.key)]).toEqual([8, ['19999']]);
  expect(findIn(null, 'weapon:19991', true)).toBeUndefined();
});

test('一覧に無くなった1件：出しきれない分があれば、後ろに回ったのかもしれないと言う', () => {
  expect([null, '承認'].flatMap((sent) => [review([]), review([row(hero)], [], 2)].map((all) => goneWord('物', sent, all)))).toEqual([
    '物は、もう確認待ちにありませんでした',
    '物は、いま出している分に、もうありません。ほかの端末で済んだか、中身が変わって、後ろに回っています',
    '物は、もう確認待ちにありません。承認が届いたか、ほかの端末で済んでいます',
    '物は、いま出している分に、もうありません。承認が届いたか、ほかの端末で済んだか、中身が変わって、後ろに回っています',
  ]);
});
