import { SYNC_KINDS, type JsonObject, type SyncKindName, type SyncValues } from '@eliterundb/sync';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { LocalDb } from './db.ts';
import { InvalidRecordError, Records } from './records.ts';
import { DeviceStore } from './sync-store.ts';

// 機能が、本人の作業データを、読む・書く口（DK-0059）の試験。
// 入れ物は、本物（`DeviceStore`。本物の種類の表）を、IndexedDB の作り物（fake-indexeddb）に載せる。
// 値は、本物の種類の形で作る（形の確かめを通ることを、作るときに確かめる）。

const ID = {
  route1: '0f8fad5b-d9cb-469f-a165-70867728950e',
  route2: '6fa459ea-ee8a-4ca4-894e-db77e160355e',
  route3: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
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

/** 1つの保存と、入れ物と、読む・書く口。`pokes` は、入れ物の `changed`（回す仕掛けの `poke` をつなぐ所）が呼ばれた数。 */
interface Bench {
  readonly db: LocalDb;
  readonly store: DeviceStore;
  readonly records: Records;
  readonly runner: { readonly poke: () => void };
  readonly now: { value: number };
  readonly close: () => void;
}

function bench(): Bench {
  const db = new LocalDb('test', { indexedDB: new IDBFactory(), IDBKeyRange });
  const runner = { poke: vi.fn() };
  const store = new DeviceStore(db, {
    newName: () => 'device-0',
    changed: () => {
      runner.poke();
    },
  });
  const now = { value: 1_800_000_000_000 };
  return { db, store, records: new Records(db, store, () => now.value), runner, now, close: () => db.close() };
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
      // 入れ物に、送るものとして入っている。
      expect(await store.unsent()).toBe(4);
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
      expectTypeOf<Parameters<typeof records.remove>[0]>().toEqualTypeOf<SyncKindName>();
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
