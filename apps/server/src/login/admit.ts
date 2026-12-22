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
//
// 利用を止められている人（一時停止・BAN。DK-0074）は、ログインしていても、`reader`・`member` の道を、通さない
// （`suspended`。関所の形によらない。入室の欄より、先に見る）。`anyone`・`signed-in` の道は、止められていても、上の表のとおり
// （ログインの今・ログアウト・退会は、開けておく）。
//
// 退会の予約がある人（DK-0082）も、ログインしていても、`reader`・`member` の道を、通さない（`withdrawing`。関所の形によらない。
// 止めの欄のあとで、入室の欄より先に見る）。`anyone`・`signed-in` の道は、上の表のとおり（ログインし直して、予約を取り消すため）。
//
// 管理の道（DK-0072）は、関所の形も、入室の欄も、止めの欄も、退会の予約も、見ない（管理者が、自分の申請を通す。MOD-DEC-0007。
// 止めの欄を見ると、自分の番号を止めた管理者が、外せなくなる）。
//
// | `who` | ログインしていない | 管理者でない | 管理者（パスキーの確かめの前・切れた） | 管理者（確かめが効いている） |
// | --- | --- | --- | --- | --- |
// | `admin-login` | `signed-out` | `not-admin` | 通す | 通す |
// | `admin` | `signed-out` | `not-admin` | `passkey-needed` | 通す |
//
// `admin-login` は、パスキーの確かめを、始める・終わらせる・やめる道。`admin` は、管理の操作の道。
import type { EntranceMode } from '@eliterundb/api-contract';
import type { AdminStanding } from './admin.ts';
import type { Account, Withdrawing } from './session.ts';

/** 道が、通す相手。 */
export const WHO = ['anyone', 'signed-in', 'reader', 'member', 'admin-login', 'admin'] as const;
export type Who = (typeof WHO)[number];

/** 管理の道の相手か（入口は、この道でだけ、管理者かどうかを読む）。 */
export function forAdmin(who: Who): who is 'admin-login' | 'admin' {
  return who === 'admin-login' || who === 'admin';
}

declare const INSIDE: unique symbol;

/**
 * 関所の中に入ったアカウント。入口が、`reader`・`member` の道として、通したもの（上の表。関所があるあいだは、入室を
 * 許可された人。関所が無ければ、ログインした人）。この型で渡すのは、入口だけ（entry.ts）。
 * 中のもの（GTM-DEC-0010）に届く所は、この型で受ける。`signed-in` の道のアカウント（入室の前の人も来る）は、
 * この型でないので、渡すと、型の確かめで止まる。広げて写した値も、アカウントの型でなくなるので、止まる（session.ts）。
 * この印は、型だけ（動かしたときには、無い）。`as` で名乗らせた値は、型の確かめを通る。
 */
export type Insider = Account & { readonly [INSIDE]: true };

/**
 * 断るなら、断りの名前。通すなら、null。`account` は、確かめたログイン（していなければ、null）。
 * `standing` は、その人の、管理者としての立場（login/admin.ts。管理の道でだけ、読む。書かなければ、管理者でない）。
 */
export function refusedAs(
  mode: EntranceMode,
  who: Who,
  account: { readonly admitted: boolean; readonly suspended: boolean; readonly withdrawing: Withdrawing | null } | null,
  standing: AdminStanding = 'none',
): 'signed-out' | 'not-admitted' | 'suspended' | 'withdrawing' | 'not-admin' | 'passkey-needed' | null {
  if (who === 'anyone') return null;
  const gated = mode !== 'open';
  if (forAdmin(who)) {
    if (account === null) return 'signed-out';
    if (standing === 'none') return 'not-admin';
    return who === 'admin' && standing !== 'checked' ? 'passkey-needed' : null;
  }
  if (account === null) return who === 'reader' && !gated ? null : 'signed-out';
  if (who === 'signed-in') return null;
  if (account.suspended) return 'suspended';
  if (account.withdrawing !== null) return 'withdrawing';
  if (!gated) return null;
  return account.admitted ? null : 'not-admitted';
}
