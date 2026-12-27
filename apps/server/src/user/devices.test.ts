import { edit, FIRST_TIMES_ID, incoming, type MemoryDevice, newDeviceMeta, newMemoryDevice, outgoing, requestOf, SYNC_KINDS, SYNC_LIMITS, type SyncResponse, syncResponseSchema } from '@eliterundb/sync';
import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { RUNNING } from '../fake-stops.ts';
import { DEVICE_LIMIT, DEVICE_TABLES, DEVICE_TRAIT_TABLES, DeviceList } from './devices.ts';
import { ERASURE_TABLES } from './erasure.ts';
import { HOLD_TABLES } from './hold.ts';
import { REWIND_TABLES } from './rewind-mark.ts';
import { migrate, USER_SCHEMA } from './schema.ts';
import type { SyncReply } from './stores.ts';
import { SYNC_TABLES } from './sync-store.ts';

// 利用者ごとの入れ物（本物の Durable Object）の、つないだ端末の一覧（DK-0077）と、表の形の版（schema.ts）。
// 道（api.ts）を通した確かめは、api-devices.test.ts。

let names = 0;
/** 新しい、空の入れ物。 */
const fresh = () => {
  names += 1;
  return env.USER.get(env.USER.idFromName(`devices-${names}`));
};

/** 入れ物が、保存に出した文の、読んだ行・書いた行の数（事業者が数える数）を、ためる。 */
interface Probe {
  readonly cursors: { readonly rowsRead: number; readonly rowsWritten: number }[];
}
function watched(storage: DurableObjectStorage, probe: Probe): DurableObjectStorage {
  const exec = (query: string, ...bindings: unknown[]): unknown => {
    const cursor = storage.sql.exec(query, ...bindings);
    probe.cursors.push(cursor);
    return cursor;
  };
  return { sql: { exec }, transactionSync: <T>(run: () => T): T => storage.transactionSync(run) } as unknown as DurableObjectStorage;
}
/** 前に数えてから、読んだ行と、書いた行。数えたら、0 に戻す。 */
function rowsOf(probe: Probe): { read: number; written: number } {
  const rows = { read: 0, written: 0 };
  for (const cursor of probe.cursors) {
    rows.read += cursor.rowsRead;
    rows.written += cursor.rowsWritten;
  }
  probe.cursors.length = 0;
  return rows;
}

/** 新しい、空の入れ物の中で、一覧を作って、`run` を動かす。 */
function inList<T>(run: (list: DeviceList, sql: SqlStorage, probe: Probe) => T, limit?: number): Promise<T> {
  return runInDurableObject(fresh(), (_instance, state) => {
    const probe: Probe = { cursors: [] };
    return run(new DeviceList(watched(state.storage, probe), limit), state.storage.sql, probe);
  });
}

const rowsIn = (sql: SqlStorage) => sql.exec<{ name: string; linked_at: number }>('SELECT name, linked_at FROM sync_devices ORDER BY name').toArray();

afterEach(() => {
  vi.restoreAllMocks();
});

describe('つないだ端末の一覧（DeviceList）', () => {
  test('始めは、空。つないでおける数は、決めた数（32。同期の台帳が、送りを覚えておく名前の数を、越えない）', async () => {
    await inList((list, sql) => {
      expect(list.list()).toStrictEqual({ devices: [], limit: DEVICE_LIMIT });
      expect(list.has('device-1')).toBe(false);
      expect(rowsIn(sql)).toStrictEqual([]);
    });
    expect(DEVICE_LIMIT).toBe(32);
    expect(DEVICE_LIMIT).toBeLessThanOrEqual(SYNC_LIMITS.receipts);
  });

  test('つなぐと、一覧に入る（名前と、つないだ時刻）。もう一度つないでも、何も変わらない（時刻も、そのまま）', async () => {
    await inList((list, sql) => {
      expect(list.link('device-1', 1_000)).toBe(true);
      expect(list.has('device-1')).toBe(true);
      expect(list.has('device-2')).toBe(false);
      expect(list.list()).toStrictEqual({ devices: [{ device: 'device-1', linkedAt: 1_000 }], limit: DEVICE_LIMIT });
      expect(list.link('device-1', 9_000)).toBe(true);
      expect(list.list().devices).toStrictEqual([{ device: 'device-1', linkedAt: 1_000 }]);
      expect(rowsIn(sql)).toStrictEqual([{ name: 'device-1', linked_at: 1_000 }]);
    });
  });

  test('一覧は、つないだ順。同じ時刻なら、名前の順', async () => {
    await inList((list) => {
      for (const [name, at] of [['b', 5], ['a', 5], ['z', 1], ['c', 9]] as const) expect(list.link(name, at)).toBe(true);
      expect(list.list().devices).toStrictEqual([
        { device: 'z', linkedAt: 1 },
        { device: 'a', linkedAt: 5 },
        { device: 'b', linkedAt: 5 },
        { device: 'c', linkedAt: 9 },
      ]);
    });
  });

  test('名前は、大文字と小文字を分ける（別の端末）', async () => {
    await inList((list) => {
      expect(list.link('Device', 1)).toBe(true);
      expect(list.has('device')).toBe(false);
      expect(list.link('device', 2)).toBe(true);
      expect(list.list().devices.map((d) => d.device)).toStrictEqual(['Device', 'device']);
      expect(list.unlink('DEVICE')).toBe(false);
      expect(list.unlink('Device')).toBe(true);
      expect(list.list().devices.map((d) => d.device)).toStrictEqual(['device']);
    });
  });

  test('外すと、一覧から消える（その端末だけ）。無い端末を外しても、何も変わらない', async () => {
    await inList((list, sql) => {
      list.link('device-1', 1);
      list.link('device-2', 2);
      expect(list.unlink('device-1')).toBe(true);
      expect(list.has('device-1')).toBe(false);
      expect(list.has('device-2')).toBe(true);
      expect(list.unlink('device-1')).toBe(false);
      expect(list.unlink('never')).toBe(false);
      expect(rowsIn(sql)).toStrictEqual([{ name: 'device-2', linked_at: 2 }]);
      // 外した端末を、つなぎ直せる（つないだ時刻は、つなぎ直した時刻）。
      expect(list.link('device-1', 7)).toBe(true);
      expect(list.list().devices).toStrictEqual([
        { device: 'device-2', linkedAt: 2 },
        { device: 'device-1', linkedAt: 7 },
      ]);
    });
  });

  test('いっぱいなら、足さずに、false。もう一覧にある端末は、いっぱいでも、true。1つ外せば、足せる', async () => {
    await inList((list, sql) => {
      for (const name of ['a', 'b', 'c']) expect(list.link(name, 1)).toBe(true);
      expect(list.link('d', 2)).toBe(false);
      expect(list.has('d')).toBe(false);
      expect(rowsIn(sql).map((row) => row.name)).toStrictEqual(['a', 'b', 'c']);
      expect(list.link('b', 3)).toBe(true);
      expect(list.list()).toStrictEqual({ devices: ['a', 'b', 'c'].map((device) => ({ device, linkedAt: 1 })), limit: 3 });
      expect(list.unlink('a')).toBe(true);
      expect(list.link('d', 4)).toBe(true);
      expect(list.link('e', 5)).toBe(false);
      expect(rowsIn(sql).map((row) => row.name)).toStrictEqual(['b', 'c', 'd']);
    }, 3);
  });

  test('決めた数（32）まで、足せる。33 個めは、足せない', async () => {
    await inList((list) => {
      for (let i = 0; i < DEVICE_LIMIT; i++) expect(list.link(`device-${i}`, i), String(i)).toBe(true);
      expect(list.link('one-more', 99)).toBe(false);
      expect(list.list().devices).toHaveLength(DEVICE_LIMIT);
    });
  });

  test('名前が、決めた形でなければ、足さずに、投げる（道が、先に確かめる。ここは、呼ぶ側の誤りを、止める）。見る・外すは、無いものとして答える', async () => {
    await inList((list, sql) => {
      for (const name of ['', '-x', '_x', 'a b', 'a/b', 'あ', 'a'.repeat(65), 'a\n']) {
        expect(() => list.link(name, 1), JSON.stringify(name)).toThrow();
        expect(list.has(name), JSON.stringify(name)).toBe(false);
        expect(list.unlink(name), JSON.stringify(name)).toBe(false);
      }
      for (const value of [null, undefined, 1, {}, ['device-1']]) expect(() => list.link(value as never, 1), JSON.stringify(value)).toThrow();
      expect(rowsIn(sql)).toStrictEqual([]);
      // 形に合う、いちばん長い名前（64 文字）は、足せる。
      expect(list.link('a'.repeat(64), 1)).toBe(true);
    });
  });

  test('読む行・書く行の数：一覧にあるかを見るのは、1行まで（表を、端から読まない）。つなぐのは、書く行が1つ（手がかりを言えば、2つ）。外すのも、同じ', async () => {
    await inList((list, _sql, probe) => {
      for (let i = 0; i < 10; i++) list.link(`device-${i}`, i);
      rowsOf(probe);
      expect(list.has('device-5')).toBe(true);
      expect(rowsOf(probe)).toStrictEqual({ read: 1, written: 0 });
      // 無い名前は、探した所によって、0 行か、1行（どちらでも、表を、端から読んではいない）。
      for (const name of ['nope', 'device-55', 'a']) {
        expect(list.has(name), name).toBe(false);
        const rows = rowsOf(probe);
        expect(rows.read, name).toBeLessThanOrEqual(1);
        expect(rows.written, name).toBe(0);
      }
      // もう一覧にある端末を、つないでも、書かない。
      expect(list.link('device-5', 99)).toBe(true);
      expect(rowsOf(probe)).toStrictEqual({ read: 1, written: 0 });
      // 新しい端末：あるかを見る（1行まで）・数える（10 行）・残った手がかりを片付ける・足す（書く行が、1つ。索引の行を、別に書かない）。
      expect(list.link('device-new', 99)).toBe(true);
      const linked = rowsOf(probe);
      expect(linked.written).toBe(1);
      expect(linked.read).toBeGreaterThanOrEqual(10);
      expect(linked.read).toBeLessThanOrEqual(12);
      expect(list.unlink('device-new')).toBe(true);
      const unlinked = rowsOf(probe);
      expect(unlinked.written).toBe(1);
      expect(unlinked.read).toBeLessThanOrEqual(2);
      expect(list.unlink('device-new')).toBe(false);
      const missing = rowsOf(probe);
      expect(missing.written).toBe(0);
      expect(missing.read).toBeLessThanOrEqual(1);
      // 一覧：端末の 10 行と、手がかりの表（空でも、1 と数える）。
      expect(list.list().devices).toHaveLength(10);
      expect(rowsOf(probe)).toStrictEqual({ read: 11, written: 0 });
      list.link('device-new', 99, { kind: 'pc', system: null, browser: null });
      expect(rowsOf(probe).written).toBe(2);
      list.unlink('device-new');
      expect(rowsOf(probe).written).toBe(2);
    });
  });
});

describe('つないだ端末の、手がかり（DK-0180）', () => {
  const PHONE = { kind: 'phone', system: 'android', browser: 'chrome' } as const;
  const PC = { kind: 'pc', system: null, browser: 'other' } as const;
  const traitsIn = (sql: SqlStorage) => sql.exec<{ name: string }>('SELECT name, kind, system, browser FROM sync_device_traits ORDER BY name').toArray();

  test('言った端末にだけ、一覧に付く。つなぎ直したときに言えば、合わせる。言わなければ、前のまま（つないだ時刻は、変わらない）', async () => {
    await inList((list) => {
      list.link('a', 1, PHONE);
      list.link('b', 2);
      expect(list.list().devices).toStrictEqual([{ device: 'a', linkedAt: 1, traits: PHONE }, { device: 'b', linkedAt: 2 }]);
      list.link('a', 8, PC);
      list.link('b', 9, PHONE);
      const both = [{ device: 'a', linkedAt: 1, traits: PC }, { device: 'b', linkedAt: 2, traits: PHONE }];
      expect(list.list().devices).toStrictEqual(both);
      list.link('a', 10);
      expect(list.list().devices).toStrictEqual(both);
    });
  });

  test('外すと、手がかりも消える（その端末だけ）。いっぱいで足せなければ、手がかりも残さない。全部を外せば、全部が消える', async () => {
    await inList((list, sql) => {
      list.link('a', 1, PHONE);
      list.link('b', 2, PC);
      expect(list.link('c', 3, PC)).toBe(false);
      expect(traitsIn(sql).map((row) => row.name)).toStrictEqual(['a', 'b']);
      expect(list.unlink('a')).toBe(true);
      expect(traitsIn(sql)).toStrictEqual([{ name: 'b', ...PC }]);
      list.clear();
      expect([list.list().devices, traitsIn(sql)]).toStrictEqual([[], []]);
    }, 2);
  });

  test('前の版のコードが外した端末の手がかりは、一覧に出ない。次に端末を足すときに、片付く（言わずにつなぎ直した端末にも、前の分は付かない）', async () => {
    await inList((list, sql) => {
      for (const name of ['a', 'b', 'c']) list.link(name, 1, PHONE);
      sql.exec(`DELETE FROM sync_devices WHERE name IN ('a', 'b')`);
      expect(list.list().devices).toStrictEqual([{ device: 'c', linkedAt: 1, traits: PHONE }]);
      list.link('a', 5);
      expect(list.list().devices).toStrictEqual([{ device: 'c', linkedAt: 1, traits: PHONE }, { device: 'a', linkedAt: 5 }]);
      expect(traitsIn(sql).map((row) => row.name)).toStrictEqual(['c']);
    });
  });

  test('あとの版のコードが書いた、知らない言葉は、その欄だけが分からない。ぜんぶ知らなければ、付けない', async () => {
    await inList((list, sql) => {
      list.link('a', 1);
      list.link('b', 2);
      sql.exec(`INSERT INTO sync_device_traits (name, kind, system, browser) VALUES ('a', 'watch', 'android', NULL), ('b', 'watch', NULL, NULL)`);
      expect(list.list().devices).toStrictEqual([{ device: 'a', linkedAt: 1, traits: { kind: null, system: 'android', browser: null } }, { device: 'b', linkedAt: 2 }]);
    });
  });

  test('入れ物の口：載せ替えの途中の、前の版の受け口が、手がかりを渡さずに呼んでも、つながる。渡せば、一覧に付く', async () => {
    const stub = fresh();
    expect(await (stub.linkDevice as (device: string, seen: typeof RUNNING) => Promise<string>)('device-1', RUNNING)).toBe('linked');
    expect(await stub.linkDevice('device-2', RUNNING, PHONE)).toBe('linked');
    const { devices } = await stub.listDevices(RUNNING);
    expect(devices.map(({ device, traits }) => [device, traits])).toStrictEqual([['device-1', undefined], ['device-2', PHONE]]);
  });
});

describe('表の形の版（migrate）', () => {
  const versionOf = (sql: SqlStorage) => sql.exec<{ version: number }>('SELECT version FROM schema_version').toArray();
  const tablesOf = (sql: SqlStorage) =>
    sql
      .exec<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY name`)
      .toArray()
      .map((row) => row.name);

  test('版ごとの文は、決めたとおり（1：同期の台帳と、まとまり。2：つないだ端末。3：写しを消す予約。4：同期を止める印。5：前の時点に戻した印と、写しを消した時刻。6：つないだ端末の手がかり）。もう当てた版は、書き換えない（変えたら、ここで見える）', () => {
    expect(USER_SCHEMA).toStrictEqual([SYNC_TABLES, DEVICE_TABLES, ERASURE_TABLES, HOLD_TABLES, REWIND_TABLES, DEVICE_TRAIT_TABLES]);
    expect(USER_SCHEMA).toStrictEqual([
      [
        'CREATE TABLE sync_ledger (id INTEGER PRIMARY KEY CHECK (id = 1), body TEXT NOT NULL) STRICT',
        'CREATE TABLE sync_groups (n INTEGER PRIMARY KEY, toc TEXT NOT NULL, body TEXT NOT NULL) STRICT',
      ],
      ['CREATE TABLE sync_devices (name TEXT PRIMARY KEY, linked_at INTEGER NOT NULL) STRICT, WITHOUT ROWID'],
      ['CREATE TABLE copy_erasure (id INTEGER PRIMARY KEY CHECK (id = 1), requested_at INTEGER NOT NULL, due_at INTEGER NOT NULL) STRICT'],
      ['CREATE TABLE sync_hold (id INTEGER PRIMARY KEY CHECK (id = 1), held_at INTEGER NOT NULL) STRICT'],
      [
        'CREATE TABLE copy_mark (id INTEGER PRIMARY KEY CHECK (id = 1), settled INTEGER NOT NULL, how TEXT NOT NULL, broken INTEGER NOT NULL, leaving INTEGER) STRICT',
        'CREATE TABLE copy_erased (id INTEGER PRIMARY KEY CHECK (id = 1), at INTEGER NOT NULL) STRICT',
      ],
      ['CREATE TABLE sync_device_traits (name TEXT PRIMARY KEY, kind TEXT, system TEXT, browser TEXT) STRICT, WITHOUT ROWID'],
    ]);
  });

  /**
   * 版ごとの文が、新しい表を作る文だけか（DK-0077）。`migrate` は、入れ物の版のほうが新しくても、止めない。なので、足す版は、
   * 前の版のコードが、そのまま読み書きできる形にする。前の版のコードは、新しい表を、知らないので、読み書きは、前と同じ。
   * - `CREATE TABLE 名前 (…) STRICT` か、`… STRICT, WITHOUT ROWID`。`IF NOT EXISTS` を付けない。
   * - ほかの表を指さない（`REFERENCES` を書かない）。前までに作った表・版の表と、同じ名前にしない（大文字と小文字は、分けない）。
   * - 1つの文字列に、文は1つ（`;` を書かない）。名前を、引用符で囲まない。文の前に、何も書かない。
   * 列や索引を足す形が要るときは、前の版のコードで読み書きできることを確かめてから、ここを広げる。
   */
  const onlyNewTables = (schema: readonly (readonly string[])[]): boolean => {
    const made = new Set<string>(['schema_version']);
    for (const step of schema) {
      for (const statement of step) {
        if (/[;"`[\]]/.test(statement) || /\breferences\b/i.test(statement)) return false;
        const name = /^CREATE TABLE (\w+) \(.+\) STRICT(?:, WITHOUT ROWID)?$/s.exec(statement)?.[1]?.toLowerCase();
        if (name === undefined || made.has(name)) return false;
        made.add(name);
      }
    }
    return true;
  };
  const NEW_TABLE = 'CREATE TABLE extra_one (id INTEGER PRIMARY KEY) STRICT';
  /** 入れ物を、初めて起こしたときに、`migrate` が、読む行・書く行（手元の実行環境〔workerd〕が数えた数）。 */
  const FIRST_WAKE = { read: 11, written: 19 };

  test('決めた一覧（USER_SCHEMA）は、新しい表を作る文だけ（前の版のコードに戻しても、そのまま読み書きできる形）', () => {
    expect(onlyNewTables(USER_SCHEMA)).toBe(true);
  });

  test('見方が、新しい表を作る文だけを通す（列や索引を足す・変える・消す・中身を書く文は、通さない）', () => {
    const good: readonly (readonly (readonly string[])[])[] = [
      [],
      [...USER_SCHEMA, [NEW_TABLE]],
      [...USER_SCHEMA, [NEW_TABLE, 'CREATE TABLE extra_two (name TEXT PRIMARY KEY, at INTEGER NOT NULL CHECK (at >= 0)) STRICT, WITHOUT ROWID']],
      [...USER_SCHEMA, [NEW_TABLE], ['CREATE TABLE extra_two (id INTEGER PRIMARY KEY,\n  body TEXT NOT NULL) STRICT']],
    ];
    for (const schema of good) expect(onlyNewTables(schema), schema.flat().join(' | ')).toBe(true);
    const bad: readonly string[] = [
      // 前からある表を、変える・消す。
      'ALTER TABLE sync_devices ADD COLUMN label TEXT',
      'ALTER TABLE sync_devices RENAME TO devices',
      'ALTER TABLE sync_devices RENAME COLUMN name TO device',
      'ALTER TABLE sync_devices DROP COLUMN linked_at',
      'DROP TABLE sync_devices',
      'CREATE INDEX sync_devices_at ON sync_devices (linked_at)',
      'CREATE UNIQUE INDEX sync_devices_at ON sync_devices (linked_at)',
      'CREATE TRIGGER extra_trigger AFTER INSERT ON sync_devices BEGIN DELETE FROM sync_groups WHERE n = 0 END',
      'CREATE VIEW extra_view AS SELECT name FROM sync_devices',
      // 中身を書く（移す）。
      `INSERT INTO sync_devices (name, linked_at) VALUES ('x', 0)`,
      `UPDATE sync_ledger SET body = '{}'`,
      'DELETE FROM sync_groups',
      'CREATE TABLE extra_one AS SELECT name FROM sync_devices',
      // 新しい表でも、決めた形でないもの。
      'CREATE TABLE IF NOT EXISTS extra_one (id INTEGER PRIMARY KEY) STRICT',
      'CREATE TABLE extra_one (id INTEGER PRIMARY KEY)',
      'CREATE TABLE extra_one (id INTEGER PRIMARY KEY) WITHOUT ROWID',
      'CREATE TABLE "extra_one" (id INTEGER PRIMARY KEY) STRICT',
      'CREATE TABLE extra_one (id INTEGER PRIMARY KEY, name TEXT REFERENCES sync_devices (name)) STRICT',
      'CREATE TABLE extra_one (id INTEGER PRIMARY KEY, name TEXT references sync_devices (name) ON DELETE CASCADE) STRICT',
      'CREATE TABLE extra_one (id INTEGER PRIMARY KEY) STRICT; DROP TABLE sync_ledger',
      // 文を、2つ以上、1つの文字列に書く（頭と、終わりの形だけが、合う）。名前を、引用符で囲む。文の前に、注釈や、ほかの文を書く。
      'CREATE TABLE extra_one (id INTEGER PRIMARY KEY); DROP TABLE sync_ledger; CREATE TABLE extra_two (id INTEGER PRIMARY KEY) STRICT',
      'CREATE TABLE extra_one ("id" INTEGER PRIMARY KEY) STRICT',
      'CREATE TABLE extra_one (`id` INTEGER PRIMARY KEY) STRICT',
      'CREATE TABLE extra_one ([id] INTEGER PRIMARY KEY) STRICT',
      'DROP TABLE sync_ledger -- CREATE TABLE extra_one (id INTEGER PRIMARY KEY) STRICT',
      // 前までに作った表・版の表と、同じ名前。
      'CREATE TABLE sync_devices (name TEXT PRIMARY KEY) STRICT',
      'CREATE TABLE SYNC_LEDGER (id INTEGER PRIMARY KEY) STRICT',
      'CREATE TABLE schema_version (id INTEGER PRIMARY KEY) STRICT',
    ];
    for (const statement of bad) {
      expect(onlyNewTables([...USER_SCHEMA, [statement]]), statement).toBe(false);
      // 通る文と並べても、1つでも合わなければ、通さない。
      expect(onlyNewTables([...USER_SCHEMA, [NEW_TABLE, statement]]), statement).toBe(false);
    }
    // 同じ表を、2回作る（同じ版の中でも、別の版でも）。
    expect(onlyNewTables([...USER_SCHEMA, [NEW_TABLE, NEW_TABLE]])).toBe(false);
    expect(onlyNewTables([...USER_SCHEMA, [NEW_TABLE], [NEW_TABLE]])).toBe(false);
  });

  test('入れ物を、初めて起こしたとき（表が、まだ無い）は、表を作って、版を書く。2回めからは、読むだけ', async () => {
    await runInDurableObject(fresh(), (_instance, state) => {
      const sql = state.storage.sql;
      // 何も無い入れ物に、戻す（ここに来るまでに、入れ物は、もう、起きて、表を作っている）。
      for (const name of tablesOf(sql)) sql.exec(`DROP TABLE ${name}`);
      expect(tablesOf(sql)).toStrictEqual([]);
      const probe: Probe = { cursors: [] };
      migrate(watched(state.storage, probe));
      // 出す文は、11 個（版の表を作る・版を読む・表を作る 8 つ・版を書く）。書く行の数は、手元の実行環境が数えたもの。
      expect(probe.cursors).toHaveLength(11);
      expect(rowsOf(probe)).toStrictEqual({ read: FIRST_WAKE.read, written: FIRST_WAKE.written });
      expect(tablesOf(sql)).toStrictEqual(['copy_erased', 'copy_erasure', 'copy_mark', 'schema_version', 'sync_device_traits', 'sync_devices', 'sync_groups', 'sync_hold', 'sync_ledger']);
      expect(versionOf(sql)).toStrictEqual([{ version: 6 }]);
      // 2回めからは、版の表が、あるかを見て、版を読むだけ。
      migrate(watched(state.storage, probe));
      expect(probe.cursors).toHaveLength(2);
      expect(rowsOf(probe)).toStrictEqual({ read: 1, written: 0 });
    });
  });

  test('読むだけの口（一覧）や、受けない同期の要求が、入れ物を、初めて起こしても、表と、版の行は、出来ている（同期の台帳の行は、出来ない）', async () => {
    const wakes: readonly ((stub: ReturnType<typeof fresh>) => Promise<unknown>)[] = [
      (stub) => stub.listDevices(RUNNING),
      (stub) => stub.sync(bytesOf(requestOf(newDeviceMeta('device-9'))), RUNNING),
      (stub) => stub.sync(new TextEncoder().encode('{'), RUNNING),
    ];
    for (const wake of wakes) {
      const stub = fresh();
      await wake(stub);
      await runInDurableObject(stub, (_instance, state) => {
        const sql = state.storage.sql;
        expect(tablesOf(sql)).toStrictEqual(['copy_erased', 'copy_erasure', 'copy_mark', 'schema_version', 'sync_device_traits', 'sync_devices', 'sync_groups', 'sync_hold', 'sync_ledger']);
        expect(versionOf(sql)).toStrictEqual([{ version: 6 }]);
        expect(sql.exec('SELECT id FROM sync_ledger').toArray()).toStrictEqual([]);
        expect(rowsIn(sql)).toStrictEqual([]);
      });
    }
  });

  test('新しい入れ物は、動き始めたときに、いまの版（5）まで進んでいる。表は、8つ', async () => {
    await runInDurableObject(fresh(), (_instance, state) => {
      expect(versionOf(state.storage.sql)).toStrictEqual([{ version: 6 }]);
      expect(tablesOf(state.storage.sql)).toStrictEqual(['copy_erased', 'copy_erasure', 'copy_mark', 'schema_version', 'sync_device_traits', 'sync_devices', 'sync_groups', 'sync_hold', 'sync_ledger']);
    });
  });

  test('何回呼んでも、中身を変えない（同期の中身も、つないだ端末も）。書く行は、0', async () => {
    const stub = fresh();
    expect(await stub.linkDevice('device-1', RUNNING)).toBe('linked');
    expect((await stub.sync(bytesOf(requestOf(newDeviceMeta('device-1'))), RUNNING)).ok).toBe(true);
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      const snapshot = () => ({
        version: versionOf(sql),
        ledger: sql.exec('SELECT id, body FROM sync_ledger').toArray(),
        groups: sql.exec('SELECT n, toc, body FROM sync_groups').toArray(),
        devices: rowsIn(sql),
      });
      const before = snapshot();
      expect(before.ledger).toHaveLength(1);
      expect(before.devices).toHaveLength(1);
      // もう、いまの版の入れ物では、何も書かない（入れ物が動き始めるたびに、呼ぶ。書く行を、使わない）。
      const probe: Probe = { cursors: [] };
      migrate(watched(state.storage, probe));
      migrate(watched(state.storage, probe));
      expect(rowsOf(probe).written).toBe(0);
      expect(snapshot()).toStrictEqual(before);
    });
  });

  test('1つめの版の入れ物（同期の表だけ）は、いまの版（6）まで進む。同期の中身は、変わらない。つないだ端末は、空。写しを消す予約も、同期を止める印も、無い', async () => {
    const stub = fresh();
    expect(await stub.linkDevice('device-1', RUNNING)).toBe('linked');
    expect((await stub.sync(bytesOf(requestOf(newDeviceMeta('device-1'))), RUNNING)).ok).toBe(true);
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      // 1つめの版の形に、戻す（あとの版で足した表が、まだ無い）。
      sql.exec('DROP TABLE sync_devices');
      sql.exec('DROP TABLE sync_device_traits');
      sql.exec('DROP TABLE copy_erasure');
      sql.exec('DROP TABLE sync_hold');
      sql.exec('DROP TABLE copy_mark');
      sql.exec('DROP TABLE copy_erased');
      sql.exec('UPDATE schema_version SET version = 1');
      const ledger = sql.exec('SELECT id, body FROM sync_ledger').toArray();
      expect(ledger).toHaveLength(1);
      migrate(state.storage);
      expect(versionOf(sql)).toStrictEqual([{ version: 6 }]);
      expect(tablesOf(sql)).toStrictEqual(['copy_erased', 'copy_erasure', 'copy_mark', 'schema_version', 'sync_device_traits', 'sync_devices', 'sync_groups', 'sync_hold', 'sync_ledger']);
      expect(sql.exec('SELECT id, body FROM sync_ledger').toArray()).toStrictEqual(ledger);
      expect(rowsIn(sql)).toStrictEqual([]);
      expect(sql.exec('SELECT id FROM copy_erasure').toArray()).toStrictEqual([]);
      expect(sql.exec('SELECT id FROM sync_hold').toArray()).toStrictEqual([]);
    });
    // 進んだあとの入れ物は、前の版のあいだに同期していた端末の要求も、つなぐまで、受けない。
    expect(await stub.sync(bytesOf(requestOf(newDeviceMeta('device-1'))), RUNNING)).toStrictEqual({ ok: false, code: 'unlinked' });
  });

  test.each([
    ['2つめの版の入れ物（同期の表と、つないだ端末）', 2, ['copy_erasure', 'sync_hold', 'copy_mark', 'copy_erased', 'sync_device_traits'], 11],
    ['3つめの版の入れ物（同期の表と、つないだ端末と、写しを消す予約）', 3, ['sync_hold', 'copy_mark', 'copy_erased', 'sync_device_traits'], 9],
    ['4つめの版の入れ物（同期を止める印まで）', 4, ['copy_mark', 'copy_erased', 'sync_device_traits'], 7],
    ['5つめの版の入れ物（前の時点に戻した印まで）', 5, ['sync_device_traits'], 3],
  ] as const)('%sは、いまの版（6）に進む。同期の中身も、つないだ端末も、変わらない（端末は、続きから、同期できる）', async (_name, version, missing, written) => {
    const stub = fresh();
    expect(await stub.linkDevice('device-1', RUNNING)).toBe('linked');
    expect((await stub.sync(bytesOf(requestOf(newDeviceMeta('device-1'))), RUNNING)).ok).toBe(true);
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      // 前の版の形に、戻す（あとの版で足した表が、まだ無い）。
      for (const table of missing) sql.exec(`DROP TABLE ${table}`);
      sql.exec('UPDATE schema_version SET version = ?', version);
      const before = { ledger: sql.exec('SELECT id, body FROM sync_ledger').toArray(), groups: sql.exec('SELECT n, toc, body FROM sync_groups').toArray(), devices: rowsIn(sql) };
      expect(before.ledger).toHaveLength(1);
      expect(before.devices).toHaveLength(1);
      // 進めるのに、書く行は、手元の実行環境が数えた数：足す表1つに 2・版を書くのに 1。
      const probe: Probe = { cursors: [] };
      migrate(watched(state.storage, probe));
      expect(versionOf(sql)).toStrictEqual([{ version: 6 }]);
      expect(tablesOf(sql)).toStrictEqual(['copy_erased', 'copy_erasure', 'copy_mark', 'schema_version', 'sync_device_traits', 'sync_devices', 'sync_groups', 'sync_hold', 'sync_ledger']);
      expect({ ledger: sql.exec('SELECT id, body FROM sync_ledger').toArray(), groups: sql.exec('SELECT n, toc, body FROM sync_groups').toArray(), devices: rowsIn(sql) }).toStrictEqual(before);
      for (const table of missing) expect(sql.exec(`SELECT * FROM ${table}`).toArray(), table).toStrictEqual([]);
      expect(rowsOf(probe).written).toBe(written);
    });
    // 進んだあとも、つないだ端末の要求は、通る。予約も、止める印も、無い。
    expect((await stub.sync(bytesOf(requestOf(newDeviceMeta('device-1'))), RUNNING)).ok).toBe(true);
    expect(await stub.listDevices(RUNNING)).toMatchObject({ erasing: null, heldSince: null });
  });

  test('当てる途中で止まったら、何も当たらない（版も、進まない）。直せば、次に、当たる', async () => {
    await runInDurableObject(fresh(), (_instance, state) => {
      const sql = state.storage.sql;
      const broken = [...USER_SCHEMA, ['CREATE TABLE extra_one (id INTEGER PRIMARY KEY) STRICT', 'CREATE TABLE extra_one (id INTEGER PRIMARY KEY) STRICT']];
      expect(() => migrate(state.storage, broken)).toThrow();
      expect(versionOf(sql)).toStrictEqual([{ version: 6 }]);
      expect(tablesOf(sql)).not.toContain('extra_one');
      const fixed = [...USER_SCHEMA, ['CREATE TABLE extra_one (id INTEGER PRIMARY KEY) STRICT'], ['CREATE TABLE extra_two (id INTEGER PRIMARY KEY) STRICT']];
      migrate(state.storage, fixed);
      expect(versionOf(sql)).toStrictEqual([{ version: 8 }]);
      expect(tablesOf(sql)).toStrictEqual(['copy_erased', 'copy_erasure', 'copy_mark', 'extra_one', 'extra_two', 'schema_version', 'sync_device_traits', 'sync_devices', 'sync_groups', 'sync_hold', 'sync_ledger']);
      // 入れ物の版のほうが、新しいとき（前の版のコードが、動いた）：何もしない（投げない・版を、戻さない）。
      migrate(state.storage);
      expect(versionOf(sql)).toStrictEqual([{ version: 8 }]);
    });
  });

  test('入れ物の版のほうが新しい（前の版のコードに戻した）とき：前の版のコードが、そのまま読み書きできる（足した版が、新しい表を作る文だけなら）', async () => {
    const stub = fresh();
    const newer = [...USER_SCHEMA, [NEW_TABLE], ['CREATE TABLE extra_two (name TEXT PRIMARY KEY, at INTEGER NOT NULL) STRICT, WITHOUT ROWID']];
    expect(onlyNewTables(newer)).toBe(true);
    expect(await stub.linkDevice('device-1', RUNNING)).toBe('linked');
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      // 次の版のコードが、動いたことにする（表を2つ足して、中身も入れる）。
      migrate(state.storage, newer);
      sql.exec('INSERT INTO extra_one (id) VALUES (7)');
      expect(versionOf(sql)).toStrictEqual([{ version: 8 }]);
      // 前の版のコード（ここの `USER_SCHEMA` は、6つめの版まで）が、動き始める：投げない・書かない・版を、戻さない。
      const probe: Probe = { cursors: [] };
      migrate(watched(state.storage, probe));
      expect(rowsOf(probe).written).toBe(0);
      expect(versionOf(sql)).toStrictEqual([{ version: 8 }]);
    });
    // 前の版のコードの読み書き（入れ物の口は、6つめの版までしか知らない、今のコード）は、前と同じに通る。
    expect((await stub.listDevices(RUNNING)).devices.map((row) => row.device)).toStrictEqual(['device-1']);
    expect(await stub.linkDevice('device-2', RUNNING)).toBe('linked');
    const push = outgoing(SYNC_KINDS, edit(SYNC_KINDS, newMemoryDevice('device-1'), 'firstTimes', FIRST_TIMES_ID, { marks: ['tour.done'] })).request;
    const pushed = await stub.sync(bytesOf(push), RUNNING);
    expect(pushed.ok && syncResponseSchema.parse(JSON.parse(pushed.text))).toMatchObject({ status: 'ok', cursor: 1, results: [{ outcome: 'applied' }] });
    const pulled = await stub.sync(bytesOf(requestOf(newDeviceMeta('device-2'))), RUNNING);
    expect(pulled.ok && syncResponseSchema.parse(JSON.parse(pulled.text))).toMatchObject({ status: 'ok', cursor: 1 });
    expect(await stub.unlinkDevice('device-2', RUNNING)).toBe(true);
    expect(await stub.sync(bytesOf(requestOf(newDeviceMeta('device-2'))), RUNNING)).toStrictEqual({ ok: false, code: 'unlinked' });
    // 次の版のコードが足した表と、その中身は、そのまま（次の版のコードに、進め直せる。そのときも、何も当て直さない）。
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      expect(sql.exec('SELECT id FROM extra_one').toArray()).toStrictEqual([{ id: 7 }]);
      const probe: Probe = { cursors: [] };
      migrate(watched(state.storage, probe), newer);
      expect(rowsOf(probe).written).toBe(0);
      expect(versionOf(sql)).toStrictEqual([{ version: 8 }]);
      expect(tablesOf(sql)).toStrictEqual(['copy_erased', 'copy_erasure', 'copy_mark', 'extra_one', 'extra_two', 'schema_version', 'sync_device_traits', 'sync_devices', 'sync_groups', 'sync_hold', 'sync_ledger']);
    });
  });

  test('足す版の決まりは、前からある表の、中身の形にも当たる：台帳の行（JSON）に、今のコードの知らない欄が1つあるだけで（表を作る文は、足していない）、同期の要求は、どれも落ちる。つなぐ・一覧・外すは、通る', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stub = fresh();
    expect(await stub.linkDevice('device-1', RUNNING)).toBe('linked');
    const push = outgoing(SYNC_KINDS, edit(SYNC_KINDS, newMemoryDevice('device-1'), 'firstTimes', FIRST_TIMES_ID, { marks: ['tour.done'] })).request;
    expect((await stub.sync(bytesOf(push), RUNNING)).ok).toBe(true);
    // 次の版のコードが、台帳の行に、欄を1つ足して書いたあと、前の版のコード（今のコード）に戻した、という形にする。
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(`UPDATE sync_ledger SET body = json_set(body, '$.addedLater', 1)`);
      // 表の形の版は、同じ（版の文を足さない直しなので、版の番号では、見分けられない）。
      expect(versionOf(state.storage.sql)).toStrictEqual([{ version: USER_SCHEMA.length }]);
    });
    for (const request of [requestOf(newDeviceMeta('device-1')), push]) {
      let error: unknown = null;
      try {
        await stub.sync(bytesOf(request), RUNNING);
      } catch (thrown) {
        error = thrown;
      }
      expect(error).toMatchObject({ message: 'failed' });
    }
    expect(logged.mock.calls.map((call) => call.slice(0, 2))).toStrictEqual([
      ['user store failed', 'ZodError'],
      ['user store failed', 'ZodError'],
    ]);
    // 一覧の表は、台帳を読まないので、通る（つないでいない端末への断りも）。
    expect(await stub.linkDevice('device-2', RUNNING)).toBe('linked');
    expect((await stub.listDevices(RUNNING)).devices.map((row) => row.device)).toStrictEqual(['device-1', 'device-2']);
    expect(await stub.unlinkDevice('device-2', RUNNING)).toBe(true);
    expect(await stub.sync(bytesOf(requestOf(newDeviceMeta('device-2'))), RUNNING)).toStrictEqual({ ok: false, code: 'unlinked' });
    // 落ちた要求は、台帳を、書き換えていない。欄が無くなれば（次の版のコードに、進め直した・欄を外した）、また、通る。
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      expect(sql.exec<{ added: number }>(`SELECT json_extract(body, '$.addedLater') AS added FROM sync_ledger`).toArray()).toStrictEqual([{ added: 1 }]);
      sql.exec(`UPDATE sync_ledger SET body = json_remove(body, '$.addedLater')`);
    });
    const pulled = await stub.sync(bytesOf(requestOf(newDeviceMeta('device-1'))), RUNNING);
    expect(pulled.ok && syncResponseSchema.parse(JSON.parse(pulled.text))).toMatchObject({ status: 'ok', cursor: 1 });
  });
});

/** 入れ物に渡す本文（受け口が読んだままの、バイト）。 */
const bytesOf = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));

describe('入れ物の口（UserStore）：つなぐ・外す・一覧と、同期の要求の確かめ', () => {
  type Stub = ReturnType<typeof fresh>;
  const UNLINKED = { ok: false, code: 'unlinked' };
  const answerOf = (reply: SyncReply): SyncResponse => {
    if (!reply.ok) throw new Error(`refused: ${reply.code}`);
    return syncResponseSchema.parse(JSON.parse(reply.text));
  };
  /** 模型の端末で、1往復する（要求を作る → 入れ物 → 答えを当てる）。 */
  async function exchange(stub: Stub, device: MemoryDevice): Promise<{ device: MemoryDevice; response: SyncResponse }> {
    const out = outgoing(SYNC_KINDS, device);
    const response = answerOf(await stub.sync(bytesOf(out.request), RUNNING));
    return { device: incoming(SYNC_KINDS, out.device, out.request, response), response };
  }
  const marksOf = (device: MemoryDevice) => device.items.get(`firstTimes/${FIRST_TIMES_ID}`)?.value;
  /** 同期の表（台帳と、まとまり）の行の数。 */
  const syncRows = (stub: Stub) =>
    runInDurableObject(stub, (_instance, state) => ({
      ledger: state.storage.sql.exec<{ n: number }>('SELECT count(*) AS n FROM sync_ledger').one().n,
      groups: state.storage.sql.exec<{ n: number }>('SELECT count(*) AS n FROM sync_groups').one().n,
    }));

  test('つなぐ・一覧・外す。つないだ時刻は、入れ物の時計', async () => {
    const stub = fresh();
    expect(await stub.listDevices(RUNNING)).toStrictEqual({ devices: [], limit: DEVICE_LIMIT, erasing: null, heldSince: null });
    const before = Date.now();
    expect(await stub.linkDevice('device-1', RUNNING)).toBe('linked');
    const after = Date.now();
    const listed = await stub.listDevices(RUNNING);
    expect(listed.devices.map((d) => d.device)).toStrictEqual(['device-1']);
    expect(listed.devices[0]?.linkedAt).toBeGreaterThanOrEqual(before);
    expect(listed.devices[0]?.linkedAt).toBeLessThanOrEqual(after);
    expect(await stub.unlinkDevice('device-1', RUNNING)).toBe(true);
    expect(await stub.unlinkDevice('device-1', RUNNING)).toBe(false);
    expect(await stub.listDevices(RUNNING)).toStrictEqual({ devices: [], limit: DEVICE_LIMIT, erasing: null, heldSince: null });
  });

  test('つなぐ口の答え：一覧にあれば、linked（もう、あったときも）。いっぱいで、足せなければ、full（写しを消す予約が無ければ、erasing とは、答えない）', async () => {
    const stub = fresh();
    for (let i = 0; i < DEVICE_LIMIT; i++) expect(await stub.linkDevice(`device-${i}`, RUNNING), String(i)).toBe('linked');
    expect(await stub.linkDevice('one-more', RUNNING)).toBe('full');
    expect(await stub.linkDevice('device-7', RUNNING)).toBe('linked');
    const listed = await stub.listDevices(RUNNING);
    expect(listed.devices).toHaveLength(DEVICE_LIMIT);
    expect(listed.erasing).toBeNull();
  });

  test('一覧は、入れ物ごと（ほかの人の入れ物で、つないでも、こちらには、入らない）', async () => {
    const [one, two] = [fresh(), fresh()];
    expect(await one.linkDevice('device-1', RUNNING)).toBe('linked');
    expect((await two.listDevices(RUNNING)).devices).toStrictEqual([]);
    expect(await two.sync(bytesOf(requestOf(newDeviceMeta('device-1'))), RUNNING)).toStrictEqual(UNLINKED);
    expect((await one.sync(bytesOf(requestOf(newDeviceMeta('device-1'))), RUNNING)).ok).toBe(true);
  });

  test('つないでいない端末の要求は、unlinked。同期の表には、何も作らない・一覧にも、足さない。つなぐと、受ける', async () => {
    const stub = fresh();
    const request = bytesOf(requestOf(newDeviceMeta('device-1')));
    expect(await stub.sync(request, RUNNING)).toStrictEqual(UNLINKED);
    // 変更を載せた要求も、同じ（入らない）。
    const push = outgoing(SYNC_KINDS, edit(SYNC_KINDS, newMemoryDevice('device-1'), 'firstTimes', FIRST_TIMES_ID, { marks: ['tour.done'] })).request;
    expect(push.changes).toHaveLength(1);
    expect(await stub.sync(bytesOf(push), RUNNING)).toStrictEqual(UNLINKED);
    expect(await syncRows(stub)).toStrictEqual({ ledger: 0, groups: 0 });
    expect((await stub.listDevices(RUNNING)).devices).toStrictEqual([]);
    // ほかの端末を、つないでも、その端末は、つながらない。
    expect(await stub.linkDevice('device-2', RUNNING)).toBe('linked');
    expect(await stub.sync(request, RUNNING)).toStrictEqual(UNLINKED);
    expect(await syncRows(stub)).toStrictEqual({ ledger: 0, groups: 0 });
    // つなぐと、受ける（始めの要求で、台帳の行が、できる）。
    expect(await stub.linkDevice('device-1', RUNNING)).toBe('linked');
    expect(answerOf(await stub.sync(request, RUNNING))).toMatchObject({ status: 'ok', cursor: 0, rows: [] });
    expect(await syncRows(stub)).toStrictEqual({ ledger: 1, groups: 0 });
    expect(answerOf(await stub.sync(bytesOf(push), RUNNING))).toMatchObject({ status: 'ok', cursor: 1, results: [{ outcome: 'applied' }] });
  });

  test('読めない・形に合わない要求は、つないでいなくても、bad-request（端末の名前を、読めない）。形に合えば、版が違っても、unlinked が先', async () => {
    const stub = fresh();
    const BAD = { ok: false, code: 'bad-request' };
    expect(await stub.sync(bytesOf({ nope: true }), RUNNING)).toStrictEqual(BAD);
    expect(await stub.sync(bytesOf({ ...requestOf(newDeviceMeta('device-1')), device: '-bad name' }), RUNNING)).toStrictEqual(BAD);
    expect(await stub.sync(new Uint8Array(0), RUNNING)).toStrictEqual(BAD);
    const old = { ...requestOf(newDeviceMeta('device-1')), format: 0 };
    expect(await stub.sync(bytesOf(old), RUNNING)).toStrictEqual(UNLINKED);
    expect(await syncRows(stub)).toStrictEqual({ ledger: 0, groups: 0 });
    expect(await stub.linkDevice('device-1', RUNNING)).toBe('linked');
    expect(answerOf(await stub.sync(bytesOf(old), RUNNING))).toStrictEqual({ status: 'reload' });
  });

  test('外した端末の、次の要求は、unlinked。サーバーの写しは、残る（ほかの端末は、そのまま、受け取れる）。つなぎ直すと、また、受ける', async () => {
    const stub = fresh();
    for (const device of ['device-a', 'device-b']) expect(await stub.linkDevice(device, RUNNING)).toBe('linked');
    let a = edit(SYNC_KINDS, newMemoryDevice('device-a'), 'firstTimes', FIRST_TIMES_ID, { marks: ['tour.done'] });
    a = (await exchange(stub, a)).device;
    const before = await syncRows(stub);
    expect(before).toStrictEqual({ ledger: 1, groups: 1 });
    expect(await stub.unlinkDevice('device-a', RUNNING)).toBe(true);
    // 外した端末：受け取りに行くだけの要求も、変更を載せた要求も、断る。写しは、変わらない。
    expect(await stub.sync(bytesOf(outgoing(SYNC_KINDS, a).request), RUNNING)).toStrictEqual(UNLINKED);
    const more = outgoing(SYNC_KINDS, edit(SYNC_KINDS, a, 'firstTimes', FIRST_TIMES_ID, { marks: ['tour.done', 'tour.second'] }));
    expect(await stub.sync(bytesOf(more.request), RUNNING)).toStrictEqual(UNLINKED);
    expect(await syncRows(stub)).toStrictEqual(before);
    // つないだままの端末は、外した端末が書いた1件を、受け取れる。
    const b = (await exchange(stub, newMemoryDevice('device-b'))).device;
    expect(marksOf(b)).toStrictEqual({ marks: ['tour.done'] });
    // 全部の端末を外しても、写しは、残る。新しい端末を、つなげば、受け取れる。
    expect(await stub.unlinkDevice('device-b', RUNNING)).toBe(true);
    expect((await stub.listDevices(RUNNING)).devices).toStrictEqual([]);
    expect(await syncRows(stub)).toStrictEqual(before);
    expect(await stub.linkDevice('device-c', RUNNING)).toBe('linked');
    expect(marksOf((await exchange(stub, newMemoryDevice('device-c'))).device)).toStrictEqual({ marks: ['tour.done'] });
    // 外した端末を、つなぎ直すと、断られていた変更が、入る。
    expect(await stub.linkDevice('device-a', RUNNING)).toBe('linked');
    expect(answerOf(await stub.sync(bytesOf(more.request), RUNNING))).toMatchObject({ status: 'ok', cursor: 2, results: [{ outcome: 'applied' }] });
  });

  test('つないだ端末の要求1つで、一覧を読むのは、1行。写しを消す予約と、同期を止める印を見るのも、1行ずつまで（受け取るだけの要求は、何も書かない）', async () => {
    const stub = fresh();
    for (let i = 0; i < 5; i++) expect(await stub.linkDevice(`device-${i}`, RUNNING)).toBe('linked');
    const request = bytesOf(requestOf(newDeviceMeta('device-3')));
    expect((await stub.sync(request, RUNNING)).ok).toBe(true);
    // 本物の入れ物の、SQL の口を包んで、読んだ行・書いた行を数える（入れ物は、同じ口を、持ち続けている）。
    const cursors: { rowsRead: number; rowsWritten: number; query: string }[] = [];
    await runInDurableObject(stub, (_instance, state) => {
      const real = state.storage.sql.exec.bind(state.storage.sql);
      state.storage.sql.exec = ((query: string, ...bindings: unknown[]) => {
        const cursor = real(query, ...bindings);
        cursors.push(Object.assign(cursor, { query }));
        return cursor;
      }) as typeof state.storage.sql.exec;
    });
    expect((await stub.sync(request, RUNNING)).ok).toBe(true);
    await runInDurableObject(stub, (_instance, state) => {
      Reflect.deleteProperty(state.storage.sql, 'exec');
    });
    const devices = cursors.filter((cursor) => cursor.query.includes('sync_devices'));
    expect(devices.map((cursor) => [cursor.rowsRead, cursor.rowsWritten])).toStrictEqual([[1, 0]]);
    const erasure = cursors.filter((cursor) => cursor.query.includes('copy_erasure'));
    // 予約の行が無くても、手元の実行環境は、読んだ行を、1 と数える。
    expect(erasure.map((cursor) => [cursor.rowsRead, cursor.rowsWritten])).toStrictEqual([[1, 0]]);
    const hold = cursors.filter((cursor) => cursor.query.includes('sync_hold'));
    expect(hold.map((cursor) => [cursor.rowsRead, cursor.rowsWritten])).toStrictEqual([[1, 0]]);
    // 見る順は、予約・一覧・止める印（同期の表より前）。
    expect(cursors.slice(0, 3).map((cursor) => cursor.query)).toStrictEqual([
      'SELECT requested_at, due_at FROM copy_erasure WHERE id = 1',
      'SELECT 1 FROM sync_devices WHERE name = ?',
      'SELECT held_at FROM sync_hold WHERE id = 1',
    ]);
    expect(cursors.reduce((sum, cursor) => sum + cursor.rowsWritten, 0)).toBe(0);
    // つないでいない端末の要求は、予約を見る文と、一覧を見る文だけ（同期の表を、読まない）。
    cursors.length = 0;
    await runInDurableObject(stub, (_instance, state) => {
      const real = state.storage.sql.exec.bind(state.storage.sql);
      state.storage.sql.exec = ((query: string, ...bindings: unknown[]) => {
        const cursor = real(query, ...bindings);
        cursors.push(Object.assign(cursor, { query }));
        return cursor;
      }) as typeof state.storage.sql.exec;
    });
    expect(await stub.sync(bytesOf(requestOf(newDeviceMeta('stranger'))), RUNNING)).toStrictEqual(UNLINKED);
    await runInDurableObject(stub, (_instance, state) => {
      Reflect.deleteProperty(state.storage.sql, 'exec');
    });
    expect(cursors.map((cursor) => cursor.query)).toStrictEqual(['SELECT requested_at, due_at FROM copy_erasure WHERE id = 1', 'SELECT 1 FROM sync_devices WHERE name = ?']);
    expect(cursors.reduce((sum, cursor) => sum + cursor.rowsRead, 0)).toBeLessThanOrEqual(2);
    expect(cursors.reduce((sum, cursor) => sum + cursor.rowsWritten, 0)).toBe(0);
  });

  test('中で落ちたら、届くのは、決まった文の例外だけ。記録には、種類の名前と、位置だけ（つなぐ・外す・一覧・同期の確かめ・写しを消す予約を置く・取り消す・同期を止める・戻す）', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stub = fresh();
    expect(await stub.linkDevice('device-1', RUNNING)).toBe('linked');
    const SECRET = 'ここの文字は、どこにも出ない';
    // 本物の入れ物の、SQL の口を、投げるものに差し替える。
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec = () => {
        throw new TypeError(SECRET);
      };
    });
    const thrown = async (run: () => Promise<unknown>): Promise<unknown> => {
      try {
        await run();
      } catch (error) {
        return error;
      }
      return null;
    };
    const calls: readonly (() => Promise<unknown>)[] = [
      () => stub.linkDevice('device-2', RUNNING),
      () => stub.unlinkDevice('device-1', RUNNING),
      () => stub.listDevices(RUNNING),
      () => stub.sync(bytesOf(requestOf(newDeviceMeta('device-1'))), RUNNING),
      () => stub.eraseCopy(RUNNING),
      () => stub.keepCopy(RUNNING),
      () => stub.holdSync(RUNNING),
      () => stub.releaseSync(RUNNING),
    ];
    for (const [index, call] of calls.entries()) {
      const error = await thrown(call);
      if (!(error instanceof Error)) throw new Error(`not thrown: ${index}`);
      expect(error.message, String(index)).toBe('failed');
      expect(String(error.stack), String(index)).not.toContain(SECRET);
    }
    expect(logged.mock.calls.map((call) => call.slice(0, 2))).toStrictEqual(calls.map(() => ['user store failed', 'TypeError']));
    expect(JSON.stringify(logged.mock.calls)).not.toContain(SECRET);
    // どの口も、先に、写しを消す予約を見る（落ちるのは、そこ）。
    for (const call of logged.mock.calls) expect(call.slice(2).some((position) => /user\/erasure\.ts:\d+:\d+$/.test(String(position)))).toBe(true);
    // 差し替えを外すと、同じ入れ物が、また答える。落ちた呼び出しは、何も変えていない。
    await runInDurableObject(stub, (_instance, state) => {
      Reflect.deleteProperty(state.storage.sql, 'exec');
    });
    expect((await stub.listDevices(RUNNING)).devices.map((d) => d.device)).toStrictEqual(['device-1']);
  });

  test('形に合わない名前で、入れ物を、じかに呼んだら（道を通さない、呼ぶ側の誤り）、足さずに、決まった文の例外', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stub = fresh();
    let error: unknown = null;
    try {
      await stub.linkDevice('-bad name', RUNNING);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toMatchObject({ message: 'failed' });
    expect(logged.mock.calls.map((call) => call.slice(0, 2))).toStrictEqual([['user store failed', 'ZodError']]);
    expect(JSON.stringify(logged.mock.calls)).not.toContain('-bad name');
    expect((await stub.listDevices(RUNNING)).devices).toStrictEqual([]);
  });
});
