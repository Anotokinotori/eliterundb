// サーバーを使う機能の名前（DK-0064）。API の道は、どれか1つを名乗る（apps/server の `entry`）。
//
// 機能ごとに数える・機能ごとに止める、の単位にする（数えるのは、DK-0066。止める切り替えは、DK-0065）。
// 道を足す作業が、ここに名前を足す。名前は、英小文字の語を、`-` でつないだもの。外に出る（数えた結果・止まっている機能の知らせ）ので、
// 利用者の値を入れない。

/** 機能の名前。 */
export const API_FEATURES = [
  // 動いていることが分かる口（載せたあとの確かめが読む）。
  'health',
] as const;

export type ApiFeature = (typeof API_FEATURES)[number];
