// どの画面にも出す、サイト全体への知らせ（DK-0157）。文は、管理者が書いた、ふつうの字。画面は、字のまま出す。

/** 知らせの種類（種類ごとに、1つまで。並びは、この順）。`accident`：事故。`closing`：終わる予定。 */
export const NOTICE_KINDS = ['accident', 'closing'] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

/** 知らせ、1つ。`at` は、その文にした時刻（ミリ秒）。 */
export type Notice = { readonly kind: NoticeKind; readonly text: string; readonly at: number };

/** 文の長さの上限（字）。 */
export const NOTICE_LENGTH = 200;
