// 入室の確かめ（DK-0070）。道が、入口で名乗った相手（`who`）と、関所の形と、確かめたログインから、通すかを決める。
//
// | `who` | 関所があるあいだ（`approval`・`token`） | 関所が無い（`open`） |
// | --- | --- | --- |
// | `anyone` | だれでも（ログインを、読まない） | 同じ |
// | `signed-in` | ログインした人（入室の許可は、見ない） | 同じ |
// | `reader` | ログインして、入室を許可された人 | だれでも（ログインしていれば、だれかは、分かる） |
// | `member` | ログインして、入室を許可された人 | ログインした人 |
//
// `reader` は、中を読むだけの道。`member` は、その人として動く道（関所が無くなっても、ログインが要る。AUTH-DEC-0005）。
// `approval` と `token` は、ここでは、同じ（違うのは、入室の許可が、いつ付くか。GTM-DEC-0009）。
import type { EntranceMode } from '@eliterundb/api-contract';

/** 道が、通す相手。 */
export const WHO = ['anyone', 'signed-in', 'reader', 'member'] as const;
export type Who = (typeof WHO)[number];

/** 断るなら、断りの名前。通すなら、null。`account` は、確かめたログイン（していなければ、null）。 */
export function refusedAs(mode: EntranceMode, who: Who, account: { readonly admitted: boolean } | null): 'signed-out' | 'not-admitted' | null {
  if (who === 'anyone') return null;
  const gated = mode !== 'open';
  if (account === null) return who === 'reader' && !gated ? null : 'signed-out';
  if (who === 'signed-in' || !gated) return null;
  return account.admitted ? null : 'not-admitted';
}
