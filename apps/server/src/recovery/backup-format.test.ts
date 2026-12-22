import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { migrate, type SharedDb } from '../shared/db.ts';
import { pack, type PackedCopy, PART_CHARS, readShared, type SharedCopy, unpack } from './backup-format.ts';
import { emptyShared } from './fake-backups.ts';

// 週ごとの写し（DK-0084）の、1回分の形。共有のデータは、試験の実行環境の、本物。通しは、backup-rebuild.test.ts。

const db: SharedDb = env.DB;
const COPY: SharedCopy = {
  version: 2,
  tables: [
    { name: 'a', rows: [{ id: 1, body: 'x', n: null }, { id: 2, body: '', n: -1.5 }] },
    { name: 'empty', rows: [] },
    { name: 'long', rows: [{ body: 'y'.repeat(PART_CHARS * 2) }] },
  ],
};

describe('字の並びにして、もとに戻す', () => {
  test('もとと同じ。行の無い表も、残る。小分けは、上限まで', async () => {
    const packed = await pack(COPY);
    expect(await unpack(packed)).toStrictEqual(COPY);
    expect(packed.tables.map(({ name, rows, parts }) => [name, rows, parts])).toStrictEqual([['a', 2, 1], ['empty', 0, 1], ['long', 1, 3]]);
    expect(packed.bodies.map((body) => body.length <= PART_CHARS)).toStrictEqual([true, true, true, true, true]);
  });

  test('どこが欠けても・変わっても・入れ替わっても、投げる', async () => {
    const good = await pack(COPY);
    const [first, second, ...rest] = good.bodies as [string, string, ...string[]];
    const [a, empty, long] = good.tables as [PackedCopy['tables'][number], PackedCopy['tables'][number], PackedCopy['tables'][number]];
    const broken: Readonly<Record<string, PackedCopy>> = {
      '小分けが1つ足りない': { ...good, bodies: good.bodies.slice(0, -1) },
      '小分けが1つ余る': { ...good, bodies: [...good.bodies, '[]'] },
      '小分けが1つも無い': { ...good, bodies: [] },
      '1字違う': { ...good, bodies: [first.replace('x', 'z'), second, ...rest] },
      '小分けの順が違う': { ...good, bodies: [second, first, ...rest] },
      '行の数が違う': { ...good, tables: [{ ...a, rows: 3 }, empty, long] },
      '目次の表が足りない': { ...good, tables: [a, empty] },
      '目次が空': { ...good, tables: [], bodies: [] },
    };
    for (const [name, packed] of Object.entries(broken)) await expect(unpack(packed), name).rejects.toThrow('backup is broken');
  });

  test('もとに戻せない値（安全に数えられない整数・無限大・バイトの並び）があれば、投げる', async () => {
    for (const value of [Number.MAX_SAFE_INTEGER + 1, Infinity, Number.NaN, [1, 2], undefined, true]) {
      await expect(pack({ version: 1, tables: [{ name: 'a', rows: [{ id: 1 }, { id: value }] }] }), String(value)).rejects.toThrow('cannot hold');
    }
  });
});

describe('共有のデータを読む', () => {
  beforeEach(async () => {
    await emptyShared(db);
    await migrate(db);
  });
  afterEach(async () => {
    await emptyShared(db);
    await migrate(db);
  });

  test('入れない、と書いた表のほかは、どれも入る（一覧に無い表も）', async () => {
    await db.prepare(`CREATE TABLE unknown_to_code (id INTEGER PRIMARY KEY) STRICT`).run();
    await db.prepare(`INSERT INTO unknown_to_code VALUES (1)`).run();
    const { version, tables } = await readShared(db);
    expect(version).toBe(5);
    expect(tables.map(({ name }) => name)).toStrictEqual(['accounts', 'admin_log', 'applications', 'invitations', 'schema_versions', 'suspensions', 'unknown_to_code', 'withdrawals']);
    expect(tables.find(({ name }) => name === 'unknown_to_code')?.rows).toStrictEqual([{ id: 1 }]);
  });

  test('読むのは、1つの batch（1つの取引）。その前に読むのは、表の名前だけ', async () => {
    const sent: string[] = [];
    const seen: SharedDb = {
      prepare: (sql) => {
        sent.push(sql.slice(0, 40));
        return db.prepare(sql);
      },
      batch: (statements) => {
        sent.push(`batch ${statements.length}`);
        return db.batch(statements);
      },
    };
    await readShared(seen);
    expect(sent[0]).toMatch(/^SELECT name FROM sqlite_master/);
    expect(sent.at(-1)).toBe('batch 15');
    expect(sent.filter((what) => what.startsWith('batch'))).toHaveLength(1);
  });

  /** batch の答えを、書き換える。 */
  const answering = (change: (results: { results: Record<string, unknown>[] }[]) => void): SharedDb => ({
    prepare: (sql) => db.prepare(sql),
    batch: async (statements) => {
      const answers = (await db.batch(statements)) as { results: Record<string, unknown>[] }[];
      change(answers);
      return answers;
    },
  });

  test('受け取った行が、数えた数より少なければ、投げる。答えが、1つ足りなくても', async () => {
    await db.prepare(`INSERT INTO invitations VALUES ('1', 1), ('2', 2)`).run();
    await expect(readShared(db)).resolves.toMatchObject({ version: 5 });
    await expect(readShared(answering((answers) => answers.forEach((answer) => answer.results.length === 2 && answer.results.pop())))).rejects.toThrow('fewer rows');
    await expect(readShared(answering((answers) => answers.pop()))).rejects.toThrow('fewer rows');
  });

  test('名前を読んだあとに、表が増えたら、投げる。もう1度読めば、入る', async () => {
    let added = false;
    const growing: SharedDb = {
      prepare: (sql) => db.prepare(sql),
      batch: async (statements) => {
        if (!added) await db.prepare(`CREATE TABLE added (id INTEGER PRIMARY KEY) STRICT`).run();
        added = true;
        return db.batch(statements);
      },
    };
    await expect(readShared(growing)).rejects.toThrow('changed its tables');
    expect((await readShared(growing)).tables.map(({ name }) => name)).toContain('added');
  });

  test('表の版が無い（表が1つも無い・版の表が空）なら、投げる。読めないときも、投げる', async () => {
    await db.prepare(`DELETE FROM schema_versions`).run();
    await expect(readShared(db)).rejects.toThrow('no version');
    await emptyShared(db);
    await expect(readShared(db)).rejects.toThrow('no version');
    await expect(readShared({ prepare: (sql) => db.prepare(sql), batch: () => Promise.reject(new Error('down')) })).rejects.toThrow('down');
  });

  test('名前に、英数字と下線のほかの字がある表があれば、投げる', async () => {
    await db.prepare(`CREATE TABLE "a b" (id INTEGER PRIMARY KEY) STRICT`).run();
    await expect(readShared(db)).rejects.toThrow('unexpected name');
  });
});
