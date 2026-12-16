import { DATA_FORMAT_VERSION, RUN_FINISHED_MARK, RUN_SAVED_MARK, type FirstTimes } from '@eliterundb/domain';
import { SYNC_KINDS, type JsonObject, type SyncKindName, type SyncValues } from '@eliterundb/sync';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { LocalDb, toRow } from './db.ts';
import { exportRecords, type ExportFile } from './export.ts';
import { Records } from './records.ts';
import { DeviceStore } from './sync-store.ts';

// 自分のデータを、1つのファイルで受け取るときの中身（DK-0062）の試験。
// 入れ物と、読む・書く口は、本物（本物の種類の表）。IndexedDB は、試験のための、メモリの中の作り物（fake-indexeddb）。

const AT = Date.parse('2026-12-01T12:00:00+09:00');
const ID = {
  route1: '0f8fad5b-d9cb-469f-a165-70867728950e',
  route2: '6fa459ea-ee8a-4ca4-894e-db77e160355e',
  route3: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
  version: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  run: '9b2e4a8c-1d3f-4b6a-8c7d-2e5f6a7b8c9d',
};

/** 種類の形の確かめを通る値（通らなければ、試験の誤り）。 */
function valid<Name extends SyncKindName>(kind: Name, value: object): SyncValues[Name] {
  const json = JSON.parse(JSON.stringify(value)) as JsonObject;
  if (SYNC_KINDS[kind].idOf(json) === null) throw new Error(`${kind} の形に合わない：${JSON.stringify(value)}`);
  return json as unknown as SyncValues[Name];
}

const routeOf = (id: string, name = 'いつものルート'): SyncValues['route'] => valid('route', { id, name, currentVersion: ID.version, createdAt: AT });
const VERSION = valid('routeVersion', { id: ID.version, route: ID.route1, parent: null, createdAt: AT, stops: [] });
const RUN = valid('run', {
  id: ID.run,
  date: '2026-12-15',
  startedAt: null,
  route: { route: ID.route1, version: ID.version },
  outcome: 'finished',
  source: 'entered',
  timing: { kind: 'total', totalMs: 100_000 },
  kills: null,
  tsurumi: { cycle: null, layout: null, entered: null, fullRound: null },
  team: null,
});
const SCAN = valid('artifactScan', {
  observedAt: AT,
  pieces: [
    {
      piece: { set: 'set-a', slot: 'circlet', rarity: 5, level: 20, main: { stat: 'critRate', value10: 311 }, subs: [] },
      equippedBy: 'char-a',
    },
  ],
});

/** 何も入っていないときの、種類ごとの並び（種類の表の順）。 */
const EMPTY = Object.fromEntries(Object.keys(SYNC_KINDS).map((name) => [name, []]));

interface Bench {
  readonly db: LocalDb;
  readonly records: Records;
  readonly close: () => void;
}

function bench(): Bench {
  const db = new LocalDb('test', { indexedDB: new IDBFactory(), IDBKeyRange });
  const store = new DeviceStore(db, { newName: () => 'device-0' });
  return { db, records: new Records(db, store, () => AT), close: () => db.close() };
}

describe('自分のデータを、1つにまとめる（exportRecords）', () => {
  it('何も無ければ、種類ごとの空の並び（種類の表の、全部の種類）。形の版と、作った時刻が入る', async () => {
    const { db, close } = bench();
    try {
      const file = await exportRecords(db, 1_234);
      expect(file).toEqual({ app: 'eliterundb', format: DATA_FORMAT_VERSION, exportedAt: 1_234, records: EMPTY });
      expect(Object.keys(file.records)).toEqual(Object.keys(SYNC_KINDS));
    } finally {
      close();
    }
  });

  it('種類ごとに、今の値を、ID の順に入れる。消してあるもの・今の種類の表に無い種類は、入れない', async () => {
    const { db, records, close } = bench();
    try {
      // 書く順は、ID の順でない。
      for (const id of [ID.route3, ID.route1, ID.route2]) await records.put('route', routeOf(id));
      await records.put('routeVersion', VERSION);
      await records.put('artifactScan', SCAN);
      await records.remove('route', ID.route2);
      // 書き換えたものは、今の値。
      await records.put('route', routeOf(ID.route3, '名前を変えた'));
      // 種類の表から無くなった種類の行（主キーの順で、ほかの種類の間に入る名前も）。
      for (const kind of ['gone-kind', 'routeX', 'toString', '__proto__']) {
        await db.items.put(toRow({ kind, id: 'x', value: { id: 'x' }, seq: 0, own: {}, dirty: [], known: true, rejected: null, over: false, pass: 0 }));
      }
      const file = await exportRecords(db, 9);
      expect(file.records).toEqual({
        ...EMPTY,
        route: [routeOf(ID.route1), routeOf(ID.route3, '名前を変えた')],
        routeVersion: [VERSION],
        artifactScan: [SCAN],
      });
      expect(Object.keys(file.records)).toEqual(Object.keys(SYNC_KINDS));
      // ごみ箱・退避・知らせ・同期の台帳は、入れない。
      expect(await db.trash.count()).toBe(1);
      expect(JSON.stringify(file)).not.toContain(ID.route2);
      expect(Object.keys(file)).toEqual(['app', 'format', 'exportedAt', 'records']);
    } finally {
      close();
    }
  });

  it('初めて済ませたことの印（DK-0063）の欄も、ある（まだ無ければ、空の並び。あれば、その1件）', async () => {
    const { db, records, close } = bench();
    try {
      expect((await exportRecords(db, 1)).records.firstTimes).toEqual([]);
      await records.markOnce('tour.done');
      await records.put('run', RUN);
      const file = await exportRecords(db, 2);
      expect(file.records.firstTimes).toEqual([{ marks: [RUN_FINISHED_MARK, RUN_SAVED_MARK, 'tour.done'] }]);
      expect(file.records.run).toEqual([RUN]);
      expect(JSON.parse(JSON.stringify(file))).toEqual(file);
      expectTypeOf(file.records.firstTimes).toEqualTypeOf<readonly FirstTimes[]>();
    } finally {
      close();
    }
  });

  it('JSON にして、読み直しても、同じ値（ファイルに書ける値だけでできている）', async () => {
    const { db, records, close } = bench();
    try {
      await records.put('route', routeOf(ID.route1));
      await records.put('routeVersion', VERSION);
      await records.put('artifactScan', SCAN);
      const file = await exportRecords(db, 5);
      expect(JSON.parse(JSON.stringify(file))).toEqual(file);
    } finally {
      close();
    }
  });

  it('書き込みと重なっても、1回の書き込みの、途中の形が混ざらない（1回の読み込みで、全部を読む）', async () => {
    const { db, close } = bench();
    // 2つの種類の1件を、1回の書き込みで、同じ番号に書き換える。まとめた中身では、2つの番号が、いつも同じ。
    const both = async (generation: number): Promise<void> => {
      await db.transaction('rw', db.items, async () => {
        for (const kind of ['route', 'wishPool']) {
          await db.items.put(toRow({ kind, id: 'x', value: { generation }, seq: 0, own: {}, dirty: ['*'], known: false, rejected: null, over: false, pass: 0 }));
        }
      });
    };
    try {
      await both(0);
      const files: Promise<ExportFile>[] = [];
      const writes: Promise<void>[] = [];
      for (let generation = 1; generation <= 40; generation++) {
        writes.push(both(generation));
        files.push(exportRecords(db, generation));
      }
      await Promise.all(writes);
      const seen = (await Promise.all(files)).map((file) => {
        const route = file.records.route as unknown as readonly { generation: number }[];
        const pool = file.records.wishPool as unknown as readonly { generation: number }[];
        return [route[0]?.generation, pool[0]?.generation];
      });
      expect(seen.filter(([route, pool]) => route !== pool)).toEqual([]);
      // 書き込みと、本当に重なっている（いろいろな番号を見た）。
      expect(new Set(seen.map(([route]) => route)).size).toBeGreaterThan(1);
    } finally {
      close();
    }
  });

  it('型：種類の名前 → その種類の値の並び', () => {
    expectTypeOf<ExportFile['records']['route']>().toEqualTypeOf<readonly SyncValues['route'][]>();
    expectTypeOf<keyof ExportFile['records']>().toEqualTypeOf<SyncKindName>();
    expectTypeOf<ExportFile['app']>().toEqualTypeOf<'eliterundb'>();
  });
});
