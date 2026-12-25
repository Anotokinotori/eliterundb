// アカウントを引く・作る（DK-0071）。Discord で本人を確かめた人が、戻ってきたときに、呼ぶ。
//
// - ログインした人のアカウントを作る所は、`createAccount` の1つだけ（アカウントを作る前の確かめは、ここに足す）。ほかに行ができるのは、
//   記録を置くために管理者が作る席（`reserving`。DK-0153）と、前の時点に戻したあとの足し直し（recovery/reapply.ts）。
// - 席だけの行（`seatOnly`）は、アカウントが無いのと、同じに扱う。はじめてのログイン（`createAccount`）で、その行が、本人のアカウントになる
//   （番号・走者・置いてある記録は、そのまま）。
// - 関所があるあいだ（`approval`・`token`）は、入口の鍵を出した人にしか、アカウントを作らない（鍵を出していない、
//   初めての人では、アカウントも、申請も、ログインも、作らない。SEC-DEC-0018 の1）。前からアカウントのある人は、鍵が無くても、ログインできる
//   （鍵を取り替えても、入れる。DK-0070）。
// - 入室の欄（`accounts.admitted_at`）を、ここで付けるのは、`token` の形で、鍵を出して、アカウントを作るときだけ。
//   前からあるアカウントの欄は、鍵を出しても、ここでは、付けない（許可を取り消した人が、鍵で戻れない）。
// - `approval` の形では、アカウントと一緒に、申請を1つ作る（`applications`。GTM-DEC-0006）。申請があることが、
//   その人が、鍵を出して入ってきた印になる。Discord のユーザー名を置くのは、申請の行だけ（アカウントの行には、置かない）。
// - 申請の行が無く、入室の欄も無い人（管理者が、申請を断った・許可を取り消した。DK-0073）は、関所があるあいだに、もう1度、
//   鍵を出してログインすると、申請が、入り直る（`re-apply`）。入室の欄は、ここでは、付かない。
// - サイトを止めているあいだ（`HALT` でも、ボタンでも。DK-0065・DK-0159）と、止めているかが分からないときは、アカウントも、申請も、作らない。
//   管理者だけは、別（DK-0093）：呼ぶ側（login/sign-in.ts）が、止めていないものとして渡す（入口の鍵は、要る）。共有のデータの中身を失ったときも、止めたまま入れる。
// - 利用を止められている人（その Discord の番号に、効いている止めがある。DK-0074）には、アカウントも、申請も、作らない
//   （退会して、アカウントが消えたあとも、作り直せない。DATA-DEC-0018@r3）。前からアカウントのある人は、ログインは、できる
//   （ログインの今を見る道は、開けてある。中の道は、入口が断る）。申請は、入れ直さない。
// - 管理者が、Discord の番号を外したアカウント（admin/numbers.ts。DK-0155）の `discord_id` は、番号ではない値（`moved:` で始まる）。だれが
//   ログインしても、当たらない。新しい番号が付くと、その番号の人の、前からあるアカウントになる。
// - 退会の予約がある人（DK-0082）は、予約の無い人と、同じに扱う（ログインし直して、取り消せるように）。鍵を出して入り直した
//   申請は、期限が来れば、アカウントと一緒に消える。消えたあとは、アカウントの無い人（初めての人と、同じ）。
import type { EntranceMode } from '@eliterundb/api-contract';
import type { SharedDb, SharedStatement } from '../shared/db.ts';
import type { DiscordPerson } from './discord.ts';

/**
 * 戻ってきた人を、どうするか。`sign-in`：ログインを作る。`re-apply`：ログインを作る（申請も、入室の欄も、無ければ、申請を入れる）。
 * `create`：アカウントを作って、ログインを作る。ほかは、作らない訳。
 */
export type Arrival = 'sign-in' | 're-apply' | 'create' | 'key-needed' | 'maintenance' | 'suspended';

/**
 * 戻ってきた人を、どうするかを決める。`exists`：その Discord の番号のアカウントが、あるか（席だけの行は、無いものとする）。`keyed`：入口の鍵を出したか。
 * `halted`：サイトを止めているか、分からないか（管理者では、いつも false。上の説明）。`suspended`：その人が、利用を止められているか（DK-0074）。
 *
 * | アカウント | サイトを止めている | 止められている | 関所の形 | 鍵 | すること |
 * | --- | --- | --- | --- | --- | --- |
 * | ある | 止めていない | いない | `approval`・`token` | 出した | `re-apply` |
 * | ある | ほかの組み合わせ | | | | `sign-in` |
 * | 無い | 止めている | どちらでも | どれでも | どちらでも | `maintenance` |
 * | 無い | 止めていない | いる | どれでも | どちらでも | `suspended` |
 * | 無い | 止めていない | いない | `approval`・`token` | 出した | `create` |
 * | 無い | 止めていない | いない | `approval`・`token` | 出していない | `key-needed` |
 * | 無い | 止めていない | いない | `open` | どちらでも | `create` |
 */
export function arrivalOf(mode: EntranceMode, at: { readonly exists: boolean; readonly keyed: boolean; readonly halted: boolean; readonly suspended: boolean }): Arrival {
  if (at.exists) return mode !== 'open' && at.keyed && !at.halted && !at.suspended ? 're-apply' : 'sign-in';
  if (at.halted) return 'maintenance';
  if (at.suspended) return 'suspended';
  return mode === 'open' || at.keyed ? 'create' : 'key-needed';
}

/**
 * 席だけの行か（アカウントの行 `a` の、SQL の式）：管理者が、記録を置くために作って、本人は、まだログインしていない。前の時点に戻したあとは、
 * `reserved_at` があっても、申請・入室の許可・退会の予約のどれかがある行ができる（ログインしたことのある人なので、席だけではない）。
 * 席だけかを見る所は、どこも、この式を使う。
 */
export const seatOnly = (a: string): string =>
  `(${a}.reserved_at IS NOT NULL AND ${a}.admitted_at IS NULL AND NOT EXISTS (SELECT 1 FROM applications AS p WHERE p.account_id = ${a}.id) AND NOT EXISTS (SELECT 1 FROM withdrawals AS w WHERE w.account_id = ${a}.id))`;

const SEAT = `SELECT 1 AS seat FROM accounts AS a WHERE a.id = ? AND ${seatOnly('a')}`;
/** そのアカウントの行は、席だけか（行が無ければ、false）。 */
export const isSeat = async (db: SharedDb, accountId: string): Promise<boolean> => (await db.prepare(SEAT).bind(accountId).first()) !== null;

const LEFT = 'seat:';
/**
 * 消し始めた行の `discord_id` に置く値（SQL の式。`id` は、アカウントの番号）：管理者が消した席と、前の時点に戻したら戻ってきた、もう消した人。
 * Discord の番号には、ならない：もとの番号は、すぐに、また使える。
 */
export const leftNumber = (id: string): string => `'${LEFT}' || ${id}`;
const MOVED = 'moved:';
/** 管理者が Discord の番号を外したアカウントの、`discord_id` に置く値（SQL の式。`id` は、アカウントの番号）。Discord の番号には、ならない。 */
export const movedNumber = (id: string): string => `'${MOVED}' || ${id}`;
/** 番号が外れているか（アカウントの行 `a` の、SQL の式）。新しい番号が付くまで、だれも、このアカウントに入れない。 */
export const detached = (a: string): string => `${a}.discord_id GLOB '${MOVED}*'`;
/** 番号が外れているか（読んだ `discord_id` から）。 */
export const isDetached = (discordId: string): boolean => discordId.startsWith(MOVED);
/** アカウントの行の `discord_id` から、Discord の番号を読む。番号が外れている・消し始めた行なら、null。 */
export const numberIn = (discordId: string): string | null => (discordId.startsWith(LEFT) || isDetached(discordId) ? null : discordId);

const FIND = `SELECT a.id FROM accounts AS a WHERE a.discord_id = ? AND NOT ${seatOnly('a')}`;
/** その Discord の番号（`id`）に、今（`now`）、効いている止め（期限が無いか、過ぎていない）が、無い、という条件（DK-0074）。 */
export const notSuspended = (id: string, now: string) => `NOT EXISTS (SELECT 1 FROM suspensions AS u WHERE u.discord_id = ${id} AND (u.ends_at IS NULL OR u.ends_at > ${now}))`;
// その人のアカウントの番号（無いか、席だけなら、NULL）と、止められていないかを、1回で読む。
const STANDING = `SELECT (SELECT a.id FROM accounts AS a WHERE a.discord_id = ?1 AND NOT ${seatOnly('a')}) AS id, ${notSuspended('?1', '?2')} AS clear`;
// 同じ人の戻りが、2つ、同時に来ても、アカウントは、1つ（あとから来たほうは、何も入れない）。止められている人には、入らない。
const CREATE = `INSERT INTO accounts (id, discord_id, created_at, admitted_at) SELECT ?1, ?2, ?3, ?4 WHERE ${notSuspended('?2', '?3')} ON CONFLICT (discord_id) DO NOTHING`;
// 申請は、この呼び出しが、アカウントを作れた（番号が、この呼び出しのもの）か、席だけの行があるときだけ、入る。
const APPLY = `INSERT INTO applications (account_id, discord_name, applied_at) SELECT a.id, ?1, ?2 FROM accounts AS a WHERE a.discord_id = ?3 AND (a.id = ?4 OR ${seatOnly('a')}) AND ${notSuspended('a.discord_id', '?2')}`;
// 席を、本人のアカウントにする。`approval` では、上の文が、申請を入れたとき（もう、席だけではない）。ほかの形では、席だけの行を、そのまま。
const SETTLE_APPLIED = `UPDATE accounts SET reserved_at = NULL WHERE discord_id = ?1 AND reserved_at IS NOT NULL AND EXISTS (SELECT 1 FROM applications AS p WHERE p.account_id = accounts.id)`;
const SETTLE = `UPDATE accounts SET reserved_at = NULL, admitted_at = ?3 WHERE discord_id = ?1 AND ${seatOnly('accounts')} AND ${notSuspended('?1', '?2')}`;
// 申請を、入れ直す。入るのは、入室の欄が無く、申請も無いときだけ（前の申請があれば、そのまま。時刻も、ユーザー名も、変えない）。
// 止められている人には、入らない（見てから入れるまでのあいだに、止められた人にも）。番号が、もうその人のものでないアカウントにも、入らない。
const REAPPLY = `INSERT INTO applications (account_id, discord_name, applied_at) SELECT a.id, ?1, ?2 FROM accounts AS a WHERE a.id = ?3 AND a.discord_id = ?4 AND a.admitted_at IS NULL AND ${notSuspended('a.discord_id', '?2')} ON CONFLICT (account_id) DO NOTHING`;

// 席を作る。控え（`invitations`）にある番号で、止められていず、アカウントの行が無いときだけ。
const reserve = (only: string): string =>
  `INSERT INTO accounts (id, discord_id, created_at, admitted_at, reserved_at) SELECT ?1, ?2, ?3, NULL, ?3 WHERE EXISTS (SELECT 1 FROM invitations AS i WHERE i.discord_id = ?2) AND ${notSuspended('?2', '?3')} AND ${only} ON CONFLICT (discord_id) DO NOTHING`;
/**
 * 席を作る文（records/place.ts と records/src-link.ts が、記録を置く・走者を結び付けるのと、同じ取引で送る）。`only` は、ほかの条件（SQL の式。
 * 値の場所は、`?4` から）と、その値。
 */
export const reserving = (db: SharedDb, discordId: string, now: number, only: { readonly sql: string; readonly values: readonly unknown[] } = { sql: 'TRUE', values: [] }): SharedStatement =>
  db.prepare(reserve(only.sql)).bind(crypto.randomUUID(), discordId, now, ...only.values);

/** その Discord の番号の、アカウントの番号。無いか、席だけなら、null。 */
export async function accountOf(db: SharedDb, discordId: string): Promise<string | null> {
  return (await db.prepare(FIND).bind(discordId).first<{ id: string }>())?.id ?? null;
}

/**
 * アカウントを作る。返すのは、その Discord の番号の、アカウントの番号（同時に来た、もう片方が、先に作っていれば、そちらの番号）。
 * - 席だけの行があれば（見てから作るまでに、できたときも）、新しく作らずに、その行を、本人のアカウントにする。付けるもの（入室の欄・申請）は、
 *   作るときと、同じ。
 * - 番号は、でたらめな値（UUID）。Discord の番号から、作らない。
 * - 関所があるあいだに、鍵を出していなければ、投げる（呼ぶ側が、`arrivalOf` で、先に見る）。
 * - 入室の欄を付けるのは、`token` の形だけ。`approval` の形では、同じ取引で、申請を作る。
 * - 利用を止められている人（DK-0074）には、作らない（文の中の条件）。アカウントが無いままなら、投げる（呼ぶ側が、先に見る。
 *   見てから作るまでのあいだに、止められたときだけ、ここで投げる）。前からアカウントのある人は、その番号を返す。
 */
export async function createAccount(db: SharedDb, mode: EntranceMode, person: DiscordPerson, keyed: boolean, now: number): Promise<string> {
  if (mode !== 'open' && !keyed) throw new Error('the gate key was not presented');
  const id = crypto.randomUUID();
  const statements = [db.prepare(CREATE).bind(id, person.discordId, now, mode === 'token' ? now : null)];
  // 止められている人には、アカウントができず、席も、席だけのまま（どの文にも、条件がある）。
  if (mode === 'approval') statements.push(db.prepare(APPLY).bind(person.name, now, person.discordId, id), db.prepare(SETTLE_APPLIED).bind(person.discordId));
  else statements.push(db.prepare(SETTLE).bind(person.discordId, now, mode === 'token' ? now : null));
  await db.batch(statements);
  const made = await accountOf(db, person.discordId);
  if (made === null) throw new Error('the account was not created');
  return made;
}

/**
 * 戻ってきた人の、アカウントの番号（無いか、席だけなら、作る）。作らないときは、その訳（`key-needed`・`maintenance`・`suspended`）。
 */
export async function arrive(
  db: SharedDb,
  mode: EntranceMode,
  person: DiscordPerson,
  at: { readonly keyed: boolean; readonly halted: boolean },
  now: number,
): Promise<{ readonly accountId: string } | 'key-needed' | 'maintenance' | 'suspended'> {
  const seen = await db.prepare(STANDING).bind(person.discordId, now).first<{ id: string | null; clear: number }>();
  if (seen === null) throw new Error('the standing was not read');
  const found = seen.id;
  // 止めの欄は、1 と読めたときだけ、止められていない（ほかの値は、止められている、として扱う）。
  const arrival = arrivalOf(mode, { exists: found !== null, keyed: at.keyed, halted: at.halted, suspended: seen.clear !== 1 });
  if (arrival === 'key-needed' || arrival === 'maintenance' || arrival === 'suspended') return arrival;
  if (found !== null && arrival !== 'create') {
    if (arrival === 're-apply') await db.prepare(REAPPLY).bind(person.name, now, found, person.discordId).run();
    return { accountId: found };
  }
  return { accountId: await createAccount(db, mode, person, at.keyed, now) };
}
