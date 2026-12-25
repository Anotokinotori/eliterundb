import { STOP_NAMES } from '@eliterundb/api-contract';
import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Admin } from '../login/admin.ts';
import { listCuts } from '../recovery/cuts.ts';
import { type Broken, forgetCuts, watchedCuts } from '../recovery/fake-cuts.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { stopsOf } from '../stops.ts';
import { resumeSite, setNotice, siteNow, stopSite } from './site.ts';

// ボタンで止める・戻すこと（DK-0156）と、全体への知らせ（DK-0157）。共有のデータは、試験の実行環境の D1、切ったものの記録は、本物の入れ物。
// 管理者の印（`Admin`）は、型だけなので、ここでは、名乗らせて渡す（入口が渡す所は、api-site.test.ts）。

const db: SharedDb = env.DB;
const BY = { account: 'acc-admin' } as Admin;
const OTHER = { account: 'acc-second' } as Admin;
const NOW = 1_800_000_000_000;
const NO_HALT = { all: false, site: false, later: false, features: [], readable: true };
/** 記録が返らないのを待つ試験の、時間の上限。 */
const SLOW_MS = 20_000;

const stops = async () => (await db.prepare(`SELECT name, stopped_at FROM site_stops ORDER BY name`).all<{ name: string; stopped_at: number }>()).results.map((row) => [row.name, row.stopped_at]);
const notices = async () => (await db.prepare(`SELECT kind, text, set_at FROM site_notices ORDER BY kind`).all<{ kind: string; text: string; set_at: number }>()).results.map((row) => [row.kind, row.text, row.set_at]);
const logged = async () => (await db.prepare(`SELECT at, actor, action, account_id, discord_id, ends_at, subject FROM admin_log ORDER BY id`).all<Record<string, unknown>>()).results.map((row) => [row['at'], row['actor'], row['action'], row['subject'], row['account_id'] ?? row['discord_id'] ?? row['ends_at']]);
const cuts = async () => (await listCuts(env)).map(({ kind, id, at, until }) => [kind, id, at, until]).toSorted((a, b) => String(a).localeCompare(String(b)));
/** 記録の束を、包む（落とす・返らなくする）。 */
const cutting = (broken: Broken = {}, happened: string[] = []) => watchedCuts(env.CUTS, broken, happened);

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  for (const table of ['site_stops', 'site_notices', 'admin_log']) await db.prepare(`DELETE FROM ${table}`).run();
  await forgetCuts();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('止める（stopSite）・戻す（resumeSite）', () => {
  test('止めると、行・履歴・切ったものの記録に入り、次の読みから効く。戻すと、行と記録が消え、履歴に足す。どの名前でも', async () => {
    for (const [i, name] of STOP_NAMES.entries()) {
      expect(await stopSite(env, db, BY, name, NOW + i), name).toStrictEqual({ stoppedAt: NOW + i });
      expect(await stops(), name).toStrictEqual([[name, NOW + i]]);
      expect(await cuts(), name).toStrictEqual([['site-stop', name, NOW + i, null]]);
      const reading = await stopsOf({ DB: db });
      expect(reading, name).toMatchObject(name === 'site' ? { site: true, features: [] } : { site: false, features: [name] });
      expect(await resumeSite(env, db, BY, name, NOW + 100 + i), name).toStrictEqual({ resumed: true });
      expect([await stops(), await cuts()], name).toStrictEqual([[], []]);
      expect(await stopsOf({ DB: db }), name).toStrictEqual(NO_HALT);
      expect(await logged(), name).toStrictEqual([
        [NOW + i, 'acc-admin', 'site-stop', name, null],
        [NOW + 100 + i, 'acc-admin', 'site-resume', name, null],
      ]);
      await db.prepare(`DELETE FROM admin_log`).run();
    }
  });

  test('もう止めてあれば、時刻も履歴も変えない（答えは、前の時刻）。記録は、同じものが1つ。止めていないものを戻しても、何も変えない', async () => {
    await stopSite(env, db, BY, 'map', NOW);
    expect(await stopSite(env, db, OTHER, 'map', NOW + 5)).toStrictEqual({ stoppedAt: NOW });
    expect([await stops(), await cuts()]).toStrictEqual([[['map', NOW]], [['site-stop', 'map', NOW, null]]]);
    const { CUTS, happened } = cutting();
    expect(await resumeSite({ CUTS }, db, BY, 'site', NOW + 6)).toStrictEqual({ resumed: false });
    expect(await resumeSite({ CUTS }, db, BY, 'nope', NOW + 6)).toStrictEqual({ resumed: false });
    expect(happened).toStrictEqual([]);
    expect(await logged()).toStrictEqual([[NOW, 'acc-admin', 'site-stop', 'map', null]]);
    // ほかの名前は、そのまま。
    await stopSite(env, db, BY, 'site', NOW + 7);
    expect(await resumeSite(env, db, BY, 'map', NOW + 8)).toStrictEqual({ resumed: true });
    expect([await stops(), await cuts()]).toStrictEqual([[['site', NOW + 7]], [['site-stop', 'site', NOW + 7, null]]]);
  });

  test('このコードの知らない名前の行も、戻せる（site として止まっていたものが、戻る）', async () => {
    for (const name of ['admin', 'old-name', 'x'.repeat(64)]) {
      await db.prepare(`INSERT INTO site_stops (name, stopped_at) VALUES (?, ?)`).bind(name, NOW).run();
      expect(await stopsOf({ DB: db }), name).toMatchObject({ site: true, features: [] });
      expect(await resumeSite(env, db, BY, name, NOW + 1), name).toStrictEqual({ resumed: true });
      expect(await stopsOf({ DB: db }), name).toStrictEqual(NO_HALT);
    }
  });

  test('共有のデータが先、記録はあと。共有のデータに書けなければ、投げて、記録も入らない（行と履歴は、片方だけにならない）', async () => {
    const happened: string[] = [];
    const { CUTS } = cutting({}, happened);
    const watched: SharedDb = { prepare: (sql) => db.prepare(sql), batch: async (statements) => (happened.push('batch'), db.batch(statements)) };
    await stopSite({ CUTS }, watched, BY, 'site', NOW);
    await resumeSite({ CUTS }, watched, BY, 'site', NOW + 1);
    expect(happened).toStrictEqual(['batch', 'cuts note', 'batch', 'cuts drop']);

    happened.length = 0;
    const down: SharedDb = { prepare: (sql) => db.prepare(sql), batch: () => Promise.reject(new Error('D1 is down')) };
    await expect(stopSite({ CUTS }, down, BY, 'site', NOW + 2)).rejects.toThrow('D1 is down');
    // 履歴に書けない（同じ取引の、片方が落ちる）。
    await db.prepare(`CREATE TRIGGER no_log BEFORE INSERT ON admin_log BEGIN SELECT RAISE(ABORT, 'no log'); END`).run();
    try {
      await expect(stopSite({ CUTS }, db, BY, 'site', NOW + 3)).rejects.toThrow('no log');
      expect(await stops()).toStrictEqual([]);
      await db.prepare(`INSERT INTO site_stops (name, stopped_at) VALUES ('map', 1)`).run();
      await expect(resumeSite({ CUTS }, db, BY, 'map', NOW + 4)).rejects.toThrow('no log');
      expect(await stops()).toStrictEqual([['map', 1]]);
      await expect(setNotice(db, BY, 'accident', 'x', NOW + 5)).rejects.toThrow('no log');
      expect(await notices()).toStrictEqual([]);
    } finally {
      await db.prepare(`DROP TRIGGER no_log`).run();
    }
    expect(happened).toStrictEqual([]);
    expect(await cuts()).toStrictEqual([]);
  });

  test('記録に書けなくても・返らなくても・縛りが無くても、答えは「止めた」「戻した」。もう1度押せば、記録もそろう', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const [at, how] of (['fails', 'hangs', 'late'] as const).entries()) {
      const { CUTS } = cutting({ note: how, drop: how });
      expect(await stopSite({ CUTS }, db, BY, 'sync', NOW + at), how).toStrictEqual({ stoppedAt: NOW + at });
      expect(await stopsOf({ DB: db }), how).toMatchObject({ features: ['sync'] });
      // 記録がそろう：前から止めてあっても、入れ直す。
      expect(await stopSite(env, db, BY, 'sync', NOW + at + 50), how).toStrictEqual({ stoppedAt: NOW + at });
      expect(await cuts(), how).toStrictEqual([['site-stop', 'sync', NOW + at, null]]);
      expect(await resumeSite({ CUTS }, db, BY, 'sync', NOW + at + 60), how).toStrictEqual({ resumed: true });
      expect(await stops(), how).toStrictEqual([]);
      await forgetCuts();
    }
    expect(await stopSite({}, db, BY, 'sync', NOW + 9)).toStrictEqual({ stoppedAt: NOW + 9 });
    expect(await resumeSite(undefined, db, BY, 'sync', NOW + 10)).toStrictEqual({ resumed: true });
    expect(error.mock.calls.length).toBeGreaterThan(0);
  }, SLOW_MS);

  test('2人が、同時に、同じ名前を止めても、行も履歴も1つ（2人とも、同じ時刻を受け取る）。止めると戻すが重なっても、あとに届いたほうが残り、履歴と行が合う', async () => {
    const [one, two] = await Promise.all([stopSite(env, db, BY, 'records', NOW), stopSite(env, db, OTHER, 'records', NOW + 1)]);
    expect(one).toStrictEqual(two);
    expect(await stops()).toStrictEqual([['records', one.stoppedAt]]);
    expect((await logged()).map((line) => line[2])).toStrictEqual(['site-stop']);
    expect(await cuts()).toStrictEqual([['site-stop', 'records', one.stoppedAt, null]]);
    for (let i = 0; i < 12; i++) {
      const at = NOW + 10 + i * 10;
      await Promise.all([stopSite(env, db, BY, 'records', at), resumeSite(env, db, OTHER, 'records', at + 1), ...(i % 3 === 0 ? [stopSite(env, db, OTHER, 'records', at + 2)] : [])]);
      // 履歴は、変わったときだけなので、止めた・戻したが、代わる代わる並び、終わりの1つが、今の姿。
      const actions = (await logged()).map((line) => line[2]);
      expect(actions.every((action, n) => action === (n % 2 === 0 ? 'site-stop' : 'site-resume')), String(i)).toBe(true);
      expect((await stops()).length, String(i)).toBe(actions.at(-1) === 'site-stop' ? 1 : 0);
    }
  });
});

describe('今の姿（siteNow）', () => {
  test('HALT の分・ボタンの分（止めた順）・知らせ（事故、終わる予定の順）を、別々に', async () => {
    expect(await siteNow({}, db, BY)).toStrictEqual({ halt: NO_HALT, stops: [], notices: [] });
    await stopSite(env, db, BY, 'site', NOW + 2);
    await stopSite(env, db, BY, 'map', NOW + 1);
    await setNotice(db, BY, 'closing', 'We close in March.', NOW + 3);
    await setNotice(db, BY, 'accident', '同期が、遅れています。', NOW + 4);
    expect(await siteNow({ HALT: 'records' }, db, BY)).toStrictEqual({
      halt: { ...NO_HALT, features: ['records'] },
      stops: [
        { name: 'map', stoppedAt: NOW + 1 },
        { name: 'site', stoppedAt: NOW + 2 },
      ],
      notices: [
        { kind: 'accident', text: '同期が、遅れています。', at: NOW + 4 },
        { kind: 'closing', text: 'We close in March.', at: NOW + 3 },
      ],
    });
  });
});

describe('全体への知らせ（setNotice）', () => {
  test('種類ごとに1つ：出す・替える・消す。同じ文なら、時刻も履歴も変えない。無いものを消しても、変えない。答えは、いつも、そのあとの全部', async () => {
    const accident = (text: string, at: number) => ({ kind: 'accident', text, at });
    expect(await setNotice(db, BY, 'accident', 'one', NOW)).toStrictEqual({ notices: [accident('one', NOW)] });
    expect(await setNotice(db, OTHER, 'accident', 'one', NOW + 1)).toStrictEqual({ notices: [accident('one', NOW)] });
    expect(await setNotice(db, OTHER, 'accident', 'two', NOW + 2)).toStrictEqual({ notices: [accident('two', NOW + 2)] });
    expect(await setNotice(db, BY, 'closing', null, NOW + 3)).toStrictEqual({ notices: [accident('two', NOW + 2)] });
    expect(await setNotice(db, BY, 'closing', 'end', NOW + 4)).toStrictEqual({ notices: [accident('two', NOW + 2), { kind: 'closing', text: 'end', at: NOW + 4 }] });
    expect(await setNotice(db, BY, 'accident', null, NOW + 5)).toStrictEqual({ notices: [{ kind: 'closing', text: 'end', at: NOW + 4 }] });
    expect(await setNotice(db, BY, 'accident', null, NOW + 6)).toStrictEqual({ notices: [{ kind: 'closing', text: 'end', at: NOW + 4 }] });
    expect(await logged()).toStrictEqual([
      [NOW, 'acc-admin', 'notice-set', 'accident', null],
      [NOW + 2, 'acc-second', 'notice-set', 'accident', null],
      [NOW + 4, 'acc-admin', 'notice-set', 'closing', null],
      [NOW + 5, 'acc-admin', 'notice-clear', 'accident', null],
    ]);
    // 切ったものの記録には、入らない。止める物にも、ならない。
    expect([await cuts(), await stopsOf({ DB: db })]).toStrictEqual([[], NO_HALT]);
  });
});
