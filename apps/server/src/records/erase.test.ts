import { env as workerEnv, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { eraseAccount, requestWithdrawal, takeDue } from '../account/withdrawal.ts';
import { QUIET_WATCH } from '../catalog/fake-source.ts';
import { stopsBy } from '../fake-stops.ts';
import type { Insider } from '../login/admit.ts';
import { listCuts } from '../recovery/cuts.ts';
import { forgetCuts, watchedCuts } from '../recovery/fake-cuts.ts';
import { DAILY_HOUR, runScheduled, type ScheduledBindings } from '../scheduled.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { eraseDropped, RECORDS_PER_RUN, returningHalted, sweepUnlinked } from './erase.ts';
import { contentLike, everything, forgetRecords, freshKey, NOW, published, routeLike, runnerPerson, sent } from './fake-records.ts';
import { DROP_WAIT_MS, dropRecord, returnRecord } from './published.ts';
import { sendRecord } from './requests.ts';
import { shownRecord, shownRoute } from './shown.ts';

// 公開する記録を、消す所（DK-0133）：取り下げの期限・退会・つながりの無い記録。前の時点に戻したあとは、recovery/records.test.ts。

const db: SharedDb = workerEnv.DB;
const HOUR = 60 * 60 * 1000;
const OPEN: ScheduledBindings = { DB: db, USER: workerEnv.USER, CUTS: workerEnv.CUTS, BACKUPS: workerEnv.BACKUPS, ...QUIET_WATCH };
/** 1日に1回の段が動かない時刻。 */
const T = NOW + (new Date(NOW).getUTCHours() === DAILY_HOUR ? 2 : 0) * HOUR;

let me: Insider;
let other: Insider;

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  for (const table of ['admin_log', 'pulse', 'suspensions']) await db.prepare(`DELETE FROM ${table}`).run();
  await forgetCuts();
  me = await runnerPerson(db, 'acc-me', 'discord-me', 'Me');
  other = await runnerPerson(db, 'acc-other', 'discord-other', 'Other');
});
afterEach(() => {
  vi.restoreAllMocks();
});

const rows = async (sql: string) => (await db.prepare(sql).all()).results;
const recordIds = async () => (await rows(`SELECT id FROM records ORDER BY id`)).map((row) => String(row['id']));
let videos = 0;
/** 動画の番号が、呼ぶたびに別の中身（同じ人の、同じ動画の記録は、受けない）。 */
const fresh = (more: Parameters<typeof contentLike>[0] = {}) => contentLike({ video: `erase${String((videos += 1)).padStart(6, '0')}`, ...more });
/** 取り下げて、期限を、`T` にした記録。 */
async function due(account: Insider = me): Promise<string> {
  const id = await published(db, account, fresh());
  await dropRecord(workerEnv, db, account, id, T - DROP_WAIT_MS);
  return id;
}
const erased = async () => (await listCuts(workerEnv)).filter(({ kind }) => kind === 'record-erase').map(({ id }) => id).sort();

describe('取り下げの期限が来た記録（時刻で動く処理）', () => {
  test('期限が来たら（ちょうども）、記録と、つながりが、消える。切ったものの記録に残る。期限の前のもの・取り下げていないもの・ほかの人のものは、残る', async () => {
    const gone = await due();
    const early = await due(other);
    await db.prepare(`UPDATE records SET due_at = ? WHERE id = ?`).bind(T + 1, early).run();
    const stays = await published(db, me, fresh());
    await runScheduled(OPEN, T - 1);
    expect(await recordIds()).toStrictEqual([gone, early, stays].sort());
    await runScheduled(OPEN, T);
    expect(await recordIds()).toStrictEqual([early, stays].sort());
    expect((await rows(`SELECT record_id FROM record_runners ORDER BY record_id`)).map((row) => row['record_id'])).toStrictEqual([early, stays].sort());
    expect(await erased()).toStrictEqual([gone]);
    expect(await returnRecord(workerEnv, db, me, gone, T)).toBe(false);
  });

  test('記録に書くのが先：消し始めた印 → 記録 → 行を消す。印が付いたら、戻せない。することが無ければ、記録を呼ばない', async () => {
    const id = await due();
    const seen: unknown[] = [];
    const real = watchedCuts(workerEnv.CUTS).CUTS.get(undefined as never);
    const note = async () => {
      seen.push(await rows(`SELECT id, erasing_at FROM records`), await returnRecord(undefined, db, me, id, T));
    };
    const env = { CUTS: { idFromName: () => null, get: () => ({ ...real, note }) } };
    await eraseDropped(env, db, T);
    expect(seen).toStrictEqual([[{ id, erasing_at: T }], false]);
    expect(await recordIds()).toStrictEqual([]);
    await eraseDropped(env, db, T);
    expect(seen).toHaveLength(2);
  });

  test('記録に書けなければ、消さない（落ちる・返らない）。ほかの段は、済む。書けるようになった次の回が、消す', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const id = await due();
    await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES ('1', 1, 2)`).run();
    await expect(runScheduled({ ...OPEN, CUTS: watchedCuts(workerEnv.CUTS, { note: 'fails' }).CUTS }, T)).rejects.toThrow('failed');
    expect([await rows(`SELECT id, erasing_at FROM records`), await erased(), await rows(`SELECT discord_id FROM suspensions`)]).toStrictEqual([[{ id, erasing_at: T }], [], []]);
    expect(await shownRecord(db, id)).toBeNull();
    await runScheduled(OPEN, T + HOUR);
    expect([await recordIds(), await erased()]).toStrictEqual([[], [id]]);
  });

  test(`1回に消すのは、上限の数まで（はじめは、${RECORDS_PER_RUN} 件）。残りは、次の回。前に消し始めて、終わらなかったものも、残らない`, async () => {
    expect(RECORDS_PER_RUN).toBe(100);
    const ids = [await due(), await due(), await due()];
    await db.prepare(`UPDATE records SET erasing_at = 1 WHERE id = ?`).bind(ids[0]).run();
    await eraseDropped(workerEnv, db, T, 2);
    expect(await recordIds()).toStrictEqual([ids[0]]);
    await eraseDropped(workerEnv, db, T, 2);
    expect(await recordIds()).toStrictEqual([]);
    expect(await erased()).toStrictEqual([...ids].sort());
  });

  test('戻す道のどれかが止まる値なら、消さずに、消す時刻を、今から7日あとへずらす。期限の先のもの・消し始めたものは、ずらさない。解けたら、ずらした期限で、消す', async () => {
    const [near, far, erasing] = [await due(), await due(), await due()];
    await db.prepare(`UPDATE records SET due_at = ? WHERE id = ?`).bind(T + 2 * DROP_WAIT_MS, far).run();
    await db.prepare(`UPDATE records SET erasing_at = 1 WHERE id = ?`).bind(erasing).run();
    const dueOf = async () => new Map((await rows(`SELECT id, due_at FROM records`)).map((row) => [row['id'], row['due_at']]));
    for (const [i, HALT] of ['own-records', 'login', 'session', 'site', 'all', 'nope', 'later, own-records'].entries()) {
      expect(returningHalted(stopsBy(HALT)), HALT).toBe('halted');
      await runScheduled({ ...OPEN, HALT }, T + i);
      expect(await dueOf(), HALT).toStrictEqual(new Map<unknown, unknown>([[near, T + i + DROP_WAIT_MS], [far, T + 2 * DROP_WAIT_MS], [erasing, T]]));
    }
    // 退会の取り消しだけを止めているあいだは、ずらさないが、消しもしない。
    await runScheduled({ ...OPEN, HALT: 'withdrawal' }, T + 6);
    expect((await dueOf()).size).toBe(3);
    await runScheduled(OPEN, T + 5 + DROP_WAIT_MS);
    expect(await recordIds()).toStrictEqual([near, far].sort());
    await runScheduled(OPEN, T + 6 + DROP_WAIT_MS);
    expect(await recordIds()).toStrictEqual([far]);
    for (const HALT of [undefined, '', 'later', 'records', 'admin', 'sync', 'withdrawal']) expect(returningHalted(stopsBy(HALT)), String(HALT)).toBe('running');
  });

  test('ずらす所だけ、機能を止めたときは、ほかの段は、いつもどおり（退会した人は、消える）', async () => {
    const id = await due(other);
    await requestWithdrawal(OPEN, db, me, 0);
    await db.prepare(`UPDATE withdrawals SET due_at = 1`).run();
    await runScheduled({ ...OPEN, HALT: 'own-records' }, T);
    expect([await rows(`SELECT id FROM accounts`), await recordIds()]).toStrictEqual([[{ id: 'acc-other' }], [id]]);
  });

  test('前の時点に戻っているのに開けている・印を確かめられないあいだは、消さない。戻っているときは、ずらす', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const id = await due();
    await expect(runScheduled({ ...OPEN, CUTS: watchedCuts(workerEnv.CUTS, { saw: 'fails' }).CUTS }, T)).rejects.toThrow('failed');
    expect(await rows(`SELECT id, due_at, erasing_at FROM records`)).toStrictEqual([{ id, due_at: T, erasing_at: null }]);
    await runInDurableObject(workerEnv.CUTS.get(workerEnv.CUTS.idFromName('cuts')), (log) => (log as unknown as { saw: (pulse: unknown, open: boolean) => void }).saw({ at: T + HOUR, to: null, restoredAt: null }, true));
    await expect(runScheduled(OPEN, T + 1)).rejects.toThrow('failed');
    expect(await rows(`SELECT id, due_at, erasing_at FROM records`)).toStrictEqual([{ id, due_at: T + 1 + DROP_WAIT_MS, erasing_at: null }]);
  });
});

describe('退会で、記録も消える', () => {
  /** 期限の来た、退会の予約を置く。 */
  async function leaves(account: Insider): Promise<void> {
    await requestWithdrawal(OPEN, db, account, T - 1);
    await db.prepare(`UPDATE withdrawals SET due_at = ?`).bind(T).run();
  }

  test('その人の記録（隠れているものも）・申請・名前・公開したルートが、アカウントと一緒に消える。使った番号は、だれのものでもなくなって残る。ほかの人の分は、変わらない', async () => {
    const [mine, theirs] = [routeLike(), routeLike({ route: 2, version: 2 })];
    const gone = [await published(db, me, fresh({ route: mine })), await published(db, me, fresh())];
    await db.prepare(`UPDATE records SET hidden_at = 1 WHERE id = ?`).bind(gone[1]).run();
    await sent(db, me, fresh());
    const stays = await published(db, other, fresh({ route: theirs }));
    const asked = await sent(db, other, fresh());
    const runner = (await rows(`SELECT id FROM runners WHERE account_id = 'acc-me'`))[0]?.['id'];
    await leaves(me);
    await runScheduled(OPEN, T);
    expect([await recordIds(), await rows(`SELECT id FROM record_requests`), await rows(`SELECT account_id FROM runners`), await rows(`SELECT id FROM public_routes`)]).toStrictEqual([[stays], [{ id: asked }], [{ account_id: 'acc-other' }], [{ id: theirs.route.id }]]);
    expect(await shownRoute(db, mine.version.id)).toBeNull();
    expect(await shownRoute(db, theirs.version.id)).not.toBeNull();
    expect(new Set((await rows(`SELECT id FROM public_route_ids WHERE runner_id IS NULL`)).map((row) => row['id']))).toStrictEqual(new Set([mine.route.id, mine.version.id]));
    // 使った番号は、ほかの人も、使えない。
    expect(await sendRecord(db, other, freshKey(), fresh({ route: mine }), T)).toStrictEqual({ refused: 'route' });
    expect((await listCuts(workerEnv)).filter(({ at }) => at === T)).toStrictEqual(expect.arrayContaining([{ kind: 'erase', id: 'acc-me', at: T, until: null }, { kind: 'runner-erase', id: runner, at: T, until: null }]));
  });

  test('消し始めた印が、行から無くなっていれば（消すあいだに、前の時点に戻った）、何も消さない', async () => {
    await published(db, me, fresh({ route: routeLike() }));
    await leaves(me);
    const [leaving] = await takeDue(db, T);
    if (leaving === undefined) throw new Error('not taken');
    await db.prepare(`UPDATE withdrawals SET erasing_at = NULL`).run();
    const before = [await everything(db), await rows(`SELECT id FROM accounts ORDER BY id`)];
    await eraseAccount(db, leaving);
    expect([await everything(db), await rows(`SELECT id FROM accounts ORDER BY id`)]).toStrictEqual(before);
  });

  test('相方のいる記録は、残る（つながりだけが、消える）。相方も退会したら、消える', async () => {
    const id = await published(db, me);
    await db.prepare(`INSERT INTO record_runners (record_id, seat, runner_id) SELECT ?, 1, id FROM runners WHERE account_id = 'acc-other'`).bind(id).run();
    await leaves(me);
    await runScheduled(OPEN, T);
    expect([await recordIds(), await rows(`SELECT seat FROM record_runners`)]).toStrictEqual([[id], [{ seat: 1 }]]);
    expect((await shownRecord(db, id))?.runners.map(({ name }) => name.romaji)).toStrictEqual(['Other']);
    await leaves(other);
    await runScheduled(OPEN, T + 1);
    expect([await recordIds(), await rows(`SELECT id FROM accounts`)]).toStrictEqual([[], []]);
  });

  test('入れ物を消せなかった人の記録は、残る（見えない）。次の回が、消す。退会の予約を取り消した人の記録は、変わらない', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const id = await published(db, me);
    await leaves(me);
    const stuck = { ...OPEN, USER: { idFromName: workerEnv.USER.idFromName.bind(workerEnv.USER), get: () => { throw new Error('gone'); } } as unknown as ScheduledBindings['USER'] };
    await expect(runScheduled(stuck, T)).rejects.toThrow('failed');
    expect([await recordIds(), await shownRecord(db, id)]).toStrictEqual([[id], null]);
    await runScheduled(OPEN, T + 1);
    expect([await recordIds(), await rows(`SELECT id FROM accounts`)]).toStrictEqual([[], [{ id: 'acc-other' }]]);
  });
});

test('だれにもつながらない記録は、1日に1回（協定世界時の、決めた時の回）、消える。つながっている記録は、残る', async () => {
  const [alone, linked] = [await published(db, me), await published(db, other)];
  await db.prepare(`DELETE FROM record_runners WHERE record_id = ?`).bind(alone).run();
  expect(await shownRecord(db, alone)).toBeNull();
  const start = Math.floor(NOW / (24 * HOUR)) * 24 * HOUR;
  const left: number[] = [];
  for (let hour = 0; hour < 24; hour++) {
    await runScheduled(OPEN, start + hour * HOUR);
    if ((await recordIds()).includes(alone)) left.push(hour);
  }
  expect(left).toStrictEqual(Array.from({ length: DAILY_HOUR }, (_, hour) => hour));
  expect(await recordIds()).toStrictEqual([linked]);
});

test('だれにもつながらない記録を、1回に消す数に、上限がある', async () => {
  const ids = [];
  for (let i = 0; i < 3; i++) ids.push(await published(db, me, fresh()));
  await db.prepare(`DELETE FROM record_runners WHERE record_id IN (?, ?)`).bind(ids[0] ?? '', ids[1] ?? '').run();
  await sweepUnlinked(db, 1);
  expect((await recordIds()).length).toBe(2);
  await sweepUnlinked(db, 1);
  await sweepUnlinked(db, 1);
  expect(await recordIds()).toStrictEqual([ids[2]]);
});
