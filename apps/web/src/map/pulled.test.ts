import { expect, it } from 'vitest';
import type { MapGot } from '../sync/maps.ts';
import { Pulled } from './pulled.ts';

// 地図1枚ごとのデータを引く所（DK-0182）。答えの順は、試験が決める。

function make() {
  const asked: { readonly path: string; readonly answer: (got: MapGot<string>) => Promise<void> }[] = [];
  let changes = 0;
  const pulled = new Pulled((got: string) => got.toUpperCase(), () => {
    changes++;
  });
  const want = (map: string, path: string | null) =>
    pulled.want(map, path, () => new Promise((done) => {
      asked.push({ path: path ?? '', answer: async (got) => {
        done(got);
        await new Promise((next) => setTimeout(next));
      } });
    }));
  const answer = (at: number, got: string | null) => asked[at]?.answer(got === null ? { type: 'offline' } : { type: 'ok', value: got });
  return { pulled, want, answer, asked: () => asked.map(({ path }) => path).join(' '), changes: () => changes };
}

it('1度だけ頼み、届けば、その地図のものだけを返す', async () => {
  const { pulled, want, answer, asked, changes } = make();
  expect([want('1', 'a'), want('1', 'a'), asked()]).toEqual([null, null, 'a']);
  await answer(0, 'x');
  expect([want('1', 'a'), pulled.of('1'), pulled.of('2'), pulled.isLostOn('1'), changes(), asked()]).toEqual(['X', 'X', null, false, 1, 'a']);
  expect([want('2', null), pulled.isLostOn('2'), asked()]).toEqual([null, false, 'a']);
});

it('答えを待つあいだに、地図を行き来しても、重ねて頼まない', async () => {
  const { want, answer, asked } = make();
  for (const map of ['1', '2', '1', '2', '1']) want(map, `of${map}`);
  expect(asked()).toBe('of1 of2');
  await answer(0, 'one');
  // もう1つの地図の頼みは、まだ飛んでいる。
  expect([want('1', 'of1'), want('2', 'of2'), asked()]).toEqual(['ONE', null, 'of1 of2']);
  await answer(1, 'two');
  expect([want('2', 'of2'), asked()]).toEqual(['TWO', 'of1 of2']);
  // 届いて、手放したものは、戻ったら、また頼む。
  expect([want('1', 'of1'), asked()]).toEqual([null, 'of1 of2 of1']);
});

it('離れているあいだに届いた答えは、いまの地図のものと、入れ替わらない', async () => {
  const { want, answer, asked } = make();
  want('1', 'of1');
  await answer(0, 'one');
  want('2', 'of2');
  want('1', 'of1');
  await answer(1, 'two');
  // 次に見るときに、また頼む（読んだものは、頼む先が覚えている）。
  expect([want('1', 'of1'), asked(), want('2', 'of2'), asked()]).toEqual(['ONE', 'of1 of2', null, 'of1 of2 of2']);
});

it('同じ地図の新しい版が届くまで、前のものを返す', async () => {
  const { pulled, want, answer } = make();
  want('1', 'old');
  await answer(0, 'old');
  expect(want('1', 'new')).toBe('OLD');
  await answer(1, null);
  expect([want('1', 'new'), pulled.isLostOn('1')]).toEqual(['OLD', true]);
  pulled.retry();
  want('1', 'new');
  await answer(2, 'new');
  expect([want('1', 'new'), pulled.isLostOn('1')]).toEqual(['NEW', false]);
});

it('届かなければ、言う。頼み直すのは、合図があってから。そのあいだも、届くまでは、届かないまま', async () => {
  const { pulled, want, answer, asked } = make();
  want('1', 'a');
  await answer(0, null);
  expect([want('1', 'a'), pulled.isLostOn('1'), asked()]).toEqual([null, true, 'a']);
  pulled.retry();
  expect([want('1', 'a'), want('1', 'a'), pulled.isLostOn('1'), asked()]).toEqual([null, null, true, 'a a']);
  // 飛んでいるあいだの合図では、重ねて頼まない。
  pulled.retry();
  want('1', 'a');
  expect(asked()).toBe('a a');
  await answer(1, null);
  expect(pulled.isLostOn('1')).toBe(true);
  // ほかの地図へ移れば、まだ何も要らないうちも、前の地図のことは、言わない。
  expect([pulled.isLostOn('2'), want('2', 'b'), pulled.isLostOn('2'), want('3', null), pulled.isLostOn('3'), want('1', 'a'), pulled.isLostOn('1')]).toEqual([false, null, false, null, false, null, true]);
  pulled.retry();
  want('1', 'a');
  await answer(3, 'x');
  expect([want('1', 'a'), pulled.isLostOn('1')]).toEqual(['X', false]);
});

it('手放したあとは、前の答えを使わない（あとで届いても、届かなくても）', async () => {
  const { pulled, want, answer, asked, changes } = make();
  want('1', 'a');
  pulled.clear();
  expect([want('1', 'a'), asked()]).toEqual([null, 'a a']);
  await answer(1, 'new');
  await answer(0, null);
  expect([want('1', 'a'), pulled.isLostOn('1'), changes()]).toEqual(['NEW', false, 1]);
  pulled.clear();
  expect([pulled.of('1'), want('1', 'a'), asked()]).toEqual([null, null, 'a a a']);
});
