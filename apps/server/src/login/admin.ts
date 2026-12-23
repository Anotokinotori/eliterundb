// 管理者と、管理の確かめ（DK-0072。MOD-DEC-0007）。
//
// - 管理者は、サーバーの設定だけで決まる（Worker の秘密 `ADMIN_DISCORD_ID`。画面からは、増やせない）。管理者も、ほかの人と同じ、
//   Discord でのログインで入る。ログインしたアカウントの、Discord の番号が、設定の番号と同じ人が、管理者。
// - 管理の道（`who: 'admin'`。login/admit.ts）は、そのうえに、パスキーの確かめ（login/passkey.ts）が効いているログインだけを通す。
//   パスキーも、サーバーの設定からだけ入れる（秘密 `ADMIN_PASSKEYS`。SEC-DEC-0018 の6。登録する道は、無い）。
// - 2つの設定の、どちらかが、無い・決めた書き方でないときは、だれも、管理者でない（確かめられないときは、通さない）。
// - 管理の確かめは、ログイン1つごと（表 `admin_checks`。ログインの行を消すと、一緒に消える）。
//   - 始める（`beginCheck`）：挑戦の値を作って、置く（`ADMIN_CHALLENGE_MS` で切れる）。前の値は、上書きする。
//   - 終わらせる（`finishCheck`）：認証器の答えを確かめ、合えば、確かめが効く期限（`ADMIN_CHECK_MS` 先）を置く。挑戦の値は、
//     合っても・合わなくても、消す。置いてある値が、確かめに使った値と同じときだけ、通す（同じ取引の中で、突き合わせる）。
//     1つの挑戦の値で、通るのは、1回まで。同時に来た要求は、どれも、入口が読んだ、同じ挑戦の値で、答えを確かめる
//     （確かめる回数は、限らない。そのうち、期限を置けるのは、1つ）。
//   - 確かめが付くのは、その場で作った、新しい合言葉のログイン（道が、クッキーで、ブラウザに渡す）。確かめる前からある合言葉の
//     ログインには、付かない。ログインが切れる時刻は、変えない（確かめを通しても、延びない）。前の合言葉のログインは、
//     `PASSED_LOGIN_MS` だけ残って、切れる（前の合言葉で、もう飛んでいる要求が、ログインが切れた、と断られないように）。
//   - 確かめは、使っても、延びない。ログアウトか、`endCheck` で、消える。全員分の取り消し（ログインの代。DK-0069）でも、切れる。
// - 共有のデータを書くのは、管理者としてログインした人の要求だけ（ほかの人の要求は、入口が、先に断る）。
import { rowsOf } from '../admin/log.ts';
import type { SharedDb } from '../shared/db.ts';
import { randomPart } from './flow.ts';
import { type Assertion, type Passkey, verifyAssertion } from './passkey.ts';
import { type AdminSession, freshToken, isVerified, type SecretState, sweepOf } from './session.ts';

/** Worker に渡される値のうち、管理者の分。 */
export type AdminBindings = {
  /** 管理者の、Discord の番号。載せた先の秘密。 */
  ADMIN_DISCORD_ID?: string;
  /** 管理者のパスキー（1つ以上）。載せた先の秘密。書き方は、`passkeysOf`。 */
  ADMIN_PASSKEYS?: string;
};

type AdminEnv = { readonly ADMIN_DISCORD_ID?: unknown; readonly ADMIN_PASSKEYS?: unknown } | undefined;

// Discord の番号：数字だけ（15〜20 桁。login/discord.ts の、本人の番号と同じ形）。
const DISCORD_ID = /^\d{15,20}$/;
// パスキー1つ：鍵の種類・資格情報の番号・公開鍵を、`.` でつないだもの。番号と公開鍵は、URL に使える base64。
// 番号は、16〜1023 バイト。公開鍵（SubjectPublicKeyInfo）は、ES256 で 91 バイト、RS256 の 2048 ビットで 294 バイト。
const PASSKEY = /^(es256|rs256)\.([A-Za-z0-9_-]{22,1364})\.([A-Za-z0-9_-]{120,1024})$/;
/** 置けるパスキーの数（管理者が持つ端末の分）。 */
const PASSKEYS_MAX = 8;

function idOf(env: AdminEnv): { readonly state: SecretState; readonly id: string | null } {
  const value = env?.ADMIN_DISCORD_ID;
  if (value === undefined) return { state: 'missing', id: null };
  if (typeof value !== 'string') return { state: 'unreadable', id: null };
  const text = value.trim();
  return DISCORD_ID.test(text) ? { state: 'ready', id: text } : { state: 'unreadable', id: null };
}

/**
 * 管理者のパスキーを読む。空白か `,` で区切って、1〜8 個。1つでも、決めた書き方でない・番号が重なっているときは、
 * 全部を、読めないものとして扱う（半分だけ、効かせない）。公開鍵として取り込めるかは、ここでは、見ない
 * （取り込めない鍵は、確かめのときに、合わない）。
 */
function passkeysOf(env: AdminEnv): { readonly state: SecretState; readonly passkeys: readonly Passkey[] | null } {
  const value = env?.ADMIN_PASSKEYS;
  if (value === undefined) return { state: 'missing', passkeys: null };
  if (typeof value !== 'string') return { state: 'unreadable', passkeys: null };
  const parts = value.split(/[\s,]+/).filter((part) => part !== '');
  const passkeys: Passkey[] = [];
  for (const part of parts) {
    const [, alg, id, publicKey] = PASSKEY.exec(part) ?? [];
    if ((alg !== 'es256' && alg !== 'rs256') || id === undefined || publicKey === undefined) return { state: 'unreadable', passkeys: null };
    passkeys.push({ alg, id, publicKey });
  }
  if (passkeys.length < 1 || passkeys.length > PASSKEYS_MAX || new Set(passkeys.map((one) => one.id)).size !== passkeys.length) return { state: 'unreadable', passkeys: null };
  return { state: 'ready', passkeys };
}

/**
 * 管理者の設定の、今の様子（値は、返さない）。投げない。`ready` は、決めた書き方で、読めた、というだけ
 * （パスキーの公開鍵が、取り込めるか・この環境のホストで作ったものかは、見ない。効くかは、確かめを、1回通すまで、分からない）。
 */
export function adminState(env: AdminEnv): { readonly id: SecretState; readonly passkeys: SecretState } {
  return { id: idOf(env).state, passkeys: passkeysOf(env).state };
}

/** 管理者の設定。どちらかが、無い・読めないときは、null（だれも、管理者でない）。投げない。 */
function settingsOf(env: AdminEnv): { readonly discordId: string; readonly passkeys: readonly Passkey[] } | null {
  const { id } = idOf(env);
  const { passkeys } = passkeysOf(env);
  return id !== null && passkeys !== null ? { discordId: id, passkeys } : null;
}

/** その Discord の番号が、管理者のものか（設定の2つが、そろっているときだけ。`adminOf` と、同じ読み方）。投げない。 */
export function isAdminDiscordId(env: AdminEnv, discordId: string): boolean {
  return settingsOf(env)?.discordId === discordId;
}

/** 挑戦の値が、切れるまで（ミリ秒）。パスキーの画面で、顔・指紋を見せるまでの時間。 */
export const ADMIN_CHALLENGE_MS = 5 * 60 * 1000;

/** 管理の確かめが、効く長さ（確かめてから。ミリ秒）。使っても、延びない。 */
export const ADMIN_CHECK_MS = 30 * 60 * 1000;

/**
 * 来た人の、管理者としての立場。`none`：管理者でない。`login`：管理者として、ログインしている（パスキーの確かめは、
 * まだ・切れた）。`checked`：パスキーの確かめが、効いている。
 */
export type AdminStanding = 'none' | 'login' | 'checked';

declare const ADMIN: unique symbol;
declare const CHECKED: unique symbol;

/**
 * 管理者として、ログインしている人（パスキーの確かめの前の人も、含む）。入口が、`admin-login`・`admin` の道に渡す
 * （entry.ts）。この印は、型だけ（動かしたときには、無い。`as` で名乗らせた値は、型の確かめを通る）。
 */
export type AdminLogin = {
  /** その管理者の、アカウントの番号（操作の履歴の「だれが」に書く。DK-0075）。 */
  readonly account: string;
  /** このログインの行の番号（合言葉のハッシュ。管理の確かめの行を、引く）。 */
  readonly session: string;
  /** 置いてある、挑戦の値（無い・切れたときは、null）。 */
  readonly challenge: string | null;
  /** サーバーの設定の、パスキー。 */
  readonly passkeys: readonly Passkey[];
  readonly [ADMIN]: true;
};

/**
 * パスキーの確かめが、効いている管理者。入口が、`admin` の道に渡す。管理の操作（admin/admission.ts など）は、この型で受ける
 * （`admin-login` の道の値は、この型でないので、渡すと、型の確かめで止まる）。この印も、型だけ。
 * 動かしたときの印は、別にある（`isChecked`。見るのは、利用者ごとの入れ物を引く所だけ：user/stores.ts の `userStoreFor`）。
 */
export type Admin = AdminLogin & { readonly [CHECKED]: true };

/** `adminOf` が、パスキーの確かめが効いている、と決めて作った値の、覚え。足すのは、`adminOf` だけ（このファイルの外には、出さない）。 */
const CHECKED_ADMINS = new WeakSet<object>();

/**
 * `adminOf` が、パスキーの確かめが効いている（`checked`）、と決めて作った値、そのものか（DK-0080）。型を名乗らせた値・
 * 写して作り直した値・パスキーの確かめの前の管理者の値は、覚えに無いので、違う。見るのは、作ったときの立場（そのあとに、
 * 確かめが切れても、値は、覚えに残る。値は、要求1つごとに、入口が作る）。止めるのは、書き方の誤り（login/session.ts の
 * `isVerified` と同じ）。
 */
export function isChecked(value: unknown): boolean {
  return typeof value === 'object' && value !== null && CHECKED_ADMINS.has(value);
}

/**
 * 確かめたログインから、管理者としての立場を決める。`seen` は、ログインの確かめが読んだもの（login/session.ts の
 * `readAdminSession`）。管理者でなければ、`admin` は、null。
 * 立場が `checked` で、`seen` のアカウントが、ログインの確かめが作った値そのもの（`isVerified`）のときだけ、作った値を、
 * 覚えに足す（`isChecked`）。
 */
export function adminOf(env: AdminEnv, seen: AdminSession, now: number): { readonly standing: AdminStanding; readonly admin: AdminLogin | null } {
  const settings = settingsOf(env);
  if (settings === null || seen.discordId !== settings.discordId) return { standing: 'none', admin: null };
  const challenge = seen.challenge !== null && seen.challengeExpiresAt !== null && seen.challengeExpiresAt > now ? seen.challenge : null;
  const admin = Object.freeze({ account: seen.account.id, session: seen.session, challenge, passkeys: settings.passkeys }) as AdminLogin;
  const standing: AdminStanding = seen.checkedUntil !== null && seen.checkedUntil > now ? 'checked' : 'login';
  if (standing === 'checked' && isVerified(seen.account)) CHECKED_ADMINS.add(admin);
  return { standing, admin };
}

const BEGIN = `INSERT INTO admin_checks (session, challenge, challenge_expires_at, checked_until) VALUES (?, ?, ?, NULL) ON CONFLICT (session) DO UPDATE SET challenge = excluded.challenge, challenge_expires_at = excluded.challenge_expires_at`;
// 確かめが通ったときの文。1つの取引で、この順に送る。`?1` は、どれも、新しい合言葉の行の番号。`?2` は、前の合言葉の行の番号。
// - RENEW：新しい合言葉の行を、前の行から作る（アカウント・代・作った時刻・切れる時刻は、前の行のもの）。作れるのは、前の行に置いてある
//   挑戦の値が、確かめに使った値と同じで、切れていないときだけ（同時に来た、もう片方は、USED のあとなので、作れない）。
// - ほかの3つは、新しい行が出来たときだけ、効く。PASS：新しい行に、確かめの期限を置く。USED：前の行の、挑戦の値と確かめを、消す。
//   RETIRE：前の行の、切れる時刻を、早める（もっと早く切れるなら、そのまま）。
const RENEW = `INSERT INTO sessions (token_hash, account_id, epoch, created_at, expires_at) SELECT ?1, s.account_id, s.epoch, s.created_at, s.expires_at FROM sessions AS s JOIN admin_checks AS k ON k.session = s.token_hash WHERE s.token_hash = ?2 AND k.challenge = ?3 AND k.challenge_expires_at > ?4 RETURNING expires_at`;
const PASS = `INSERT INTO admin_checks (session, challenge, challenge_expires_at, checked_until) SELECT token_hash, NULL, NULL, ?2 FROM sessions WHERE token_hash = ?1`;
const USED = `DELETE FROM admin_checks WHERE session = ?2 AND EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?1)`;
const RETIRE = `UPDATE sessions SET expires_at = MIN(expires_at, ?3) WHERE token_hash = ?2 AND EXISTS (SELECT 1 FROM sessions WHERE token_hash = ?1)`;
// 合わなかったとき。消すのは、確かめに使った値だけ（遅れて来た、前の値への答えは、始め直した値を、消さない）。
const FAIL = `UPDATE admin_checks SET challenge = NULL, challenge_expires_at = NULL WHERE session = ? AND challenge = ?`;
const END = `DELETE FROM admin_checks WHERE session = ?`;

/** 管理の確かめを、始める。返すのは、認証器に渡す、挑戦の値（でたらめな 32 バイト。URL に使える base64）。 */
export async function beginCheck(db: SharedDb, admin: AdminLogin, now: number): Promise<string> {
  const challenge = randomPart();
  await db.prepare(BEGIN).bind(admin.session, challenge, now + ADMIN_CHALLENGE_MS).run();
  return challenge;
}

/** 前の合言葉のログインを、確かめが通ったあとに、残す長さ（ミリ秒）。確かめは、付いていない。 */
export const PASSED_LOGIN_MS = 60 * 1000;

/** 通った確かめ。`token` は、確かめの付いた、新しい合言葉（道が、クッキーで、ブラウザに渡す。答えの本文には、入れない）。 */
export type PassedCheck = {
  /** 確かめが効く期限（ミリ秒）。 */
  readonly until: number;
  readonly token: string;
  /** そのログインが切れる時刻（ミリ秒。確かめる前と、同じ）。 */
  readonly expiresAt: number;
};

/**
 * 管理の確かめを、終わらせる。認証器の答えが合えば、通った確かめ（`PassedCheck`）。合わなければ、null。
 * `expected` は、自分の出どころと、パスキーの対象（要求の届いたアドレスから、作る）。
 * 挑戦の値は、合っても・合わなくても、消す。置いていない・切れたときは、認証器の答えを見ずに、null。
 * `admin.challenge` は、入口が、この要求の頭で読んだ値（同時に来た要求は、同じ値を持つ。期限を置けるのは、そのうち、1つ）。
 * 確かめは、新しい合言葉のログインに付く。`admin.session`（前の合言葉のログイン）には、付かない。
 */
export async function finishCheck(db: SharedDb, admin: AdminLogin, assertion: Assertion, expected: { readonly origin: string; readonly rpId: string }, now: number): Promise<PassedCheck | null> {
  const { challenge } = admin;
  if (challenge === null) return null;
  if (!(await verifyAssertion(admin.passkeys, assertion, { challenge, origin: expected.origin, rpId: expected.rpId }))) {
    await db.prepare(FAIL).bind(admin.session, challenge).run();
    return null;
  }
  const until = now + ADMIN_CHECK_MS;
  const { token, hash } = await freshToken();
  const [renewed] = await db.batch([
    db.prepare(RENEW).bind(hash, admin.session, challenge, now),
    db.prepare(PASS).bind(hash, until),
    db.prepare(USED).bind(hash, admin.session),
    db.prepare(RETIRE).bind(hash, admin.session, now + PASSED_LOGIN_MS),
    sweepOf(db, admin.account, now),
  ]);
  const [row] = rowsOf<{ expires_at: number }>(renewed);
  return row === undefined ? null : { until, token, expiresAt: row.expires_at };
}

/** 管理の確かめを、消す（管理の画面を出る）。無ければ、何もしない。 */
export async function endCheck(db: SharedDb, admin: AdminLogin): Promise<void> {
  await db.prepare(END).bind(admin.session).run();
}
