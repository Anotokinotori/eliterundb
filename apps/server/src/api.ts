// API の口（DK-0008：枠は Hono。画面は、ここの型から、型つきの窓口を作る。apps/web/src/api/client.ts）。
//
// - API の道は、全部 /api の下に置く。Worker が先に受けるのは /api/ の下だけで、ほかの道は、Worker を動かさずに
//   静的なファイル（画面）が返る（wrangler.jsonc の assets.run_worker_first。DK-0031）。
// - 画面のワークスペースは、このファイルを型としてだけ読み込み、型の確かめで、画面の設定のまま中身を確かめる。
//   ここから型を辿れる所には、Workers だけにある型（バインディングの型など）を出さない（画面の型の確かめが止まる）。
import { Hono } from 'hono';

/** Worker に渡される値（載せるときに渡すもの。DK-0032）。Workers だけにある型は、ここに書かない（上のとおり）。 */
export type Bindings = {
  /** 載せた版の番号（Git のコミット。40桁）。載せる道具が渡す。手元と試験では、無い。 */
  COMMIT?: string;
};

/** 載せた版の番号。40桁の番号のときだけ返す（ほかの値は、出さない）。 */
function commitOf(env: Bindings | undefined): string | null {
  const value = env?.COMMIT;
  return value !== undefined && /^[0-9a-f]{40}$/.test(value) ? value : null;
}

/** API の全部の道。 */
export const api = new Hono<{ Bindings: Bindings }>()
  .basePath('/api')
  // 動いていることが分かる口。秘密でも個人の情報でもない、決まった値と、載せた版の番号だけを返す
  // （載せた先が、載せた版で答えているかを、載せる道具が読む。リポジトリは公開なので、番号は秘密ではない）。
  .get('/health', (c) => c.json({ status: 'ok', commit: commitOf(c.env) } as const));

/** 画面が、型つきの窓口を作るのに使う型。 */
export type Api = typeof api;
