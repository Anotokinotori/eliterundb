// 本体の Worker の入口（DK-0008：Worker 1つに、画面の静的なファイルと API。形は DK-0031）。
// 画面の静的なファイルは、Worker を動かさずに返る（wrangler.jsonc の assets）。この入口に届くのは、/api/ の下の要求だけ
// （手元で確かめた。DK-0031）。それを、API の振り分けが答える（無い道は 404）。
// 返す応答の全部に、API のヘッダーを付ける（DK-0034）。振り分けが投げても、決まった形の断りを返す（DK-0064）。
// 振り分け（Hono）は、道の中で、Error でない値が投げられると、落ちたときの受け止めに渡さずに、そのまま投げる。それも、ここで受ける。
import { api, type Bindings } from './api.ts';
import { withApiHeaders } from './headers.ts';
import { refusal, reportFailure } from './refuse.ts';

// 利用者ごとの入れ物（Durable Object）。入口のファイルから、名前で出す（wrangler.jsonc の durable_objects）。
export { UserStore } from './user/user-store.ts';

export default {
  fetch: async (request, env, ctx) => {
    try {
      return withApiHeaders(await api.fetch(request, env, ctx));
    } catch (error) {
      reportFailure(error);
      return withApiHeaders(refusal('failed'));
    }
  },
} satisfies ExportedHandler<Bindings>;
