// speedrun.com の走者（src-place.ts が作る、アカウントの無い走者）を、管理者が、本人のアカウントに結び付ける・外す・一覧を見る（DK-0166。
// UI-DEC-0106・AUTH-DEC-0002）。道は、api.ts。
//
// - 結び付けると、その走者が載せた記録（records の `placed_as`）の出した人（席 0）が、その人の走者になる。名前は、その人の今の名前で出て、直す・狭める・
//   取り下げるのも、本人の記録と同じ。外すと、もとの走者に戻る。どの記録の席 0 も、いつも、いまの結び付きのとおり（rules.ts の `reseating`）。
// - 1つの走者は、1つのアカウントにだけ。1つのアカウントには、いくつでも結び付く。
// - 相手は、アカウントの番号か、Discord の番号。アカウントが無ければ、控えにある番号に、席を作る。走者の名前は、まだ無いときだけ、渡された名前で決める。
//   どちらも、結び付くときにだけ、同じ取引で行う（place.ts と同じ条件：止められていない・退会の予約をしていない・番号が外れていない）。
// - 結び付けるときに、本人が、同じ記録を、もう出していれば、読んで載せたほうを隠す（moderate.ts の `hideRecord` と同じ姿。本人の記録には、触らない）。
// - 外すときに、取り下げてあった記録（まだ消し始めていないもの）は、戻して、隠す（published.ts の戻すと、moderate.ts の隠すと、同じ姿）。その記録を
//   直す申請は、消す。結び付けたときに作った走者が、ほかに何にも使われていなければ、それも消す。
// - 時刻（`linked_at`）は、見た行の時刻より、必ず大きくして（結び付けるときは、その走者の記録を掲載した・見せた時刻より前にもしない）、行が見たときのままの
//   ときだけ、書く。切ったものの記録（recovery/cuts.ts）には、書いたあとに入れる（書けなければ、時刻で動く処理が、行から足す）。
// - 前の時点に戻って、結び付きだけが無くなった走者（切ったものの記録の最後が、結び付けたこと）は、`linkedBefore` に前の先が出る。もう1度結び付けるか、
//   まちがいだったなら、その先から外す。どちらもしないと、もう1度戻したときに、その人が退会を選んでいれば、また結び付く（recovery/records.ts）。
//   その人が、もういなければ（`leftBefore`）、外すまで（長くて、結び付けてから 42 日）、その走者の走りは、載せられない（src-place.ts）。
import { newShortId, type RecordSource, type RunnerId, type RunnerName } from '@eliterundb/domain';
import { LIST_MAX, logRecordSql, logRunnerSql, rowsOf } from '../admin/log.ts';
import { detached, notSuspended, numberIn, reserving, seatOnly } from '../login/accounts.ts';
import type { Admin } from '../login/admin.ts';
import { type Cut, type CutBindings, listCuts, noteCuts } from '../recovery/cuts.ts';
import type { SharedDb } from '../shared/db.ts';
import { sourceJson, sourceOf } from './content.ts';
import { type Runner, runnerOf, type RunnerRow } from './names.ts';
import { named, ownRun, reseating, sinceShown } from './rules.ts';

const GONE = { refused: 'gone' } as const;

/** 結び付ける走者の番号と、相手と、その人の走者の名前（まだ無いときに使う。渡さないときは、null）。 */
export type Linking = { readonly id: string; readonly to: { readonly accountId: string } | { readonly discordId: string }; readonly name: RunnerName | null };
/**
 * 結び付いた姿。`runner`：結び付けた走者。`owner`：その人の走者（名前は、今の名前）。`seat`：本人は、まだログインしていない（席だけ）。`records`：その走者が
 * 載せた記録の数。`hidden`：そのうち、本人が、同じ記録を、もう出しているので、隠れているもの。`waiting`：同じ記録の、本人の新しい申請（断ったものも）。
 */
export type Linked = { readonly linked: { readonly runner: Runner; readonly accountId: string; readonly seat: boolean; readonly owner: Runner; readonly records: number; readonly hidden: readonly string[]; readonly waiting: readonly string[] } };
/**
 * 結び付けなかった訳（`not-invited`・`suspended`・`withdrawing`・`no-name`・`changed` は、place.ts の `Unplaced` と同じ）。
 * - `gone`：その走者が、いない（アカウントのある人の走者も）。`linked`：ほかのアカウントに、もう結び付いている。
 * - `no-account`：その番号のアカウントが、無い。`detached`：Discord の番号が、外れている。`erasing`：退会で、消し始めている。
 */
export type Unlinkable = { readonly refused: 'gone' | 'no-account' | 'not-invited' | 'detached' | 'suspended' | 'withdrawing' | 'erasing' | 'no-name' | 'changed' } | { readonly refused: 'linked'; readonly accountId: string };

// 結び付けてよい：まだ結び付いていない、見たときのままの走者（`p`）と、相手のアカウント（`a`）。
type Places = Readonly<Record<'id' | 'account' | 'discord' | 'now' | 'seen', string>>;
const free = (id: string, seen: string): string => `p.id = ${id} AND p.linked_to IS NULL AND p.linked_at IS ${seen}`;
const linkable = ({ id, account, discord, now, seen }: Places, join = ''): string =>
  `FROM runners AS p JOIN accounts AS a ON (a.id = ${account} OR a.discord_id = ${discord}) ${join} WHERE ${free(id, seen)} AND NOT ${detached('a')} AND ${notSuspended('a.discord_id', now)} AND NOT EXISTS (SELECT 1 FROM withdrawals AS w WHERE w.account_id = a.id)`;
const OWNER = `JOIN runners AS n ON n.account_id = a.id`;
// 本人が、同じ記録を、もう出している（`r` は、読んで載せた記録）。
const own = (account: string, kind: 'record' | 'request'): string => `FROM (${ownRun({ account, core: 'r.core', link: 'r.link', board: 'r.board', video: 'r.video' })}) AS e WHERE e.kind = '${kind}'`;
const TO_HIDE = `${OWNER} JOIN records AS r ON r.placed_as = p.id AND r.hidden_at IS NULL AND EXISTS (SELECT 1 ${own('a.id', 'record')})`;

// どの文も、`?1` は走者の番号、`?2`・`?3` は相手のアカウントの番号と Discord の番号（片方は、NULL）、`?4` は今の時刻、`?5` は見た `linked_at`。
const WRITTEN: Places = { id: '?1', account: '?2', discord: '?3', now: '?4', seen: '?5' };
const LOGGED: Places = { id: '?3', account: '?4', discord: '?5', now: '?1', seen: '?6' };
const RESERVABLE = `EXISTS (SELECT 1 FROM runners AS p WHERE ${free('?4', '?5')})`;
const NAME = `INSERT INTO runners (id, account_id, ja, romaji, made_at, added_on, added) SELECT ?6, a.id, ?7, ?8, ?4, NULL, 0 ${linkable(WRITTEN)} ON CONFLICT (account_id) DO NOTHING`;
const LINK_LOG = logRunnerSql('runner-link', 'a.id', linkable(LOGGED, OWNER));
const HIDE_LOG = logRecordSql('record-hide', 'a.id', linkable(LOGGED, TO_HIDE), 'r.id');
const HIDE = `UPDATE records SET hidden_at = MAX(?4, COALESCE(shown_at, 0) + 1) WHERE id IN (SELECT r.id ${linkable(WRITTEN, TO_HIDE)}) RETURNING id, hidden_at`;
const LINK = `UPDATE runners SET linked_to = b.id, linked_at = MAX(?6, ${sinceShown('FROM records AS r WHERE r.placed_as = ?1')}) FROM (SELECT a.id ${linkable(WRITTEN, OWNER)}) AS b WHERE runners.id = ?1`;
const RESEAT = reseating('?1');

const WHO = `SELECT p.id, p.ja, p.romaji, p.linked_to, p.linked_at FROM runners AS p WHERE p.id = ?1 AND p.account_id IS NULL`;
type WhoRow = RunnerRow & { readonly linked_to: string | null; readonly linked_at: number | null };
const AFTER = `SELECT a.id AS account_id, a.discord_id, ${seatOnly('a')} AS seat, n.id, n.ja, n.romaji, p.linked_at FROM runners AS p JOIN accounts AS a ON a.id = p.linked_to ${OWNER} WHERE p.id = ?1`;
type AfterRow = RunnerRow & { readonly account_id: string; readonly discord_id: string; readonly seat: number; readonly linked_at: number };
const THEIRS = `SELECT r.id, r.hidden_at IS NOT NULL AND EXISTS (SELECT 1 ${own('p.linked_to', 'record')}) AS hidden, (SELECT e.id ${own('p.linked_to', 'request')} LIMIT 1) AS waiting FROM records AS r JOIN runners AS p ON p.id = r.placed_as WHERE r.placed_as = ?1 ORDER BY r.published_at DESC, r.id`;
const WHY = `SELECT a.id, a.discord_id, EXISTS (SELECT 1 FROM invitations AS i WHERE i.discord_id = ?2) AS invited, ${notSuspended('COALESCE(a.discord_id, ?2)', '?3')} AS clear, w.account_id IS NOT NULL AS withdrawing, w.erasing_at IS NOT NULL AS erasing, ${named('a.id')} AS named, ${detached('a')} AS detached FROM (SELECT 1) LEFT JOIN accounts AS a ON (a.id = ?1 OR a.discord_id = ?2) LEFT JOIN withdrawals AS w ON w.account_id = a.id`;

/** 結び付ける。もう、その相手に結び付いていれば、何も変えずに、同じ答え。結び付けられなければ、何も変えずに、訳を返す。 */
export async function linkRunner(env: CutBindings | undefined, db: SharedDb, by: Admin, { id, to, name }: Linking, now: number): Promise<Linked | Unlinkable> {
  const before = await db.prepare(WHO).bind(id).first<WhoRow>();
  if (before === null) return GONE;
  const [account, discord] = 'accountId' in to ? [to.accountId, null] : [null, to.discordId];
  const seen = before.linked_at;
  const [target, logged] = [[id, account, discord, now, seen], [now, by.account, id, account, discord, seen]] as const;
  const results = await db.batch([
    ...(discord === null || name === null ? [] : [reserving(db, discord, now, { sql: RESERVABLE, values: [id, seen] })]),
    ...(name === null ? [] : [db.prepare(NAME).bind(...target, newShortId<RunnerId>(), name.ja, name.romaji)]),
    db.prepare(LINK_LOG).bind(...logged),
    db.prepare(HIDE_LOG).bind(...logged),
    db.prepare(HIDE).bind(...target),
    db.prepare(LINK).bind(...target, Math.max(now, (seen ?? 0) + 1)),
    db.prepare(RESEAT).bind(id),
    db.prepare(AFTER).bind(id),
    db.prepare(THEIRS).bind(id),
  ]);
  const [hides, , , afters, theirs] = results.slice(-5);
  const [after] = rowsOf<AfterRow>(afters);
  if (after === undefined) return whyNot(db, to, name, now);
  if (after.account_id !== account && after.discord_id !== discord) return { refused: 'linked', accountId: after.account_id };
  await noteCuts(env, [
    { kind: 'runner-link', id, at: after.linked_at, until: null, other: after.account_id },
    ...rowsOf<{ id: string; hidden_at: number }>(hides).map((row) => ({ kind: 'record-hide' as const, id: row.id, at: row.hidden_at, until: null })),
  ]);
  const records = rowsOf<{ id: string; hidden: number; waiting: string | null }>(theirs);
  return {
    linked: {
      runner: runnerOf(before),
      accountId: after.account_id,
      seat: after.seat === 1,
      owner: runnerOf(after),
      records: records.length,
      hidden: records.flatMap((row) => (row.hidden === 1 ? [row.id] : [])),
      waiting: [...new Set(records.flatMap((row) => row.waiting ?? []))],
    },
  };
}

/** 結び付かなかった訳を、調べる。どれにも当たらなければ、見たあとに変わった、とする。 */
async function whyNot(db: SharedDb, to: Linking['to'], name: RunnerName | null, now: number): Promise<Unlinkable> {
  const [account, discord] = 'accountId' in to ? [to.accountId, null] : [null, to.discordId];
  const why = await db.prepare(WHY).bind(account, discord, now).first<{ id: string | null; invited: number; clear: number; withdrawing: number; erasing: number; named: number; detached: number | null }>();
  if (why === null) throw new Error('the standing was not read');
  if (why.id === null && discord === null) return { refused: 'no-account' };
  if (why.id === null && why.invited === 0) return { refused: 'not-invited' };
  if (why.detached === 1) return { refused: 'detached' };
  if (why.clear !== 1) return { refused: 'suspended' };
  if (why.withdrawing === 1) return { refused: why.erasing === 1 ? 'erasing' : 'withdrawing' };
  return { refused: why.named === 0 && name === null ? 'no-name' : 'changed' };
}

/**
 * 外した姿。`records`：もとの走者に戻った記録の数。`returned`：取り下げてあったので、戻して、隠したもの。`altered`：結び付いていたあいだに、中身か、出す範囲が
 * 変わったもの（変わったまま）。`requests`：消した、直す申請の数。`withdrawing`：その人は、退会の予約をしている（見えなかった記録が、また見える）。
 */
export type Parted = { readonly parted: { readonly runner: Runner; readonly records: number; readonly returned: readonly string[]; readonly altered: readonly string[]; readonly requests: number; readonly withdrawing: boolean } };
/** 外さなかった訳。`gone`：その走者が、いない。`not-linked`：結び付いていない（もう外してある。前に結び付けてあった先も、そのアカウントでない）。`changed`：ほかのアカウントに結び付いている・見たあとに変わった。`erasing`：その人は、退会で、消し始めている。 */
export type Unparted = { readonly refused: 'gone' | 'not-linked' | 'changed' | 'erasing' };

// どの文も、外す前は `partable`、外したあとは `PARTED` のときだけ、書く。`linked_at` は、結び付けるか外すたびに、必ず大きくなるので、見たときのままなら、
// 結び付いた先も、見たときのまま。
const partable = (id: string, account: string, seen: string): string =>
  `EXISTS (SELECT 1 FROM runners AS p WHERE p.id = ${id} AND p.linked_at IS ${seen}) AND NOT EXISTS (SELECT 1 FROM withdrawals AS w WHERE w.account_id = ${account} AND w.erasing_at IS NOT NULL)`;
const PARTABLE = partable('?1', '?2', '?3');
const PARTED = `EXISTS (SELECT 1 FROM runners AS p WHERE p.id = ?1 AND p.linked_to IS NULL AND p.linked_at = ?3)`;
const ALTERED = `SELECT r.id FROM records AS r WHERE r.placed_as = ?1 AND r.revision > 1 AND (r.changed_at >= ?4 OR r.narrowed_at >= ?4) AND ${PARTABLE} ORDER BY r.published_at DESC, r.id`;
const PART_LOG = logRunnerSql('runner-part', '?4', `WHERE ${partable('?3', '?4', '?5')}`);
const HIDE_RETURNED_LOG = logRecordSql('record-hide', 'NULL', `FROM records AS r WHERE r.placed_as = ?3 AND r.dropped_at IS NOT NULL AND r.erasing_at IS NULL AND r.hidden_at IS NULL AND ${partable('?3', '?4', '?5')}`, 'r.id');
const RETURN = `UPDATE records SET returned_at = MAX(?4, dropped_at + 1), dropped_at = NULL, due_at = NULL, hidden_at = COALESCE(hidden_at, MAX(?4, COALESCE(shown_at, 0) + 1)) WHERE placed_as = ?1 AND dropped_at IS NOT NULL AND erasing_at IS NULL AND ${PARTABLE} RETURNING id, returned_at, hidden_at`;
const FORGET_REQUESTS = `DELETE FROM record_requests WHERE fixes IN (SELECT r.id FROM records AS r WHERE r.placed_as = ?1) AND ${PARTABLE} RETURNING id`;
const PART = `UPDATE runners SET linked_to = NULL, linked_at = ?4 WHERE id = ?1 AND ${PARTABLE} RETURNING id`;
// 結び付けたときに作った走者で、本人も管理者も、ほかに使っていない（名前を変えていない・記録も申請もルートも、ほかに結び付いた走者も無い）。`?3` は、外した時刻。
const FORGET_OWNER = `DELETE FROM runners AS n WHERE n.account_id = ?2 AND n.renamed_at IS NULL AND n.named_on IS NULL AND n.sent_on IS NULL AND n.added_on IS NULL AND ${PARTED} AND EXISTS (SELECT 1 FROM admin_log AS g WHERE g.account_id = ?2 AND g.subject IS NOT NULL AND g.action = 'runner-link' AND g.at = n.made_at) AND NOT EXISTS (SELECT 1 FROM record_runners AS t WHERE t.runner_id = n.id) AND NOT EXISTS (SELECT 1 FROM record_requests AS q WHERE q.account_id = ?2) AND NOT EXISTS (SELECT 1 FROM runners AS o WHERE o.linked_to = ?2) AND NOT EXISTS (SELECT 1 FROM public_route_ids AS i WHERE i.runner_id = n.id)`;
const LEFT = `SELECT p.id, p.ja, p.romaji, p.linked_to, p.linked_at, (SELECT COUNT(*) FROM records AS r WHERE r.placed_as = p.id) AS records, EXISTS (SELECT 1 FROM withdrawals AS w WHERE w.account_id = ?2) AS withdrawing FROM runners AS p WHERE p.id = ?1 AND p.account_id IS NULL`;

/**
 * 外す（`accountId` は、画面で見た、結び付いている先。結び付きが、前の時点に戻って無くなった走者なら、前の先〔`linkedBefore`〕）。外せなければ、何も変えずに、
 * 訳を返す。
 */
export async function partRunner(env: CutBindings | undefined, db: SharedDb, by: Admin, { id, accountId }: { readonly id: string; readonly accountId: string }, now: number): Promise<Parted | Unparted> {
  const before = await db.prepare(WHO).bind(id).first<WhoRow>();
  if (before === null) return GONE;
  const lost = before.linked_to === null ? lostLink(await listCuts(env), id, before.linked_at) : undefined;
  if (before.linked_to === null && lost?.other !== accountId) return { refused: 'not-linked' };
  if (before.linked_to !== null && before.linked_to !== accountId) return { refused: 'changed' };
  const seen = before.linked_at;
  // 結び付けた時刻。
  const since = lost?.at ?? seen ?? 0;
  const at = Math.max(now, since + 1);
  const [altered, , , returns, forgotten, done, , , lefts] = await db.batch([
    db.prepare(ALTERED).bind(id, accountId, seen, since),
    db.prepare(PART_LOG).bind(now, by.account, id, accountId, seen),
    db.prepare(HIDE_RETURNED_LOG).bind(now, by.account, id, accountId, seen),
    db.prepare(RETURN).bind(id, accountId, seen, now),
    db.prepare(FORGET_REQUESTS).bind(id, accountId, seen),
    db.prepare(PART).bind(id, accountId, seen, at),
    db.prepare(RESEAT).bind(id),
    db.prepare(FORGET_OWNER).bind(id, accountId, at),
    db.prepare(LEFT).bind(id, accountId),
  ]);
  const [left] = rowsOf<WhoRow & { records: number; withdrawing: number }>(lefts);
  if (left === undefined) return GONE;
  if (rowsOf(done).length === 0) return { refused: left.linked_to === before.linked_to && left.linked_at === seen ? 'erasing' : left.linked_to === null ? 'not-linked' : 'changed' };
  const returned = rowsOf<{ id: string; returned_at: number; hidden_at: number }>(returns);
  await noteCuts(env, [
    { kind: 'runner-part', id, at, until: null },
    ...returned.flatMap((row) => [
      { kind: 'record-return' as const, id: row.id, at: row.returned_at, until: null },
      { kind: 'record-hide' as const, id: row.id, at: row.hidden_at, until: null },
    ]),
  ]);
  return {
    parted: {
      runner: runnerOf(left),
      records: left.records,
      returned: returned.map((row) => row.id),
      altered: rowsOf<{ id: string }>(altered).map((row) => row.id),
      requests: rowsOf(forgotten).length,
      withdrawing: left.withdrawing === 1,
    },
  };
}

/** 切ったものの記録では、最後にしたのが、結び付けることだった走者の、その記録（`linkedAt` は、その行の `linked_at`）。結び付いていない走者にだけ使う：前の時点に戻って、結び付きが無くなった走者。 */
const lostLink = (cuts: readonly Cut[], id: string, linkedAt: number | null): Cut | undefined => cuts.find((cut) => cut.kind === 'runner-link' && cut.id === id && cut.at >= (linkedAt ?? 0));
/** その、結び付けた先のアカウント。 */
export const linkedBefore = (cuts: readonly Cut[], id: string, linkedAt: number | null): string | null => lostLink(cuts, id, linkedAt)?.other ?? null;

const HERE = `SELECT a.id FROM accounts AS a WHERE a.id IN (SELECT value FROM json_each(?1))`;
/**
 * 渡したアカウントのうち、もういない人：退会したか、席を消された（消えていく途中の人も）。退会を選んだまま、前の時点に戻って、アカウントごと無くなった人も
 * （選んだことは、切ったものの記録に残っている）。ただ無くなっただけの人は、入れない。
 */
export async function leftBefore(db: SharedDb, cuts: readonly Cut[], accounts: readonly string[]): Promise<ReadonlySet<string>> {
  const last = new Map(cuts.flatMap(({ kind, id }) => (kind === 'erase' || kind === 'withdraw' ? [[id, kind] as const] : [])));
  const chose = accounts.filter((id) => last.get(id) === 'withdraw');
  const here = new Set(chose.length === 0 ? [] : rowsOf<{ id: string }>(await db.prepare(HERE).bind(JSON.stringify(chose)).all()).map((row) => row.id));
  return new Set(accounts.filter((id) => last.has(id) && !here.has(id)));
}

/**
 * speedrun.com の走者、1人。`records`：載せた記録の数。`latest`：そのうち、最後に載せた記録の、もとの走り（だれかを、もとの場所で見られる。記録が無ければ、null）。
 * `linked`：結び付いた先（いなければ、null）。`withdrawing`：退会の予約をしている（消し始めたものも）。`seat`：本人は、まだログインしていない。
 * `linkedBefore`：いまは結び付いていないが、前に結び付けてあった先のアカウント（前の時点に戻したあと。無ければ、null）。`erased`：その人は、もういない（`leftBefore`）。
 */
export type SrcRunner = {
  readonly runner: Runner;
  readonly records: number;
  readonly latest: RecordSource | null;
  readonly linked: { readonly accountId: string; readonly discordId: string | null; readonly owner: Runner; readonly seat: boolean; readonly withdrawing: boolean; readonly at: number } | null;
  readonly linkedBefore: { readonly accountId: string; readonly erased: boolean } | null;
};
/** `next`：続きがあれば、最後に並んだ番号。`cutsRead`：切ったものの記録を読めた（読めなければ、`linkedBefore` は、どれも null）。 */
export type SrcRunners = { readonly runners: readonly SrcRunner[]; readonly next: string | null; readonly cutsRead: boolean };

const LIST = `SELECT p.id, p.ja, p.romaji, p.linked_at, (SELECT COUNT(*) FROM records AS r WHERE r.placed_as = p.id) AS records, (SELECT ${sourceJson('r')} FROM records AS r WHERE r.placed_as = p.id ORDER BY r.published_at DESC, r.id LIMIT 1) AS latest, a.id AS account_id, a.discord_id, ${seatOnly('a')} AS seat, EXISTS (SELECT 1 FROM withdrawals AS w WHERE w.account_id = a.id) AS withdrawing, n.id AS owner_id, n.ja AS owner_ja, n.romaji AS owner_romaji FROM runners AS p LEFT JOIN accounts AS a ON a.id = p.linked_to LEFT JOIN runners AS n ON n.account_id = a.id WHERE p.account_id IS NULL AND (?1 IS NULL OR p.linked_to = ?1) AND p.id > ?2 ORDER BY p.id LIMIT ${LIST_MAX + 1}`;
type ListRow = RunnerRow & { readonly linked_at: number | null; readonly records: number; readonly latest: string | null; readonly account_id: string | null; readonly discord_id: string; readonly seat: number; readonly withdrawing: number; readonly owner_id: string; readonly owner_ja: string; readonly owner_romaji: string };

/** speedrun.com の走者の一覧（番号の順に、`LIST_MAX` 人まで。`accountId` を渡せば、そのアカウントに結び付いた分だけ）。続きは、答えの `next` を `after` に渡して読む。 */
export async function listSrcRunners(env: CutBindings | undefined, db: SharedDb, _by: Admin, { accountId, after }: { readonly accountId: string | null; readonly after: string | null }): Promise<SrcRunners> {
  const found = rowsOf<ListRow>(await db.prepare(LIST).bind(accountId, after ?? '').all());
  const rows = found.slice(0, LIST_MAX);
  const cuts = await listCuts(env).catch(() => null);
  const before = new Map(rows.flatMap((row) => {
    const accountId = row.account_id === null ? linkedBefore(cuts ?? [], row.id, row.linked_at) : null;
    return accountId === null ? [] : [[row.id, accountId] as const];
  }));
  const left = await leftBefore(db, cuts ?? [], [...before.values()]);
  const lastOf = (row: ListRow): SrcRunner['linkedBefore'] => {
    const accountId = before.get(row.id);
    return accountId === undefined ? null : { accountId, erased: left.has(accountId) };
  };
  return {
    runners: rows.map((row) => ({
      runner: runnerOf(row),
      records: row.records,
      latest: sourceOf(row.latest),
      linked: row.account_id === null ? null : { accountId: row.account_id, discordId: numberIn(row.discord_id), owner: runnerOf({ id: row.owner_id, ja: row.owner_ja, romaji: row.owner_romaji }), seat: row.seat === 1, withdrawing: row.withdrawing === 1, at: row.linked_at ?? 0 },
      linkedBefore: lastOf(row),
    })),
    next: found.length > LIST_MAX ? (rows.at(-1)?.id ?? null) : null,
    cutsRead: cuts !== null,
  };
}
