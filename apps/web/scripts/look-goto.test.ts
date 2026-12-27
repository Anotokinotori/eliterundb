import type { Page } from 'playwright';
import { beforeEach, describe, expect, test } from 'vitest';
import { askedAgain, firstGoto } from './look-goto.ts';

const URL = 'http://localhost/';
const late = () => Object.assign(new Error('page.goto: Timeout 10000ms exceeded.'), { name: 'TimeoutError' });

/** 作り物のタブ。answers：1度めから順の、答え（誤りなら、投げる）。 */
function tab(engine: string, ...answers: (Error | null)[]) {
  const did: unknown[] = [];
  const page = {
    context: () => ({ browser: () => ({ browserType: () => ({ name: () => engine }) }) }),
    goto: (url: string, options: object) => {
      did.push([url, options]);
      const answer = answers.shift() ?? null;
      return answer === null ? Promise.resolve(null) : Promise.reject(answer);
    },
    waitForLoadState: (state: string) => {
      did.push(state);
      return Promise.resolve();
    },
  };
  return { page: page as unknown as Page, did };
}

describe('新しいタブの、はじめの1頁', () => {
  beforeEach(() => {
    askedAgain.length = 0;
  });

  test('WebKit では、答えの頭を 10 秒だけ待ち、来れば、読み終わりまで待つ', async () => {
    const { page, did } = tab('webkit');
    await firstGoto(page, URL);
    expect(did).toStrictEqual([[URL, { waitUntil: 'commit', timeout: 10_000 }], 'load']);
    expect(askedAgain).toStrictEqual([]);
  });

  test('答えの頭だけでよければ、読み終わりを待たない', async () => {
    const { page, did } = tab('webkit');
    await firstGoto(page, URL, 'commit');
    expect(did).toHaveLength(1);
  });

  test('来なければ、1度だけ頼み直して、控える。2度めも来なければ、投げる', async () => {
    const { page, did } = tab('webkit', late());
    await firstGoto(page, URL);
    expect(did).toStrictEqual([[URL, { waitUntil: 'commit', timeout: 10_000 }], [URL, { waitUntil: 'load' }]]);
    expect(askedAgain).toStrictEqual([URL]);
    await expect(firstGoto(tab('webkit', late(), late()).page, URL)).rejects.toThrow('Timeout');
  });

  test('届かない（断られた）ときは、頼み直さない', async () => {
    const { page, did } = tab('webkit', new Error('page.goto: Could not connect to server'));
    await expect(firstGoto(page, URL)).rejects.toThrow('Could not connect');
    expect([did.length, askedAgain]).toStrictEqual([1, []]);
  });

  test.each(['chromium', 'firefox'])('%s では、頼み直さない', async (engine) => {
    const { page, did } = tab(engine, late());
    await expect(firstGoto(page, URL)).rejects.toThrow('Timeout');
    expect([did, askedAgain]).toStrictEqual([[[URL, { waitUntil: 'load' }]], []]);
  });
});
