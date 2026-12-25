import { DAY_MS, type EpochMs, type RecordContent, recordContentSchema, runDateOf } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { eraseAccount, requestWithdrawal, takeDue } from '../account/withdrawal.ts';
import { grant, invite, uninvite } from '../admin/admission.ts';
import { suspend } from '../admin/measures.ts';
import { cancelWithdrawalOf, listWithdrawals } from '../admin/withdrawals.ts';
import { accountOf, arrive } from '../login/accounts.ts';
import type { Insider } from '../login/admit.ts';
import { readSession, startSession } from '../login/session.ts';
import { listCuts } from '../recovery/cuts.ts';
import { forgetCuts, watchedCuts } from '../recovery/fake-cuts.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { bareLike, breaking, BY, contentLike, EPOCH, everything, forgetRecords, freshKey, nameLike, NOW, personOf, racing, runnerPerson, sent } from './fake-records.ts';
import { eraseRecord, fixRecord, hideRecord, showRecord } from './moderate.ts';
import { listOwn } from './own.ts';
import { eraseSeat, listSeats, placeRecord, type Placing } from './place.ts';
import { dropRecord } from './published.ts';
import { sendRecord } from './requests.ts';
import { listRecordsOf } from './runners.ts';
import { shownRecord, shownRunner } from './shown.ts';

// 記録を、代わりに置く・席の一覧・席を消す（DK-0153・DK-0154）。共有のデータと、切ったものの記録は、試験の実行環境の D1 と Durable Object（手元の入れ物）。

const db: SharedDb = env.DB;
const CUTS = { CUTS: env.CUTS };
const SEAT = '300000000000000001';
const LATE = NOW + 1000;
const NAME = nameLike('Aki');
const rows = async (sql: string) => (await db.prepare(sql).all()).results;
const count = async (table: string) => (await rows(`SELECT COUNT(*) AS n FROM ${table}`))[0]?.['n'];
const accounts = async () => (await rows(`SELECT id, discord_id, created_at, admitted_at, reserved_at FROM accounts ORDER BY id`)) as { id: string; discord_id: string; reserved_at: number | null }[];
/** アカウントも、控えも、記録の表も、履歴も、全部。 */
const whole = async () => JSON.stringify([await everything(db), await accounts(), await rows(`SELECT * FROM invitations ORDER BY 1`), await rows(`SELECT * FROM applications ORDER BY 1`), await rows(`SELECT * FROM withdrawals ORDER BY 1`)]);
const of = (more: Partial<Placing> = {}): Placing => ({ discordId: SEAT, name: NAME, content: bareLike().content, ...more });
const place = (more: Partial<Placing> = {}, now = NOW, on = db) => placeRecord(on, BY, of(more), now);
async function placed(more: Partial<Placing> = {}, now = NOW) {
  const done = await place(more, now);
  if (!('placed' in done)) throw new Error(done.refused);
  return done.placed;
}
/** 取り込む記録の、広い形：古い決まり・走った日なし・YouTube でない動画・編成なし。 */
const wide = (label = 'NMG', url = 'https://clips.twitch.tv/one'): RecordContent => recordContentSchema.parse({ ...bareLike().content, rules: { kind: 'legacy', label }, gameVersion: null, date: null, video: { kind: 'link', url } });
/** 本人が、はじめてログインして、入室を許可された。 */
async function comes(discordId = SEAT, now = LATE): Promise<Insider> {
  const got = await arrive(db, 'approval', { discordId, name: 'someone' }, { keyed: true, halted: false }, now);
  if (typeof got === 'string') throw new Error(got);
  await grant(CUTS, db, BY, got.accountId, now);
  const account = await readSession(db, await startSession(db, got.accountId, EPOCH, now), EPOCH, now);
  return account as Insider;
}
/** `work` の答えが `answer` で、何も変わらない。 */
async function unchanged(work: () => Promise<unknown>, answer: unknown, name = ''): Promise<void> {
  const before = await whole();
  expect(await work(), name).toStrictEqual(answer);
  expect(await whole(), name).toBe(before);
}

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  await forgetCuts();
  await db.prepare(`DELETE FROM invitations`).run();
  await invite(db, BY, SEAT, NOW - 5);
  await db.prepare(`DELETE FROM admin_log`).run();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('置く（placeRecord）', () => {
  test('控えにある番号：席と、走者と、記録と、履歴の行が、入る。すぐに見える。掲載した時刻は、置いた時刻', async () => {
    const done = await placed();
    expect(await accounts()).toStrictEqual([{ id: done.accountId, discord_id: SEAT, created_at: NOW, admitted_at: null, reserved_at: NOW }]);
    expect(done).toStrictEqual({ id: expect.any(String), accountId: expect.any(String), runner: { id: expect.any(String), name: NAME }, seat: true });
    expect(await rows(`SELECT id, revision, published_at, changed_at, hidden_at, dropped_at FROM records`)).toStrictEqual([{ id: done.id, revision: 1, published_at: NOW, changed_at: NOW, hidden_at: null, dropped_at: null }]);
    expect(await rows(`SELECT record_id, seat, runner_id FROM record_runners`)).toStrictEqual([{ record_id: done.id, seat: 0, runner_id: done.runner.id }]);
    expect(await rows(`SELECT account_id, made_at, added, sent_on, renamed_at, named_on FROM runners`)).toStrictEqual([{ account_id: done.accountId, made_at: NOW, added: 0, sent_on: null, renamed_at: null, named_on: null }]);
    expect(await rows(`SELECT at, actor, action, account_id, discord_id, subject FROM admin_log`)).toStrictEqual([{ at: NOW, actor: BY.account, action: 'record-place', account_id: done.accountId, discord_id: null, subject: `record:${done.id}` }]);
    expect(await shownRecord(db, done.id)).toMatchObject({ id: done.id, content: bareLike().content, runners: [done.runner], publishedAt: NOW, route: null });
    expect(await shownRunner(db, done.runner.id)).toMatchObject({ records: [{ id: done.id }] });
    expect(await count('record_requests')).toBe(0);
    // 控えは、残る。
    expect(await count('invitations')).toBe(1);
  });

  test('アカウントのある人（控えが無くても）：席は、できない。名前があれば、渡した名前は、使わない', async () => {
    const me = await runnerPerson(db, 'acc-1', '1', 'Bun');
    const done = await placed({ discordId: '1' });
    expect(done).toMatchObject({ accountId: 'acc-1', runner: { name: nameLike('Bun') }, seat: false });
    expect((await placed({ discordId: '1', name: null, content: contentLike({ video: 'video000001' }).content })).runner).toStrictEqual(done.runner);
    expect((await accounts()).map((row) => [row.id, row.reserved_at])).toStrictEqual([['acc-1', null]]);
    expect((await listOwn(db, me, LATE)).records).toHaveLength(2);
    // 名前の無い人には、渡した名前が付く。
    await personOf(db, 'acc-2', '2');
    expect(await place({ discordId: '2', name: null })).toStrictEqual({ refused: 'no-name' });
    expect((await placed({ discordId: '2' })).runner.name).toStrictEqual(NAME);
  });

  test('広い形の中身（古い決まり・走った日なし・YouTube でない動画・編成なし・区切りの取り方なし）も、任意の部分が全部ある中身も、そのまま入る', async () => {
    const all = contentLike({ video: 'video000001' }).content;
    const current = recordContentSchema.parse({ ...bareLike().content, rules: { ...bareLike().content.rules, blessing: null }, video: { kind: 'link', url: 'https://example.com/v/2' }, date: null });
    const splits = recordContentSchema.parse({ ...all, measuredBy: null, video: { kind: 'youtube', id: 'video000002', startMs: null } });
    for (const content of [wide(), all, current, splits]) expect((await shownRecord(db, (await placed({ content })).id))?.content).toStrictEqual(content);
    expect(await count('accounts')).toBe(1);
    expect(await count('runners')).toBe(1);
  });

  test('編成が、区分に合わないと分かれば、断る（category）。決められないとき（編成が無い・表に無いキャラ）は、置く', async () => {
    const member = contentLike().content.team?.[0];
    const food = (team: unknown, n: number) => contentLike({ conditions: { food: true }, team, video: `video00000${n}` }).content;
    await unchanged(() => place({ content: food([{ ...member, constellation: 6 }], 1) }), { refused: 'category' });
    for (const [n, team] of [null, [{ ...member, character: 'nobody' }], [member]].entries()) expect(await place({ content: food(team, n) }), String(n)).toHaveProperty('placed');
  });

  test('走った日は、明日まで（日の替わり目は、日本時間の5時）', async () => {
    const [tomorrow, later] = [1, 2].map((days) => runDateOf((NOW + days * DAY_MS) as EpochMs));
    await unchanged(() => place({ content: contentLike({ date: later }).content }), { refused: 'date' });
    expect(await place({ content: contentLike({ date: tomorrow }).content })).toHaveProperty('placed');
  });

  test('置けない相手：控えにもアカウントにも無い番号・止められている・退会の予約をしている・名前が無い。何も変わらない', async () => {
    await unchanged(() => place({ discordId: '300000000000000009' }), { refused: 'not-invited' });
    await unchanged(() => place({ name: null }), { refused: 'no-name' });
    await unchanged(() => place({ discordId: '300000000000000009', name: null }), { refused: 'not-invited' });
    await suspend(CUTS, db, BY, SEAT, NOW + 100, NOW);
    await unchanged(() => place(), { refused: 'suspended' });
    await unchanged(() => place({ name: null }), { refused: 'suspended' });
    // 期限が過ぎれば、置ける。
    expect(await place({}, NOW + 100)).toHaveProperty('placed');
    await suspend(CUTS, db, BY, SEAT, null, NOW + 100);
    await unchanged(() => place({ content: wide() }, LATE), { refused: 'suspended' });
    await db.prepare(`DELETE FROM suspensions`).run();
    const me = await comes();
    await requestWithdrawal(CUTS, db, me, LATE);
    await unchanged(() => place({ content: wide() }, LATE), { refused: 'withdrawing' });
    await takeDue(db, LATE + 30 * DAY_MS);
    await unchanged(() => place({ content: wide() }, LATE), { refused: 'withdrawing' });
  });

  test('アカウントがあって、名前がまだ無い人：名前を渡さなければ no-name。止められている・退会の予約をしているときは、渡した名前も、入らない', async () => {
    const other = '300000000000000002';
    const me = await personOf(db, 'account-new', other);
    await unchanged(() => place({ discordId: other, name: null }), { refused: 'no-name' });
    await suspend(CUTS, db, BY, other, NOW + 100, NOW);
    await unchanged(() => place({ discordId: other }), { refused: 'suspended' });
    await db.prepare(`DELETE FROM suspensions`).run();
    await requestWithdrawal(CUTS, db, me, NOW);
    await unchanged(() => place({ discordId: other }), { refused: 'withdrawing' });
    expect(await count('runners')).toBe(0);
  });

  test('同じ人の、同じ決まり・同じ動画の、記録（取り下げたものも）か申請があれば、twice と、その番号。違えば、置く。ほかの人の、同じ動画も、置く', async () => {
    const first = await placed();
    await unchanged(() => place({}, LATE), { refused: 'twice', other: { kind: 'record', id: first.id } });
    await unchanged(() => place({ content: contentLike().content, name: null }, LATE), { refused: 'twice', other: { kind: 'record', id: first.id } });
    // 古い決まりは、呼び名ごと。YouTube でない動画は、URL ごと。
    const old = await placed({ content: wide() });
    await unchanged(() => place({ content: { ...wide(), description: '別の説明' } }), { refused: 'twice', other: { kind: 'record', id: old.id } });
    for (const content of [wide('OLD'), wide('NMG', 'https://clips.twitch.tv/two'), { ...wide(), video: bareLike().content.video }, { ...bareLike().content, video: wide().video }, contentLike({ conditions: { wl8: true } }).content]) expect(await place({ content })).toHaveProperty('placed');
    await runnerPerson(db, 'acc-1', '1', 'Bun');
    expect(await place({ discordId: '1' })).toHaveProperty('placed');
    const me = await comes();
    await dropRecord(CUTS, db, me, first.id, LATE);
    await unchanged(() => place({}, LATE), { refused: 'twice', other: { kind: 'record', id: first.id } });
    const waits = await sent(db, me, contentLike({ video: 'video000009' }));
    await unchanged(() => place({ content: bareLike({ video: 'video000009' }).content }, LATE), { refused: 'twice', other: { kind: 'request', id: waits } });
  });

  test('同じものを、同時に、いくつ送っても、記録も、席も、名前も、履歴も、1つ', async () => {
    for (const content of [bareLike().content, wide()]) {
      await forgetRecords(db);
      const got = await Promise.all(Array.from({ length: 6 }, () => place({ content })));
      const ids = got.flatMap((one) => ('placed' in one ? [one.placed.id] : []));
      expect(ids).toHaveLength(1);
      for (const one of got) if ('refused' in one) expect(one).toStrictEqual({ refused: 'twice', other: { kind: 'record', id: ids[0] } });
      for (const table of ['accounts', 'runners', 'records', 'record_runners', 'admin_log']) expect(await count(table), table).toBe(1);
    }
    // 違う記録なら、どれも入る。席と名前は、1つ。
    await forgetRecords(db);
    const got = await Promise.all([1, 2, 3, 4].map((n) => place({ content: contentLike({ video: `video00000${n}` }).content })));
    expect(got.every((one) => 'placed' in one)).toBe(true);
    for (const [table, n] of [['accounts', 1], ['runners', 1], ['records', 4], ['record_runners', 4], ['admin_log', 4]] as const) expect(await count(table), table).toBe(n);
  });

  test('取引の、どの文が落ちても、何も変わらない。やり直せば、入る', async () => {
    let size = 0;
    const counting: SharedDb = {
      prepare: (sql) => db.prepare(sql),
      batch: (statements) => {
        size = statements.length;
        return Promise.reject(new Error('not sent'));
      },
    };
    await expect(place({}, NOW, counting)).rejects.toThrow('not sent');
    expect(size).toBe(6);
    const before = await whole();
    for (let n = 0; n < size; n++) {
      await expect(place({}, NOW, breaking(db, n)), String(n)).rejects.toThrow();
      expect(await whole(), String(n)).toBe(before);
    }
    expect(await place()).toHaveProperty('placed');
  });

  test('見てから書くまでに、止められた・予約した・控えが消えた・本人がログインした・同じ記録が入った', async () => {
    const cases: readonly (readonly [string, () => Promise<unknown>, unknown])[] = [
      ['止められた', () => suspend(CUTS, db, BY, SEAT, null, NOW), { refused: 'suspended' }],
      ['控えが消えた', () => uninvite(db, BY, SEAT, NOW), { refused: 'not-invited' }],
      ['同じ記録が入った', () => placed(), { refused: 'twice', other: { kind: 'record', id: expect.any(String) } }],
      ['本人がログインした', () => comes(SEAT, NOW), { placed: { id: expect.any(String), accountId: expect.any(String), runner: { id: expect.any(String), name: NAME }, seat: false } }],
      ['予約した', async () => requestWithdrawal(CUTS, db, await comes(SEAT, NOW), NOW), { refused: 'withdrawing' }],
    ];
    for (const [name, work, answer] of cases) {
      await forgetRecords(db);
      await invite(db, BY, SEAT, NOW - 5);
      let done = false;
      const once = () => (done ? Promise.resolve() : ((done = true), work()));
      expect(await place({}, NOW, racing(db, once)), name).toStrictEqual(answer);
      expect(await count('records'), name).toBe('placed' in (answer as object) || name === '同じ記録が入った' ? 1 : 0);
    }
  });
});

describe('置いた記録の、そのあと', () => {
  test('本人が、はじめてログインすると、そのまま、本人の記録（番号も、名前も、同じ）。知らせにも出る。取り下げ・申請も、できる', async () => {
    const [one, two] = [await placed(), await placed({ content: wide() }, NOW + 1)];
    const me = await comes();
    expect(await accountOf(db, SEAT)).toBe(one.accountId);
    const own = await listOwn(db, me, LATE);
    expect(own.runner).toStrictEqual(one.runner);
    expect(own.records.map((record) => record.id)).toStrictEqual([two.id, one.id]);
    expect(own.notices).toStrictEqual([{ id: two.id, what: 'placed', at: NOW + 1 }, { id: one.id, what: 'placed', at: NOW }]);
    expect(await dropRecord(CUTS, db, me, one.id, LATE)).toHaveProperty('dropped');
    expect(await sendRecord(db, me, freshKey(), contentLike({ video: 'video000005' }), LATE)).toHaveProperty('sent');
  });

  test('管理者の操作（直す・隠す・見せる・消す）は、席だけの人の記録にも、同じに効く。編成の分からない記録も、分からないまま、直せる', async () => {
    const content = contentLike({ conditions: { food: true }, team: null }).content;
    const { id } = await placed({ content });
    const next = recordContentSchema.parse({ ...content, gameVersion: '6.5' });
    expect(await fixRecord(CUTS, db, BY, { id, revision: 1 }, next, LATE)).toStrictEqual({ fixed: { revision: 2 } });
    const member = contentLike().content.team?.[0];
    await unchanged(() => fixRecord(CUTS, db, BY, { id, revision: 2 }, recordContentSchema.parse({ ...content, team: [{ ...member, artifacts: null }] }), LATE), 'unfit', '編成は、足せない');
    expect(await hideRecord(CUTS, db, BY, id, LATE + 1)).toStrictEqual({ hidden: true });
    expect(await shownRecord(db, id)).toBeNull();
    expect(await showRecord(CUTS, db, BY, { id, revision: 2 }, LATE + 2)).toStrictEqual({ shown: true });
    expect(await eraseRecord(CUTS, db, BY, id, LATE + 3)).toStrictEqual({ erased: true });
    expect(await count('records')).toBe(0);
    // 決められていた中身を、決められない中身には、直せない。
    const known = await placed({ content: contentLike({ conditions: { food: true }, video: 'video000001' }).content });
    await unchanged(() => fixRecord(CUTS, db, BY, { id: known.id, revision: 1 }, contentLike({ conditions: { food: true }, video: 'video000001', team: [{ ...member, character: 'nobody' }] }).content, LATE), { refused: 'category' });
  });

  test('1人の記録の一覧に、席だけかが出る', async () => {
    const { runner } = await placed();
    const seen = async () => (await listRecordsOf(CUTS, db, BY, { id: runner.id, state: 'shown', after: null })) as { seat: boolean };
    expect((await seen()).seat).toBe(true);
    await comes();
    expect((await seen()).seat).toBe(false);
  });
});

describe('席の一覧（listSeats）', () => {
  test('席だけの人：番号・走者・作った時刻・記録の数（隠した・取り下げたものも）・申請の数。新しい順。ログインした席と、消し始めた席は、出ない', async () => {
    expect(await listSeats(db, BY)).toStrictEqual({ seats: [], total: 0 });
    await runnerPerson(db, 'acc-1', '1', 'Bun');
    const [two, three] = ['300000000000000002', '300000000000000003'];
    for (const id of [two, three]) await invite(db, BY, id, NOW);
    const one = await placed();
    await placed({ content: wide() });
    await hideRecord(CUTS, db, BY, one.id, NOW);
    const second = await placed({ discordId: two, name: nameLike('Cho') }, NOW + 5);
    const third = await placed({ discordId: three, name: nameLike('Dan') }, NOW + 6);
    expect(await listSeats(db, BY)).toStrictEqual({
      seats: [
        { accountId: third.accountId, discordId: three, runner: third.runner, reservedAt: NOW + 6, records: 1, requests: 0 },
        { accountId: second.accountId, discordId: two, runner: second.runner, reservedAt: NOW + 5, records: 1, requests: 0 },
        { accountId: one.accountId, discordId: SEAT, runner: one.runner, reservedAt: NOW, records: 2, requests: 0 },
      ],
      total: 3,
    });
    await comes(two);
    await eraseRecord(CUTS, db, BY, third.id, LATE);
    expect((await listSeats(db, BY)).seats.map((seat) => [seat.discordId, seat.records])).toStrictEqual([[three, 0], [SEAT, 2]]);
    await eraseSeat(CUTS, db, BY, third.accountId, LATE);
    expect((await listSeats(db, BY)).seats.map((seat) => seat.discordId)).toStrictEqual([SEAT]);
  });
});

describe('席を消す（eraseSeat）', () => {
  /** 席だけがある（置いた記録は、消した）。 */
  async function emptied(discordId = SEAT) {
    const done = await placed({ discordId });
    await eraseRecord(CUTS, db, BY, done.id, NOW);
    await db.prepare(`DELETE FROM admin_log`).run();
    return done;
  }
  const sweep = async (now = LATE) => {
    for (const leaving of await takeDue(db, now)) await eraseAccount(db, leaving);
  };

  test('記録の無い席：消し始めた印が付き、行は、時刻で動く処理で消える（走者も）。履歴に1行。切ったものの記録に入る。控えは、残る', async () => {
    const { accountId } = await emptied();
    expect(await eraseSeat(CUTS, db, BY, accountId, LATE)).toStrictEqual({ erased: true });
    expect(await rows(`SELECT * FROM withdrawals`)).toStrictEqual([{ account_id: accountId, requested_at: LATE, due_at: LATE, erasing_at: LATE }]);
    expect(await rows(`SELECT at, actor, action, account_id, discord_id, subject FROM admin_log`)).toStrictEqual([{ at: LATE, actor: BY.account, action: 'seat-erase', account_id: accountId, discord_id: null, subject: null }]);
    expect((await listCuts(CUTS)).filter((cut) => cut.kind === 'erase')).toStrictEqual([{ kind: 'erase', id: accountId, at: LATE, until: null }]);
    // 退会の予約の一覧では、Discord の番号が、空。取り消せない。
    expect(await listWithdrawals(db, BY)).toMatchObject({ withdrawals: [{ accountId, discordId: null, erasing: true }], total: 1 });
    expect(await cancelWithdrawalOf(CUTS, db, BY, accountId, LATE)).toBe(false);
    await sweep();
    for (const table of ['accounts', 'runners', 'withdrawals']) expect(await count(table), table).toBe(0);
    expect(await rows(`SELECT discord_id FROM invitations`)).toStrictEqual([{ discord_id: SEAT }]);
  });

  test('消し始めてから、行が消えるまでに、本人が来ても、同じ番号に、もう1度、置いても、新しい行ができる。前の行が消えても、残る', async () => {
    for (const next of [async () => (await comes()).id, async () => (await placed({}, LATE)).accountId]) {
      await forgetRecords(db);
      await invite(db, BY, SEAT, NOW);
      const { accountId } = await emptied();
      await eraseSeat(CUTS, db, BY, accountId, LATE);
      const made = await next();
      expect(made).not.toBe(accountId);
      const before = [(await accounts()).filter((row) => row.id === made), await count('invitations')];
      await sweep();
      expect([await accounts(), await count('invitations')]).toStrictEqual(before);
    }
  });

  test('記録（隠したもの・取り下げたものも）か、待っている申請があれば、in-use。席でない人・無い番号・もう消し始めた席は、gone。何も変わらない', async () => {
    const { accountId, id } = await placed();
    await unchanged(() => eraseSeat(CUTS, db, BY, accountId, LATE), { refused: 'in-use' });
    await hideRecord(CUTS, db, BY, id, LATE);
    await unchanged(() => eraseSeat(CUTS, db, BY, accountId, LATE), { refused: 'in-use' });
    await db.prepare(`UPDATE records SET dropped_at = 5, due_at = 6`).run();
    await unchanged(() => eraseSeat(CUTS, db, BY, accountId, LATE), { refused: 'in-use' });
    // 前の時点に戻したあとの席：記録が、申請になっている。
    await db.prepare(`DELETE FROM records`).run();
    const other = await runnerPerson(db, 'acc-1', '1', 'Bun');
    await sent(db, other);
    await db.prepare(`UPDATE record_requests SET account_id = ?`).bind(accountId).run();
    expect((await listSeats(db, BY)).seats).toMatchObject([{ accountId, records: 0, requests: 1 }]);
    await unchanged(() => eraseSeat(CUTS, db, BY, accountId, LATE), { refused: 'in-use' });
    // 断った申請だけなら、消せる。
    await db.prepare(`UPDATE record_requests SET declined_at = 5, declined_for = 'video'`).run();
    for (const gone of ['acc-1', 'acc-none']) await unchanged(() => eraseSeat(CUTS, db, BY, gone, LATE), { refused: 'gone' }, gone);
    expect(await eraseSeat(CUTS, db, BY, accountId, LATE)).toStrictEqual({ erased: true });
    await unchanged(() => eraseSeat(CUTS, db, BY, accountId, LATE + 1), { refused: 'gone' });
    expect((await listCuts(CUTS)).filter((cut) => cut.kind === 'erase')).toHaveLength(1);
  });

  test('ログインした席（入室の前でも）は、gone。消す前に本人が来た・記録が置かれたときも、消さない', async () => {
    const { accountId } = await emptied();
    expect(await eraseSeat(CUTS, racing(db, () => placed({ content: wide() }, LATE)), BY, accountId, LATE)).toStrictEqual({ refused: 'in-use' });
    await db.prepare(`DELETE FROM records`).run();
    expect(await eraseSeat(CUTS, racing(db, () => arrive(db, 'open', { discordId: SEAT, name: 'x' }, { keyed: false, halted: false }, LATE)), BY, accountId, LATE)).toStrictEqual({ refused: 'gone' });
    expect(await count('withdrawals')).toBe(0);
    expect(await accountOf(db, SEAT)).toBe(accountId);
  });

  test('同時に、いくつ来ても、消すのは1回。取引の、どの文が落ちても、何も変わらない。切ったものの記録に書けなくても、消し始める', async () => {
    const { accountId } = await emptied();
    const before = await whole();
    for (let n = 0; n < 4; n++) {
      await expect(eraseSeat(CUTS, breaking(db, n), BY, accountId, LATE), String(n)).rejects.toThrow();
      expect(await whole(), String(n)).toBe(before);
    }
    expect(await listCuts(CUTS)).not.toContainEqual(expect.objectContaining({ kind: 'erase' }));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const got = await Promise.all(Array.from({ length: 4 }, () => eraseSeat(watchedCuts(env.CUTS, { note: 'fails' }), db, BY, accountId, LATE)));
    expect(got.filter((one) => 'erased' in one)).toHaveLength(1);
    expect(await count('admin_log')).toBe(1);
    expect(await count('withdrawals')).toBe(1);
  });
});
