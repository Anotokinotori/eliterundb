// 試験のための、管理者の作り物（DK-0080）。パスキーの確かめが効いている管理者（`Admin`）の値を、ログインの確かめ
// （`readAdminSession`）と、立場を決める所（`adminOf`）を通して、作る（動かしたときの印 `isChecked` が、付く）。
// 認証器の答えは、確かめない（管理の確かめの行を、じかに置く）。道を通した確かめは、api-admin*.test.ts。
// 読み込むのは、試験（`*.test.ts`）だけ（apps/server/scripts/test-only.test.mjs が見る）。
import type { SharedDb } from '../shared/db.ts';
import { type Admin, ADMIN_CHECK_MS, adminOf } from './admin.ts';
import { readAdminSession, SESSION_COOKIE, startSession, tokenOf } from './session.ts';

/** 設定に置く、パスキーの書き方（形だけ、合う。この鍵で、答えを確かめることは、無い）。 */
export const FAKE_PASSKEYS = `es256.${'c'.repeat(22)}.${'k'.repeat(120)}`;

type Who = { readonly account: string; readonly discordId: string; readonly epoch: string; readonly now: number };

/**
 * `account` の人を、管理者として、ログインさせ、管理の確かめが効いている値と、そのログインの合言葉を返す。アカウントの行
 * （`discordId` の番号のもの）は、呼ぶ側が、先に入れておく。
 */
export async function checkedLogin(db: SharedDb, who: Who): Promise<{ readonly token: string; readonly admin: Admin }> {
  const token = await startSession(db, who.account, who.epoch, who.now);
  const before = await readAdminSession(db, token, who.epoch, who.now);
  if (before === null) throw new Error('fake admin: not signed in');
  await db.prepare(`INSERT INTO admin_checks (session, challenge, challenge_expires_at, checked_until) VALUES (?, NULL, NULL, ?)`).bind(before.session, who.now + ADMIN_CHECK_MS).run();
  const seen = await readAdminSession(db, token, who.epoch, who.now);
  if (seen === null) throw new Error('fake admin: not signed in');
  const { standing, admin } = adminOf({ ADMIN_DISCORD_ID: who.discordId, ADMIN_PASSKEYS: FAKE_PASSKEYS }, seen, who.now);
  if (standing !== 'checked' || admin === null) throw new Error('fake admin: not checked');
  return { token, admin: admin as Admin };
}

/** 答えの `Set-Cookie` で渡された、ログインの合言葉（パスキーの確かめを終わらせる道が、確かめの付いた、新しい合言葉を渡す）。 */
export function handedToken(res: Response): string {
  const cookie = res.headers.getSetCookie().find((one) => one.startsWith(`${SESSION_COOKIE}=`));
  const token = tokenOf(cookie?.split(';')[0]);
  if (token === null) throw new Error('fake admin: the answer hands no login');
  return token;
}

/** `checkedLogin` の、管理者の値だけ。 */
export const checkedAdmin = async (db: SharedDb, who: Who): Promise<Admin> => (await checkedLogin(db, who)).admin;
