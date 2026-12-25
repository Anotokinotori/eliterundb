import { DAY_MS } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { QUIET_WATCH } from '../catalog/fake-source.ts';
import { BY, forgetRecords, NOW } from '../records/fake-records.ts';
import { type FakeRun, fakeSrc, runLike } from '../records/fake-src.ts';
import { eraseRecord, fixRecord, hideRecord, showRecord } from '../records/moderate.ts';
import { readForReview } from '../records/review.ts';
import { listHiddenRunners, renameRunner } from '../records/runners.ts';
import { shownRecord } from '../records/shown.ts';
import { lookAtNext, lookAtRun, placeRun, takeNext } from '../records/src-place.ts';
import { isReadable, type Readable, srcRunOf } from '../records/src-rules.ts';
import { runScheduled } from '../scheduled.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { forgetBackups } from './fake-backups.ts';
import { forgetCuts, restore, snapshot } from './fake-cuts.ts';
import { beat } from './pulse.ts';
import { type Applied, reapplyCuts } from './reapply.ts';
import { lookAt, prepareRollback, restoreBackup, takeNow } from './restore.ts';

// speedrun.com から載せた記録を、前の時点に戻す（DK-0163）：4つの戻し方のどれでも、同じ姿になる。

const db: SharedDb = env.DB;
const HOUR = 60 * 60 * 1000;
const OPEN = { DB: env.DB, USER: env.USER, CUTS: env.CUTS, BACKUPS: env.BACKUPS, ...QUIET_WATCH };
const HALTED = { ...OPEN, HALT: 'site' };
/** 戻す先・そのあとの操作・支度・当て直しの時刻。 */
const [THEN, LATER, READY, BACK] = [NOW + HOUR, NOW + 2 * HOUR, NOW + 5 * HOUR, NOW + 6 * HOUR];
const at = (n: number) => NOW - 2_000 * HOUR + n * HOUR;
const run = (n: number): FakeRun => runLike(n, at(n));
const idOf = (n: number) => run(n).id;
const nameOf = (word: string) => ({ ja: word, romaji: word });
type Site = ReturnType<typeof fakeSrc>;

const readOf = async (n: number): Promise<Readable> => {
  const read = (await srcRunOf(run(n)))?.read;
  if (read === undefined || !isReadable(read)) throw new Error('unreadable');
  return read;
};
const recordOf = async (n: number) => (await readOf(n)).record;
const rows = async (sql: string) => (await db.prepare(sql).all()).results;
const seen = async (n: number) => (await shownRecord(db, await recordOf(n)))?.runners[0]?.name.ja ?? null;

/** 続きを見て、並んだものの印と、載せた結果。 */
async function next(site: Site, now: number) {
  const looked = await lookAtNext(env, db, BY, site.get, now);
  if ('failure' in looked) throw new Error(looked.failure);
  const taken = await takeNext(env, db, BY, site.get, { stamp: looked.stamp, place: looked.runs.map(({ id }) => id) }, now);
  if (!('placed' in taken)) throw new Error(JSON.stringify(taken));
  return { listed: looked.runs.map(({ id, standing }) => [id, standing?.cuts]), placed: taken.placed.map(({ id }) => id), left: taken.left };
}
/** 番号を指して、1つを載せる。 */
async function one(site: Site, n: number, now: number) {
  const looked = await lookAtRun(env, db, BY, site.get, idOf(n));
  if (!('run' in looked)) throw new Error(JSON.stringify(looked));
  return placeRun(env, db, BY, site.get, { id: idOf(n), stamp: looked.stamp }, now);
}

type Way = 'ready' | 'copy' | 'old' | 'none';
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

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  for (const table of ['admin_log', 'pulse']) await db.prepare(`DELETE FROM ${table}`).run();
  await forgetCuts();
  await forgetBackups();
});

describe.each(['ready', 'copy', 'old', 'none'] as const)('戻し方：%s', (way) => {
  test('戻した先より後に載せた記録は、無くなり、申請にも入らない。次に見ると候補に出て、載せ直した記録の番号は、前のまま', async () => {
    const site = fakeSrc([run(1)]);
    expect(await next(site, NOW)).toMatchObject({ placed: [idOf(1)] });
    const ids = [await recordOf(1), await recordOf(2), await recordOf(3)];
    await backAfter(way, async () => {
      site.runs.push(run(2), run(3));
      expect(await next(site, LATER)).toMatchObject({ placed: [idOf(2), idOf(3)] });
    });
    expect([await rows(`SELECT id FROM records`), await rows(`SELECT id FROM record_requests`), await rows(`SELECT seen_until, position FROM src_state`)]).toStrictEqual([[{ id: ids[0] }], [], [{ seen_until: at(1), position: 1 }]]);
    expect(await next(site, BACK + HOUR)).toStrictEqual({ listed: [[idOf(2), []], [idOf(3), []]], placed: [idOf(2), idOf(3)], left: [] });
    expect(await Promise.all([1, 2, 3].map(seen))).toStrictEqual(['Runner 1', 'Runner 2', 'Runner 3']);
    expect((await rows(`SELECT id FROM records ORDER BY id`)).map((row) => row['id'])).toStrictEqual([...ids].sort());
  });

  test('戻した先より後に載せて、隠した・直した・消した・走者の名前を直した記録は、続きには並ぶが、まとめては載らない。番号を指せば、消したもののほかは、載る', async () => {
    const site = fakeSrc([]);
    const runner = (await readOf(4)).runner;
    await backAfter(way, async () => {
      site.runs.push(...[1, 2, 3, 4].map(run));
      expect((await next(site, LATER)).placed).toHaveLength(4);
      expect(await hideRecord(env, db, BY, await recordOf(1), LATER + 1)).toStrictEqual({ hidden: true });
      const { content } = await readOf(2);
      expect(await fixRecord(env, db, BY, { id: await recordOf(2), revision: 1 }, { ...content, date: '2026-11-19' as never }, LATER + 1)).toHaveProperty('fixed');
      expect(await eraseRecord(env, db, BY, await recordOf(3), LATER + 1)).toStrictEqual({ erased: true });
      expect(await renameRunner(env, db, BY, { id: runner, seen: nameOf('Runner 4'), name: nameOf('Fixed') }, LATER + 1)).toHaveProperty('renamed');
    });
    expect(await rows(`SELECT id FROM records`)).toStrictEqual([]);
    const kinds = [['record-hide'], ['record-fix'], ['record-erase'], ['runner-name']];
    expect(await next(site, BACK + HOUR)).toStrictEqual({ listed: kinds.map((kind, i) => [idOf(i + 1), kind]), placed: [], left: kinds.map((_, i) => ({ id: idOf(i + 1), why: 'cut' })) });
    expect(await one(site, 3, BACK + 2 * HOUR)).toStrictEqual({ refused: 'erased' });
    for (const n of [1, 2, 4]) expect(await one(site, n, BACK + 2 * HOUR)).toStrictEqual({ placed: { id: idOf(n), record: await recordOf(n) } });
    expect(await Promise.all([1, 2, 3, 4].map(seen))).toStrictEqual(['Runner 1', 'Runner 2', null, 'Runner 4']);
  });

  test('戻した先より前に載せた記録：あとで隠した・直した・名前を直したものは、隠れたまま。見せれば、また見える', async () => {
    const site = fakeSrc([1, 2, 3, 4].map(run));
    expect((await next(site, NOW)).placed).toHaveLength(4);
    const runner = (await readOf(4)).runner;
    const applied = await backAfter(way, async () => {
      expect(await hideRecord(env, db, BY, await recordOf(1), LATER)).toStrictEqual({ hidden: true });
      const { content } = await readOf(2);
      expect(await fixRecord(env, db, BY, { id: await recordOf(2), revision: 1 }, { ...content, date: '2026-11-19' as never }, LATER)).toHaveProperty('fixed');
      expect(await eraseRecord(env, db, BY, await recordOf(3), LATER)).toStrictEqual({ erased: true });
      expect(await renameRunner(env, db, BY, { id: runner, seen: nameOf('Runner 4'), name: nameOf('Fixed') }, LATER)).toHaveProperty('renamed');
    });
    expect(applied.changed).toMatchObject({ 'record-hide': 1, 'record-fix': 1, 'record-erase': 1, 'runner-name': 1 });
    expect(await Promise.all([1, 2, 3, 4].map(seen))).toStrictEqual([null, null, null, null]);
    expect(await rows(`SELECT id FROM record_requests`)).toStrictEqual([]);
    // 隠れた訳は、管理者の一覧と、1件で分かる：直す前の名前に戻っている・直す前の中身に戻っている。
    const old = new Map((await listHiddenRunners(env, db, BY)).runners.map((one) => [one.runner.id, one.nameOutdated]));
    expect([old.get(runner), old.get((await readOf(2)).runner)]).toStrictEqual([true, false]);
    expect((await readForReview(env, db, BY, await recordOf(2)))?.outdated).toBe(true);
    // 走者の名前は、戻した先のまま。もう1度直してから、見せる。
    expect(await renameRunner(env, db, BY, { id: runner, seen: nameOf('Runner 4'), name: nameOf('Fixed') }, BACK + HOUR)).toHaveProperty('renamed');
    for (const n of [1, 2, 4]) {
      const id = await recordOf(n);
      const revision = Number((await rows(`SELECT revision FROM records WHERE id = '${id}'`))[0]?.['revision']);
      expect(await showRecord(env, db, BY, { id, revision }, BACK + HOUR)).toStrictEqual({ shown: true });
    }
    expect(await Promise.all([1, 2, 3, 4].map(seen))).toStrictEqual(['Runner 1', 'Runner 2', null, 'Fixed']);
  });
});

test('違いの一覧に、無くなった記録が、もとの走りの番号と一緒に出る。前に見た範囲から、番号を指して載せた分は、続きには並ばないので、その番号で載せ直す', async () => {
  const site = fakeSrc([run(1), run(2)]);
  // 1つめは、見送っておく。
  const looked = await lookAtNext(env, db, BY, site.get, NOW);
  if ('failure' in looked) throw new Error(looked.failure);
  expect(await takeNext(env, db, BY, site.get, { stamp: looked.stamp, place: [idOf(2)] }, NOW)).toMatchObject({ placed: [{ id: idOf(2) }] });
  await backAfter('ready', async () => expect(await one(site, 1, LATER)).toHaveProperty('placed'));
  const { differences } = await lookAt(HALTED, BY, undefined, BACK + 1);
  expect(differences?.records).toStrictEqual({ gone: [{ accountId: null, discordId: null, recordId: await recordOf(1), run: idOf(1) }], goneTotal: 1, back: [], backTotal: 0 });
  expect(await next(site, BACK + HOUR)).toStrictEqual({ listed: [], placed: [], left: [] });
  expect(await one(site, 1, BACK + HOUR)).toStrictEqual({ placed: { id: idOf(1), record: await recordOf(1) } });
  expect(await seen(1)).toBe('Runner 1');
  // 開けて、しばらくたっても、そのまま。
  for (const day of [1, 2, 8]) await runScheduled(OPEN, BACK + day * DAY_MS);
  expect([await seen(1), await seen(2)]).toStrictEqual(['Runner 1', 'Runner 2']);
});
