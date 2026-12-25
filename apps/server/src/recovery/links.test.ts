import type { RecordContent } from '@eliterundb/domain';
import { env, evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { requestWithdrawal, takeDue, WITHDRAW_WAIT_MS } from '../account/withdrawal.ts';
import { invite } from '../admin/admission.ts';
import { listLog } from '../admin/log.ts';
import { cancelWithdrawalOf } from '../admin/withdrawals.ts';
import { QUIET_WATCH } from '../catalog/fake-source.ts';
import type { Insider } from '../login/admit.ts';
import { approve, BY, contentLike, forgetRecords, freshKey, nameLike, NOW, personOf, published, racing, runnerPerson } from '../records/fake-records.ts';
import { type FakeRun, fakeSrc, runLike, userLike } from '../records/fake-src.ts';
import { eraseRecord, fixRecord, hideRecord, showRecord } from '../records/moderate.ts';
import { readOwn } from '../records/own.ts';
import { eraseSeat, listSeats } from '../records/place.ts';
import { addParts, dropRecord, narrowRecord } from '../records/published.ts';
import { sendFix } from '../records/requests.ts';
import { shownRecord } from '../records/shown.ts';
import { linkRunner, listSrcRunners, partRunner } from '../records/src-link.ts';
import { lookAtNext, lookAtRun, placeRun, takeNext } from '../records/src-place.ts';
import { isReadable, type Readable, srcRunOf } from '../records/src-rules.ts';
import { runScheduled } from '../scheduled.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { CUT_SCHEMA } from './cut-log.ts';
import { CUT_KEEP_MS, CUT_LOG_NAME, type Cut, listCuts, noteCuts, refillCuts } from './cuts.ts';
import { forgetBackups } from './fake-backups.ts';
import { forgetCuts, restore, snapshot, watchedCuts } from './fake-cuts.ts';
import { beat } from './pulse.ts';
import { type Applied, reapplyCuts } from './reapply.ts';
import { lookAt, prepareRollback, restoreBackup, takeNow } from './restore.ts';

// 走者の結び付き（DK-0166）を、前の時点に戻す：外したことは、戻らない。結び付けたことは、管理者が、もう1度する（退会の予約をしている人だけは、
// 当て直しで結び付く）。まちがいだった結び付きは、前の先から外せば、もう戻らない。どの戻し方でも、退会した・退会の予約をした人の記録は、もとの走者の
// 名前で、見えるようにならない。

const db: SharedDb = env.DB;
const HOUR = 60 * 60 * 1000;
const OPEN = { DB: env.DB, USER: env.USER, CUTS: env.CUTS, BACKUPS: env.BACKUPS, ...QUIET_WATCH };
const HALTED = { ...OPEN, HALT: 'site' };
/** 戻す先・そのあとの操作・支度・当て直しの時刻。 */
const [THEN, LATER, READY, BACK] = [NOW + HOUR, NOW + 2 * HOUR, NOW + 5 * HOUR, NOW + 6 * HOUR];
const at = (n: number) => NOW - 2_000 * HOUR + n * HOUR;
/** `person` 番めの人の、`n` 番めの走り。 */
const run = (n: number, person = 1): FakeRun => runLike(n, at(n), { players: { data: [userLike(`u000000${person}`, `Src ${person}`)] } });
const readOf = async (one: FakeRun): Promise<Readable> => {
  const read = (await srcRunOf(one))?.read;
  if (read === undefined || !isReadable(read)) throw new Error('unreadable');
  return read;
};
const rows = async (sql: string) => (await db.prepare(sql).all()).results;
/** その記録の、だれにでも見える名前（見えなければ、null）。 */
const seen = async (record: string) => (await shownRecord(db, record))?.runners[0]?.name.romaji ?? null;
const seatOf = async (record: string) => (await rows(`SELECT n.account_id, n.id FROM record_runners AS s JOIN runners AS n ON n.id = s.runner_id WHERE s.record_id = '${record}'`))[0]?.['account_id'];
const linkOf = async (id: string) => (await rows(`SELECT linked_to, linked_at FROM runners WHERE id = '${id}'`))[0] ?? null;
const [LINKED_BEFORE, FREE] = [(accountId: string) => ({ linked: null, linkedBefore: { accountId, withdrawing: false, erased: false } }), { linked: null, linkedBefore: null }];
const standingOf = async (one: FakeRun) => {
  const looked = await lookAtRun(env, db, BY, fakeSrc([one]).get, one.id);
  return 'run' in looked ? looked.run.standing : null;
};

type Way = 'ready' | 'copy' | 'old' | 'none';
const WAYS: readonly Way[] = ['ready', 'copy', 'old', 'none'];
/** いまの姿へ戻る：`work` をして、`way` の戻し方で、いまの姿に戻して、当て直す。 */
async function backAfter(way: Way, work: () => Promise<unknown>): Promise<Applied> {
  expect(await beat(OPEN, db, THEN - 1, true)).toBe('level');
  if (way === 'copy' || way === 'old') expect(await takeNow(OPEN, BY, THEN)).toStrictEqual({ takenAt: THEN });
  const then = await snapshot(db);
  expect(await beat(OPEN, db, THEN + 1, true)).toBe('level');
  await work();
  expect(await beat(OPEN, db, READY - 1, true)).toBe('level');
  if (way === 'copy') {
    const restored = await restoreBackup(HALTED, BY, { takenAt: THEN, anyway: false }, READY);
    if (restored === null || 'refused' in restored) throw new Error(`not restored: ${JSON.stringify(restored)}`);
    return restored.applied;
  }
  if (way === 'ready') expect(await prepareRollback(HALTED, BY, THEN + 1, READY)).toStrictEqual({ noted: true, before: READY });
  await restore(db, then);
  const applied = await reapplyCuts(HALTED, BY, way !== 'ready', BACK);
  if (applied === null || 'refused' in applied) throw new Error(`not applied: ${JSON.stringify(applied)}`);
  return applied;
}
async function place(runs: readonly FakeRun[], now = NOW): Promise<void> {
  await db.prepare(`DELETE FROM src_state`).run();
  const site = fakeSrc([...runs]);
  const looked = await lookAtNext(env, db, BY, site.get, now);
  if ('failure' in looked) throw new Error(looked.failure);
  expect(await takeNext(env, db, BY, site.get, { stamp: looked.stamp, place: looked.runs.map(({ id }) => id) }, now)).toMatchObject({ left: [] });
}
async function link(id: string, to: string, now: number): Promise<void> {
  expect(await linkRunner(env, db, BY, { id, to: { accountId: to }, name: null }, now)).toHaveProperty('linked');
}
async function part(id: string, from: string, now: number): Promise<void> {
  expect(await partRunner(env, db, BY, { id, accountId: from }, now)).toHaveProperty('parted');
}
/** 一覧の、走者ごとの、前に結び付けてあった先。 */
const beforeIn = async () => Object.fromEntries((await listSrcRunners(env, db, BY, { accountId: null, after: null })).runners.map(({ runner, linkedBefore }) => [runner.id, linkedBefore]));

let me: Insider;
let [p, one, two] = ['', '', ''];

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  for (const table of ['invitations', 'pulse']) await db.prepare(`DELETE FROM ${table}`).run();
  await forgetCuts();
  await forgetBackups();
  await place([run(1), run(2)]);
  const reads = await Promise.all([run(1), run(2)].map(readOf));
  [p, one, two] = [String(reads[0]?.runner), String(reads[0]?.record), String(reads[1]?.record)];
  me = await runnerPerson(db, 'acc-1', '700000000000000001', 'Aki');
  await runnerPerson(db, 'acc-2', '700000000000000002', 'Bun');
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(WAYS)('戻し方：%s', (way) => {
  test('戻した先より後に、結び付けた：結び付きは、無くなり、もとの走者の名前で見える。候補と、走者の一覧に、前の先が出る。もう1度、結び付けられる', async () => {
    const applied = await backAfter(way, () => link(p, 'acc-1', LATER));
    expect(applied.changed).toMatchObject({ 'runner-link': 0, 'runner-part': 0 });
    expect([await linkOf(p), await seen(one), await seen(two)]).toStrictEqual([{ linked_to: null, linked_at: null }, 'Src 1', 'Src 1']);
    expect(await standingOf(run(3))).toMatchObject({ cuts: [], ...LINKED_BEFORE('acc-1') });
    expect((await listSrcRunners(env, db, BY, { accountId: null, after: null })).runners.map(({ linked, linkedBefore }) => [linked, linkedBefore])).toStrictEqual([[null, { accountId: 'acc-1', erased: false }]]);
    // 前の先が分かっていても、続きは、まとめて載る（もとの走者の記録になる）。
    await place([run(3)], BACK + 1);
    await link(p, 'acc-1', BACK + 2);
    expect(await Promise.all([one, two, (await readOf(run(3))).record].map(seen))).toStrictEqual(['Aki', 'Aki', 'Aki']);
    expect(await standingOf(run(4))).toMatchObject({ linked: { accountId: 'acc-1' }, linkedBefore: null });
  });

  test('戻して無くなった、まちがいの結び付きを、前の先から外す：もう1度戻しても、その人が退会しても、結び付かない。記録は、もとの名前で残る', async () => {
    await backAfter(way, () => link(p, 'acc-1', LATER));
    const then = await snapshot(db);
    const press = (accountId: string, now: number) => partRunner(env, db, BY, { id: p, accountId }, now);
    expect(await press('acc-2', BACK + 1)).toStrictEqual({ refused: 'not-linked' });
    expect(await beforeIn()).toStrictEqual({ [p]: { accountId: 'acc-1', erased: false } });
    // 時計が戻っていても、結び付けた時刻より、あと。
    expect(await press('acc-1', LATER - 1)).toStrictEqual({ parted: { runner: { id: p, name: { ja: 'Src 1', romaji: 'Src 1' } }, records: 2, returned: [], altered: [], requests: 0, withdrawing: false } });
    expect([await linkOf(p), await beforeIn(), await seen(one)]).toStrictEqual([{ linked_to: null, linked_at: LATER + 1 }, { [p]: null }, 'Src 1']);
    expect((await listCuts(env)).filter(({ id }) => id === p)).toStrictEqual([{ kind: 'runner-part', id: p, at: LATER + 1, until: null }]);
    expect((await listLog(db, BY)).entries[0]).toMatchObject({ at: LATER - 1, action: 'runner-part', accountId: 'acc-1', subject: `runner:${p}` });
    expect(await press('acc-1', BACK + 2)).toStrictEqual({ refused: 'not-linked' });
    await requestWithdrawal(env, db, me, BACK + 3);
    await restore(db, then);
    expect(await reapplyCuts(HALTED, BY, true, BACK + 4)).toMatchObject({ changed: { withdraw: 1, 'runner-link': 0, 'runner-part': 0 } });
    expect([await linkOf(p), await seen(one), await beforeIn()]).toStrictEqual([{ linked_to: null, linked_at: null }, 'Src 1', { [p]: null }]);
    for (let hour = 1; hour <= 3; hour++) await runScheduled(OPEN, BACK + WITHDRAW_WAIT_MS + hour * HOUR);
    expect([await rows(`SELECT id FROM accounts`), await seen(one), await seen(two)]).toStrictEqual([[{ id: 'acc-2' }], 'Src 1', 'Src 1']);
  });

  test('戻した先より後に、外した：外れる。席 0 も、もとの走者に戻る。取り下げてあった記録は、戻って、隠れる。直す申請は、入らない', async () => {
    await link(p, 'acc-1', NOW);
    const applied = await backAfter(way, async () => {
      await dropRecord(env, db, me, one, LATER);
      const content = (await readOwn(db, me, two))?.record?.content as RecordContent;
      expect(await sendFix(db, me, freshKey(), { id: two, revision: 1 }, { content: { ...content, date: '2026-11-19' as never }, route: null }, LATER)).toHaveProperty('sent');
      await part(p, 'acc-1', LATER + 1);
    });
    expect(applied.changed).toMatchObject({ 'runner-link': 0, 'runner-part': 1, 'record-hide': 1 });
    expect([await linkOf(p), await seatOf(one), await seatOf(two)]).toStrictEqual([{ linked_to: null, linked_at: LATER + 1 }, null, null]);
    expect([await seen(one), await seen(two)]).toStrictEqual([null, 'Src 1']);
    expect(await rows(`SELECT id FROM record_requests`)).toStrictEqual([]);
    expect(await standingOf(run(3))).toMatchObject(FREE);
  });

  test('戻した先より後に、ほかの人へ結び付け直した：前の人からは、外れる', async () => {
    await link(p, 'acc-1', NOW);
    const applied = await backAfter(way, async () => {
      await part(p, 'acc-1', LATER);
      await link(p, 'acc-2', LATER + 1);
    });
    expect(applied.changed).toMatchObject({ 'runner-link': 1 });
    expect([await linkOf(p), await seen(one)]).toStrictEqual([{ linked_to: null, linked_at: LATER + 1 }, 'Src 1']);
    expect(await standingOf(run(3))).toMatchObject(LINKED_BEFORE('acc-2'));
  });

  test('戻した先より後に、結び付けて、その人が、退会の予約をした：結び付いた姿に戻り、見えない。期限が来たら、一緒に消える', async () => {
    const applied = await backAfter(way, async () => {
      await link(p, 'acc-1', LATER);
      await requestWithdrawal(env, db, me, LATER + 1);
    });
    expect(applied.changed).toMatchObject({ withdraw: 1, 'runner-link': 1 });
    expect([await linkOf(p), await seatOf(one), await seen(one), await seen(two)]).toStrictEqual([{ linked_to: 'acc-1', linked_at: LATER }, 'acc-1', null, null]);
    for (let hour = 1; hour <= 3; hour++) await runScheduled(OPEN, BACK + WITHDRAW_WAIT_MS + hour * HOUR);
    expect([await rows(`SELECT id FROM accounts`), await rows(`SELECT id FROM records`), await linkOf(p)]).toStrictEqual([[{ id: 'acc-2' }], [], null]);
    expect((await listCuts(env)).filter(({ kind }) => kind === 'runner-erase').map(({ id }) => id)).toContain(p);
  });

  test('結び付いた人が、戻した先より後に、退会した：走者も、記録も、もう1度消える。消した走りは、載らない', async () => {
    await link(p, 'acc-1', NOW - HOUR);
    await backAfter(way, async () => {
      await requestWithdrawal(env, db, me, LATER - WITHDRAW_WAIT_MS);
      await runScheduled(OPEN, LATER);
      expect(await rows(`SELECT id FROM records`)).toStrictEqual([]);
    });
    expect([await seen(one), await linkOf(p)]).toStrictEqual([null, null]);
    // 記録の行は、だれにもつながらない姿（見えない）になり、1日に1回の後始末で消える。
    for (let hour = 1; hour <= 24; hour++) await runScheduled(OPEN, BACK + hour * HOUR);
    expect([await rows(`SELECT id FROM accounts`), await rows(`SELECT id FROM records`)]).toStrictEqual([[{ id: 'acc-2' }], []]);
    const site = fakeSrc([run(1)]);
    const looked = await lookAtRun(env, db, BY, site.get, run(1).id);
    expect('run' in looked && (await placeRun(env, db, BY, site.get, { id: run(1).id, stamp: looked.stamp }, BACK + 25 * HOUR))).toStrictEqual({ refused: 'erased' });
  });

  test('戻した先より後に、結び付けてから退会した：走者も、一緒に消える', async () => {
    await backAfter(way, async () => {
      await link(p, 'acc-1', LATER - HOUR / 2);
      await requestWithdrawal(env, db, me, LATER - WITHDRAW_WAIT_MS);
      await runScheduled(OPEN, LATER);
      expect(await rows(`SELECT id FROM records`)).toStrictEqual([]);
    });
    expect([await seen(one), await linkOf(p)]).toStrictEqual([null, null]);
    // 記録の行は、だれにもつながらない姿（見えない）になり、1日に1回の後始末で消える。
    for (let hour = 1; hour <= 24; hour++) await runScheduled(OPEN, BACK + hour * HOUR);
    expect([await rows(`SELECT id FROM accounts`), await rows(`SELECT id FROM records`)]).toStrictEqual([[{ id: 'acc-2' }], []]);
  });

  test('戻した先より後に、席を作って結び付けた：写しがあれば、もう1度結び付けられる。写しが無くて、アカウントが無くなったら、その走者の記録は、隠れる', async () => {
    const number = '700000000000000009';
    let seat = '';
    await invite(db, BY, number, NOW);
    const applied = await backAfter(way, async () => {
      const done = await linkRunner(env, db, BY, { id: p, to: { discordId: number }, name: nameLike('Cho') }, LATER);
      if (!('linked' in done)) throw new Error(JSON.stringify(done));
      seat = done.linked.accountId;
    });
    const back = (await rows(`SELECT id FROM accounts WHERE id = '${seat}'`)).length > 0;
    // アカウントが足し直されるのは、戻す前の写しがあるとき：支度をした巻き戻しと、写しから戻したとき。
    expect(back).toBe(way === 'ready' || way === 'copy');
    expect(applied.changed['runner-link']).toBe(back ? 0 : 2);
    expect([await seen(one), await seen(two), await linkOf(p)]).toStrictEqual([back ? 'Src 1' : null, back ? 'Src 1' : null, { linked_to: null, linked_at: null }]);
    if (back) await link(p, seat, BACK + 1);
    else expect(await linkRunner(env, db, BY, { id: p, to: { discordId: number }, name: nameLike('Cho') }, BACK + 1)).toMatchObject({ linked: { seat: true } });
    expect(await seatOf(one)).not.toBeNull();
  });

  test('退会の予約を取り消した人とは、当て直しでは、結び付かない（管理者が、もう1度する）', async () => {
    await backAfter(way, async () => {
      await link(p, 'acc-1', LATER);
      await requestWithdrawal(env, db, me, LATER + 1);
      expect(await cancelWithdrawalOf(env, db, BY, 'acc-1', LATER + 2)).toBe(true);
    });
    expect([await linkOf(p), await seen(one)]).toStrictEqual([{ linked_to: null, linked_at: null }, 'Src 1']);
  });

  test('戻した先より後に、外して、同じ人へ、もう1度結び付けた：結び付いたまま。戻した先より前に外してあって、結び付けて、また外した：外れたまま', async () => {
    await link(p, 'acc-1', NOW + 5);
    const again = await backAfter(way, async () => {
      await part(p, 'acc-1', LATER);
      await link(p, 'acc-1', LATER + 1);
    });
    expect(again.changed).toMatchObject({ 'runner-link': 0, 'runner-part': 0 });
    expect([await linkOf(p), await seen(one)]).toStrictEqual([{ linked_to: 'acc-1', linked_at: NOW + 5 }, 'Aki']);
    for (const table of ['pulse', 'withdrawals']) await db.prepare(`DELETE FROM ${table}`).run();
    await forgetCuts();
    await forgetBackups();
    await part(p, 'acc-1', NOW + 6);
    const apart = await backAfter(way, async () => {
      await link(p, 'acc-1', LATER);
      await part(p, 'acc-1', LATER + 1);
    });
    expect(apart.changed).toMatchObject({ 'runner-link': 0, 'runner-part': 0 });
    expect([await linkOf(p), await seen(one)]).toStrictEqual([{ linked_to: null, linked_at: NOW + 6 }, 'Src 1']);
  });

  test('外したあとに、もう1度結び付けたことが、切ったものの記録に書けなかった：結び付いたまま', async () => {
    await link(p, 'acc-1', NOW + 5);
    await part(p, 'acc-1', NOW + 6);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = watchedCuts(env.CUTS, { note: 'fails' }) as unknown as typeof env;
    expect(await linkRunner(broken, db, BY, { id: p, to: { accountId: 'acc-1' }, name: null }, NOW + 7)).toHaveProperty('linked');
    await backAfter(way, () => Promise.resolve());
    expect([await linkOf(p), await seen(one)]).toStrictEqual([{ linked_to: 'acc-1', linked_at: NOW + 7 }, 'Aki']);
  });

  test('外したことが、切ったものの記録に書けなかった：その人が、退会の予約をしても、結び付かず、隠れない', async () => {
    await link(p, 'acc-1', NOW);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = watchedCuts(env.CUTS, { note: 'fails' }) as unknown as typeof env;
    expect(await partRunner(broken, db, BY, { id: p, accountId: 'acc-1' }, NOW + 1)).toHaveProperty('parted');
    await backAfter(way, () => requestWithdrawal(env, db, me, LATER));
    expect([await linkOf(p), await seen(one)]).toStrictEqual([{ linked_to: null, linked_at: NOW + 1 }, 'Src 1']);
  });

  test('結び付けるときに、名前が決まった人が、退会の予約をした：写しがあれば、結び付いた姿に戻る。無くて、名前が無ければ、その走者の記録は、隠れる', async () => {
    const third = await personOf(db, 'acc-3', '700000000000000003');
    expect(await hideRecord(env, db, BY, two, NOW)).toStrictEqual({ hidden: true });
    const applied = await backAfter(way, async () => {
      expect(await linkRunner(env, db, BY, { id: p, to: { accountId: 'acc-3' }, name: nameLike('Cho') }, LATER)).toHaveProperty('linked');
      await requestWithdrawal(env, db, third, LATER + 1);
    });
    const named = way === 'ready' || way === 'copy';
    expect(applied.changed['runner-link']).toBe(1);
    expect([await seen(one), await linkOf(p)]).toStrictEqual([null, named ? { linked_to: 'acc-3', linked_at: LATER } : { linked_to: null, linked_at: null }]);
    expect(await rows(`SELECT id, hidden_at FROM records WHERE hidden_at IS NOT NULL ORDER BY hidden_at`)).toStrictEqual([{ id: two, hidden_at: NOW }, ...(named ? [] : [{ id: one, hidden_at: LATER }])]);
  });

  test('変わっていない結び付きと、戻した先より前に外したものは、そのまま。当て直しは、何度しても同じ', async () => {
    await link(p, 'acc-1', NOW);
    await place([run(5, 2)], NOW + 1);
    const q = (await readOf(run(5, 2))).runner;
    await link(q, 'acc-2', NOW + 2);
    await part(q, 'acc-2', NOW + 3);
    const applied = await backAfter(way, () => Promise.resolve());
    expect(applied.changed).toMatchObject({ 'runner-link': 0, 'runner-part': 0 });
    expect([await linkOf(p), await linkOf(q), await seen(one)]).toStrictEqual([{ linked_to: 'acc-1', linked_at: NOW }, { linked_to: null, linked_at: NOW + 3 }, 'Aki']);
    const before = JSON.stringify(await rows(`SELECT * FROM runners ORDER BY id`));
    expect(await reapplyCuts(HALTED, BY, true, BACK + 1)).toMatchObject({ changed: { 'runner-link': 0, 'runner-part': 0 } });
    expect(JSON.stringify(await rows(`SELECT * FROM runners ORDER BY id`))).toBe(before);
  });
});

test('無くなった結び付きを、前の先から外す：その人が取り下げた記録は、戻って、隠れる。狭めた記録は、答えに出る。結び付けるより前に直した記録は、出ない', async () => {
  await place([run(3)], NOW);
  const three = (await readOf(run(3))).record;
  const content = (await shownRecord(db, three))?.content as RecordContent;
  await fixRecord(env, db, BY, { id: three, revision: 1 }, { ...content, date: '2026-11-19' as never }, NOW + 1);
  await backAfter('none', async () => {
    await link(p, 'acc-1', LATER);
    await dropRecord(env, db, me, one, LATER + 1);
    const base = (await readOwn(db, me, two))?.record?.content as RecordContent;
    expect(await addParts(db, me, { id: two, revision: 1 }, { content: { ...base, tsurumi: contentLike().content.tsurumi }, route: null }, LATER + 1)).toHaveProperty('added');
    expect(await narrowRecord(env, db, me, two, ['tsurumi'], LATER + 2)).toHaveProperty('narrowed');
  });
  expect([await seen(one), await seen(two)]).toStrictEqual([null, 'Src 1']);
  expect(await partRunner(env, db, BY, { id: p, accountId: 'acc-1' }, BACK + 1)).toMatchObject({ parted: { records: 3, returned: [one], altered: [two], requests: 0 } });
  expect(await rows(`SELECT dropped_at, due_at, hidden_at FROM records WHERE id = '${one}'`)).toStrictEqual([{ dropped_at: null, due_at: null, hidden_at: BACK + 1 }]);
  expect(new Map((await listCuts(env)).filter(({ id }) => id === one).map(({ kind, at: when }) => [kind, when]))).toStrictEqual(new Map([['record-hide', BACK + 1], ['record-return', BACK + 1]]));
});

test('前に外してから、結び付けたのが、戻して無くなった：その先から、外せる。見てから書くまでに、もう外された・結び付けられたときは、断る', async () => {
  await link(p, 'acc-1', NOW + 5);
  await part(p, 'acc-1', NOW + 6);
  await backAfter('none', () => link(p, 'acc-2', LATER));
  expect([await linkOf(p), await beforeIn()]).toStrictEqual([{ linked_to: null, linked_at: NOW + 6 }, { [p]: { accountId: 'acc-2', erased: false } }]);
  const press = (on: SharedDb, now: number) => partRunner(env, on, BY, { id: p, accountId: 'acc-2' }, now);
  const then = await snapshot(db);
  const cutsThen = await listCuts(env);
  expect(await press(racing(db, () => part(p, 'acc-2', BACK + 1)), BACK + 2)).toStrictEqual({ refused: 'not-linked' });
  expect((await listLog(db, BY)).entries.filter(({ action, at: when }) => action === 'runner-part' && when > LATER)).toHaveLength(1);
  await restore(db, then);
  await forgetCuts();
  await noteCuts(env, cutsThen);
  expect(await press(racing(db, () => link(p, 'acc-2', BACK + 1)), BACK + 2)).toStrictEqual({ refused: 'changed' });
  expect([await linkOf(p), await seen(one)]).toStrictEqual([{ linked_to: 'acc-2', linked_at: BACK + 1 }, 'Bun']);
});

test('無くなった結び付きを外したことが、切ったものの記録に書けなかった：時刻で動く処理が、行から足す', async () => {
  await backAfter('none', () => link(p, 'acc-1', LATER));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const broken = watchedCuts(env.CUTS, { note: 'fails' }) as unknown as typeof env;
  expect(await partRunner(broken, db, BY, { id: p, accountId: 'acc-1' }, BACK + 1)).toHaveProperty('parted');
  // 記録には、結び付けたことが残っていても、行のほうが新しければ、行のとおり。
  expect(await beforeIn()).toStrictEqual({ [p]: null });
  await refillCuts(env, db, BACK + 2);
  expect((await listCuts(env)).filter(({ id }) => id === p)).toStrictEqual([{ kind: 'runner-part', id: p, at: BACK + 1, until: null }]);
});

test('前の先の人が、もういない：席ごと無くなった人と、退会した人は、一覧で見分けられる。どちらも、外せる（消していく途中のあいだは、断る）。隠れた記録は、管理者が見せるまで、隠れたまま', async () => {
  const number = '700000000000000009';
  let seat = '';
  await invite(db, BY, number, NOW);
  await place([run(5, 2)], NOW);
  const other = await readOf(run(5, 2));
  await backAfter('none', async () => {
    const done = await linkRunner(env, db, BY, { id: p, to: { discordId: number }, name: nameLike('Cho') }, LATER);
    if (!('linked' in done)) throw new Error(JSON.stringify(done));
    seat = done.linked.accountId;
    await link(other.runner, 'acc-1', LATER);
  });
  await requestWithdrawal(env, db, me, BACK + 1);
  await takeDue(db, BACK + 1 + WITHDRAW_WAIT_MS);
  expect(await partRunner(env, db, BY, { id: other.runner, accountId: 'acc-1' }, BACK + 2 + WITHDRAW_WAIT_MS)).toStrictEqual({ refused: 'erasing' });
  expect((await linkOf(other.runner))?.['linked_at']).toBeNull();
  for (let hour = 1; hour <= 2; hour++) await runScheduled(OPEN, BACK + WITHDRAW_WAIT_MS + hour * HOUR);
  expect(await rows(`SELECT id FROM accounts`)).toStrictEqual([{ id: 'acc-2' }]);
  expect(await reapplyCuts(HALTED, BY, true, BACK + WITHDRAW_WAIT_MS + 3 * HOUR)).toMatchObject({ changed: { 'runner-link': 1 } });
  expect(await beforeIn()).toStrictEqual({ [p]: { accountId: seat, erased: false }, [other.runner]: { accountId: 'acc-1', erased: true } });
  const now = BACK + WITHDRAW_WAIT_MS + 4 * HOUR;
  await part(p, seat, now);
  await part(other.runner, 'acc-1', now);
  expect([await beforeIn(), await seen(one), await seen(other.record)]).toStrictEqual([{ [p]: null, [other.runner]: null }, null, null]);
  expect(await showRecord(env, db, BY, { id: one, revision: 1 }, now + 1)).toStrictEqual({ shown: true });
  expect(await reapplyCuts(HALTED, BY, true, now + 2)).toMatchObject({ changed: { 'runner-link': 0, 'runner-part': 0 } });
  expect([await seen(one), await seen(two)]).toStrictEqual(['Src 1', null]);
});

test.each([
  ['退会を選んだまま、戻して、アカウントごと無くなった', 'none', 'acc-3'],
  ['結び付きが無いあいだに、退会して、消えた', 'ready', 'acc-1'],
] as const)('前の先の人が、退会していた（%s）：一覧に、もういないと出て、その走者の走りは、載らない。外さずに、記録を全部消すと、走者も片付き、そのあとも載らない', async (_name, way, who) => {
  await backAfter(way, async () => {
    if (way === 'ready') return link(p, who, LATER);
    const cho = await runnerPerson(db, who, '700000000000000003', 'Cho');
    await link(p, who, LATER);
    return requestWithdrawal(env, db, cho, LATER + 1);
  });
  const now = BACK + 2 + WITHDRAW_WAIT_MS;
  if (way === 'ready') {
    await requestWithdrawal(env, db, me, BACK + 1);
    await runScheduled(OPEN, now - 1);
  }
  expect([await beforeIn(), (await rows(`SELECT id FROM accounts WHERE id = '${who}'`)).length]).toStrictEqual([{ [p]: { accountId: who, erased: true } }, 0]);
  // 当て直しのときに、もういなかった人の記録は、隠れている。あとから退会した人の記録は、もう1度当て直すまで、もとの名前で見えたまま。
  expect([await seen(one), await seen(two)]).toStrictEqual(way === 'none' ? [null, null] : ['Src 1', 'Src 1']);
  const press = async (when: number) => {
    const site = fakeSrc([run(3)]);
    const looked = await lookAtRun(env, db, BY, site.get, run(3).id);
    return 'run' in looked ? placeRun(env, db, BY, site.get, { id: run(3).id, stamp: looked.stamp }, when) : looked;
  };
  expect(await press(now)).toStrictEqual({ refused: 'erased' });
  for (const id of [one, two]) expect(await eraseRecord(env, db, BY, id, now)).toStrictEqual({ erased: true });
  for (let hour = 1; hour <= 24; hour++) await runScheduled(OPEN, now + hour * HOUR);
  expect([await rows(`SELECT id FROM records`), await linkOf(p), await beforeIn()]).toStrictEqual([[], null, {}]);
  expect(await press(now + 25 * HOUR)).toStrictEqual({ refused: 'erased' });
});

test.each([['掲載した', null, NOW], ['見せた', NOW + 7, NOW + 8]])('時計が戻っていても、結び付けた時刻は、その走者の記録を%s時刻より前にならない：席ごと無くなっても、もとの名前では、見えない', async (_name, shown, linked) => {
  const number = '700000000000000009';
  await invite(db, BY, number, NOW);
  await place([run(5, 2)], NOW);
  await hideRecord(env, db, BY, two, NOW);
  if (shown !== null) {
    await hideRecord(env, db, BY, one, shown - 1);
    expect(await showRecord(env, db, BY, { id: one, revision: 1 }, shown)).toStrictEqual({ shown: true });
  }
  // ほかの走者の記録の時刻は、見ない。
  await db.prepare(`UPDATE records SET shown_at = ? WHERE placed_as <> ?`).bind(LATER, p).run();
  await backAfter('none', async () => {
    expect(await linkRunner(env, db, BY, { id: p, to: { discordId: number }, name: nameLike('Cho') }, NOW - 5)).toHaveProperty('linked');
    expect((await listCuts(env)).filter(({ kind }) => kind === 'runner-link').map(({ at: when }) => when)).toStrictEqual([linked]);
  });
  expect(await seen(one)).toBeNull();
});

test('戻した先より後に載せた、結び付いた人の記録は、申請にならない（続きから、載せ直す）', async () => {
  await link(p, 'acc-1', NOW);
  const applied = await backAfter('ready', async () => {
    await place([run(3)], LATER);
    await published(db, me, contentLike({ video: 'another0001' }));
  });
  expect(applied.requests).toBe(1);
  expect(await rows(`SELECT video FROM record_requests`)).toStrictEqual([{ video: 'another0001' }]);
  await place([run(3)], BACK + 1);
  expect(await seatOf((await readOf(run(3))).record)).toBe('acc-1');
});

test('相手がいなくなって隠れた記録を、管理者が見せたあとと、そのあとに載せた記録は、もう1度当て直しても、隠れない', async () => {
  const number = '700000000000000009';
  await invite(db, BY, number, NOW);
  await backAfter('none', async () => expect(await linkRunner(env, db, BY, { id: p, to: { discordId: number }, name: nameLike('Cho') }, LATER)).toHaveProperty('linked'));
  expect(await showRecord(env, db, BY, { id: one, revision: 1 }, BACK + 1)).toStrictEqual({ shown: true });
  await place([run(3)], BACK + 2);
  expect(await reapplyCuts(HALTED, BY, true, BACK + 3)).toMatchObject({ changed: { 'runner-link': 0 } });
  expect([await seen(one), await seen(two), await seen((await readOf(run(3))).record)]).toStrictEqual(['Src 1', null, 'Src 1']);
});

test('結び付きが、戻して無くなったあとに、相手の席を消し始めた：もう1度当て直しても、結び付かずに、隠れる。走者も、記録も、一緒に消えない', async () => {
  const number = '700000000000000009';
  await invite(db, BY, number, NOW);
  await backAfter('ready', async () => expect(await linkRunner(env, db, BY, { id: p, to: { discordId: number }, name: nameLike('Cho') }, LATER)).toHaveProperty('linked'));
  const [seat] = (await listSeats(db, BY)).seats;
  expect(await eraseSeat(env, db, BY, String(seat?.accountId), BACK + 1)).toStrictEqual({ erased: true });
  expect(await reapplyCuts(HALTED, BY, true, BACK + 2)).toMatchObject({ changed: { 'runner-link': 2 } });
  for (let hour = 1; hour <= 24; hour++) await runScheduled(OPEN, BACK + hour * HOUR);
  expect((await rows(`SELECT id FROM accounts ORDER BY id`)).map((row) => row['id'])).toStrictEqual(['acc-1', 'acc-2']);
  expect([await linkOf(p), await rows(`SELECT r.hidden_at, s.runner_id FROM records AS r JOIN record_runners AS s ON s.record_id = r.id`)]).toStrictEqual([{ linked_to: null, linked_at: null }, [{ hidden_at: LATER, runner_id: p }, { hidden_at: LATER, runner_id: p }]]);
});

test('結び付きが、戻して無くなったあとに、相手が退会した：その前へ戻しても、結び付かずに、隠れる。走者も、記録も、一緒に消えない', async () => {
  await backAfter('ready', () => link(p, 'acc-1', LATER));
  const then = await snapshot(db);
  await requestWithdrawal(env, db, me, BACK + 1);
  await runScheduled(OPEN, BACK + 1 + WITHDRAW_WAIT_MS);
  expect([await rows(`SELECT id FROM accounts`), await seen(one)]).toStrictEqual([[{ id: 'acc-2' }], 'Src 1']);
  await restore(db, then);
  expect(await reapplyCuts(HALTED, BY, true, BACK + 2 + WITHDRAW_WAIT_MS)).toMatchObject({ changed: { erase: 1, 'runner-link': 2 } });
  for (let hour = 1; hour <= 24; hour++) await runScheduled(OPEN, BACK + WITHDRAW_WAIT_MS + hour * HOUR);
  expect(await rows(`SELECT id FROM accounts`)).toStrictEqual([{ id: 'acc-2' }]);
  expect([await linkOf(p), await rows(`SELECT r.hidden_at, s.runner_id FROM records AS r JOIN record_runners AS s ON s.record_id = r.id`)]).toStrictEqual([{ linked_to: null, linked_at: null }, [{ hidden_at: LATER, runner_id: p }, { hidden_at: LATER, runner_id: p }]]);
});

test('取り下げたあとで、載せる前に戻し、載せ直した記録は、もう1度当て直しても、取り下げに戻らない。載せ直したあとの取り下げは、当て直す', async () => {
  await link(p, 'acc-1', NOW);
  const third = (await readOf(run(3))).record;
  await backAfter('none', async () => {
    await place([run(3)], LATER);
    expect(await dropRecord(env, db, me, third, LATER + 1)).toHaveProperty('dropped');
  });
  expect(await standingOf(run(3))).toMatchObject({ cuts: ['record-drop'], linked: { accountId: 'acc-1' } });
  const site = fakeSrc([run(3)]);
  const looked = await lookAtRun(env, db, BY, site.get, run(3).id);
  expect('run' in looked && (await placeRun(env, db, BY, site.get, { id: run(3).id, stamp: looked.stamp }, BACK + 1))).toHaveProperty('placed');
  expect(await reapplyCuts(HALTED, BY, true, BACK + 2)).toMatchObject({ changed: { 'record-drop': 0 } });
  expect(await seen(third)).toBe('Aki');
  // 載せたのと同じ時刻の取り下げも、当て直す。
  const placed = await snapshot(db);
  expect(await dropRecord(env, db, me, third, BACK + 1)).toHaveProperty('dropped');
  await restore(db, placed);
  expect(await reapplyCuts(HALTED, BY, true, BACK + 3)).toMatchObject({ changed: { 'record-drop': 1 } });
  expect(await seen(third)).toBeNull();
});

test('結び付けて隠した記録（本人が、同じ記録を、もう出していた）は、戻しても、隠れたまま', async () => {
  await published(db, me, contentLike({ video: 'vid00000001' }));
  await backAfter('ready', () => link(p, 'acc-1', LATER));
  expect([await seen(one), await seen(two)]).toStrictEqual([null, 'Src 1']);
});

test('戻した先より後に直した、結び付いた記録：直したあとの中身は、本人の直す申請として入る。外したあとなら、入らない', async () => {
  for (const parted of [false, true]) {
    await link(p, 'acc-1', parted ? BACK + 2 : NOW + 1);
    await db.prepare(`DELETE FROM pulse`).run();
    await forgetCuts();
    await forgetBackups();
    const revision = Number((await rows(`SELECT revision FROM records WHERE id = '${one}'`))[0]?.['revision']);
    const applied = await backAfter('ready', async () => {
      const content = (await readOwn(db, me, one))?.record?.content as RecordContent;
      expect(await fixRecord(env, db, BY, { id: one, revision }, { ...content, date: '2026-11-18' as never }, LATER)).toHaveProperty('fixed');
      if (parted) await part(p, 'acc-1', BACK + 3);
    });
    expect(applied.requests).toBe(parted ? 0 : 1);
    expect(await rows(`SELECT fixes, account_id FROM record_requests`)).toStrictEqual(parted ? [] : [{ fixes: one, account_id: 'acc-1' }]);
    if (parted) continue;
    // 承認すれば、出どころも、載せたときの走者も、そのまま。
    const [request] = await rows(`SELECT revision FROM record_requests`);
    expect(await approve(db, one, Number(request?.['revision']), BACK + 1)).toBe(true);
    expect((await rows(`SELECT source IS NOT NULL AS src, placed_as FROM records WHERE id = '${one}'`))).toStrictEqual([{ src: 1, placed_as: p }]);
    await part(p, 'acc-1', BACK + 1);
  }
});

test('戻した先より後に結び付けて、直した記録：もとの走者の記録に戻って、隠れる。前の人の申請には、入らない', async () => {
  const applied = await backAfter('ready', async () => {
    await link(p, 'acc-1', LATER);
    const content = (await readOwn(db, me, one))?.record?.content as RecordContent;
    expect(await fixRecord(env, db, BY, { id: one, revision: 1 }, { ...content, date: '2026-11-18' as never }, LATER + 1)).toHaveProperty('fixed');
  });
  expect([applied.requests, await rows(`SELECT id FROM record_requests`), await seatOf(one), await seen(one), await seen(two)]).toStrictEqual([0, [], null, null, 'Src 1']);
});

test('違いの一覧に、無くなった結び付きと、戻ってきた結び付きが出る。開けたあとに、結び付け直したものは、出ない', async () => {
  await place([run(5, 2)], NOW + 1);
  const q = (await readOf(run(5, 2))).runner;
  await link(q, 'acc-2', NOW + 2);
  await backAfter('ready', async () => {
    await link(p, 'acc-1', LATER);
    await part(q, 'acc-2', LATER);
  });
  const who = (runnerId: string, accountId: string, discordId: string) => ({ accountId, discordId, runnerId });
  const links = async () => (await lookAt(HALTED, BY, undefined, BACK + 5)).differences?.links;
  // 外したことは、当て直してあるので、どちらにも出ない。
  expect(await links()).toStrictEqual({ gone: [who(p, 'acc-1', '700000000000000001')], goneTotal: 1, back: [], backTotal: 0 });
  await link(p, 'acc-1', BACK + 1);
  expect(await links()).toStrictEqual({ gone: [], goneTotal: 0, back: [], backTotal: 0 });
});

test('切ったものの記録に書けなかった分は、時刻で動く処理が、行から足す。古い版の入れ物も、起きたときに、列が足される', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const broken = watchedCuts(env.CUTS, { note: 'fails' }) as unknown as typeof env;
  await linkRunner(broken, db, BY, { id: p, to: { accountId: 'acc-1' }, name: null }, LATER);
  expect(await listCuts(env)).toStrictEqual([]);
  const log = env.CUTS.get(env.CUTS.idFromName(CUT_LOG_NAME));
  // 版 4 の入れ物に戻す：列が無く、版の番号も、4 まで。
  const version = async () => runInDurableObject(log, (_instance, state) => [state.storage.sql.exec(`SELECT name FROM pragma_table_info('cuts')`).toArray().map((row) => row['name']), state.storage.sql.exec(`SELECT kind, id, at, until FROM cuts`).toArray()] as const);
  const [columns] = await version();
  expect([columns.at(-1), CUT_SCHEMA.length]).toStrictEqual(['other', 5]);
  await runInDurableObject(log, (_instance, state) => {
    state.storage.sql.exec(`ALTER TABLE cuts DROP COLUMN other`);
    state.storage.sql.exec(`UPDATE schema_version SET version = 4`);
    state.storage.sql.exec(`INSERT INTO cuts (topic, id, kind, at, until) VALUES ('record-shown', 'before', 'record-hide', 5, NULL)`);
  });
  await evictDurableObject(log);
  const cuts = async (): Promise<readonly Cut[]> => listCuts(env);
  expect(await cuts()).toStrictEqual([{ kind: 'record-hide', id: 'before', at: 5, until: null }]);
  // 42 日を過ぎた結び付きは、足さない（当て直しに使う写しが、もう無い）。
  await refillCuts(env, db, LATER + CUT_KEEP_MS);
  expect(await cuts()).toHaveLength(1);
  await refillCuts(env, db, LATER + CUT_KEEP_MS - 1);
  expect(await cuts()).toStrictEqual([{ kind: 'record-hide', id: 'before', at: 5, until: null }, { kind: 'runner-link', id: p, at: LATER, until: null, other: 'acc-1' }]);
  // 前の版のコードの書き込みは、新しい列のある表にも、入る。
  await runInDurableObject(log, (_instance, state) => void state.storage.sql.exec(`INSERT INTO cuts (topic, id, kind, at, until) VALUES ('record-shown', 'old', 'record-hide', 6, NULL)`));
  expect((await cuts()).length).toBe(3);
  await partRunner(broken, db, BY, { id: p, accountId: 'acc-1' }, LATER + 2);
  await refillCuts(env, db, LATER + 3);
  expect((await cuts()).filter(({ id }) => id === p)).toStrictEqual([{ kind: 'runner-part', id: p, at: LATER + 2, until: null }]);
});
