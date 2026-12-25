import { DAY_MS, type EpochMs, joinContent, PUBLISH_ITEMS, RECORD_PARTS, type RecordContent, recordContentSchema, type RecordPart, type RecordListPage, type RecordSource, recordSummary, runDateOf, type RunnerName, splitContent, withoutParts } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import { isDeepStrictEqual } from 'node:util';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { cancelWithdrawal, requestWithdrawal, WITHDRAW_WAIT_MS } from '../account/withdrawal.ts';
import { grant, invite, refuse, revoke } from '../admin/admission.ts';
import { lift } from '../admin/measures.ts';
import { attachNumber, detachNumber, listDetached } from '../admin/numbers.ts';
import { cancelWithdrawalOf } from '../admin/withdrawals.ts';
import { QUIET_WATCH } from '../catalog/fake-source.ts';
import { arrive, isDetached } from '../login/accounts.ts';
import type { Insider } from '../login/admit.ts';
import { readSession, startSession } from '../login/session.ts';
import { contentOf, type ContentRow } from '../records/content.ts';
import { setDailyLimit } from '../records/daily.ts';
import { approve, BY, contentLike, EPOCH, everything, forgetRecords, freshKey, NOW, personOf, racing, routeLike } from '../records/fake-records.ts';
import { amendRequest, declineRequest, eraseRecord, fixRecord, hideRecord, showRecord } from '../records/moderate.ts';
import { nameRunner } from '../records/names.ts';
import { eraseSeat, listSeats, placeRecord } from '../records/place.ts';
import { addParts, DROP_WAIT_MS, dropRecord, narrowRecord, returnRecord } from '../records/published.ts';
import { cancelRequest, DECLINED_KEEP_MS, resend, type SentContent, sendFix, sendRecord } from '../records/requests.ts';
import { fakeSrc, type FakeRun, LOW, LOW_VALUES, runLike } from '../records/fake-src.ts';
import { hideRecordsOf, listHiddenRunners, listRecordsOf, RECORD_STATES, renameRunner } from '../records/runners.ts';
import { publicBody, shownRecord, shownRoute, shownRunner } from '../records/shown.ts';
import { shownList } from '../records/shown-list.ts';
import { type Candidate, lookAtNext, lookAtRun, placeRun, takeNext } from '../records/src-place.ts';
import { SRC_SETTLE_MS } from '../records/src-read.ts';
import { isReadable, type Readable } from '../records/src-rules.ts';
import { DAILY_HOUR, runScheduled, type ScheduledBindings } from '../scheduled.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { BACKUPS_BY_HAND, listBackups } from './backups.ts';
import { forgetBackups } from './fake-backups.ts';
import { CUT_KEEP_MS, listCuts } from './cuts.ts';
import { forgetCuts, restore, snapshot, type Snapshot } from './fake-cuts.ts';
import { type Applied, reapplyCuts } from './reapply.ts';
import { prepareRollback, restoreBackup, takeNow } from './restore.ts';

// 公開する記録の操作を、でたらめに並べる（種を決めて、回す。DK-0134）。はじめからいる3人と、あとから来る人（下）が、名前を決める・申請する・出し直す・取り消す・直す申請を出す・
// 足す・狭める・取り下げる・戻す（同じ瞬間に、続けて押すことも）・退会の予約を置く・取り消す。管理者が、承認する・断る・申請と記録の中身を直す・
// 隠す・見せる（続けて押すことも）・消す・1人の記録をまとめて隠す・走者の名前を直す・1日1投稿を切り替える・
// 記録を代わりに置く（まだアカウントの無い Discord の番号にも。DK-0154）・席を消す・来た人の申請を断る・入室の許可を取り消す。その番号の人が、
// はじめてログインする（関所の形と、鍵を出すかは、でたらめ）。管理者が、アカウントの Discord の番号を外す・付ける・前の番号の止めを外す（DK-0155）。
// speedrun.com に、走りが増える・消える・人の名前が変わる。管理者が、続きを見て、選んだ走りを載せる・番号を指して載せる（DK-0163）。載せた記録と走者には、
// 管理者の操作（直す・隠す・見せる・消す・まとめて隠す・名前を直す）が、ほかの記録と同じに、当たる。
// 時刻で動く処理が動き、共有のデータを、前の時点に戻す（支度をして巻き戻す・手で取った写しから戻す・古い写ししか無い・写しが無い）。
//
// 操作のたびに、別に持った模型（だれの・どの記録が・どの中身で、見えてよいか）と、だれにでも返す読み方の答えの全部を、比べる：
// ① 見えてよいものだけが見える。見えるはずのものは、見える（中身・名前・ルートも、同じ）。
// ② 申請は、模型の、待っている申請と同じ。取り消したもの・出し直す前のもの・断ったものは、承認できない。番号と `revision` が同じ申請は、いつも、
//    同じ中身。
// ③ 終わりに、2日のあいだ動かすと、退会した人・消した記録の中身は、共有のデータの、どの表にも無い（公開したルートの見出しは、本人が退会するまで、残る）。
// ④ 一覧（1ページ2件で、続きの値をたどる）に並ぶのは、1件ずつ読んで見えるものと、同じ記録・同じ中身。今までに出たどの `ETag` も、同じ答えにだけ付く。
//    覚えは、1とおりのあいだ、持ち続ける（覚えた古い答えが出れば、①か④で落ちる）。
// ⑤ 管理者が見る、走者1人の記録の一覧は、模型と同じ（分け・数・名前が、直す前のものに戻っているか）。管理者が直す前の名前は、そのあとに管理者が
//    見せた（承認した）記録のほかには、出ない。
// ⑥ 席の一覧は、模型と同じ（人・記録の数・待っている申請の数）。どの番号の人も、鍵を出さずに来て入れるのは、本人が、前にログインしたことのある番号だけ。
// ⑦ 番号の外れたアカウントの一覧は、模型と同じ。外した番号の人は、付け直すまで、どこへ戻しても、そのアカウントに入れない。外れているあいだ、その人の
//    待っている申請は、承認できない。
// ⑧ speedrun.com の走りは、まだ見ていないものだけが、確かめられた順に、漏れなく並ぶ（前の時点に戻したら、戻した先から）。まとめて載るのは、記録も・同じ
//    動画のものも・切ったものの記録も無い走りだけ。戻して無くなった記録のうち、隠れていたもの・消したものには、切ったものの記録がある。
// ⑨ 載せた記録には、いつも、もとの走りの出どころが付く。ほかの記録には、付かない。
// 古い写しから足し直したときだけは、①②を「模型の中にあるものだけ」で見て、足し直されたとおりに、模型を合わせる。

const RUNS = 16;
const STEPS = 50;
const PEOPLE = 3;
const SEATS = 2;

const db: SharedDb = env.DB;
const HOUR = 60 * 60 * 1000;
const OPEN: ScheduledBindings = { DB: env.DB, USER: env.USER, CUTS: env.CUTS, BACKUPS: env.BACKUPS, ...QUIET_WATCH };
const HALTED = { ...OPEN, HALT: 'site' };

/** 人（アカウントの、一生）。同じ Discord の番号でも、アカウントが作り直されたら、別の人として、並びの後ろに足す。 */
type Person = {
  readonly account: string;
  /** Discord の番号。外れていれば、null。 */
  readonly discord: string | null;
  /** 番号を外した回数（前の時点に戻しても、減らない）。 */
  readonly detaches: number;
  /** 管理者が作って、本人は、まだログインしていない。 */
  readonly seat: boolean;
  /** 本人が、ログインしたことがある（前の時点に戻しても、変わらない）。 */
  readonly came: boolean;
  /** 本人が、退会の予約を置いたことがある（取り消しても、前の時点に戻しても、変わらない）。 */
  readonly left: boolean;
  /** 管理者が、入室の許可を取り消したことがある（前の時点に戻しても、変わらない）。 */
  readonly revoked: boolean;
  readonly name: string | null;
  readonly runner: string | null;
  readonly leaves: number | null;
  readonly gone: boolean;
  /** 管理者が、名前を直した回数と、その最後の時刻。 */
  readonly renames: number;
  readonly renamedAt: number;
  /** 直した名前が、行に入っていない（前の時点に戻った）。 */
  readonly behind: boolean;
  /** 1日1投稿を効かせているあいだに、新しい記録を申請した日。 */
  readonly sentOn: string | null;
  /** speedrun.com の人（アカウントは、無い）。 */
  readonly outside: boolean;
};
type Kept = {
  readonly owner: number;
  readonly sent: SentContent;
  /** 取り下げたなら、消す時刻。 */
  readonly due: number | null;
  readonly hidden: boolean;
  /** 狭めた回数・今までに直した回数（承認した直し・管理者の直し。直す前の中身のまま、見せたときも）。 */
  readonly narrows: number;
  readonly fixes: number;
  /** 直したあとの中身が、行に入っていない（前の時点に戻った・承認が効かなかった）。 */
  readonly behind: boolean;
  /** 掲載したか、見せたときの、その人の `renames`（管理者は、そこまでの名前を、見ている）。 */
  readonly vetted: number;
  /** speedrun.com から載せた記録の、出どころ。 */
  readonly source?: RecordSource;
};
type Waiting = { readonly owner: number; readonly sent: SentContent; readonly fixes: boolean };
type Declined = Waiting & { readonly at: number };
/** 見えてよいものの、全部。`records` は、掲載した記録（消したものは、無い）。`waiting` は、待っている申請。`declined` は、断った申請。`stopped` は、利用を止めている番号。`seen` は、speedrun.com の走りを、どこまで見たか。 */
type Model = { limit: boolean; seen: number; readonly people: Person[]; readonly records: Map<string, Kept>; readonly waiting: Map<string, Waiting>; readonly declined: Map<string, Declined>; readonly stopped: Set<string> };
const copied = ({ limit, seen, people, records, waiting, declined, stopped }: Model): Model => ({ limit, seen, people: [...people], records: new Map(records), waiting: new Map(waiting), declined: new Map(declined), stopped: new Set(stopped) });

const nobody = (account: string, discord: string, seat: boolean): Person => ({ account, discord, detaches: 0, seat, came: !seat, left: false, revoked: false, name: null, runner: null, leaves: null, gone: false, renames: 0, renamedAt: 0, behind: false, sentOn: null, outside: false });
/** 本人が来たことが、切ったものの記録から分かる（戻す前の写しが無くても、席に戻らない）。 */
const traced = ({ left, revoked, detaches }: Person): boolean => left || revoked || detaches > 0;
/** 2つめの取引（見たあとの、書く取引）の前に、`work` が入る、共有のデータ。 */
function beforeWriting(db: SharedDb, work: () => Promise<unknown>): SharedDb {
  let turns = 0;
  return { prepare: (sql) => db.prepare(sql), batch: async (statements) => ((turns += 1) === 2 && (await work()), db.batch(statements)) };
}

/** 種から、同じ並びの、でたらめな数を作る。 */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const without = ({ content, route }: SentContent, parts: readonly RecordPart[]): SentContent => ({ content: joinContent(withoutParts(splitContent(content), parts)), route: parts.includes('route') ? null : route });
const nameOf = (word: string): RunnerName => ({ ja: word, romaji: word }) as RunnerName;
const summaryIn = (content: RecordContent) => recordSummary(splitContent(content));

beforeAll(async () => {
  await migrate(db);
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function run(seed: number): Promise<Record<string, number>> {
  const random = randomFrom(seed);
  const below = (n: number) => Math.floor(random() * n);
  const pick = <T>(list: readonly T[]): T | undefined => list[below(list.length)];
  await forgetRecords(db);
  for (const table of ['admin_log', 'pulse', 'suspensions', 'invitations']) await db.prepare(`DELETE FROM ${table}`).run();
  await forgetCuts();
  await forgetBackups();
  /** ログインした人（アカウントの番号ごと）。 */
  const insiders = new Map<string, Insider>();
  for (let i = 0; i < PEOPLE; i++) insiders.set(`acc-${seed}-${i}`, await personOf(db, `acc-${seed}-${i}`, `discord-${seed}-${i}`));
  /** 管理者が記録を置く、Discord の番号。本人が退会しても・別のアカウントから外しても、また使う。 */
  const numbers = Array.from({ length: SEATS }, (_, i) => `seat-${seed}-${i}`);

  let now = NOW;
  let serial = 0;
  let model: Model = { limit: false, seen: 0, people: [...insiders.keys()].map((id, i) => nobody(id, `discord-${seed}-${i}`, false)), records: new Map(), waiting: new Map(), declined: new Map(), stopped: new Set() };
  /** 外してから、付け直していない、アカウントと番号（前の時点に戻しても、変わらない）。 */
  const barred = new Map<string, Set<string>>();
  /** 今までに出てきた、番号の全部。 */
  const [records, requests, runners, versions] = [new Set<string>(), new Set<string>(), new Set<string>(), new Set<string>()];
  /** speedrun.com から載せた記録の、走者の番号。 */
  const runnerOfRecord = new Map<string, string>();
  /** 今までに使った、名前と中身の、見分ける言葉（持ち主と、記録の番号）。 */
  const words: { readonly word: string; readonly owner: number; readonly id: string | null }[] = [];
  /** 今までに出てきた申請の、番号と `revision` ごとの、中身。 */
  const looked = new Map<string, Map<number, SentContent>>();
  /** 一覧の答えを作る所と、今までに付いた `ETag` ごとの、一覧の全部。 */
  const [ask, tagged] = [shownList(2), new Map<string, RecordListPage['records']>()];
  let points: { readonly at: number; readonly rows: Snapshot; readonly model: Model; readonly copy: boolean }[] = [];
  /** 管理者が、直す前の名前。 */
  const replaced = new Set<string>();
  /** speedrun.com（作り物。前の時点に戻しても、戻らない）と、そこにいる人。 */
  const site = fakeSrc([]);
  const outsiders = Array.from({ length: PEOPLE }, (_, i) => ({ rel: 'user', id: `u${i}`, names: { international: `s${seed}o${i}z` } }));
  /** speedrun.com の人の、名前を直した回数・最後の時刻・そのときの名前（走者の番号ごと。前の時点に戻しても、変わらない）。 */
  const renamedOutside = new Map<string, { readonly renames: number; readonly renamedAt: number; readonly word: string }>();
  /** speedrun.com の人が、ここで使った名前（もとの場所の人ごと）。 */
  const namesOutside = new Map<string, Set<string>>();
  /** speedrun.com の人の番号 → 走者の番号（消えたあとに、また載せると、同じ走者の、別の人として足す）。 */
  const runnerOutside = new Map<number, string>();
  let [looks, sender] = [0, 0];
  const done: Record<string, number> = {};
  const trail: string[] = [];
  const count = (what: string) => void (done[what] = (done[what] ?? 0) + 1);

  const ownerOf = (account: string | null): number => model.people.findIndex((one) => one.account === account);
  const accountOf = (owner: number): Insider => {
    const insider = insiders.get(model.people[owner]?.account ?? '');
    if (insider === undefined) throw new Error(`not signed in: ${owner}`);
    return insider;
  };
  const anyone = (): number => below(model.people.length);
  const present = (owner: number): boolean => model.people[owner]?.gone === false;
  /** いて、退会の予約をしていない。 */
  const open = (owner: number): boolean => present(owner) && model.people[owner]?.leaves === null;
  /** 席 0 が、その走者の記録の人（アカウントが無ければ、走者の番号で見る）。 */
  const whose = (account: string | null, runner: string): number => (account === null ? model.people.findIndex((one) => one.outside && !one.gone && one.runner === runner) : ownerOf(account));
  /** 席だけの人。 */
  const seated = (owner: number): boolean => open(owner) && model.people[owner]?.seat === true;
  /** 番号が外れている。 */
  const off = (owner: number): boolean => present(owner) && model.people[owner]?.outside === false && model.people[owner]?.discord === null;
  /** 今の番号の利用が、止まっている。 */
  const halted = (owner: number): boolean => model.stopped.has(model.people[owner]?.discord ?? '');
  /** 本人が、操作できる。`own` は、退会の予約をしていても。`entered` は、操作できなくても（ログインしたことが、あるだけ）。 */
  const entered = (owner: number): boolean => present(owner) && model.people[owner]?.outside === false && !seated(owner);
  const own = (owner: number): boolean => entered(owner) && !off(owner) && !halted(owner);
  const active = (owner: number): boolean => open(owner) && own(owner);
  /** その人の申請を、承認できる。 */
  const reachable = (owner: number): boolean => open(owner) && model.people[owner]?.outside === false && !off(owner) && !halted(owner);
  /** そのうちの、入室の許可がある人。 */
  const admittedOnes = async (owners: readonly number[]): Promise<readonly number[]> => {
    const ids = new Set((await db.prepare(`SELECT id FROM accounts WHERE admitted_at IS NOT NULL`).all<{ id: string }>()).results.map(({ id }) => id));
    return owners.filter((owner) => ids.has(model.people[owner]?.account ?? ''));
  };
  const setPerson = (owner: number, change: Partial<Person>) => void (model.people[owner] = { ...(model.people[owner] as Person), ...change });
  const setRecord = (id: string, change: Partial<Kept>) => void model.records.set(id, { ...(model.records.get(id) as Kept), ...change });
  const leave = async (owner: number) => {
    await requestWithdrawal(OPEN, db, accountOf(owner), now);
    setPerson(owner, { leaves: now + WITHDRAW_WAIT_MS, left: true });
  };
  const seenBy = ({ owner, due, hidden }: Kept): boolean => open(owner) && due === null && !hidden;

  /** 新しい中身。どの部分があるかは、でたらめ。言葉・数・動画・ルートは、ほかの中身と、重ならない。 */
  const fresh = (owner: number, parts: readonly RecordPart[] = RECORD_PARTS.filter(() => random() < 0.6)): SentContent => {
    const n = (serial += 1);
    // 番号に使わない字（o）を入れる：でたらめな番号の中に、同じ並びが、たまたま出ない。
    const word = `w${seed}o${n}z`;
    words.push({ word, owner, id: null });
    const mine = [...model.records.values()].flatMap((one) => (one.owner === owner && one.sent.route !== null ? [one.sent.route] : []));
    const route = !parts.includes('route') ? null : ((random() < 0.3 ? pick(mine) : undefined) ?? routeLike({ route: seed * 1_000 + n, version: seed * 1_000 + n, name: word }));
    if (route !== null) versions.add(route.version.id);
    const full = contentLike({
      video: `v${String(n).padStart(10, '0')}`,
      timing: { kind: 'splits', totalMs: 600_000 + n * 1_000, splits: [{ at: 1_000 + n, by: 'load', loadMs: 500 }, { at: 90_000, by: 'load', loadMs: 700 }] },
      loadExcludedMs: 598_800 + n * 1_000,
      tsurumi: { cycle: word, layout: 'CBCCCBCCCB' },
      description: word,
      route,
    });
    return without(full, RECORD_PARTS.filter((part) => !parts.includes(part)));
  };
  /** 代わりに置く中身：ルートは無い。古い決まり・走った日なし・YouTube でない動画・編成なしが、混ざる。 */
  const broad = (owner: number): SentContent => {
    const { content } = fresh(owner, RECORD_PARTS.filter((part) => part !== 'route' && random() < 0.5));
    const n = serial;
    const [legacy, dateless, link, teamless] = [random() < 0.3, random() < 0.3, random() < 0.3, random() < 0.3];
    for (const [what, is] of Object.entries({ legacy, dateless, link, teamless })) if (is) count(`place ${what}`);
    return {
      content: recordContentSchema.parse({
        ...content,
        ...(legacy ? { rules: { kind: 'legacy', label: `old${n % 2}` } } : {}),
        ...(dateless ? { date: null, gameVersion: null } : {}),
        ...(link ? { video: { kind: 'link', url: `https://example.com/${seed}/${n}` } } : {}),
        ...(teamless ? { team: null } : {}),
      }),
      route: null,
    };
  };
  /** 管理者が直した中身：前に出ていた部分の、いくつかだけ。ルートは、そのままか、外す。 */
  const rewritten = (owner: number, { content, route }: SentContent): SentContent => {
    const shows = summaryIn(content).shows;
    const next = fresh(owner, RECORD_PARTS.filter((part) => part !== 'route' && shows[part] && random() < 0.8));
    const kept = route !== null && random() < 0.7 ? route : null;
    return { content: { ...next.content, route: kept === null ? null : content.route }, route: kept };
  };
  /** 言葉を、記録の番号に結ぶ。 */
  const bind = (sent: SentContent, id: string) => {
    for (const [i, one] of words.entries()) if (one.id === null && (sent.content.description === one.word || sent.content.tsurumi?.cycle === one.word || sent.route?.route.name === one.word)) words[i] = { ...one, id };
  };

  const answers = async () => {
    const seen = { records: new Map<string, unknown>(), runners: new Map<string, unknown>(), routes: new Map<string, unknown>() };
    const lines: RecordListPage['records'][number][] = [];
    await Promise.all([
      ...[...records].map(async (id) => {
        const one = await shownRecord(db, id);
        if (one === null) return;
        seen.records.set(id, { content: one.content, runners: one.runners, source: one.source });
        lines.push({ id, runners: one.runners, publishedAt: one.publishedAt, loadExcludedMs: one.content.loadExcludedMs, source: one.source, summary: summaryIn(one.content) });
      }),
      ...[...runners].map(async (id) => {
        const one = await shownRunner(db, id);
        if (one !== null) seen.runners.set(id, { name: one.name, records: Object.fromEntries(one.records.map((row) => [row.id, { ...row.summary, source: row.source }])) });
      }),
      ...[...versions].map(async (id) => {
        const one = await shownRoute(db, id);
        if (one !== null) seen.routes.set(id, { runner: one.runner.id, stops: one.version.stops });
      }),
    ]);
    return { ...seen, lines: lines.sort((a, b) => b.publishedAt - a.publishedAt || (a.id < b.id ? 1 : -1)) };
  };
  /** 一覧の全部。 */
  const listed = async (): Promise<RecordListPage['records']> => {
    const all: RecordListPage['records'][number][] = [];
    const tags = new Set<string | null>();
    let after: string | null = null;
    do {
      const reply = await ask(db, { after, commit: 'c', held: null });
      if (reply === null || !('show' in reply)) throw new Error(`the list was not answered: ${JSON.stringify(reply)}`);
      const page = JSON.parse(publicBody(reply.show)) as RecordListPage;
      all.push(...page.records);
      tags.add(reply.tag);
      after = page.next;
    } while (after !== null);
    const [tag = null] = tags;
    if (tags.size !== 1 || tag === null) throw new Error(`tags: ${[...tags].join(' ')}`);
    expect(tagged.get(tag) ?? all).toStrictEqual(all);
    tagged.set(tag, all);
    return all;
  };
  const expected = () => {
    const seen = { records: new Map<string, unknown>(), runners: new Map<string, { name: unknown; records: Record<string, unknown> }>(), routes: new Map<string, unknown>() };
    for (const [id, one] of model.records) {
      if (!seenBy(one)) continue;
      const person = model.people[one.owner] as Person;
      const name = nameOf(person.name ?? '');
      const runner = person.runner ?? '';
      seen.records.set(id, { content: one.sent.content, runners: [{ id: runner, name }], source: one.source ?? null });
      const page = seen.runners.get(runner) ?? { name, records: {} };
      seen.runners.set(runner, { ...page, records: { ...page.records, [id]: { ...summaryIn(one.sent.content), source: one.source ?? null } } });
      if (one.sent.route !== null) seen.routes.set(one.sent.route.version.id, { runner, stops: one.sent.route.version.stops });
    }
    return seen;
  };
  const sorted = <T>(map: ReadonlyMap<string, T>) => Object.fromEntries([...map].sort(([a], [b]) => (a < b ? -1 : 1)));
  type RequestRow = ContentRow & { id: string; fixes: string | null; account_id: string; route: string | null; revision: number; declined_at: number | null };
  const waitingRows = async () => (await db.prepare(`SELECT id, fixes, account_id, core, extras, description, link, route, revision, declined_at FROM record_requests`).all<RequestRow>()).results;
  const sentOf = (row: RequestRow): SentContent => ({ content: contentOf(row), route: row.route === null ? null : (JSON.parse(row.route) as SentContent['route']) });

  /** 管理者が見る、走者1人の一覧（1回に、1人の、1つの分け）を、比べる。 */
  const checkList = async () => {
    const listed = [...model.people.keys()].filter(present);
    const [owner = 0, state] = [listed[looks % listed.length], RECORD_STATES[Math.floor(looks / listed.length) % RECORD_STATES.length] ?? 'shown'];
    looks += 1;
    const person = model.people[owner];
    if (person === undefined || person.gone || person.runner === null) return;
    const answer = await listRecordsOf(env, db, BY, { id: person.runner, state, after: null });
    if ('refused' in answer) throw new Error(`the runner was not found: ${person.runner}`);
    const theirs = [...model.records].filter(([, one]) => one.owner === owner);
    const ids = { shown: theirs.filter(([, one]) => one.due === null && !one.hidden), hidden: theirs.filter(([, one]) => one.due === null && one.hidden), dropped: theirs.filter(([, one]) => one.due !== null) };
    expect(answer.totals).toStrictEqual({ shown: ids.shown.length, hidden: ids.hidden.length, dropped: ids.dropped.length });
    expect(answer.records.map(({ id }) => id).sort()).toStrictEqual(ids[state].map(([id]) => id).sort());
    expect(answer.runner.name).toStrictEqual(nameOf(person.name ?? ''));
    expect([answer.accountId, answer.seat]).toStrictEqual([person.outside ? null : person.account, seated(owner)]);
    // 切ったものの記録は、残す長さを過ぎると、消える。
    if (now - person.renamedAt < CUT_KEEP_MS - DAY_MS) expect(answer.nameOutdated).toBe(ids.hidden.length > 0 && person.behind);
  };

  /** 管理者が見る、隠してある記録のある人の一覧（全員）を、比べる。消し始めた人は、次の回で消える（まだ出ていてよい）。 */
  const checkHidden = async () => {
    const { runners, total } = await listHiddenRunners(env, db, BY);
    expect(total).toBe(runners.length);
    const seen = runners.filter(({ accountId, runner }) => present(whose(accountId, runner.id)));
    const wanted = new Map<string, readonly unknown[]>();
    for (const [owner, person] of model.people.entries()) {
      const hidden = [...model.records.values()].filter((one) => one.owner === owner && one.due === null && one.hidden).length;
      if (person.runner !== null && hidden > 0) wanted.set(person.runner, [nameOf(person.name ?? ''), hidden]);
    }
    expect(sorted(new Map(seen.map(({ runner, hidden }) => [runner.id, [runner.name, hidden]])))).toStrictEqual(sorted(wanted));
    if (wanted.size > 1) count('two people with hidden records');
    if ([...wanted.values()].some(([, hidden]) => Number(hidden) > 1)) count('one with two hidden records');
    for (const { runner, nameOutdated } of seen) {
      const person = model.people.find((one) => one.runner === runner.id) as Person;
      if (now - person.renamedAt < CUT_KEEP_MS - DAY_MS) expect(nameOutdated).toBe(person.behind);
    }
  };

  /** 席の一覧と、管理者が記録を置く番号の人が、鍵を出さずに来たときの答えを、比べる。 */
  const checkSeats = async () => {
    const { seats, total } = await listSeats(db, BY);
    expect(total).toBe(seats.length);
    const wanted = [...model.people.entries()].flatMap(([owner, one]) =>
      seated(owner) ? [[one.account, [one.discord, one.name, [...model.records.values()].filter((kept) => kept.owner === owner).length, [...model.waiting.values()].filter((asked) => asked.owner === owner).length]] as const] : [],
    );
    expect(sorted(new Map(seats.map((one) => [one.accountId, [one.discordId, one.runner?.name.ja ?? null, one.records, one.requests]])))).toStrictEqual(sorted(new Map(wanted)));
    if (seats.length > 0) count('with a seat');
    // 入室の許可を取り消した人は、前の時点に戻しても、許可の無いまま。
    expect(await admittedOnes([...model.people.keys()].filter((owner) => model.people[owner]?.revoked === true))).toStrictEqual([]);
    for (const discordId of new Set([...numbers, ...model.stopped, ...[...barred.values()].flatMap((some) => [...some]), ...model.people.flatMap((one) => one.discord ?? [])])) {
      const answer = await arrive(db, 'approval', { discordId, name: 'x' }, { keyed: false, halted: false }, now);
      const owner = holder(discordId);
      if (typeof answer === 'string') expect([answer, entered(owner)], discordId).toStrictEqual([model.stopped.has(discordId) ? 'suspended' : 'key-needed', false]);
      else expect([ownerOf(answer.accountId), model.people[owner]?.came, barred.get(answer.accountId)?.has(discordId) ?? false], discordId).toStrictEqual([owner, true, false]);
    }
  };
  /** その番号の人（いなければ、-1）。 */
  const holder = (discordId: string): number => model.people.findIndex((one, i) => one.discord === discordId && present(i));

  /** 番号の外れたアカウントの一覧を、比べる。その人たちの申請は、承認できない。 */
  const checkNumbers = async () => {
    const outs = [...model.people.keys()].filter(off);
    expect((await listDetached(db, BY)).detached.map((one) => one.accountId).sort()).toStrictEqual(outs.flatMap((owner) => model.people[owner]?.account ?? []).sort());
    if (outs.length > 0) count('with a detached account');
    for (const [id, { owner }] of model.waiting) {
      if (!off(owner)) continue;
      expect(await approve(db, id, await revisionOf('record_requests', id), now)).toBe(false);
      count('a request of a detached account waits');
    }
  };

  /** 模型と、答えの全部を比べる。 */
  const check = async () => {
    const [seen, wanted] = [await answers(), expected()];
    expect(sorted(seen.records)).toStrictEqual(sorted(wanted.records));
    expect(sorted(seen.runners)).toStrictEqual(sorted(wanted.runners));
    expect(sorted(seen.routes)).toStrictEqual(sorted(wanted.routes));
    expect(await listed()).toStrictEqual(seen.lines);
    // 見えない記録も：消したものは、行ごと無い（本人が、戻せない）。
    const kept = (await db.prepare(`SELECT s.record_id AS id, n.account_id AS account, n.id AS runner FROM record_runners AS s JOIN runners AS n ON n.id = s.runner_id`).all<{ id: string; account: string | null; runner: string }>()).results;
    const theirs = kept.filter(({ account, runner }) => present(whose(account, runner))).map(({ id }) => id);
    expect(new Set(theirs)).toStrictEqual(new Set([...model.records].filter(([, one]) => present(one.owner)).map(([id]) => id)));
    // 消し始めた人の申請は、だれも承認できないまま、次の回で消える（行は、残っていてよい）。
    const rows = await waitingRows();
    for (const row of rows) {
      const [seen, sent] = [looked.get(row.id) ?? new Map<number, SentContent>(), sentOf(row)];
      expect(seen.get(row.revision) ?? sent, `${row.id} ${row.revision}`).toStrictEqual(sent);
      looked.set(row.id, seen.set(row.revision, sent));
    }
    const asked = new Map(rows.filter((row) => present(ownerOf(row.account_id))).map((row) => [row.id, { fixes: row.fixes !== null, sent: sentOf(row), at: row.declined_at }]));
    const wantedRows = [...[...model.waiting].map(([id, one]) => [id, { ...one, at: null }] as const), ...model.declined];
    expect(sorted(asked)).toStrictEqual(sorted(new Map(wantedRows.map(([id, { fixes, sent, at }]) => [id, { fixes, sent, at }]))));
    await checkList();
    await checkHidden();
    await checkSeats();
    await checkNumbers();
  };

  /** 期限の来た記録と人と、断ってから30日の申請が、消える。 */
  const tick = async () => {
    await runScheduled(OPEN, now);
    for (const [owner, person] of model.people.entries()) if (person.leaves !== null && person.leaves <= now) erasePerson(owner);
    for (const [id, one] of model.records) if (one.due !== null && one.due <= now) forgetRecord(id);
    for (const [id, one] of model.declined) if (one.at <= now - DECLINED_KEEP_MS) model.declined.delete(id);
    // 1日に1回、記録の無くなった、speedrun.com の人の走者が、消える。
    if (new Date(now).getUTCHours() !== DAILY_HOUR) return;
    for (const [owner, { outside }] of model.people.entries()) {
      if (!outside || !present(owner) || [...model.records.values()].some((one) => one.owner === owner)) continue;
      count('a runner from outside is swept');
      erasePerson(owner);
    }
  };
  const forgetRecord = (id: string) => {
    model.records.delete(id);
    for (const asked of [model.waiting, model.declined]) if (asked.get(id)?.fixes === true) asked.delete(id);
  };
  const erasePerson = (owner: number) => {
    setPerson(owner, { gone: true, name: null, runner: null });
    for (const [id, one] of model.records) if (one.owner === owner) model.records.delete(id);
    for (const asked of [model.waiting, model.declined]) for (const [id, one] of asked) if (one.owner === owner) asked.delete(id);
  };
  const point = async (copy: boolean) => void points.push({ at: now, rows: await snapshot(db), model: copied(model), copy });

  /** 前の時点 `then` に戻して、当て直したあとの、模型。`how`：支度の写しがある・写しが無い。 */
  const wentBack = (then: Model, how: 'ready' | 'none'): Model => {
    // 外したあとの止めも、戻って来る。
    const next: Model = { limit: then.limit, seen: then.seen, people: [], records: new Map(), waiting: new Map(), declined: new Map(), stopped: new Set([...then.stopped, ...model.stopped]) };
    for (const [owner, person] of model.people.entries()) {
      const old = then.people[owner];
      // 戻した先より後に出来た人は、戻す前の写しが無ければ、いなくなる。
      // speedrun.com の人は、写しがあっても、足し直されない（また載せれば、出来る）。
      if (person.gone || (old === undefined && (how === 'none' || person.outside))) {
        next.people.push({ ...person, gone: true, name: null, runner: null });
        if (!person.gone) count(person.outside ? 'a runner from outside is lost' : 'a person is lost');
        continue;
      }
      if (old === undefined) count(person.seat ? 'a seat returns' : 'a person returns');
      else if (old.seat) count(person.seat ? 'a seat stays' : `${person.left ? 'left' : person.revoked ? 'revoked' : person.detaches > 0 ? 'detached' : 'came'}, then back to a seat ${how}`);
      if (old !== undefined && old.discord !== null && person.detaches > old.detaches) count(person.discord === null ? 'detached again' : 'detached, though it was attached');
      if (model.people.some((one, i) => i < owner && one.gone && then.people[i]?.gone === false && one.discord !== null && one.discord === person.discord)) count(`the number of someone who left ${how}`);
      const named = (how === 'ready' && !person.outside) || old === undefined ? person : { ...person, seat: old.seat && !traced(person), name: old.name, runner: old.runner, sentOn: old.sentOn, behind: old.runner !== null && (person.renames > old.renames || old.behind) };
      // 付け直すのは、管理者。
      const discord = old === undefined ? person.discord : person.detaches > old.detaches ? null : old.discord;
      next.people.push({ ...named, discord, leaves: person.leaves === null ? null : Math.max(person.leaves, now + WITHDRAW_WAIT_MS) });
    }
    const gone = (owner: number): boolean => next.people[owner]?.gone === true;
    for (const [id, old] of then.records) {
      const one = model.records.get(id);
      if (one === undefined || gone(old.owner)) continue;
      const behind = one.fixes > old.fixes || old.behind;
      const owner = next.people[old.owner] as Person;
      next.records.set(id, {
        ...one,
        sent: one.narrows > old.narrows ? without(old.sent, RECORD_PARTS) : old.sent,
        due: one.due === null ? null : Math.max(old.due ?? 0, now + DROP_WAIT_MS),
        hidden: old.hidden || one.hidden || behind || (owner.behind && old.vetted < owner.renames),
        behind,
        vetted: old.vetted,
      });
    }
    if (how === 'none') return next;
    for (const [id, one] of model.waiting) if (!one.fixes || next.records.has(id)) next.waiting.set(id, one);
    for (const [id, one] of model.records) {
      if (gone(one.owner) || model.people[one.owner]?.outside === true) continue;
      const old = then.records.get(id);
      if (old === undefined && one.due === null && !one.hidden) next.waiting.set(id, { owner: one.owner, sent: one.sent, fixes: false });
      // 直したあとの中身。それが、まだ行に入っていなければ、待っている申請のほうが残る。
      if (old !== undefined && one.fixes > old.fixes && !one.behind) next.waiting.set(id, { owner: one.owner, sent: one.sent, fixes: true });
    }
    return next;
  };
  /** `small` は、`large` から、いくつかの部分を引っ込めただけの中身か。 */
  const within = (small: RecordContent, large: RecordContent): boolean => {
    const [less, more] = [summaryIn(small).shows, summaryIn(large).shows];
    return isDeepStrictEqual(without({ content: large, route: null }, RECORD_PARTS.filter((part) => more[part] && !less[part])).content, small);
  };

  /** 古い写しから足し直した：模型の中にあるものだけが、あることを見て、足し直されたとおりに、模型を合わせる。 */
  const adopt = async (before: Model) => {
    const rows = (await db.prepare(`SELECT * FROM records`).all<ContentRow & { id: string; published_at: number; shown_at: number | null; hidden_at: number | null; dropped_at: number | null; due_at: number | null }>()).results;
    const routes = new Map([...before.records.values(), ...before.waiting.values()].flatMap(({ sent }) => (sent.route === null ? [] : [[sent.route.version.id, sent.route] as const])));
    const limit = (await db.prepare(`SELECT since FROM daily_limit`).first()) !== null;
    const stopped = (await db.prepare(`SELECT discord_id FROM suspensions`).all<{ discord_id: string }>()).results.map((one) => one.discord_id);
    expect([...before.stopped].filter((one) => !stopped.includes(one))).toStrictEqual([]);
    const seen = (await db.prepare(`SELECT seen_until FROM src_state`).first<{ seen_until: number }>())?.seen_until ?? 0;
    expect(seen).toBeLessThanOrEqual(before.seen);
    const next: Model = { limit, seen, people: [], records: new Map(), waiting: new Map(), declined: new Map(), stopped: new Set(stopped) };
    const named = (await db.prepare(`SELECT id, account_id, ja, renamed_at, sent_on FROM runners`).all<{ id: string; account_id: string | null; ja: string; renamed_at: number | null; sent_on: string | null }>()).results;
    const seats = new Set((await listSeats(db, BY)).seats.map((one) => one.accountId));
    const kept = new Map((await db.prepare(`SELECT id, discord_id FROM accounts`).all<{ id: string; discord_id: string }>()).results.map((one) => [one.id, isDetached(one.discord_id) ? null : one.discord_id]));
    for (const person of before.people) {
      if (person.outside) {
        const row = person.gone ? undefined : named.find((one) => one.account_id === null && one.id === person.runner);
        next.people.push(row === undefined ? { ...person, gone: true, name: null, runner: null } : { ...person, name: row.ja, behind: (row.renamed_at ?? 0) < person.renamedAt });
        continue;
      }
      const runner = named.find((one) => one.account_id === person.account);
      const discord = kept.get(person.account);
      if (person.gone || discord === undefined) {
        // 消した席の行は、次の回で消える（それまで、名前の行も、残っている）。
        if (person.came) expect(runner).toBeUndefined();
        next.people.push({ ...person, gone: true, name: null, runner: null });
        continue;
      }
      const seat = seats.has(person.account);
      if (person.seat || traced(person)) expect(seat).toBe(person.seat);
      // 番号は、前のままか、外れている。
      if (discord !== null) expect(discord).toBe(person.discord);
      const behind = runner !== undefined && (runner.renamed_at ?? 0) < person.renamedAt;
      if (runner !== undefined && replaced.has(runner.ja)) expect(behind).toBe(true);
      next.people.push({ ...person, discord, seat, name: runner?.ja ?? null, runner: runner?.id ?? null, sentOn: runner?.sent_on ?? null, behind, leaves: person.leaves === null ? null : Math.max(person.leaves, now + WITHDRAW_WAIT_MS) });
    }
    for (const row of rows) {
      const one = before.records.get(row.id);
      // だれにもつながらない行・退会した人の行は、見えない（下の比べで、見える）。
      if (one === undefined || next.people[one.owner]?.gone === true) continue;
      if (one.due !== null) expect(row.dropped_at).not.toBeNull();
      if (one.hidden) expect(row.hidden_at).not.toBeNull();
      const content = contentOf(row);
      const shown = row.hidden_at === null && row.dropped_at === null;
      if (shown) expect(within(content, one.sent.content)).toBe(true);
      const owner = next.people[one.owner] as Person;
      const vetted = row.published_at > owner.renamedAt || (row.shown_at ?? 0) >= owner.renamedAt;
      if (row.hidden_at === null && owner.behind) expect(vetted && one.vetted === owner.renames).toBe(true);
      next.records.set(row.id, { ...one, sent: { content, route: content.route === null ? null : (routes.get(content.route.version) ?? null) }, due: row.due_at, hidden: row.hidden_at !== null, behind: one.behind || !within(content, one.sent.content), vetted: vetted ? owner.renames : owner.renames - 1 });
    }
    for (const row of await waitingRows()) {
      expect(row.declined_at).toBeNull();
      // 消し始めた人の申請は、次の回で消える。それまでも、承認できない。
      if (next.people[ownerOf(row.account_id)]?.gone === true) {
        expect(await approve(db, row.id, row.revision, now)).toBe(false);
        continue;
      }
      const one = before.records.get(row.id);
      if (one === undefined) throw new Error(`a request came back: ${row.id}`);
      expect([one.due, row.fixes === null && one.hidden]).toStrictEqual([row.fixes === null ? null : one.due, false]);
      expect(within(contentOf(row), one.sent.content)).toBe(true);
      next.waiting.set(row.id, { owner: one.owner, sent: sentOf(row), fixes: row.fixes !== null });
    }
    model = next;
  };

  /** 前の時点へ戻して、当て直す。`nearest` が 0 でなければ、いちばん近い時点へ（写しの無い戻し方を、その分、多めに）。 */
  const goBack = async (nearest = 0) => {
    points = points.filter(({ at }) => at > now - 25 * DAY_MS);
    // 手で取った写しが、もう上限まであれば、支度ができない（断る）。写しの無い戻し方にする（写しの入れ物は、空になる）。
    const full = (await listBackups(env, BY, now)).backups.filter(({ byHand }) => byHand).length >= BACKUPS_BY_HAND;
    const how = full ? 'none' : (pick([...(['ready', 'ready', 'copy', 'old', 'none'] as const), ...Array.from({ length: nearest }, () => 'none' as const)]) ?? 'ready');
    const fits = points.filter(({ copy, at }) => (how !== 'copy' || copy) && at < now);
    const to = nearest > 0 ? fits.at(-1) : pick(fits);
    if (to === undefined) return;
    // 支度をしないと、いちばん新しい印より後へ戻したことには、気づけない。
    if (how === 'old' || how === 'none') await tick();
    now += 1_000;
    let applied: Applied | null = null;
    if (how === 'copy') {
      const restored = await restoreBackup(HALTED, BY, { takenAt: to.at, anyway: false }, now);
      if (restored === null || 'refused' in restored) throw new Error(`not restored: ${JSON.stringify(restored)}`);
      applied = restored.applied;
      // 消す時刻は、戻した時刻（支度の写しより、1ミリ秒あと）から数える。
      now = restored.at;
    } else {
      if (how === 'ready') expect(await prepareRollback(HALTED, BY, to.at, now)).toStrictEqual({ noted: true, before: now });
      if (how === 'none') await forgetBackups();
      await restore(db, to.rows);
      now += 1_000;
      const answer = await reapplyCuts(HALTED, BY, how === 'none' || how === 'old', now);
      if (answer === null || 'refused' in answer) throw new Error(`not applied: ${JSON.stringify(answer)}`);
      applied = answer;
    }
    count(`back ${how}`);
    if (applied.changed['runner-name'] > 0) count('hide what shows the old name');
    const lost = [...model.records];
    trail.push(`back ${how} to ${to.at - NOW} ${JSON.stringify(applied)}`);
    if (how === 'old' && applied.requests !== null) await adopt(model);
    else model = wentBack(to.model, applied.requests === null ? 'none' : 'ready');
    points = points.filter(({ at, copy }) => at <= to.at && (how !== 'none' || !copy));
    // 戻して無くなった、speedrun.com の記録：隠れていたものには、切ったものの記録がある（まとめては、載らない）。
    const cut = new Set((await listCuts(env)).map(({ id }) => id));
    for (const [id, one] of lost) {
      if (one.source === undefined || model.records.has(id)) continue;
      count(one.hidden ? 'a hidden run is lost' : 'a run is lost');
      if (one.hidden) expect([cut.has(id), cut.has(runnerOfRecord.get(id) ?? '')], id).toContain(true);
    }
    await check();
    // もう1度当てても、同じ（消す時刻だけは、今から数え直す）。
    if (random() < 0.3) {
      await reapplyCuts(HALTED, BY, false, (now += 1_000));
      for (const [owner, { leaves, gone }] of model.people.entries()) if (leaves !== null && !gone) setPerson(owner, { leaves: Math.max(leaves, now + WITHDRAW_WAIT_MS) });
      for (const [id, { due }] of model.records) if (due !== null) setRecord(id, { due: Math.max(due, now + DROP_WAIT_MS) });
    }
    // 開ける前に、続けて戻す（選び直す）。
    if (random() < 0.3) await goBack();
  };

  const revisionOf = async (table: 'records' | 'record_requests', id: string): Promise<number> => (await db.prepare(`SELECT revision FROM ${table} WHERE id = ?`).bind(id).first<{ revision: number }>())?.revision ?? 0;
  /** 決めてあれば、次に選ぶ記録（と、その人）。 */
  let only: readonly [string, Kept] | null = null;
  const anyRecord = (keep: (one: Kept) => boolean = () => true) => {
    const chosen = only === null ? undefined : model.records.get(only[0]);
    return only !== null && chosen !== undefined && keep(chosen) ? ([only[0], chosen] as const) : pick([...model.records].filter(([, one]) => present(one.owner) && keep(one)));
  };
  const anyWaiting = (keep: (one: Waiting) => boolean = () => true) => pick([...model.waiting].filter(([, one]) => present(one.owner) && keep(one)));

  /** 記録を、隠すか、見せる。直す申請が待っていれば、見せない。直す前の中身のままでも、管理者がよいと見たなら、見せる。 */
  const turn = async (id: string, hidden: boolean, at: number): Promise<void> => {
    if (hidden) {
      expect(await hideRecord(env, db, BY, id, at)).toStrictEqual({ hidden: true });
      setRecord(id, { hidden });
      return;
    }
    const one = model.records.get(id) as Kept;
    const waits = one.hidden && model.waiting.has(id);
    expect(await showRecord(env, db, BY, { id, revision: await revisionOf('records', id) }, at)).toStrictEqual(waits ? { refused: 'waiting' } : { shown: true });
    if (one.hidden && !waits) setRecord(id, { hidden, behind: false, fixes: one.fixes + (one.behind ? 1 : 0), vetted: model.people[one.owner]?.renames ?? 0 });
  };

  const newName = (owner: number): string => {
    const word = `n${seed}o${(serial += 1)}z`;
    words.push({ word, owner, id: null });
    return word;
  };

  /** だれか1人。見える記録のある人を、多めに。 */
  const someone = (): number => only?.[1].owner ?? (random() < 0.7 ? pick([...model.records.values()].filter(seenBy))?.owner : undefined) ?? anyone();

  /** 1人の、今ある記録を、まとめて隠す。見てから書くまでに、1件を見せていることもある。 */
  const hideAll = async (owner: number) => {
    const { runner } = model.people[owner] as Person;
    if (runner === null) return;
    const theirs = () => [...model.records].filter(([, one]) => one.owner === owner);
    const hidden = random() < 0.5 ? pick(theirs().filter(([, one]) => one.hidden))?.[0] : undefined;
    const answer = await hideRecordsOf(env, beforeWriting(db, async () => { if (hidden !== undefined) await turn(hidden, false, now); }), BY, runner, now);
    expect(answer).toStrictEqual({ hidden: theirs().filter(([, one]) => !one.hidden).length });
    for (const [id] of theirs()) setRecord(id, { hidden: true });
  };

  /** speedrun.com に、走りを足す。動画が、ここの記録や、ほかの走りと、同じことも。 */
  const addRuns = (many: number) => {
    for (let i = 0; i < many; i++) {
      const last = site.runs.at(-1)?.status['verify-date'];
      const at = Math.max(last === undefined ? 0 : Date.parse(last) + 1_000, Math.floor((now - below(30 * 60_000)) / 1_000) * 1_000);
      if (at > now) return;
      const n = (serial += 1);
      const video = random() < 0.15 ? pick([...model.records.values()])?.sent.content.video : undefined;
      const who = pick(outsiders);
      site.runs.push(runLike((seed % 900) * 10_000 + n, at, {
        players: { data: [who] },
        times: { realtime_t: 600 + n },
        ...(random() < 0.4 ? { category: LOW, values: LOW_VALUES } : {}),
        ...(video === undefined ? {} : { videos: { links: [{ uri: video.kind === 'youtube' ? `https://youtu.be/${video.id}` : video.url }] } }),
      }));
    }
  };
  /** 候補の印（記録がある・同じ動画のもの・切ったものの記録・もういる走者）が、模型と、切ったものの記録のとおりか。 */
  const checkStanding = async ({ read, standing }: Candidate): Promise<Readable> => {
    if (!isReadable(read) || standing === null) throw new Error('the run is not readable');
    expect(standing.held).toBe(model.records.has(read.record));
    // 消し始めた人の、断られた申請と、だれにもつながらなくなった記録は、時刻で動く処理が消すまで、行が残っている。
    const leaving = (await db.prepare(`SELECT q.id, COALESCE(q.video, q.link) AS video FROM record_requests AS q JOIN withdrawals AS w ON w.account_id = q.account_id WHERE w.erasing_at IS NOT NULL UNION ALL SELECT r.id, COALESCE(r.video, r.link) FROM records AS r WHERE NOT EXISTS (SELECT 1 FROM record_runners AS s WHERE s.record_id = r.id)`).all<{ id: string; video: string }>()).results;
    const same = [
      ...[...model.records, ...model.waiting, ...model.declined].filter(([id, one]) => id !== read.record && videoOf(one.sent.content) === videoOf(read.content)).map(([id]) => id),
      ...leaving.filter(({ video }) => video === videoOf(read.content)).map(({ id }) => id),
    ];
    if (!standing.held) expect(standing.twin === null ? same : same.includes(standing.twin.id)).toStrictEqual(standing.twin === null ? [] : true);
    expect(standing.cuts).toStrictEqual((await listCuts(env)).filter(({ id }) => id === read.record || id === read.runner).map(({ kind }) => kind).sort());
    const owner = whose(null, read.runner);
    if (owner >= 0) expect(standing.runner).toStrictEqual({ id: read.runner, name: nameOf(model.people[owner]?.name ?? '') });
    if (standing.runner === null) expect(owner).toBe(-1);
    return read;
  };
  const videoOf = ({ video }: RecordContent): string => (video.kind === 'youtube' ? video.id : video.url);
  /** 載った走りを、模型に入れる。 */
  const keepRun = ({ record, runner, name, content, source }: Readable, standing: Candidate['standing']) => {
    let owner = whose(null, runner);
    if (owner < 0) {
      const [before, now] = [renamedOutside.get(runner), standing?.runner?.name.ja ?? name];
      owner = model.people.length;
      model.people.push({ ...nobody(`outside ${owner}`, '', false), discord: null, came: false, outside: true, name: now, runner, renames: before?.renames ?? 0, renamedAt: before?.renamedAt ?? 0, behind: before !== undefined && before.word !== now });
      runners.add(runner);
      runnerOutside.set(owner, runner);
      namesOutside.set(runner, (namesOutside.get(runner) ?? new Set()).add(name).add(now));
    }
    records.add(record);
    runnerOfRecord.set(record, runner);
    model.records.set(record, { owner, sent: { content, route: null }, due: null, hidden: false, narrows: 0, fixes: 0, behind: false, vetted: model.people[owner]?.renames ?? 0, source });
  };
  /** speedrun.com が動き、続きを見て、選んだ走りを載せる。 */
  const loadRuns = async (more = 1 + below(5)) => {
    addRuns(more);
    if (random() < 0.2) site.runs.splice(below(site.runs.length), 1);
    const who = pick(outsiders);
    if (random() < 0.2 && who !== undefined) who.names.international = `s${seed}o${(serial += 1)}z`;
    const looked = await lookAtNext(env, db, BY, site.get, now);
    if ('failure' in looked) throw new Error(looked.failure);
    const at = (run: FakeRun) => Date.parse(run.status['verify-date']);
    const fresh = site.runs.filter((run) => at(run) > model.seen && at(run) <= now - SRC_SETTLE_MS).map(({ id }) => id);
    expect(looked.runs.map(({ id }) => id)).toStrictEqual(fresh.slice(0, looked.runs.length));
    if (!looked.more) expect(looked.runs.length).toBe(fresh.length);
    for (const run of looked.runs) await checkStanding(run);
    const chosen = looked.runs.filter(() => random() < 0.8);
    const taken = await takeNext(env, db, BY, site.get, { stamp: looked.stamp, place: chosen.map(({ id }) => id) }, now);
    if (!('placed' in taken)) throw new Error(JSON.stringify(taken));
    const [placed, left] = [new Set(taken.placed.map(({ id }) => id)), new Map(taken.left.map(({ id, why }) => [id, why]))];
    const videos = new Set<string>();
    for (const { id, read, standing } of chosen) {
      if (!isReadable(read) || standing === null) throw new Error('the run is not readable');
      const video = videoOf(read.content);
      const why = standing.held ? 'held' : standing.twin !== null || videos.has(video) ? 'twin' : standing.cuts.length > 0 ? 'cut' : undefined;
      expect([left.get(id), placed.has(id)], id).toStrictEqual([why, why === undefined]);
      count(why === undefined ? 'a run is placed' : `a run is left: ${why}`);
      if (why !== undefined) continue;
      videos.add(video);
      keepRun(read, standing);
    }
    if (chosen.length < looked.runs.length) count('a run is passed over');
    model.seen = looked.runs.at(-1)?.at ?? model.seen;
  };
  /** 番号を指して、1つを載せる。ここの記録になっていない走りを、多めに。 */
  const loadOne = async () => {
    const run = pick(random() < 0.8 ? site.runs.filter(({ id }) => ![...model.records.values()].some((one) => one.source?.id === id)) : site.runs);
    if (run === undefined) return;
    const looked = await lookAtRun(env, db, BY, site.get, run.id);
    if (!('run' in looked)) throw new Error(JSON.stringify(looked));
    const read = await checkStanding(looked.run);
    const { held = false, cuts = [] } = looked.run.standing ?? {};
    const refused = held ? 'held' : cuts.includes('record-erase') ? 'erased' : null;
    const answer = await placeRun(env, db, BY, site.get, { id: run.id, stamp: looked.stamp }, now);
    expect(answer).toStrictEqual(refused === null ? { placed: { id: run.id, record: read.record } } : { refused });
    count(refused === null ? (cuts.length > 0 ? 'one run is placed though it was cut' : 'one run is placed') : `one run is refused: ${refused}`);
    if (refused === null) keepRun(read, looked.run.standing);
  };

  /** 番号の人に、記録を1つ、代わりに置く。置けたら、その人。 */
  const place = async (discordId: string | null | undefined): Promise<number | null> => {
    if (discordId === null || discordId === undefined) return null;
    const found = holder(discordId);
    const person = model.people[found];
    if (person === undefined && random() < 0.9) await invite(db, BY, discordId, now);
    const invited = (await db.prepare(`SELECT 1 FROM invitations WHERE discord_id = ?`).bind(discordId).first()) !== null;
    // 新しい人は、並びの後ろに足す。
    const owner = person === undefined ? model.people.length : found;
    const word = random() < 0.8 ? newName(owner) : null;
    const sent = broad(owner);
    const refused = person === undefined && !invited ? 'not-invited' : model.stopped.has(discordId) ? 'suspended' : person !== undefined && person.leaves !== null ? 'withdrawing' : (person?.name ?? word) === null ? 'no-name' : null;
    const answer = await placeRecord(db, BY, { discordId, name: word === null ? null : nameOf(word), content: sent.content }, now);
    if ('refused' in answer) {
      expect(answer.refused).toBe(refused);
      count(`place ${answer.refused}`);
      return null;
    }
    const { id, accountId, runner, seat } = answer.placed;
    expect([refused, person?.account ?? accountId, person?.runner ?? runner.id, runner.name.ja, seat]).toStrictEqual([null, accountId, runner.id, person?.name ?? word, person === undefined || person.seat]);
    if (person === undefined) {
      expect(ownerOf(accountId)).toBe(-1);
      count(model.people.some((one) => one.discord === discordId) ? 'a seat again' : 'a new seat');
      model.people.push(nobody(accountId, discordId, true));
    }
    runners.add(runner.id);
    records.add(id);
    requests.add(id);
    bind(sent, id);
    setPerson(owner, { name: runner.name.ja, runner: runner.id });
    model.records.set(id, { owner, sent, due: null, hidden: false, narrows: 0, fixes: 0, behind: false, vetted: model.people[owner]?.renames ?? 0 });
    return owner;
  };

  /** 番号を外す。待っている申請のある人を、多めに。先に、外せない押し方（席・違う番号・もう外れている）も、試す。同じ操作が、2つ重なることもある。 */
  const detach = async (whose?: number) => {
    const press = (owner: number, seen: string | null | undefined, on: SharedDb = db) => detachNumber(OPEN, on, BY, { accountId: model.people[owner]?.account ?? '', discordId: seen ?? '' }, now);
    const [seat, out] = [seated, off].map((is) => pick([...model.people.keys()].filter(is)));
    if (seat !== undefined) expect(await press(seat, model.people[seat]?.discord)).toStrictEqual({ refused: 'seat' });
    if (out !== undefined) expect(await press(out, pick([...(barred.get(model.people[out]?.account ?? '') ?? [])]))).toStrictEqual({ refused: 'detached' });
    for (const [what, is] of Object.entries({ seat, detached: out })) if (is !== undefined) count(`detach ${what}`);
    const ones = [...model.people.keys()].filter((one) => entered(one) && !off(one));
    const owner = whose ?? (random() < 0.5 ? pick(ones.filter((one) => [...model.waiting.values()].some((asked) => asked.owner === one))) : undefined) ?? pick(ones);
    const { account = '', discord = null, detaches = 0, leaves = null } = model.people[owner ?? -1] ?? {};
    if (owner === undefined || discord === null) return;
    expect(await press(owner, 'another')).toStrictEqual({ refused: 'changed' });
    count('detach changed');
    // 控えのある番号も、外す（外すと、控えも、消える）。
    if (detaches === 0) await invite(db, BY, discord, now);
    const twice = random() < 0.2;
    const answer = await press(owner, discord, twice ? racing(db, () => press(owner, discord)) : db);
    if (twice) expect(answer).toStrictEqual({ refused: 'detached' });
    else expect(answer).toMatchObject({ detached: { withdrawing: leaves === null ? null : {} } });
    count(twice ? 'detach twice at once' : 'a number is detached');
    expect(await db.prepare(`SELECT 1 FROM invitations WHERE discord_id = ?`).bind(discord).first()).toBeNull();
    setPerson(owner, { discord: null, detaches: detaches + 1 });
    model.stopped.add(discord);
    barred.set(account, new Set([...(barred.get(account) ?? []), discord]));
    if (random() < 0.5) {
      expect(await arrive(db, pick(['approval', 'token', 'open'] as const) ?? 'approval', { discordId: discord, name: 'x' }, { keyed: true, halted: false }, now)).toBe('suspended');
      count('come with a stopped number');
    }
  };

  /** 番号の外れたアカウントに、番号を付ける：新しい番号・前の番号・記録を置く番号。先に、付けられない番号も、試す。 */
  const attach = async (whose?: number, number?: string | null) => {
    const owner = whose ?? pick([...model.people.keys()].filter(off)) ?? anyone();
    const { account, outside } = model.people[owner] as Person;
    const press = async (discordId: string): Promise<boolean> => {
      const other = holder(discordId);
      const refused = !present(owner) || outside ? 'gone' : !off(owner) ? 'not-detached' : other >= 0 ? (seated(other) ? 'seat' : 'taken') : model.stopped.has(discordId) ? 'suspended' : null;
      const answer = await attachNumber(db, BY, { accountId: account, discordId }, now);
      if (refused === null) {
        expect(answer).toHaveProperty('attached');
        return true;
      }
      // 消し始めた人（次の回で消える）の行は、まだ、あることがある。
      expect(answer).toStrictEqual({ refused: refused === 'gone' ? expect.stringMatching(/^(gone|erasing)$/) : refused });
      count(`attach ${refused}`);
      return false;
    };
    const [someones, seats] = [entered, seated].map((is) => pick([...model.people.keys()].filter((one) => one !== owner && is(one)).flatMap((one) => model.people[one]?.discord ?? [])));
    for (const taken of [someones, seats, pick([...model.stopped])]) if (taken !== undefined) expect(await press(taken)).toBe(false);
    const former = [...(barred.get(account) ?? [])].filter((one) => holder(one) < 0 && !model.stopped.has(one));
    const discordId = number ?? (random() < 0.7 ? pick(former) : undefined) ?? (random() < 0.2 ? pick(numbers) : undefined) ?? `next-${seed}-${(serial += 1)}`;
    if (random() < 0.3) await invite(db, BY, discordId, now);
    if (!(await press(discordId))) return;
    expect(await db.prepare(`SELECT 1 FROM invitations WHERE discord_id = ?`).bind(discordId).first()).toBeNull();
    count(former.includes(discordId) ? 'the former number is attached' : 'a number is attached');
    setPerson(owner, { discord: discordId });
    barred.get(account)?.delete(discordId);
  };

  /** 新しい記録を申請する。続けて同じ人が申請することも、多くする（1日1投稿に、当たるように）。 */
  const send = async (whose?: number) => {
    const owner = whose ?? (random() < 0.5 ? sender : anyone());
    if (!active(owner)) return;
    const sent = fresh(owner);
    const { name, sentOn } = model.people[owner] as Person;
    const today = runDateOf(now as EpochMs);
    const posted = model.limit && sentOn !== null && sentOn >= today;
    const answer = await sendRecord(db, accountOf(owner), freshKey(), sent, now);
    if (!('sent' in answer)) {
      expect(answer.refused).toBe(name === null ? 'no-name' : posted ? 'today' : 'full');
      return count(`send ${answer.refused}`);
    }
    expect([name === null, posted]).toStrictEqual([false, false]);
    if (model.limit && model.people.some((one, i) => i !== owner && one.sentOn === today)) count('send after another today');
    if (model.limit) setPerson(owner, { sentOn: today });
    sender = owner;
    const { id } = answer.sent;
    records.add(id);
    requests.add(id);
    bind(sent, id);
    model.waiting.set(id, { owner, sent, fixes: false });
  };

  /** その番号の人が来る（アカウントが無くても、席だけでも、同じ答え）。来た人は、入室を許可されることも、されないことも。 */
  const comeIn = async (number?: string | null, by?: 'token' | 'approval') => {
    const discordId = number ?? (random() < 0.7 ? model.people[pick([...model.people.keys()].filter(seated)) ?? -1]?.discord : undefined) ?? pick(numbers) ?? '';
    const owner = holder(discordId);
    if (entered(owner)) return;
    if (owner < 0 && random() < 0.5) return;
    const [mode, keyed] = [by ?? pick(['approval', 'token', 'open'] as const) ?? 'approval', number !== undefined || random() < 0.8];
    const answer = await arrive(db, mode, { discordId, name: 'x' }, { keyed, halted: false }, now);
    if (model.stopped.has(discordId)) {
      count('come with a stopped number');
      return expect(answer).toBe('suspended');
    }
    if (mode !== 'open' && !keyed) return expect(answer).toBe('key-needed');
    if (typeof answer === 'string') throw new Error(answer);
    const { accountId } = answer;
    count(owner < 0 ? 'come without a seat' : `come to a seat ${mode}`);
    if (owner < 0) model.people.push(nobody(accountId, discordId, false));
    else expect(accountId).toBe(model.people[owner]?.account);
    setPerson(ownerOf(accountId), { seat: false, came: true });
    if (mode === 'approval' && by === undefined && random() < 0.7) expect(await grant(OPEN, db, BY, accountId, now)).toBe(true);
    insiders.set(accountId, (await readSession(db, await startSession(db, accountId, EPOCH, now), EPOCH, now)) as Insider);
    if (random() < 0.25) await leave(ownerOf(accountId));
  };

  /** まだ来ていない人（席）に、入室の許可の取り消しを押す。何も変わらない。 */
  const keepSeat = async (owner: number) => {
    expect(await revoke(OPEN, db, BY, model.people[owner]?.account ?? '', now)).toBe(false);
    count('a seat is not turned away');
  };
  /** 来た人の、入室の許可を取り消す。許可が無ければ、申請を断る。 */
  const turnAway = async (owner?: number) => {
    const account = model.people[owner ?? -1]?.account;
    if (owner === undefined || account === undefined) return;
    if ((await admittedOnes([owner])).length === 0) {
      if (await refuse(db, BY, account, now)) count('an application is refused');
      return;
    }
    expect(await revoke(OPEN, db, BY, account, now)).toBe(true);
    count('an admission is taken back');
    setPerson(owner, { revoked: true });
  };

  const operations: Record<string, () => Promise<void>> = {
    // 記録を、代わりに置く。はじめからいる人・来たことのある人に置くことも。
    place: async () => {
      const leaving = pick([...model.people.keys()].filter((one) => present(one) && !open(one)));
      await place((random() < 0.6 ? pick(numbers) : undefined) ?? model.people[(random() < 0.3 ? leaving : undefined) ?? anyone()]?.discord);
    },
    // もう1度、同じものを置く：前の記録か申請の番号が、返る。
    'place again': async () => {
      const all = [...model.records, ...model.waiting, ...model.declined].filter(([, one]) => reachable(one.owner));
      const [id, one] = pick(all) ?? [];
      if (id === undefined || one === undefined) return;
      const answer = await placeRecord(db, BY, { discordId: model.people[one.owner]?.discord ?? '', name: null, content: { ...one.sent.content, route: null } }, now);
      expect(answer).toMatchObject({ refused: 'twice', other: { id } });
      count('place twice');
    },
    arrive: () => comeIn(),
    // 記録を置いた番号の、来た人の、入室の許可を取り消す。許可のある人がいなければ、申請を断る。まだ来ていない人（席）に押しても、何も変わらない。
    'turn away': async () => {
      for (const owner of [...model.people.keys()].filter(seated)) await keepSeat(owner);
      await turnAway(pick([...model.people.keys()].filter((one) => entered(one) && numbers.includes(model.people[one]?.discord ?? ''))));
    },
    // 席を消す。先に、記録と申請を片づけることも。すぐに、同じ番号へ、また置くことも。
    'erase a seat': async () => {
      const owner = pick([...model.people.keys()].filter(seated)) ?? anyone();
      const person = model.people[owner] as Person;
      const press = async (): Promise<boolean> => {
        const used = [...model.records.values(), ...model.waiting.values()].some((one) => one.owner === owner);
        const answer = await eraseSeat(env, db, BY, person.account, now);
        expect(answer).toStrictEqual(!seated(owner) ? { refused: 'gone' } : used ? { refused: 'in-use' } : { erased: true });
        count('refused' in answer ? `erase a seat ${answer.refused}` : 'a seat is erased');
        return !('refused' in answer);
      };
      if (await press()) return erasePerson(owner);
      // 断られたら、待っている申請と、記録を消してから、もう1度。
      if (seated(owner) && random() < 0.6) {
        for (const [id, one] of model.waiting) {
          if (one.owner !== owner) continue;
          expect(await declineRequest(db, BY, { id, revision: await revisionOf('record_requests', id) }, 'other', now)).toBe(true);
          model.waiting.delete(id);
          model.declined.set(id, { ...one, at: now });
        }
        for (const [id, one] of model.records) {
          if (one.owner !== owner) continue;
          expect(await eraseRecord(env, db, BY, id, now)).toStrictEqual({ erased: true });
          forgetRecord(id);
        }
        expect(await press()).toBe(true);
        erasePerson(owner);
        if (random() < 0.5) await place(person.discord);
      }
    },
    'load runs': () => loadRuns(),
    'load one run': () => loadOne(),
    // 走りを載せ、見てから、少し前へ戻す。そのあいだに、直す・隠す・消す・名前を直すことも。戻したあと、また、続きを見る。
    'load runs and go back': async () => {
      await operations[random() < 0.3 ? 'take a copy' : 'tick']?.();
      now += 1 + below(HOUR);
      await loadRuns();
      for (const what of ['hide', 'erase by the admin', 'fix by the admin', 'rename by the admin', 'show']) {
        now += 1 + below(HOUR);
        const target = random() < 0.4 ? pick([...model.records].filter(([, one]) => one.source !== undefined)) : undefined;
        if (target === undefined) continue;
        only = target;
        await operations[what]?.();
        only = null;
      }
      now += 1 + below(HOUR);
      await goBack(1);
      now += 1 + below(HOUR);
      await loadRuns(0);
      await loadOne();
    },
    detach: () => detach(),
    attach: () => attach(),
    // 外した番号の止めを、外す。その番号の人が、また来られる（鍵を出せば、別のアカウントになる）。
    lift: async () => {
      const discordId = pick([...model.stopped]);
      if (discordId === undefined) return;
      expect(await lift(OPEN, db, BY, discordId, now)).toBe(true);
      model.stopped.delete(discordId);
      count('a stop is lifted');
      if (holder(discordId) >= 0) return;
      // まちがえて外した番号を、付け直すか、その番号の人が来る。
      const from = [...model.people.keys()].find((one) => off(one) && barred.get(model.people[one]?.account ?? '')?.has(discordId) === true);
      if (from !== undefined && random() < 0.5) return attach(from, discordId);
      if (random() < 0.5) return;
      const answer = await arrive(db, 'approval', { discordId, name: 'x' }, { keyed: true, halted: false }, now);
      if (typeof answer === 'string') throw new Error(answer);
      expect(ownerOf(answer.accountId)).toBe(-1);
      count('come with a former number');
      model.people.push(nobody(answer.accountId, discordId, false));
      insiders.set(answer.accountId, (await readSession(db, await startSession(db, answer.accountId, EPOCH, now), EPOCH, now)) as Insider);
    },
    name: async () => {
      const owner = anyone();
      if (!active(owner)) return;
      const word = newName(owner);
      const answer = await nameRunner(db, accountOf(owner), nameOf(word), now);
      if ('refused' in answer) return count('no more names today');
      const { id } = answer.runner;
      runners.add(id);
      setPerson(owner, { name: word, runner: id });
    },
    // 名前を直す。見てから書くまでに、本人が変えていれば、直さない（直した時刻だけが、切ったものの記録に残る）。
    'rename by the admin': async () => {
      const owner = someone();
      const { name, runner, renames } = model.people[owner] as Person;
      if (name === null || runner === null) return;
      const [word, theirs] = [newName(owner), random() < 0.3 && active(owner) ? newName(owner) : null];
      let changed = false;
      const work = async () => {
        if (theirs !== null) changed = 'runner' in (await nameRunner(db, accountOf(owner), nameOf(theirs), now));
      };
      const answer = await renameRunner(env, racing(db, work), BY, { id: runner, seen: nameOf(name), name: nameOf(word) }, now);
      expect(answer).toStrictEqual(changed ? { refused: 'changed' } : { renamed: { id: runner, name: nameOf(word) } });
      const { outside } = model.people[owner] as Person;
      if (outside) renamedOutside.set(runner, { renames: renames + 1, renamedAt: now, word });
      // speedrun.com の人は、走者が消えたあと、また載せると、もとの場所の名前で出来る。
      else if (!changed) replaced.add(name);
      setPerson(owner, { name: changed ? theirs : word, renames: renames + 1, renamedAt: now, behind: false });
    },
    'hide all by the admin': () => hideAll(someone()),
    'switch the daily limit': async () => {
      model.limit = !model.limit;
      expect((await setDailyLimit(db, BY, model.limit, now)).since !== null).toBe(model.limit);
    },
    send: () => send(),
    // 何人かが、続けて申請する。1日1投稿を、先に効かせることも。
    'send in turn': async () => {
      if (!model.limit && random() < 0.5) await operations['switch the daily limit']?.();
      for (const owner of [...model.people.keys()].filter((one) => active(one) && model.people[one]?.name !== null).slice(-PEOPLE)) await send(owner);
      await send();
    },
    resend: async () => {
      const [id, one] = pick([...model.waiting, ...model.declined].filter(([, { owner }]) => active(owner))) ?? [];
      if (id === undefined || one === undefined) return;
      const sent = fresh(one.owner);
      const answer = await resend(db, accountOf(one.owner), { id, revision: await revisionOf('record_requests', id) }, sent, now);
      if (typeof answer === 'object' && 'refused' in answer) {
        expect([answer.refused, model.declined.has(id)]).toStrictEqual(['full', true]);
        return;
      }
      expect(answer).toMatchObject({ sent: { id } });
      bind(sent, id);
      model.waiting.set(id, { owner: one.owner, sent, fixes: one.fixes });
      model.declined.delete(id);
    },
    cancel: async () => {
      const [id, one] = pick([...model.waiting, ...model.declined].filter(([, { owner }]) => own(owner))) ?? [];
      if (id === undefined || one === undefined) return;
      expect(await cancelRequest(db, accountOf(one.owner), id)).toBe(true);
      model.waiting.delete(id);
      model.declined.delete(id);
    },
    approve: async () => {
      const [id, one] = anyWaiting() ?? [];
      if (id === undefined || one === undefined) return;
      const kept = model.records.get(id);
      const approved = await approve(db, id, await revisionOf('record_requests', id), now);
      expect(approved).toBe(reachable(one.owner));
      if (!approved) return;
      model.waiting.delete(id);
      if (kept === undefined) model.records.set(id, { owner: one.owner, sent: one.sent, due: null, hidden: false, narrows: 0, fixes: 0, behind: false, vetted: model.people[one.owner]?.renames ?? 0 });
      else setRecord(id, { sent: one.sent, fixes: kept.fixes + 1, behind: false });
    },
    // 承認する途中で、本人が取り消す：承認は効かず、直した時刻だけが、切ったものの記録に残る。
    'approve what is cancelled': async () => {
      const [id, one] = anyWaiting(({ owner }) => active(owner)) ?? [];
      if (id === undefined || one === undefined) return;
      const revision = await revisionOf('record_requests', id);
      expect(await approve(racing(db, () => cancelRequest(db, accountOf(one.owner), id)), id, revision, now)).toBe(false);
      model.waiting.delete(id);
      const kept = model.records.get(id);
      if (one.fixes && kept !== undefined) setRecord(id, { fixes: kept.fixes + 1, behind: true });
    },
    decline: async () => {
      const [id, one] = anyWaiting() ?? [];
      if (id === undefined || one === undefined) return;
      expect(await declineRequest(db, BY, { id, revision: await revisionOf('record_requests', id) }, 'other', now)).toBe(true);
      model.waiting.delete(id);
      model.declined.set(id, { ...one, at: now });
    },
    amend: async () => {
      const [id, one] = anyWaiting() ?? [];
      if (id === undefined || one === undefined) return;
      const sent = rewritten(one.owner, one.sent);
      expect(await amendRequest(db, BY, { id, revision: await revisionOf('record_requests', id) }, sent.content, now)).toMatchObject({ amended: {} });
      bind(sent, id);
      model.waiting.set(id, { ...one, sent });
    },
    'fix by the admin': async () => {
      const [id, one] = anyRecord() ?? [];
      if (id === undefined || one === undefined) return;
      const sent = rewritten(one.owner, one.sent);
      expect(await fixRecord(env, db, BY, { id, revision: await revisionOf('records', id) }, sent.content, now)).toMatchObject({ fixed: {} });
      bind(sent, id);
      setRecord(id, { sent, fixes: one.fixes + 1, behind: false });
      const asked = model.waiting.get(id);
      if (asked === undefined) return;
      model.waiting.delete(id);
      model.declined.set(id, { ...asked, at: now });
    },
    'approve what is not waiting': async () => {
      const id = pick([...requests]);
      if (id === undefined) return;
      const revision = await revisionOf('record_requests', id);
      for (const other of new Set([1, revision - 1, revision + 1, ...(looked.get(id)?.keys() ?? [])])) if (other !== revision || model.declined.has(id)) expect(await approve(db, id, other, now)).toBe(false);
    },
    fix: async () => {
      const [id, one] = anyRecord(({ owner, due }) => active(owner) && due === null) ?? [];
      if (id === undefined || one === undefined || model.waiting.has(id) || model.declined.has(id)) return;
      const sent = fresh(one.owner);
      const answer = await sendFix(db, accountOf(one.owner), freshKey(), { id, revision: await revisionOf('records', id) }, sent, now);
      if (typeof answer === 'object' && 'refused' in answer) {
        expect(answer.refused).toBe('full');
        return;
      }
      expect(answer).toMatchObject({ sent: { id } });
      bind(sent, id);
      model.waiting.set(id, { owner: one.owner, sent, fixes: true });
    },
    add: async () => {
      const [id, one] = anyRecord(({ owner, due, hidden }) => active(owner) && due === null && !hidden) ?? [];
      if (id === undefined || one === undefined || model.waiting.has(id)) return;
      const shows = summaryIn(one.sent.content).shows;
      const lacks = PUBLISH_ITEMS.filter((part) => !shows[part] && !(part === 'artifacts' && one.sent.content.team === null));
      const part = pick(lacks);
      if (part === undefined) return;
      const more = fresh(one.owner, [part]);
      const { content } = one.sent;
      const sent: SentContent = {
        content: joinContent({
          ...splitContent(content),
          extras: { ...splitContent(content).extras, ...Object.fromEntries(Object.entries(splitContent(more.content).extras).filter(([, value]) => value !== null)) },
        }),
        route: more.route ?? one.sent.route,
      };
      bind(more, id);
      const answer = await addParts(db, accountOf(one.owner), { id, revision: await revisionOf('records', id) }, sent, now);
      expect(answer).toMatchObject({ added: {} });
      // 中身の変わった時刻が進むので、行われなかった直しの記録より、新しくなる。
      setRecord(id, { sent, behind: false });
    },
    narrow: async () => {
      const [id, one] = anyRecord((one) => own(one.owner)) ?? [];
      if (id === undefined || one === undefined) return;
      const parts = RECORD_PARTS.filter(() => random() < 0.4);
      expect(await narrowRecord(env, db, accountOf(one.owner), id, parts, now)).toMatchObject({ narrowed: {} });
      const shows = summaryIn(one.sent.content).shows;
      const some = parts.some((part) => shows[part]);
      setRecord(id, { sent: without(one.sent, parts), narrows: one.narrows + (some ? 1 : 0), behind: one.behind && (one.hidden || !some) });
      const [asked, declined] = [model.waiting.get(id), model.declined.get(id)];
      if (asked !== undefined) model.waiting.set(id, { ...asked, sent: without(asked.sent, parts) });
      if (declined !== undefined) model.declined.set(id, { ...declined, sent: without(declined.sent, parts) });
    },
    drop: async () => {
      const [id, one] = anyRecord((one) => own(one.owner)) ?? [];
      if (id === undefined || one === undefined) return;
      const due = one.due ?? now + DROP_WAIT_MS;
      expect(await dropRecord(env, db, accountOf(one.owner), id, now)).toMatchObject({ dropped: { dueAt: due } });
      setRecord(id, { due });
    },
    return: async () => {
      const [id, one] = anyRecord(({ due, owner }) => due !== null && own(owner)) ?? [];
      if (id === undefined || one === undefined) return;
      expect(await returnRecord(env, db, accountOf(one.owner), id, now)).toBe(true);
      setRecord(id, { due: null });
    },
    // 取り下げると戻すを、同じ瞬間に、続けて押す（時計は、少し戻ることもある）。
    'drop and return': async () => {
      const [id, one] = anyRecord((one) => own(one.owner)) ?? [];
      if (id === undefined || one === undefined) return;
      let { due } = one;
      for (let times = 2 + below(3); times > 0; times--) {
        const at = now - below(4);
        if (due === null) {
          due = at + DROP_WAIT_MS;
          expect(await dropRecord(env, db, accountOf(one.owner), id, at)).toMatchObject({ dropped: { dueAt: due } });
        } else {
          due = null;
          expect(await returnRecord(env, db, accountOf(one.owner), id, at)).toBe(true);
        }
      }
      setRecord(id, { due });
    },
    // 1件を隠す。同じ人の、ほかの記録も、続けて隠すことも。
    hide: async () => {
      const [id, one] = anyRecord() ?? [];
      if (id === undefined || one === undefined) return;
      await turn(id, true, now);
      const [other] = anyRecord((another) => another.owner === one.owner && !another.hidden) ?? [];
      if (other !== undefined && random() < 0.6) await turn(other, true, now);
    },
    show: async () => {
      const [id] = anyRecord(({ hidden }) => hidden) ?? [];
      if (id !== undefined) await turn(id, false, now);
    },
    // 隠すと見せるを、同じ瞬間に、続けて押す（時計は、少し戻ることもある）。
    'hide and show': async () => {
      const [id, one] = anyRecord() ?? [];
      if (id === undefined || one === undefined) return;
      let { hidden } = one;
      for (let times = 2 + below(3); times > 0; times--) await turn(id, (hidden = !hidden), now - below(4));
    },
    'erase by the admin': async () => {
      const [id] = anyRecord() ?? [];
      if (id === undefined) return;
      expect(await eraseRecord(env, db, BY, id, now)).toStrictEqual({ erased: true });
      forgetRecord(id);
    },
    // speedrun.com の人の記録を、全部消す。そのまま、1日に1回の段まで進むことも。
    'erase someone outside': async () => {
      const owner = anyRecord((one) => model.people[one.owner]?.outside === true)?.[1].owner;
      if (owner === undefined) return;
      for (const id of [...model.records].filter(([, one]) => one.owner === owner).map(([kept]) => kept)) {
        expect(await eraseRecord(env, db, BY, id, now)).toStrictEqual({ erased: true });
        forgetRecord(id);
      }
      if (random() < 0.5) return;
      now = Math.floor(now / DAY_MS + 1) * DAY_MS + DAILY_HOUR * HOUR;
      await tick();
    },
    // 見える記録のある人を、先に選ぶ（予約と、その取り消しで、一覧が変わる）。
    leave: async () => {
      const seen = [...model.records.values()].filter(seenBy);
      const owner = pick(seen)?.owner ?? anyone();
      if (!active(owner)) return;
      if (seen.length > 0) count('leave while seen');
      await leave(owner);
    },
    stay: async () => {
      const back = [...model.records.values()].filter((one) => present(one.owner) && !open(one.owner) && one.due === null && !one.hidden);
      const owner = pick(back)?.owner ?? anyone();
      if (!present(owner) || open(owner)) return;
      if (back.length > 0) count('stay and be seen');
      // 番号の外れた人・止められた人の予約は、管理者が取り消す。
      expect(await (own(owner) ? cancelWithdrawal(OPEN, db, accountOf(owner), now) : cancelWithdrawalOf(OPEN, db, BY, model.people[owner]?.account ?? '', now))).toBe(true);
      setPerson(owner, { leaves: null });
    },
    tick: async () => {
      await tick();
      await point(false);
    },
    'much later': async () => {
      now += (pick([1, 3, 8]) ?? 1) * DAY_MS;
      await tick();
    },
    'take a copy': async () => {
      const taken = await takeNow(OPEN, BY, now);
      if ('takenAt' in taken) await point(true);
    },
    'go back': () => goBack(),
    // 1人の記録か名前を、管理者が変えて、その少し前へ戻す。見える記録が無ければ、先に作る。
    'correct and go back': async () => {
      for (let tries = 0; tries < 4 && ![...model.records.values()].some(seenBy); tries++) for (const what of ['name', 'send', 'approve']) await operations[what]?.();
      await operations[random() < 0.3 ? 'take a copy' : 'tick']?.();
      now += 1 + below(HOUR);
      if (random() < 0.6) {
        await operations['rename by the admin']?.();
      } else {
        // 2件以上が見えるようにしてから、まとめて隠す。
        const owner = someone();
        const discordId = model.people[owner]?.discord;
        for (let tries = 0; tries < 3 && open(owner) && [...model.records.values()].filter((one) => one.owner === owner && seenBy(one)).length < 2; tries++) await place(discordId);
        await hideAll(owner);
        if (random() < 0.5) await hideAll(pick([...model.records.values()].filter((one) => one.owner !== owner && seenBy(one)))?.owner ?? owner);
      }
      if (random() < 0.3) await operations['send']?.();
      now += 1 + below(HOUR);
      await goBack(1);
    },
    // 席を作り、そのあとに、本人が来る（断られる・許可を取り消されることも）・席を消す・ほかの席を作ってから、少し前へ戻す。
    'change seats and go back': async () => {
      for (const discordId of numbers) if (holder(discordId) < 0) await place(discordId);
      await operations[random() < 0.3 ? 'take a copy' : 'tick']?.();
      now += 1 + below(HOUR);
      if (random() < 0.3) await operations['erase a seat']?.();
      for (const owner of [...model.people.keys()].filter(seated)) {
        if (random() < 0.2) {
          await keepSeat(owner);
          continue;
        }
        // 来たあとに、退会の予約を置くか、断られるか、許可を取り消されるか、番号を外されるか、そのまま。
        const next = pick(['leave', 'refuse', 'revoke', 'detach', 'stay']);
        await comeIn(model.people[owner]?.discord, { refuse: 'approval' as const, revoke: 'token' as const }[next ?? '']);
        if (!active(owner)) continue;
        if (next === 'leave') await leave(owner);
        if (next === 'refuse' || next === 'revoke') await turnAway(owner);
        if (next === 'detach') await detach(owner);
      }
      if (random() < 0.7) for (const discordId of numbers) if (holder(discordId) < 0) await place(discordId);
      now += 1 + below(HOUR);
      await goBack(3);
    },
    // 番号を外し、そのあとに、付ける・止めを外す・もう1度外す・その番号に置いてから、少し前へ戻す。
    'change numbers and go back': async () => {
      if (random() < 0.4) await operations['detach']?.();
      await operations[random() < 0.3 ? 'take a copy' : 'tick']?.();
      const leaver = random() < 0.5 ? pick([...model.people.keys()].filter(active)) : undefined;
      if (leaver !== undefined) {
        // だれかが退会して、消える。その番号を、ほかのアカウントに付けるか、その番号に置く。
        const discordId = model.people[leaver]?.discord;
        await leave(leaver);
        now += WITHDRAW_WAIT_MS + HOUR;
        await tick();
        const out = pick([...model.people.keys()].filter(off));
        if (out !== undefined && random() < 0.5) await attach(out, discordId);
        else await place(discordId);
      }
      for (const what of ['detach', 'attach', 'lift', 'arrive', 'detach']) {
        now += 1 + below(HOUR);
        if (random() < 0.7) await operations[what]?.();
      }
      if (random() < 0.3) for (const discordId of numbers) if (holder(discordId) < 0) await place(discordId);
      now += 1 + below(HOUR);
      await goBack(1);
    },
  };
  const often: Readonly<Record<string, number>> = { place: 9, 'place again': 3, arrive: 8, 'erase a seat': 5, 'turn away': 3, 'change seats and go back': 10, detach: 3, attach: 5, lift: 2, 'change numbers and go back': 5, name: 2, 'rename by the admin': 3, 'hide all by the admin': 1, 'switch the daily limit': 2, 'correct and go back': 4, 'send in turn': 4, send: 6, resend: 2, cancel: 2, approve: 10, 'approve what is not waiting': 1, 'approve what is cancelled': 1, decline: 2, amend: 2, 'fix by the admin': 3, fix: 6, add: 3, narrow: 4, drop: 5, return: 3, 'drop and return': 3, hide: 4, show: 4, 'hide and show': 2, 'erase by the admin': 1, leave: 8, stay: 10, tick: 4, 'much later': 2, 'take a copy': 2, 'go back': 6, 'load runs': 8, 'load one run': 4, 'load runs and go back': 6, 'erase someone outside': 2 };
  const bag = Object.entries(often).flatMap(([what, times]) => Array.from({ length: times }, () => what));

  try {
    for (let i = 0; i < PEOPLE; i++) await operations['name']?.();
    for (let step = 0; step < STEPS; step++) {
      now += 1 + below(2 * HOUR);
      const what = pick(bag) ?? 'tick';
      trail.push(`${now - NOW} ${what}`);
      count(what);
      await operations[what]?.();
      await check();
    }
    // 1日に1回の段も、2度は行うところまで。
    for (let day = 0; day < 2; day++) {
      now = Math.floor(now / DAY_MS + 1) * DAY_MS + DAILY_HOUR * HOUR;
      await tick();
      now += HOUR;
      await tick();
    }
    await check();
    // 記録を消しても、公開したルートの見出しは、本人がいるあいだ、残る（見えない）。同じルートを使う申請が待っていれば、その中にも、名前がある。
    const [left, besides] = [await everything(db), await everything(db, 'public_routes')];
    const inUse = new Set([...model.waiting.values(), ...model.declined.values()].map(({ sent }) => sent.route?.route.name));
    const erased = (id: string | null, word: string): boolean => id !== null && ![model.records, model.waiting, model.declined].some((kept) => kept.has(id)) && word.startsWith('w') && !inUse.has(word);
    // speedrun.com の人は、同じ走者が、また載っていれば、いる。
    const stays = (owner: number): boolean => present(owner) || present(whose(null, runnerOutside.get(owner) ?? ''));
    const remains = words.filter(({ word, owner, id }) => (stays(owner) ? erased(id, word) && besides.includes(word) : left.includes(word)));
    expect(remains).toStrictEqual([]);
    // 記録の無い、speedrun.com の人の走者は、残らない（名前も）。
    const names = [...namesOutside].flatMap(([runner, all]) => (present(whose(null, runner)) ? [] : [...all]));
    expect(names.filter((name) => left.includes(name))).toStrictEqual([]);
    if (names.length > 0) count('a name from outside is gone');
  } catch (error) {
    throw new Error(`種 ${seed}：\n${trail.slice(-25).join('\n')}\n${String((error as Error).message)}`, { cause: error });
  }
  return done;
}

test(
  `でたらめな操作を ${STEPS} 回ずつ、${RUNS} とおり：見えてよいものだけが見え、一覧も同じで、待っている申請だけが承認でき、消したものは残らない`,
  async () => {
    const total: Record<string, number> = {};
    for (let seed = 1; seed <= RUNS; seed++) for (const [what, n] of Object.entries(await run(seed))) total[what] = (total[what] ?? 0) + n;
    // 見方が、空振りしていない（どの戻し方も、見える記録のある人の退会の予約と、その取り消しも、通っている）。
    for (const how of ['ready', 'copy', 'old', 'none']) expect(total[`back ${how}`] ?? 0, how).toBeGreaterThan(0);
    // 1人に隠した記録が2件以上ある・隠した記録のある人が2人以上いる・席がある・席の人が来た、の、どれも、出ている。
    const seats = ['with a seat', 'a new seat', 'a seat again', 'place twice', 'place legacy', 'place dateless', 'place link', 'place teamless', 'place withdrawing', 'place no-name', 'come without a seat', 'come to a seat approval', 'come to a seat token', 'come to a seat open'];
    const seatsBack = ['a seat is erased', 'erase a seat in-use', 'a seat stays', 'a seat returns', 'a person is lost', 'came, then back to a seat ready', 'came, then back to a seat none', 'left, then back to a seat none', 'an application is refused', 'an admission is taken back', 'a seat is not turned away', 'revoked, then back to a seat none'];
    const moved = ['a number is detached', 'detach twice at once', 'detach detached', 'detach seat', 'detach changed', 'a number is attached', 'the former number is attached', 'attach taken', 'attach seat', 'attach suspended', 'attach not-detached', 'a stop is lifted', 'come with a stopped number', 'come with a former number', 'with a detached account', 'a request of a detached account waits', 'place suspended'];
    const movedBack = ['detached again', 'detached, though it was attached', 'detached, then back to a seat none', 'the number of someone who left ready'];
    const outside = ['a run is placed', 'a run is passed over', 'a run is left: held', 'a run is left: twin', 'a run is left: cut', 'one run is placed', 'one run is placed though it was cut', 'one run is refused: held', 'one run is refused: erased', 'a run is lost', 'a hidden run is lost', 'a runner from outside is lost', 'a runner from outside is swept', 'a name from outside is gone'];
    for (const what of [...outside, ...moved, ...movedBack, 'one with two hidden records', 'two people with hidden records', ...seats, ...seatsBack, 'leave while seen', 'stay and be seen', 'rename by the admin', 'hide all by the admin', 'send today', 'send after another today', 'hide what shows the old name']) expect(total[what] ?? 0, what).toBeGreaterThan(0);
  },
  240_000,
);
