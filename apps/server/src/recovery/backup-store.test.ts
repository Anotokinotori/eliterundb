import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Admin } from '../login/admin.ts';
import { migrate, type SharedDb, type SharedStatement } from '../shared/db.ts';
import { BACKUP_EVERY_MS, BACKUP_KEEP_MS, BACKUP_LATE_MS, BACKUP_READ_WAIT_MS, BACKUP_USABLE_MS, BACKUP_VISIT_WAIT_MS, type BackupBindings, listBackups, visitBackups } from './backups.ts';
import { CUT_KEEP_MS } from './cuts.ts';
import { emptyShared, forgetBackups, watchedBackups } from './fake-backups.ts';

// 週ごとの写し（DK-0084）を、いつ取り・いつ消し・何を見せるか。共有のデータも、入れ物も、試験の実行環境の、本物。
// 共有のデータが、落ちる・返らないときは、入れ物の中の縛りを、差し替える。写しだけから組み直せることは、backup-rebuild.test.ts。

const db: SharedDb = env.DB;
const BY = { account: 'acc-admin' } as Admin;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = 1_800_000_000_000;
const SECRET = 'secret-4b1d';
/** 入れ物を、何百回も呼ぶ試験の、待ち時間の上限。 */
const HEAVY_MS = 30_000;
const store = () => env.BACKUPS.get(env.BACKUPS.idFromName('weekly'));
const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => undefined);
const visit = (now: number, HALT?: string) => visitBackups({ BACKUPS: env.BACKUPS, ...(HALT === undefined ? {} : { HALT }) }, now);
const list = (now: number) => listBackups(env, BY, now);
const times = async (now = NOW) => (await list(now)).backups.map(({ takenAt }) => takenAt);
const sql = (run: (sql: SqlStorage) => unknown) => runInDurableObject(store(), (_instance, state) => void run(state.storage.sql));
/** 入れ物が読む、共有のデータを、差し替える（戻すのは、afterEach）。 */
const reading = (DB: SharedDb) =>
  runInDurableObject(store(), (instance) => {
    const held = instance as unknown as { env: object };
    held.env = { ...held.env, DB };
  });
const failing: SharedDb = { prepare: (text) => db.prepare(text), batch: () => Promise.reject(new Error(SECRET)) };

beforeEach(async () => {
  await migrate(db);
  await db.prepare(`DELETE FROM accounts`).run();
  await forgetBackups();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await reading(env.DB);
  // 表を消す試験のあとも、次の試験は、表のある所から（同じ実行環境の中では、表は、もう当たっていることになっている）。
  await emptyShared(db);
  await migrate(db);
});

describe('取る・消す', () => {
  test('1時間ごとに声をかけると、1週間に1つ取り、35日で消す。いつでも、5つまで', async () => {
    const taken: number[] = [];
    // 10 週。
    for (let hour = 0; hour < 10 * 7 * 24; hour += 6) {
      const now = NOW + hour * HOUR;
      await visit(now);
      const seen = await times(now);
      if (seen[0] !== undefined && seen[0] !== taken.at(-1)) taken.push(seen[0]);
      expect(seen.length).toBe(Math.min(5, Math.floor(hour / (7 * 24)) + 1));
      expect(seen.every((at) => now - at < BACKUP_KEEP_MS)).toBe(true);
    }
    expect(taken).toStrictEqual(Array.from({ length: 10 }, (_, week) => NOW + week * BACKUP_EVERY_MS));
  }, HEAVY_MS);

  test('間隔・残す長さ・使える長さ・待つ長さの、大小', () => {
    expect([BACKUP_EVERY_MS, BACKUP_KEEP_MS, BACKUP_USABLE_MS, BACKUP_LATE_MS]).toStrictEqual([7 * DAY, 35 * DAY, 41 * DAY, 8 * DAY]);
    // 使える写しは、どれも、切ったもの・消したものの記録が、覆っている。
    expect(BACKUP_KEEP_MS).toBeLessThan(BACKUP_USABLE_MS);
    expect(BACKUP_USABLE_MS).toBeLessThan(CUT_KEEP_MS);
    expect(BACKUP_READ_WAIT_MS).toBeLessThan(BACKUP_VISIT_WAIT_MS);
  });

  test('取れなければ、投げる。前の写しは、残る。1時間後の回が、取り直す', async () => {
    const error = quiet();
    await visit(NOW);
    await reading(failing);
    const due = NOW + BACKUP_EVERY_MS;
    await expect(visit(due)).rejects.toThrow('failed');
    await expect(visit(due + HOUR)).rejects.toThrow('failed');
    expect(await times(due)).toStrictEqual([NOW]);
    expect(error.mock.calls.map((call) => call[0] as string)).toStrictEqual(['backup failed', 'backup failed']);
    expect(JSON.stringify(error.mock.calls)).not.toContain(SECRET);
    await reading(env.DB);
    await visit(due + 2 * HOUR);
    expect(await times(due)).toStrictEqual([due + 2 * HOUR, NOW]);
  });

  test('共有のデータが返らなければ、決めた長さで、投げる。そのあとに答えが来ても、写しは増えない。次の回は、取れる', async () => {
    quiet();
    // 時計を進めるのも、答えるのも、入れ物の中から（別の所からは、入れ物の待っているものに、触れない）。
    await runInDurableObject(store(), async (instance) => {
      const held = instance as unknown as { env: object };
      const real = held.env;
      let answer: (value: unknown[]) => void = () => undefined;
      let asked: SharedStatement[] | null = null;
      const DB: SharedDb = {
        prepare: (text) => db.prepare(text),
        batch: (statements) => {
          asked = statements;
          return new Promise((resolve) => (answer = resolve));
        },
      };
      held.env = { ...real, DB };
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      let ended: unknown = null;
      const waiting = instance.visit(NOW, false).catch((error: unknown) => (ended = error));
      while (asked === null) await scheduler.wait(1);
      await vi.advanceTimersByTimeAsync(BACKUP_READ_WAIT_MS - 1);
      expect(ended).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      await waiting;
      expect(ended).toBeInstanceOf(Error);
      expect(vi.getTimerCount()).toBe(0);
      vi.useRealTimers();
      held.env = real;
      answer(await db.batch(asked));
      await scheduler.wait(20);
    });
    expect(await times()).toStrictEqual([]);
    await visit(NOW + HOUR);
    expect(await times()).toStrictEqual([NOW + HOUR]);
  });

  test('入れ物が返らなければ、呼ぶ側も、決めた長さで、投げる', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let ended: unknown = null;
    const waiting = visitBackups({ BACKUPS: watchedBackups(env.BACKUPS, { visit: 'hangs' }) }, NOW).catch((error: unknown) => (ended = error));
    await vi.advanceTimersByTimeAsync(BACKUP_VISIT_WAIT_MS - 1);
    expect(ended).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await waiting;
    expect(String(ended)).toContain('timed out');
    // 間に合ったときは、時計を、残さない。
    await visitBackups({ BACKUPS: { idFromName: (name) => name, get: () => ({ visit: () => Promise.resolve(), list: () => Promise.resolve([]) }) } }, NOW);
    expect(vi.getTimerCount()).toBe(0);
  });

  test('1週間たっていない回・サイトを止めている回は、共有のデータを、読みに行かない', async () => {
    await visit(NOW);
    await reading(failing);
    await visit(NOW + BACKUP_EVERY_MS - 1);
    await visit(NOW + BACKUP_EVERY_MS, 'site');
    expect(await times()).toStrictEqual([NOW]);
  });

  test('入れると決めた表が、共有のデータから無くなっていたら、取らずに、投げる。前の写しは残り、遅れていると見える。戻れば、取る。入れない表が無いのは、かまわない', async () => {
    const error = quiet();
    await visit(NOW);
    await db.prepare(`DROP TABLE suspensions`).run();
    for (const now of [NOW + BACKUP_EVERY_MS, NOW + BACKUP_LATE_MS + 1]) await expect(visit(now)).rejects.toThrow('failed');
    expect(error.mock.calls.map((call) => call[0] as string)).toStrictEqual(['backup failed', 'backup failed']);
    const { backups, late } = await list(NOW + BACKUP_LATE_MS + 1);
    expect([backups.map(({ takenAt, usable }) => [takenAt, usable]), late]).toStrictEqual([[[NOW, true]], true]);
    await emptyShared(db);
    await migrate(db);
    await db.prepare(`DROP TABLE admin_checks`).run();
    await visit(NOW + BACKUP_LATE_MS + HOUR);
    expect(await times()).toStrictEqual([NOW + BACKUP_LATE_MS + HOUR, NOW]);
  });

  test('重なって声をかけても、写しは、1つ', async () => {
    await Promise.all([visit(NOW), visit(NOW), visit(NOW + 1)]);
    expect(await times()).toHaveLength(1);
    await Promise.all([visit(NOW + BACKUP_EVERY_MS), visit(NOW + BACKUP_EVERY_MS + 1)]);
    expect(await times()).toHaveLength(2);
  });

  test('入れる途中で落ちたら、何も残らない（小分けも、目次も）', async () => {
    quiet();
    // 小分けの2つめが、入らない。
    await sql((s) => s.exec(`CREATE TRIGGER stop BEFORE INSERT ON parts WHEN NEW.seq = 1 BEGIN SELECT RAISE(ABORT, 'full'); END`));
    await expect(visit(NOW)).rejects.toThrow();
    const left = await runInDurableObject(store(), (_instance, state) => state.storage.sql.exec(`SELECT (SELECT count(*) FROM backups) AS backups, (SELECT count(*) FROM parts) AS parts`).one());
    expect(left).toStrictEqual({ backups: 0, parts: 0 });
    await sql((s) => s.exec(`DROP TRIGGER stop`));
    await visit(NOW + HOUR);
    expect(await list(NOW + HOUR)).toMatchObject({ backups: [{ takenAt: NOW + HOUR, whole: true }] });
  });

  test('入れたあとの中身が、書いたものと違えば、投げて、何も残らない', async () => {
    quiet();
    await sql((s) => s.exec(`CREATE TRIGGER spoil AFTER INSERT ON parts WHEN NEW.seq = 1 BEGIN UPDATE parts SET body = '[]' || body WHERE taken_at = NEW.taken_at AND seq = 1; END`));
    await expect(visit(NOW)).rejects.toThrow();
    await sql((s) => s.exec(`DROP TRIGGER spoil`));
    expect(await times()).toStrictEqual([]);
  });

  test('消すのは、取れない回でも、行う。35日ちょうどから。小分けも、残らない', async () => {
    quiet();
    await visit(NOW);
    await reading(failing);
    await expect(visit(NOW + BACKUP_KEEP_MS - 1)).rejects.toThrow();
    expect(await times()).toStrictEqual([NOW]);
    await expect(visit(NOW + BACKUP_KEEP_MS)).rejects.toThrow();
    const left = await runInDurableObject(store(), (_instance, state) => state.storage.sql.exec(`SELECT (SELECT count(*) FROM backups) AS backups, (SELECT count(*) FROM parts) AS parts`).one());
    expect(left).toStrictEqual({ backups: 0, parts: 0 });
  });

  test('中身が空になったあとの写しも、前の写しを、押し出さない。行の数で、減ったと分かる', async () => {
    await db.prepare(`INSERT INTO accounts VALUES ('a', '1', 1, 1), ('b', '2', 1, 1)`).run();
    await visit(NOW);
    await db.prepare(`DELETE FROM accounts`).run();
    for (let week = 1; week < 5; week++) await visit(NOW + week * BACKUP_EVERY_MS);
    const { backups } = await list(NOW + 4 * BACKUP_EVERY_MS);
    expect(backups.map(({ tables }) => tables.find(({ name }) => name === 'accounts')?.rows)).toStrictEqual([0, 0, 0, 0, 2]);
  });
});

describe('止める切り替え（DK-0065）', () => {
  test('all・site・読めない値では、取らない。35日では消さず、使えなくなったら（41日）消す。解けたら、取る', async () => {
    for (const HALT of ['all', 'site', 'nope', 'later site']) {
      await forgetBackups();
      await visit(NOW, HALT);
      expect(await times(), HALT).toStrictEqual([]);
      await visit(NOW);
      await visit(NOW + BACKUP_USABLE_MS - 1, HALT);
      expect(await times(), HALT).toStrictEqual([NOW]);
      await visit(NOW + BACKUP_USABLE_MS, HALT);
      expect(await times(), HALT).toStrictEqual([]);
      await visit(NOW + BACKUP_USABLE_MS + HOUR);
      expect(await times(), HALT).toStrictEqual([NOW + BACKUP_USABLE_MS + HOUR]);
    }
  });

  test('later・機能の名前では、取り、35日で消す', async () => {
    for (const HALT of ['later', 'admin', 'sync', 'withdrawal login session', 'off', '']) {
      await forgetBackups();
      await visit(NOW, HALT);
      expect(await times(), HALT).toStrictEqual([NOW]);
      await visit(NOW + BACKUP_KEEP_MS, HALT);
      expect(await times(), HALT).toStrictEqual([NOW + BACKUP_KEEP_MS]);
    }
  });
});

describe('一覧', () => {
  test('時刻・表の版・表ごとの行の数・そろっているか・使えるか。中身は、入らない', async () => {
    await db.prepare(`INSERT INTO accounts VALUES (?, '1', 1, 1)`).bind(SECRET).run();
    await visit(NOW);
    const seen = await list(NOW);
    expect(seen).toStrictEqual({
      backups: [
        {
          takenAt: NOW,
          version: 5,
          tables: [
            { name: 'accounts', rows: 1 },
            { name: 'admin_log', rows: 0 },
            { name: 'applications', rows: 0 },
            { name: 'invitations', rows: 0 },
            { name: 'schema_versions', rows: 5 },
            { name: 'suspensions', rows: 0 },
            { name: 'withdrawals', rows: 0 },
          ],
          whole: true,
          usable: true,
        },
      ],
      late: false,
    });
    expect(JSON.stringify(seen)).not.toContain(SECRET);
  });

  test('消すのが遅れていても、41日を過ぎた写しは、使えない、と答える', async () => {
    await visit(NOW);
    expect((await list(NOW + BACKUP_USABLE_MS - 1)).backups).toMatchObject([{ whole: true, usable: true }]);
    expect((await list(NOW + BACKUP_USABLE_MS)).backups).toMatchObject([{ whole: true, usable: false }]);
  });

  test('写しが無い・いちばん新しい、使える写しが8日より古い・新しいほうが壊れている、なら、遅れている', async () => {
    expect(await list(NOW)).toStrictEqual({ backups: [], late: true });
    await visit(NOW);
    expect([(await list(NOW + BACKUP_LATE_MS)).late, (await list(NOW + BACKUP_LATE_MS + 1)).late]).toStrictEqual([false, true]);
    await visit(NOW + BACKUP_EVERY_MS);
    expect((await list(NOW + BACKUP_LATE_MS + 1)).late).toBe(false);
    await sql((s) => s.exec(`UPDATE parts SET body = body || ' ' WHERE taken_at = ? AND seq = 0`, NOW + BACKUP_EVERY_MS));
    const { backups, late } = await list(NOW + BACKUP_LATE_MS + 1);
    expect([backups.map(({ whole, usable }) => [whole, usable]), late]).toStrictEqual([[[false, false], [true, true]], true]);
  });

  test('1つの写しが壊れていても（小分けが無い・目次が読めない・表の版か名前が違う）、ほかの写しは、見える', async () => {
    for (const spoil of [`DELETE FROM parts WHERE taken_at = ${NOW} AND seq = 1`, `UPDATE backups SET tables = '{' WHERE taken_at = ${NOW}`, `UPDATE backups SET tables = '[]' WHERE taken_at = ${NOW}`, `UPDATE backups SET version = 4 WHERE taken_at = ${NOW}`, `UPDATE backups SET tables = replace(tables, 'invitations', 'invitation5') WHERE taken_at = ${NOW}`]) {
      await forgetBackups();
      await visit(NOW);
      await visit(NOW + BACKUP_EVERY_MS);
      await sql((s) => s.exec(spoil));
      expect((await list(NOW + BACKUP_EVERY_MS)).backups.map(({ takenAt, whole, usable }) => [takenAt, whole, usable]), spoil).toStrictEqual([
        [NOW + BACKUP_EVERY_MS, true, true],
        [NOW, false, false],
      ]);
    }
  });

  test('入れ物の縛りが無い・落ちるときは、投げる（写しが無い、とは答えない）', async () => {
    const none: BackupBindings = {};
    for (const bindings of [undefined, none, { BACKUPS: watchedBackups(env.BACKUPS, { list: 'fails', visit: 'fails' }) }]) {
      await expect(listBackups(bindings, BY, NOW)).rejects.toThrow();
      await expect(visitBackups(bindings, NOW)).rejects.toThrow();
    }
  });
});
