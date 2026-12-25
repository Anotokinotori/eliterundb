import { expect, test, vi } from 'vitest';
import { aiEntry, aiLink } from './ai.ts';

test('入口の行き先は、つながっていなければ準備、つながっていれば許可の管理。作られていない画面へは、出さない', () => {
  const only = (...pages: string[]) => (page: string) => pages.includes(page);
  expect([aiEntry(false, only('ai', 'aiSetup')), aiEntry(true, only('ai', 'aiSetup'))]).toEqual(['aiSetup', 'ai']);
  expect([aiEntry(false, only('ai')), aiEntry(true, only('aiSetup')), aiEntry(false, only())]).toEqual([null, null, null]);
});

test('はじめは、つながっていないとみて、書いたら知らせる', () => {
  expect(aiLink.shown()).toBe(false);
  const heard = vi.fn();
  const stop = aiLink.subscribe(heard);
  aiLink.tell(true);
  expect([aiLink.shown(), heard.mock.calls.length]).toEqual([true, 1]);
  stop();
  aiLink.tell(false);
  expect(heard).toHaveBeenCalledTimes(1);
});
