// API が断るときの、答えの形（DK-0064）。サーバーが返し、画面が読む（reply.ts）。
//
// - 断りは、決まった名前を1つだけ返す。訳・値・サーバーの中の様子は、返さない（見せる言葉は、画面が、名前から決める）。
// - 名前を足す・状態の番号を変えるのは、約束事の変更。読む側（reply.ts）と、DK-0064 も、一緒に直す。
//   前の版の画面は、知らない名前を、状態が 400 番台なら `unknown`、500 番台なら `offline` として読む。
// - 状態 429 の答えは、呼んだ側が、本文を見ずに、`busy` と読む（reply.ts）。`busy` という名前は、サーバーのプログラムが、
//   自分で 429 を返すときにも、本文を、ほかの断りと同じ形にするためのもの（DK-0068）。

/** 断りの名前と、HTTP の状態の番号。 */
export const REFUSALS = {
  /** 要求が、読めない・決めた形に合わない。 */
  'bad-request': 400,
  /** ログインが要る道なのに、ログインしていない（切れた・取り消された。DK-0070）。 */
  'signed-out': 401,
  /** 自分の画面から送られた要求ではない（送り元の確かめ）。 */
  'cross-origin': 403,
  /** ログインはしているが、入室を許可されていない（確認中・取り消された。DK-0070）。 */
  'not-admitted': 403,
  /** ログインはしているが、利用を、止められている（一時停止・BAN。DK-0074）。関所の形によらない。 */
  suspended: 403,
  /** ログインはしているが、退会の予約がある（DK-0082）。取り消せば、もとのとおりに通る。関所の形によらない。 */
  withdrawing: 403,
  /** 要求に書いてある、どのアカウントのつもりで送ったか（account.ts）が、今のログインと違う。画面は、ログインの今を読み直す。 */
  'other-account': 403,
  /** 管理の道なのに、管理者でない（DK-0072）。 */
  'not-admin': 403,
  /** 管理者だが、パスキーの確かめが、まだ・切れた（DK-0072）。画面は、パスキーの確かめへ進める。 */
  'passkey-needed': 403,
  /**
   * 同期の要求を送ってきた端末が、その人の、つないだ端末の一覧に無い（つないでいない・外された。DK-0077）。
   * その人のサーバーの写しを消す予約があるあいだは、一覧にある端末の要求にも、返す（DK-0079）。
   */
  unlinked: 403,
  /** 管理者が、その人の同期を止めている（DK-0081）。同期の要求にだけ、返す。戻せば、同じ端末が、続きから通る。 */
  'sync-held': 403,
  /** その道は、無い（その方法を受けない道も）。 */
  'not-found': 404,
  /** 本文が、その道の上限より大きい。 */
  'too-large': 413,
  /**
   * 今は、受けない（共有のデータの、その日の枠が尽きた。DK-0068。その人の要求が、続きすぎた。DK-0096）。いつ、また送ってよいかは、
   * `Retry-After` で言う。呼んだ側は、名前でなく、状態の番号で、`busy` と読む。
   */
  busy: 429,
  /** サーバーの中で、失敗した。 */
  failed: 500,
  /** サイトを、止めている（メンテナンス）。 */
  maintenance: 503,
  /** その機能を、止めている。 */
  'feature-stopped': 503,
  /** その機能を、今は、休んでいる（あとでよい機能。DK-0067）。 */
  'feature-resting': 503,
} as const satisfies Readonly<Record<string, number>>;

/** 断りの名前。 */
export type RefusalCode = keyof typeof REFUSALS;

/** 断りの本文。 */
export type Refusal = { readonly error: RefusalCode };

/** 断りの本文を作る。 */
export function refusalBody(code: RefusalCode): Refusal {
  return { error: code };
}

/** 断りの名前か。 */
export function isRefusalCode(value: unknown): value is RefusalCode {
  return typeof value === 'string' && Object.hasOwn(REFUSALS, value);
}
