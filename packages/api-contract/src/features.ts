// サーバーを使う機能の名前（DK-0064）。API の道は、どれか1つを名乗る（apps/server の `entry`）。
//
// 機能ごとに数える・機能ごとに止める、の単位にする（数えるのは、DK-0066。止める切り替えは、DK-0065）。
// 道を足す作業が、ここに名前を足す。名前は、英小文字の語を、`-` でつないだもの。外に出る（数えた結果・止まっている機能の知らせ）ので、
// 利用者の値を入れない。

/** 機能の名前。 */
export const API_FEATURES = [
  // 動いていることが分かる口（載せたあとの確かめが読む）。
  'health',
  // ログインの今（だれとして入っているか）と、ログアウト（DK-0069）。
  'session',
  // ログインを作る（Discord とのやりとり・入口の鍵を見る。DK-0071）。止めると、新しいログインだけが、止まる。
  'login',
  // 管理の道（管理者のパスキーの確かめ・入室の許可。DK-0072・DK-0073）。
  'admin',
  // 端末をまたぐ同期の受け口（DK-0076）。止めると、端末とサーバーの写しのやりとりだけが、止まる（端末の中の保存は、動く）。
  'sync',
  // 退会の予約を置く・取り消す（DK-0082）。止めると、期限の来た予約を消す処理も、休む（apps/server の account/withdrawal.ts）。
  'withdrawal',
  // ゲームの中のもの（キャラ・武器・聖遺物のセット）の表を配る・取得元を見に行く（DK-0099・DK-0101）。止めても、端末は、覚えている表で動く。
  'catalog',
  // キャラ・武器・聖遺物の画像の配信（DK-0106）。止めると、画面は、画像を取りに行かず、文字だけになり、置き場所への載せ直しも、休む。
  'pictures',
  // 地図の絵とデータの配信（DK-0115）。止めると、画面は、地図のものを取りに行かず、置き場所への載せ直しも、休む（ルートと計測は、動く）。
  'map',
  // 公開する記録の申請：走者の名前・申請・直す申請・4項目を足す（DK-0126）。止めると、新しく出すことだけが、止まる。
  'records',
  // 自分の記録と申請を見る・申請を取り消す・出している部分を引っ込める・取り下げる・戻す（DK-0126）。
  'own-records',
  // だれにでも見せる側：見せる記録の一覧・集計に使う分・1件の全部（DK-0143）。止めると、公開の記録が、だれにも見えなくなる（申請と、自分の分は、動く）。
  'shown-records',
] as const;

export type ApiFeature = (typeof API_FEATURES)[number];

/** 管理の画面のボタンでは、止められない機能（DK-0159）。サイトを止めても答える道（`maintenance` を名乗る道）のある機能の全部（試験が、道の名乗りと比べる）。 */
const NEVER_STOPPED = ['health', 'session', 'login', 'admin'] as const satisfies readonly ApiFeature[];
/** ボタンで止められる機能。 */
export type StoppableFeature = Exclude<ApiFeature, (typeof NEVER_STOPPED)[number]>;
/** その名前は、ボタンで止められる機能か。 */
export const isStoppable = (name: string): name is StoppableFeature => API_FEATURES.some((feature) => feature === name) && !NEVER_STOPPED.some((feature) => feature === name);
/** ボタンで止められる物の名前：サイト（`site`）と、機能。 */
export const STOP_NAMES: readonly ['site', ...StoppableFeature[]] = ['site', ...API_FEATURES.filter(isStoppable)];
export type StopName = (typeof STOP_NAMES)[number];
