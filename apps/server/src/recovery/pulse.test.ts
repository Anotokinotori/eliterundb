import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { migrate, type SharedDb } from '../shared/db.ts';
import { type Pulse, seenOf } from './cuts.ts';
import { forgetCuts, restore, snapshot, watchedCuts } from './fake-cuts.ts';
import { beat, isDiscarded, readPulse, RESTORED, standingOf, stillAt } from './pulse.ts';

// 共有のデータが、前の時点に戻ったことに気づくための、印（DK-0090）。共有のデータも、記録の入れ物も、試験の実行環境の、本物。

const db: SharedDb = env.DB;
const HOUR = 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
const plain = (at: number): Pulse => ({ at, to: null, restoredAt: null });

beforeAll(async () => {
  await migrate(db);
});

beforeEach(async () => {
  await db.prepare(`DELETE FROM pulse`).run();
  await forgetCuts();
});

test('はじめての回は、置く。1時間ごとに、進む（古い時刻では、戻らない）。入れ物も、同じ値を覚える', async () => {
  expect(standingOf(await seenOf(env), await readPulse(db))).toBe('level');
  for (const [now, at] of [[NOW, NOW], [NOW + HOUR, NOW + HOUR], [NOW, NOW + HOUR]] as const) {
    expect(await beat(env, db, now, true)).toBe('level');
    expect([await readPulse(db), (await seenOf(env)).at]).toStrictEqual([plain(at), at]);
  }
});

test('前の時点に戻ると、back。何回見ても、印は進まず、気づいたまま。当て直した印（RESTORED）で、level に戻り、入れ物は、復元の並びを覚える', async () => {
  await beat(env, db, NOW, true);
  const taken = await snapshot(db);
  await beat(env, db, NOW + HOUR, true);
  await restore(db, taken);
  for (const now of [NOW + 2 * HOUR, NOW + 3 * HOUR]) {
    expect(await beat(env, db, now, true)).toBe('back');
    expect([await readPulse(db), await seenOf(env)]).toStrictEqual([plain(NOW), { at: NOW + HOUR, openAt: NOW + HOUR, restores: [] }]);
  }
  await db.prepare(RESTORED).bind(NOW + 4 * HOUR, NOW).run();
  expect(await beat(env, db, NOW + 5 * HOUR, false)).toBe('level');
  expect(await seenOf(env)).toStrictEqual({ at: NOW + 5 * HOUR, openAt: NOW + HOUR, restores: [{ to: NOW, at: NOW + 4 * HOUR, opened: false }] });
  expect(await beat(env, db, NOW + 6 * HOUR, true)).toBe('level');
  expect((await seenOf(env)).restores).toStrictEqual([{ to: NOW, at: NOW + 4 * HOUR, opened: true }]);
});

test('中身を失うと、lost（表を作り直しただけのときも）。印を、勝手に置かない', async () => {
  await beat(env, db, NOW, true);
  await db.prepare(`DELETE FROM pulse`).run();
  expect(await beat(env, db, NOW + HOUR, true)).toBe('lost');
  expect(await readPulse(db)).toBeNull();
});

test('共有のデータの印を進めたあと、入れ物に覚えさせられなくても、次の回は、level（戻った、と見まちがえない）', async () => {
  await beat(env, db, NOW, true);
  await expect(beat({ ...watchedCuts(env.CUTS, { saw: 'fails' }) }, db, NOW + HOUR, true)).rejects.toThrow();
  expect([await readPulse(db), (await seenOf(env)).at]).toStrictEqual([plain(NOW + HOUR), NOW]);
  expect(await beat(env, db, NOW + 2 * HOUR, true)).toBe('level');
});

test('入れ物が読めなければ、投げて、共有のデータの印も、進めない', async () => {
  await beat(env, db, NOW, true);
  await expect(beat({ ...watchedCuts(env.CUTS, { seen: 'fails' }) }, db, NOW + HOUR, true)).rejects.toThrow();
  await expect(beat({}, db, NOW + HOUR, true)).rejects.toThrow('not bound');
  expect(await readPulse(db)).toStrictEqual(plain(NOW));
});

test('重なって呼んでも、level のまま。進めるあいだに戻されたら、次の回で、back', async () => {
  await beat(env, db, NOW, true);
  expect(await Promise.all([beat(env, db, NOW + 1, true), beat(env, db, NOW + 3, true), beat(env, db, NOW + 2, true)])).toStrictEqual(['level', 'level', 'level']);
  expect([(await readPulse(db))?.at, (await seenOf(env)).at]).toStrictEqual([NOW + 3, NOW + 3]);
  // 印を進めて、入れ物に覚えさせるまでのあいだに、戻された。
  const taken = await snapshot(db);
  const { CUTS } = watchedCuts(env.CUTS);
  const stub = CUTS.get(undefined as never);
  const back: typeof CUTS = {
    idFromName: (name) => name,
    get: () => ({
      ...stub,
      saw: async (pulse, open) => {
        await restore(db, taken);
        await stub.saw(pulse, open);
      },
    }),
  };
  expect(await beat({ CUTS: back }, db, NOW + HOUR, true)).toBe('level');
  expect(await beat(env, db, NOW + 2 * HOUR, true)).toBe('back');
});

test('stillAt：印が、読んだときのままなら、何も変えない。違えば（無くなった・置かれたときも）、取引ごと、落とす', async () => {
  const change = db.prepare(`INSERT INTO invitations (discord_id, invited_at) VALUES (?, 1)`);
  const count = async () => (await db.prepare(`SELECT COUNT(*) AS n FROM invitations`).first<{ n: number }>())?.n;
  await db.prepare(`DELETE FROM invitations`).run();
  await expect(db.batch([stillAt(db, NOW), change.bind('1')])).rejects.toThrow();
  await db.batch([stillAt(db, null), change.bind('2')]);
  await db.prepare(RESTORED).bind(NOW, 1).run();
  for (const at of [null, NOW - 1, NOW + 1]) await expect(db.batch([stillAt(db, at), change.bind('3')])).rejects.toThrow();
  await db.batch([stillAt(db, NOW), change.bind('4')]);
  expect(await count()).toBe(2);
});

describe('捨てた期間（isDiscarded）', () => {
  test('開けたあとの復元の、戻した先より後・戻した時より前だけ（両端は、入らない）。開ける前の復元は、数えない（選び直せる）', () => {
    const opened = [{ to: 20, at: 30, opened: true }, { to: 5, at: 10, opened: true }];
    expect([4, 5, 6, 9, 10, 15, 20, 21, 29, 30, 31].filter((at) => isDiscarded(opened, at))).toStrictEqual([6, 9, 21, 29]);
    expect(isDiscarded([{ to: 5, at: 10, opened: false }], 7)).toBe(false);
    expect(isDiscarded([], 7)).toBe(false);
  });
});
