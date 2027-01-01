// ログインの確かめ（DK-0069）。ブラウザは、クッキーで、でたらめな合言葉を持ち、サーバーは、共有のデータ（D1）に、ログインを持つ。
//
// - クッキーは、本体専用（SEC-DEC-0018 の2）。名前の頭の `__Host-` は、この出どころが付けたものだけを受け取るよう、ブラウザに求める印。
//   ページのプログラムからは、読めない（`HttpOnly`）。同じ名前のものが、2つ以上ある要求は、ログインしていないものとして扱う。
// - 共有のデータに置くのは、合言葉そのものでなく、そのハッシュ。合言葉は、答えにも、記録にも、出さない。
// - ログインは、作ってから `SESSION_MS` で切れる。使っても、延びない。
// - 確かめるたびに、共有のデータを読む（実行環境の中に、覚えない。ログアウトと、取り消しが、すぐ効く）。
//   クッキーが無い・形が違う要求では、読まない。確かめでは、書かない（SEC-DEC-0018 の1）。ここが書くのは、ログインしたとき
//   （行を足す。その人の、期限の切れた行は、消す）と、ログアウトしたとき（そのログインの行を消す）だけ。
// - ほかに、ログインの行を足すのは、管理者が、パスキーの確かめを通したとき（login/admin.ts の `finishCheck`。DK-0072）だけ：
//   同じログインを、新しい合言葉の行に移す（切れる時刻は、変えない）。前の合言葉の行は、少しだけ残って、切れる。
// - ほかに、ログインの行が消えるのは、管理者がその人のログインを切ったとき（admin/measures.ts）・その人の Discord の番号を外したとき
//   （admin/numbers.ts。DK-0155）と、本人が退会を選んだとき（account/withdrawal.ts。DK-0082）。どれも、その人の全部。アカウントの行が消えると、一緒に消える（外部キー）。
// - 全員分のログインを、一括で切る（SEC-DEC-0014 の7）：Worker の秘密 `SESSION_EPOCH`（ログインの代）を、前と違う値に変える。
//   ログインは、作ったときの代を覚えていて、今の代と違えば、通らない。共有のデータを書かずに、効く（SEC-DEC-0018 の1）。
//   代が、無い・読めないときは、だれも、ログインしていないものとして扱い、新しいログインも、作らない（確かめられないときは、通さない）。
// - 確かめられないとき（共有のデータが読めない）は、投げる（道は、落ちたときの断りを返す。ログインが切れた、とは答えない）。
import { rowsOf } from '../admin/log.ts';
import { shared, type SharedBindings, type SharedDb, type SharedStatement } from '../shared/db.ts';

/** ログインのクッキーの名前。 */
export const SESSION_COOKIE = '__Host-session';

/** ログインが続く長さ（作ってから。ミリ秒）。 */
export const SESSION_MS = 90 * 24 * 60 * 60 * 1000;

/** 退会の予約（DK-0082）。`requestedAt` は、本人が選んだ時刻。`dueAt` は、消す時刻（どちらも、1970 年からのミリ秒）。 */
export type Withdrawing = { readonly requestedAt: number; readonly dueAt: number };

/** ログインの確かめが作った値の、覚え。足すのは、`verified` だけ（このファイルの外には、出さない）。 */
const MADE = new WeakSet<object>();

/**
 * ログインを確かめた、アカウント（入室の前の人も、含む）。クラスは、外に出さない（出すのは、型と、`isVerified`）。
 * 印は、2つ。型の上の印（`verified`。動かしたときには、無い）と、動かしたときの印（`readSession` が足す、覚え）。
 * - 型の確かめが止めるもの：番号と欄だけの値・広げて写した値（`{ ...account, id }`。番号を替えても、替えなくても）・
 *   欄への代入。型の上の印が、写した値の型には、付かないため。
 * - 型の確かめが止めないもの：`as` で、型を名乗らせた値（値から、クラスをたどって作った値も、`as` が要る）。
 *   写し（`structuredClone`）・`Object.assign` の戻り。これらは、動かしたときに、`isVerified` で見分ける
 *   （覚えに足すのは、ログインを読む所の `verified` だけ）。作られた値は、凍らせてあり、書き換えられない。
 * - 止めるのは、書き方の誤り。わざと、守りを越えるコードは、相手にしない。
 * だれとして動くかは、この型から決める（要求の中身から、番号を取らない）。中のものに届く所は、入口が、関所の中に通した
 * アカウントの型（login/admit.ts の `Insider`）で受ける。
 */
class VerifiedAccount {
  /** 型の上だけの印（動かしたときには、無い。JSON にも、出ない）。広げて写した値の型には、付かない。 */
  private declare readonly verified: true;
  /** アカウントの番号（でたらめな値。Discord の番号では、ない）。 */
  readonly id: string;
  /** 入室を、許可されているか。 */
  readonly admitted: boolean;
  /** 利用を、止められているか（一時停止・BAN。DK-0074）。 */
  readonly suspended: boolean;
  /** 退会の予約（無ければ、null。DK-0082）。 */
  readonly withdrawing: Withdrawing | null;

  constructor(id: string, admitted: boolean, suspended: boolean, withdrawing: Withdrawing | null) {
    this.id = id;
    this.admitted = admitted;
    this.suspended = suspended;
    this.withdrawing = withdrawing === null ? null : Object.freeze({ ...withdrawing });
    Object.freeze(this);
  }
}

export type Account = VerifiedAccount;

/**
 * ログインの確かめ（`readSession`・`readAdminSession`）が作って、覚えた値、そのものか。型を名乗らせた値・写して作り直した値・作られた値を
 * 元にした値・クラスをたどって作った値は、覚えに無いので、違う。
 */
export function isVerified(value: unknown): value is Account {
  return typeof value === 'object' && value !== null && MADE.has(value);
}

/** Worker に渡される値のうち、ログインの分。 */
export type SessionBindings = {
  /** ログインの代。載せた先の秘密。書き方は、`readEpoch`。 */
  SESSION_EPOCH?: string;
};

/** 載せた先の秘密の、今の様子。`ready`：読めた。`missing`：無い。`unreadable`：決めた書き方でない。 */
export type SecretState = 'ready' | 'missing' | 'unreadable';

// 代の書き方：日付（年-月-日）と、そのあとに、12 字までの英数字・`:`・`.`・`-`（同じ日の2回めに、足す）。
// 比べるのは、文字が同じかどうかだけ（日付として、前か後かは、見ない）。日付の形に限るのは、`/api/health` に、そのまま出すため
// （ほかの秘密を、まちがえて入れても、読めない値になり、出ない）。
const EPOCH = /^\d{4}-\d{2}-\d{2}[0-9A-Za-z:.-]{0,12}$/;

/** ログインの代を読む。値は、NFKC で整え、前後の空白を落としてから読む。無い・読めないときは、`epoch` が null。投げない。 */
export function readEpoch(env: { readonly SESSION_EPOCH?: unknown } | undefined): { readonly state: SecretState; readonly epoch: string | null } {
  const value = env?.SESSION_EPOCH;
  if (value === undefined) return { state: 'missing', epoch: null };
  if (typeof value !== 'string') return { state: 'unreadable', epoch: null };
  const text = value.normalize('NFKC').trim();
  return EPOCH.test(text) ? { state: 'ready', epoch: text } : { state: 'unreadable', epoch: null };
}

// 合言葉：でたらめな 32 バイトを、URL に使える base64 で書いたもの（43 字）。
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** バイトの並びを、URL に使える base64（`=` 無し）で書く。 */
export function base64url(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

/** 新しい合言葉。 */
function newToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

/** 合言葉のハッシュ（共有のデータに置く形）。 */
async function hashOf(token: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))));
}

/** 新しい合言葉と、そのハッシュ。ログインの行を、自分の取引の中で足す所（login/admin.ts の `finishCheck`）が、使う。 */
export async function freshToken(): Promise<{ readonly token: string; readonly hash: string }> {
  const token = newToken();
  return { token, hash: await hashOf(token) };
}

/** 前後の、半角の空白とタブだけを、落とす（ほかの空白の字は、残す。`trim` は、残さない）。 */
function unpadded(text: string): string {
  const blank = (at: number) => text[at] === ' ' || text[at] === '\t';
  let from = 0;
  let to = text.length;
  while (from < to && blank(from)) from += 1;
  while (from < to && blank(to - 1)) to -= 1;
  return text.slice(from, to);
}

/**
 * 要求の `Cookie` ヘッダーから、その名前のクッキーの値を読む。無ければ、null。
 * 名前は、前後の半角の空白とタブを落として、字のとおりに比べる（ほかの空白の字が付いたものは、別の名前）。
 * 同じ名前のクッキーが、2つ以上あるときも、null（どちらが本物かを、選ばない）。
 */
export function cookieOf(header: string | null | undefined, name: string): string | null {
  if (header === null || header === undefined) return null;
  let found: string | null = null;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at < 0 || unpadded(part.slice(0, at)) !== name) continue;
    if (found !== null) return null;
    found = unpadded(part.slice(at + 1));
  }
  return found;
}

/**
 * 要求の `Cookie` ヘッダーから、ログインの合言葉を読む。無い・形が違うときは、null。
 * 同じ名前のクッキーが、2つ以上あるときも、null（`cookieOf`）。
 */
export function tokenOf(header: string | null | undefined): string | null {
  const found = cookieOf(header, SESSION_COOKIE);
  return found !== null && TOKEN.test(found) ? found : null;
}

const ATTRIBUTES = 'Path=/; Secure; HttpOnly; SameSite=Strict';

/**
 * ログインのクッキーを付ける、`Set-Cookie` の値。`lastsMs` は、そのログインが切れるまでの長さ（ミリ秒。渡さなければ、作ったばかりの長さ）。
 * 秒に直すときは、切り捨てる（ブラウザが、サーバーより先に、忘れる）。
 */
export function sessionCookie(token: string, lastsMs: number = SESSION_MS): string {
  return `${SESSION_COOKIE}=${token}; Max-Age=${Math.max(0, Math.floor(lastsMs / 1000))}; ${ATTRIBUTES}`;
}

/** ログインのクッキーを消す、`Set-Cookie` の値。 */
export const CLEARED_COOKIE = `${SESSION_COOKIE}=; Max-Age=0; ${ATTRIBUTES}`;

// その人の、切れたログインの行を、消す。
const SWEEP = `DELETE FROM sessions WHERE account_id = ? AND expires_at <= ?`;
// `?6` は、ログインした人の、Discord の番号：アカウントの番号が、もう替わっていれば、入らない（NULL なら、見ない）。
const START = `INSERT INTO sessions (token_hash, account_id, epoch, created_at, expires_at) SELECT ?1, a.id, ?3, ?4, ?5 FROM accounts AS a WHERE a.id = ?2 AND (?6 IS NULL OR a.discord_id = ?6) RETURNING account_id`;
// 同じ1回の読みで、その人の Discord の番号に、効いている止め（表 `suspensions`。期限が無いか、過ぎていない）があるかも読む（DK-0074）。
// `?3` は、今の時刻（ログインの期限と、止めの期限を、同じ時刻で見る）。
const SUSPENDED = `LEFT JOIN suspensions AS u ON u.discord_id = a.discord_id AND (u.ends_at IS NULL OR u.ends_at > ?3)`;
// 退会の予約（表 `withdrawals`。DK-0082）も、同じ1回で読む。
const WITHDRAWING = `LEFT JOIN withdrawals AS w ON w.account_id = a.id`;
const STANDING = `a.id AS id, a.admitted_at AS admitted_at, u.discord_id IS NOT NULL AS suspended, w.requested_at AS withdrawal_requested_at, w.due_at AS withdrawal_due_at`;
const READ = `SELECT ${STANDING} FROM sessions AS s JOIN accounts AS a ON a.id = s.account_id ${SUSPENDED} ${WITHDRAWING} WHERE s.token_hash = ?1 AND s.epoch = ?2 AND s.expires_at > ?3`;
// ログアウト。同じログインから出来た行（アカウントと、作った時刻が同じ）を、一緒に消す：管理の確かめが通ると、新しい合言葉の行が出来る
// （login/admin.ts の `RENEW`）。その答えが届く前にログアウトしたブラウザは、前の合言葉を送る。
const END = `DELETE FROM sessions WHERE (account_id, created_at) = (SELECT account_id, created_at FROM sessions WHERE token_hash = ?)`;
// 管理の道の確かめ（DK-0072）。同じ1回の読みで、Discord の番号と、このログインの、管理の確かめ（表 `admin_checks`）も読む。
const READ_ADMIN = `SELECT ${STANDING}, a.discord_id AS discord_id, s.token_hash AS session, k.challenge AS challenge, k.challenge_expires_at AS challenge_expires_at, k.checked_until AS checked_until FROM sessions AS s JOIN accounts AS a ON a.id = s.account_id ${SUSPENDED} ${WITHDRAWING} LEFT JOIN admin_checks AS k ON k.session = s.token_hash WHERE s.token_hash = ?1 AND s.epoch = ?2 AND s.expires_at > ?3`;

/** 読んだ行のうち、アカウントの分（`STANDING` の列）。 */
type AccountRow = { readonly id: string; readonly admitted_at: number | null; readonly suspended: number; readonly withdrawal_requested_at: number | null; readonly withdrawal_due_at: number | null };

/**
 * 読んだ行から、確かめたアカウントを作って、覚えに足す。作る所は、ここだけ。
 * 止めの欄は、0 と読めたときだけ、止めていない（ほかの値は、止めている、として扱う）。
 */
function verified(row: AccountRow): Account {
  const { withdrawal_requested_at: requestedAt, withdrawal_due_at: dueAt } = row;
  const account = new VerifiedAccount(row.id, row.admitted_at !== null, row.suspended !== 0, requestedAt === null || dueAt === null ? null : { requestedAt, dueAt });
  MADE.add(account);
  return account;
}

/** その人の、切れたログインの行を消す文。ログインの行を足す取引が、一緒に送る（切れた行を、溜めない）。 */
export function sweepOf(db: SharedDb, accountId: string, now: number): SharedStatement {
  return db.prepare(SWEEP).bind(accountId, now);
}

/**
 * ログインを、1つ作る。返すのは、クッキーに入れる合言葉（共有のデータには、ハッシュだけが残る）。
 * `epoch` は、今の代（`readEpoch` で読めたもの。読めないときは、作らない）。同じ取引で、そのアカウントの、期限の切れたログインを消す。
 * `discordId` は、Discord で確かめた、その人の番号（ログインの道は、いつも渡す）：アカウントを引いてから、ここまでのあいだに、番号が外れたか、
 * 替わっていれば、ログインを作らずに、投げる。アカウントが無いときも、投げる。
 */
export async function startSession(db: SharedDb, accountId: string, epoch: string, now: number, discordId: string | null = null): Promise<string> {
  const token = newToken();
  const [, started] = await db.batch([sweepOf(db, accountId, now), db.prepare(START).bind(await hashOf(token), accountId, epoch, now, now + SESSION_MS, discordId)]);
  if (rowsOf(started).length !== 1) throw new Error('the session was not started');
  return token;
}

/** 合言葉から、ログインを確かめる。無い・切れた・代が違うときは、null。 */
export async function readSession(db: SharedDb, token: string, epoch: string, now: number): Promise<Account | null> {
  const row = await db.prepare(READ).bind(await hashOf(token), epoch, now).first<AccountRow>();
  return row === null ? null : verified(row);
}

/**
 * 管理の道のために、確かめたログイン（DK-0072）。アカウントのほかに、管理者かどうかを決めるのに要るもの
 * （login/admin.ts の `adminOf` が読む）。Discord の番号は、ここから先（道・答え）には、出さない。
 */
export type AdminSession = {
  readonly account: Account;
  /** そのアカウントの、Discord の番号。 */
  readonly discordId: string;
  /** このログインの行の番号（合言葉のハッシュ）。 */
  readonly session: string;
  /** 置いてある、挑戦の値と、その期限（無ければ、null）。 */
  readonly challenge: string | null;
  readonly challengeExpiresAt: number | null;
  /** 管理の確かめが、効く期限（確かめていなければ、null）。 */
  readonly checkedUntil: number | null;
};

/** 合言葉から、ログインを確かめ、同じ読みで、管理の確かめも読む。無い・切れた・代が違うときは、null。 */
export async function readAdminSession(db: SharedDb, token: string, epoch: string, now: number): Promise<AdminSession | null> {
  const row = await db
    .prepare(READ_ADMIN)
    .bind(await hashOf(token), epoch, now)
    .first<AccountRow & { discord_id: string; session: string; challenge: string | null; challenge_expires_at: number | null; checked_until: number | null }>();
  if (row === null) return null;
  return { account: verified(row), discordId: row.discord_id, session: row.session, challenge: row.challenge, challengeExpiresAt: row.challenge_expires_at, checkedUntil: row.checked_until };
}

/** ログインを、1つ消す（ログアウト）。前の合言葉・新しい合言葉の、どちらで呼んでも、そのログインの全部。無ければ、何もしない。 */
export async function endSession(db: SharedDb, token: string): Promise<void> {
  await db.prepare(END).bind(await hashOf(token)).run();
}

/**
 * 要求の主（ログインしていなければ、null）。`cookie` は、要求の `Cookie` ヘッダー。
 * クッキーが無い・形が違う・代が読めないときは、共有のデータを読まずに、null。共有のデータが読めないときは、投げる。
 */
export async function signedIn(env: (SharedBindings & { readonly SESSION_EPOCH?: unknown }) | undefined, cookie: string | null | undefined, now: number): Promise<Account | null> {
  const token = tokenOf(cookie);
  if (token === null) return null;
  const { epoch } = readEpoch(env);
  if (epoch === null) return null;
  return readSession(await shared.open(env), token, epoch, now);
}

/** 管理の道の、要求の主（`signedIn` と同じ決まり。読むのは、`readAdminSession`）。 */
export async function adminSignedIn(env: (SharedBindings & { readonly SESSION_EPOCH?: unknown }) | undefined, cookie: string | null | undefined, now: number): Promise<AdminSession | null> {
  const token = tokenOf(cookie);
  if (token === null) return null;
  const { epoch } = readEpoch(env);
  if (epoch === null) return null;
  return readAdminSession(await shared.open(env), token, epoch, now);
}
