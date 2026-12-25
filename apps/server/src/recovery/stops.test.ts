import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { resumeSite, setNotice, stopSite } from '../admin/site.ts';
import { QUIET_WATCH } from '../catalog/fake-source.ts';
import { type FakeStops, stoppedDb } from '../fake-stops.ts';
import type { Admin } from '../login/admin.ts';
import { runScheduled } from '../scheduled.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { CUT_KEEP_MS, listCuts, mustNote, refillCuts, seenOf, sweepCuts } from './cuts.ts';
import { emptyShared, forgetBackups } from './fake-backups.ts';
import { forgetCuts, restore, snapshot, watchedCuts } from './fake-cuts.ts';
import { reapplyCuts } from './reapply.ts';
import { lookAt, prepareRollback, restoreBackup, takeNow } from './restore.ts';

// ボタンで止めた物（DK-0159）と、共有のデータの復元（DK-0083・DK-0091）。共有のデータ・記録・写しは、試験の実行環境の、本物。

const db: SharedDb = env.DB;
const BY = { account: 'acc-admin' } as Admin;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = 1_800_000_000_000;
const OPEN = { DB: env.DB, USER: env.USER, CUTS: env.CUTS, BACKUPS: env.BACKUPS, ...QUIET_WATCH };
const HALTED = { ...OPEN, HALT: 'site' };
const stops = async () => Object.fromEntries((await db.prepare(`SELECT name, stopped_at FROM site_stops ORDER BY name`).all<{ name: string; stopped_at: number }>()).results.map((row) => [row.name, row.stopped_at]));
const cuts = async () => (await listCuts(env)).map(({ kind, id, at }) => [kind, id, at]).toSorted((a, b) => String(a).localeCompare(String(b)));
const notices = async () => (await db.prepare(`SELECT kind FROM site_notices ORDER BY kind`).all<{ kind: string }>()).results.map((row) => row.kind);
/** 止める物を読む文だけを、差し替えた縛り。 */
const reading = (answer: FakeStops['answer'], HALT = '') => ({ ...OPEN, DB: stoppedDb(db, { answer }).DB, HALT });

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  for (const table of ['accounts', 'site_stops', 'site_notices', 'admin_log', 'pulse']) await db.prepare(`DELETE FROM ${table}`).run();
  await forgetCuts();
  await forgetBackups();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await migrate(db);
  for (const table of ['site_stops', 'site_notices']) await db.prepare(`DELETE FROM ${table}`).run();
});

describe('復元しても、止めた物が、黙って開かない', () => {
  test('巻き戻し：戻した先より後に止めた物は、当て直しで、また止まる（止めた時刻も、そのまま）。戻した先より前から止めていた物も、残る。どちらでもない物は、増えない', async () => {
    await stopSite(OPEN, db, BY, 'map', NOW - DAY);
    await runScheduled(OPEN, NOW);
    const then = await snapshot(db);
    await stopSite(OPEN, db, BY, 'records', NOW + HOUR);
    await stopSite(OPEN, db, BY, 'sync', NOW + HOUR);
    await resumeSite(OPEN, db, BY, 'sync', NOW + 2 * HOUR);
    await prepareRollback(HALTED, BY, NOW + 1, NOW + 3 * HOUR);
    await restore(db, then);
    expect(await stops()).toStrictEqual({ map: NOW - DAY });
    expect(await reapplyCuts(HALTED, BY, false, NOW + 4 * HOUR)).toMatchObject({ changed: { 'site-stop': 1 } });
    expect(await stops()).toStrictEqual({ map: NOW - DAY, records: NOW + HOUR });
  });

  test('写しから：写しを取ったあとに止めた物は、記録から。写しが取った時までに止めていた物は、記録に無くても（残す長さより前の止めでも）、写しから', async () => {
    const long = NOW - CUT_KEEP_MS - DAY;
    await stopSite(OPEN, db, BY, 'pictures', long);
    await runScheduled(OPEN, NOW);
    await sweepCuts(OPEN, NOW);
    expect(await cuts()).toStrictEqual([]);
    await stopSite(OPEN, db, BY, 'site', NOW + HOUR);
    expect(await restoreBackup(HALTED, BY, { takenAt: NOW, anyway: false }, NOW + DAY)).toMatchObject({ applied: { changed: { 'site-stop': 1 } } });
    expect(await stops()).toStrictEqual({ pictures: long, site: NOW + HOUR });
  });

  test('中身を全部失って、写しから戻しても、同じ', async () => {
    await stopSite(OPEN, db, BY, 'pictures', NOW - 60 * DAY);
    await runScheduled(OPEN, NOW);
    await stopSite(OPEN, db, BY, 'records', NOW + HOUR);
    await emptyShared(db);
    expect(await restoreBackup(HALTED, BY, { takenAt: NOW, anyway: true }, NOW + DAY)).toHaveProperty('applied');
    expect(await stops()).toStrictEqual({ pictures: NOW - 60 * DAY, records: NOW + HOUR });
  });

  test('写しを取ったあとに戻した物は、写しから戻すと、また止まっている（見る口の行の数に、出る）。知らせは、写しに入らず、戻したあとは、無い', async () => {
    await stopSite(OPEN, db, BY, 'map', NOW - HOUR);
    await setNotice(db, BY, 'accident', 'old', NOW - HOUR);
    await runScheduled(OPEN, NOW);
    await resumeSite(OPEN, db, BY, 'map', NOW + HOUR);
    expect(await cuts()).toStrictEqual([]);
    await restoreBackup(HALTED, BY, { takenAt: NOW, anyway: false }, NOW + DAY);
    expect([await stops(), await notices()]).toStrictEqual([{ map: NOW - HOUR }, []]);
    expect((await lookAt(HALTED, BY, undefined, NOW + DAY)).tables).toContainEqual({ name: 'site_stops', rows: 1 });
    // 戻せば、また開く（記録も、残らない）。
    await refillCuts(OPEN, db, NOW + DAY);
    expect(await resumeSite(OPEN, db, BY, 'map', NOW + DAY + 1)).toStrictEqual({ resumed: true });
    expect([await stops(), await cuts()]).toStrictEqual([{}, []]);
  });
});

describe('記録（site-stop）の、当て直しと、入れ直し', () => {
  const noted = (id: string, at: number) => mustNote(env, [{ kind: 'site-stop', id, at, until: null }]);

  test('当て直し：行が無ければ、入れる。あれば、記録のほうが新しいときだけ、時刻を進める。知らない名前でも。2回当てても、同じ', async () => {
    for (const [name, at] of [['map', NOW - 5], ['sync', NOW - 5], ['records', NOW - 5]] as const) await db.prepare(`INSERT INTO site_stops (name, stopped_at) VALUES (?, ?)`).bind(name, at).run();
    for (const [name, at] of [['map', NOW - 9], ['sync', NOW - 5], ['records', NOW - 1], ['site', NOW - 3], ['old-name', NOW - 2]] as const) await noted(name, at);
    const after = { map: NOW - 5, 'old-name': NOW - 2, records: NOW - 1, site: NOW - 3, sync: NOW - 5 };
    expect(await reapplyCuts(HALTED, BY, false, NOW)).toMatchObject({ changed: { 'site-stop': 3 } });
    expect(await stops()).toStrictEqual(after);
    expect(await reapplyCuts(HALTED, BY, false, NOW + 1)).toMatchObject({ changed: { 'site-stop': 0 } });
    expect(await stops()).toStrictEqual(after);
  });

  test('入れ直し：書けなかった分を、時刻で動く処理が足す。戻した物の記録は、足さない・消さない。残す長さより前の止めは、足さない', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broken = { ...OPEN, CUTS: watchedCuts(env.CUTS, { note: 'fails' }).CUTS };
    expect(await stopSite(broken, db, BY, 'records', NOW - HOUR)).toStrictEqual({ stoppedAt: NOW - HOUR });
    await db.prepare(`INSERT INTO site_stops (name, stopped_at) VALUES ('map', ?), ('sync', ?)`).bind(NOW - CUT_KEEP_MS - DAY, NOW - CUT_KEEP_MS).run();
    await noted('pictures', NOW - 2 * HOUR);
    expect(await cuts()).toStrictEqual([['site-stop', 'pictures', NOW - 2 * HOUR]]);
    await runScheduled(OPEN, NOW);
    // `sync` の止めは、この回の残す長さ（42日）の、ちょうど。足さない。
    expect(await cuts()).toStrictEqual([['site-stop', 'pictures', NOW - 2 * HOUR], ['site-stop', 'records', NOW - HOUR]]);
  });
});

describe('復元の口が見るのは、HALT だけ', () => {
  test('ボタンでサイトを止めていても、支度・当て直し・写しから戻すのは、動かない（null）。「見る」の halted も、HALT だけ', async () => {
    await runScheduled(OPEN, NOW);
    await stopSite(OPEN, db, BY, 'site', NOW + 1);
    for (const HALT of ['', 'later', 'records']) {
      const bindings = { ...OPEN, HALT };
      expect(await prepareRollback(bindings, BY, NOW, NOW + HOUR), HALT).toBeNull();
      expect(await reapplyCuts(bindings, BY, true, NOW + HOUR), HALT).toBeNull();
      expect(await restoreBackup(bindings, BY, { takenAt: NOW, anyway: true }, NOW + HOUR), HALT).toBeNull();
      expect((await lookAt(bindings, BY, undefined, NOW + HOUR)).halted, HALT).toBe(false);
    }
    expect((await lookAt(HALTED, BY, undefined, NOW + HOUR)).halted).toBe(true);
  });

  test('HALT で止めていれば、ボタンの分が読めなくても、動く', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await runScheduled(OPEN, NOW);
    expect(await prepareRollback(reading('fails', 'site'), BY, NOW + 1, NOW + HOUR)).toStrictEqual({ noted: true, before: NOW + HOUR });
    expect(await reapplyCuts(reading('fails', 'site'), BY, false, NOW + 2 * HOUR)).toHaveProperty('changed');
  });

  test('今すぐ写しを取る・時刻で動く処理：ボタンで止めているとき・分からないときは、復元を「開けた」と覚えない（選び直せる）。動いていると分かったら、覚える', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await runScheduled(OPEN, NOW);
    await restoreBackup(HALTED, BY, { takenAt: NOW, anyway: false }, NOW + DAY);
    const opened = async () => (await seenOf(env)).restores.map((one) => one.opened);
    let at = NOW + DAY + HOUR;
    for (const answer of [['site'], ['nope'], 'fails'] as const) {
      await takeNow(reading(answer), BY, (at += HOUR));
      expect(await opened(), String(answer)).toStrictEqual([false]);
      await runScheduled(reading(answer), (at += HOUR)).catch(() => undefined);
      expect(await opened(), String(answer)).toStrictEqual([false]);
      await forgetBackups();
    }
    // 機能だけを止めているなら、サイトは開いている。
    await takeNow(reading(['records']), BY, (at += HOUR));
    expect(await opened()).toStrictEqual([true]);
  });
});
