// 本体の Worker の入口（DK-0008：Worker 1つに、画面の静的なファイルと API。形は DK-0031）。
// 画面の静的なファイルは、Worker を動かさずに返る（wrangler.jsonc の assets）。この入口に届くのは、/api/ の下の要求だけ
// （手元で確かめた。DK-0031）。それを、API の振り分けが答える（無い道は 404）。
// 返す応答の全部に、API のヘッダーを付ける（DK-0034）。
import { api, type Bindings } from './api.ts';
import { withApiHeaders } from './headers.ts';

// 利用者ごとの入れ物（Durable Object）。入口のファイルから、名前で出す（wrangler.jsonc の durable_objects）。
export { UserStore } from './user/user-store.ts';

export default {
  fetch: async (request, env, ctx) => withApiHeaders(await api.fetch(request, env, ctx)),
} satisfies ExportedHandler<Bindings>;
