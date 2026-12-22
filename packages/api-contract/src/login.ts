// Discord でのログインの、画面とサーバーの約束事（DK-0071）。
//
// ログインは、画面が、始める道（`POST /api/login/discord`）を呼び、返ってきたアドレス（Discord）へ、ブラウザを移す。
// Discord からは、サーバーの戻りの道（`GET /api/login/discord/callback`）に戻り、戻りの道が、画面へ移す。
// そのとき、画面のアドレスに、結果の名前を1つ付ける（`/?login=名前`）。読む側（画面）は、まだ無い。
//
// - 名前を足すのは、約束事の変更（読む側と、DK-0071 も、一緒に直す）。知らない名前は、`isLoginResult` が false。
// - 結果は、見せ方の手がかりにしかならない（このアドレスは、だれでも作れる。`expired` と付いていても、前のログインが、
//   生きていることがある）。ログインしたかは、ログインの今（`GET /api/session`）で分かる。

/** 戻りの道が、画面へ移す先の道。 */
export const LOGIN_RETURN_PATH = '/';

/** 結果の名前を付ける、問い合わせの名前。 */
export const LOGIN_RESULT_PARAM = 'login';

/** 結果の名前。 */
export const LOGIN_RESULTS = [
  /** ログインした（入室の許可は、ログインの今で見る）。 */
  'signed-in',
  /** 初めての人で、入口の鍵を出していない（アカウントを、作らなかった）。 */
  'key-needed',
  /** Discord の画面で、やめた。 */
  'cancelled',
  /** やりとりが、続かなかった（時間が切れた・途中の覚えが無い・同じ戻りを、2度開いた）。始めから、やり直せる。 */
  'expired',
  /** サイトを止めているあいだは、初めての人のアカウントを、作らない（管理者のほか。DK-0089）。 */
  'maintenance',
  /** 利用を、止められている人で、アカウントが無い（アカウントを、作らなかった。DK-0074）。 */
  'suspended',
  /** 今は、受けられない（共有のデータの、その日の枠が尽きた）。 */
  'busy',
  /** サーバーか、Discord の側で、失敗した。 */
  'failed',
] as const;

export type LoginResult = (typeof LOGIN_RESULTS)[number];

/** 結果の名前か。 */
export function isLoginResult(value: unknown): value is LoginResult {
  return typeof value === 'string' && (LOGIN_RESULTS as readonly string[]).includes(value);
}

/** 戻りの道が、画面へ移す先（道と、結果の名前）。 */
export function loginReturn(result: LoginResult): string {
  return `${LOGIN_RETURN_PATH}?${LOGIN_RESULT_PARAM}=${result}`;
}
