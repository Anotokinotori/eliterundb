// 本体の Worker の入口（DK-0008：Worker 1つに、画面の静的なファイルと API。形は DK-0031）。
// 画面の静的なファイルは、Worker を動かさずに返る（wrangler.jsonc の assets）。この入口に届くのは、/api/ の下の要求だけ
// （手元で確かめた。DK-0031）。それを、API の振り分けが答える（無い道は 404）。
// 返す応答の全部に、API のヘッダーを付ける（DK-0034）。振り分けが投げても、決まった形の断りを返す（DK-0064）。
// 振り分け（Hono）は、道の中で、Error でない値が投げられると、落ちたときの受け止めに渡さずに、そのまま投げる。それも、ここで受ける。
// 道の入口を通る前に落ちた要求は、ここで数える（入口を通った要求は、入口が数えている。DK-0066）。
import { REFUSALS } from '@eliterundb/api-contract';
import { api, type Bindings } from './api.ts';
import { passedEntry } from './entry.ts';
import { withApiHeaders } from './headers.ts';
import { failure, failureOf, reportFailure } from './refuse.ts';
import { count, NO_ROUTE } from './usage.ts';

// 利用者ごとの入れ物（Durable Object）。入口のファイルから、名前で出す（wrangler.jsonc の durable_objects）。
export { UserStore } from './user/user-store.ts';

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
} satisfies ExportedHandler<Bindings>;
