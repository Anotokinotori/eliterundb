import type { RecordContent } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { eraseAccount, requestWithdrawal, takeDue, WITHDRAW_WAIT_MS } from '../account/withdrawal.ts';
import { invite } from '../admin/admission.ts';
import { LIST_MAX, listLog } from '../admin/log.ts';
import { suspend } from '../admin/measures.ts';
import { detachNumber } from '../admin/numbers.ts';
import type { Insider } from '../login/admit.ts';
import { listCuts, noteCuts } from '../recovery/cuts.ts';
import { forgetCuts, watchedCuts } from '../recovery/fake-cuts.ts';
import { migrate, type SharedDb, type SharedStatement } from '../shared/db.ts';
import { runnersOf, sweepUnlinked } from './erase.ts';
import { approve, bareLike, breaking, BY, contentLike, everything, forgetRecords, freshKey, nameLike, NOW, personOf, published, racing, routeLike, runnerPerson, sent } from './fake-records.ts';
import { type FakeRun, fakeSrc, runLike, userLike } from './fake-src.ts';
import { eraseRecord, fixRecord, hideRecord, showRecord } from './moderate.ts';
import { nameRunner } from './names.ts';
import { listOwn, readOwn } from './own.ts';
import { eraseSeat, placeRecord } from './place.ts';
import { addParts, dropRecord, narrowRecord, returnRecord } from './published.ts';
import { sendFix } from './requests.ts';
import { readForReview } from './review.ts';
import { hideRecordsOf, listRecordsOf, renameRunner } from './runners.ts';
import { publicBody, shownPage, shownRecord, shownRunner } from './shown.ts';
import { type Linking, linkRunner, listSrcRunners, partRunner } from './src-link.ts';
import { lookAtNext, lookAtRun, placeRun, takeNext } from './src-place.ts';
import { isReadable, type Readable, srcRunOf } from './src-rules.ts';

// speedrun.com の走者を、本人のアカウントに結び付ける・外す（DK-0166）。もとの場所は作り物、共有のデータと、切ったものの記録は、試験の実行環境のもの。

const db: SharedDb = env.DB;
const CUTS = { CUTS: env.CUTS };
const HOUR = 60 * 60 * 1000;
const [T, LATER] = [NOW + HOUR, NOW + 2 * HOUR];
const at = (n: number) => NOW - 2_000 * HOUR + n * HOUR;
/** `person` 番めの人の、`n` 番めの走り。 */
const run = (n: number, person = 1, more: Record<string, unknown> = {}): FakeRun => runLike(n, at(n), { players: { data: [userLike(`u000000${person}`, `Src ${person}`)] }, ...more });
const VIDEO_OF = (n: number) => `vid${String(n).padStart(8, '0')}`;
const readOf = async (one: FakeRun): Promise<Readable> => {
  const read = (await srcRunOf(one))?.read;
  if (read === undefined || !isReadable(read)) throw new Error('unreadable');
  return read;
};
const rows = async (sql: string) => (await db.prepare(sql).all()).results;
/** 並びをそろえる。 */
const inOrder = (a: unknown, b: unknown): number => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1);
const cutsNow = async () => (await listCuts(CUTS)).map(({ kind, id, at: when, other }) => [kind, id, when, ...(other === undefined ? [] : [other])]).sort(inOrder);
const seats = async () => Object.fromEntries((await rows(`SELECT record_id, runner_id FROM record_runners WHERE seat = 0`)).map((row) => [String(row['record_id']), String(row['runner_id'])]));
const runnerIdOf = async (account: string) => String((await rows(`SELECT id FROM runners WHERE account_id = '${account}'`))[0]?.['id']);
const mark = async () => (await rows(`SELECT mark FROM shown_mark`))[0]?.['mark'];
const nameOf = async (record: string) => (await shownRecord(db, record))?.runners[0]?.name ?? null;
const same = async (work: () => Promise<unknown>, answer: unknown, name = ''): Promise<void> => {
  const before = [await everything(db), await rows(`SELECT * FROM accounts`), await listCuts(CUTS)];
  expect(await work(), name).toStrictEqual(answer);
  expect([await everything(db), await rows(`SELECT * FROM accounts`), await listCuts(CUTS)], name).toStrictEqual(before);
};

/** もとの場所の走りを、続きから、全部載せる。 */
async function place(runs: readonly FakeRun[], now = NOW, on: SharedDb = db) {
  const site = fakeSrc([...runs]);
  await db.prepare(`DELETE FROM src_state`).run();
  const looked = await lookAtNext(CUTS, on, BY, site.get, now);
  if ('failure' in looked) throw new Error(looked.failure);
  const taken = await takeNext(CUTS, on, BY, site.get, { stamp: looked.stamp, place: looked.runs.map(({ id }) => id) }, now);
  if (!('placed' in taken)) throw new Error(JSON.stringify(taken));
  return { ...taken, seen: looked.runs };
}
type With = { readonly name?: Linking['name']; readonly now?: number; readonly on?: SharedDb; readonly cuts?: { readonly CUTS: typeof env.CUTS } };
const link = (id: string, to: string | Linking['to'], { name = null, now = T, on = db, cuts = CUTS }: With = {}) => linkRunner(cuts, on, BY, { id, to: typeof to === 'string' ? { accountId: to } : to, name }, now);
const part = (id: string, accountId: string, { now = LATER, on = db, cuts = CUTS }: With = {}) => partRunner(cuts, on, BY, { id, accountId }, now);
/** その Discord の番号の、アカウントの番号（席だけでも）。 */
const accountId = async (discordId: string) => (await db.prepare(`SELECT id FROM accounts WHERE discord_id = ?`).bind(discordId).first<{ id: string }>())?.id ?? null;

let me: Insider;
let mine: string;
/** 人 1 の、走り 1・2 と、その走者。人 2 の、走り 3 と、その走者。 */
let [one, two, three]: Readable[] = [];
let [p, q] = ['', ''];
const r = (read: Readable | undefined): string => String(read?.record);

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  await db.prepare(`DELETE FROM invitations`).run();
  await forgetCuts();
  const runs = [run(1), run(2), run(3, 2)];
  [one, two, three] = await Promise.all(runs.map(readOf));
  [p, q] = [String(one?.runner), String(three?.runner)];
  expect((await place(runs)).left).toStrictEqual([]);
  me = await runnerPerson(db, 'acc-1', 'discord-1', 'Aki');
  mine = await runnerIdOf('acc-1');
});
afterEach(() => {
  vi.restoreAllMocks();
});

const SRC_1 = { ja: 'Src 1', romaji: 'Src 1' };
const RUNNER_1 = () => ({ id: p, name: SRC_1 });

describe('結び付ける', () => {
  test('その走者が載せた記録が、その人の記録になる。名前は、その人の今の名前。出どころと、載せたときの走者は、残る。ほかの走者の記録は、変わらない', async () => {
    const before = await mark();
    expect(await link(p, 'acc-1')).toStrictEqual({ linked: { runner: RUNNER_1(), accountId: 'acc-1', seat: false, owner: { id: mine, name: nameLike('Aki') }, records: 2, hidden: [], waiting: [] } });
    expect(await seats()).toStrictEqual({ [r(one)]: mine, [r(two)]: mine, [r(three)]: q });
    expect(await rows(`SELECT id, linked_to, linked_at FROM runners WHERE account_id IS NULL ORDER BY ja`)).toStrictEqual([{ id: p, linked_to: 'acc-1', linked_at: T }, { id: q, linked_to: null, linked_at: null }]);
    expect(await rows(`SELECT id, placed_as FROM records ORDER BY placed_as = '${q}', id`)).toStrictEqual([...[r(one), r(two)].sort().map((id) => ({ id, placed_as: p })), { id: r(three), placed_as: q }]);
    // だれにでも返す答え：一覧も、走者のページも、替わる（一覧の印も）。
    expect(await mark()).not.toBe(before);
    expect(await shownRecord(db, r(one))).toMatchObject({ runners: [{ id: mine, name: nameLike('Aki') }], source: one?.source });
    const { records } = JSON.parse(publicBody((await shownPage(db, null, 10)).page)) as { records: { id: string; runners: { id: string }[] }[] };
    expect(new Map(records.map((record) => [record.id, record.runners[0]?.id]))).toStrictEqual(new Map([[r(one), mine], [r(two), mine], [r(three), q]]));
    expect(await shownRunner(db, mine)).toMatchObject({ records: [{}, {}] });
    expect(await shownRunner(db, p)).toBeNull();
    expect(await cutsNow()).toStrictEqual([['runner-link', p, T, 'acc-1']]);
    expect((await listLog(db, BY)).entries[0]).toMatchObject({ at: T, action: 'runner-link', accountId: 'acc-1', subject: `runner:${p}` });
  });

  test('本人の一覧に、出どころの付いた記録として入り、結び付いたことが、知らせに出る。あとから載った記録も、知らせに出る', async () => {
    const own = await published(db, me);
    await link(p, 'acc-1');
    const list = await listOwn(db, me, LATER);
    expect(new Map(list.records.map((record) => [record.id, record.source]))).toStrictEqual(new Map<string, unknown>([[own, null], [r(one), one?.source], [r(two), two?.source]]));
    expect(list.notices[0]).toStrictEqual({ id: p, what: 'linked', at: T });
    expect([(await readOwn(db, me, r(one)))?.source, (await readOwn(db, me, own))?.source]).toStrictEqual([one?.source, null]);
    const late = await readOf(run(4));
    expect((await place([run(4)], LATER)).placed).toHaveLength(1);
    expect((await listOwn(db, me, LATER)).notices[0]).toStrictEqual({ id: late.record, what: 'placed', at: LATER });
    await part(p, 'acc-1', { now: LATER + 1 });
    const parted = await listOwn(db, me, LATER + 1);
    expect([parted.records.map(({ id }) => id), parted.notices[0]]).toStrictEqual([[own], { id: p, what: 'parted', at: LATER + 1 }]);
  });

  test('同じ相手へ、もう1度頼まれたら、何も変えずに、同じ答え（番号で指しても・時刻が進んでも・名前を渡しても）', async () => {
    await published(db, me, contentLike({ video: VIDEO_OF(1) }));
    const answer = await link(p, 'acc-1');
    expect(answer).toMatchObject({ linked: { hidden: [r(one)] } });
    await same(() => link(p, 'acc-1', { now: LATER }), answer);
    await same(() => link(p, { discordId: 'discord-1' }, { now: LATER, name: nameLike('Bun') }), answer);
    // 一覧の印も、変わらない（席を、書き直さない）。
    const listed = await mark();
    await link(p, 'acc-1', { now: LATER });
    expect(await mark()).toBe(listed);
  });

  test('替わるのは、出した人（席 0）だけ：一緒に走った人（席 1）は、そのまま', async () => {
    await runnerPerson(db, 'acc-2', 'discord-2', 'Bun');
    const bun = await runnerIdOf('acc-2');
    await db.prepare(`INSERT INTO record_runners (record_id, seat, runner_id) VALUES (?, 1, ?)`).bind(r(one), bun).run();
    const both = async () => (await rows(`SELECT runner_id FROM record_runners WHERE record_id = '${r(one)}' ORDER BY seat`)).map((row) => row['runner_id']);
    await link(p, 'acc-1');
    expect(await both()).toStrictEqual([mine, bun]);
    await part(p, 'acc-1');
    expect(await both()).toStrictEqual([p, bun]);
  });

  test('Discord の番号で指す：アカウントが無ければ、控えにある番号に、席と走者を作る。本人が来たら、そのまま自分の記録', async () => {
    const number = '700000000000000001';
    await same(() => link(p, { discordId: number }, { name: nameLike('Bun') }), { refused: 'not-invited' });
    await invite(db, BY, number, NOW);
    await same(() => link(p, { discordId: number }), { refused: 'no-name' });
    const done = await link(p, { discordId: number }, { name: nameLike('Bun') });
    const account = (await accountId(number)) ?? '';
    expect(done).toMatchObject({ linked: { accountId: account, seat: true, owner: { id: await runnerIdOf(account), name: nameLike('Bun') }, records: 2 } });
    expect(await nameOf(r(one))).toStrictEqual(nameLike('Bun'));
    // 番号が同じ人の席に、もう1人の走者も結び付く。席は、記録があるあいだ、消せない。
    expect(await link(q, { discordId: number })).toMatchObject({ linked: { accountId: account, seat: true, records: 1 } });
    expect(await eraseSeat(CUTS, db, BY, account, LATER)).toStrictEqual({ refused: 'in-use' });
    // 記録が1つも無くなっても、結び付いた走者のある席は、消せない。
    await db.prepare(`DELETE FROM records`).run();
    expect(await eraseSeat(CUTS, db, BY, account, LATER)).toStrictEqual({ refused: 'in-use' });
    for (const id of [p, q]) expect(await part(id, account)).toHaveProperty('parted');
    expect(await eraseSeat(CUTS, db, BY, account, LATER)).toStrictEqual({ erased: true });
  });

  test('名前をまだ決めていない人：渡された名前で決まる（前からある名前は、変わらない）。その名前は、本人が、あとで決めたのと同じに変えられる', async () => {
    const fresh = await personOf(db, 'acc-2', 'discord-2');
    await same(() => link(p, 'acc-2'), { refused: 'no-name' });
    expect(await link(p, 'acc-2', { name: nameLike('Bun') })).toMatchObject({ linked: { owner: { name: nameLike('Bun') } } });
    expect(await link(q, 'acc-1', { name: nameLike('Bun') })).toMatchObject({ linked: { owner: { name: nameLike('Aki') } } });
    expect(await nameRunner(db, fresh, nameLike('Mine'), LATER)).toMatchObject({ runner: { name: nameLike('Mine') } });
    expect(await nameOf(r(one))).toStrictEqual(nameLike('Mine'));
  });

  test('断る訳を、言い分ける。どれも、何も変えない（切ったものの記録も）', async () => {
    const name = nameLike('Bun');
    const other = await runnerPerson(db, 'acc-2', '700000000000000002', 'Cho');
    await same(() => link('none', 'acc-1'), { refused: 'gone' });
    await same(() => link(mine, 'acc-2'), { refused: 'gone' }, 'アカウントのある走者');
    await same(() => link(p, 'acc-none', { name }), { refused: 'no-account' });
    await link(q, 'acc-1');
    await same(() => link(q, 'acc-2', { now: LATER }), { refused: 'linked', accountId: 'acc-1' });
    // 結び付かなければ、控えだけの番号に、席も作らない。
    await invite(db, BY, '700000000000000008', NOW);
    await same(() => link(q, { discordId: '700000000000000008' }, { name, now: LATER }), { refused: 'linked', accountId: 'acc-1' });
    // 止められている：アカウントでも、控えだけの番号でも。
    await invite(db, BY, '700000000000000009', NOW);
    for (const number of ['700000000000000002', '700000000000000009']) await suspend(CUTS, db, BY, number, LATER, NOW);
    for (const to of ['acc-2', { discordId: '700000000000000002' }, { discordId: '700000000000000009' }]) await same(() => link(p, to, { name }), { refused: 'suspended' }, JSON.stringify(to));
    // 期限が過ぎれば、結び付く。
    expect(await link(p, 'acc-2', { now: LATER })).toHaveProperty('linked');
    await part(p, 'acc-2', { now: LATER + 1 });
    await requestWithdrawal(CUTS, db, other, LATER);
    await same(() => link(p, 'acc-2', { now: LATER + 2 }), { refused: 'withdrawing' });
    await takeDue(db, LATER + WITHDRAW_WAIT_MS);
    await same(() => link(p, 'acc-2', { now: LATER + WITHDRAW_WAIT_MS }), { refused: 'erasing' });
    await runnerPerson(db, 'acc-3', '700000000000000003', 'Dai');
    expect(await detachNumber(CUTS, db, BY, { accountId: 'acc-3', discordId: '700000000000000003' }, NOW)).toHaveProperty('detached');
    await same(() => link(p, 'acc-3'), { refused: 'detached' });
  });

  test('本人が、同じ記録を、もう出していれば、載せたほうを隠す（本人の記録には、触らない）。同じ記録の申請が待っていれば、番号だけを返す', async () => {
    const own = await published(db, me, contentLike({ video: VIDEO_OF(1) }));
    // 本人の記録を直す申請は、待っている申請に数えない。
    expect(await sendFix(db, me, freshKey(), { id: own, revision: 1 }, { content: contentLike({ video: VIDEO_OF(1), date: '2026-11-19' as never }).content, route: null }, NOW)).toHaveProperty('sent');
    const waiting = await sent(db, me, contentLike({ video: VIDEO_OF(2) }));
    await sent(db, me, contentLike({ video: 'another0001' }));
    const kept = JSON.stringify(await rows(`SELECT * FROM records WHERE id = '${own}'`));
    expect(await link(p, 'acc-1')).toMatchObject({ linked: { records: 2, hidden: [r(one)], waiting: [waiting] } });
    expect([await nameOf(r(one)), await nameOf(r(two)), await nameOf(own)]).toStrictEqual([null, nameLike('Aki'), nameLike('Aki')]);
    expect(JSON.stringify(await rows(`SELECT * FROM records WHERE id = '${own}'`))).toBe(kept);
    expect(await cutsNow()).toStrictEqual([['record-hide', r(one), T], ['runner-link', p, T, 'acc-1']].sort(inOrder));
    expect((await listLog(db, BY)).entries.slice(0, 2).map(({ action, accountId: who, subject }) => [action, who, subject])).toStrictEqual([['record-hide', 'acc-1', `record:${r(one)}`], ['runner-link', 'acc-1', `runner:${p}`]]);
    // 隠した記録は、管理者が、いつもの操作で見せられる。
    expect(await showRecord(CUTS, db, BY, { id: r(one), revision: 1 }, LATER)).toStrictEqual({ shown: true });
    expect(await nameOf(r(one))).toStrictEqual(nameLike('Aki'));
  });

  test('もう隠れていた記録は、隠し直さない（時刻も、履歴も、そのまま）。本人の同じ記録が無ければ、隠れていても、答えに出ない。申請の番号は、1度だけ', async () => {
    await published(db, me, contentLike({ video: VIDEO_OF(1) }));
    for (const id of [r(one), r(two)]) await hideRecord(CUTS, db, BY, id, NOW);
    const hidden = () => rows(`SELECT id, hidden_at FROM records WHERE hidden_at IS NOT NULL ORDER BY id`);
    const before = await hidden();
    expect(await link(p, 'acc-1')).toMatchObject({ linked: { records: 2, hidden: [r(one)], waiting: [] } });
    expect(await hidden()).toStrictEqual(before);
    expect((await listLog(db, BY)).entries.filter(({ action }) => action === 'record-hide')).toHaveLength(2);
    expect((await cutsNow()).filter(([kind]) => kind === 'record-hide')).toStrictEqual([r(one), r(two)].sort(inOrder).map((id) => ['record-hide', id, NOW]));
    // 走者が載せた2つの記録が、どちらも、待っている申請と同じ動画。
    await part(p, 'acc-1');
    const waiting = await sent(db, me, contentLike({ video: VIDEO_OF(2) }));
    await db.prepare(`UPDATE records SET video = ? WHERE id = ?`).bind(VIDEO_OF(2), r(one)).run();
    expect(await link(p, 'acc-1', { now: LATER + 1 })).toMatchObject({ linked: { hidden: [], waiting: [waiting] } });
  });

  test('隠す時刻は、前に見せた時刻より、必ず後（同じ瞬間でも、時計が戻っても）', async () => {
    await published(db, me, contentLike({ video: VIDEO_OF(1) }));
    await hideRecord(CUTS, db, BY, r(one), T);
    await showRecord(CUTS, db, BY, { id: r(one), revision: 1 }, LATER);
    expect(await link(p, 'acc-1', { now: LATER })).toMatchObject({ linked: { hidden: [r(one)] } });
    expect(await rows(`SELECT hidden_at - shown_at AS after FROM records WHERE id = '${r(one)}'`)).toStrictEqual([{ after: 1 }]);
    expect(await cutsNow()).toContainEqual(['record-hide', r(one), LATER + 1]);
  });

  test('隠すのは、決まりも動画も同じものだけ：区分の違うもの・ほかの人の記録・ほかの走者が載せた記録・本人の直す申請では、隠れない。YouTube でない動画・古い決まりの記録も、同じに見る', async () => {
    await published(db, me, contentLike({ video: VIDEO_OF(1), conditions: { food: true } }));
    const other = await runnerPerson(db, 'acc-2', 'discord-2', 'Bun');
    await published(db, other, contentLike({ video: VIDEO_OF(1) }));
    // もう1人の走者が載せた、同じ動画の、同じ人の記録（先に結び付いている）。
    await db.prepare(`UPDATE records SET video = ?, board = (SELECT board FROM records WHERE id = ?) WHERE id = ?`).bind(VIDEO_OF(2), r(two), r(three)).run();
    await link(q, 'acc-1');
    expect(await link(p, 'acc-1', { now: LATER })).toMatchObject({ linked: { hidden: [], waiting: [] } });
    await part(p, 'acc-1', { now: LATER + 1 });
    // 動画が、番号でなく、URL の記録。
    const own = await published(db, me, contentLike({ video: 'another0001' }));
    for (const id of [own, r(one)]) await db.prepare(`UPDATE records SET video = NULL, link = 'https://example.com/v' WHERE id = ?`).bind(id).run();
    expect(await link(p, 'acc-1', { now: LATER + 2 })).toMatchObject({ linked: { hidden: [r(one)] } });
    await part(p, 'acc-1', { now: LATER + 3 });
    await showRecord(CUTS, db, BY, { id: r(one), revision: 1 }, LATER + 4);
    // 古い決まり（板の番号が無い）：決まりの中身で比べる。
    for (const [rules, hidden] of [[`{"kind":"old","name":"x"}`, [r(one)]], [`{"kind":"old","name":"y"}`, []]] as const) {
      await db.prepare(`UPDATE records SET board = NULL, core = json_set(core, '$.rules', json(?)) WHERE id = ?`).bind(rules, own).run();
      await db.prepare(`UPDATE records SET board = NULL, core = json_set(core, '$.rules', json('{"kind":"old","name":"x"}')), hidden_at = NULL WHERE id = ?`).bind(r(one)).run();
      expect(await link(p, 'acc-1', { now: LATER + 5 })).toMatchObject({ linked: { hidden } });
      await part(p, 'acc-1', { now: LATER + 6 });
    }
  });

  test('1つのアカウントに、いくつも結び付く。記録の無い走者も、結び付く（あとから載る分のため）', async () => {
    await db.prepare(`DELETE FROM records WHERE id = ?`).bind(r(three)).run();
    expect(await link(q, 'acc-1')).toMatchObject({ linked: { records: 0 } });
    expect(await link(p, 'acc-1')).toMatchObject({ linked: { records: 2 } });
    await sweepUnlinked(db);
    expect((await rows(`SELECT id FROM runners WHERE linked_to = 'acc-1'`)).map((row) => String(row['id'])).sort()).toStrictEqual([p, q].sort());
    expect((await place([run(5, 2)], LATER)).placed).toHaveLength(1);
    expect(await nameOf((await readOf(run(5, 2))).record)).toStrictEqual(nameLike('Aki'));
  });

  test('どの文が落ちても、何も変わらない', async () => {
    await invite(db, BY, '700000000000000001', NOW);
    await published(db, me, contentLike({ video: VIDEO_OF(1) }));
    for (const [to, size] of [['acc-1', 8], [{ discordId: '700000000000000001' }, 9]] as const) {
      for (let n = 0; n < size; n++) {
        const before = [await everything(db), await rows(`SELECT * FROM accounts`), await listCuts(CUTS)];
        await expect(link(p, to, { name: nameLike('Bun'), on: breaking(db, n) }), `${JSON.stringify(to)} ${n}`).rejects.toThrow();
        expect([await everything(db), await rows(`SELECT * FROM accounts`), await listCuts(CUTS)], `${JSON.stringify(to)} ${n}`).toStrictEqual(before);
      }
    }
  });

  test('切ったものの記録に書けなくても、結び付く（時刻で動く処理が、行から足す）。もう1度頼めば、そのときに入る', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await published(db, me, contentLike({ video: VIDEO_OF(1) }));
    const broken = watchedCuts(env.CUTS, { note: 'fails' }) as unknown as typeof CUTS;
    expect(await link(p, 'acc-1', { cuts: broken })).toHaveProperty('linked');
    expect(await cutsNow()).toStrictEqual([]);
    expect(await link(p, 'acc-1', { now: LATER })).toHaveProperty('linked');
    expect(await cutsNow()).toStrictEqual([['runner-link', p, T, 'acc-1']]);
  });

  describe('見てから書くまでに、ほかの操作が終わったとき', () => {
    test('2人の管理者が、同じ相手に：片方が効いて、答えは同じ。違う相手に：あとのほうは、`linked`', async () => {
      await runnerPerson(db, 'acc-2', 'discord-2', 'Bun');
      expect(await link(p, 'acc-1', { on: racing(db, () => link(p, 'acc-1')), now: LATER })).toMatchObject({ linked: { accountId: 'acc-1', records: 2 } });
      expect([(await rows(`SELECT id FROM admin_log WHERE action = 'runner-link'`)).length, await cutsNow()]).toStrictEqual([1, [['runner-link', p, T, 'acc-1']]]);
      expect(await link(q, 'acc-2', { on: racing(db, () => link(q, 'acc-1')) })).toStrictEqual({ refused: 'linked', accountId: 'acc-1' });
      expect((await seats())[r(three)]).toBe(mine);
    });

    test('結び付けて、外された：`changed`。何も変えない', async () => {
      const between = racing(db, async () => {
        await link(p, 'acc-1');
        await part(p, 'acc-1', { now: T + 1 });
      });
      expect(await link(p, 'acc-1', { on: between })).toStrictEqual({ refused: 'changed' });
      expect(await seats()).toStrictEqual({ [r(one)]: p, [r(two)]: p, [r(three)]: q });
    });

    test('相手が、退会の予約をした・止められた・番号が外れた：結び付かない', async () => {
      const works: readonly (readonly [string, () => Promise<unknown>])[] = [['withdrawing', () => requestWithdrawal(CUTS, db, me, T)], ['suspended', () => suspend(CUTS, db, BY, 'discord-1', null, T)], ['detached', () => detachNumber(CUTS, db, BY, { accountId: 'acc-1', discordId: 'discord-1' }, T)]];
      for (const [refused, work] of works) {
        expect(await link(p, 'acc-1', { on: racing(db, work) }), refused).toStrictEqual({ refused });
        expect((await seats())[r(one)]).toBe(p);
        await db.batch([`DELETE FROM withdrawals`, `DELETE FROM suspensions`, `UPDATE accounts SET discord_id = 'discord-1' WHERE id = 'acc-1'`].map((sql) => db.prepare(sql)));
      }
    });

    test('その走者の、走りが載った・名前が直された・まとめて隠された：どれも、残る。あとから載った記録も、その人の記録', async () => {
      const late = await readOf(run(4));
      const between = racing(db, async () => {
        expect((await place([run(4)], T)).placed).toHaveLength(1);
        expect(await renameRunner(CUTS, db, BY, { id: p, seen: SRC_1 as never, name: nameLike('Fixed') }, T)).toHaveProperty('renamed');
        expect(await hideRecordsOf(CUTS, db, BY, p, T)).toStrictEqual({ hidden: 3 });
      });
      expect(await link(p, 'acc-1', { on: between, now: T + 1 })).toMatchObject({ linked: { records: 3 } });
      expect((await seats())[late.record]).toBe(mine);
      expect(await rows(`SELECT id FROM records WHERE hidden_at IS NULL`)).toStrictEqual([{ id: r(three) }]);
      expect(await part(p, 'acc-1')).toMatchObject({ parted: { runner: { id: p, name: nameLike('Fixed') } } });
    });
  });
});

describe('結び付いたあとの、記録への操作', () => {
  beforeEach(async () => {
    await link(p, 'acc-1');
  });
  const kept = async (id: string) => (await rows(`SELECT source, placed_as FROM records WHERE id = '${id}'`))[0];
  const origin = () => ({ source: JSON.stringify(one?.source), placed_as: p });
  const contentOf = async (id: string) => (await readOwn(db, me, id))?.record?.content as RecordContent;

  test('本人が、足す・直す申請を出す（承認まで）・狭める・取り下げる・戻す：出どころと、載せたときの走者は、残る', async () => {
    const id = r(one);
    const base = await contentOf(id);
    expect(await addParts(db, me, { id, revision: 1 }, { content: { ...base, tsurumi: contentLike().content.tsurumi }, route: null }, T)).toStrictEqual({ added: { revision: 2 } });
    expect(await kept(id)).toStrictEqual(origin());
    const fix = await sendFix(db, me, freshKey(), { id, revision: 2 }, { content: { ...(await contentOf(id)), date: '2026-11-19' as never }, route: null }, T);
    if (typeof fix === 'string' || !('sent' in fix)) throw new Error(JSON.stringify(fix));
    expect(await readForReview(CUTS, db, BY, id)).toMatchObject({ source: one?.source });
    expect(await approve(db, id, fix.sent.revision, T + 1)).toBe(true);
    expect([await kept(id), (await contentOf(id)).date]).toStrictEqual([origin(), '2026-11-19']);
    expect(await narrowRecord(CUTS, db, me, id, ['tsurumi'], T + 2)).toHaveProperty('narrowed');
    expect(await kept(id)).toStrictEqual(origin());
    expect(await dropRecord(CUTS, db, me, id, T + 3)).toHaveProperty('dropped');
    expect([await kept(id), await nameOf(id)]).toStrictEqual([origin(), null]);
    expect(await returnRecord(CUTS, db, me, id, T + 4)).toBe(true);
    expect([await kept(id), await nameOf(id)]).toStrictEqual([origin(), nameLike('Aki')]);
    expect((await shownRecord(db, id))?.source).toStrictEqual(one?.source);
  });

  test('管理者が、直す・隠す・見せる・まとめて隠す・名前を直す・消す：本人の記録と同じ', async () => {
    const id = r(one);
    expect(await fixRecord(CUTS, db, BY, { id, revision: 1 }, { ...(await contentOf(id)), date: '2026-11-19' as never }, T)).toHaveProperty('fixed');
    expect(await kept(id)).toStrictEqual(origin());
    expect(await hideRecord(CUTS, db, BY, id, T)).toStrictEqual({ hidden: true });
    expect(await showRecord(CUTS, db, BY, { id, revision: 2 }, T + 1)).toStrictEqual({ shown: true });
    expect(await listRecordsOf(CUTS, db, BY, { id: mine, state: 'shown', after: null })).toMatchObject({ accountId: 'acc-1', totals: { shown: 2 } });
    expect(await listRecordsOf(CUTS, db, BY, { id: p, state: 'shown', after: null })).toMatchObject({ totals: { shown: 0, hidden: 0, dropped: 0 }, records: [] });
    expect(await hideRecordsOf(CUTS, db, BY, mine, T + 2)).toStrictEqual({ hidden: 2 });
    expect(await eraseRecord(CUTS, db, BY, id, T + 3)).toStrictEqual({ erased: true });
    expect(await part(p, 'acc-1')).toMatchObject({ parted: { records: 1 } });
  });

  test('ほかの人は、触れない。外したあとは、本人も、触れない', async () => {
    const other = await runnerPerson(db, 'acc-2', 'discord-2', 'Bun');
    expect(await dropRecord(CUTS, db, other, r(one), T)).toStrictEqual({ refused: 'gone' });
    await part(p, 'acc-1');
    expect([await dropRecord(CUTS, db, me, r(one), LATER), await readOwn(db, me, r(one))]).toStrictEqual([{ refused: 'gone' }, null]);
  });
});

describe('結び付いたあとに載せる', () => {
  const later = run(4);
  const lookOne = async (n: FakeRun, now = LATER) => {
    const site = fakeSrc([n]);
    const looked = await lookAtRun(CUTS, db, BY, site.get, n.id);
    if (!('run' in looked)) throw new Error(JSON.stringify(looked));
    return { standing: looked.run.standing, place: (on: SharedDb = db) => placeRun(CUTS, on, BY, site.get, { id: n.id, stamp: looked.stamp }, now) };
  };

  test('まとめて載せても、番号を指しても、その人の記録になる。候補に、結び付いた先が出る。履歴の相手は、その人', async () => {
    await link(p, 'acc-1');
    const { seen, placed } = await place([later], LATER);
    expect(seen[0]?.standing).toStrictEqual({ held: false, twin: null, cuts: [], runner: RUNNER_1(), linked: { accountId: 'acc-1', owner: { id: mine, name: nameLike('Aki') } }, own: null, linkedBefore: null });
    expect(placed).toHaveLength(1);
    expect(await rows(`SELECT s.runner_id, r.placed_as FROM records AS r JOIN record_runners AS s ON s.record_id = r.id WHERE r.id = '${(await readOf(later)).record}'`)).toStrictEqual([{ runner_id: mine, placed_as: p }]);
    expect((await listLog(db, BY)).entries.find(({ action, at: when }) => action === 'src-place' && when === LATER)).toMatchObject({ accountId: 'acc-1' });
    const next = await lookOne(run(5));
    expect(await next.place()).toHaveProperty('placed');
    expect((await seats())[(await readOf(run(5))).record]).toBe(mine);
  });

  test('外したあとに載せると、もとの走者の記録になる。前に結び付けてあったことは、候補に出ない', async () => {
    await link(p, 'acc-1');
    await part(p, 'acc-1');
    const { seen } = await place([later], LATER + 1);
    expect(seen[0]?.standing).toMatchObject({ cuts: [], runner: RUNNER_1(), linked: null, linkedBefore: null });
    expect((await seats())[(await readOf(later)).record]).toBe(p);
  });

  test('見てから書くまでに、結び付いた・外れた：書くときの結び付きで決まる', async () => {
    const works: readonly (readonly [string, () => Promise<unknown>, () => string])[] = [['結び付いた', () => link(p, 'acc-1'), () => mine], ['外れた', () => part(p, 'acc-1'), () => p]];
    for (const [i, [name, work, owner]] of works.entries()) {
      const [batch, single] = [run(4 + i * 2), run(5 + i * 2)];
      const { place: placeIt } = await lookOne(single);
      expect((await place([batch], LATER, racing(db, async () => expect(Object.keys((await work()) as object), name).not.toContain('refused')))).placed, name).toHaveLength(1);
      expect((await seats())[(await readOf(batch)).record], name).toBe(owner());
      // 番号を指すほうは、見たあとに、結び付きが変わっていれば、載せない。
      expect(await placeIt(), name).toStrictEqual({ refused: 'changed' });
      const again = await lookOne(single);
      const undo = () => (i === 0 ? part(p, 'acc-1', { now: LATER - 1 }) : link(p, 'acc-1', { now: LATER + 9 }));
      expect(await again.place(racing(db, undo)), name).toHaveProperty('placed');
      expect((await seats())[(await readOf(single)).record], name).toBe(i === 0 ? p : mine);
      if (i === 0) await link(p, 'acc-1', { now: LATER });
      else await part(p, 'acc-1', { now: LATER + 10 });
    }
  });

  test('結び付いた人が、同じ記録か申請を、もう出していれば、載せない（番号を指しても。相手の番号を返す）。見てから書くまでに、出したときも', async () => {
    // もう載っている走りには、同じ動画のものと同じく、出さない。
    await published(db, me, bareLike({ video: VIDEO_OF(1) }));
    await link(p, 'acc-1');
    expect((await lookOne(run(1))).standing).toMatchObject({ held: true, twin: null, own: null });
    for (const kind of ['record', 'request'] as const) {
      const [n, first] = kind === 'record' ? [later, run(6)] : [run(5), run(7)];
      const make = (what: FakeRun) => async () => (kind === 'record' ? published(db, me, bareLike({ video: VIDEO_OF(Number(what.id.slice(1))) })) : sent(db, me, bareLike({ video: VIDEO_OF(Number(what.id.slice(1))) })));
      const id = await make(n)();
      const found = await lookOne(n);
      expect(found.standing, kind).toMatchObject({ twin: { kind, id }, own: { kind, id } });
      expect(await found.place(), kind).toStrictEqual({ refused: 'twice', other: { kind, id } });
      expect((await place([n], LATER)).left, kind).toStrictEqual([{ id: n.id, why: 'twin' }]);
      const free = await lookOne(first);
      expect(await free.place(racing(db, make(first))), kind).toStrictEqual({ refused: 'changed' });
    }
    expect((await rows(`SELECT id FROM records WHERE source IS NOT NULL`)).length).toBe(3);
  });

  test('同じ動画でも、本人が出したものでなければ、番号を指せば載る：ほかの人の記録・区分の違う自分の記録・前に載せた記録', async () => {
    await link(p, 'acc-1');
    const other = await runnerPerson(db, 'acc-2', 'discord-2', 'Bun');
    await published(db, other, bareLike({ video: VIDEO_OF(4) }));
    await published(db, me, contentLike({ video: VIDEO_OF(4), conditions: { food: true } }));
    const found = await lookOne(later);
    expect(found.standing).toMatchObject({ twin: { kind: 'record' }, own: null });
    expect(await found.place()).toHaveProperty('placed');
    const again = run(9, 1, { videos: { links: [{ uri: `https://youtu.be/${VIDEO_OF(1)}` }] } });
    expect(await (await lookOne(again)).place()).toHaveProperty('placed');
  });

  test('日付の分からない走りも、同じ人の、同じ動画の2つも、結び付く（どちらも、隠れない）。日付は、本人が、直す申請で足せる', async () => {
    const [undated, again] = [run(4, 1, { date: null }), run(9, 1, { videos: { links: [{ uri: `https://youtu.be/${VIDEO_OF(1)}` }] } })];
    await place([undated], T);
    expect(await (await lookOne(again, T)).place()).toHaveProperty('placed');
    expect(await link(p, 'acc-1', { now: T + 1 })).toMatchObject({ linked: { records: 4, hidden: [], waiting: [] } });
    const [id, pair] = [(await readOf(undated)).record, (await readOf(again)).record];
    expect(await Promise.all([id, pair, r(one)].map(nameOf))).toStrictEqual([nameLike('Aki'), nameLike('Aki'), nameLike('Aki')]);
    const content = (await readOwn(db, me, id))?.record?.content as RecordContent;
    expect(content.date).toBeNull();
    expect(await sendFix(db, me, freshKey(), { id, revision: 1 }, { content: { ...content, date: '2026-11-19' as never }, route: null }, LATER)).toHaveProperty('sent');
    const [asked] = await rows(`SELECT revision FROM record_requests`);
    expect(await approve(db, id, Number(asked?.['revision']))).toBe(true);
    expect(await shownRecord(db, id)).toMatchObject({ source: { site: 'src' }, content: { date: '2026-11-19' } });
  });

  test('結び付いた人が、見てから書くまでに、退会で消えたら、載せない（走者だけが、作り直されない）', async () => {
    await link(p, 'acc-1');
    await requestWithdrawal(CUTS, db, me, NOW);
    const [leaving] = await takeDue(db, NOW + WITHDRAW_WAIT_MS);
    const gone = racing(db, () => eraseAccount(db, leaving as never));
    const single = await lookOne(run(5));
    expect((await place([later], LATER, gone)).left).toStrictEqual([{ id: later.id, why: 'changed' }]);
    expect(await single.place()).toStrictEqual({ refused: 'changed' });
    // 番号を指して、書くまでのあいだに。
    const bun = await runnerPerson(db, 'acc-2', 'discord-2', 'Bun');
    await link((await readOf(run(6, 4))).runner, 'acc-2').then((done) => expect(done).toStrictEqual({ refused: 'gone' }));
    await place([run(6, 4)], LATER);
    const fourth = await readOf(run(6, 4));
    await link(fourth.runner, 'acc-2', { now: LATER });
    await requestWithdrawal(CUTS, db, bun, LATER);
    const [last] = await takeDue(db, LATER + WITHDRAW_WAIT_MS);
    expect(await (await lookOne(run(7, 4))).place(racing(db, () => eraseAccount(db, last as never)))).toStrictEqual({ refused: 'changed' });
    expect([await rows(`SELECT id FROM runners`), await rows(`SELECT id FROM records`)]).toStrictEqual([[{ id: q }], [{ id: r(three) }]]);
  });

  test('前に結び付けてあった先が、候補に出る：前の時点に戻って、結び付きが無くなった走者。その人が、退会の予約をしていれば、載せない', async () => {
    await noteCuts(CUTS, [{ kind: 'runner-link', id: p, at: T, until: null, other: 'acc-1' }]);
    expect((await lookOne(later)).standing).toMatchObject({ cuts: [], linked: null, linkedBefore: { accountId: 'acc-1', withdrawing: false, erased: false } });
    await requestWithdrawal(CUTS, db, me, T);
    const found = await lookOne(later);
    expect(found.standing).toMatchObject({ linkedBefore: { accountId: 'acc-1', withdrawing: true, erased: false } });
    await same(() => found.place(), { refused: 'withdrawing' });
    expect((await place([later], LATER)).left).toStrictEqual([{ id: later.id, why: 'withdrawing' }]);
    await db.prepare(`DELETE FROM withdrawals`).run();
    expect((await place([later], LATER)).placed).toHaveLength(1);
    expect((await seats())[(await readOf(later)).record]).toBe(p);
  });

  test('前の先が、消えていく途中（予約の行も、まだある）：もういない人として、載せない', async () => {
    await noteCuts(CUTS, [{ kind: 'runner-link', id: p, at: T, until: null, other: 'acc-1' }]);
    await requestWithdrawal(CUTS, db, me, T);
    await noteCuts(CUTS, [{ kind: 'erase', id: 'acc-1', at: T + 1, until: null }]);
    const found = await lookOne(later);
    expect(found.standing).toMatchObject({ linkedBefore: { accountId: 'acc-1', withdrawing: true, erased: true } });
    await same(() => found.place(), { refused: 'erased' });
    expect((await place([later], LATER)).left).toStrictEqual([{ id: later.id, why: 'cut' }]);
  });

  test.each([
    ['退会して、消えた', 'erase', true],
    ['退会を選んだまま、戻して、アカウントごと無くなった', 'withdraw', true],
    ['退会を取り消したあとで、戻して、アカウントごと無くなった', 'stay', false],
  ] as const)('前に結び付けてあった先の人が、いない（%s）：もういない人なら、どちらの道でも載せない。その先から外せば、載せられる', async (_name, kind, erased) => {
    await noteCuts(CUTS, [{ kind: 'runner-link', id: p, at: T, until: null, other: 'acc-9' }, { kind, id: 'acc-9', at: T + 1, until: null }]);
    const found = await lookOne(later);
    expect(found.standing).toMatchObject({ cuts: [], linked: null, linkedBefore: { accountId: 'acc-9', withdrawing: false, erased } });
    if (erased) {
      await same(() => found.place(), { refused: 'erased' });
      expect((await place([later], LATER)).left).toStrictEqual([{ id: later.id, why: 'cut' }]);
      // 見たあとに、外した。
      expect(await part(p, 'acc-9')).toHaveProperty('parted');
      expect(await found.place()).toStrictEqual({ refused: 'changed' });
    }
    expect((await place([later], LATER)).placed).toHaveLength(1);
    expect((await seats())[(await readOf(later)).record]).toBe(p);
  });

  test('結び付けたことは、切ったものの記録に残っても、まとめて載せるのを、止めない。その人の走者への、ほかの操作も', async () => {
    await link(p, 'acc-1');
    await hideRecordsOf(CUTS, db, BY, mine, T);
    await renameRunner(CUTS, db, BY, { id: mine, seen: nameLike('Aki'), name: nameLike('Fixed') }, T);
    expect((await place([later], LATER)).placed).toHaveLength(1);
  });
});

describe('外す', () => {
  beforeEach(async () => {
    await link(p, 'acc-1');
  });

  test('記録は、もとの走者に戻り、もとの名前で見える。本人の記録と、ほかに結び付いた走者の記録は、そのまま。もう1度、結び付けられる', async () => {
    const own = await published(db, me);
    await link(q, 'acc-1');
    const before = await mark();
    expect(await part(p, 'acc-1')).toStrictEqual({ parted: { runner: RUNNER_1(), records: 2, returned: [], altered: [], requests: 0, withdrawing: false } });
    expect(await mark()).not.toBe(before);
    expect(await seats()).toStrictEqual({ [r(one)]: p, [r(two)]: p, [r(three)]: mine, [own]: mine });
    expect([await nameOf(r(one)), await nameOf(r(three))]).toStrictEqual([SRC_1, nameLike('Aki')]);
    expect(await rows(`SELECT linked_to, linked_at FROM runners WHERE id = '${p}'`)).toStrictEqual([{ linked_to: null, linked_at: LATER }]);
    expect(await cutsNow()).toStrictEqual([['runner-link', q, T, 'acc-1'], ['runner-part', p, LATER]].sort(inOrder));
    expect((await listLog(db, BY)).entries[0]).toMatchObject({ at: LATER, action: 'runner-part', accountId: 'acc-1', subject: `runner:${p}` });
    await same(() => part(p, 'acc-1'), { refused: 'not-linked' });
    // 時計が戻っていても、時刻は、必ず進む。
    expect(await link(p, 'acc-1', { now: NOW })).toHaveProperty('linked');
    expect(await rows(`SELECT linked_to, linked_at FROM runners WHERE id = '${p}'`)).toStrictEqual([{ linked_to: 'acc-1', linked_at: LATER + 1 }]);
    expect(await part(p, 'acc-1', { now: NOW })).toHaveProperty('parted');
    expect(await cutsNow()).toStrictEqual([['runner-link', q, T, 'acc-1'], ['runner-part', p, LATER + 2]].sort(inOrder));
  });

  test('本人が取り下げてあった記録は、戻して、隠す（消し始めたものは、そのまま消える）。隠れていたものは、隠れたまま。直す申請は、消える', async () => {
    const [a, b, c] = [r(one), r(two), (await readOf(run(4))).record];
    await place([run(4), run(5)], T);
    const d = (await readOf(run(5))).record;
    for (const id of [a, b, d]) expect(await dropRecord(CUTS, db, me, id, T + 1)).toHaveProperty('dropped');
    await db.prepare(`UPDATE records SET erasing_at = 5 WHERE id = ?`).bind(d).run();
    await hideRecord(CUTS, db, BY, b, T + 2);
    const content = (await readOwn(db, me, c))?.record?.content as RecordContent;
    expect(await sendFix(db, me, freshKey(), { id: c, revision: 1 }, { content: { ...content, date: '2026-11-19' as never }, route: null }, T)).toHaveProperty('sent');
    await sent(db, me, contentLike({ video: 'another0001' }));
    // 本人が出した記録と、ほかに結び付いた走者の記録は、取り下げたまま。その直す申請も、残る。
    const own = await published(db, me, contentLike({ video: 'another0002' }));
    await link(q, 'acc-1');
    const others = [own, r(three)];
    for (const id of others) {
      expect(await sendFix(db, me, freshKey(), { id, revision: 1 }, { content: { ...content, date: '2026-11-18' as never, video: { kind: 'youtube', id: `fix${id.slice(0, 8)}`, startMs: null } as never }, route: null }, T)).toHaveProperty('sent');
      expect(await dropRecord(CUTS, db, me, id, T + 1)).toHaveProperty('dropped');
    }
    const done = await part(p, 'acc-1');
    expect(done).toMatchObject({ parted: { records: 4, requests: 1 } });
    for (const id of others) expect(await rows(`SELECT dropped_at, hidden_at FROM records WHERE id = '${id}'`)).toStrictEqual([{ dropped_at: T + 1, hidden_at: null }]);
    expect('parted' in done ? [...done.parted.returned].sort() : null).toStrictEqual([a, b].sort());
    const state = new Map((await rows(`SELECT id, dropped_at, due_at, hidden_at, returned_at, erasing_at FROM records`)).map(({ id, ...row }) => [id, row]));
    expect(state.get(a)).toStrictEqual({ dropped_at: null, due_at: null, hidden_at: LATER, returned_at: LATER, erasing_at: null });
    expect(state.get(b)).toStrictEqual({ dropped_at: null, due_at: null, hidden_at: T + 2, returned_at: LATER, erasing_at: null });
    expect(state.get(d)).toMatchObject({ dropped_at: T + 1, hidden_at: null, erasing_at: 5 });
    expect((await rows(`SELECT fixes FROM record_requests ORDER BY fixes`)).map(({ fixes }) => fixes)).toStrictEqual([null, ...[...others].sort()]);
    expect((await cutsNow()).filter(([kind]) => String(kind).startsWith('record'))).toStrictEqual([...[d, ...others].map((id) => ['record-drop', id, T + 1]), ['record-hide', a, LATER], ['record-hide', b, T + 2], ['record-return', a, LATER], ['record-return', b, LATER]].sort(inOrder));
    // 隠したことの履歴に、本人は、付かない（本人の知らせに出ない）。
    expect((await listLog(db, BY)).entries.filter(({ at: when }) => when === LATER).map(({ action, accountId: who, subject }) => [action, who, subject])).toStrictEqual([['record-hide', null, `record:${a}`], ['runner-part', 'acc-1', `runner:${p}`]]);
  });

  test('結び付いていたあいだに、中身か、出す範囲が変わった記録を、答えに出す（変わったまま）。その前に直した記録は、出さない', async () => {
    await part(p, 'acc-1', { now: T + 1 });
    const content = (await shownRecord(db, r(one)))?.content as RecordContent;
    await fixRecord(CUTS, db, BY, { id: r(one), revision: 1 }, { ...content, date: '2026-11-19' as never }, T + 2);
    await link(p, 'acc-1', { now: T + 3 });
    expect(await part(p, 'acc-1', { now: T + 4 })).toMatchObject({ parted: { altered: [] } });
    await link(p, 'acc-1', { now: T + 5 });
    const base = (await readOwn(db, me, r(two)))?.record?.content as RecordContent;
    expect(await addParts(db, me, { id: r(two), revision: 1 }, { content: { ...base, tsurumi: contentLike().content.tsurumi }, route: null }, T + 7)).toHaveProperty('added');
    expect(await part(p, 'acc-1', { now: T + 8 })).toMatchObject({ parted: { altered: [r(two)] } });
    expect((await shownRecord(db, r(two)))?.content.tsurumi).toStrictEqual(contentLike().content.tsurumi);
    await link(p, 'acc-1', { now: T + 9 });
    expect(await narrowRecord(CUTS, db, me, r(two), ['tsurumi'], T + 10)).toHaveProperty('narrowed');
    expect(await part(p, 'acc-1', { now: T + 11 })).toMatchObject({ parted: { altered: [r(two)] } });
    // 隠れているあいだに狭めた記録も。結び付いたあとに載った記録・本人の記録・ほかの走者が載せた記録は、変わっていても、出さない。
    const own = await published(db, me);
    for (const id of [p, q]) await link(id, 'acc-1', { now: T + 12 });
    expect(await addParts(db, me, { id: r(two), revision: 3 }, { content: { ...base, tsurumi: contentLike().content.tsurumi }, route: null }, T + 13)).toHaveProperty('added');
    await part(p, 'acc-1', { now: T + 14 });
    await link(p, 'acc-1', { now: T + 15 });
    await hideRecord(CUTS, db, BY, r(two), T + 16);
    for (const id of [own, r(two)]) expect(await narrowRecord(CUTS, db, me, id, ['tsurumi'], T + 17)).toHaveProperty('narrowed');
    const seen = await shownRecord(db, r(three));
    await fixRecord(CUTS, db, BY, { id: r(three), revision: 1 }, { ...(seen?.content as RecordContent), date: '2026-11-19' as never }, T + 18);
    expect(await place([run(4)], T + 19)).toMatchObject({ left: [] });
    expect(await part(p, 'acc-1', { now: T + 20 })).toMatchObject({ parted: { records: 3, altered: [r(two)] } });
  });

  test('戻す時刻は、取り下げた時刻より、隠す時刻は、前に見せた時刻より、必ず後（同じ瞬間でも、時計が戻っても）', async () => {
    await hideRecord(CUTS, db, BY, r(one), T);
    await showRecord(CUTS, db, BY, { id: r(one), revision: 1 }, LATER + 2);
    await dropRecord(CUTS, db, me, r(one), LATER + 5);
    expect(await part(p, 'acc-1')).toMatchObject({ parted: { returned: [r(one)] } });
    expect(await rows(`SELECT returned_at, hidden_at FROM records WHERE id = '${r(one)}'`)).toStrictEqual([{ returned_at: LATER + 6, hidden_at: LATER + 3 }]);
    expect(await cutsNow()).toEqual(expect.arrayContaining([['record-return', r(one), LATER + 6], ['record-hide', r(one), LATER + 3]]));
  });

  test('退会の予約のあいだも、外せる：見えなかった記録が、もとの名前で、また見える。消し始めたあとは、断る', async () => {
    await requestWithdrawal(CUTS, db, me, T);
    expect(await nameOf(r(one))).toBeNull();
    expect(await part(p, 'acc-1')).toMatchObject({ parted: { withdrawing: true } });
    expect(await nameOf(r(one))).toStrictEqual(SRC_1);
    await db.prepare(`DELETE FROM withdrawals`).run();
    await link(p, 'acc-1', { now: LATER + 1 });
    await requestWithdrawal(CUTS, db, me, T);
    await takeDue(db, T + WITHDRAW_WAIT_MS);
    await same(() => part(p, 'acc-1', { now: T + WITHDRAW_WAIT_MS }), { refused: 'erasing' });
  });

  test('外せないとき：無い走者・アカウントのある走者・結び付いていない・見た先と違う', async () => {
    await runnerPerson(db, 'acc-2', 'discord-2', 'Bun');
    await same(() => part('none', 'acc-1'), { refused: 'gone' });
    await same(() => part(mine, 'acc-1'), { refused: 'gone' });
    await same(() => part(q, 'acc-1'), { refused: 'not-linked' });
    await same(() => part(p, 'acc-2'), { refused: 'changed' });
  });

  test('結び付いていない走者で、切ったものの記録が読めなければ、投げる（外したことにしない）。結び付いていれば、読まずに、外れる', async () => {
    const unread = watchedCuts(env.CUTS, { list: 'fails' }) as unknown as typeof CUTS;
    expect(await part(p, 'acc-1', { cuts: unread })).toHaveProperty('parted');
    const before = [await everything(db), await listCuts(CUTS)];
    await expect(part(p, 'acc-1', { cuts: unread, now: LATER + 1 })).rejects.toThrow();
    expect([await everything(db), await listCuts(CUTS)]).toStrictEqual(before);
  });

  test('どの文が落ちても、何も変わらない。切ったものの記録に書けなくても、外れる', async () => {
    await dropRecord(CUTS, db, me, r(one), T + 1);
    for (let n = 0; n < 9; n++) {
      const before = [await everything(db), await listCuts(CUTS)];
      await expect(part(p, 'acc-1', { on: breaking(db, n) }), String(n)).rejects.toThrow();
      expect([await everything(db), await listCuts(CUTS)], String(n)).toStrictEqual(before);
    }
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = watchedCuts(env.CUTS, { note: 'fails' }) as unknown as typeof CUTS;
    expect(await part(p, 'acc-1', { cuts: broken })).toHaveProperty('parted');
    expect((await seats())[r(one)]).toBe(p);
  });

  test('見てから書くまでに：もう外された・別の人に結び付け直された・消し始めた・直す申請が来た・退会の予約をした', async () => {
    await runnerPerson(db, 'acc-2', 'discord-2', 'Bun');
    expect(await part(p, 'acc-1', { on: racing(db, () => part(p, 'acc-1')), now: LATER + 1 })).toStrictEqual({ refused: 'not-linked' });
    expect((await rows(`SELECT id FROM admin_log WHERE action = 'runner-part'`)).length).toBe(1);
    await link(p, 'acc-1', { now: LATER + 2 });
    const moved = racing(db, async () => {
      await part(p, 'acc-1', { now: LATER + 3 });
      await link(p, 'acc-2', { now: LATER + 4 });
    });
    expect(await part(p, 'acc-1', { on: moved, now: LATER + 5 })).toStrictEqual({ refused: 'changed' });
    expect((await seats())[r(one)]).toBe(await runnerIdOf('acc-2'));
    await part(p, 'acc-2', { now: LATER + 6 });
    // 外して、同じ人へ、もう1度結び付けた：見たときの結び付きではないので、外さない。
    await link(p, 'acc-1', { now: LATER + 7 });
    expect(await sendFix(db, me, freshKey(), { id: r(two), revision: 1 }, { content: { ...((await readOwn(db, me, r(two)))?.record?.content as RecordContent), date: '2026-11-19' as never }, route: null }, T)).toHaveProperty('sent');
    let kept: unknown;
    const again = racing(db, async () => {
      await part(p, 'acc-1', { now: LATER + 8 });
      await link(p, 'acc-1', { now: LATER + 9 });
      await db.prepare(`UPDATE records SET dropped_at = 5, due_at = 6 WHERE id = ?`).bind(r(two)).run();
      expect(await sendFix(db, me, freshKey(), { id: r(one), revision: 1 }, { content: { ...((await readOwn(db, me, r(one)))?.record?.content as RecordContent), date: '2026-11-18' as never }, route: null }, T)).toHaveProperty('sent');
      kept = [await everything(db), await listCuts(CUTS)];
    });
    expect(await part(p, 'acc-1', { on: again, now: LATER + 7 })).toStrictEqual({ refused: 'changed' });
    expect([await everything(db), await listCuts(CUTS)]).toStrictEqual(kept);
    await db.prepare(`DELETE FROM record_requests`).run();
    await db.prepare(`UPDATE records SET dropped_at = NULL, due_at = NULL`).run();
    expect(await rows(`SELECT linked_to, linked_at FROM runners WHERE id = '${p}'`)).toStrictEqual([{ linked_to: 'acc-1', linked_at: LATER + 9 }]);
    const content = (await readOwn(db, me, r(one)))?.record?.content as RecordContent;
    const asked = racing(db, async () => {
      expect(await sendFix(db, me, freshKey(), { id: r(one), revision: 1 }, { content: { ...content, date: '2026-11-19' as never }, route: null }, T)).toHaveProperty('sent');
      await requestWithdrawal(CUTS, db, me, T);
    });
    expect(await part(p, 'acc-1', { on: asked, now: LATER + 10 })).toMatchObject({ parted: { requests: 1, withdrawing: true } });
    expect(await rows(`SELECT id FROM record_requests`)).toStrictEqual([]);
    await db.prepare(`DELETE FROM withdrawals`).run();
    await link(p, 'acc-1', { now: LATER + 11 });
    await requestWithdrawal(CUTS, db, me, T);
    expect(await part(p, 'acc-1', { on: racing(db, () => takeDue(db, T + WITHDRAW_WAIT_MS)), now: LATER + 12 })).toStrictEqual({ refused: 'erasing' });
    expect((await seats())[r(one)]).toBe(mine);
  });

  describe('結び付けたときに作った走者', () => {
    const number = '700000000000000001';
    let seat = '';
    beforeEach(async () => {
      await invite(db, BY, number, NOW);
      expect(await link(q, { discordId: number }, { name: nameLike('Bun') })).toHaveProperty('linked');
      seat = (await accountId(number)) ?? '';
    });
    const left = async () => (await rows(`SELECT id FROM runners WHERE account_id = '${seat}'`)).length;

    test('ほかに何にも使われていなければ、一緒に消える（アカウントの行は、残る）', async () => {
      expect(await part(q, seat)).toMatchObject({ parted: { records: 1 } });
      expect([await left(), await accountId(number)]).toStrictEqual([0, seat]);
      // もう1度、結び付けるには、名前が要る。
      await same(() => link(q, seat, { now: LATER + 1 }), { refused: 'no-name' });
      expect(await link(q, seat, { now: LATER + 1, name: nameLike('Cho') })).toMatchObject({ linked: { owner: { name: nameLike('Cho') } } });
    });

    test.each<readonly [string, () => Promise<unknown>]>([
      ['ほかに結び付いた走者がある', async () => link((await readOf(run(8, 4))).runner, seat)],
      [
        'ほかに結び付いた、記録の無い走者がある',
        async () => {
          await part(p, 'acc-1');
          expect(await link(p, seat, { now: LATER })).toHaveProperty('linked');
          return rows(`DELETE FROM records WHERE placed_as = '${p}' RETURNING id`);
        },
      ],
      ['代わりに置いた記録がある', () => placeRecord(db, BY, { discordId: number, name: null, content: bareLike().content }, T)],
      ['名前が、直してある', async () => renameRunner(CUTS, db, BY, { id: await runnerIdOf(seat), seen: nameLike('Bun'), name: nameLike('Fixed') }, T)],
      ['本人が、名前を変えた', () => db.prepare(`UPDATE runners SET named_on = '2027-01-15', named = 1 WHERE account_id = ?`).bind(seat).run()],
      ['申請したことがある', () => db.prepare(`UPDATE runners SET sent_on = '2027-01-15' WHERE account_id = ?`).bind(seat).run()],
      ['足したことがある', () => db.prepare(`UPDATE runners SET added_on = '2027-01-15' WHERE account_id = ?`).bind(seat).run()],
      ['公開に使った番号がある', () => db.prepare(`INSERT INTO public_route_ids (id, runner_id) SELECT 'route', id FROM runners WHERE account_id = ?`).bind(seat).run()],
      ['申請が待っている', () => db.prepare(`INSERT INTO record_requests (id, account_id, sent_key, core, extras, total_ms, bytes, revision, asked_at) VALUES ('q', ?, 'k', '{}', '{}', 1, 1, 1, 1)`).bind(seat).run()],
    ])('ほかに使われていれば、残る：%s', async (_name, work) => {
      if (_name === 'ほかに結び付いた走者がある') await place([run(8, 4)], NOW);
      expect(JSON.stringify(await work())).not.toContain('refused');
      expect(await part(q, seat)).toHaveProperty('parted');
      expect(await left()).toBe(1);
    });

    test('ほかの人が、先に外していたら、あとの外しは、走者も消さない', async () => {
      const first = racing(db, async () => {
        await db.prepare(`INSERT INTO record_requests (id, account_id, sent_key, core, extras, total_ms, bytes, revision, asked_at) VALUES ('q', ?, 'k', '{}', '{}', 1, 1, 1, 1)`).bind(seat).run();
        expect(await part(q, seat)).toHaveProperty('parted');
        await db.prepare(`DELETE FROM record_requests`).run();
      });
      expect(await part(q, seat, { on: first, now: LATER + 1 })).toStrictEqual({ refused: 'not-linked' });
      expect(await left()).toBe(1);
    });

    test('代わりに記録を置いたときに作った走者は、記録を消したあとも、残る', async () => {
      const other = '700000000000000002';
      await invite(db, BY, other, NOW);
      const placed = await placeRecord(db, BY, { discordId: other, name: nameLike('Cho'), content: bareLike().content }, T);
      if (!('placed' in placed)) throw new Error(JSON.stringify(placed));
      expect(await eraseRecord(CUTS, db, BY, placed.placed.id, T)).toHaveProperty('erased');
      await part(p, 'acc-1');
      expect(await link(p, placed.placed.accountId, { now: LATER })).toHaveProperty('linked');
      expect(await part(p, placed.placed.accountId, { now: LATER + 1 })).toHaveProperty('parted');
      expect((await rows(`SELECT id FROM runners WHERE account_id = '${placed.placed.accountId}'`)).length).toBe(1);
    });

    test('本人が決めた名前は、記録が1つも無くても、消えない', async () => {
      expect(await part(p, 'acc-1')).toHaveProperty('parted');
      expect((await rows(`SELECT id FROM runners WHERE account_id = 'acc-1'`)).length).toBe(1);
    });
  });
});

describe('結び付いた人の退会', () => {
  test('その人の記録も、載せた記録も、結び付いた走者も、消える。切ったものの記録に残すのは、両方の走者。ほかの走者は、残る', async () => {
    const own = await published(db, me, contentLike({ route: routeLike() }));
    await link(p, 'acc-1');
    expect((await runnersOf(db, ['acc-1'])).toSorted()).toStrictEqual([p, mine].sort());
    await requestWithdrawal(CUTS, db, me, T);
    expect(await Promise.all([own, r(one), r(two), r(three)].map(async (id) => (await nameOf(id)) !== null))).toStrictEqual([false, false, false, true]);
    const [leaving] = await takeDue(db, T + WITHDRAW_WAIT_MS);
    await eraseAccount(db, leaving as never);
    expect([await rows(`SELECT id FROM records`), await rows(`SELECT id FROM runners`), await rows(`SELECT record_id FROM record_runners`)]).toStrictEqual([[{ id: r(three) }], [{ id: q }], [{ record_id: r(three) }]]);
  });

  test('走者の後始末は、結び付いた走者を、記録が無くても、消さない。外せば、消える', async () => {
    await link(p, 'acc-1');
    await db.prepare(`DELETE FROM records`).run();
    await sweepUnlinked(db);
    expect((await rows(`SELECT id FROM runners WHERE account_id IS NULL`))).toStrictEqual([{ id: p }]);
    await part(p, 'acc-1');
    await sweepUnlinked(db);
    expect((await rows(`SELECT id FROM runners`))).toStrictEqual([{ id: mine }]);
  });
});

describe('一覧（listSrcRunners）', () => {
  const list = (account: string | null = null, after: string | null = null, cuts = CUTS) => listSrcRunners(cuts, db, BY, { accountId: account, after });

  test('名前・載せた記録の数・もとの走り・結び付いた先。アカウントを渡せば、その分だけ。アカウントのある走者は、並ばない', async () => {
    await place([run(4)], T);
    await link(p, 'acc-1');
    const linked = { runner: RUNNER_1(), records: 3, latest: (await readOf(run(4))).source, linked: { accountId: 'acc-1', discordId: 'discord-1', owner: { id: mine, name: nameLike('Aki') }, seat: false, withdrawing: false, at: T }, linkedBefore: null };
    const free = { runner: { id: q, name: { ja: 'Src 2', romaji: 'Src 2' } }, records: 1, latest: three?.source, linked: null, linkedBefore: null };
    expect(await list()).toStrictEqual({ runners: [linked, free].sort((a, b) => (a.runner.id < b.runner.id ? -1 : 1)), next: null, cutsRead: true });
    expect(await list('acc-1')).toStrictEqual({ runners: [linked], next: null, cutsRead: true });
    expect((await list('acc-none')).runners).toStrictEqual([]);
    await requestWithdrawal(CUTS, db, me, T);
    expect((await list('acc-1')).runners[0]?.linked).toMatchObject({ withdrawing: true });
    // 記録の無い走者も、並ぶ。もとの走りは、分からない。
    await db.prepare(`DELETE FROM records`).run();
    expect((await list('acc-1')).runners[0]).toMatchObject({ records: 0, latest: null });
  });

  test('前に結び付けてあった先：切ったものの記録だけに残っているとき。外したあと・書けなかった外しのあとは、出ない。その人が、もういなければ、そうと出る。記録が読めなければ、読めなかったと答える', async () => {
    const before = async (cuts = CUTS) => {
      const { runners, cutsRead } = await list(null, null, cuts);
      return [runners.find(({ runner }) => runner.id === p)?.linkedBefore, cutsRead];
    };
    await link(p, 'acc-1');
    await part(p, 'acc-1');
    expect(await before()).toStrictEqual([null, true]);
    await noteCuts(CUTS, [{ kind: 'runner-link', id: p, at: LATER + 1, until: null, other: 'acc-9' }]);
    // アカウントが無くなっただけなら、消えたのではない。外してから結び付けるまでのあいだに、同じ走者の、ほかの種類の記録があっても。消えたのが、ほかの人でも。
    const [gone, here] = [[{ accountId: 'acc-9', erased: true }, true], [{ accountId: 'acc-9', erased: false }, true]];
    expect(await before()).toStrictEqual(here);
    await noteCuts(CUTS, [{ kind: 'runner-name', id: p, at: LATER, until: null }, { kind: 'withdraw', id: 'acc-7', at: LATER + 2, until: null }, { kind: 'erase', id: 'acc-8', at: LATER + 2, until: null }]);
    expect(await before()).toStrictEqual(here);
    // 退会の予約をしただけなら、まだいる。予約をしたまま、アカウントが無くなれば、もういない。取り消していれば、ただ無くなっただけ。
    await personOf(db, 'acc-9', 'discord-9');
    await noteCuts(CUTS, [{ kind: 'withdraw', id: 'acc-9', at: LATER + 2, until: null }]);
    expect(await before()).toStrictEqual(here);
    await db.prepare(`DELETE FROM accounts WHERE id = 'acc-9'`).run();
    expect(await before()).toStrictEqual(gone);
    await noteCuts(CUTS, [{ kind: 'stay', id: 'acc-9', at: LATER + 3, until: null }]);
    expect(await before()).toStrictEqual(here);
    // 消えていく途中（行は、まだある）なら、もういない。
    await personOf(db, 'acc-9', 'discord-9');
    await noteCuts(CUTS, [{ kind: 'erase', id: 'acc-9', at: LATER + 4, until: null }]);
    expect(await before()).toStrictEqual(gone);
    expect(await before(watchedCuts(env.CUTS, { list: 'fails' }) as unknown as typeof CUTS)).toStrictEqual([null, false]);
    // 行のほうが新しければ、行のとおり。
    await db.prepare(`UPDATE runners SET linked_at = ? WHERE id = ?`).bind(LATER + 2, p).run();
    expect(await before()).toStrictEqual([null, true]);
  });

  test(`${LIST_MAX} 人ずつ。続きは、\`next\` から。抜けも、重なりも無い`, async () => {
    await db.prepare(`WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${LIST_MAX * 2 - 2}) INSERT INTO runners (id, ja, romaji, made_at, added) SELECT 'x' || i, 'x', 'x', 1, 0 FROM n`).run();
    const first = await list();
    expect([first.runners.length, first.next]).toStrictEqual([LIST_MAX, first.runners.at(-1)?.runner.id]);
    const second = await list(null, first.next);
    expect([second.runners.length, second.next]).toStrictEqual([LIST_MAX, null]);
    expect(new Set([...first.runners, ...second.runners].map(({ runner }) => runner.id)).size).toBe(LIST_MAX * 2);
  });
});

test('文の数と、読む・書く行の数（1人 34 件・ほかの記録 1,000 件・本人の同じ記録 1件のとき）', async () => {
  await db.batch([
    db.prepare(`WITH RECURSIVE n (i) AS (SELECT 3 UNION ALL SELECT i + 1 FROM n WHERE i < 34) INSERT INTO records (id, source, placed_as, core, extras, board, total_ms, video, revision, published_at, changed_at) SELECT 'y' || i, r.source, ?1, r.core, r.extras, r.board, r.total_ms, 'own' || i, 1, 1, 1 FROM n JOIN records AS r ON r.id = ?2`).bind(p, r(one)),
    db.prepare(`INSERT INTO record_runners (record_id, seat, runner_id) SELECT id, 0, ?1 FROM records WHERE id LIKE 'y%'`).bind(p),
    db.prepare(`WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000) INSERT INTO records (id, core, extras, board, total_ms, video, revision, published_at, changed_at) SELECT 'x' || i, '{}', '{}', 'b', 1, 'v' || i, 1, 1, 1 FROM n`),
  ]);
  await published(db, me, contentLike({ video: VIDEO_OF(1) }));
  let seen = { statements: 0, read: 0, written: 0 };
  const count = <X extends { readonly meta: { readonly rows_read: number; readonly rows_written: number } }>(all: X[]): X[] => {
    for (const { meta } of all) seen = { statements: seen.statements + 1, read: seen.read + meta.rows_read, written: seen.written + meta.rows_written };
    return all;
  };
  const real = new WeakMap<object, D1PreparedStatement>();
  const kept = (statement: D1PreparedStatement): SharedStatement => {
    const ask = async () => count([await statement.all()])[0] as D1Result;
    const made: SharedStatement = { bind: (...values) => kept(statement.bind(...values)), first: async <X>() => ((await ask()).results[0] as X | undefined) ?? null, all: async <X>() => (await ask()) as D1Result<X>, run: ask };
    real.set(made, statement);
    return made;
  };
  const counted: SharedDb = { prepare: (sql) => kept(env.DB.prepare(sql)), batch: async (statements) => count(await env.DB.batch(statements.map((statement) => real.get(statement) as D1PreparedStatement))) as never };
  const totals = () => {
    const total = seen;
    seen = { statements: 0, read: 0, written: 0 };
    return total;
  };
  expect(await link(p, { discordId: 'discord-1' }, { name: nameLike('Aki'), on: counted })).toMatchObject({ linked: { records: 34, hidden: [r(one)] } });
  const linking = totals();
  expect(await dropRecord(CUTS, db, me, r(two), T)).toHaveProperty('dropped');
  expect(await part(p, 'acc-1', { on: counted })).toMatchObject({ parted: { records: 34, returned: [r(two)] } });
  const parting = totals();
  await listSrcRunners(CUTS, counted, BY, { accountId: null, after: null });
  const listing = totals();
  expect([linking.statements, parting.statements, listing.statements]).toStrictEqual([10, 10, 1]);
  // ほかの人の記録（1,000 件）を、読まない。
  expect([linking.read < 2_000, linking.written < 200, parting.read < 1_500, parting.written < 200, listing.read < 200]).toStrictEqual([true, true, true, true, true]);
});
