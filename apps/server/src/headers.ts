// API の応答に付けるヘッダー（DK-0034）。画面の静的なファイルには、Cloudflare の設定（apps/web/public/_headers）が付ける。
//
// Worker が返す応答の全部（無い道の 404 と、落ちたときの 500 も）に付けるため、入口（index.ts）で、答えを包む。
// 変えるときは、試験（api.test.ts）と、DK-0034 も一緒に直す。

/** API の応答に、いつも付けるヘッダー。 */
export const API_HEADERS: Readonly<Record<string, string>> = {
  // 検索に載せない（DK-0034）。
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  // 中身の種類を、ブラウザに推し量らせない。
  'X-Content-Type-Options': 'nosniff',
  // API の応答を、ページとして開いても、何も読み込ませず、枠にも入れさせない。
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  // ほかの出どころのページから、読み込ませない（同じアカウントの、別の Worker からも）。
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Strict-Transport-Security': 'max-age=31536000',
};

/** 道が決めていなければ付けるヘッダー（API の答えは、途中で覚えさせない）。 */
export const API_DEFAULT_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'no-store',
};

/** 応答に、API のヘッダーを付けたものを返す（元の応答は、書き換えない）。 */
export function withApiHeaders(response: Response): Response {
  const out = new Response(response.body, response);
  for (const [name, value] of Object.entries(API_HEADERS)) out.headers.set(name, value);
  for (const [name, value] of Object.entries(API_DEFAULT_HEADERS)) if (!out.headers.has(name)) out.headers.set(name, value);
  return out;
}
