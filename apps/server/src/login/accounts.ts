// アカウントを引く・作る（DK-0071）。Discord で本人を確かめた人が、戻ってきたときに、呼ぶ。
//
// - アカウントを作る所は、`createAccount` の1つだけ（アカウントを作る前の確かめは、ここに足す）。
// - 関所があるあいだ（`approval`・`token`）は、入口の鍵を出した人にしか、アカウントを作らない（鍵を出していない、
//   初めての人では、アカウントも、申請も、ログインも、作らない。SEC-DEC-0018 の1）。前からアカウントのある人は、鍵が無くても、ログインできる
//   （鍵を取り替えても、入れる。DK-0070）。
// - 入室の欄（`accounts.admitted_at`）を、ここで付けるのは、`token` の形で、鍵を出して、アカウントを作るときだけ。
//   前からあるアカウントの欄は、鍵を出しても、ここでは、付けない（許可を取り消した人が、鍵で戻れない）。
// - `approval` の形では、アカウントと一緒に、申請を1つ作る（`applications`。GTM-DEC-0006）。申請があることが、
//   その人が、鍵を出して入ってきた印になる。Discord のユーザー名を置くのは、申請の行だけ（アカウントの行には、置かない）。
// - 申請の行が無く、入室の欄も無い人（管理者が、申請を断った・許可を取り消した。DK-0073）は、関所があるあいだに、もう1度、
//   鍵を出してログインすると、申請が、入り直る（`re-apply`）。入室の欄は、ここでは、付かない。
// - サイトを止めているあいだ（止める切り替えの `site`。DK-0065）は、アカウントも、申請も、作らない。
import type { EntranceMode } from '@eliterundb/api-contract';
import type { SharedDb } from '../shared/db.ts';
import type { DiscordPerson } from './discord.ts';

/**
 * 戻ってきた人を、どうするか。`sign-in`：ログインを作る。`re-apply`：ログインを作る（申請も、入室の欄も、無ければ、申請を入れる）。
 * `create`：アカウントを作って、ログインを作る。ほかは、作らない訳。
 */
export type Arrival = 'sign-in' | 're-apply' | 'create' | 'key-needed' | 'maintenance';

/**
 * 戻ってきた人を、どうするかを決める。`exists`：その Discord の番号のアカウントが、あるか。`keyed`：入口の鍵を出したか。
 * `halted`：サイトを止めているか。
 *
 * | アカウント | サイトを止めている | 関所の形 | 鍵 | すること |
 * | --- | --- | --- | --- | --- |
 * | ある | 止めていない | `approval`・`token` | 出した | `re-apply` |
 * | ある | ほかの組み合わせ | | | `sign-in` |
 * | 無い | 止めている | どれでも | どちらでも | `maintenance` |
 * | 無い | 止めていない | `approval`・`token` | 出した | `create` |
 * | 無い | 止めていない | `approval`・`token` | 出していない | `key-needed` |
 * | 無い | 止めていない | `open` | どちらでも | `create` |
 */
export function arrivalOf(mode: EntranceMode, at: { readonly exists: boolean; readonly keyed: boolean; readonly halted: boolean }): Arrival {
  if (at.exists) return mode !== 'open' && at.keyed && !at.halted ? 're-apply' : 'sign-in';
  if (at.halted) return 'maintenance';
  return mode === 'open' || at.keyed ? 'create' : 'key-needed';
}

const FIND = `SELECT id FROM accounts WHERE discord_id = ?`;
// 同じ人の戻りが、2つ、同時に来ても、アカウントは、1つ（あとから来たほうは、何も入れない）。
const CREATE = `INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, ?, ?, ?) ON CONFLICT (discord_id) DO NOTHING`;
// 申請は、この呼び出しが、アカウントを作れたときだけ、入る（番号が、この呼び出しのもの）。
const APPLY = `INSERT INTO applications (account_id, discord_name, applied_at) SELECT id, ?, ? FROM accounts WHERE id = ?`;
// 申請を、入れ直す。入るのは、入室の欄が無く、申請も無いときだけ（前の申請があれば、そのまま。時刻も、ユーザー名も、変えない）。
const REAPPLY = `INSERT INTO applications (account_id, discord_name, applied_at) SELECT id, ?, ? FROM accounts WHERE id = ? AND admitted_at IS NULL ON CONFLICT (account_id) DO NOTHING`;

/** その Discord の番号の、アカウントの番号。無ければ、null。 */
export async function accountOf(db: SharedDb, discordId: string): Promise<string | null> {
  return (await db.prepare(FIND).bind(discordId).first<{ id: string }>())?.id ?? null;
}

/**
 * アカウントを作る。返すのは、その Discord の番号の、アカウントの番号（同時に来た、もう片方が、先に作っていれば、そちらの番号）。
 * - 番号は、でたらめな値（UUID）。Discord の番号から、作らない。
 * - 関所があるあいだに、鍵を出していなければ、投げる（呼ぶ側が、`arrivalOf` で、先に見る）。
 * - 入室の欄を付けるのは、`token` の形だけ。`approval` の形では、同じ取引で、申請を作る。
 */
export async function createAccount(db: SharedDb, mode: EntranceMode, person: DiscordPerson, keyed: boolean, now: number): Promise<string> {
  if (mode !== 'open' && !keyed) throw new Error('the gate key was not presented');
  const id = crypto.randomUUID();
  const statements = [db.prepare(CREATE).bind(id, person.discordId, now, mode === 'token' ? now : null)];
  if (mode === 'approval') statements.push(db.prepare(APPLY).bind(person.name, now, id));
  await db.batch(statements);
  const made = await accountOf(db, person.discordId);
  if (made === null) throw new Error('the account was not created');
  return made;
}

/**
 * 戻ってきた人の、アカウントの番号（無ければ、作る）。作らないときは、その訳（`key-needed`・`maintenance`）。
 */
export async function arrive(
  db: SharedDb,
  mode: EntranceMode,
  person: DiscordPerson,
  at: { readonly keyed: boolean; readonly halted: boolean },
  now: number,
): Promise<{ readonly accountId: string } | 'key-needed' | 'maintenance'> {
  const found = await accountOf(db, person.discordId);
  const arrival = arrivalOf(mode, { exists: found !== null, keyed: at.keyed, halted: at.halted });
  if (arrival === 'key-needed' || arrival === 'maintenance') return arrival;
  if (found !== null && arrival !== 'create') {
    if (arrival === 're-apply') await db.prepare(REAPPLY).bind(person.name, now, found).run();
    return { accountId: found };
  }
  return { accountId: await createAccount(db, mode, person, at.keyed, now) };
}
