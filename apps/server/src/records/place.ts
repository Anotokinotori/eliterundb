// 管理者が、ほかの人の記録を、代わりに置く（DK-0154。AUTH-DEC-0002）。置くための、アカウントの行（席。DK-0153）も、ここで扱う。道は、api.ts。
//
// - 置く相手は、Discord の番号で選ぶ：アカウントがあるか、声をかけた人の控えにある番号。アカウントが無ければ、同じ取引で、席を作る
//   （login/accounts.ts の `reserving`）。走者の名前は、まだ無いときだけ、渡された名前で決める（あれば、そのまま）。
// - 席・名前・記録・操作の履歴の行は、1つの取引で入れる。どれも、同じ条件（`OPEN`）を見る：止められていない・退会の予約をしていない。
//   入れられなければ、何も変えずに、訳を調べて返す。
// - 置いた記録は、掲載した記録と、同じもの（出した人は、席 0 の、その走者）。隠す・直す・消す・取り下げるのも、ほかの記録と、同じ道。
// - 送り直し：同じ人の、同じ決まり・同じ動画の記録か申請があれば、置かずに、それを返す（`twice`）。
// - 席を消すのは、記録も、待っている申請も、結び付いた走者も無い、席だけの行だけ。行は、消し始めた印の付いた退会の予約（account/withdrawal.ts）を付けて、時刻で動く処理に
//   渡す。Discord の番号は、すぐに外す（控えは残り、同じ番号に、また席を作れる。本人が来ても、消える行には、入らない）。
import { newShortId, type RecordContent, type RecordId, type RunnerId, type RunnerName } from '@eliterundb/domain';
import { LIST_MAX, listOf, logRecordSql, logSql, rowsOf } from '../admin/log.ts';
import { leftNumber, notSuspended, numberIn, reserving, seatOnly } from '../login/accounts.ts';
import type { Admin } from '../login/admin.ts';
import { type CutBindings, noteCut } from '../recovery/cuts.ts';
import type { SharedDb } from '../shared/db.ts';
import { CONTENT_COLUMNS, CONTENT_VALUES, contentValues } from './content.ts';
import { type Runner, runnerOf, type RunnerRow } from './names.ts';
import { unfitFor } from './requests.ts';
import { named, ownerOf, type Refused, sameRun, type Twin } from './rules.ts';

/** 置く相手（Discord の番号）と、走者の名前（まだ無いときに使う。渡さないときは、null）と、中身（ルートは、付けない）。 */
export type Placing = { readonly discordId: string; readonly name: RunnerName | null; readonly content: RecordContent };
/** 置いた記録の番号と、出した人（名前は、今の名前）。`seat`：本人は、まだログインしていない（席だけ）。 */
export type Placed = { readonly placed: { readonly id: string; readonly accountId: string; readonly runner: Runner; readonly seat: boolean } };
/**
 * 置かなかった訳。
 * - `not-invited`：その番号のアカウントも、声をかけた人の控えも、無い。
 * - `suspended`：利用を止められている。`withdrawing`：退会の予約をしている（消し始めたものも）。
 * - `no-name`：走者の名前が、まだ無くて、渡されてもいない。
 * - ほかは、rules.ts の `Refused` と同じ（`category` は、合わないと分かるときだけ。分からなければ、置く）。
 */
export type Unplaced = { readonly refused: 'not-invited' | 'suspended' | 'withdrawing' } | Refused;

// アカウントの行 `a` が、記録を置ける。
const OPEN = (now: string): string => `NOT EXISTS (SELECT 1 FROM withdrawals AS w WHERE w.account_id = a.id) AND ${notSuspended('a.discord_id', now)}`;
const NAME = `INSERT INTO runners (id, account_id, ja, romaji, made_at, added_on, added) SELECT ?1, a.id, ?3, ?4, ?5, NULL, 0 FROM accounts AS a WHERE a.discord_id = ?2 AND ${OPEN('?5')} ON CONFLICT (account_id) DO NOTHING`;
// ?1〜?8 は中身、?9 は記録の番号、?10 は今の時刻、?11 は Discord の番号。
const SAME = sameRun({ account: 'a.id', core: '?1', link: '?4', board: '?5', video: '?7' });
const PLACE = `INSERT INTO records (id, ${CONTENT_COLUMNS}, revision, published_at, changed_at) SELECT ?9, ${CONTENT_VALUES}, 1, ?10, ?10 FROM accounts AS a WHERE a.discord_id = ?11 AND ${named('a.id')} AND ${OPEN('?10')} AND NOT EXISTS (${SAME})`;
// ここから後ろは、上の文が、記録を入れたときだけ。
const TIE = `INSERT INTO record_runners (record_id, seat, runner_id) SELECT r.id, 0, n.id FROM records AS r JOIN accounts AS a ON a.discord_id = ?2 JOIN runners AS n ON n.account_id = a.id WHERE r.id = ?1`;
const LOG = logRecordSql('record-place', ownerOf('r.id'), `FROM records AS r WHERE r.id = ?3`);
const DONE = `SELECT a.id AS account_id, ${seatOnly('a')} AS seat, n.id, n.ja, n.romaji FROM record_runners AS s JOIN runners AS n ON n.id = s.runner_id JOIN accounts AS a ON a.id = n.account_id WHERE s.record_id = ?1 AND s.seat = 0`;

const WHY = `SELECT (SELECT a.id FROM accounts AS a WHERE a.discord_id = ?1) AS id, EXISTS (SELECT 1 FROM invitations AS i WHERE i.discord_id = ?1) AS invited, ${notSuspended('?1', '?2')} AS clear, EXISTS (SELECT 1 FROM accounts AS a JOIN withdrawals AS w ON w.account_id = a.id WHERE a.discord_id = ?1) AS withdrawing, EXISTS (SELECT 1 FROM accounts AS a WHERE a.discord_id = ?1 AND ${named('a.id')}) AS named`;
const TWIN = `SELECT o.kind, o.id FROM accounts AS a JOIN (${sameRun({ account: '(SELECT b.id FROM accounts AS b WHERE b.discord_id = ?5)', core: '?1', link: '?2', board: '?3', video: '?4' })}) AS o WHERE a.discord_id = ?5 LIMIT 1`;

/** 記録を、代わりに置く。中身は、形の確かめ（`recordContentSchema`）を通して、ルートを付けないで渡す。 */
export async function placeRecord(db: SharedDb, by: Admin, { discordId, name, content }: Placing, now: number): Promise<Placed | Unplaced> {
  // 区分に合うかが決められない中身も、受ける。
  const unfit = await unfitFor(db, content, now, content);
  if (unfit !== null) return unfit;
  const id = newShortId<RecordId>();
  const values = contentValues(content);
  const results = await db.batch([
    ...(name === null ? [] : [reserving(db, discordId, now), db.prepare(NAME).bind(newShortId<RunnerId>(), discordId, name.ja, name.romaji, now)]),
    db.prepare(PLACE).bind(...values, id, now, discordId),
    db.prepare(TIE).bind(id, discordId),
    db.prepare(LOG).bind(now, by.account, id),
    db.prepare(DONE).bind(id),
  ]);
  const [row] = rowsOf<RunnerRow & { account_id: string; seat: number }>(results.at(-1));
  if (row !== undefined) return { placed: { id, accountId: row.account_id, runner: runnerOf(row), seat: row.seat === 1 } };
  const [core, , , link, board, , video] = values;
  const [whys, others] = await db.batch([db.prepare(WHY).bind(discordId, now), db.prepare(TWIN).bind(core, link, board, video, discordId)]);
  const [why] = rowsOf<{ id: string | null; invited: number; clear: number; withdrawing: number; named: number }>(whys);
  const [other] = rowsOf<Twin>(others);
  if (why === undefined) throw new Error('the standing was not read');
  if (why.id === null && why.invited === 0) return { refused: 'not-invited' };
  if (why.clear !== 1) return { refused: 'suspended' };
  if (why.withdrawing !== 0) return { refused: 'withdrawing' };
  if (why.named === 0 && name === null) return { refused: 'no-name' };
  return other === undefined ? { refused: 'changed' } : { refused: 'twice', other: { kind: other.kind, id: other.id } };
}

/** 席、1つ。`records`：つながる記録の数（隠したもの・取り下げたものも）。`requests`：待っている申請の数（前の時点に戻したあとに、足し直されたもの）。 */
export type Seat = { readonly accountId: string; readonly discordId: string | null; readonly runner: Runner | null; readonly reservedAt: number; readonly records: number; readonly requests: number };

const RECORDS_OF = `FROM record_runners AS s JOIN runners AS n ON n.id = s.runner_id WHERE n.account_id = a.id`;
const REQUESTS_OF = `FROM record_requests AS q WHERE q.account_id = a.id AND q.declined_at IS NULL`;
const SEATS = `SELECT a.id AS account_id, a.discord_id, a.reserved_at, p.id, p.ja, p.romaji, (SELECT COUNT(*) ${RECORDS_OF}) AS records, (SELECT COUNT(*) ${REQUESTS_OF}) AS requests FROM accounts AS a LEFT JOIN runners AS p ON p.account_id = a.id WHERE ${seatOnly('a')} ORDER BY a.reserved_at DESC, a.id LIMIT ${LIST_MAX}`;
const SEATS_TOTAL = `SELECT COUNT(*) AS total FROM accounts AS a WHERE ${seatOnly('a')}`;

/** 席の一覧（新しく作った順に、`LIST_MAX` 件まで。`total` は、全部の数）。本人がログインした席と、消し始めた席は、出ない。 */
export async function listSeats(db: SharedDb, _by: Admin): Promise<{ readonly seats: readonly Seat[]; readonly total: number }> {
  const { rows, total } = await listOf<{ account_id: string; discord_id: string; reserved_at: number; id: string | null; ja: string; romaji: string; records: number; requests: number }>(db, SEATS, SEATS_TOTAL);
  return {
    seats: rows.map(({ id, ja, romaji, ...row }) => ({ accountId: row.account_id, discordId: numberIn(row.discord_id), runner: id === null ? null : runnerOf({ id, ja, romaji }), reservedAt: row.reserved_at, records: row.records, requests: row.requests })),
    total,
  };
}

// 消せる席：席だけで、つながる記録も、待っている申請も、結び付いた走者（src-link.ts）も無い。
const EMPTY = `${seatOnly('a')} AND NOT EXISTS (SELECT 1 ${RECORDS_OF}) AND NOT EXISTS (SELECT 1 ${REQUESTS_OF}) AND NOT EXISTS (SELECT 1 FROM runners AS l WHERE l.linked_to = a.id)`;
const ERASE_LOG = logSql('seat-erase', `a.id, NULL, NULL FROM accounts AS a WHERE a.id = ?3 AND ${EMPTY}`);
const LEAVE = `UPDATE accounts AS a SET discord_id = ${leftNumber('a.id')} WHERE a.id = ?1 AND ${EMPTY}`;
const MARK = `INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) SELECT a.id, ?2, ?2, ?2 FROM accounts AS a WHERE a.id = ?1 AND ${EMPTY} RETURNING account_id`;
const STILL = `SELECT 1 AS seat FROM accounts AS a WHERE a.id = ?1 AND ${seatOnly('a')}`;

/** 席を消す（戻せない。行が消えるのは、時刻で動く処理の、次の回）。`in-use`：記録か、申請か、結び付いた走者がある。`gone`：席だけの行でない・もう消し始めた。 */
export async function eraseSeat(env: CutBindings | undefined, db: SharedDb, by: Admin, accountId: string, now: number): Promise<{ readonly erased: true } | { readonly refused: 'gone' | 'in-use' }> {
  const [, , marked, still] = await db.batch([db.prepare(ERASE_LOG).bind(now, by.account, accountId), db.prepare(LEAVE).bind(accountId), db.prepare(MARK).bind(accountId, now), db.prepare(STILL).bind(accountId)]);
  if (rowsOf(marked).length === 0) return { refused: rowsOf(still).length === 0 ? 'gone' : 'in-use' };
  // 書けなくても、時刻で動く処理が、行を消す前に、もう1度入れる（書けるまで、消さない）。
  await noteCut(env, { kind: 'erase', id: accountId, at: now, until: null });
  return { erased: true };
}
