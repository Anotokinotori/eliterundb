// 新しいタブで、はじめの1頁を開く（look.mjs と、look-….mjs。DK-0089）。
//
// WebKit（Playwright の）は、新しいタブの、いちばんはじめの頼みの答えを、まれに受け取りそこねる。サーバーは答え切っているのに、頁には、
// 答えの頭も届かず、待っても来ない。製品のコードは、まだ1バイトも届いていないので、製品の不具合ではない。このときだけ、1度、頼み直す。
// Chromium と Firefox では、起きたことがない。止まったら、そのまま、合わないものにする。
import type { Page } from 'playwright';

/** 答えの頭を待つ長さ（ミリ秒）。サーバーは、数ミリ秒で答える。 */
const WAIT = 10_000;

/** 頼み直した住所。黙って通さないように、look.mjs が、終わりに数を出す。 */
export const askedAgain: string[] = [];

export async function firstGoto(page: Page, url: string, waitUntil: 'load' | 'commit' = 'load'): Promise<void> {
  if (page.context().browser()?.browserType().name() === 'webkit') {
    const isLost = await page.goto(url, { waitUntil: 'commit', timeout: WAIT }).then(
      () => false,
      (error: unknown) => {
        if (error instanceof Error && error.name === 'TimeoutError') return true;
        throw error;
      },
    );
    if (!isLost) return waitUntil === 'commit' ? undefined : page.waitForLoadState(waitUntil);
    askedAgain.push(url);
  }
  await page.goto(url, { waitUntil });
}
