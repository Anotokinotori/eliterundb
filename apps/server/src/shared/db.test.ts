import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, test } from 'vitest';
import { migrate, MIGRATIONS, shared, SHARED_COLUMNS, SHARED_TABLES, sharedData, type Migration, type SharedDb, type SharedStatement } from './db.ts';

// 試験の実行環境の D1（wrangler.jsonc の縛り DB。手元の入れ物）を、そのまま使う。
const db: SharedDb = env.DB;

const tables = async () =>
  (await db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name`).all<{ name: string }>()).results.map((row) => row.name);
const versions = async () => (await db.prepare(`SELECT version FROM schema_versions ORDER BY version`).all<{ version: number }>()).results.map((row) => row.version);

/**
 * 表を、全部消す。指す表（外部キーを持つ表）に行があると、指された表は、先には消せない。消せるものから消して、無くなるまで回す。
 */
async function dropAll(): Promise<void> {
  for (let left = await tables(); left.length > 0; left = await tables()) {
    let dropped = 0;
    for (const name of left) {
      try {
        await db.prepare(`DROP TABLE "${name}"`).run();
        dropped++;
      } catch {
        // 次の回りで、もう一度。
      }
    }
    if (dropped === 0) throw new Error(`cannot drop: ${left.join(', ')}`);
  }
}

/**
 * D1 に、何百回も送る試験の、時間切れ（ミリ秒）。手元では 1 秒かからないが、CI では、0.7〜4.9 秒とばらつき、既定の 5 秒で、
 * 1回、時間切れになった（DK-0068）。確かめる中身は、時間によらないので、ばらつきの、いちばん遅い値の、6 倍ほどを取る。
 */
const D1_HEAVY_MS = 30_000;

beforeEach(async () => {
  await dropAll();
});

const V1: Migration = [`CREATE TABLE a (id INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT`];
const V2: Migration = [`CREATE TABLE b (id INTEGER PRIMARY KEY) STRICT`, `CREATE INDEX a_body ON a (body)`];
const V3: Migration = [`ALTER TABLE a ADD COLUMN note TEXT`];

/** D1 に送ったものを、書き留める（どの文を、どの呼び方で送ったか）。 */
function spy(target: SharedDb = db) {
  const sent: string[] = [];
  const wrap = (sql: string, inner: SharedStatement): SharedStatement & { readonly inner: SharedStatement; readonly sql: string } => ({
    inner,
    sql,
    bind: (...values) => wrap(sql, inner.bind(...values)),
    first: async <T>() => {
      sent.push(`first ${sql}`);
      return inner.first<T>();
    },
    all: async <T>() => {
      sent.push(`all ${sql}`);
      return inner.all<T>();
    },
    run: async () => {
      sent.push(`run ${sql}`);
      return inner.run();
    },
  });
  const spied: SharedDb = {
    prepare: (sql) => wrap(sql, target.prepare(sql)),
    batch: async (statements) => {
      const wrapped = statements as ReturnType<typeof wrap>[];
      sent.push(`batch ${wrapped.map((s) => s.sql).join(' | ')}`);
      return target.batch(wrapped.map((s) => s.inner));
    },
  };
  return { db: spied, sent };
}

const READ = 'first SELECT MAX(version) AS version FROM schema_versions';
const CREATE = 'run CREATE TABLE IF NOT EXISTS schema_versions (version INTEGER PRIMARY KEY) STRICT';
const WRITE = 'INSERT INTO schema_versions (version) VALUES (?)';

describe('表の直しを当てる（migrate）', () => {
  test('はじめて：版の表を作る。直しが無ければ、版は 0', async () => {
    const seen = spy();
    expect(await migrate(seen.db, [])).toBe(0);
    expect(await tables()).toStrictEqual(['schema_versions']);
    expect(await versions()).toStrictEqual([]);
    // 読めなかったので、作って、読み直した。
    expect(seen.sent).toStrictEqual([READ, CREATE, READ]);
  });

  test('2回めからは、版を読むだけ（書かない・作らない）', async () => {
    await migrate(db, [V1]);
    for (const list of [[V1], []]) {
      const seen = spy();
      expect(await migrate(seen.db, list)).toBe(1);
      expect(seen.sent).toStrictEqual([READ]);
    }
  });

  test('足りない直しを、順に当てる。1つの直しは、1つの batch で、先頭に、版を書く', async () => {
    const seen = spy();
    expect(await migrate(seen.db, [V1, V2, V3])).toBe(3);
    expect(await tables()).toStrictEqual(['a', 'b', 'schema_versions']);
    expect(await versions()).toStrictEqual([1, 2, 3]);
    expect(seen.sent).toStrictEqual([READ, CREATE, READ, `batch ${[WRITE, ...V1].join(' | ')}`, `batch ${[WRITE, ...V2].join(' | ')}`, `batch ${[WRITE, ...V3].join(' | ')}`]);
    // 当てた形になっている（足した列に、書ける）。
    await db.prepare(`INSERT INTO a (id, body, note) VALUES (1, 'x', 'n')`).run();
    expect(await db.prepare(`SELECT body, note FROM a WHERE id = 1`).first()).toStrictEqual({ body: 'x', note: 'n' });
  });

  test('途中から：済んだ直しは、当て直さない。入っている中身は、残る', async () => {
    expect(await migrate(db, [V1])).toBe(1);
    await db.prepare(`INSERT INTO a (id, body) VALUES (7, 'kept')`).run();
    const seen = spy();
    // V1 は、当て直すと落ちる文（CREATE TABLE a）。落ちないので、当て直していない。
    expect(await migrate(seen.db, [V1, V2, V3])).toBe(3);
    expect(seen.sent).toStrictEqual([READ, `batch ${[WRITE, ...V2].join(' | ')}`, `batch ${[WRITE, ...V3].join(' | ')}`]);
    expect(await db.prepare(`SELECT id, body, note FROM a`).all()).toMatchObject({ results: [{ id: 7, body: 'kept', note: null }] });
  });

  test('文の無い直しも、版だけ進む', async () => {
    expect(await migrate(db, [[], V1])).toBe(2);
    expect(await versions()).toStrictEqual([1, 2]);
    expect(await tables()).toStrictEqual(['a', 'schema_versions']);
  });

  test('当てられない直しは、投げる。その直しは、丸ごと戻る（版も、先に通った文も）。前の直しは、残る', async () => {
    const broken: Migration = [`CREATE TABLE c (id INTEGER PRIMARY KEY) STRICT`, `CREATE TABLE a (id INTEGER PRIMARY KEY) STRICT`];
    await expect(migrate(db, [V1, broken, V3])).rejects.toThrow(/already exists/);
    expect(await versions()).toStrictEqual([1]);
    expect(await tables()).toStrictEqual(['a', 'schema_versions']);
    // 文の書き間違いも、同じ。
    await expect(migrate(db, [V1, [`CREATE TABLE c (id INTEGER PRIMARY KEY) STRICT`, `CREATE TABEL d (id)`]])).rejects.toThrow(/syntax error/);
    expect(await versions()).toStrictEqual([1]);
    expect(await tables()).toStrictEqual(['a', 'schema_versions']);
    // 当てられる直しなら、続きから進む。
    expect(await migrate(db, [V1, V2])).toBe(2);
  });

  test('表のほうが新しい（前の版のコードに戻した）ときは、そのまま。投げない・書かない', async () => {
    await migrate(db, [V1, V2, V3]);
    const seen = spy();
    expect(await migrate(seen.db, [V1])).toBe(3);
    expect(await migrate(seen.db, [])).toBe(3);
    expect(seen.sent).toStrictEqual([READ, READ]);
    expect(await versions()).toStrictEqual([1, 2, 3]);
  });

  test('同時に2つ走らせても、直しは、1回ずつ当たる。どちらも、当て終えた版を返す', async () => {
    expect(await Promise.all([migrate(db, [V1, V2, V3]), migrate(db, [V1, V2, V3])])).toStrictEqual([3, 3]);
    expect(await versions()).toStrictEqual([1, 2, 3]);
    expect(await tables()).toStrictEqual(['a', 'b', 'schema_versions']);
  });

  /** batch の n 回めの前に、ほかの実行環境が、`ahead` までを、先に当てたことにする。 */
  function overtaken(ahead: readonly Migration[], at = 1) {
    let batches = 0;
    const racing: SharedDb = {
      prepare: (sql) => db.prepare(sql),
      batch: async (statements) => {
        if (++batches === at) await migrate(db, ahead);
        return db.batch(statements);
      },
    };
    return racing;
  }

  test('ほかの実行環境に、先を越されたら（版の番号が重なって落ちる）、読み直して、続きから進む', async () => {
    // 同じ直しを、先に当てられた。
    expect(await migrate(overtaken([V1]), [V1, V2, V3])).toBe(3);
    expect(await versions()).toStrictEqual([1, 2, 3]);
    expect(await tables()).toStrictEqual(['a', 'b', 'schema_versions']);
  });

  test('先を越した相手が、もっと先まで当てていたら、そこから続ける（当て直さない）', async () => {
    expect(await migrate(overtaken([V1, V2]), [V1, V2, V3])).toBe(3);
    expect(await versions()).toStrictEqual([1, 2, 3]);
    // 相手が、こちらの知らない先まで当てていても、そのまま。
    await dropAll();
    expect(await migrate(overtaken([V1, V2, V3]), [V1])).toBe(3);
    expect(await versions()).toStrictEqual([1, 2, 3]);
  });

  test('batch が落ちて、版も進んでいなければ、落ちたときの値を、そのまま投げる', async () => {
    const thrown = new Error('batch failed');
    const failing: SharedDb = {
      prepare: (sql) => db.prepare(sql),
      batch: async () => {
        throw thrown;
      },
    };
    await expect(migrate(failing, [V1])).rejects.toBe(thrown);
    expect(await versions()).toStrictEqual([]);
  });

  test('版が読めないのが、表が無いためでなくても、作る文は害が無い。読み直しも落ちれば、投げる', async () => {
    await migrate(db, [V1]);
    // 1回めの読みだけが落ちる（一時の不調）。作る文は、何も変えず、読み直して進む。
    let reads = 0;
    const flaky: SharedDb = {
      prepare: (sql) => {
        const inner = db.prepare(sql);
        return sql.startsWith('SELECT MAX') ? { ...inner, bind: () => inner, all: () => inner.all(), run: () => inner.run(), first: async <T>() => (++reads === 1 ? Promise.reject(new Error('flaky')) : inner.first<T>()) } : inner;
      },
      batch: (statements) => db.batch(statements),
    };
    expect(await migrate(flaky, [V1, V2])).toBe(2);
    expect(await db.prepare(`SELECT COUNT(*) AS n FROM a`).first()).toStrictEqual({ n: 0 });
    // ずっと読めなければ、投げる（版が分からないまま、進めない）。
    const down: SharedDb = {
      prepare: () => {
        throw new Error('down');
      },
      batch: (statements) => db.batch(statements),
    };
    await expect(migrate(down, [V1, V2, V3])).rejects.toThrow('down');
    expect(await versions()).toStrictEqual([1, 2]);
  });
});

describe('共有のデータの入口（sharedData）', () => {
  test('open：最初の1回だけ、表を確かめて、直しを当てる。2回めからは、D1 に、何も送らない', async () => {
    const seen = spy();
    const data = sharedData([V1, V2]);
    expect(await data.open({ DB: seen.db })).toBe(seen.db);
    expect(await versions()).toStrictEqual([1, 2]);
    const before = seen.sent.length;
    expect(before).toBeGreaterThan(0);
    expect(await data.open({ DB: seen.db })).toBe(seen.db);
    expect(await data.open({ DB: seen.db })).toBe(seen.db);
    expect(seen.sent.length).toBe(before);
  });

  test('open：当てられなければ、投げる。「済んだ」にしない（次の要求が、もう一度、試す）', async () => {
    let broken = true;
    const flaky: SharedDb = {
      prepare: (sql) => db.prepare(sql),
      batch: async (statements) => {
        if (broken) throw new Error('not now');
        return db.batch(statements);
      },
    };
    const data = sharedData([V1]);
    await expect(data.open({ DB: flaky })).rejects.toThrow('not now');
    await expect(data.open({ DB: flaky })).rejects.toThrow('not now');
    expect(await versions()).toStrictEqual([]);
    broken = false;
    expect(await data.open({ DB: flaky })).toBe(flaky);
    expect(await versions()).toStrictEqual([1]);
  });

  test('open・check：縛りが無ければ、投げる（確かめられないときは、通さない）', async () => {
    const data = sharedData([V1]);
    for (const none of [undefined, {}]) {
      await expect(data.open(none)).rejects.toThrow('shared data is not bound');
      await expect(data.check(none)).rejects.toThrow('shared data is not bound');
    }
    // 縛りが無かったことで、「済んだ」になっていない。
    const seen = spy();
    await data.open({ DB: seen.db });
    expect(seen.sent.length).toBeGreaterThan(0);
  });

  test('open：同じ実行環境で、2つの要求が、同時に来ても、直しは、1回ずつ当たる', async () => {
    const data = sharedData([V1, V2, V3]);
    expect(await Promise.all([data.open({ DB: db }), data.open({ DB: db }), data.open({ DB: db })])).toStrictEqual([db, db, db]);
    expect(await versions()).toStrictEqual([1, 2, 3]);
  });

  test('check：いつも、版を読みに行く。足りなければ、当てる（表を、前の時点に戻したあとも）。返すのは、表の版', async () => {
    const seen = spy();
    const data = sharedData([V1, V2]);
    expect(await data.check({ DB: seen.db })).toBe(2);
    seen.sent.length = 0;
    expect(await data.check({ DB: seen.db })).toBe(2);
    expect(seen.sent).toStrictEqual([READ]);
    // 表が、前の時点に戻った（版 1 まで）。open は、「済んだ」ままなので、気づかない。check は、当て直す。
    await db.prepare(`DROP TABLE b`).run();
    await db.prepare(`DROP INDEX a_body`).run();
    await db.prepare(`DELETE FROM schema_versions WHERE version = 2`).run();
    seen.sent.length = 0;
    await data.open({ DB: seen.db });
    expect(seen.sent).toStrictEqual([]);
    expect(await tables()).toStrictEqual(['a', 'schema_versions']);
    expect(await data.check({ DB: seen.db })).toBe(2);
    expect(await tables()).toStrictEqual(['a', 'b', 'schema_versions']);
    // 表のほうが新しければ、その版を返す。
    expect(await sharedData([V1]).check({ DB: db })).toBe(2);
  });

  test('check のあとは、open も、「済んだ」として、D1 に送らない', async () => {
    const seen = spy();
    const data = sharedData([V1]);
    await data.check({ DB: seen.db });
    seen.sent.length = 0;
    await data.open({ DB: seen.db });
    expect(seen.sent).toStrictEqual([]);
  });

  test('この Worker の入口（shared）は、決めた一覧（MIGRATIONS）を当てる', async () => {
    expect(await shared.check({ DB: db })).toBe(MIGRATIONS.length);
    expect(await versions()).toStrictEqual(MIGRATIONS.map((_, i) => i + 1));
    expect(await shared.open({ DB: db })).toBe(db);
  });
});

describe('表の直しの一覧（MIGRATIONS）の決まり', () => {
  /**
   * 足す列の、型ごとの、書いてよい `DEFAULT` の値の形（`NULL` のほかに）。`STRICT` の表は、型と合わない値を、断る
   * （行のある表では、直しそのものが落ち、空の表では、当たったあと、前の版のコードの書き込みが落ちる）。
   * 整数の部分は、15 桁まで（64 ビットの整数に入らない数は、小数として読まれて、整数の列と合わなくなる。19 桁から、ありうる）。
   * `BLOB` は、値の `DEFAULT` を書かない。
   */
  const WHOLE = String.raw`-?\d{1,15}`;
  const NUMBER = String.raw`${WHOLE}(?:\.\d+)?`;
  const STRING = `'[^']*'`;
  const DEFAULTS: Readonly<Record<string, string | null>> = { INTEGER: WHOLE, REAL: NUMBER, TEXT: STRING, ANY: `${NUMBER}|${STRING}`, BLOB: null };
  const COLUMN = new RegExp(
    `^ALTER TABLE \\w+ ADD COLUMN \\w+ (?:${Object.entries(DEFAULTS)
      .map(([type, value]) => (value === null ? `${type}(?: DEFAULT NULL)?` : `${type}(?:(?: NOT NULL)? DEFAULT (?:${value})| DEFAULT NULL)?`))
      .join('|')})$`,
  );
  /** 前からある表を指す外部キーの付いた、足す列。値の無い行ができるので、`NOT NULL` と `DEFAULT` は、書かない。 */
  const KEY_COLUMN = new RegExp(`^ALTER TABLE \\w+ ADD COLUMN \\w+ (?:${Object.keys(DEFAULTS).join('|')}) REFERENCES \\w+ \\(\\w+\\) ON DELETE CASCADE$`);

  /**
   * 直し1つ分が、足すだけの形か（前の版のコードが、直したあとの表で、読み書きできる。入っている中身によって、落ちない）。
   * - 表を作る（`STRICT`）。同じ直しで作った表と、自分を指す外部キーは、書ける。
   *   前からある表を指す外部キーは、`REFERENCES 表 (列) ON DELETE CASCADE` の形だけ（列の決まりの、最後に書く）。
   *   ほかの形（消したときの動きを、書かない・`RESTRICT`・`SET NULL` など）は、前の版のコードが、指された行を、消せなくなりうる。
   *   指す先が、その表の主キーであることは、文の形からは見えないので、下の試験が、D1 に当てて見る。
   * - 索引を作る（1つの列に値のある行だけの索引も）。重なりを許さない索引（`UNIQUE`）は、同じ直しで作った表にだけ（前からある表に付けると、前の版のコードの
   *   書き込みが、断られうる。入っている中身によっては、直しそのものが、落ちる）。
   * - 列を足す。型と、その型に合う、決まった値の `DEFAULT` だけ（下の `DEFAULTS`）。`NOT NULL` は、空でない `DEFAULT` と
   *   一緒のときだけ（前の版のコードの書き込みには、その値が入る）。`CHECK`・`UNIQUE` を付けない。
   *   外部キーは、`REFERENCES 表 (列) ON DELETE CASCADE` の形だけ（`NOT NULL`・`DEFAULT` とは、一緒に書かない）。
   * - `IF NOT EXISTS` を付けない。1つの文字列に、文は1つ。名前を、引用符で囲まない。版の表に、触らない。
   */
  const additive = (migration: Migration): boolean => {
    const created = new Set<string>();
    for (const statement of migration) {
      if (/[;"`[\]]/.test(statement) || /schema_versions/i.test(statement)) return false;
      const table = /^CREATE TABLE (?!IF )(\w+) \((.+)\) STRICT$/s.exec(statement);
      if (table !== null) {
        const [, name = '', body = ''] = table;
        for (const found of body.matchAll(/\breferences\b\s*(\w*)/gi)) {
          const target = found[1] ?? '';
          if (target === name || created.has(target)) continue;
          if (!/^REFERENCES \w+ \(\w+\) ON DELETE CASCADE(?=\s*(?:,|$))/.test(body.slice(found.index))) return false;
        }
        created.add(name);
        continue;
      }
      const index = /^CREATE (UNIQUE )?INDEX (?!IF )\w+ ON (\w+) \([\w, ]+\)(?: WHERE \w+ IS NOT NULL)?$/.exec(statement);
      if (index !== null) {
        if (index[1] !== undefined && !created.has(index[2] ?? '')) return false;
        continue;
      }
      if (COLUMN.test(statement) || KEY_COLUMN.test(statement)) continue;
      return false;
    }
    return true;
  };

  /** 型と合わない `DEFAULT` の付いた、足す列（`ADD COLUMN 名前` のあと）。 */
  const MISMATCHED: readonly string[] = [
    `INTEGER DEFAULT 'x'`,
    `INTEGER NOT NULL DEFAULT 'x'`,
    `INTEGER DEFAULT 1.5`,
    `INTEGER DEFAULT 9223372036854775808`,
    `REAL DEFAULT 'x'`,
    `BLOB DEFAULT 'x'`,
    `BLOB DEFAULT 0`,
    `BLOB NOT NULL DEFAULT ''`,
  ];
  /** `NOT NULL` なのに、空でない `DEFAULT` の無い、足す列（D1 での落ち方は、型と合わない `DEFAULT` と、同じ）。 */
  const UNFILLED: readonly string[] = [`TEXT NOT NULL`, `BLOB NOT NULL`, `INTEGER NOT NULL DEFAULT NULL`];
  /** 前からある表 `a` を指す外部キーのうち、前の版のコードが、指された行を、消せなくなる形（列の型のあと）。 */
  const UNSAFE_KEYS: readonly string[] = [
    `REFERENCES a (id)`,
    `REFERENCES a (id) ON DELETE NO ACTION`,
    `REFERENCES a (id) ON DELETE RESTRICT`,
    `NOT NULL REFERENCES a (id) ON DELETE SET NULL`,
    `NOT NULL REFERENCES a (id) ON DELETE SET DEFAULT`,
    `REFERENCES a (id) ON UPDATE CASCADE`,
  ];

  test('見方が、足すだけの直しを通す', () => {
    const fine: readonly Migration[] = [
      V1,
      V2,
      V3,
      [],
      [`CREATE TABLE t (\n  id INTEGER PRIMARY KEY,\n  body TEXT NOT NULL CHECK (length(body) < 100),\n  UNIQUE (body)\n) STRICT`],
      // 重なりを許さない索引と、外部キーは、同じ直しで作った表になら、書ける（自分を指すものも）。
      [`CREATE TABLE p (id INTEGER PRIMARY KEY, name TEXT NOT NULL) STRICT`, `CREATE UNIQUE INDEX p_name ON p (name)`, `CREATE TABLE c (id INTEGER PRIMARY KEY, p_id INTEGER NOT NULL REFERENCES p (id), up INTEGER REFERENCES c (id)) STRICT`],
      [`CREATE INDEX a_two ON a (body, id)`, `CREATE INDEX a_some ON a (body) WHERE body IS NOT NULL`],
      // 前からある表を指す外部キーは、消したときに、一緒に消える形だけ。
      [`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER NOT NULL REFERENCES a (id) ON DELETE CASCADE) STRICT`],
      [`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a (id) ON DELETE CASCADE, note TEXT) STRICT`, `CREATE INDEX c_a ON c (a_id)`],
      [`CREATE TABLE c (\n  id INTEGER PRIMARY KEY,\n  a_id INTEGER NOT NULL REFERENCES a (id) ON DELETE CASCADE,\n  b_id INTEGER NOT NULL REFERENCES b (id) ON DELETE CASCADE\n) STRICT`],
      [`CREATE TABLE p (id INTEGER PRIMARY KEY) STRICT`, `CREATE TABLE c (id INTEGER PRIMARY KEY, p_id INTEGER REFERENCES p (id), a_id INTEGER REFERENCES a (id) ON DELETE CASCADE) STRICT`],
      [`ALTER TABLE a ADD COLUMN n INTEGER DEFAULT 0`, `ALTER TABLE a ADD COLUMN s TEXT DEFAULT ''`, `ALTER TABLE a ADD COLUMN r REAL DEFAULT -1.5`, `ALTER TABLE a ADD COLUMN z BLOB DEFAULT NULL`],
      [`ALTER TABLE a ADD COLUMN b_id INTEGER REFERENCES b (id) ON DELETE CASCADE`, `ALTER TABLE a ADD COLUMN up INTEGER REFERENCES a (id) ON DELETE CASCADE`],
      [`ALTER TABLE a ADD COLUMN f INTEGER NOT NULL DEFAULT 0`, `ALTER TABLE a ADD COLUMN t TEXT NOT NULL DEFAULT ''`],
    ];
    for (const migration of fine) expect(additive(migration), migration.join(' | ')).toBe(true);
  });

  test('見方が、消す・変える・縛りを足す・2つ並べた文・版の表に触る直しを、通さない', () => {
    const NEW = `CREATE TABLE n (id INTEGER PRIMARY KEY) STRICT`;
    const bad: readonly Migration[] = [
      [`DROP TABLE a`],
      [`DROP INDEX a_body`],
      [`ALTER TABLE a DROP COLUMN body`],
      [`ALTER TABLE a RENAME TO z`],
      [`ALTER TABLE a RENAME COLUMN body TO text`],
      [`DELETE FROM a`],
      [`UPDATE a SET body = ''`],
      [`INSERT INTO a (id, body) VALUES (1, 'x')`],
      [`CREATE TABLE a (id INTEGER PRIMARY KEY)`],
      [`CREATE TABLE IF NOT EXISTS a (id INTEGER PRIMARY KEY) STRICT`],
      [`CREATE INDEX IF NOT EXISTS a_body ON a (body)`],
      [`CREATE TABLE a (id INTEGER PRIMARY KEY) STRICT; DROP TABLE b`],
      [`CREATE TABLE a (id INTEGER PRIMARY KEY) STRICT;`],
      [`CREATE TABLE schema_versions (version INTEGER PRIMARY KEY) STRICT`],
      [`CREATE INDEX v ON schema_versions (version)`],
      [`create table a (id INTEGER PRIMARY KEY) STRICT`],
      [` CREATE TABLE a (id INTEGER PRIMARY KEY) STRICT`],
      [`PRAGMA foreign_keys = OFF`],
      [``],
      // 前からある表に、重なりを許さない索引（前の版のコードの書き込みが、断られうる）。あとで作る表でも、順が逆なら、通さない。
      [`CREATE UNIQUE INDEX a_once ON a (body)`],
      [`CREATE UNIQUE INDEX n_once ON n (id)`, NEW],
      // 条件つきの索引・式の索引は、書かない（要るときは、理由と一緒に、例外に足す）。
      [`CREATE INDEX a_some ON a (body) WHERE body <> ''`],
      [`CREATE INDEX a_low ON a (lower(body))`],
      // 足す列に、縛り。
      [`ALTER TABLE a ADD COLUMN must TEXT NOT NULL`],
      [`ALTER TABLE a ADD COLUMN must TEXT NOT NULL DEFAULT NULL`],
      [`ALTER TABLE a ADD COLUMN must TEXT DEFAULT '' NOT NULL`],
      [`ALTER TABLE a ADD COLUMN m TEXT CHECK (m <> '')`],
      [`ALTER TABLE a ADD COLUMN b_id INTEGER REFERENCES b (id)`],
      [`ALTER TABLE a ADD COLUMN b_id INTEGER REFERENCES b (id) ON DELETE SET NULL`],
      [`ALTER TABLE a ADD COLUMN b_id INTEGER REFERENCES b (id) ON DELETE CASCADE ON UPDATE CASCADE`],
      [`ALTER TABLE a ADD COLUMN b_id INTEGER REFERENCES b (id) ON DELETE CASCADE NOT NULL`],
      [`ALTER TABLE a ADD COLUMN b_id INTEGER NOT NULL REFERENCES b (id) ON DELETE CASCADE`],
      [`ALTER TABLE a ADD COLUMN b_id INTEGER DEFAULT 1 REFERENCES b (id) ON DELETE CASCADE`],
      [`ALTER TABLE a ADD COLUMN u TEXT UNIQUE`],
      [`ALTER TABLE a ADD COLUMN t TEXT DEFAULT (datetime('now'))`],
      [`ALTER TABLE a ADD COLUMN t`],
      // 型と合わない `DEFAULT`（D1 に当てた結果は、下の試験）。文字の列に、数（害は無いが、形を、型ごとに1つにする）。バイトの列に、値（書かない、と決めた）。
      ...MISMATCHED.map((tail): Migration => [`ALTER TABLE a ADD COLUMN m ${tail}`]),
      [`ALTER TABLE a ADD COLUMN m TEXT DEFAULT 1`],
      [`ALTER TABLE a ADD COLUMN m BLOB DEFAULT x'00'`],
      // 前からある表を指す外部キーで、決めた形（`REFERENCES 表 (列) ON DELETE CASCADE`）でないもの（前の版のコードが、指された行を、
      // 消せなくなりうる。D1 に当てた結果は、下の試験）。書き方を変えても、通さない。
      [`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a (id)) STRICT`],
      [`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER references a (id)) STRICT`],
      [`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER, FOREIGN KEY (a_id) REFERENCES a (id)) STRICT`],
      [`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES "a" (id)) STRICT`],
      [`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES\n a (id)) STRICT`],
      [`CREATE TABLE c (id INTEGER PRIMARY KEY, n_id INTEGER REFERENCES n (id)) STRICT`, NEW],
      ...UNSAFE_KEYS.map((tail): Migration => [`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER ${tail}) STRICT`]),
      [`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a (id) ON DELETE SET NULL) STRICT`],
      [`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a (id) ON DELETE CASCADE ON UPDATE CASCADE) STRICT`],
      [`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a (id) ON UPDATE CASCADE ON DELETE CASCADE) STRICT`],
      [`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a (id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED) STRICT`],
      [`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a (id) ON DELETE CASCADE NOT NULL) STRICT`],
      [`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a ON DELETE CASCADE) STRICT`],
      [`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a (id, body) ON DELETE CASCADE) STRICT`],
      [`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a (id) on delete cascade) STRICT`],
      [`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a (id)  ON DELETE CASCADE) STRICT`],
      [`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a (id) ON DELETE CASCADE, b_id INTEGER REFERENCES b (id)) STRICT`],
      [`CREATE TABLE c (id INTEGER PRIMARY KEY, b_id INTEGER REFERENCES b (id), a_id INTEGER REFERENCES a (id) ON DELETE CASCADE) STRICT`],
      // 通る文と並べても、1つでも合わなければ、通さない。
      [NEW, `DROP TABLE a`],
    ];
    for (const migration of bad) expect(additive(migration), migration.join(' | ')).toBe(false);
  });

  /**
   * 列を足す文を、D1 に当てて見る。行のある表か、空の表に当て、そのあと、前の版のコードの書き込み（足した列を書かない）を試す。
   * どこで落ちたか（`alter`：直しそのもの。`insert`：当たったあとの書き込み）か、どちらも通った（`ok`）かを返す。
   */
  const tryOn = async (statement: string, filled: boolean): Promise<'ok' | 'alter' | 'insert'> => {
    await dropAll();
    await db.prepare(`CREATE TABLE a (id INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT`).run();
    if (filled) await db.prepare(`INSERT INTO a (id, body) VALUES (1, 'old')`).run();
    try {
      await db.prepare(statement).run();
    } catch {
      return 'alter';
    }
    try {
      await db.prepare(`INSERT INTO a (id, body) VALUES (2, 'new')`).run();
    } catch {
      return 'insert';
    }
    return 'ok';
  };

  test('見方が通す、列を足す形は、D1 でも、行のある表に当たり、前の版のコードの書き込みが通る（空の表でも）', { timeout: D1_HEAVY_MS }, async () => {
    const samples: Readonly<Record<string, readonly string[]>> = {
      INTEGER: ['0', '-1', '999999999999999'],
      REAL: ['0', '-1.5', '999999999999999.999999999999999'],
      TEXT: [`''`, `'x'`],
      ANY: ['0', '-1.5', `'x'`],
      BLOB: [],
    };
    // 型を足したら、ここにも、見本を足す。
    expect(Object.keys(samples).sort()).toStrictEqual(Object.keys(DEFAULTS).sort());
    for (const [type, values] of Object.entries(samples)) {
      const tails = ['', ' DEFAULT NULL', ...values.flatMap((value) => [` DEFAULT ${value}`, ` NOT NULL DEFAULT ${value}`])];
      for (const tail of tails) {
        const statement = `ALTER TABLE a ADD COLUMN c ${type}${tail}`;
        expect(additive([statement]), statement).toBe(true);
        expect([await tryOn(statement, true), await tryOn(statement, false)], statement).toStrictEqual(['ok', 'ok']);
      }
    }
  });

  // 型と合わない `DEFAULT` と、空でない `DEFAULT` の無い `NOT NULL` が、あぶない理由：空の表（作り物のデータの環境）では、直しが通り、
  // 行のある表（本番）で、初めて落ちる。
  // 空の表に当たったあとは、前の版のコードの書き込みが、断られる。D1 の動きが変わって、ここが落ちたら、見方と、記録（DK-0068）を読み直す。
  test('型と合わない `DEFAULT` と、空でない `DEFAULT` の無い `NOT NULL` は、見方が通さない（D1 では、行のある表で直しが落ち、空の表では、当たったあとの書き込みが落ちる）', { timeout: D1_HEAVY_MS }, async () => {
    for (const tail of [...MISMATCHED, ...UNFILLED]) {
      const statement = `ALTER TABLE a ADD COLUMN m ${tail}`;
      expect(additive([statement]), statement).toBe(false);
      expect([await tryOn(statement, true), await tryOn(statement, false)], statement).toStrictEqual(['alter', 'insert']);
    }
  });

  /**
   * 前からある表 `a`（行あり）を指す表 `c` を足して、D1 に当てて見る。`column` は、`c` の、指す列の決まり（列の型のあと）。`grown` なら、その列を、
   * もうある表 `c`（行あり）に、あとから足す。
   * `c` に、`a` の行を指す行を入れてから、前の版のコードの書き込み（`a` に、入れる・書き換える・消す）を試す。
   * 返すのは、それぞれが通ったかと、消した行を指していた行・ほかの行が、残っているか。
   */
  const tryKey = async (column: string, grown = false) => {
    await dropAll();
    await db.prepare(`CREATE TABLE a (id INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT`).run();
    await db.prepare(`INSERT INTO a (id, body) VALUES (1, 'old'), (2, 'other')`).run();
    if (grown) {
      await db.prepare(`CREATE TABLE c (id INTEGER PRIMARY KEY) STRICT`).run();
      await db.prepare(`INSERT INTO c (id) VALUES (3)`).run();
      await db.prepare(`ALTER TABLE c ADD COLUMN a_id INTEGER ${column}`).run();
      await db.prepare(`DELETE FROM c WHERE a_id IS NULL`).run();
    } else await db.prepare(`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER ${column}) STRICT`).run();
    const passes = async (sql: string): Promise<boolean> => {
      try {
        await db.prepare(sql).run();
        return true;
      } catch {
        return false;
      }
    };
    const child = await passes(`INSERT INTO c (id, a_id) VALUES (1, 1), (2, 2)`);
    const insert = await passes(`INSERT INTO a (id, body) VALUES (3, 'new')`);
    const update = await passes(`UPDATE a SET body = 'changed' WHERE id = 1`);
    const remove = await passes(`DELETE FROM a WHERE id = 1`);
    const left = (await db.prepare(`SELECT a_id FROM c ORDER BY a_id`).all<{ a_id: number | null }>()).results.map((row) => row.a_id);
    return { child, insert, update, remove, left };
  };

  test('見方が通す、前からある表を指す外部キーは、D1 でも、前の版のコードが、指された表に、入れる・書き換える・消す、のどれも通る。消すと、指す行も消える', { timeout: D1_HEAVY_MS }, async () => {
    for (const column of [`REFERENCES a (id) ON DELETE CASCADE`, `NOT NULL REFERENCES a (id) ON DELETE CASCADE`]) {
      expect(additive([`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER ${column}) STRICT`]), column).toBe(true);
      expect(await tryKey(column), column).toStrictEqual({ child: true, insert: true, update: true, remove: true, left: [2] });
    }
    // あとから足した列でも、同じ。
    const later = `REFERENCES a (id) ON DELETE CASCADE`;
    expect(additive([`ALTER TABLE c ADD COLUMN a_id INTEGER ${later}`])).toBe(true);
    expect(await tryKey(later, true)).toStrictEqual({ child: true, insert: true, update: true, remove: true, left: [2] });
  });

  // 決めた形でない外部キーが、あぶない理由：直しは通り、前の版のコードが、指された行を消すところで、初めて落ちる。
  // D1 の動きが変わって、ここが落ちたら、見方と、記録（DK-0068）を読み直す。
  test('見方が通さない、前からある表を指す外部キーは、D1 では、前の版のコードが、指された行を、消せない（入れる・書き換えるは、通る）', { timeout: D1_HEAVY_MS }, async () => {
    for (const column of UNSAFE_KEYS) {
      expect(additive([`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER ${column}) STRICT`]), column).toBe(false);
      expect(await tryKey(column), column).toStrictEqual({ child: true, insert: true, update: true, remove: false, left: [1, 2] });
    }
    const later = `REFERENCES a (id)`;
    expect(additive([`ALTER TABLE c ADD COLUMN a_id INTEGER ${later}`])).toBe(false);
    expect(await tryKey(later, true)).toStrictEqual({ child: true, insert: true, update: true, remove: false, left: [1, 2] });
  });

  test('`REPLACE` は、重なった行を、消してから入れるので、その行を指す行が、一緒に消える（共有のデータを書くコードでは、使わない）。`ON CONFLICT … DO UPDATE` なら、残る', async () => {
    const setUp = async () => {
      await dropAll();
      await db.prepare(`CREATE TABLE a (id INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT`).run();
      await db.prepare(`INSERT INTO a (id, body) VALUES (1, 'old')`).run();
      await db.prepare(`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER NOT NULL REFERENCES a (id) ON DELETE CASCADE) STRICT`).run();
      await db.prepare(`INSERT INTO c (id, a_id) VALUES (1, 1)`).run();
    };
    const state = async () => ({
      a: (await db.prepare(`SELECT body FROM a WHERE id = 1`).first<{ body: string }>())?.body,
      c: (await db.prepare(`SELECT COUNT(*) AS n FROM c`).first<{ n: number }>())?.n,
    });
    for (const [sql, kept] of [
      [`INSERT OR REPLACE INTO a (id, body) VALUES (1, 'new')`, 0],
      [`REPLACE INTO a (id, body) VALUES (1, 'new')`, 0],
      [`INSERT INTO a (id, body) VALUES (1, 'new') ON CONFLICT (id) DO UPDATE SET body = excluded.body`, 1],
      [`UPDATE a SET body = 'new' WHERE id = 1`, 1],
    ] as const) {
      await setUp();
      await db.prepare(sql).run();
      expect(await state(), sql).toStrictEqual({ a: 'new', c: kept });
    }
  });

  /**
   * 直しの一覧を、空の入れ物に当てて、外部キーを、表の定義から読む（D1 の PRAGMA）。
   * `keys` は、見つけた外部キー（「指す表.列 → 指される表.列 消したときの動き」）。`problems` は、そのうち、決まりに合わないもの：
   * - 指す先が、その表の、1列だけの主キーでない（合わないと、D1 は、指された表への書き込みを、どれも断る）。
   * - 前の直しで作った表を指すのに、消したときの動きが `CASCADE` でない（文の形の見方と、同じ決まり。両方で見る）。
   */
  const keysOf = async (migrations: readonly Migration[]) => {
    await dropAll();
    const madeAt = new Map<string, number>();
    for (const [index, migration] of migrations.entries()) {
      for (const statement of migration) {
        const made = /^CREATE TABLE (\w+) /.exec(statement)?.[1];
        if (made !== undefined) madeAt.set(made, index);
      }
    }
    await migrate(db, migrations);
    const keys: string[] = [];
    const problems: string[] = [];
    for (const child of (await tables()).filter((name) => name !== 'schema_versions')) {
      const found = (await db.prepare(`PRAGMA foreign_key_list(${child})`).all<{ table: string; from: string; to: string | null; on_delete: string }>()).results;
      for (const key of found) {
        const text = `${child}.${key.from} → ${key.table}.${String(key.to)} ${key.on_delete}`;
        keys.push(text);
        const primary = (await db.prepare(`PRAGMA table_info(${key.table})`).all<{ name: string; pk: number }>()).results.filter((column) => column.pk > 0).map((column) => column.name);
        const earlier = (madeAt.get(key.table) ?? -1) < (madeAt.get(child) ?? -1);
        if (primary.length !== 1 || primary[0] !== key.to || (earlier && key.on_delete !== 'CASCADE')) problems.push(text);
      }
    }
    return { keys: keys.sort(), problems: problems.sort() };
  };

  test('指す先が、主キーでない外部キーは、文の形の見方は通すが、D1 では、指す行を入れられず、前の版のコードが、指された列を書き換えられず、行も消せない。表の定義を読む確かめが、見つける', { timeout: D1_HEAVY_MS }, async () => {
    const column = `REFERENCES a (body) ON DELETE CASCADE`;
    const OLD: Migration = [`CREATE TABLE a (id INTEGER PRIMARY KEY, body TEXT NOT NULL) STRICT`];
    const added: Migration = [`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER ${column}) STRICT`];
    expect(additive(added)).toBe(true);
    expect(await tryKey(column)).toStrictEqual({ child: false, insert: true, update: false, remove: false, left: [] });
    expect(await keysOf([OLD, added])).toStrictEqual({ keys: ['c.a_id → a.body CASCADE'], problems: ['c.a_id → a.body CASCADE'] });
    // 同じ確かめが、決めた形は通し、ほかの合わない形（主キーが2列の表を指す・前からある表を、消したときの動きなしで指す）を、見つける。
    expect(await keysOf([OLD, [`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a (id) ON DELETE CASCADE) STRICT`]])).toStrictEqual({ keys: ['c.a_id → a.id CASCADE'], problems: [] });
    expect((await keysOf([OLD, [`CREATE TABLE c (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES a (id))`]])).problems).toStrictEqual(['c.a_id → a.id NO ACTION']);
    expect((await keysOf([[`CREATE TABLE p (x INTEGER, y INTEGER, PRIMARY KEY (x, y)) STRICT`, `CREATE TABLE c (id INTEGER PRIMARY KEY, x INTEGER REFERENCES p (x)) STRICT`]])).problems).toStrictEqual(['c.x → p.x NO ACTION']);
    // 同じ直しで作る表どうし（と、自分）は、消したときの動きを、問わない。
    expect(await keysOf([[`CREATE TABLE p (id INTEGER PRIMARY KEY) STRICT`, `CREATE TABLE c (id INTEGER PRIMARY KEY, p_id INTEGER REFERENCES p (id), up INTEGER REFERENCES c (id)) STRICT`]])).toStrictEqual({
      keys: ['c.p_id → p.id NO ACTION', 'c.up → c.id NO ACTION'],
      problems: [],
    });
  });

  test('一覧の外部キーは、どれも、指す先が、その表の、1列の主キー。前の直しで作った表を指すものは、消したときに、一緒に消える（D1 に当てて、表の定義を読む）', async () => {
    const { keys, problems } = await keysOf(MIGRATIONS);
    expect(problems).toStrictEqual([]);
    // 見ている外部キー（足したら、ここで見える）。
    expect(keys).toStrictEqual([
      'admin_checks.session → sessions.token_hash CASCADE',
      'applications.account_id → accounts.id CASCADE',
      'public_route_versions.route_id → public_routes.id CASCADE',
      'public_routes.runner_id → runners.id CASCADE',
      'record_requests.account_id → accounts.id CASCADE',
      'record_requests.fixes → records.id CASCADE',
      'record_runners.record_id → records.id CASCADE',
      'record_runners.runner_id → runners.id CASCADE',
      'runners.account_id → accounts.id CASCADE',
      'runners.linked_to → accounts.id CASCADE',
      'sessions.account_id → accounts.id CASCADE',
      'withdrawals.account_id → accounts.id CASCADE',
    ]);
  });

  /** 印（DK-0144）を作り直す引き金の、決まった形か。 */
  const isMarkTrigger = (statement: string): boolean => {
    const [, table, event = ''] = /^CREATE TRIGGER shown_mark_(\w+)_(insert|update|delete) /.exec(statement) ?? [];
    return table !== undefined && statement === `CREATE TRIGGER shown_mark_${table}_${event} AFTER ${event.toUpperCase()} ON ${table} BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`;
  };
  /**
   * 足すだけの形でない文を、入れるとき：版の番号と、理由と、その版でだけ通す文を、ここに書く（Dev_knowledge にも書く。DK-0068）。
   * 通すのは、書いた文だけ。同じ版の、ほかの文は、足すだけの形。
   */
  const EXCEPTIONS: Readonly<Record<number, { readonly reason: string; readonly also: (statement: string) => boolean }>> = {
    12: {
      reason: '印の表（shown_mark）の、はじめの1行と、印を作り直す引き金。引き金の体は、印の表だけを書き換える、決まった1文（前の版のコードの書き込みは、断られない）',
      also: (statement) => statement === 'INSERT INTO shown_mark (one, mark) VALUES (1, hex(randomblob(16)))' || isMarkTrigger(statement),
    },
    18: {
      reason: '読んで載せた記録の、載せたときの走者（placed_as）を、前からある行にも入れる。同じ版で足した列にだけ書くので、前の版のコードの読み書きは、変わらない。値は、出した人（席 0）の番号か、空で、入っている中身によって、落ちない',
      also: (statement) => statement === 'UPDATE records SET placed_as = (SELECT s.runner_id FROM record_runners AS s WHERE s.record_id = records.id AND s.seat = 0) WHERE source IS NOT NULL',
    },
    19: { reason: '印を作り直す引き金を、ルートの2つの表にも足す。引き金の形は、版 12 と同じ', also: isMarkTrigger },
  };

  test('一覧の直しは、どれも、足すだけの形（ほかの形が要るときは、上の例外に、理由と一緒に書き足す）', () => {
    for (const [index, migration] of MIGRATIONS.entries()) {
      const also = EXCEPTIONS[index + 1]?.also ?? (() => false);
      expect(additive(migration.filter((statement) => !also(statement))), `版 ${index + 1}：${migration.join(' | ')}`).toBe(true);
    }
    // 例外は、ある版の番号で、理由が書いてあり、その版に、例外の文がある。
    for (const [version, { reason, also }] of Object.entries(EXCEPTIONS)) {
      expect(MIGRATIONS[Number(version) - 1]?.some(also), version).toBe(true);
      expect(reason.trim().length, version).toBeGreaterThan(0);
    }
  });

  test('版 18 の例外で通すのは、決まった1文だけ', () => {
    const also = EXCEPTIONS[18]?.also ?? (() => false);
    const good = MIGRATIONS[17]?.find(also) ?? '';
    expect(good).toMatch(/^UPDATE records SET placed_as = /);
    for (const bad of [good.replace(' WHERE source IS NOT NULL', ''), good.replace('placed_as', 'source'), good.replace('UPDATE records', 'UPDATE runners'), `${good}; DROP TABLE records`]) expect(also(bad), bad).toBe(false);
  });

  test('版 12 の例外で通すのは、決まった形だけ（ほかの表に触る・条件や列を付ける・行の値を使う・ほかの文を足した引き金と、ほかの行を入れる文は、通さない）', () => {
    const also = EXCEPTIONS[12]?.also ?? (() => false);
    const good = 'CREATE TRIGGER shown_mark_records_update AFTER UPDATE ON records BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END';
    expect(also(good)).toBe(true);
    for (const bad of [
      good.replace('AFTER', 'BEFORE'),
      good.replace('AFTER UPDATE', 'AFTER DELETE'),
      good.replace('UPDATE ON', 'UPDATE OF core ON'),
      good.replace('ON records', 'ON runners'),
      good.replace('BEGIN', 'WHEN NEW.id = 1 BEGIN'),
      good.replace('UPDATE shown_mark', 'UPDATE records'),
      good.replace('hex(randomblob(16))', 'NEW.id'),
      good.replace('; END', `; DELETE FROM records; END`),
      good.replace('CREATE TRIGGER', 'CREATE TRIGGER IF NOT EXISTS'),
      `${good}; DROP TABLE records`,
      `INSERT INTO shown_mark (one, mark) VALUES (1, 'x')`,
      'INSERT INTO records (one, mark) VALUES (1, hex(randomblob(16)))',
      'DROP TRIGGER shown_mark_records_update',
      'DROP TABLE shown_mark',
    ])
      expect(also(bad), bad).toBe(false);
  });

  /**
   * 済んだ直しの写し。直しを足すときは、ここにも、同じ中身を、末尾に足す。
   * 済んだ直しを、書き換えたり・並べ替えたり・消したりすると、ここと合わなくなって、落ちる（載せた先の表と、ずれる）。
   * 留めるのは、うっかりの書き換えまで。一覧と、ここの、前からある行を、一緒に変える差分は、試験では見分けられない
   * （レビューで止める。DK-0068）。
   */
  const APPLIED: readonly Migration[] = [
    [
      `CREATE TABLE accounts (id TEXT NOT NULL PRIMARY KEY, discord_id TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, admitted_at INTEGER) STRICT`,
      `CREATE TABLE sessions (token_hash TEXT NOT NULL PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE, epoch TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL) STRICT`,
      `CREATE INDEX sessions_account ON sessions (account_id)`,
    ],
    [`CREATE TABLE applications (account_id TEXT NOT NULL PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE, discord_name TEXT NOT NULL, applied_at INTEGER NOT NULL) STRICT`],
    [
      `CREATE TABLE admin_checks (session TEXT NOT NULL PRIMARY KEY REFERENCES sessions (token_hash) ON DELETE CASCADE, challenge TEXT, challenge_expires_at INTEGER, checked_until INTEGER) STRICT`,
      `CREATE TABLE invitations (discord_id TEXT NOT NULL PRIMARY KEY, invited_at INTEGER NOT NULL) STRICT`,
    ],
    [
      `CREATE TABLE suspensions (discord_id TEXT NOT NULL PRIMARY KEY, suspended_at INTEGER NOT NULL, ends_at INTEGER) STRICT`,
      `CREATE TABLE admin_log (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, account_id TEXT, discord_id TEXT, ends_at INTEGER) STRICT`,
    ],
    [`CREATE TABLE withdrawals (account_id TEXT NOT NULL PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE, requested_at INTEGER NOT NULL, due_at INTEGER NOT NULL, erasing_at INTEGER) STRICT`],
    [`CREATE TABLE pulse (id INTEGER PRIMARY KEY CHECK (id = 1), at INTEGER NOT NULL, back_to INTEGER, back_at INTEGER) STRICT`],
    [
      `CREATE TABLE catalog_entries (kind TEXT NOT NULL, key TEXT NOT NULL, entry TEXT, found TEXT, found_at INTEGER, declined_at INTEGER, PRIMARY KEY (kind, key)) STRICT`,
      `CREATE TABLE catalog_state (id INTEGER PRIMARY KEY CHECK (id = 1), checked_at INTEGER, failure TEXT, failed_at INTEGER, missing TEXT, unreadable TEXT) STRICT`,
      `ALTER TABLE admin_log ADD COLUMN subject TEXT`,
    ],
    [`CREATE TABLE enemy_kind_sets (id INTEGER PRIMARY KEY, decided_at INTEGER NOT NULL, kinds TEXT NOT NULL) STRICT`],
    [
      `CREATE TABLE runners (id TEXT NOT NULL PRIMARY KEY, account_id TEXT UNIQUE REFERENCES accounts (id) ON DELETE CASCADE, ja TEXT NOT NULL, romaji TEXT NOT NULL, made_at INTEGER NOT NULL, added_on TEXT, added INTEGER NOT NULL) STRICT`,
      `CREATE TABLE records (id TEXT NOT NULL PRIMARY KEY, core TEXT NOT NULL, extras TEXT NOT NULL, description TEXT, link TEXT, board TEXT, total_ms INTEGER NOT NULL, video TEXT, route_version TEXT, hidden_at INTEGER, dropped_at INTEGER, due_at INTEGER, erasing_at INTEGER, narrowed_at INTEGER, revision INTEGER NOT NULL, published_at INTEGER NOT NULL, changed_at INTEGER NOT NULL) STRICT`,
      `CREATE INDEX records_route_version ON records (route_version)`,
      `CREATE TABLE record_runners (record_id TEXT NOT NULL REFERENCES records (id) ON DELETE CASCADE, seat INTEGER NOT NULL, runner_id TEXT NOT NULL REFERENCES runners (id) ON DELETE CASCADE, PRIMARY KEY (record_id, seat)) STRICT`,
      `CREATE INDEX record_runners_runner ON record_runners (runner_id, record_id)`,
      `CREATE TABLE record_requests (id TEXT NOT NULL PRIMARY KEY, fixes TEXT UNIQUE REFERENCES records (id) ON DELETE CASCADE, account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE, sent_key TEXT NOT NULL, core TEXT NOT NULL, extras TEXT NOT NULL, description TEXT, link TEXT, board TEXT, total_ms INTEGER NOT NULL, video TEXT, route_version TEXT, route TEXT, bytes INTEGER NOT NULL, revision INTEGER NOT NULL, asked_at INTEGER NOT NULL, declined_at INTEGER, declined_for TEXT) STRICT`,
      `CREATE UNIQUE INDEX record_requests_sent ON record_requests (account_id, sent_key)`,
      `CREATE TABLE public_route_ids (id TEXT NOT NULL PRIMARY KEY, runner_id TEXT) STRICT`,
      `CREATE TABLE public_routes (id TEXT NOT NULL PRIMARY KEY, runner_id TEXT NOT NULL REFERENCES runners (id) ON DELETE CASCADE, name TEXT NOT NULL, reuse INTEGER NOT NULL) STRICT`,
      `CREATE INDEX public_routes_runner ON public_routes (runner_id)`,
      `CREATE TABLE public_route_versions (id TEXT NOT NULL PRIMARY KEY, route_id TEXT NOT NULL REFERENCES public_routes (id) ON DELETE CASCADE, stops TEXT NOT NULL, published_at INTEGER NOT NULL) STRICT`,
      `CREATE INDEX public_route_versions_route ON public_route_versions (route_id)`,
    ],
    [
      `ALTER TABLE records ADD COLUMN returned_at INTEGER`,
      `CREATE INDEX records_due ON records (due_at) WHERE due_at IS NOT NULL`,
      `CREATE INDEX records_returned ON records (returned_at) WHERE returned_at IS NOT NULL`,
      `CREATE INDEX records_hidden ON records (hidden_at) WHERE hidden_at IS NOT NULL`,
      `CREATE INDEX records_narrowed ON records (narrowed_at) WHERE narrowed_at IS NOT NULL`,
    ],
    [
      `ALTER TABLE records ADD COLUMN shown_at INTEGER`,
      `CREATE INDEX record_requests_asked ON record_requests (asked_at, id)`,
      `CREATE INDEX records_video ON records (video) WHERE video IS NOT NULL`,
      `CREATE INDEX record_requests_video ON record_requests (video) WHERE video IS NOT NULL`,
      `CREATE INDEX admin_log_records ON admin_log (account_id, id) WHERE subject IS NOT NULL`,
    ],
    [
      `CREATE TABLE shown_mark (one INTEGER PRIMARY KEY CHECK (one = 1), mark TEXT NOT NULL) STRICT`,
      `INSERT INTO shown_mark (one, mark) VALUES (1, hex(randomblob(16)))`,
      `CREATE TRIGGER shown_mark_records_insert AFTER INSERT ON records BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`,
      `CREATE TRIGGER shown_mark_records_update AFTER UPDATE ON records BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`,
      `CREATE TRIGGER shown_mark_records_delete AFTER DELETE ON records BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`,
      `CREATE TRIGGER shown_mark_record_runners_insert AFTER INSERT ON record_runners BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`,
      `CREATE TRIGGER shown_mark_record_runners_update AFTER UPDATE ON record_runners BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`,
      `CREATE TRIGGER shown_mark_record_runners_delete AFTER DELETE ON record_runners BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`,
      `CREATE TRIGGER shown_mark_runners_insert AFTER INSERT ON runners BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`,
      `CREATE TRIGGER shown_mark_runners_update AFTER UPDATE ON runners BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`,
      `CREATE TRIGGER shown_mark_runners_delete AFTER DELETE ON runners BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`,
      `CREATE TRIGGER shown_mark_withdrawals_insert AFTER INSERT ON withdrawals BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`,
      `CREATE TRIGGER shown_mark_withdrawals_update AFTER UPDATE ON withdrawals BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`,
      `CREATE TRIGGER shown_mark_withdrawals_delete AFTER DELETE ON withdrawals BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`,
      `CREATE TRIGGER shown_mark_catalog_entries_insert AFTER INSERT ON catalog_entries BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`,
      `CREATE TRIGGER shown_mark_catalog_entries_update AFTER UPDATE ON catalog_entries BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`,
      `CREATE TRIGGER shown_mark_catalog_entries_delete AFTER DELETE ON catalog_entries BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`,
      `CREATE INDEX records_published ON records (published_at, id)`,
    ],
    [
      `CREATE TABLE daily_limit (one INTEGER PRIMARY KEY CHECK (one = 1), since INTEGER NOT NULL) STRICT`,
      `ALTER TABLE runners ADD COLUMN sent_on TEXT`,
      `ALTER TABLE runners ADD COLUMN renamed_at INTEGER`,
      `ALTER TABLE runners ADD COLUMN named_on TEXT`,
      `ALTER TABLE runners ADD COLUMN named INTEGER`,
      `CREATE INDEX runners_renamed ON runners (renamed_at) WHERE renamed_at IS NOT NULL`,
    ],
    [`ALTER TABLE accounts ADD COLUMN reserved_at INTEGER`],
    [`ALTER TABLE accounts ADD COLUMN renumbered_at INTEGER`, `CREATE INDEX accounts_renumbered ON accounts (renumbered_at) WHERE renumbered_at IS NOT NULL`],
    [
      `CREATE TABLE site_stops (name TEXT NOT NULL PRIMARY KEY CHECK (length(name) BETWEEN 1 AND 64), stopped_at INTEGER NOT NULL) STRICT`,
      `CREATE TABLE site_notices (kind TEXT NOT NULL PRIMARY KEY CHECK (kind IN ('accident', 'closing')), text TEXT NOT NULL, set_at INTEGER NOT NULL) STRICT`,
    ],
    [`ALTER TABLE records ADD COLUMN source TEXT`, `CREATE TABLE src_state (one INTEGER PRIMARY KEY CHECK (one = 1), seen_until INTEGER NOT NULL, position INTEGER NOT NULL) STRICT`],
    [
      `ALTER TABLE runners ADD COLUMN linked_to TEXT REFERENCES accounts (id) ON DELETE CASCADE`,
      `ALTER TABLE runners ADD COLUMN linked_at INTEGER`,
      `ALTER TABLE records ADD COLUMN placed_as TEXT`,
      `UPDATE records SET placed_as = (SELECT s.runner_id FROM record_runners AS s WHERE s.record_id = records.id AND s.seat = 0) WHERE source IS NOT NULL`,
      `CREATE INDEX runners_linked_to ON runners (linked_to) WHERE linked_to IS NOT NULL`,
      `CREATE INDEX runners_linked_at ON runners (linked_at) WHERE linked_at IS NOT NULL`,
      `CREATE INDEX records_placed_as ON records (placed_as) WHERE placed_as IS NOT NULL`,
    ],
    [
      `CREATE TRIGGER shown_mark_public_routes_insert AFTER INSERT ON public_routes BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`,
      `CREATE TRIGGER shown_mark_public_routes_update AFTER UPDATE ON public_routes BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`,
      `CREATE TRIGGER shown_mark_public_routes_delete AFTER DELETE ON public_routes BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`,
      `CREATE TRIGGER shown_mark_public_route_versions_insert AFTER INSERT ON public_route_versions BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`,
      `CREATE TRIGGER shown_mark_public_route_versions_update AFTER UPDATE ON public_route_versions BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`,
      `CREATE TRIGGER shown_mark_public_route_versions_delete AFTER DELETE ON public_route_versions BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`,
    ],
  ];

  test('済んだ直しは、書き換えない（一覧が、写しと、同じ）', () => {
    expect(MIGRATIONS).toStrictEqual(APPLIED);
  });

  test('どの表も、週ごとの写しに、入れるか・入れないかが、書いてある（SHARED_TABLES。DK-0084）。入れないのは、ログインの行と、その確かめと、戻ったことに気づくための印と、ゲームの表の取得元の様子と、一覧が変わっていないことの印だけ', async () => {
    await migrate(db, MIGRATIONS);
    // 表を足したら、SHARED_TABLES に書く。`take` なら、recovery/backup-rebuild.test.ts に、行も足す。
    expect(Object.keys(SHARED_TABLES).sort()).toStrictEqual(await tables());
    expect(Object.entries(SHARED_TABLES).filter(([, how]) => how === 'skip').map(([name]) => name)).toStrictEqual(['sessions', 'admin_checks', 'pulse', 'catalog_state', 'shown_mark', 'site_notices']);
    // 写しに入れる表を指す・入れない表を指す、の両方を見る：入れない表を指す表は、入れない（組み直すとき、指す先が無い）。
    for (const [name, how] of Object.entries(SHARED_TABLES)) {
      const { results } = await db.prepare(`SELECT "table" AS target FROM pragma_foreign_key_list(?)`).bind(name).all<{ target: string }>();
      if (how === 'take') expect(results.filter(({ target }) => SHARED_TABLES[target] !== 'take'), name).toStrictEqual([]);
      // 写しが持てるのは、文字・整数・小数と、NULL だけ（バイトの列・型を決めない列を足すなら、recovery/backup-format.ts も直す）。
      const columns = await db.prepare(`SELECT name, type FROM pragma_table_info(?)`).bind(name).all<{ name: string; type: string }>();
      expect(columns.results.length, name).toBeGreaterThan(0);
      if (how === 'take') expect(columns.results.filter(({ type }) => !['TEXT', 'INTEGER', 'REAL'].includes(type)), name).toStrictEqual([]);
    }
  });

  test('写しに入れる表の、列と、それを足した版の一覧（SHARED_COLUMNS。DK-0091）が、どの版でも、本物の表と同じ', async () => {
    expect(Object.keys(SHARED_COLUMNS).sort()).toStrictEqual(Object.keys(SHARED_TABLES).filter((name) => SHARED_TABLES[name] === 'take').sort());
    for (let version = 1; version <= MIGRATIONS.length; version++) {
      await dropAll();
      await migrate(db, MIGRATIONS.slice(0, version));
      for (const [name, columns] of Object.entries(SHARED_COLUMNS)) {
        const { results } = await db.prepare(`SELECT name FROM pragma_table_info(?)`).bind(name).all<{ name: string }>();
        expect(Object.keys(columns).filter((column) => (columns[column] ?? 0) <= version), `版 ${version} ${name}`).toStrictEqual(results.map((column) => column.name));
      }
    }
  });

  test('一覧の全部を、空の入れ物に当てられる。途中のどの版からでも、最後まで進める', async () => {
    expect(await migrate(db, MIGRATIONS)).toBe(MIGRATIONS.length);
    for (let from = 0; from <= MIGRATIONS.length; from++) {
      await dropAll();
      expect(await migrate(db, MIGRATIONS.slice(0, from)), `版 ${from} から`).toBe(from);
      expect(await migrate(db, MIGRATIONS), `版 ${from} から`).toBe(MIGRATIONS.length);
    }
  });
});
