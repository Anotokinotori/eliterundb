// 関所の形（DK-0070。GTM-DEC-0009）。サーバーの入室の確かめ（apps/server の login/admit.ts）と、画面が、同じ値を読む。
//
// - `approval`・`token`：関所がある。中の道（`reader`・`member`）は、ログインしていて、入室の欄が付いたアカウントだけを通す。
//   2つの違いは、入室の欄が、いつ付くか（付ける所は、ログインと申請の作業で作る）。
// - `open`：関所が無い。読むだけの道（`reader`）は、だれでも通す。その人として動く道（`member`）は、ログインした人を通す。
//
// 形を替えるのは、この値を書き換える PR（載せ直しで、サーバーと画面が、一緒に替わる）。載せた先の設定では、替えない
// （打ち間違いで、関所が開かないように）。

/** 関所の形の一覧。 */
export const ENTRANCE_MODES = ['approval', 'token', 'open'] as const;

export type EntranceMode = (typeof ENTRANCE_MODES)[number];

/** 今の関所の形。 */
export const ENTRANCE: EntranceMode = 'approval';
