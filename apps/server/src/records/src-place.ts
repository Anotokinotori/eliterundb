// speedrun.com の走りを、管理者が見て、選んだものを載せる（DK-0163。DATA-DEC-0020・REC-DEC-0002）。道は、api.ts。読みに行くのは src-read.ts、
// ここの形に直すのは src-rules.ts。
//
// - 見る（`lookAtNext`）：まだ見ていない走りを、確かめられた古い順に、1回分だけ読んで返す。何も書かない。
// - 載せる（`takeNext`）：選んだ走りの番号だけを受けて、もう1度読む。見たときと同じ（`stamp`）なら、選んだ走りを載せ、見た所まで進めるのを、
//   1つの取引で行う。選ばなかった走りは、見送ったことになる（もう、並ばない）。
// - 番号を指して見る・載せる（`lookAtRun`・`placeRun`）：前に見送った・載せられなかった走りを、1つずつ。
// - 走りごとに、ここにあるもの（`Standing`）を調べる。まとめて載せるのは、記録も、同じ動画の記録・申請も、切ったものの記録も無い走りだけ。
//   切ったものの記録が読めなければ、投げる（何も載せない）。
// - 載せた記録は、掲載した記録と同じもので、出どころ（`source`）と、載せたときの走者（`placed_as`）が付く。走者は、アカウントの無い、もとの場所の人ごとに
//   1人（行は、無いときだけ作る）。出した人（席 0）は、その走者か、結び付いていれば（src-link.ts。DK-0166）、その先の人の走者で、入れる文の中で決める。
//   載せたあとの操作は、moderate.ts と runners.ts のもの。
import { logItemSql, logRecordSql, rowsOf } from '../admin/log.ts';
import type { Get } from '../catalog/watch.ts';
import type { Admin } from '../login/admin.ts';
import { type CutBindings, type CutKind, listCuts } from '../recovery/cuts.ts';
import type { SharedDb, SharedStatement } from '../shared/db.ts';
import { CONTENT_COLUMNS, contentValues } from './content.ts';
import { type Runner, runnerOf, type RunnerRow } from './names.ts';
import { ownRun, SEATED, seatedOf, type Twin } from './rules.ts';
import { leftBefore, linkedBefore } from './src-link.ts';
import { readNext, readRunBy, type SrcFailure, type SrcPlace, type SrcReading } from './src-read.ts';
import { isReadable, type Readable, type SrcRun } from './src-rules.ts';

/**
 * その走りについて、ここにあるもの。
 * - `held`：その走りの記録（か、同じ番号の申請）が、もうある。
 * - `twin`：同じ動画の、ほかの記録か申請。
 * - `cuts`：その記録か走者の、切ったものの記録の種類（前に載せて、隠した・消した、など。走者を結び付けた・外したことは、入れない）。
 * - `runner`：もういる走者（名前は、ここでの今の名前）。まだいなければ、null（載せると、もとの場所の名前で作る）。
 * - `linked`：その走者を、結び付けた先のアカウントと、その人の走者（載せると、その人の記録になる）。`own`：その人が出した、同じ記録か申請。
 * - `linkedBefore`：いまは結び付いていないが、前に結び付けてあった先（前の時点に戻したあと）。`withdrawing`：その人は、退会の予約をしている。`erased`：もういない
 *   （src-link.ts の `leftBefore`）。
 */
export type Standing = {
  readonly held: boolean;
  readonly twin: Twin | null;
  readonly cuts: readonly CutKind[];
  readonly runner: Runner | null;
  readonly linked: { readonly accountId: string; readonly owner: Runner } | null;
  readonly own: Twin | null;
  readonly linkedBefore: { readonly accountId: string; readonly withdrawing: boolean; readonly erased: boolean } | null;
};
/** 候補、1つ。載せられない形の走りは、`standing` が null。 */
export type Candidate = SrcRun & { readonly standing: Standing | null };
/** 載せなかった訳：載せられない形・もうある・同じ動画のものがある・切ったものの記録がある（前に結び付けてあった人が、もういないときも）・その人が、退会の予約をしている・書くまでのあいだに変わった。 */
export type LeftFor = 'unfit' | 'held' | 'twin' | 'cut' | 'withdrawing' | 'changed';

/** 文に渡す、1つの走りの値の並び（番号は、下の `COLUMNS` の順）。`known`：見たとき、その走者が、もういた。 */
const COLUMNS = ['id', 'runner', 'name', 'source', 'known', ...CONTENT_COLUMNS.split(', ')];
const col = (name: string): string => `j.value ->> ${COLUMNS.indexOf(name)}`;
const rowOf = ({ record, runner, name, source, content }: Readable, known: boolean): readonly unknown[] => [record, runner, name, JSON.stringify(source), known ? 1 : 0, ...contentValues(content)];

const HELD = `(EXISTS (SELECT 1 FROM records AS t WHERE t.id = ${col('id')}) OR EXISTS (SELECT 1 FROM record_requests AS t WHERE t.id = ${col('id')}))`;
const sameVideo = (table: string): string => `COALESCE((SELECT t.id FROM ${table} AS t WHERE t.video = ${col('video')} LIMIT 1), (SELECT t.id FROM ${table} AS t WHERE ${col('link')} IS NOT NULL AND t.link = ${col('link')} LIMIT 1))`;
const [TWIN_RECORD, TWIN_REQUEST] = [sameVideo('records'), sameVideo('record_requests')];
// 結び付いた先の人（走者 `p` の）が出した、同じ記録か申請。
const OWN = ownRun({ account: 'p.linked_to', core: `(${col('core')})`, link: col('link'), board: col('board'), video: col('video') });
const STANDING = `SELECT ${HELD} AS held, ${TWIN_RECORD} AS twin_record, ${TWIN_REQUEST} AS twin_request, p.id, p.ja, p.romaji, p.linked_to, p.linked_at, o.id AS owner_id, o.ja AS owner_ja, o.romaji AS owner_romaji, (SELECT json_object('kind', e.kind, 'id', e.id) FROM (${OWN}) AS e LIMIT 1) AS own FROM json_each(?1) AS j LEFT JOIN ${seatedOf(col('runner'))} ORDER BY j.key`;
type StandingRow = { readonly held: number; readonly twin_record: string | null; readonly twin_request: string | null; readonly id: string | null; readonly ja: string; readonly romaji: string; readonly linked_to: string | null; readonly linked_at: number | null; readonly owner_id: string; readonly owner_ja: string; readonly owner_romaji: string; readonly own: string | null };
const WITHDRAWING = `SELECT w.account_id AS id FROM withdrawals AS w WHERE w.account_id IN (SELECT value FROM json_each(?1))`;
const LINKS: readonly CutKind[] = ['runner-link', 'runner-part'];

/** 走りごとに、ここにあるものを調べる。切ったものの記録が読めなければ、投げる。 */
async function candidatesOf(env: CutBindings | undefined, db: SharedDb, runs: readonly SrcRun[]): Promise<readonly Candidate[]> {
  const readable = runs.flatMap(({ read }) => (isReadable(read) ? [read] : []));
  if (readable.length === 0) return runs.map((run) => ({ ...run, standing: null }));
  const found = rowsOf<StandingRow>(await db.prepare(STANDING).bind(JSON.stringify(readable.map((read) => rowOf(read, false)))).all());
  // 切ったものの記録は、あとに読む：消す操作は、記録に付けてから、行を消す。先に読むと、あいだに消えた記録が、どちらにも見えない。
  const cuts = await listCuts(env);
  const before = new Map(
    readable.flatMap(({ runner }, i) => {
      const row = found[i];
      const other = row == null || row.linked_to !== null ? null : linkedBefore(cuts, runner, row.linked_at);
      return other === null ? [] : [[runner, other] as const];
    }),
  );
  const withdrawing = new Set(before.size === 0 ? [] : rowsOf<{ id: string }>(await db.prepare(WITHDRAWING).bind(JSON.stringify([...before.values()])).all()).map((row) => row.id));
  const left = await leftBefore(db, cuts, [...before.values()]);
  const standings = new Map(
    readable.map((read, i): [Readable, Standing] => {
      const row = found[i];
      if (row === undefined) throw new Error('the standing was not read');
      const last = before.get(read.runner);
      const twin: Twin | null = row.twin_record !== null ? { kind: 'record', id: row.twin_record } : row.twin_request !== null ? { kind: 'request', id: row.twin_request } : null;
      return [
        read,
        {
          held: row.held !== 0,
          twin: row.held !== 0 ? null : twin,
          cuts: cuts.filter((cut) => (cut.id === read.record || cut.id === read.runner) && !LINKS.includes(cut.kind)).map((cut) => cut.kind).sort(),
          runner: row.id === null ? null : runnerOf(row as RunnerRow),
          linked: row.linked_to === null ? null : { accountId: row.linked_to, owner: runnerOf({ id: row.owner_id, ja: row.owner_ja, romaji: row.owner_romaji }) },
          own: row.held !== 0 || row.own === null ? null : (JSON.parse(row.own) as Twin),
          linkedBefore: last === undefined ? null : { accountId: last, withdrawing: withdrawing.has(last), erased: left.has(last) },
        },
      ];
    }),
  );
  return runs.map((run) => ({ ...run, standing: isReadable(run.read) ? (standings.get(run.read) ?? null) : null }));
}

async function stampOf(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(digest, 0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

const PLACE = `SELECT seen_until, position FROM src_state`;
async function placeNow(db: SharedDb): Promise<SrcPlace> {
  const row = await db.prepare(PLACE).first<{ seen_until: number; position: number }>();
  return row === null ? { seenUntil: 0, position: 0 } : { seenUntil: row.seen_until, position: row.position };
}

/** 続きを読む。`stamp` は、読んだ走りの印（ここにあるものは、入らない）。 */
async function readOn(get: Get, from: SrcPlace, now: number): Promise<{ readonly failure: SrcFailure } | (SrcReading & { readonly stamp: string })> {
  const reading = await readNext(get, from, now);
  return typeof reading === 'string' ? { failure: reading } : { ...reading, stamp: await stampOf(reading.runs) };
}

/** 見た答え。`seenUntil`：前に見終えた所（まだなら、null）。`more`：この後ろにも、もう読める走りがある。 */
export type Looked = { readonly stamp: string; readonly seenUntil: number | null; readonly runs: readonly Candidate[]; readonly more: boolean };

/** まだ見ていない走りを、1回分読む。読めなければ、`failure`（src-read.ts）。 */
export async function lookAtNext(env: CutBindings | undefined, db: SharedDb, _by: Admin, get: Get, now: number): Promise<Looked | { readonly failure: SrcFailure }> {
  const from = await placeNow(db);
  const reading = await readOn(get, from, now);
  if ('failure' in reading) return reading;
  return { stamp: reading.stamp, seenUntil: from.seenUntil === 0 ? null : from.seenUntil, runs: await candidatesOf(env, db, reading.runs), more: reading.more };
}

// 書く文。`?1` は、載せる走りの並び（JSON）、`?2` は、今の時刻。
// 見た場所が、読んだときのまま（`?3`・`?4`。番号を指して載せるときは、NULL で、見ない）。
const STILL = (seenUntil: string, position: string): string => `(${seenUntil} IS NULL OR (COALESCE((SELECT s.seen_until FROM src_state AS s), 0) = ${seenUntil} AND COALESCE((SELECT s.position FROM src_state AS s), 0) = ${position}))`;
// `?5` が 1 なら、同じ動画のものがあっても、載せる（結び付いた先の人が出した、同じ記録か申請があれば、載せない）。見たときにいた走者が、いなくなっていれば
// （結び付いた先の人が、退会で消えた、など）、載せない。
const OPEN = `${STILL('?3', '?4')} AND NOT ${HELD} AND (?5 = 1 OR COALESCE(${TWIN_RECORD}, ${TWIN_REQUEST}) IS NULL) AND (${col('known')} = 0 OR EXISTS (SELECT 1 FROM runners AS p WHERE p.id = ${col('runner')})) AND NOT EXISTS (SELECT 1 FROM runners AS p WHERE p.id = ${col('runner')} AND p.linked_to IS NOT NULL AND EXISTS (${OWN}))`;
const ADD_RUNNERS = `INSERT INTO runners (id, account_id, ja, romaji, made_at, added_on, added) SELECT ${col('runner')}, NULL, ${col('name')}, ${col('name')}, ?2, NULL, 0 FROM json_each(?1) AS j WHERE ${OPEN} ON CONFLICT (id) DO NOTHING`;
// `?6` は、管理者が、これまでの切ったものの記録を見たうえで見せる時刻（まとめて載せるときは、NULL）。
const ADD_RECORDS = `INSERT INTO records (id, source, placed_as, ${CONTENT_COLUMNS}, revision, published_at, changed_at, shown_at) SELECT ${col('id')}, ${col('source')}, ${col('runner')}, ${CONTENT_COLUMNS.split(', ').map(col).join(', ')}, 1, ?2, ?2, ?6 FROM json_each(?1) AS j WHERE ${OPEN} RETURNING id`;
// いま入れた記録（まだ、だれにもつながっていない）と、その走者（`p`）。
const NEW = (rows: string, now: string): string => `FROM json_each(${rows}) AS j JOIN records AS r ON r.id = ${col('id')} JOIN ${seatedOf('r.placed_as')} WHERE r.published_at = ${now} AND NOT EXISTS (SELECT 1 FROM record_runners AS s WHERE s.record_id = r.id)`;
const LOG = logRecordSql('src-place', 'p.linked_to', NEW('?3', '?1'), 'r.id');
const TIE = `INSERT INTO record_runners (record_id, seat, runner_id) SELECT r.id, 0, ${SEATED} ${NEW('?1', '?2')}`;

/** 載せる文（入った記録の番号は、2つめの答え）。`from` が null なら、番号を指して載せる。 */
function adding(db: SharedDb, by: Admin, runs: readonly { readonly read: Readable; readonly known: boolean }[], from: SrcPlace | null, now: number): readonly SharedStatement[] {
  const rows = JSON.stringify(runs.map(({ read, known }) => rowOf(read, known)));
  const open = [rows, now, from?.seenUntil ?? null, from?.position ?? null, from === null ? 1 : 0] as const;
  return [db.prepare(ADD_RUNNERS).bind(...open), db.prepare(ADD_RECORDS).bind(...open, from === null ? now : null), db.prepare(LOG).bind(now, by.account, rows), db.prepare(TIE).bind(rows, now)];
}

const SEEN_LOG = logItemSql('src-seen', `WHERE ${STILL('?4', '?5')}`);
const SEEN = `INSERT INTO src_state (one, seen_until, position) SELECT 1, ?1, ?2 WHERE ${STILL('?3', '?4')} ON CONFLICT (one) DO UPDATE SET seen_until = excluded.seen_until, position = excluded.position RETURNING one`;

/** 載せた走り。`id` は、もとの場所の番号。`record` は、記録の番号。 */
export type SrcPlaced = { readonly id: string; readonly record: string };
export type Taken = { readonly placed: readonly SrcPlaced[]; readonly left: readonly { readonly id: string; readonly why: LeftFor }[] };

/** 走りごとの、載せない訳。載せてよければ、null。`videos` は、先に選ばれた走りの、動画。 */
function leftFor({ read, standing }: Candidate, videos: Set<string>): LeftFor | null {
  if (!isReadable(read) || standing === null) return 'unfit';
  if (standing.held) return 'held';
  const { video } = read.content;
  const key = video.kind === 'youtube' ? video.id : video.url;
  if (standing.twin !== null || videos.has(key)) return 'twin';
  if (standing.cuts.length > 0 || standing.linkedBefore?.erased === true) return 'cut';
  if (standing.linkedBefore?.withdrawing === true) return 'withdrawing';
  videos.add(key);
  return null;
}

/**
 * 見た走り（`stamp`）のうち、選んだもの（`place`。もとの場所の番号）を載せて、見た所まで進める。もう1度読んで、見たときと違えば
 * （ほかの操作が先に進めたときも）、`changed` で、何も変えない。選んだうち、載せなかったものは、訳を付けて返す（番号を指して、あとから載せられる）。
 */
export async function takeNext(env: CutBindings | undefined, db: SharedDb, by: Admin, get: Get, { stamp, place }: { readonly stamp: string; readonly place: readonly string[] }, now: number): Promise<Taken | { readonly refused: 'changed' } | { readonly failure: SrcFailure }> {
  const from = await placeNow(db);
  const reading = await readOn(get, from, now);
  if ('failure' in reading) return reading;
  const { runs, next } = reading;
  if (reading.stamp !== stamp || !place.every((id) => runs.some((run) => run.id === id))) return { refused: 'changed' };
  if (runs.length === 0) return { placed: [], left: [] };
  const videos = new Set<string>();
  const chosen = (await candidatesOf(env, db, runs.filter((run) => place.includes(run.id)))).map((run) => ({ run, why: leftFor(run, videos) }));
  const going = chosen.flatMap(({ run: { id, read, standing }, why }) => (why === null && isReadable(read) ? [{ id, read, known: standing?.runner != null }] : []));
  const results = await db.batch([
    ...(going.length === 0 ? [] : adding(db, by, going, from, now)),
    db.prepare(SEEN_LOG).bind(now, by.account, `src:${next.seenUntil}`, from.seenUntil, from.position),
    db.prepare(SEEN).bind(next.seenUntil, next.position, from.seenUntil, from.position),
  ]);
  if (rowsOf(results.at(-1)).length === 0) return { refused: 'changed' };
  const added = new Set(going.length === 0 ? [] : rowsOf<{ id: string }>(results[1]).map((row) => row.id));
  return {
    placed: going.flatMap(({ id, read }) => (added.has(read.record) ? [{ id, record: read.record }] : [])),
    left: chosen.flatMap(({ run: { id, read }, why }) => (why !== null ? [{ id, why }] : isReadable(read) && added.has(read.record) ? [] : [{ id, why: 'changed' as const }])),
  };
}

/** 番号を指して見た答え。`stamp` には、ここにあるものも入る。 */
export type LookedAtRun = { readonly stamp: string; readonly run: Candidate };

/** 番号を指して、1つの走りを見る。`gone`：無い・確かめられていない・このゲームの走りでない。 */
export async function lookAtRun(env: CutBindings | undefined, db: SharedDb, _by: Admin, get: Get, id: string): Promise<LookedAtRun | { readonly refused: 'gone' } | { readonly failure: SrcFailure }> {
  const read = await readRunBy(get, id);
  if (read === 'gone') return { refused: 'gone' };
  if (typeof read === 'string') return { failure: read };
  const [run] = await candidatesOf(env, db, [read]);
  if (run === undefined) throw new Error('the run was not read');
  return { stamp: await stampOf(run), run };
}

/** 消したことが、切ったものの記録に残っている（次に前の時点に戻したとき、また消える）。 */
const ERASED: readonly CutKind[] = ['record-erase', 'runner-erase'];

/**
 * 番号を指して、1つの走りを載せる。見た所は、進めない。見たあとに変わっていれば（ここにあるものも）、`changed`。同じ動画のもの・切ったものの
 * 記録があっても、載せる（見たうえで、決めている）。載せないのは：消したことが残っているあいだ（`erased`。前に結び付けてあった人が、もういないときも）・
 * 結び付いた先の人が、同じ記録か申請を、もう出している（`twice`）・前に結び付けてあった人が、退会の予約をしている（`withdrawing`）。
 */
export async function placeRun(env: CutBindings | undefined, db: SharedDb, by: Admin, get: Get, { id, stamp }: { readonly id: string; readonly stamp: string }, now: number): Promise<{ readonly placed: SrcPlaced } | { readonly refused: 'gone' | 'changed' | 'unfit' | 'held' | 'erased' | 'withdrawing' } | { readonly refused: 'twice'; readonly other: Twin } | { readonly failure: SrcFailure }> {
  const looked = await lookAtRun(env, db, by, get, id);
  if (!('run' in looked)) return looked;
  const { read, standing } = looked.run;
  if (looked.stamp !== stamp) return { refused: 'changed' };
  if (!isReadable(read) || standing === null) return { refused: 'unfit' };
  if (standing.held) return { refused: 'held' };
  if (standing.cuts.some((kind) => ERASED.includes(kind)) || standing.linkedBefore?.erased === true) return { refused: 'erased' };
  if (standing.linkedBefore?.withdrawing === true) return { refused: 'withdrawing' };
  if (standing.own !== null) return { refused: 'twice', other: standing.own };
  const [, added] = await db.batch([...adding(db, by, [{ read, known: standing.runner !== null }], null, now)]);
  return rowsOf(added).length === 0 ? { refused: 'changed' } : { placed: { id, record: read.record } };
}
