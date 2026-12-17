import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, test } from 'vitest';
import { migrate, MIGRATIONS, shared, sharedData, type Migration, type SharedDb, type SharedStatement } from './db.ts';

// 試験の実行環境の D1（wrangler.jsonc の縛り DB。手元の入れ物）を、そのまま使う。
const db: SharedDb = env.DB;

const tables = async () =>
  (await db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name`).all<{ name: string }>()).results.map((row) => row.name);
const versions = async () => (await db.prepare(`SELECT version FROM schema_versions ORDER BY version`).all<{ version: number }>()).results.map((row) => row.version);

beforeEach(async () => {
  for (const name of await tables()) await db.prepare(`DROP TABLE "${name}"`).run();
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
    for (const name of await tables()) await db.prepare(`DROP TABLE "${name}"`).run();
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
  /** 直しの文として、書いてよい形か。前の版のコードが、直したあとの表で動くように、足すだけにする。 */
  const allowed = (statement: string): boolean =>
    !statement.includes(';') &&
    !/schema_versions/i.test(statement) &&
    (/^CREATE TABLE (?!IF )\w+ \(.+\) STRICT$/s.test(statement) || /^CREATE (?:UNIQUE )?INDEX (?!IF )\w+ ON \w+ \(.+\)$/s.test(statement) || /^ALTER TABLE \w+ ADD COLUMN \w+ \w+(?! NOT NULL)(?: .+)?$/s.test(statement));

  test('見方が、足すだけの文を通し、消す・変える・2つ並べた文・版の表に触る文を、通さない', () => {
    for (const ok of [...V1, ...V2, ...V3, `CREATE UNIQUE INDEX a_once ON a (body, id)`, `ALTER TABLE a ADD COLUMN n INTEGER DEFAULT 0`, `CREATE TABLE t (\n  id INTEGER PRIMARY KEY\n) STRICT`]) {
      expect(allowed(ok), ok).toBe(true);
    }
    for (const bad of [
      `DROP TABLE a`,
      `DROP INDEX a_body`,
      `ALTER TABLE a DROP COLUMN body`,
      `ALTER TABLE a RENAME TO z`,
      `ALTER TABLE a RENAME COLUMN body TO text`,
      `DELETE FROM a`,
      `UPDATE a SET body = ''`,
      `INSERT INTO a (id, body) VALUES (1, 'x')`,
      `CREATE TABLE a (id INTEGER PRIMARY KEY)`,
      `CREATE TABLE IF NOT EXISTS a (id INTEGER PRIMARY KEY) STRICT`,
      `CREATE INDEX IF NOT EXISTS a_body ON a (body)`,
      `CREATE TABLE a (id INTEGER PRIMARY KEY) STRICT; DROP TABLE b`,
      `CREATE TABLE a (id INTEGER PRIMARY KEY) STRICT;`,
      `CREATE TABLE schema_versions (version INTEGER PRIMARY KEY) STRICT`,
      `CREATE INDEX v ON schema_versions (version)`,
      `ALTER TABLE a ADD COLUMN must TEXT NOT NULL`,
      `create table a (id INTEGER PRIMARY KEY) STRICT`,
      ` CREATE TABLE a (id INTEGER PRIMARY KEY) STRICT`,
      `PRAGMA foreign_keys = OFF`,
      ``,
    ]) {
      expect(allowed(bad), bad).toBe(false);
    }
  });

  test('一覧の文は、どれも、足すだけの形（ほかの形が要るときは、ここに、理由と一緒に書き足す）', () => {
    for (const [index, migration] of MIGRATIONS.entries()) {
      for (const statement of migration) expect(allowed(statement), `版 ${index + 1}：${statement}`).toBe(true);
    }
  });

  test('一覧の全部を、空の入れ物に当てられる。途中のどの版からでも、最後まで進める', async () => {
    expect(await migrate(db, MIGRATIONS)).toBe(MIGRATIONS.length);
    for (let from = 0; from <= MIGRATIONS.length; from++) {
      for (const name of await tables()) await db.prepare(`DROP TABLE "${name}"`).run();
      expect(await migrate(db, MIGRATIONS.slice(0, from)), `版 ${from} から`).toBe(from);
      expect(await migrate(db, MIGRATIONS), `版 ${from} から`).toBe(MIGRATIONS.length);
    }
  });
});
