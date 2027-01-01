import { NO_FIRST_TIMES, PUBLISH_ITEMS, RUN_FINISHED_MARK, RUN_SAVED_MARK, type FirstTimes, type OnceMark } from '@eliterundb/domain';
import {
  FIRST_TIMES_ID,
  PUBLISH_CHOICES_ID,
  SYNC_KINDS,
  SYNC_LIMITS,
  costOf,
  newMemoryServer,
  purge,
  readRequest,
  serve,
  type InvalidWhy,
  type JsonObject,
  type MemoryServer,
  type SyncKindName,
  type SyncQuota,
  type SyncValues,
} from '@eliterundb/sync';
import { Dexie, type DBCore, type DBCoreQuery } from 'dexie';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { watchLive } from '../app/watch.ts';
import { LocalDb, toRow } from './db.ts';
import {
  AddOnlyKindError,
  InvalidRecordError,
  Records,
  type Leftovers,
  type NoticeEntry,
  type PendingEntry,
  type PutKindName,
  type RecordMark,
  type RecordsHand,
  type StashEntry,
  type TrashEntry,
} from './records.ts';
import { DeviceStore, type Restored } from './sync-store.ts';

// 機能が、本人の作業データを、読む・書く口（DK-0059）の試験。
// 入れ物は、本物（`DeviceStore`。本物の種類の表）を、IndexedDB の作り物（fake-indexeddb）に載せる。
// 値は、本物の種類の形で作る（形の確かめを通ることを、作るときに確かめる）。

const ID = {
  route1: '0f8fad5b-d9cb-469f-a165-70867728950e',
  route2: '6fa459ea-ee8a-4ca4-894e-db77e160355e',
  route3: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
  route4: '3b241101-e2bb-4255-8caf-4136c566a962',
  version: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  draft: '16fd2706-8baf-433b-82eb-8c7fada847da',
  run: '9b2e4a8c-1d3f-4b6a-8c7d-2e5f6a7b8c9d',
};
const AT = Date.parse('2026-12-01T12:00:00+09:00');
const PIECE = {
  set: 'set-a',
  slot: 'circlet',
  rarity: 5,
  level: 20,
  main: { stat: 'critRate', value10: 311 },
  subs: [{ stat: 'critDamage', value10: 210 }],
};

/** 種類の形の確かめを通る値（通らなければ、試験の誤り）。 */
function valid<Name extends SyncKindName>(kind: Name, value: object): SyncValues[Name] {
  const json = JSON.parse(JSON.stringify(value)) as JsonObject;
  if (SYNC_KINDS[kind].idOf(json) === null) throw new Error(`${kind} の形に合わない：${JSON.stringify(value)}`);
  return json as unknown as SyncValues[Name];
}

const routeOf = (id: string, name = 'いつものルート'): SyncValues['route'] =>
  valid('route', { id, name, currentVersion: ID.version, createdAt: AT });
const ROUTE = routeOf(ID.route1);
const VERSION = valid('routeVersion', { id: ID.version, route: ID.route1, parent: null, createdAt: AT, stops: [] });
const DRAFT = valid('routeDraft', { id: ID.draft, origin: 'own', base: null, name: null, createdAt: AT, stops: [] });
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
const OWNED = valid('ownedCharacter', {
  character: 'char-a',
  level: 90,
  constellation: 2,
  talents: { normal: 1, skill: 9, burst: 10 },
  weapon: { weapon: 'weapon-a', level: 90, refinement: 1 },
  stats: null,
  observedAt: AT,
  origin: 'entered',
});
const SCAN = valid('artifactScan', { observedAt: AT, pieces: [{ piece: PIECE, equippedBy: 'char-a' }] });

/**
 * 1つの保存と、入れ物と、読む・書く口。`runner.poke` は、入れ物の `changed`（回す仕掛けの `poke` をつなぐ所）。
 * `reads` は、`watching` が真のあいだに、1件の表を読んだ形（主キーで引いた：`key`。範囲で読んだ：索引の名前。主キーなら、空）。
 * `writes` は、`watching` が真のあいだに、1件の表へ入れた行の名前（`種類/ID`）と、その書き込み（トランザクション）。
 * `failKind` の種類の行を入れたら、入れたあとで、その書き込みを失敗させる（1回の書き込みが、まるごと取り消されることを見る）。
 */
interface Bench {
  readonly db: LocalDb;
  readonly store: DeviceStore;
  readonly records: Records;
  readonly runner: { readonly poke: () => void };
  readonly now: { value: number };
  readonly probe: Probe;
  readonly close: () => void;
}

interface Probe {
  watching: boolean;
  reads: string[];
  writes: { readonly keys: readonly string[]; readonly transaction: unknown }[];
  failKind: string | null;
}

/** `device` は、この保存の名前（同じサーバーと話す、2つめの端末には、別の名前を渡す）。`factory` を渡せば、その IndexedDB を開く（同じ保存を、2つのタブで開く）。 */
function bench(device = 'device-0', factory: InstanceType<typeof IDBFactory> = new IDBFactory()): Bench {
  const db = new LocalDb('test', { indexedDB: factory, IDBKeyRange });
  const probe: Probe = { watching: false, reads: [], writes: [], failKind: null };
  const note = (table: string, read: string): void => {
    if (probe.watching && table === 'items') probe.reads.push(read);
  };
  const indexOf = (query: DBCoreQuery): string => (query.index.isPrimaryKey === true ? '' : (query.index.name ?? ''));
  db.use({
    stack: 'dbcore',
    name: 'probe',
    create: (down: DBCore): Partial<DBCore> => ({
      ...down,
      table: (name: string) => {
        const table = down.table(name);
        return {
          ...table,
          get: (req) => {
            note(name, 'key');
            return table.get(req);
          },
          getMany: (req) => {
            note(name, 'key');
            return table.getMany(req);
          },
          query: (req) => {
            note(name, indexOf(req.query));
            return table.query(req);
          },
          openCursor: (req) => {
            note(name, indexOf(req.query));
            return table.openCursor(req);
          },
          count: (req) => {
            note(name, indexOf(req.query));
            return table.count(req);
          },
          mutate: (req) => {
            const rows = name === 'items' && req.type === 'put' ? (req.values as { kind: string; id: string }[]) : [];
            if (probe.watching && rows.length > 0) probe.writes.push({ keys: rows.map((row) => `${row.kind}/${row.id}`), transaction: req.trans });
            const fails = probe.failKind !== null && rows.some((row) => row.kind === probe.failKind);
            return fails
              ? table.mutate(req).then(() => {
                  throw new Error(`${probe.failKind} の行の書き込みを止めた`);
                })
              : table.mutate(req);
          },
        };
      },
    }),
  });
  const runner = { poke: vi.fn() };
  const store = new DeviceStore(db, {
    newName: () => device,
    changed: () => {
      runner.poke();
    },
  });
  const now = { value: 1_800_000_000_000 };
  return { db, store, records: new Records(db, store, () => now.value), runner, now, probe, close: () => db.close() };
}

/** 保存の中身（全部の表）。 */
async function contents(db: LocalDb): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {};
  for (const table of db.tables) out[table.name] = await table.toArray();
  return out;
}

/** ほかの仕事に、順番を回しながら、`ready` が真になるまで待つ（なりそうになければ、投げる）。 */
async function until(ready: () => boolean): Promise<void> {
  for (let spins = 0; !ready(); spins++) {
    if (spins > 10_000) throw new Error('待ちきれない');
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
}

describe('本人の作業データを、読む・書く口（Records）', () => {
  it('put：形の確かめを通った値を書いて、値から決まる ID を返す。get・list で、同じ値が読める', async () => {
    const { records, store, close } = bench();
    try {
      expect(await records.put('route', ROUTE)).toBe(ID.route1);
      expect(await records.put('run', RUN)).toBe(ID.run);
      // ID が、値の `id` でない種類（キャラごと・1人に1つ）。
      expect(await records.put('ownedCharacter', OWNED)).toBe('char-a');
      expect(await records.put('artifactScan', SCAN)).toBe('scan');
      expect(await records.get('route', ID.route1)).toEqual(ROUTE);
      expect(await records.get('run', ID.run)).toEqual(RUN);
      expect(await records.get('ownedCharacter', 'char-a')).toEqual(OWNED);
      expect(await records.get('artifactScan', 'scan')).toEqual(SCAN);
      expect(await records.list('route')).toEqual([ROUTE]);
      // 入れ物に、送るものとして入っている（完走した実走を書いたので、その印も入る）。
      expect(await store.unsent()).toBe(5);
      expect(await records.firstTimes()).toEqual({ marks: [RUN_FINISHED_MARK, RUN_SAVED_MARK] });
    } finally {
      close();
    }
  });

  it('put：同じ ID の値を、書き換える。list は、1件のまま', async () => {
    const { records, close } = bench();
    try {
      await records.put('route', ROUTE);
      const renamed = routeOf(ID.route1, '名前を変えた');
      expect(await records.put('route', renamed)).toBe(ID.route1);
      expect(await records.get('route', ID.route1)).toEqual(renamed);
      expect(await records.list('route')).toEqual([renamed]);
    } finally {
      close();
    }
  });

  it('put：JSON に直した値を書く（undefined の項目は、落ちる）。渡した値を、あとで変えても、書いた値は、変わらない', async () => {
    const { records, db, close } = bench();
    try {
      const loose = { ...ROUTE, extra: undefined };
      expect(await records.put('route', loose)).toBe(ID.route1);
      const row = await db.items.get(['route', ID.route1]);
      expect(row?.value).toEqual(ROUTE);
      expect(Object.keys(row?.value ?? {})).not.toContain('extra');
      const mutable = { ...routeOf(ID.route2) };
      await records.put('route', mutable);
      Object.assign(mutable, { name: 'あとで変えた' });
      expect((await records.get('route', ID.route2))?.name).toBe('いつものルート');
    } finally {
      close();
    }
  });

  it('put：書いたら、入れ物の changed（回す仕掛けの poke）を、書き終えてから、1回呼ぶ。変わらない値では、呼ばない', async () => {
    const { records, runner, db, close } = bench();
    try {
      const seen: (JsonObject | null | undefined)[] = [];
      vi.mocked(runner.poke).mockImplementation(() => {
        // 呼ばれたときには、もう、書いてある（同じ保存の、別の読み手からも、見える）。
        void db.items.get(['route', ID.route1]).then((row) => seen.push(row?.value));
      });
      await records.put('route', ROUTE);
      await until(() => seen.length === 1);
      expect(runner.poke).toHaveBeenCalledTimes(1);
      expect(seen).toEqual([ROUTE]);
      await records.put('route', ROUTE);
      expect(runner.poke).toHaveBeenCalledTimes(1);
      await records.put('route', routeOf(ID.route1, '別の名前'));
      expect(runner.poke).toHaveBeenCalledTimes(2);
    } finally {
      close();
    }
  });

  const cycle: Record<string, unknown> = { ...ROUTE };
  cycle['self'] = cycle;
  it.each([
    ['項目が足りない', { id: ID.route1, name: 'x', createdAt: AT }],
    ['知らない項目がある', { ...ROUTE, extra: 1 }],
    ['型が違う', { ...ROUTE, createdAt: 'yesterday' }],
    ['数でない値（NaN は、JSON で null になる）', { ...ROUTE, createdAt: Number.NaN }],
    ['BigInt（JSON にできない）', { ...ROUTE, createdAt: 1n }],
    ['循環（JSON にできない）', cycle],
    ['いちばん外が、配列', [ROUTE]],
    ['いちばん外が、null', null],
    ['いちばん外が、文字', 'route'],
    ['いちばん外が、関数', () => ROUTE],
    ['Date（JSON では、文字になる）', new Date(AT)],
    ['ほかの種類の値', RUN],
  ] as const)('put：形に合わない値（%s）は、書かずに、InvalidRecordError を投げる。保存は、何も変わらず、poke も呼ばない', async (_name, value) => {
    const { records, runner, db, close } = bench();
    try {
      await records.put('run', RUN);
      vi.mocked(runner.poke).mockClear();
      const before = await contents(db);
      const error = await records.put('route', value as unknown as SyncValues['route']).then(
        () => null,
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(InvalidRecordError);
      expect(error).toBeInstanceOf(Error);
      expect(error).toMatchObject({ name: 'InvalidRecordError', kind: 'route' });
      expect(await contents(db)).toEqual(before);
      expect(runner.poke).not.toHaveBeenCalled();
    } finally {
      close();
    }
  });

  it('put：nullable の項目を undefined にした値は、JSON で項目が落ちるので、形に合わない（null には、直さない）', async () => {
    const { records, db, close } = bench();
    try {
      const value = { ...RUN, kills: undefined } as unknown as SyncValues['run'];
      await expect(records.put('run', value)).rejects.toThrow(InvalidRecordError);
      // 投げた誤りは、どの種類の値だったかを持つ。
      await expect(records.put('run', value)).rejects.toMatchObject({ name: 'InvalidRecordError', kind: 'run' });
      expect(await db.items.count()).toBe(0);
      expect(await db.ledger.count()).toBe(0);
    } finally {
      close();
    }
  });

  describe('put：JSON が、黙って null に変える値は、断る', () => {
    type Path = readonly (string | number)[];
    /** `base` の写しの、`path` の所を、`leaf` にした値。 */
    function at(base: object, path: Path, leaf: unknown): unknown {
      const copy = structuredClone(base) as Record<string | number, unknown>;
      let holder = copy;
      for (const step of path.slice(0, -1)) holder = holder[step] as Record<string | number, unknown>;
      const last = path[path.length - 1];
      if (last === undefined) throw new Error('path が空');
      holder[last] = leaf;
      return copy;
    }

    /** put が、書かずに、InvalidRecordError（その種類の名前つき）で断る。保存は、何も変わらず、poke も呼ばない。 */
    async function refused({ records, runner, db }: Bench, kind: string, value: unknown): Promise<void> {
      const before = await contents(db);
      const pokes = vi.mocked(runner.poke).mock.calls.length;
      const error = await records.put(kind as PutKindName, value as never).then(
        () => null,
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(InvalidRecordError);
      expect(error).toMatchObject({ name: 'InvalidRecordError', kind });
      expect(await contents(db)).toEqual(before);
      expect(runner.poke).toHaveBeenCalledTimes(pokes);
    }

    const SPLITS = valid('run', {
      ...RUN,
      source: 'video',
      timing: { kind: 'splits', totalMs: 100_000, splits: [{ at: 50_000, by: 'load', loadMs: 5_000 }] },
    });
    const NON_FINITE = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    // null を許す数の項目（JSON が null に変えると、形の確かめを通ってしまう）。
    const NULLABLE = [
      { kind: 'run', base: RUN, id: ID.run, path: ['kills'] },
      { kind: 'ownedCharacter', base: OWNED, id: 'char-a', path: ['level'] },
      { kind: 'ownedCharacter', base: OWNED, id: 'char-a', path: ['talents', 'skill'] },
      { kind: 'ownedCharacter', base: OWNED, id: 'char-a', path: ['weapon', 'refinement'] },
      { kind: 'run', base: SPLITS, id: ID.run, path: ['timing', 'splits', 0, 'loadMs'] },
    ] as const;
    // null を許さない数の項目。
    const REQUIRED = [
      { kind: 'route', base: ROUTE, path: ['createdAt'] },
      { kind: 'run', base: RUN, path: ['timing', 'totalMs'] },
      { kind: 'artifactScan', base: SCAN, path: ['pieces', 0, 'piece', 'main', 'value10'] },
    ] as const;

    it.each(NULLABLE.flatMap((field) => NON_FINITE.map((number) => ({ ...field, number, where: field.path.join('.') }))))(
      'null を許す数の項目（$kind の $where ）でも、$number は、断る。同じ所が null なら、通る',
      async ({ kind, base, id, path, number }) => {
        const bench_ = bench();
        try {
          await bench_.records.put('route', ROUTE);
          vi.mocked(bench_.runner.poke).mockClear();
          await refused(bench_, kind, at(base, path, number));
          // 断ったのは、数が、null に化けるから（null そのものは、形に合う）。
          const nulled = at(base, path, null);
          expect(await bench_.records.put(kind, nulled as never)).toBe(id);
          expect(await bench_.records.get(kind, id)).toEqual(nulled);
        } finally {
          bench_.close();
        }
      },
    );

    it.each(REQUIRED.flatMap((field) => NON_FINITE.map((number) => ({ ...field, number, where: field.path.join('.') }))))(
      'null を許さない数の項目（$kind の $where ）の $number も、断る',
      async ({ kind, base, path, number }) => {
        const bench_ = bench();
        try {
          await refused(bench_, kind, at(base, path, number));
        } finally {
          bench_.close();
        }
      },
    );

    // 並びの中の、値にならないもの（JSON は、null に変える）。穴は、`[a, , b]` の、間の空き。
    // 今の種類には、null を許す並びが無いので、見張りが無くても、形の確かめで断られる（見張りは、そういう並びを足したときのため）。
    const ENTRY = SCAN.pieces[0];
    const holed = (length: number, filled: Record<number, unknown>): unknown[] => {
      const list: unknown[] = [];
      list.length = length;
      for (const [index, item] of Object.entries(filled)) list[Number(index)] = item;
      // 埋めなかった所は、穴（undefined の入った所ではない）。
      expect(Object.keys(list)).toEqual(Object.keys(filled));
      return list;
    };
    it.each([
      ['undefined だけ（routeVersion の stops）', 'routeVersion', at(VERSION, ['stops'], [undefined])],
      ['穴だけ（routeVersion の stops）', 'routeVersion', at(VERSION, ['stops'], holed(1, {}))],
      ['終わりに undefined（artifactScan の pieces）', 'artifactScan', at(SCAN, ['pieces'], [ENTRY, undefined])],
      ['間に穴（artifactScan の pieces）', 'artifactScan', at(SCAN, ['pieces'], holed(3, { 0: ENTRY, 2: ENTRY }))],
      ['並びの中の組の中の並びに undefined（pieces.0.piece.subs）', 'artifactScan', at(SCAN, ['pieces', 0, 'piece', 'subs'], [...PIECE.subs, undefined])],
      ['並びの中の組の中の並びに穴（pieces.0.piece.subs）', 'artifactScan', at(SCAN, ['pieces', 0, 'piece', 'subs'], holed(2, { 1: PIECE.subs[0] }))],
      ['関数（run の splits）', 'run', at(SPLITS, ['timing', 'splits'], [{ at: 50_000, by: 'load', loadMs: 5_000 }, () => null])],
      ['シンボル（run の splits）', 'run', at(SPLITS, ['timing', 'splits'], [Symbol('split')])],
    ] as const)('並びの中の、値にならないもの（%s）は、断る', async (_name, kind, value) => {
      const bench_ = bench();
      try {
        await refused(bench_, kind, value);
      } finally {
        bench_.close();
      }
    });

    it('名前と値の組の中の undefined は、どの深さでも、項目が落ちるだけ（断らない）', async () => {
      const { records, db, close } = bench();
      try {
        const owned = { ...OWNED, talents: { ...OWNED.talents, extra: undefined }, weapon: { ...OWNED.weapon, extra: undefined } };
        expect(await records.put('ownedCharacter', owned as unknown as SyncValues['ownedCharacter'])).toBe('char-a');
        expect((await db.items.get(['ownedCharacter', 'char-a']))?.value).toEqual(OWNED);
        const scan = at(SCAN, ['pieces', 0], { ...ENTRY, extra: undefined, piece: { ...PIECE, extra: undefined } });
        expect(await records.put('artifactScan', scan as SyncValues['artifactScan'])).toBe('scan');
        expect((await db.items.get(['artifactScan', 'scan']))?.value).toEqual(SCAN);
      } finally {
        close();
      }
    });

    it.each(['nope', 'toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf', ''])(
      '知らない種類の名前（型を外して渡した。"%s"）も、InvalidRecordError で断る',
      async (name) => {
        const bench_ = bench();
        try {
          await bench_.records.put('route', ROUTE);
          vi.mocked(bench_.runner.poke).mockClear();
          await refused(bench_, name, ROUTE);
        } finally {
          bench_.close();
        }
      },
    );

    // `JSON.stringify` に通すと、null になる、ほかの値（型を外さないと、渡せない）。
    // 包んだ数（`new Number(NaN)`）は、数に戻されてから、null になる。時刻の読めない Date は、Date の `toJSON` が、null に変える。
    // 書く口は、JSON の値（null・真偽・文字・有限の数・並び・ふつうのオブジェクト）だけを通すので、どれも、断る。
    it.each([
      ['包んだ NaN（run の kills）', 'run', at(RUN, ['kills'], new Number(Number.NaN))],
      ['包んだ、有限の数（run の kills）', 'run', at(RUN, ['kills'], new Number(3))],
      ['時刻の読めない Date（ownedCharacter の level）', 'ownedCharacter', at(OWNED, ['level'], new Date(Number.NaN))],
      ['`toJSON` が null を返すオブジェクト（run の kills）', 'run', at(RUN, ['kills'], new (class { toJSON(): null { return null; } })())],
    ] as const)('JSON が null に変える、ほかの値（%s）も、断る', async (_name, kind, value) => {
      const bench_ = bench();
      try {
        await refused(bench_, kind, value);
      } finally {
        bench_.close();
      }
    });
  });

  it('put：-0 は、0 にして書く（JSON にしたときと、同じ値）', async () => {
    const { records, close } = bench();
    try {
      const id = await records.put('run', { ...RUN, kills: -0 });
      const read = await records.get('run', id);
      expect(Object.is(read?.kills, 0)).toBe(true);
    } finally {
      close();
    }
  });

  it('get：無い・消してある・ほかの種類の同じ ID は、undefined', async () => {
    const { records, close } = bench();
    try {
      expect(await records.get('route', ID.route1)).toBeUndefined();
      await records.put('route', ROUTE);
      await records.put('route', routeOf(ID.route2));
      await records.remove('route', ID.route2);
      expect(await records.get('route', ID.route2)).toBeUndefined();
      // 名前が、ほかの種類の名前の頭に当たる種類（route と routeDraft・routeVersion）も、混ざらない。
      expect(await records.get('routeDraft', ID.route1)).toBeUndefined();
      expect(await records.get('run', ID.route1)).toBeUndefined();
      expect(await records.get('route', ID.route1)).toEqual(ROUTE);
    } finally {
      close();
    }
  });

  it('list：その種類の全部を、ID の順に。消してあるものは除く。ほかの種類（頭が同じ名前の種類も）は、混ざらない', async () => {
    const { records, close } = bench();
    try {
      expect(await records.list('route')).toEqual([]);
      // 書く順は、ID の順でない。
      for (const id of [ID.route3, ID.route1, ID.route2]) await records.put('route', routeOf(id));
      await records.put('routeVersion', VERSION);
      await records.put('routeDraft', DRAFT);
      await records.put('run', RUN);
      expect((await records.list('route')).map((route) => route.id)).toEqual([ID.route1, ID.route2, ID.route3]);
      await records.remove('route', ID.route2);
      expect((await records.list('route')).map((route) => route.id)).toEqual([ID.route1, ID.route3]);
      expect(await records.list('routeVersion')).toEqual([VERSION]);
      expect(await records.list('routeDraft')).toEqual([DRAFT]);
      expect(await records.list('run')).toEqual([RUN]);
      expect(await records.list('wishPool')).toEqual([]);
      // ごみ箱から戻す（もう一度書く）と、また並ぶ。
      await records.put('route', routeOf(ID.route2));
      expect((await records.list('route')).map((route) => route.id)).toEqual([ID.route1, ID.route2, ID.route3]);
    } finally {
      close();
    }
  });

  it('remove：入れ物の erase に渡す（中身は、ごみ箱へ。時刻は、渡した時計）。poke を呼ぶ。無ければ、何もしない', async () => {
    const { records, runner, db, now, close } = bench();
    try {
      await records.put('route', ROUTE);
      vi.mocked(runner.poke).mockClear();
      now.value += 5_000;
      await records.remove('route', ID.route1);
      expect(runner.poke).toHaveBeenCalledTimes(1);
      const trash = await db.trash.toArray();
      expect(trash).toHaveLength(1);
      expect(trash[0]).toMatchObject({ kind: 'route', id: ID.route1, value: ROUTE, at: now.value });
      // 消したことも、送るもの。
      const row = await db.items.get(['route', ID.route1]);
      expect(row?.value).toBeNull();
      expect(row?.dirty.length).toBeGreaterThan(0);
      // 無いものを消しても、何も書かない。
      const before = await contents(db);
      await records.remove('route', ID.route2);
      await records.remove('run', ID.route1);
      expect(await contents(db)).toEqual(before);
      expect(runner.poke).toHaveBeenCalledTimes(1);
    } finally {
      close();
    }
  });

  it('remove：時計を渡さなければ、Date.now の時刻で、ごみ箱に入れる', async () => {
    const db = new LocalDb('test', { indexedDB: new IDBFactory(), IDBKeyRange });
    try {
      const store = new DeviceStore(db, { newName: () => 'device-0' });
      const records = new Records(db, store);
      await records.put('route', ROUTE);
      const from = Date.now();
      await records.remove('route', ID.route1);
      const to = Date.now();
      const at = (await db.trash.toArray())[0]?.at ?? 0;
      expect(at).toBeGreaterThanOrEqual(from);
      expect(at).toBeLessThanOrEqual(to);
    } finally {
      db.close();
    }
  });

  it('読むときは、確かめ直さない（保存に入っている値を、そのまま返す）', async () => {
    const { records, store, close } = bench();
    try {
      // 形の確かめを通らない値を、入れ物に、じかに入れる（ここを通らない書き込み）。
      const odd = { id: ID.route1, unexpected: true };
      await store.edit('route', ID.route1, odd);
      expect(await records.get('route', ID.route1)).toEqual(odd);
      expect(await records.list('route')).toEqual([odd]);
    } finally {
      close();
    }
  });

  it('型：種類の名前から、値の型が決まる（get・list・put）。知らない名前・ほかの種類の値は、型で断る', async () => {
    const { records, close } = bench();
    try {
      const id = await records.put('route', ROUTE);
      expectTypeOf(id).toEqualTypeOf<string>();
      expectTypeOf(await records.get('route', id)).toEqualTypeOf<SyncValues['route'] | undefined>();
      expectTypeOf(await records.get('ownedCharacter', 'char-a')).toEqualTypeOf<SyncValues['ownedCharacter'] | undefined>();
      expectTypeOf(await records.list('run')).toEqualTypeOf<SyncValues['run'][]>();
      expectTypeOf(await records.list('wishPool')).toEqualTypeOf<SyncValues['wishPool'][]>();
      expectTypeOf<Parameters<typeof records.put<'run'>>[1]>().toEqualTypeOf<SyncValues['run']>();
      expectTypeOf<Parameters<typeof records.remove>[0]>().toEqualTypeOf<PutKindName>();
      const typeOnly = (): void => {
        // @ts-expect-error 知らない種類の名前。
        void records.get('nope', 'x');
        // @ts-expect-error 知らない種類の名前。
        void records.remove('nope', 'x');
        // @ts-expect-error ほかの種類の値。
        void records.put('route', RUN);
        // @ts-expect-error 形に合わない値（型の上で、断る）。
        void records.put('route', { id: ID.route1 });
      };
      expectTypeOf(typeOnly).toBeFunction();
    } finally {
      close();
    }
  });
});

/** 模型のサーバー（本物の種類の表）。 */
interface Remote {
  server: MemoryServer;
  quota: SyncQuota;
}

/** 模型のサーバーが、答えを作る時刻。 */
const SERVED_AT = 1_800_000_000_000;

function newRemote(): Remote {
  return { server: newMemoryServer('e0'), quota: { totalBytes: 50_000_000, itemBytes: 2_000_000 } };
}

/** 入れ物が、模型のサーバーと、1往復する（通信に載せたのと同じに、文字にしてから読む）。送った変更の数を返す。 */
async function talk(store: DeviceStore, remote: Remote): Promise<number> {
  const request = await store.outgoing();
  const read = readRequest(JSON.parse(JSON.stringify(request)));
  if (read === null) throw new Error('要求が、形に合わない');
  const served = serve(SYNC_KINDS, remote.server, read, SERVED_AT, remote.quota);
  remote.server = served.server;
  await store.incoming(request, JSON.parse(JSON.stringify(served.response)), SERVED_AT);
  return request.changes.length;
}

/** 消した印を、全部掃除する（残す日数を過ぎた）。 */
function purgeAll(remote: Remote): void {
  remote.server = purge(remote.server, SERVED_AT + (SYNC_LIMITS.tombstoneDays + 1) * 86_400_000);
}

const SCAN_LATER = valid('artifactScan', { ...SCAN, observedAt: AT + 60_000 });

describe('ごみ箱・退避・知らせを、読む・戻す・捨てる口（Records）', () => {
  it('trash：ごみ箱の行を、新しい順（入った順の逆）に読む。値は、入れたときのまま', async () => {
    const { records, now, close } = bench();
    try {
      expect(await records.trash()).toEqual([]);
      await records.put('route', ROUTE);
      await records.put('run', RUN);
      now.value = 300;
      await records.remove('route', ID.route1);
      // 入れた時刻が、前より早くても、あとに入った行が、先。
      now.value = 100;
      await records.remove('run', ID.run);
      const trash = await records.trash();
      expect(trash.map(({ n: _n, ...rest }) => rest)).toEqual([
        { kind: 'run', id: ID.run, value: RUN, why: 'here', at: 100 },
        { kind: 'route', id: ID.route1, value: ROUTE, why: 'here', at: 300 },
      ]);
      const [first, second] = trash;
      expect((first?.n ?? 0) > (second?.n ?? 0)).toBe(true);
    } finally {
      close();
    }
  });

  it('trash・stash・notices：今の種類の表に無い種類の行は、出さない（ほかの行の順は、そのまま）', async () => {
    const { records, db, close } = bench();
    try {
      for (const kind of ['route', 'gone-kind', 'run', 'toString', 'constructor']) {
        await db.trash.add({ kind, id: 'x', value: { kind }, why: 'elsewhere', at: 1 });
        await db.stash.add({ kind, id: 'x', value: { kind }, whole: false, why: 'replaced', at: 1 });
        await db.notices.add({ kind, id: 'x', what: 'conflict', at: 1 });
      }
      expect((await records.trash()).map((entry) => entry.kind)).toEqual(['run', 'route']);
      expect((await records.stash()).map((entry) => entry.kind)).toEqual(['run', 'route']);
      expect((await records.notices()).map((entry) => entry.kind)).toEqual(['run', 'route']);
      expect(await db.trash.count()).toBe(5);
    } finally {
      close();
    }
  });

  it('stash・notices：新しい順に、行のまま読む（読むのは、確かめ直さない）', async () => {
    const { records, db, close } = bench();
    try {
      const rows = [
        { kind: 'route', id: ID.route1, value: { name: '前の名前' }, whole: false, why: 'replaced', at: 5 },
        { kind: 'run', id: ID.run, value: RUN, whole: true, why: 'lost', at: 3 },
        { kind: 'route', id: ID.route2, value: routeOf(ID.route2), whole: true, why: 'restored', at: 9 },
      ] as const;
      await db.stash.bulkAdd(rows);
      expect((await records.stash()).map(({ n: _n, ...rest }) => rest)).toEqual([...rows].reverse());
      await db.notices.bulkAdd([
        { kind: 'route', id: ID.route1, what: 'conflict', at: 2 },
        { kind: 'run', id: ID.run, what: 'rejected', at: 1 },
      ]);
      expect((await records.notices()).map(({ n: _n, ...rest }) => rest)).toEqual([
        { kind: 'run', id: ID.run, what: 'rejected', at: 1 },
        { kind: 'route', id: ID.route1, what: 'conflict', at: 2 },
      ]);
    } finally {
      close();
    }
  });

  it('leftovers：ごみ箱と退避の行に、同じ1件の、いまの値を添える（無い・消してあれば null）。1件が変わっても、見張りが読み直す', async () => {
    const { records, db, close } = bench();
    const before = { ...Dexie.dependencies };
    Dexie.dependencies.indexedDB = new IDBFactory();
    Dexie.dependencies.IDBKeyRange = IDBKeyRange;
    const got: unknown[] = [];
    const now = ({ trash, stash }: Leftovers) => [trash, stash].map((rows) => rows.map((row) => row.now));
    const stop = watchLive(async () => now(await records.leftovers()), (one) => got.push(one?.now));
    try {
      await vi.waitFor(() => expect(got).toEqual([[[], []]]));
      for (const id of [ID.route1, ID.route2]) await records.put('route', routeOf(id));
      await records.remove('route', ID.route1);
      await db.stash.bulkAdd([
        { kind: 'route', id: ID.route2, value: { name: '前の名前' }, whole: false, why: 'lost', at: 5 },
        { kind: 'route', id: ID.route1, value: { name: '前の名前' }, whole: false, why: 'lost', at: 6 },
        { kind: 'route', id: ID.route3, value: { name: '前の名前' }, whole: false, why: 'lost', at: 7 },
      ]);
      const { trash, stash } = await records.leftovers();
      expect(trash).toEqual([{ ...(await records.trash())[0], now: null }]);
      expect(stash.map(({ id, now: value }) => [id, value])).toEqual([[ID.route3, null], [ID.route1, null], [ID.route2, routeOf(ID.route2)]]);
      // 1件の表だけが変わったとき。
      await records.put('route', routeOf(ID.route3, 'あとから作った'));
      await vi.waitFor(() => expect(got.at(-1)).toEqual([[null], [routeOf(ID.route3, 'あとから作った'), null, routeOf(ID.route2)]]));
    } finally {
      stop();
      Object.assign(Dexie.dependencies, before);
      close();
    }
  });

  it('restoreTrash・restoreStash・discard：入れ物に、そのまま渡す（戻すときの時刻は、渡した時計）。答えも、そのまま返す', async () => {
    const db = new LocalDb('test', { indexedDB: new IDBFactory(), IDBKeyRange });
    try {
      const store = {
        write: vi.fn(),
        erase: vi.fn(),
        together: vi.fn(),
        restoreTrash: vi.fn(async (): Promise<Restored> => 'unreadable'),
        restoreStash: vi.fn(async (): Promise<Restored> => 'absent'),
        discard: vi.fn(async () => {}),
        link: vi.fn(async () => null),
        unsent: vi.fn(async () => 0),
        state: vi.fn(async () => ({ syncedAt: null, held: null })),
      };
      let clock = 41;
      const records = new Records(db, store, () => ++clock);
      expect(await records.restoreTrash(7)).toBe('unreadable');
      expect(await records.restoreStash(8)).toBe('absent');
      await records.discard('notices', 9);
      await records.discard('trash', 10);
      expect(store.restoreTrash.mock.calls).toEqual([[7, 42]]);
      expect(store.restoreStash.mock.calls).toEqual([[8, 43]]);
      expect(store.discard.mock.calls).toEqual([
        ['notices', 9],
        ['trash', 10],
      ]);
      expect(store.write).not.toHaveBeenCalled();
      expect(store.erase).not.toHaveBeenCalled();
    } finally {
      db.close();
    }
  });

  it('ID が決まっている種類（聖遺物のスキャン）：新しい取り込みを、ごみ箱から戻すと、今の値は、退避に残る。古い方へは、戻せない（older）。捨てれば、消える', async () => {
    const { records, runner, now, close } = bench();
    try {
      await records.put('artifactScan', SCAN_LATER);
      await records.remove('artifactScan', 'scan');
      await records.put('artifactScan', SCAN);
      vi.mocked(runner.poke).mockClear();
      now.value = 2_000;
      const [trashed] = await records.trash();
      if (trashed === undefined) throw new Error('ごみ箱が空');
      expect(await records.restoreTrash(trashed.n)).toBe('done');
      expect(await records.get('artifactScan', 'scan')).toEqual(SCAN_LATER);
      expect(await records.trash()).toEqual([]);
      const [undo] = await records.stash();
      expect(undo).toMatchObject({ kind: 'artifactScan', id: 'scan', value: SCAN, whole: true, why: 'restored', at: 2_000 });
      expect(runner.poke).toHaveBeenCalledTimes(1);
      // 古い取り込みは、新しい取り込みを、置き換えない（DK-0060）。
      now.value = 3_000;
      expect(await records.restoreStash(undo?.n ?? -1)).toBe('older');
      expect(await records.get('artifactScan', 'scan')).toEqual(SCAN_LATER);
      expect(await records.stash()).toEqual([undo]);
      expect(runner.poke).toHaveBeenCalledTimes(1);
      await records.discard('stash', undo?.n ?? -1);
      expect(await records.stash()).toEqual([]);
      expect(await records.restoreStash(undo?.n ?? -1)).toBe('missing');
      expect(runner.poke).toHaveBeenCalledTimes(1);
    } finally {
      close();
    }
  });

  it('型：ごみ箱・退避の値は、種類の名前で決まる。退避の項目だけの値は、その種類の一部。戻した答えは Restored', async () => {
    const { records, close } = bench();
    try {
      const [trash] = await records.trash();
      if (trash?.kind === 'route') expectTypeOf(trash.value).toEqualTypeOf<SyncValues['route']>();
      if (trash?.kind === 'artifactScan') expectTypeOf(trash.value).toEqualTypeOf<SyncValues['artifactScan']>();
      const [stash] = await records.stash();
      if (stash?.kind === 'run' && stash.whole) expectTypeOf(stash.value).toEqualTypeOf<SyncValues['run']>();
      if (stash?.kind === 'run' && !stash.whole) expectTypeOf(stash.value).toEqualTypeOf<Partial<SyncValues['run']>>();
      expectTypeOf<StashEntry['why']>().toEqualTypeOf<'lost' | 'replaced' | 'restored'>();
      expectTypeOf<TrashEntry['why']>().toEqualTypeOf<'here' | 'elsewhere' | 'gone'>();
      expectTypeOf<NoticeEntry['kind']>().toEqualTypeOf<SyncKindName>();
      expectTypeOf<NoticeEntry['what']>().toEqualTypeOf<'conflict' | 'gone' | 'kept' | 'rejected'>();
      expectTypeOf(await records.restoreTrash(1)).toEqualTypeOf<Restored>();
      expectTypeOf(await records.restoreStash(1)).toEqualTypeOf<Restored>();
      expectTypeOf<Restored>().toEqualTypeOf<'done' | 'missing' | 'unreadable' | 'absent' | 'older' | 'frozen'>();
      expectTypeOf<Parameters<typeof records.discard>[0]>().toEqualTypeOf<'trash' | 'stash' | 'notices'>();
      const typeOnly = (): void => {
        // @ts-expect-error 1件の表は、捨てる口では、消せない。
        void records.discard('items', 1);
      };
      expectTypeOf(typeOnly).toBeFunction();
    } finally {
      close();
    }
  });
});

describe('見ながら、作る・書き換える・消す口（Records の together。DK-0210）と、ルートの下書きの、見せる行（DK-0213）', () => {
  const stop = (x: number): object => ({ kind: 'enemyGroup', at: { map: '2', floor: null, x, y: 0 }, name: null, plannedCount: 1 });
  const draftOf = (id: string, ...at: number[]): SyncValues['routeDraft'] => valid('routeDraft', { id, origin: 'own', base: null, name: null, createdAt: AT, stops: at.map(stop) });
  const versionOf = (...at: number[]): SyncValues['routeVersion'] => valid('routeVersion', { id: ID.version, route: ID.route1, parent: null, createdAt: AT, stops: at.map(stop) });

  it('形に合わない値・初めて済ませたことの印は、断って、前に書いた分も、取り消す。書いた種類を、済んだあとで、1回ずつ知らせる', async () => {
    const { db, store, close } = bench();
    try {
      const wrote: SyncKindName[] = [];
      const records = new Records(db, store, () => AT, (kind) => wrote.push(kind));
      const attempts: [object, (hand: RecordsHand) => Promise<unknown>][] = [
        [InvalidRecordError, (hand) => hand.put('route', { ...ROUTE, name: '' })],
        [InvalidRecordError, (hand) => hand.put('nothing' as 'route', ROUTE)],
        [AddOnlyKindError, (hand) => hand.put('firstTimes' as 'route', ROUTE)],
        [AddOnlyKindError, (hand) => hand.remove('firstTimes' as 'route', FIRST_TIMES_ID)],
      ];
      for (const [error, attempt] of attempts) {
        const work = records.together(async (hand) => {
          await hand.put('route', ROUTE);
          await attempt(hand);
        });
        await expect(work).rejects.toThrow(error as new () => Error);
      }
      expect([await records.list('route'), wrote]).toEqual([[], []]);
      const answer = await records.together(async (hand) => {
        await hand.put('route', ROUTE);
        await hand.put('route', { ...ROUTE, name: '2つめ' });
        await hand.put('routeVersion', versionOf(1));
        await hand.remove('routeVersion', ID.version);
        return [await hand.get('route', ID.route1), await hand.get('routeVersion', ID.version), await hand.get('routeDraft', ID.draft)];
      });
      expect([answer, wrote]).toEqual([[{ ...ROUTE, name: '2つめ' }, null, undefined], ['route', 'routeVersion']]);
      expect((await records.trash()).map(({ kind, at }) => [kind, at])).toEqual([['routeVersion', AT]]);
      wrote.length = 0;
      await records.together(async (hand) => hand.put('route', { ...ROUTE, name: '2つめ' }));
      expect(wrote).toEqual([]);
    } finally {
      close();
    }
  });

  it('ごみ箱の一覧と件数は、中身が、どれかの版と同じ下書きと、空の下書きを、除く。下書きが無ければ、版を読まない', async () => {
    const { db, records, probe, close } = bench();
    try {
      await records.put('route', ROUTE);
      await records.put('routeVersion', versionOf(1, 2));
      await records.remove('route', ID.route1);
      probe.watching = true;
      expect((await records.leftovers()).trash).toHaveLength(1);
      // いまの値を引くだけ。
      expect(new Set(probe.reads)).toEqual(new Set(['key']));
      probe.watching = false;
      expect((await records.holdings()).trash).toBe(1);
      for (const [id, ...at] of [[ID.route1, 1, 2], [ID.route2, 2, 1], [ID.route3, 1], [ID.route4]] as const) {
        await records.put('routeDraft', draftOf(id, ...at));
        await records.remove('routeDraft', id);
      }
      expect((await records.leftovers()).trash.map(({ kind, id }) => [kind, id])).toEqual([['routeDraft', ID.route3], ['routeDraft', ID.route2], ['route', ID.route1]]);
      expect([(await records.holdings()).trash, (await records.trash()).length]).toEqual([3, 5]);
      const { trash, stash } = await records.putAside('routeDraft');
      expect([trash.map(({ id }) => id), stash]).toEqual([[ID.route4, ID.route3, ID.route2, ID.route1], []]);
      expect((await records.putAside('routeDraft', ID.route3)).trash.map(({ id }) => id)).toEqual([ID.route3]);
      // 前の形の行（点の列が、今の形で読めない）があっても、ほかの行は、読める。その行も、一覧に残る（戻せない、と出る）。
      const old: JsonObject[] = [{ name: null }, { stops: 'x' }, { stops: [null, null] }, { stops: [{ kind: 'warp' }] }];
      const oldVersions: JsonObject[] = [{}, { stops: 'x' }, { stops: [null] }];
      await db.trash.bulkAdd(old.map((value) => ({ kind: 'routeDraft', id: ID.draft, value, at: AT, why: 'gone' as const })));
      await db.items.bulkPut(oldVersions.map((value, n) => toRow({ kind: 'routeVersion', id: `old-${n}`, value, seq: 0, own: {}, dirty: ['*'], known: false, rejected: null, over: false, pass: 0 })));
      expect([(await records.leftovers()).trash.length, (await records.holdings()).trash]).toEqual([3 + old.length, 3 + old.length]);
    } finally {
      close();
    }
  });
});

describe('1件ごとの、同期の印を読む口（Records の mark・pending）', () => {
  it('mark：無い1件は undefined。書いただけ・届いたあと・サーバーが断った・上限で入らなかった・消して、まだ届いていない', async () => {
    const { records, store, close } = bench();
    const remote = newRemote();
    try {
      const fresh: RecordMark = { unsent: true, over: false, rejected: null };
      const settled: RecordMark = { unsent: false, over: false, rejected: null };
      expect(await records.mark('route', ID.route1)).toBeUndefined();
      await records.put('route', ROUTE);
      expect(await records.mark('route', ID.route1)).toEqual(fresh);
      // ほかの種類の、同じ ID は、別。
      expect(await records.mark('run', ID.route1)).toBeUndefined();
      await talk(store, remote);
      expect(await records.mark('route', ID.route1)).toEqual(settled);

      // サーバーが断った（作ったら変えない種類を、変えた）。本人が直すまで、届かない。
      await records.put('routeVersion', VERSION);
      await talk(store, remote);
      await records.put('routeVersion', { ...VERSION, createdAt: (AT + 1) as typeof VERSION.createdAt });
      await talk(store, remote);
      expect(await records.mark('routeVersion', ID.version)).toEqual({ unsent: true, over: false, rejected: 'frozen' });
      // 直せば、断られた印は、外れて、また送る。
      await records.put('routeVersion', VERSION);
      expect(await records.mark('routeVersion', ID.version)).toEqual(fresh);
      await talk(store, remote);
      expect(await records.mark('routeVersion', ID.version)).toEqual(settled);

      // 消して、まだ届いていない（読めば無いが、印はある）。届けば、送るものは無くなる。掃除されれば、覚えも無くなる。
      await records.remove('route', ID.route1);
      expect(await records.get('route', ID.route1)).toBeUndefined();
      expect(await records.mark('route', ID.route1)).toEqual(fresh);
      await talk(store, remote);
      expect(await records.mark('route', ID.route1)).toEqual(settled);
      purgeAll(remote);
      await talk(store, remote);
      expect(await records.mark('route', ID.route1)).toBeUndefined();

      // 保存量の上限で、入らなかった。
      const big = routeOf(ID.route2);
      remote.quota = { totalBytes: remote.server.meta.bytes + costOf({ value: big }) - 1, itemBytes: 10_000 };
      await records.put('route', big);
      await talk(store, remote);
      expect(await records.mark('route', ID.route2)).toEqual({ unsent: true, over: true, rejected: null });
    } finally {
      close();
    }
  });

  it('pending：届いていない1件だけを、種類 → ID の順に。消したものは removed。知らない種類は、出さない。届けば、消える', async () => {
    const { records, store, db, close } = bench();
    const remote = newRemote();
    try {
      expect(await records.pending()).toEqual([]);
      await records.put('route', routeOf(ID.route3));
      await talk(store, remote);
      expect(await records.pending()).toEqual([]);
      // 書く順は、並びの順でない。
      await records.put('run', RUN);
      await records.put('route', routeOf(ID.route2));
      await records.put('routeVersion', VERSION);
      await records.put('route', ROUTE);
      await records.remove('route', ID.route3);
      // 知らない種類の、送るものがある行（種類の表から、無くなった種類）。
      await db.items.bulkPut(
        ['gone-kind', 'toString'].map((kind) =>
          toRow({ kind, id: 'x', value: { id: 'x' }, seq: 0, own: {}, dirty: ['*'], known: false, rejected: null, over: false, pass: 0 }),
        ),
      );
      const entry = (kind: SyncKindName, id: string, removed = false): PendingEntry => ({ kind, id, removed, unsent: true, over: false, rejected: null });
      // 実走を書いたので、実走を残した印の1件も、届いていない（種類の名前の順で、先頭）。
      expect(await records.pending()).toEqual([
        entry('firstTimes', FIRST_TIMES_ID),
        entry('route', ID.route1),
        entry('route', ID.route2),
        entry('route', ID.route3, true),
        entry('routeVersion', ID.version),
        entry('run', ID.run),
      ]);
      await talk(store, remote);
      expect(await records.pending()).toEqual([]);
      // サーバーが断ったものは、本人が直すまで、届いていないまま。
      await records.put('routeVersion', { ...VERSION, createdAt: (AT + 1) as typeof VERSION.createdAt });
      await talk(store, remote);
      expect(await records.pending()).toEqual([{ ...entry('routeVersion', ID.version), rejected: 'frozen' }]);
      // 保存量の上限で、入らなかったものも、届いていないまま。
      const big = routeOf(ID.route4);
      remote.quota = { totalBytes: remote.server.meta.bytes + costOf({ value: big }) - 1, itemBytes: 10_000 };
      await records.put('route', big);
      await talk(store, remote);
      expect(await records.pending()).toEqual([
        { ...entry('route', ID.route4), over: true },
        { ...entry('routeVersion', ID.version), rejected: 'frozen' },
      ]);
    } finally {
      close();
    }
  });

  it('pending：消したことが届く前に、作り直した1件は、removed にしない（値が、生きている）', async () => {
    const { records, store, close } = bench();
    const remote = newRemote();
    try {
      await records.put('artifactScan', SCAN);
      await talk(store, remote);
      await records.remove('artifactScan', 'scan');
      expect(await records.pending()).toEqual([{ kind: 'artifactScan', id: 'scan', removed: true, unsent: true, over: false, rejected: null }]);
      await records.put('artifactScan', SCAN_LATER);
      expect(await records.pending()).toEqual([{ kind: 'artifactScan', id: 'scan', removed: false, unsent: true, over: false, rejected: null }]);
      expect(await records.mark('artifactScan', 'scan')).toEqual({ unsent: true, over: false, rejected: null });
    } finally {
      close();
    }
  });

  it('pending：読むのは、送るものの印（unsent の索引）の行だけ（全部の1件を、読まない）', async () => {
    const { records, store, probe, close } = bench();
    const remote = newRemote();
    try {
      for (const id of [ID.route1, ID.route2]) await records.put('route', routeOf(id));
      await talk(store, remote);
      await records.put('route', routeOf(ID.route3));
      probe.watching = true;
      expect((await records.pending()).map((entry) => entry.id)).toEqual([ID.route3]);
      expect(await records.mark('route', ID.route1)).toEqual({ unsent: false, over: false, rejected: null });
      probe.watching = false;
      expect(probe.reads).toEqual(['unsent', 'key']);
    } finally {
      close();
    }
  });

  it('型：mark・pending の形', async () => {
    const { records, close } = bench();
    try {
      expectTypeOf(await records.mark('route', ID.route1)).toEqualTypeOf<RecordMark | undefined>();
      expectTypeOf(await records.pending()).toEqualTypeOf<PendingEntry[]>();
      expectTypeOf<RecordMark['rejected']>().toEqualTypeOf<InvalidWhy | null>();
      expectTypeOf<PendingEntry['kind']>().toEqualTypeOf<SyncKindName>();
      const typeOnly = (): void => {
        // @ts-expect-error 知らない種類の名前。
        void records.mark('nope', 'x');
      };
      expectTypeOf(typeOnly).toBeFunction();
    } finally {
      close();
    }
  });
});

describe('初めて済ませたことの印を、読む・足す口（Records の firstTimes・markOnce。DK-0063）', () => {
  const RUN2 = valid('run', { ...RUN, id: '1b4e28ba-2fa1-41d2-883f-0016d3cca427' });
  const KEY = `firstTimes/${FIRST_TIMES_ID}`;

  /** `run` のあいだに、1件の表へ入れた行の名前（入れた順）と、使った書き込み（トランザクション）の数。 */
  async function written({ probe }: Bench, run: () => Promise<unknown>): Promise<{ keys: string[]; transactions: number }> {
    probe.writes = [];
    probe.watching = true;
    try {
      await run();
    } finally {
      probe.watching = false;
    }
    return { keys: probe.writes.flatMap((write) => write.keys), transactions: new Set(probe.writes.map((write) => write.transaction)).size };
  }

  it('firstTimes：まだ何も足していなければ、空（1件は、無い）。markOnce で足すと、文字の順に入る（1件に、まとめて持つ）', async () => {
    const { records, db, store, runner, close } = bench();
    try {
      expect(await records.firstTimes()).toEqual({ marks: [] });
      expect(await db.items.count()).toBe(0);
      for (const mark of ['tour.done', 'a.first', 'z9', 'a-first']) await records.markOnce(mark);
      const all = { marks: ['a-first', 'a.first', 'tour.done', 'z9'] };
      expect(await records.firstTimes()).toEqual(all);
      expect(await records.get('firstTimes', FIRST_TIMES_ID)).toEqual(all);
      expect((await db.items.toArray()).map((row) => [row.kind, row.id, row.value])).toEqual([['firstTimes', FIRST_TIMES_ID, all]]);
      expect(runner.poke).toHaveBeenCalledTimes(4);
      expect(await store.unsent()).toBe(1);
      // まだ何も足していないときに返す値は、共有の空の値（凍らせてあるので、書き換えられない）。
      expect(NO_FIRST_TIMES).toEqual({ marks: [] });
    } finally {
      close();
    }
  });

  it('markOnce：もう付いている印は、何も書かない（poke も呼ばない）', async () => {
    const bench_ = bench();
    const { records, db, runner, close } = bench_;
    try {
      await records.markOnce('a');
      await records.markOnce('b');
      vi.mocked(runner.poke).mockClear();
      const before = await contents(db);
      expect(await written(bench_, () => Promise.all([records.markOnce('a'), records.markOnce('b')]))).toEqual({ keys: [], transactions: 0 });
      expect(await contents(db)).toEqual(before);
      expect(runner.poke).not.toHaveBeenCalled();
    } finally {
      close();
    }
  });

  const BAD_MARKS: readonly (readonly [unknown, string])[] = [
    ['', '空'],
    ['A', '英大文字'],
    ['a b', '空白'],
    ['a..b', '. が続く'],
    ['1a', '数字で始まる'],
    ['x'.repeat(65), '65 字'],
    [1, '数（型を外して渡した）'],
    [null, 'null（型を外して渡した）'],
    [undefined, 'undefined（型を外して渡した）'],
    [['a'], '並び（型を外して渡した）'],
  ];
  it.each(BAD_MARKS)(
    'markOnce：書き方に合わない名前（%s：%s）は、書かずに、InvalidRecordError（種類は firstTimes）。保存は、何も変わらず、poke も呼ばない',
    async (mark) => {
      const { records, db, runner, close } = bench();
      try {
        await records.markOnce('a');
        vi.mocked(runner.poke).mockClear();
        const before = await contents(db);
        const error = await records.markOnce(mark as unknown as OnceMark).then(
          () => null,
          (thrown: unknown) => thrown,
        );
        expect(error).toBeInstanceOf(InvalidRecordError);
        expect(error).toMatchObject({ name: 'InvalidRecordError', kind: 'firstTimes' });
        expect(await contents(db)).toEqual(before);
        expect(runner.poke).not.toHaveBeenCalled();
      } finally {
        close();
      }
    },
  );

  it('2つのタブ（同じ保存を、2つの入れ物で開く）が、別々の印を、同時に足しても、どちらも残る', async () => {
    const factory = new IDBFactory();
    const tabs = [bench('device-0', factory), bench('device-0', factory)] as const;
    try {
      const expected: string[] = [];
      for (let round = 0; round < 10; round++) {
        await Promise.all([tabs[0].records.markOnce(`one.${round}`), tabs[1].records.markOnce(`two.${round}`)]);
        expected.push(`one.${round}`, `two.${round}`);
      }
      // 一度に、たくさん。同じ印を、両方のタブが足すことも、混ぜる。
      await Promise.all(Array.from({ length: 30 }, (_, index) => (tabs[index % 2] as Bench).records.markOnce(`all.${Math.floor(index / 3)}`)));
      expected.push(...Array.from({ length: 10 }, (_, index) => `all.${index}`));
      const all = { marks: [...expected].sort() };
      for (const tab of tabs) expect(await tab.records.firstTimes()).toEqual(all);
      expect(await tabs[0].db.items.count()).toBe(1);
    } finally {
      for (const tab of tabs) tab.close();
    }
  });

  it("put('run')：実走と、実走を残した印が、1回の書き込みで入る（changed は1回）。途中で止まったら、どちらも入らない", async () => {
    const bench_ = bench();
    const { records, db, runner, probe, close } = bench_;
    try {
      // 印の行で止めると、実走も入らない。
      probe.failKind = 'firstTimes';
      await expect(records.put('run', RUN)).rejects.toThrow('firstTimes の行の書き込みを止めた');
      expect(await db.items.count()).toBe(0);
      expect(runner.poke).not.toHaveBeenCalled();
      probe.failKind = null;
      const { keys, transactions } = await written(bench_, () => records.put('run', RUN));
      // 入る順は、問わない（送る順は、種類の表の順で決まる）。
      expect({ keys: [...keys].sort(), transactions }).toEqual({ keys: [KEY, `run/${ID.run}`].sort(), transactions: 1 });
      expect(runner.poke).toHaveBeenCalledTimes(1);
      expect(await records.get('run', ID.run)).toEqual(RUN);
      expect(await records.firstTimes()).toEqual({ marks: [RUN_FINISHED_MARK, RUN_SAVED_MARK] });
    } finally {
      close();
    }
  });

  it("put('run')：中断した実走では、実走を残した印だけ。完走した実走で、完走の印も付く。中断に直しても、消しても、付いたまま", async () => {
    const bench_ = bench();
    const { records, close } = bench_;
    try {
      const STOPPED = valid('run', { ...RUN, outcome: 'interrupted' });
      const STOPPED2 = valid('run', { ...RUN2, outcome: 'interrupted' });
      await records.put('run', STOPPED);
      expect(await records.firstTimes()).toEqual({ marks: [RUN_SAVED_MARK] });
      // 中断した実走を、もう1つ書いても、印の1件は、書き直さない。
      expect(await written(bench_, () => records.put('run', STOPPED2))).toEqual({ keys: [`run/${RUN2.id}`], transactions: 1 });
      // 同じ実走を、完走に直すと、完走の印が、同じ書き込みで足される。
      const fixed = await written(bench_, () => records.put('run', RUN));
      expect({ keys: [...fixed.keys].sort(), transactions: fixed.transactions }).toEqual({ keys: [KEY, `run/${ID.run}`].sort(), transactions: 1 });
      const both = { marks: [RUN_FINISHED_MARK, RUN_SAVED_MARK] };
      expect(await records.firstTimes()).toEqual(both);
      // 中断に直しても、消しても、付いたまま（印の1件は、書き直さない）。
      expect(await written(bench_, () => records.put('run', STOPPED))).toEqual({ keys: [`run/${ID.run}`], transactions: 1 });
      expect(await records.firstTimes()).toEqual(both);
      await records.remove('run', ID.run);
      await records.remove('run', RUN2.id);
      expect(await records.list('run')).toEqual([]);
      expect(await records.firstTimes()).toEqual(both);
    } finally {
      close();
    }
  });

  it("put('run')：その実走を消しても、ごみ箱から戻しても、印は付いたまま。2つめの実走では、印の1件を書かない", async () => {
    const bench_ = bench();
    const { records, store, db, runner, close } = bench_;
    const remote = newRemote();
    try {
      await records.markOnce('tour.done');
      await records.put('run', RUN);
      const marked = { marks: [RUN_FINISHED_MARK, RUN_SAVED_MARK, 'tour.done'] };
      expect(await records.firstTimes()).toEqual(marked);
      await records.remove('run', ID.run);
      expect(await records.get('run', ID.run)).toBeUndefined();
      expect(await records.firstTimes()).toEqual(marked);
      const [trashed, ...more] = await records.trash();
      if (trashed === undefined) throw new Error('ごみ箱が空');
      expect(more).toEqual([]);
      expect(trashed).toMatchObject({ kind: 'run', id: ID.run });
      expect(await records.restoreTrash(trashed.n)).toBe('done');
      expect(await records.get('run', ID.run)).toEqual(RUN);
      expect(await records.firstTimes()).toEqual(marked);
      // 届けてから、2つめの実走を書く。印の1件は、書き直さない（送るものにも、ならない）。
      await talk(store, remote);
      expect(await store.unsent()).toBe(0);
      const row = await db.items.get(['firstTimes', FIRST_TIMES_ID]);
      vi.mocked(runner.poke).mockClear();
      expect(await written(bench_, () => records.put('run', RUN2))).toEqual({ keys: [`run/${RUN2.id}`], transactions: 1 });
      expect(runner.poke).toHaveBeenCalledTimes(1);
      expect(await db.items.get(['firstTimes', FIRST_TIMES_ID])).toEqual(row);
      expect(await store.unsent()).toBe(1);
      expect(await records.mark('firstTimes', FIRST_TIMES_ID)).toEqual({ unsent: false, over: false, rejected: null });
    } finally {
      close();
    }
  });

  it('実走でない種類を書いても、印は付かない', async () => {
    const bench_ = bench();
    const { records, close } = bench_;
    try {
      const { keys } = await written(bench_, async () => {
        await records.put('route', ROUTE);
        await records.put('routeVersion', VERSION);
        await records.put('routeDraft', DRAFT);
        await records.put('ownedCharacter', OWNED);
        await records.put('artifactScan', SCAN);
      });
      expect(keys).toEqual([`route/${ID.route1}`, `routeVersion/${ID.version}`, `routeDraft/${ID.draft}`, 'ownedCharacter/char-a', 'artifactScan/scan']);
      expect(await records.firstTimes()).toEqual({ marks: [] });
      expect(await records.get('firstTimes', FIRST_TIMES_ID)).toBeUndefined();
    } finally {
      close();
    }
  });

  it.each([
    ['順でない', { marks: ['b', 'a'] }],
    ['重なる', { marks: ['a', 'a'] }],
    ['書き方に合わない印', { marks: ['A'] }],
    ['知らない欄', { marks: ['a'], extra: 1 }],
    ['印の並びが無い', { other: true }],
  ] as const)('印の1件が、読めない中身（%s）のとき：markOnce も、put(run) も、その1件に触らない（投げない）。実走は、入る', async (_name, odd) => {
    const bench_ = bench();
    const { records, store, db, runner, close } = bench_;
    try {
      // 形の確かめを通らない値を、入れ物に、じかに入れる（ここを通らない書き込み）。
      await store.edit('firstTimes', FIRST_TIMES_ID, odd as unknown as JsonObject);
      const row = await db.items.get(['firstTimes', FIRST_TIMES_ID]);
      expect(row?.value).toEqual(odd);
      vi.mocked(runner.poke).mockClear();
      expect(await written(bench_, () => records.markOnce('c'))).toEqual({ keys: [], transactions: 0 });
      expect(runner.poke).not.toHaveBeenCalled();
      expect(await written(bench_, () => records.put('run', RUN))).toEqual({ keys: [`run/${ID.run}`], transactions: 1 });
      expect(runner.poke).toHaveBeenCalledTimes(1);
      expect(await records.get('run', ID.run)).toEqual(RUN);
      expect(await db.items.get(['firstTimes', FIRST_TIMES_ID])).toEqual(row);
      // 読む口は、読めない中身を、空として返す（投げない。保存の中身は、そのまま）。
      expect(await records.firstTimes()).toBe(NO_FIRST_TIMES);
      expect(await db.items.get(['firstTimes', FIRST_TIMES_ID])).toEqual(row);
    } finally {
      close();
    }
  });

  it('印の1件は、丸ごと書けない・消せない（型を外して呼んでも、AddOnlyKindError。何も書かず、印は減らない）', async () => {
    const bench_ = bench();
    const { records, db, runner, close } = bench_;
    try {
      await records.markOnce('a');
      await records.markOnce('b');
      const before = await contents(db);
      vi.mocked(runner.poke).mockClear();
      // 型を外した呼び方（形に合う値でも、少ない印でも、同じに断る）。
      const loose = records as unknown as { put(kind: string, value: unknown): Promise<string>; remove(kind: string, id: string): Promise<void> };
      for (const value of [{ marks: [] }, { marks: ['a'] }, { marks: ['a', 'b', 'c'] }, { other: 1 }]) {
        const run = written(bench_, () => loose.put('firstTimes', value));
        await expect(run).rejects.toBeInstanceOf(AddOnlyKindError);
      }
      await expect(written(bench_, () => loose.remove('firstTimes', FIRST_TIMES_ID))).rejects.toBeInstanceOf(AddOnlyKindError);
      expect(bench_.probe.writes).toEqual([]);
      expect(runner.poke).not.toHaveBeenCalled();
      expect(await contents(db)).toEqual(before);
      expect(await records.firstTimes()).toEqual({ marks: ['a', 'b'] });
      expect(await records.trash()).toEqual([]);
      // ほかの種類は、今までどおり、消せる。
      await records.put('run', RUN);
      await records.remove('run', ID.run);
      expect(await records.get('run', ID.run)).toBeUndefined();
      const typeOnly = (): void => {
        // @ts-expect-error 印の1件は、消す口では、消せない。
        void records.remove('firstTimes', FIRST_TIMES_ID);
      };
      expectTypeOf(typeOnly).toBeFunction();
    } finally {
      close();
    }
  });

  it('型：put は、印の種類を受けない（印は、markOnce で足す）。firstTimes は、印の集まりを返す', async () => {
    const { records, close } = bench();
    try {
      expectTypeOf<PutKindName>().toEqualTypeOf<Exclude<SyncKindName, 'firstTimes'>>();
      expectTypeOf<Parameters<typeof records.put>[0]>().toEqualTypeOf<PutKindName>();
      expectTypeOf(await records.firstTimes()).toEqualTypeOf<FirstTimes>();
      expectTypeOf<FirstTimes>().toEqualTypeOf<{ readonly marks: readonly string[] }>();
      expectTypeOf<Parameters<typeof records.markOnce>>().toEqualTypeOf<[OnceMark]>();
      expectTypeOf<ReturnType<typeof records.markOnce>>().toEqualTypeOf<Promise<void>>();
      expectTypeOf(await records.get('firstTimes', FIRST_TIMES_ID)).toEqualTypeOf<FirstTimes | undefined>();
      const typeOnly = (): void => {
        // @ts-expect-error 印の1件は、丸ごと書く口では、書けない。
        void records.put('firstTimes', NO_FIRST_TIMES);
      };
      expectTypeOf(typeOnly).toBeFunction();
    } finally {
      close();
    }
  });

  it('同期まで：足した印は、模型のサーバーに届く。もう1台が、別の印を足していれば、どちらも、両方を持つ（ぶつかった扱いにならない）', async () => {
    const one = bench('device-0');
    const two = bench('device-1');
    const remote = newRemote();
    try {
      await one.records.markOnce('tour.done');
      expect(await talk(one.store, remote)).toBe(1);
      expect(remote.server.items.get(KEY)?.value).toEqual({ marks: ['tour.done'] });
      // もう1台は、まだ受け取らないうちに、実走を書く（実走を残した印が、付く）。
      await two.records.put('run', RUN);
      expect(await talk(two.store, remote)).toBe(2);
      expect(await talk(one.store, remote)).toBe(0);
      const all = { marks: [RUN_FINISHED_MARK, RUN_SAVED_MARK, 'tour.done'] };
      expect(remote.server.items.get(KEY)?.value).toEqual(all);
      for (const each of [one, two]) {
        expect(await each.records.firstTimes()).toEqual(all);
        expect(await each.store.unsent()).toBe(0);
        expect(await each.records.stash()).toEqual([]);
        expect(await each.records.notices()).toEqual([]);
        expect(await each.records.trash()).toEqual([]);
      }
    } finally {
      one.close();
      two.close();
    }
  });
});

it('書いたあとの知らせ（DK-0198）：本人が書いたときだけ。印・戻す・書けなかったときは、知らせない', async () => {
  const { db, store, close } = bench();
  const wrote: string[] = [];
  const records = new Records(db, store, () => 7, (kind) => wrote.push(kind));
  try {
    await records.markOnce(RUN_SAVED_MARK);
    await records.put('route', routeOf(ID.route1));
    await records.choosePublish('route', false);
    await records.remove('route', ID.route1);
    await records.restoreTrash((await records.trash())[0]!.n);
    await expect(records.put('route', { ...routeOf(ID.route1), name: 3 } as never)).rejects.toThrow();
    expect(wrote).toEqual(['route', 'publishChoices']);
    expect(await records.file()).toMatchObject({ app: 'eliterundb', exportedAt: 7, records: { route: [{ id: ID.route1 }], run: [] } });
  } finally {
    close();
  }
});

describe('同期の節が読む口（Records の syncing・link。DK-0186）', () => {
  it('holdings：消す前に見せる数。消した物は、ごみ箱に数え、はじめての印・知らない種類は、数えない', async () => {
    const { records, db, store, close } = bench();
    try {
      expect(await records.holdings()).toEqual({ made: [], unsent: 0, trash: 0, stash: 0, link: null });
      await records.put('run', RUN); // はじめての印も、付く
      for (const id of [ID.route1, ID.route2, ID.route3]) await records.put('route', routeOf(id));
      await records.remove('route', ID.route3);
      await db.items.put({ ...(await db.items.get(['route', ID.route1]))!, kind: 'oldKind', id: 'x' });
      const made = [{ kind: 'route', count: 2 }, { kind: 'run', count: 1 }];
      expect(await records.holdings()).toEqual({ made, unsent: 3, trash: 1, stash: 0, link: null });
      await store.linkAs('account-1');
      await db.items.toCollection().modify((row) => {
        delete (row as { unsent?: 1 }).unsent;
      });
      expect(await records.holdings()).toEqual({ made, unsent: 0, trash: 1, stash: 0, link: { account: 'account-1', phase: 'on' } });
    } finally {
      close();
    }
  });

  it('syncing：数と時刻。deep なら、入らなかった物・断られた物を種類ごとに、場所を取っている物を大きい順に', async () => {
    const { records, db, store, close } = bench();
    try {
      const NONE = { over: [], rejected: [], heavy: [] };
      expect(await records.syncing(false)).toEqual({ unsent: 0, syncedAt: null, lists: null });
      expect(await records.syncing(true)).toEqual({ unsent: 0, syncedAt: null, lists: NONE });
      await store.linkAs('account-1');
      await store.settle({ syncedAt: 5 });
      await records.put('run', RUN);
      for (const id of [ID.route1, ID.route2, ID.route3]) await records.put('route', routeOf(id));
      await records.remove('route', ID.route3);
      const unsent = await store.unsent();
      expect(await records.syncing(false)).toEqual({ unsent, syncedAt: 5, lists: null });
      expect(await records.syncing(true)).toMatchObject({ lists: NONE });
      // 無くなった種類の行は、数えない。
      const mark = async (id: string, change: object) => db.items.update(['route', id], change);
      await db.items.put({ ...(await db.items.get(['route', ID.route1]))!, kind: 'oldKind', id: 'x', over: true });
      await mark(ID.route1, { rejected: 'frozen' });
      expect((await records.syncing(true)).lists).toEqual({ ...NONE, rejected: [{ kind: 'route', count: 1 }] });
      await mark(ID.route2, { over: true });
      // 件数ではなく、大きさの順：1件の実走が、2件のルートより大きい（書いたときの「はじめて」の印も、1件）。消したものは、数えない。
      expect((await records.syncing(true)).lists).toEqual({
        over: [{ kind: 'route', count: 1 }],
        rejected: [{ kind: 'route', count: 1 }],
        heavy: [{ kind: 'run', count: 1 }, { kind: 'route', count: 2 }, { kind: 'firstTimes', count: 1 }],
      });
    } finally {
      close();
    }
  });

  it('syncing：どの表が変わっても、見張りが読み直す', async () => {
    const { records, db, store, close } = bench();
    // 見張り（liveQuery）は、入口の保存の仕組みがあるときだけ、読む。
    const before = { ...Dexie.dependencies };
    Dexie.dependencies.indexedDB = new IDBFactory();
    Dexie.dependencies.IDBKeyRange = IDBKeyRange;
    const got: unknown[] = [];
    const stop = watchLive(async () => records.syncing(true), (one) => got.push(one?.now));
    try {
      await vi.waitFor(() => expect(got).toHaveLength(1));
      await store.settle({ syncedAt: 5 });
      await vi.waitFor(() => expect(got.at(-1)).toMatchObject({ syncedAt: 5 }));
      await records.put('route', ROUTE);
      await vi.waitFor(() => expect(got.at(-1)).toMatchObject({ unsent: 1 }));
      await db.items.update(['route', ID.route1], { over: true });
      await vi.waitFor(() => expect(got.at(-1)).toMatchObject({ lists: { over: [{ kind: 'route', count: 1 }] } }));
    } finally {
      stop();
      Object.assign(Dexie.dependencies, before);
      close();
    }
  });

  it('link：同期を選んでいなければ null。選んでいれば、だれに・どうつないでいるか', async () => {
    const { records, store, close } = bench();
    try {
      expect(await records.link()).toBeNull();
      await store.linkAs('account-1');
      expect(await records.link()).toEqual({ account: 'account-1', phase: 'on' });
    } finally {
      close();
    }
  });
});

describe('申請で最初から出すものを、読む・選ぶ口（Records の publishChoices・choosePublish。DK-0178）', () => {
  const ALL = { splits: true, route: true, tsurumi: true, artifacts: true };

  it('まだ選んでいなければ、全部オン（1件は、無い）。選んだ項目だけを、1件に持つ。同じ値なら、何も書かない', async () => {
    const { records, db, store, runner, close } = bench();
    try {
      expect(await records.publishChoices()).toEqual(ALL);
      expect(await db.items.count()).toBe(0);
      await records.choosePublish('route', false);
      await records.choosePublish('splits', false);
      await records.choosePublish('splits', true);
      expect(await records.publishChoices()).toEqual({ ...ALL, route: false });
      expect((await db.items.toArray()).map((row) => [row.kind, row.id, row.value])).toEqual([['publishChoices', PUBLISH_CHOICES_ID, { route: false, splits: true }]]);
      expect(runner.poke).toHaveBeenCalledTimes(3);
      await records.choosePublish('route', false);
      expect(runner.poke).toHaveBeenCalledTimes(3);
      expect(await store.unsent()).toBe(1);
    } finally {
      close();
    }
  });

  it('2つのタブが、別々の項目を、同時に変えても、どちらも残る', async () => {
    const factory = new IDBFactory();
    const tabs = [bench('device-0', factory), bench('device-0', factory)] as const;
    try {
      await Promise.all([tabs[0].records.choosePublish('route', false), tabs[1].records.choosePublish('artifacts', false), tabs[0].records.choosePublish('splits', false)]);
      for (const tab of tabs) expect(await tab.records.publishChoices()).toEqual({ splits: false, route: false, tsurumi: true, artifacts: false });
    } finally {
      for (const tab of tabs) tab.close();
    }
  });

  it('書いたものは、種類の形の確かめを通る（サーバーが、断らない）', async () => {
    const { records, close } = bench();
    try {
      for (const item of PUBLISH_ITEMS) await records.choosePublish(item, false);
      const value = await records.get('publishChoices', PUBLISH_CHOICES_ID);
      expect(SYNC_KINDS.publishChoices.idOf(value as JsonObject)).toBe(PUBLISH_CHOICES_ID);
    } finally {
      close();
    }
  });
});
