// サイトの隣の置き場所（静的なファイルだけを配る、別の Worker）の住所（DK-0103・DK-0113）。
//
// 検証用の環境と本番は、同じ組み立て物を、違うアカウントに載せる（DK-0032）ので、住所を、組み立てるときに決めずに、ここで作る：
// サイトの Worker（`www`）と、同じアカウントの、隣の Worker。応答のヘッダー（apps/web/public/_headers）も、同じ住所だけを開ける。
// 部品を読み込まない（部品を入れていない所で動く道具も、このファイルを、じかに読む）。

/** 隣の置き場所の Worker の名前と、手元で動かすときのポート（それぞれの wrangler.jsonc の `dev`）。 */
export const NEIGHBOR_PORTS = { pictures: 8281, mapdata: 8282 } as const;
export type Neighbor = keyof typeof NEIGHBOR_PORTS;

/** サイトのホストの名前から、隣の置き場所の出どころ。決めた形の住所でなければ、null（そこからは、何も出さない）。 */
export function neighborOriginOf(hostname: string, neighbor: Neighbor): string | null {
  if (hostname === 'localhost') return `http://localhost:${NEIGHBOR_PORTS[neighbor]}`;
  const account = /^www\.([a-z0-9-]+)\.workers\.dev$/.exec(hostname)?.[1];
  return account === undefined ? null : `https://${neighbor}.${account}.workers.dev`;
}
