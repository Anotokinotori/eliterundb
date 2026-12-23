// 本体の Worker の入口（DK-0008：Worker 1つに、画面の静的なファイルと API。形は DK-0031）。
// 画面の静的なファイルは、Worker を動かさずに返る（wrangler.jsonc の assets）。この入口に届くのは、/api/ の下の要求だけ
// （手元で確かめた。DK-0031）。それを、API の振り分けが答える（無い道は 404）。
// 時刻で動く処理（wrangler.jsonc の triggers.crons）も、ここに届く（`scheduled`。DK-0082）。
// 返す応答の全部に、API のヘッダーを付ける（DK-0034）。振り分けが投げても、決まった形の断りを返す（DK-0064）。
// 振り分け（Hono）は、道の中で、Error でない値が投げられると、落ちたときの受け止めに渡さずに、そのまま投げる。それも、ここで受ける。
// 道の入口を通る前に落ちた要求は、ここで数える（入口を通った要求は、入口が数えている。DK-0066）。
import { REFUSALS } from '@eliterundb/api-contract';
import { api, type Bindings } from './api.ts';
import { passedEntry } from './entry.ts';
import { withApiHeaders } from './headers.ts';
import { failure, failureOf, reportFailure } from './refuse.ts';
import { runScheduled } from './scheduled.ts';
import { count, NO_ROUTE } from './usage.ts';

// 利用者ごとの入れ物（Durable Object）。入口のファイルから、名前で出す（wrangler.jsonc の durable_objects）。
export { UserStore } from './user/user-store.ts';
// 切ったもの・消したものの記録の入れ物（Durable Object。1つだけ。DK-0083）。
export { CutLog } from './recovery/cut-log.ts';
// 週ごとの写しの入れ物（Durable Object。1つだけ。DK-0084）。
export { BackupStore } from './recovery/backup-store.ts';
// ゲームの中のものの表の、取得元を見に行く入れ物（Durable Object。1つだけ。DK-0099）。
export { CatalogWatch } from './catalog/catalog-watch.ts';

export default {
  fetch: async (request, env, ctx) => {
    try {
      return withApiHeaders(await api.fetch(request, env, ctx));
    } catch (error) {
      reportFailure(error);
      if (!passedEntry(request)) count(env, NO_ROUTE, 'failed', REFUSALS[failureOf(error)], 0);
      return withApiHeaders(failure(error));
    }
  },
  // 使うのは、動いた時刻（予定の時刻でなく）。落ちたら、投げる。`waitUntil` にも渡す：載せた先の履歴に、失敗と記録されるのは、
  // `waitUntil` に渡した約束が落ちたとき、と文書にある（渡さずに投げたときのことは、書かれていない）。
  scheduled: async (_controller, env, ctx) => {
    const work = runScheduled(env, Date.now());
    ctx.waitUntil(work);
    await work;
  },
} satisfies ExportedHandler<Bindings>;
