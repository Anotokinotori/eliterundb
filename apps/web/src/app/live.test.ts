import { NO_FIRST_TIMES, RUN_FINISHED_MARK, RUN_SAVED_MARK } from '@eliterundb/domain';
import type { SyncValues } from '@eliterundb/sync';
import { expect, test } from 'vitest';
import type { Records } from '../store/records.ts';
import { ranOnce } from './live.ts';

const RUN = { outcome: 'interrupted' } as unknown as SyncValues['run'];
test.each([
  ['何も無い', [], [], false],
  ['ほかの印だけ', ['bag.opened', RUN_FINISHED_MARK], [], false],
  ['実走を消したあと（印だけ）', [RUN_SAVED_MARK], [], true],
  ['受け取りの途中（実走だけ）', [], [RUN], true],
])('1走でも残したことがあるか：%s', async (_, marks, runs, ran) => {
  const records = { firstTimes: async () => (marks.length ? { marks } : NO_FIRST_TIMES), list: async () => runs } as unknown as Pick<Records, 'firstTimes' | 'list'>;
  expect(await ranOnce(records)).toBe(ran);
});
