import { env } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { migrate, MIGRATIONS, SHARED_COLUMNS, type SharedDb } from '../shared/db.ts';
import { misfitOf, pack, type PackedCopy, PART_CHARS, readShared, type SharedCopy, unpack } from './backup-format.ts';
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

/**
 * 決まった1つの写しの、入れ物に入っている形。どれも、ここに、じかに書いた値（`pack` の答えを、写したものでない。SHA-256 は、別の道具
 * 〔Python の hashlib〕で、`5 名前`・改行・中身、の UTF-8 から計算した）。
 */
const FIXED: PackedCopy = {
  version: 5,
  tables: [
    { name: 'accounts', rows: 2, parts: 1, sha256: '414285977deb0fefa82747a8551eee7b47495e00a2fc8505adcc3f27846e9311' },
    { name: 'applications', rows: 1, parts: 1, sha256: 'eab707c9fed4eadccd8dfd4c2fdd0b51a3da78d861d47cac17351493a16dd13a' },
    { name: 'invitations', rows: 0, parts: 1, sha256: 'f57e8e29323b2a25d8db597f5366519b42db02263a3adcf526dd5795fccaa845' },
  ],
  bodies: [
    '[{"id":"a1","discord_id":"700000000000000001","created_at":1800000000000,"admitted_at":null},{"id":"a2","discord_id":"700000000000000002","created_at":9007199254740991,"admitted_at":1}]',
    String.raw`[{"account_id":"a1","discord_name":"名前🚀\"\n\u0000","applied_at":-1}]`,
    '[]',
  ],
};
const FIXED_COPY: SharedCopy = {
  version: 5,
  tables: [
    {
      name: 'accounts',
      rows: [
        { id: 'a1', discord_id: '700000000000000001', created_at: 1_800_000_000_000, admitted_at: null },
        { id: 'a2', discord_id: '700000000000000002', created_at: Number.MAX_SAFE_INTEGER, admitted_at: 1 },
      ],
    },
    { name: 'applications', rows: [{ account_id: 'a1', discord_name: '名前🚀"\n\u0000', applied_at: -1 }] },
    { name: 'invitations', rows: [] },
  ],
};

test('写しの形は、決まった1つの写しと、字まで同じ（形・SHA-256 の計算を変えたら、ここで落ちる。載せたあとに変えるなら、前の形の写しも、読めるようにする。DK-0084）', async () => {
  expect(await pack(FIXED_COPY)).toStrictEqual(FIXED);
  expect(await unpack(FIXED)).toStrictEqual(FIXED_COPY);
});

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

/** 版 9 で足した表（`SHARED_COLUMNS` の順）。 */
const RECORDS = ['runners', 'records', 'record_runners', 'record_requests', 'public_route_ids', 'public_routes', 'public_route_versions'];
/** そのあとの版で足した表。 */
const LATER = ['daily_limit', 'site_stops', 'src_state'];

describe('形が、その版の形と違う（misfitOf。DK-0091）', () => {
  const row = (name: string) => Object.fromEntries(Object.keys(SHARED_COLUMNS[name] ?? {}).map((column) => [column, 1]));
  const whole: SharedCopy = { version: MIGRATIONS.length, tables: Object.keys(SHARED_COLUMNS).map((name) => ({ name, rows: [row(name), row(name)] })) };
  const swap = (name: string, change: (rows: Record<string, unknown>[]) => Record<string, unknown>[]): SharedCopy => ({ ...whole, tables: whole.tables.map((table) => (table.name === name ? { name, rows: change([...table.rows]) } : table)) });

  test('表が無い・まだ無いはずの表がある・列が足りない・余る・名前が違う。1行だけ違っても。どの表でも', () => {
    expect(misfitOf(whole)).toStrictEqual([]);
    for (const name of Object.keys(SHARED_COLUMNS)) {
      const [first = ''] = Object.keys(row(name));
      expect(misfitOf({ ...whole, tables: whole.tables.filter((table) => table.name !== name) }), name).toStrictEqual([name]);
      const without = ({ [first]: _gone, ...rest }: Record<string, unknown>) => rest;
      expect(misfitOf(swap(name, ([one = {}, two = {}]) => [one, without(two)])), name).toStrictEqual([name]);
      expect(misfitOf(swap(name, ([one = {}, two = {}]) => [one, { ...two, note: 1 }])), name).toStrictEqual([name]);
      expect(misfitOf(swap(name, ([one = {}, two = {}]) => [one, { ...without(two), note: 1 }])), name).toStrictEqual([name]);
      // 行が無ければ、列は、見ない（失うものが無い）。
      expect(misfitOf(swap(name, () => [])), name).toStrictEqual([]);
    }
    expect(misfitOf({ ...whole, version: 7 })).toStrictEqual(['accounts', 'enemy_kind_sets', ...RECORDS, ...LATER]);
    expect(misfitOf({ ...whole, version: 6 })).toStrictEqual(['accounts', 'admin_log', 'catalog_entries', 'enemy_kind_sets', ...RECORDS, ...LATER]);
    expect(misfitOf({ ...whole, version: 4 })).toStrictEqual(['accounts', 'admin_log', 'withdrawals', 'catalog_entries', 'enemy_kind_sets', ...RECORDS, ...LATER]);
  });

  test('このコードの知らない、新しい版の写しは、余る列だけを、数えない', () => {
    const newer = MIGRATIONS.length + 1;
    expect(misfitOf({ ...swap('accounts', ([one = {}]) => [{ ...one, note: 1 }]), version: newer })).toStrictEqual([]);
    expect(misfitOf({ ...swap('accounts', ([one = {}]) => [{ id: one['id'], note: 1 }]), version: newer })).toStrictEqual(['accounts']);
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
    expect(version).toBe(MIGRATIONS.length);
    expect(tables.map(({ name }) => name)).toStrictEqual(['accounts', 'admin_log', 'applications', 'catalog_entries', 'daily_limit', 'enemy_kind_sets', 'invitations', 'public_route_ids', 'public_route_versions', 'public_routes', 'record_requests', 'record_runners', 'records', 'runners', 'schema_versions', 'site_stops', 'src_state', 'suspensions', 'unknown_to_code', 'withdrawals']);
    expect(tables.find(({ name }) => name === 'unknown_to_code')?.rows).toStrictEqual([{ id: 1 }]);
  });

  test('形が、その版の形と同じかが、表の名前で分かる（misfitOf）。どの版の共有のデータも、そのままなら、合う。入れると決めた表が無ければ、分かる', async () => {
    for (let version = 1; version <= MIGRATIONS.length; version++) {
      await emptyShared(db);
      await migrate(db, MIGRATIONS.slice(0, version));
      expect(misfitOf(await readShared(db)), `版 ${version}`).toStrictEqual([]);
    }
    // 入れないと決めた表・一覧に無い表は、無くても・あっても、数えない。
    await db.prepare(`CREATE TABLE unknown_to_code (id INTEGER PRIMARY KEY) STRICT`).run();
    for (const name of ['admin_checks', 'suspensions']) await db.prepare(`DROP TABLE ${name}`).run();
    expect(misfitOf(await readShared(db))).toStrictEqual(['suspensions']);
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
    expect(names).toStrictEqual(['accounts', 'admin_log', 'applications', 'catalog_entries', 'counted', 'daily_limit', 'enemy_kind_sets', 'invitations', 'public_route_ids', 'public_route_versions', 'public_routes', 'record_requests', 'record_runners', 'records', 'runners', 'schema_versions', 'site_stops', 'sqliteish', 'src_state', 'suspensions', 'withdrawals', 'xcf_a']);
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
    expect(sent.at(-1)).toBe('batch 39');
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
    await expect(readShared(db)).resolves.toMatchObject({ version: MIGRATIONS.length });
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
