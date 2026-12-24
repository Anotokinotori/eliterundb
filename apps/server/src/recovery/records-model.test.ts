import { DAY_MS, joinContent, PUBLISH_ITEMS, RECORD_PARTS, type RecordContent, type RecordPart, recordSummary, type RunnerName, splitContent, withoutParts } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import { isDeepStrictEqual } from 'node:util';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { cancelWithdrawal, requestWithdrawal, WITHDRAW_WAIT_MS } from '../account/withdrawal.ts';
import { QUIET_WATCH } from '../catalog/fake-source.ts';
import type { Admin } from '../login/admin.ts';
import type { Insider } from '../login/admit.ts';
import { contentOf, type ContentRow } from '../records/content.ts';
import { approve, contentLike, everything, forgetRecords, freshKey, NOW, personOf, routeLike } from '../records/fake-records.ts';
import { nameRunner } from '../records/names.ts';
import { addParts, DROP_WAIT_MS, dropRecord, narrowRecord, returnRecord } from '../records/published.ts';
import { cancelRequest, resend, type SentContent, sendFix, sendRecord } from '../records/requests.ts';
import { shownRecord, shownRoute, shownRunner } from '../records/shown.ts';
import { DAILY_HOUR, runScheduled, type ScheduledBindings } from '../scheduled.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { BACKUPS_BY_HAND, listBackups } from './backups.ts';
import { dropCut, mustNote } from './cuts.ts';
import { forgetBackups } from './fake-backups.ts';
import { forgetCuts, restore, snapshot, type Snapshot } from './fake-cuts.ts';
import { type Applied, reapplyCuts } from './reapply.ts';
import { prepareRollback, restoreBackup, takeNow } from './restore.ts';

// 公開する記録の操作を、でたらめに並べる（種を決めて、回す。DK-0128）。3人が、名前を決める・申請する・出し直す・取り消す・直す申請を出す・
// 足す・狭める・取り下げる・戻す（同じ瞬間に、続けて押すことも）・退会の予約を置く・取り消す。管理者が、承認する・隠す・見せる（隠すと見せるの
// 口は、まだ無いので、作り物）。
// 時刻で動く処理が動き、共有のデータを、前の時点に戻す（支度をして巻き戻す・手で取った写しから戻す・古い写ししか無い・写しが無い）。
//
// 操作のたびに、別に持った模型（だれの・どの記録が・どの中身で、見えてよいか）と、だれにでも返す読み方の答えの全部を、比べる：
// ① 見えてよいものだけが見える。見えるはずのものは、見える（中身・名前・ルートも、同じ）。
// ② 申請は、模型の、待っている申請と同じ。取り消したもの・出し直す前のものは、承認できない。
// ③ 終わりに、2日のあいだ動かすと、退会した人・消した記録の中身は、共有のデータの、どの表にも無い（公開したルートの見出しは、本人が退会するまで、残る）。
// 古い写しから足し直したときだけは、①②を「模型の中にあるものだけ」で見て、足し直されたとおりに、模型を合わせる。

const RUNS = 12;
const STEPS = 45;
const PEOPLE = 3;

const db: SharedDb = env.DB;
const BY = { account: 'acc-admin' } as Admin;
const HOUR = 60 * 60 * 1000;
const OPEN: ScheduledBindings = { DB: env.DB, USER: env.USER, CUTS: env.CUTS, BACKUPS: env.BACKUPS, ...QUIET_WATCH };
const HALTED = { ...OPEN, HALT: 'site' };

type Person = { readonly name: string | null; readonly runner: string | null; readonly leaves: number | null; readonly gone: boolean };
type Kept = {
  readonly owner: number;
  readonly sent: SentContent;
  /** 取り下げたなら、消す時刻。 */
  readonly due: number | null;
  readonly hidden: boolean;
  /** 狭めた回数・今までに承認した直しの数。 */
  readonly narrows: number;
  readonly fixes: number;
  /** 承認した直しの中身が、行に入っていない（前の時点に戻った・承認が効かなかった）。 */
  readonly behind: boolean;
};
type Waiting = { readonly owner: number; readonly sent: SentContent; readonly fixes: boolean };
/** 見えてよいものの、全部。`records` は、掲載した記録（消したものは、無い）。`waiting` は、待っている申請。 */
type Model = { readonly people: Person[]; readonly records: Map<string, Kept>; readonly waiting: Map<string, Waiting> };
const copied = ({ people, records, waiting }: Model): Model => ({ people: [...people], records: new Map(records), waiting: new Map(waiting) });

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
  for (const table of ['admin_log', 'pulse', 'suspensions']) await db.prepare(`DELETE FROM ${table}`).run();
  await forgetCuts();
  await forgetBackups();
  const accounts: Insider[] = [];
  for (let i = 0; i < PEOPLE; i++) accounts.push(await personOf(db, `acc-${seed}-${i}`, `discord-${seed}-${i}`));
  const accountOf = (owner: number): Insider => accounts[owner] as Insider;

  let now = NOW;
  let serial = 0;
  let model: Model = { people: accounts.map(() => ({ name: null, runner: null, leaves: null, gone: false })), records: new Map(), waiting: new Map() };
  /** 今までに出てきた、番号の全部。 */
  const [records, requests, runners, versions] = [new Set<string>(), new Set<string>(), new Set<string>(), new Set<string>()];
  /** 今までに使った、名前と中身の、見分ける言葉（持ち主と、記録の番号）。 */
  const words: { readonly word: string; readonly owner: number; readonly id: string | null }[] = [];
  let points: { readonly at: number; readonly rows: Snapshot; readonly model: Model; readonly copy: boolean }[] = [];
  const done: Record<string, number> = {};
  const trail: string[] = [];
  const count = (what: string) => void (done[what] = (done[what] ?? 0) + 1);

  const present = (owner: number): boolean => model.people[owner]?.gone === false;
  const active = (owner: number): boolean => present(owner) && model.people[owner]?.leaves === null;
  const setPerson = (owner: number, change: Partial<Person>) => void (model.people[owner] = { ...(model.people[owner] as Person), ...change });
  const setRecord = (id: string, change: Partial<Kept>) => void model.records.set(id, { ...(model.records.get(id) as Kept), ...change });
  const seenBy = ({ owner, due, hidden }: Kept): boolean => active(owner) && due === null && !hidden;

  /** 新しい中身。どの部分があるかは、でたらめ。言葉・数・動画・ルートは、ほかの中身と、重ならない。 */
  const fresh = (owner: number, parts: readonly RecordPart[] = RECORD_PARTS.filter(() => random() < 0.6)): SentContent => {
    const n = (serial += 1);
    const word = `w${seed}x${n}z`;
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
  /** 言葉を、記録の番号に結ぶ。 */
  const bind = (sent: SentContent, id: string) => {
    for (const [i, one] of words.entries()) if (one.id === null && (sent.content.description === one.word || sent.content.tsurumi?.cycle === one.word || sent.route?.route.name === one.word)) words[i] = { ...one, id };
  };

  const answers = async () => {
    const seen = { records: new Map<string, unknown>(), runners: new Map<string, unknown>(), routes: new Map<string, unknown>() };
    await Promise.all([
      ...[...records].map(async (id) => {
        const one = await shownRecord(db, id);
        if (one !== null) seen.records.set(id, { content: one.content, runners: one.runners });
      }),
      ...[...runners].map(async (id) => {
        const one = await shownRunner(db, id);
        if (one !== null) seen.runners.set(id, { name: one.name, records: Object.fromEntries(one.records.map((row) => [row.id, row.summary])) });
      }),
      ...[...versions].map(async (id) => {
        const one = await shownRoute(db, id);
        if (one !== null) seen.routes.set(id, { runner: one.runner.id, stops: one.version.stops });
      }),
    ]);
    return seen;
  };
  const expected = () => {
    const seen = { records: new Map<string, unknown>(), runners: new Map<string, { name: unknown; records: Record<string, unknown> }>(), routes: new Map<string, unknown>() };
    for (const [id, one] of model.records) {
      if (!seenBy(one)) continue;
      const person = model.people[one.owner] as Person;
      const name = nameOf(person.name ?? '');
      const runner = person.runner ?? '';
      seen.records.set(id, { content: one.sent.content, runners: [{ id: runner, name }] });
      const page = seen.runners.get(runner) ?? { name, records: {} };
      seen.runners.set(runner, { ...page, records: { ...page.records, [id]: summaryIn(one.sent.content) } });
      if (one.sent.route !== null) seen.routes.set(one.sent.route.version.id, { runner, stops: one.sent.route.version.stops });
    }
    return seen;
  };
  const sorted = <T>(map: ReadonlyMap<string, T>) => Object.fromEntries([...map].sort(([a], [b]) => (a < b ? -1 : 1)));
  type RequestRow = ContentRow & { id: string; fixes: string | null; account_id: string; route: string | null; revision: number };
  const waitingRows = async () => (await db.prepare(`SELECT id, fixes, account_id, core, extras, description, link, route, revision FROM record_requests`).all<RequestRow>()).results;
  const sentOf = (row: RequestRow): SentContent => ({ content: contentOf(row), route: row.route === null ? null : (JSON.parse(row.route) as SentContent['route']) });

  /** 模型と、答えの全部を比べる。 */
  const check = async () => {
    const [seen, wanted] = [await answers(), expected()];
    expect(sorted(seen.records)).toStrictEqual(sorted(wanted.records));
    expect(sorted(seen.runners)).toStrictEqual(sorted(wanted.runners));
    expect(sorted(seen.routes)).toStrictEqual(sorted(wanted.routes));
    // 見えない記録も：消したものは、行ごと無い（本人が、戻せない）。
    const kept = (await db.prepare(`SELECT s.record_id AS id, n.account_id AS account FROM record_runners AS s JOIN runners AS n ON n.id = s.runner_id`).all<{ id: string; account: string }>()).results;
    const theirs = kept.filter(({ account }) => present(accounts.findIndex(({ id }) => id === account))).map(({ id }) => id);
    expect(new Set(theirs)).toStrictEqual(new Set([...model.records].filter(([, one]) => present(one.owner)).map(([id]) => id)));
    // 消し始めた人の申請は、だれも承認できないまま、次の回で消える（行は、残っていてよい）。
    const waiting = new Map((await waitingRows()).filter((row) => present(accounts.findIndex(({ id }) => id === row.account_id))).map((row) => [row.id, { fixes: row.fixes !== null, sent: sentOf(row) }]));
    expect(sorted(waiting)).toStrictEqual(sorted(new Map([...model.waiting].map(([id, one]) => [id, { fixes: one.fixes, sent: one.sent }]))));
  };

  /** 期限の来た記録と人が、消える。 */
  const tick = async () => {
    await runScheduled(OPEN, now);
    for (const [owner, person] of model.people.entries()) if (person.leaves !== null && person.leaves <= now) erasePerson(owner);
    for (const [id, one] of model.records) if (one.due !== null && one.due <= now) eraseRecord(id);
  };
  const eraseRecord = (id: string) => {
    model.records.delete(id);
    if (model.waiting.get(id)?.fixes === true) model.waiting.delete(id);
  };
  const erasePerson = (owner: number) => {
    setPerson(owner, { gone: true, name: null, runner: null });
    for (const [id, one] of model.records) if (one.owner === owner) model.records.delete(id);
    for (const [id, one] of model.waiting) if (one.owner === owner) model.waiting.delete(id);
  };
  const point = async (copy: boolean) => void points.push({ at: now, rows: await snapshot(db), model: copied(model), copy });

  /** 前の時点 `then` に戻して、当て直したあとの、模型。`how`：支度の写しがある・写しが無い。 */
  const wentBack = (then: Model, how: 'ready' | 'none'): Model => {
    const next: Model = { people: [], records: new Map(), waiting: new Map() };
    for (const [owner, person] of model.people.entries()) {
      const old = then.people[owner] as Person;
      const named = how === 'ready' ? person : { ...person, name: old.name, runner: old.runner };
      next.people.push(person.gone ? person : { ...named, leaves: person.leaves === null ? null : Math.max(person.leaves, now + WITHDRAW_WAIT_MS) });
    }
    const gone = (owner: number): boolean => next.people[owner]?.gone === true;
    for (const [id, old] of then.records) {
      const one = model.records.get(id);
      if (one === undefined || gone(old.owner)) continue;
      const behind = one.fixes > old.fixes || old.behind;
      next.records.set(id, {
        ...one,
        sent: one.narrows > old.narrows ? without(old.sent, RECORD_PARTS) : old.sent,
        due: one.due === null ? null : Math.max(old.due ?? 0, now + DROP_WAIT_MS),
        hidden: old.hidden || one.hidden || behind,
        behind,
      });
    }
    if (how === 'none') return next;
    for (const [id, one] of model.waiting) if (!one.fixes || next.records.has(id)) next.waiting.set(id, one);
    for (const [id, one] of model.records) {
      if (gone(one.owner)) continue;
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
    const rows = (await db.prepare(`SELECT * FROM records`).all<ContentRow & { id: string; hidden_at: number | null; dropped_at: number | null; due_at: number | null }>()).results;
    const routes = new Map([...before.records.values(), ...before.waiting.values()].flatMap(({ sent }) => (sent.route === null ? [] : [[sent.route.version.id, sent.route] as const])));
    const next: Model = { people: [], records: new Map(), waiting: new Map() };
    const named = (await db.prepare(`SELECT id, account_id, ja FROM runners`).all<{ id: string; account_id: string | null; ja: string }>()).results;
    for (const [owner, person] of before.people.entries()) {
      const runner = named.find((one) => one.account_id === accountOf(owner).id);
      if (person.gone) expect(runner).toBeUndefined();
      next.people.push({ ...person, name: runner?.ja ?? null, runner: runner?.id ?? null, leaves: person.leaves === null ? null : Math.max(person.leaves, now + WITHDRAW_WAIT_MS) });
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
      next.records.set(row.id, { ...one, sent: { content, route: content.route === null ? null : (routes.get(content.route.version) ?? null) }, due: row.due_at, hidden: row.hidden_at !== null, behind: one.behind || !within(content, one.sent.content) });
    }
    for (const row of await waitingRows()) {
      const one = before.records.get(row.id);
      if (one === undefined) throw new Error(`a request came back: ${row.id}`);
      if (next.people[one.owner]?.gone === true) continue;
      expect([one.due, row.fixes === null && one.hidden]).toStrictEqual([row.fixes === null ? null : one.due, false]);
      expect(within(contentOf(row), one.sent.content)).toBe(true);
      next.waiting.set(row.id, { owner: one.owner, sent: sentOf(row), fixes: row.fixes !== null });
    }
    model = next;
  };

  /** 前の時点へ戻して、当て直す。 */
  const goBack = async () => {
    points = points.filter(({ at }) => at > now - 25 * DAY_MS);
    // 手で取った写しが、もう上限まであれば、支度ができない（断る）。写しの無い戻し方にする（写しの入れ物は、空になる）。
    const full = (await listBackups(env, BY, now)).backups.filter(({ byHand }) => byHand).length >= BACKUPS_BY_HAND;
    const how = full ? 'none' : (pick(['ready', 'ready', 'copy', 'old', 'none'] as const) ?? 'ready');
    const to = pick(points.filter(({ copy, at }) => (how !== 'copy' || copy) && at < now));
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
    trail.push(`back ${how} to ${to.at - NOW} ${JSON.stringify(applied)}`);
    if (how === 'old' && applied.requests !== null) await adopt(model);
    else model = wentBack(to.model, applied.requests === null ? 'none' : 'ready');
    points = points.filter(({ at, copy }) => at <= to.at && (how !== 'none' || !copy));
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
  const anyRecord = (keep: (one: Kept) => boolean = () => true) => pick([...model.records].filter(([, one]) => present(one.owner) && keep(one)));
  const anyWaiting = (keep: (one: Waiting) => boolean = () => true) => pick([...model.waiting].filter(([, one]) => present(one.owner) && keep(one)));

  const operations: Record<string, () => Promise<void>> = {
    name: async () => {
      const owner = below(PEOPLE);
      if (!active(owner)) return;
      const word = `n${seed}x${(serial += 1)}z`;
      words.push({ word, owner, id: null });
      const { id } = await nameRunner(db, accountOf(owner), nameOf(word), now);
      runners.add(id);
      setPerson(owner, { name: word, runner: id });
    },
    send: async () => {
      const owner = below(PEOPLE);
      if (!active(owner)) return;
      const sent = fresh(owner);
      const answer = await sendRecord(db, accountOf(owner), freshKey(), sent, now);
      if (!('sent' in answer)) {
        expect(answer.refused).toBe(model.people[owner]?.name === null ? 'no-name' : 'full');
        return;
      }
      expect(model.people[owner]?.name).not.toBeNull();
      const { id } = answer.sent;
      records.add(id);
      requests.add(id);
      bind(sent, id);
      model.waiting.set(id, { owner, sent, fixes: false });
    },
    resend: async () => {
      const [id, one] = anyWaiting(({ owner }) => active(owner)) ?? [];
      if (id === undefined || one === undefined) return;
      const sent = fresh(one.owner);
      const answer = await resend(db, accountOf(one.owner), { id, revision: await revisionOf('record_requests', id) }, sent, now);
      expect(answer).toMatchObject({ sent: { id } });
      bind(sent, id);
      model.waiting.set(id, { ...one, sent });
    },
    cancel: async () => {
      const [id, one] = anyWaiting() ?? [];
      if (id === undefined || one === undefined) return;
      expect(await cancelRequest(db, accountOf(one.owner), id)).toBe(true);
      model.waiting.delete(id);
    },
    approve: async () => {
      const [id, one] = anyWaiting() ?? [];
      if (id === undefined || one === undefined) return;
      if (one.fixes) await mustNote(env, [{ kind: 'record-fix', id, at: now, until: null }]);
      const kept = model.records.get(id);
      const approved = await approve(db, id, await revisionOf('record_requests', id), now);
      expect(approved).toBe(active(one.owner));
      if (one.fixes && kept !== undefined) setRecord(id, { fixes: kept.fixes + 1, behind: !approved });
      if (!approved) return;
      model.waiting.delete(id);
      if (kept === undefined) model.records.set(id, { owner: one.owner, sent: one.sent, due: null, hidden: false, narrows: 0, fixes: 0, behind: false });
      else setRecord(id, { sent: one.sent });
    },
    'approve what is not waiting': async () => {
      const id = pick([...requests]);
      if (id === undefined) return;
      const revision = await revisionOf('record_requests', id);
      for (const other of new Set([1, 2, revision - 1, revision + 1])) if (other !== revision) expect(await approve(db, id, other, now)).toBe(false);
    },
    fix: async () => {
      const [id, one] = anyRecord(({ owner, due }) => active(owner) && due === null) ?? [];
      if (id === undefined || one === undefined || model.waiting.has(id)) return;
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
      const lacks = PUBLISH_ITEMS.filter((part) => !shows[part]);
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
      setRecord(id, { sent });
    },
    narrow: async () => {
      const [id, one] = anyRecord() ?? [];
      if (id === undefined || one === undefined) return;
      const parts = RECORD_PARTS.filter(() => random() < 0.4);
      expect(await narrowRecord(env, db, accountOf(one.owner), id, parts, now)).toMatchObject({ narrowed: {} });
      const shows = summaryIn(one.sent.content).shows;
      setRecord(id, { sent: without(one.sent, parts), narrows: one.narrows + (parts.some((part) => shows[part]) ? 1 : 0) });
      const asked = model.waiting.get(id);
      if (asked !== undefined) model.waiting.set(id, { ...asked, sent: without(asked.sent, parts) });
    },
    drop: async () => {
      const [id, one] = anyRecord() ?? [];
      if (id === undefined || one === undefined) return;
      const due = one.due ?? now + DROP_WAIT_MS;
      expect(await dropRecord(env, db, accountOf(one.owner), id, now)).toMatchObject({ dropped: { dueAt: due } });
      setRecord(id, { due });
    },
    return: async () => {
      const [id, one] = anyRecord(({ due }) => due !== null) ?? [];
      if (id === undefined || one === undefined) return;
      expect(await returnRecord(env, db, accountOf(one.owner), id, now)).toBe(true);
      setRecord(id, { due: null });
    },
    // 取り下げると戻すを、同じ瞬間に、続けて押す（時計は、少し戻ることもある）。
    'drop and return': async () => {
      const [id, one] = anyRecord() ?? [];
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
    hide: async () => {
      const [id] = anyRecord() ?? [];
      if (id === undefined) return;
      await mustNote(env, [{ kind: 'record-hide', id, at: now, until: null }]);
      await db.prepare(`UPDATE records SET hidden_at = ?2 WHERE id = ?1`).bind(id, now).run();
      setRecord(id, { hidden: true });
    },
    show: async () => {
      // 直したあとの中身が、まだ入っていない記録は、見せない。
      const [id] = pick([...model.records].filter(([, { owner, hidden, behind }]) => present(owner) && hidden && !behind)) ?? [];
      if (id === undefined) return;
      await db.prepare(`UPDATE records SET hidden_at = NULL WHERE id = ?1`).bind(id).run();
      await dropCut(env, 'record-shown', id, now);
      setRecord(id, { hidden: false });
    },
    leave: async () => {
      const owner = below(PEOPLE);
      if (!active(owner)) return;
      await requestWithdrawal(OPEN, db, accountOf(owner), now);
      setPerson(owner, { leaves: now + WITHDRAW_WAIT_MS });
    },
    stay: async () => {
      const owner = below(PEOPLE);
      if (!present(owner) || active(owner)) return;
      expect(await cancelWithdrawal(OPEN, db, accountOf(owner), now)).toBe(true);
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
    'go back': goBack,
  };
  const often: Readonly<Record<string, number>> = { name: 2, send: 8, resend: 2, cancel: 2, approve: 10, 'approve what is not waiting': 1, fix: 6, add: 3, narrow: 4, drop: 5, return: 3, 'drop and return': 3, hide: 3, show: 2, leave: 1, stay: 1, tick: 4, 'much later': 2, 'take a copy': 2, 'go back': 6 };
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
    const inUse = new Set([...model.waiting.values()].map(({ sent }) => sent.route?.route.name));
    const erased = (id: string | null, word: string): boolean => id !== null && !model.records.has(id) && !model.waiting.has(id) && word.startsWith('w') && !inUse.has(word);
    const remains = words.filter(({ word, owner, id }) => (present(owner) ? erased(id, word) && besides.includes(word) : left.includes(word)));
    expect(remains).toStrictEqual([]);
  } catch (error) {
    throw new Error(`種 ${seed}：\n${trail.slice(-25).join('\n')}\n${String((error as Error).message)}`, { cause: error });
  }
  return done;
}

test(
  `でたらめな操作を ${STEPS} 回ずつ、${RUNS} とおり：見えてよいものだけが見え、待っている申請だけが承認でき、消したものは残らない`,
  async () => {
    const total: Record<string, number> = {};
    for (let seed = 1; seed <= RUNS; seed++) for (const [what, n] of Object.entries(await run(seed))) total[what] = (total[what] ?? 0) + n;
    // 見方が、空振りしていない（どの戻し方も、通っている）。
    for (const how of ['ready', 'copy', 'old', 'none']) expect(total[`back ${how}`] ?? 0, how).toBeGreaterThan(0);
  },
  120_000,
);
