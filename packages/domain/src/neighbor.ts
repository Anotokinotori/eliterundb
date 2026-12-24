// 画像の置き場所と、地図のデータの置き場所（静的なファイルだけを配る、2つの Worker）の住所（DK-0121）。
//
// 置き場所は、サイトとは別の、専用のアカウントに、1組だけある。検証用のサイトも、本番のサイトも、同じ置き場所を読む。
// アカウントの名前を書く所は、ここの1つだけ。サイトの応答のヘッダー（apps/web/public/_headers）と、管理者の道具
// （tools/admin/map-kinds-console.js）にも、同じ名前が入っているかは、試験が見る。
// 部品を読み込まない（部品を入れていない所で動く道具も、このファイルを、じかに読む）。

/** 置き場所の Worker の名前と、手元で動かすときのポート（それぞれの wrangler.jsonc の `dev`）。 */
export const NEIGHBOR_PORTS = { pictures: 8281, mapdata: 8282 } as const;
export type Neighbor = keyof typeof NEIGHBOR_PORTS;

/**
 * 置き場所のアカウントの、`workers.dev` の下の名前。アカウントを作るまでは、null（手元のほかでは、画像も地図も、取りに行かない）。
 * 決めたあとは、変えない（DK-0121）。
 */
export const HOSTING_ACCOUNT: string | null = null;

/** サイトのホストの名前から、置き場所の出どころ。決めた形の住所でないか、置き場所のアカウントが、まだ無ければ、null（何も取りに行かない）。 */
export function neighborOriginOf(hostname: string, neighbor: Neighbor, account: string | null = HOSTING_ACCOUNT): string | null {
  if (hostname === 'localhost') return `http://localhost:${NEIGHBOR_PORTS[neighbor]}`;
  return account !== null && /^www\.[a-z0-9-]+\.workers\.dev$/.test(hostname) ? `https://${neighbor}.${account}.workers.dev` : null;
}
