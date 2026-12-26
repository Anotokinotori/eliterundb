import type { ApiReply } from '@eliterundb/api-contract';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Asker } from './asker.ts';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const ok = (body: string): ApiReply<string> => ({ type: 'ok', body });
const OFFLINE: ApiReply<string> = { type: 'offline' };

function setUp() {
  /** 送った順の、答える口。 */
  const sent: ((reply: ApiReply<string>) => void)[] = [];
  const log: string[] = [];
  const asker = new Asker<string>({
    send: () => new Promise((answer) => void sent.push(answer)),
    wait: 5_000,
    late: () => void log.push('待つ限り'),
    heard: (reply) => void log.push(reply.type === 'ok' ? reply.body : reply.type),
  });
  /** 聞く。済んだら、印を付ける。 */
  const ask = (name: string) => void asker.ask().then(() => log.push(`${name} 済み`));
  const answer = async (nth: number, reply: ApiReply<string>) => {
    sent[nth]?.(reply);
    await vi.advanceTimersByTimeAsync(0);
  };
  return { asker, sent, log, ask, answer };
}

test('聞いている途中は、もう1つ送らずに、同じ答えを待つ。済んだら、また聞ける', async () => {
  const { sent, log, ask, answer } = setUp();
  ask('1');
  ask('2');
  expect(sent).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1_000);
  await answer(0, ok('あ'));
  expect(log).toEqual(['あ', '1 済み', '2 済み']);
  ask('3');
  expect(sent).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(4_999);
  expect(log, '答えの来た分の待つ限りを、次に聞いた分のものにしない').toHaveLength(3);
  await answer(1, OFFLINE);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(log.slice(3), '答えが来たら、待つ限りは、もう言わない').toEqual(['offline', '3 済み']);
});

test('答えが来ないまま止まったら、待つのをやめる。次は、もう1つ送る', async () => {
  const { sent, log, ask, answer } = setUp();
  ask('1');
  await vi.advanceTimersByTimeAsync(5_000);
  expect(log).toEqual(['待つ限り', '1 済み']);
  ask('2');
  expect(sent).toHaveLength(2);
  await answer(1, ok('2の答え'));
  await answer(0, ok('遅れて来た、前の答え'));
  expect(log.slice(2), 'あとから送ったほうが先に答えたら、前の答えは使わない').toEqual(['2の答え', '2 済み']);
});

test('遅れて来た答えも、使う。もう1つ送ったあとでも、先に来たほうから', async () => {
  const { sent, log, ask, answer } = setUp();
  ask('1');
  await vi.advanceTimersByTimeAsync(5_000);
  await answer(0, ok('遅い答え'));
  expect(log).toEqual(['待つ限り', '1 済み', '遅い答え']);
  ask('2');
  await vi.advanceTimersByTimeAsync(5_000);
  ask('3');
  log.length = 0;
  await answer(1, ok('2の答え'));
  ask('4');
  expect(sent, '前の答えが来ても、あとから送ったほうを、まだ待っている').toHaveLength(3);
  await answer(2, ok('3の答え'));
  expect(log).toEqual(['2の答え', '3の答え', '3 済み', '4 済み']);
});

test('あとから送ったあとに、前の答えを使ったら、あとのほうが届かなくても、待つ限りを過ぎても、もう言わない', async () => {
  const { log, ask, answer } = setUp();
  ask('1');
  await vi.advanceTimersByTimeAsync(5_000);
  ask('2');
  log.length = 0;
  await answer(0, ok('1の答え'));
  await vi.advanceTimersByTimeAsync(5_000);
  expect(log).toEqual(['1の答え', '2 済み']);
  await answer(1, OFFLINE);
  expect(log).toHaveLength(2);
  ask('3');
  await answer(2, OFFLINE);
  expect(log.slice(2), '次に聞いた分は、また言う').toEqual(['offline', '3 済み']);
});

test('届かなかったことは、ほかの答えを待っていないときだけ、伝える', async () => {
  const { log, ask, answer } = setUp();
  ask('1');
  await vi.advanceTimersByTimeAsync(5_000);
  ask('2');
  log.length = 0;
  await answer(0, OFFLINE);
  expect(log, 'あとから送ったほうを、まだ待っている').toEqual([]);
  await answer(1, OFFLINE);
  expect(log).toEqual(['offline', '2 済み']);
});

test('聞くことが替わったら、前に送った分は、答えも、待つ限りも、使わない', async () => {
  const { asker, sent, log, ask, answer } = setUp();
  expect(asker.drop(), '待っている答えは、無い').toBe(false);
  ask('1');
  expect([asker.drop(), asker.drop()], '捨てたのは、1度だけ').toEqual([true, false]);
  ask('2');
  expect(sent).toHaveLength(2);
  await answer(0, ok('前の答え'));
  expect(log).toEqual(['1 済み']);
  await answer(1, ok('新しい答え'));
  expect(log).toEqual(['1 済み', '新しい答え', '2 済み']);
  expect(asker.drop(), 'もう使った').toBe(false);
  ask('3');
  asker.drop();
  log.length = 0;
  await vi.advanceTimersByTimeAsync(5_000);
  await answer(2, OFFLINE);
  expect(log).toEqual(['3 済み']);
});
