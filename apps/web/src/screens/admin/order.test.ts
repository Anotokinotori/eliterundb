import { expect, test } from 'vitest';
import { lineUp } from './order.ts';

const kind = (what: string, ats: readonly number[] | null, upTo: number | null = null) => ({ what, upTo, items: ats?.map((at) => ({ key: `${what}${at}`, at })) ?? null });
const keys = (...given: Parameters<typeof lineUp>) => lineUp(...given).map(({ key }) => key);

test('どの種類も混ぜて、古い順。読めていない種類は、飛ばす', () => {
  expect(keys([kind('a', [1, 4]), kind('b', [2, 3]), kind('c', null)], [], null)).toEqual(['a1', 'b2', 'b3', 'a4']);
});

test('続きを読んでいない種類があれば、読んである分の終わりより新しいものは、まだ出さない', () => {
  expect(keys([kind('a', [1, 4, 9]), kind('b', [2, 3], 5)], [], null)).toEqual(['a1', 'b2', 'b3', 'a4']);
  expect(keys([kind('a', [1, 9]), kind('b', [], 5)], [], null)).toEqual(['a1']);
  expect(keys([kind('a', [1, 9]), kind('b', [], 5)], [], 'a9')).toEqual(['a1', 'a9']); // 開いている1件は、消えない
});

test('後回しは、後回しにした順に、後ろへ', () => {
  expect(keys([kind('a', [1, 4]), kind('b', [2, 3])], ['b2', 'a1'], null)).toEqual(['b3', 'a4', 'b2', 'a1']);
});
