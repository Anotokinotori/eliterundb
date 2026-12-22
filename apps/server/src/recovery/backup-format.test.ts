import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { migrate, MIGRATIONS, type SharedDb } from '../shared/db.ts';
import { missingTables, pack, type PackedCopy, PART_CHARS, readShared, type SharedCopy, unpack } from './backup-format.ts';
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
      '表の版が違う': { ...good, version: 3 },
      '表の名前が違う': { ...good, tables: [{ ...a, name: 'b' }, empty, long] },
      '行の無い表の名前が違う': { ...good, tables: [a, { ...empty, name: 'b' }, long] },
      '目次の表が足りない': { ...good, tables: [a, empty] },
      '目次が空': { ...good, tables: [], bodies: [] },
    };
    for (const [name, packed] of Object.entries(broken)) await expect(unpack(packed), name).rejects.toThrow('backup is broken');
  });

  test('目次の、どの1字を変えても、投げるか、もとと同じ', async () => {
    const small: SharedCopy = { version: 2, tables: COPY.tables.slice(0, 2) };
    const { tables, bodies } = await pack(small);
    const text = JSON.stringify(tables);
    let thrown = 0;
    for (let at = 0; at < text.length; at++) {
      for (const other of ['0', '7', 'b', ' ', '"', ']']) {
        if (other === text[at]) continue;
        try {
          expect(await unpack({ version: 2, tables: JSON.parse(text.slice(0, at) + other + text.slice(at + 1)) as PackedCopy['tables'], bodies }), `${at} ${other}`).toStrictEqual(small);
        } catch (error) {
          if (error instanceof Error && error.name === 'AssertionError') throw error;
          thrown++;
        }
      }
    }
    expect(thrown).toBeGreaterThan(text.length * 5);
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

  test('入れると決めた表が無ければ、名前で分かる（前の版の共有のデータも、読むことはできる）', async () => {
    expect(missingTables(await readShared(db))).toStrictEqual([]);
    // 入れないと決めた表は、無くても、数えない。
    for (const name of ['admin_checks', 'suspensions']) await db.prepare(`DROP TABLE ${name}`).run();
    expect(missingTables(await readShared(db))).toStrictEqual(['suspensions']);
    await emptyShared(db);
    await migrate(db, MIGRATIONS.slice(0, 2));
    const old = await readShared(db);
    expect([old.version, missingTables(old)]).toStrictEqual([2, ['invitations', 'suspensions', 'admin_log', 'withdrawals']]);
  });

  test('データベースが、自分のために持つ表（`sqlite_…`・`_cf_…`）は、読まない。名前の似た、ほかの表は、読む', async () => {
    // 続きの番号の表（sqlite_sequence）は、AUTOINCREMENT の表を作ると、できる。
    for (const statement of [`CREATE TABLE counted (id INTEGER PRIMARY KEY AUTOINCREMENT) STRICT`, `INSERT INTO counted DEFAULT VALUES`, `CREATE TABLE sqliteish (id INTEGER PRIMARY KEY) STRICT`, `CREATE TABLE xcf_a (id INTEGER PRIMARY KEY) STRICT`]) await db.prepare(statement).run();
    expect(await db.prepare(`SELECT name FROM sqlite_master WHERE name = 'sqlite_sequence'`).first()).toStrictEqual({ name: 'sqlite_sequence' });
    // `_cf_` で始まる表は、手元では作れない。表の一覧を読む文に、あることにして足す（読もうとすれば、無い表なので、落ちる）。
    let listed = 0;
    const holding: SharedDb = {
      prepare: (sql) => {
        if (!sql.includes('FROM sqlite_master')) return db.prepare(sql);
        listed++;
        return db.prepare(sql.replace('FROM sqlite_master', `FROM (SELECT type, name FROM sqlite_master UNION ALL SELECT 'table', '_cf_KV')`));
      },
      batch: (statements) => db.batch(statements),
    };
    const names = (await readShared(holding)).tables.map(({ name }) => name);
    expect(listed).toBe(2);
    expect(names).toStrictEqual(['accounts', 'admin_log', 'applications', 'counted', 'invitations', 'schema_versions', 'sqliteish', 'suspensions', 'withdrawals', 'xcf_a']);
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
