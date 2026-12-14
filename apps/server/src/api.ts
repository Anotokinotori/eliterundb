// API の口（DK-0008：枠は Hono。画面は、ここの型から、型つきの窓口を作る。apps/web/src/api/client.ts）。
//
// - API の道は、全部 /api の下に置く。Worker が先に受けるのは /api/ の下だけで、ほかの道は、Worker を動かさずに
//   静的なファイル（画面）が返る（wrangler.jsonc の assets.run_worker_first。DK-0031）。
// - 画面のワークスペースは、このファイルを型としてだけ読み込み、型の確かめで、画面の設定のまま中身を確かめる。
//   ここから型を辿れる所には、Workers だけにある型（バインディングの型など）を出さない（画面の型の確かめが止まる）。
import { Hono } from 'hono';

/** API の全部の道。 */
export const api = new Hono()
  .basePath('/api')
  // 動いていることが分かる口。秘密でも個人の情報でもない、決まった値だけを返す。
  .get('/health', (c) => c.json({ status: 'ok' } as const));

/** 画面が、型つきの窓口を作るのに使う型。 */
export type Api = typeof api;
