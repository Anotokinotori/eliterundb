import {
  addWishes,
  artifactScanSchema,
  characterEquipmentSchema,
  enteredArtifactSchema,
  epochMsSchema,
  fetchedWishSchema,
  gameUidSchema,
  mergeWishPools,
  ownedCharacterSchema,
  referenceSegmentSchema,
  routeDraftSchema,
  routeSchema,
  routeVersionSchema,
  runDateOf,
  runSchema,
  wishPoolSchema,
  type ArtifactScan,
  type CharacterEquipment,
  type EnteredArtifact,
  type FetchedWish,
  type OwnedCharacter,
  type ReferenceSegment,
  type Route,
  type RouteDraft,
  type RouteVersion,
  type Run,
  type WishPool,
} from '@eliterundb/domain';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { JsonObject } from './json.ts';
import {
  ARTIFACT_SCAN_ID,
  SYNC_KINDS,
  kindOf,
  merged,
  observed,
  written,
  type SyncKind,
  type SyncKindName,
  type SyncValues,
  type Typed,
} from './kinds.ts';
import type { MemoryDevice } from './memory.ts';
import { alive, effects, exchange, item, lost, newWorld, settleAll, stored, write, type World } from './testing.ts';

// 本物の種類の表（`SYNC_KINDS`）を、本物の形で通す（DK-0052）。決まりの細かい所は、試験の種類の表で確かめてある（`sync.test.ts`）。
const ID = {
  route: '0f8fad5b-d9cb-469f-a165-70867728950e',
  version: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  draft: '16fd2706-8baf-433b-82eb-8c7fada847da',
  run: '6fa459ea-ee8a-4ca4-894e-db77e160355e',
  segment: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
  artifact: '9b2e4a8c-1d3f-4b6a-8c7d-2e5f6a7b8c9d',
};
const at = (text: string) => epochMsSchema.parse(Date.parse(`${text}+09:00`));
const AT = at('2026-12-01T12:00:00');
const LATER = at('2026-12-02T12:00:00');
const POINT = { map: 'teyvat', floor: null, x: 0, y: 0 };
const PIECE = {
  set: 'set-a',
  slot: 'circlet',
  rarity: 5,
  level: 20,
  main: { stat: 'critRate', value10: 311 },
  subs: [{ stat: 'critDamage', value10: 210 }],
};
const STATE = {
  character: 'char-a',
  level: 90,
  constellation: 2,
  talents: { normal: 1, skill: 9, burst: 10 },
  weapon: { weapon: 'weapon-a', level: 90, refinement: 1 },
  stats: null,
};
const STARTED = at('2026-12-15T21:00:00');

/** 形の確かめを通した値を、同期に渡す形（JSON）で受け取る。 */
const json = (value: object): JsonObject => JSON.parse(JSON.stringify(value)) as JsonObject;

const route = json(routeSchema.parse({ id: ID.route, name: 'いつものルート', currentVersion: ID.version, createdAt: AT }));
const routeVersion = json(
  routeVersionSchema.parse({
    id: ID.version,
    route: ID.route,
    parent: null,
    createdAt: AT,
    stops: [
      { kind: 'warp', warp: 'warp-0', at: POINT, name: null },
      { kind: 'enemyGroup', at: POINT, name: null, plannedCount: 3 },
      { kind: 'warp', warp: 'warp-2', at: POINT, name: null },
    ],
  }),
);
const routeDraft = json(routeDraftSchema.parse({ id: ID.draft, origin: 'ai', base: null, name: null, createdAt: AT, stops: [] }));
const run = json(
  runSchema.parse({
    id: ID.run,
    date: runDateOf(STARTED),
    startedAt: STARTED,
    route: { route: ID.route, version: ID.version },
    outcome: 'finished',
    source: 'desktop',
    timing: { kind: 'total', totalMs: 100_000 },
    kills: null,
    tsurumi: { cycle: null, layout: null, entered: null, fullRound: null },
    team: null,
  }),
);
const referenceSegment = json(
  referenceSegmentSchema.parse({ id: ID.segment, from: 'own', route: ID.route, version: ID.version, first: 0, last: 1, note: null, createdAt: AT }),
);
const enteredArtifact = json(enteredArtifactSchema.parse({ id: ID.artifact, piece: PIECE, observedAt: AT }));
const owned = (observedAt: number, origin: 'imported' | 'entered', level = 90): JsonObject =>
  json(ownedCharacterSchema.parse({ ...STATE, level, observedAt, origin }));
const characterEquipment = json(
  characterEquipmentSchema.parse({ character: 'char-a', artifacts: { kind: 'pieces', pieces: [PIECE] }, observedAt: AT, origin: 'imported' }),
);
const artifactScan = json(artifactScanSchema.parse({ observedAt: AT, pieces: [{ piece: PIECE, equippedBy: 'char-a' }] }));

const UID = gameUidSchema.parse('800000001');
const OTHER_UID = gameUidSchema.parse('800000002');
/** 読んだ祈願の列。`marks` の `3` は ★3、`5` は ★5。番号は、`from` から1つずつ増える。 */
function wishes(marks: string, from: number): FetchedWish[] {
  return marks.split('').map((mark, index) => {
    const second = (from + index) % 3600;
    const clock = `${String(Math.floor(second / 60)).padStart(2, '0')}:${String(second % 60).padStart(2, '0')}`;
    const head = { id: String(from + index), time: `2026-12-01T19:${clock}`, type: 301 };
    return fetchedWishSchema.parse(
      mark === '3' ? { ...head, rarity: 3 } : { ...head, rarity: 5, item: { kind: 'character', character: `char-${from + index}` } },
    );
  });
}
function imported(prior: WishPool | null, fetched: readonly FetchedWish[], uid = UID): WishPool {
  const result = addWishes(prior, { pool: 'character', uid, server: 'asia', fetched, reachedStart: false, importedAt: AT });
  if (!result.has) throw new Error(result.why);
  return result.value;
}
const firstPull = imported(null, wishes('3353', 1001));
// 続きを読んだ取り込み（前の分の上に、★5 が1つ増える）。
const secondPull = imported(firstPull, wishes('335', 1005));

const SAMPLES: readonly (readonly [keyof typeof SYNC_KINDS, string, JsonObject])[] = [
  ['route', ID.route, route],
  ['routeVersion', ID.version, routeVersion],
  ['routeDraft', ID.draft, routeDraft],
  ['run', ID.run, run],
  ['referenceSegment', ID.segment, referenceSegment],
  ['enteredArtifact', ID.artifact, enteredArtifact],
  ['ownedCharacter', 'char-a', owned(AT, 'imported')],
  ['characterEquipment', 'char-a', characterEquipment],
  ['artifactScan', ARTIFACT_SCAN_ID, artifactScan],
  ['wishPool', 'character', json(firstPull)],
];

const device = (world: World, index: number): MemoryDevice => world.devices[index] as MemoryDevice;
function everywhere(world: World): void {
  settleAll(world);
  for (const one of world.devices) expect(alive(one)).toEqual(stored(world.server));
}

describe('本人の作業データの種類', () => {
  it('種類と、ぶつかったときの決まり', () => {
    expect(Object.fromEntries(Object.entries(SYNC_KINDS).map(([name, kind]) => [name, kind.rule]))).toEqual({
      route: 'fields',
      routeVersion: 'frozen',
      routeDraft: 'fields',
      run: 'fields',
      referenceSegment: 'fields',
      enteredArtifact: 'fields',
      ownedCharacter: 'observed',
      characterEquipment: 'observed',
      artifactScan: 'observed',
      wishPool: 'merged',
    });
    expect(SAMPLES.map(([name]) => name).sort()).toEqual(Object.keys(SYNC_KINDS).sort());
    // 並べた順は、送る順。指される種類が、指す種類より、先。
    const at = (name: keyof typeof SYNC_KINDS): number => Object.keys(SYNC_KINDS).indexOf(name);
    for (const referrer of ['route', 'routeDraft', 'run', 'referenceSegment'] as const) {
      expect(at('routeVersion')).toBeLessThan(at(referrer));
    }
    expect(at('enteredArtifact')).toBeLessThan(at('characterEquipment'));
  });

  it('1件の ID は、中身から決まる。形の確かめを通らない中身には、ID が無い', () => {
    for (const [name, id, value] of SAMPLES) {
      const kind = SYNC_KINDS[name];
      expect(kind.idOf(value), name).toBe(id);
      expect(kind.idOf({ ...value, unknown: 1 }), name).toBeNull();
      expect(kind.idOf({}), name).toBeNull();
    }
  });

  it('知らない名前の種類は、無い（親から受け継いだ名前も）', () => {
    for (const name of ['', 'Run', 'notes', 'toString', 'constructor', '__proto__']) expect(kindOf(SYNC_KINDS, name), name).toBeUndefined();
    expect(kindOf(SYNC_KINDS, 'run')).toBe(SYNC_KINDS.run);
  });

  it('どの種類も、1台で作ったものが、もう1台に届く', () => {
    const world = newWorld(2, SYNC_KINDS);
    for (const [name, id, value] of SAMPLES) write(world, 0, name, value, id);
    everywhere(world);
    expect(Object.keys(stored(world.server)).sort()).toEqual(SAMPLES.map(([name, id]) => `${name}/${id}`).sort());
    for (const [name, id, value] of SAMPLES) expect(stored(world.server)[`${name}/${id}`], name).toEqual(value);
    for (const index of [0, 1]) expect(effects(world, index, 'notice')).toEqual([]);
  });
});

describe('種類ごとの決まりが、本物の形で働く', () => {
  it('実走：別々の項目を、2台で直すと、両方が残る', () => {
    const world = newWorld(2, SYNC_KINDS);
    write(world, 0, 'run', run, ID.run);
    settleAll(world);
    write(world, 0, 'run', { ...run, kills: 402 }, ID.run);
    write(world, 1, 'run', { ...run, outcome: 'interrupted' }, ID.run);
    everywhere(world);
    expect(stored(world.server)[`run/${ID.run}`]).toEqual({ ...run, kills: 402, outcome: 'interrupted' });
    for (const index of [0, 1]) expect(lost(world, index)).toEqual([]);
  });

  it('ルートの版：作ったあとは、変えられない', () => {
    const world = newWorld(1, SYNC_KINDS);
    write(world, 0, 'routeVersion', routeVersion, ID.version);
    settleAll(world);
    write(world, 0, 'routeVersion', { ...routeVersion, createdAt: LATER }, ID.version);
    expect(exchange(world, 0)).toMatchObject({ results: [{ outcome: 'invalid', why: 'frozen' }] });
    expect(stored(world.server)[`routeVersion/${ID.version}`]).toEqual(routeVersion);
    expect(item(world, 0, 'routeVersion', ID.version)).toMatchObject({ rejected: 'frozen' });
  });

  it('手持ちのキャラ：あとで見た取り込みが残る。古い取り込みは、置き換えない。手で入れた変更は、先に届いた方', () => {
    const world = newWorld(2, SYNC_KINDS);
    write(world, 0, 'ownedCharacter', owned(AT, 'imported', 80), 'char-a');
    settleAll(world);
    // 端末1の取り込みのほうが、あとで見た状態。
    write(world, 0, 'ownedCharacter', owned(at('2026-12-03T12:00:00'), 'imported', 85), 'char-a');
    write(world, 1, 'ownedCharacter', owned(at('2026-12-04T12:00:00'), 'imported', 90), 'char-a');
    exchange(world, 1);
    expect(exchange(world, 0)).toMatchObject({ results: [{ outcome: 'stale' }] });
    everywhere(world);
    expect(stored(world.server)['ownedCharacter/char-a']).toEqual(owned(at('2026-12-04T12:00:00'), 'imported', 90));
    expect(lost(world, 0)).toEqual([]);

    // 手で入れた変更どうしは、見た時刻では決めない。
    write(world, 0, 'ownedCharacter', owned(at('2026-12-06T12:00:00'), 'entered', 70), 'char-a');
    write(world, 1, 'ownedCharacter', owned(at('2026-12-05T12:00:00'), 'entered', 60), 'char-a');
    exchange(world, 1);
    expect(exchange(world, 0)).toMatchObject({ results: [{ outcome: 'conflict', lost: ['*'] }] });
    everywhere(world);
    expect(stored(world.server)['ownedCharacter/char-a']).toEqual(owned(at('2026-12-05T12:00:00'), 'entered', 60));
    expect(lost(world, 0)).toMatchObject([{ kind: 'ownedCharacter', id: 'char-a', whole: true }]);
  });

  it('キャラの装備：取り込みは、あとで見た状態なら、手で入れた値も替える（DK-0041）。古い取り込みは、置き換えない', () => {
    const equipment = (observedAt: number, origin: 'imported' | 'entered'): JsonObject =>
      json(characterEquipmentSchema.parse({ character: 'char-a', artifacts: { kind: 'pieces', pieces: [PIECE] }, observedAt, origin }));
    const world = newWorld(2, SYNC_KINDS);
    write(world, 0, 'characterEquipment', equipment(AT, 'imported'), 'char-a');
    settleAll(world);
    // 端末0が、手で直す。端末1は、それを見ないまま、あとで見た状態を、取り込む。
    write(world, 0, 'characterEquipment', equipment(at('2026-12-03T12:00:00'), 'entered'), 'char-a');
    exchange(world, 0);
    write(world, 1, 'characterEquipment', equipment(at('2026-12-05T12:00:00'), 'imported'), 'char-a');
    expect(exchange(world, 1)).toMatchObject({ results: [{ outcome: 'applied' }] });
    everywhere(world);
    expect(stored(world.server)['characterEquipment/char-a']).toEqual(equipment(at('2026-12-05T12:00:00'), 'imported'));

    write(world, 0, 'characterEquipment', equipment(at('2026-12-04T12:00:00'), 'imported'), 'char-a');
    expect(exchange(world, 0)).toMatchObject({ results: [{ outcome: 'stale' }] });
    everywhere(world);
    expect(stored(world.server)['characterEquipment/char-a']).toEqual(equipment(at('2026-12-05T12:00:00'), 'imported'));
  });

  it('祈願履歴：2台の取り込みが合わさる。別のアカウントのものは、合わさらずに、退避に入る', () => {
    const world = newWorld(2, SYNC_KINDS);
    write(world, 0, 'wishPool', json(firstPull), 'character');
    write(world, 1, 'wishPool', json(secondPull), 'character');
    exchange(world, 0);
    exchange(world, 1);
    everywhere(world);
    expect(stored(world.server)['wishPool/character']).toEqual(json(secondPull));
    expect(secondPull.entries.length).toBeGreaterThan(firstPull.entries.length);
    for (const index of [0, 1]) expect(lost(world, index)).toEqual([]);

    write(world, 1, 'wishPool', json(imported(null, wishes('35', 2001), OTHER_UID)), 'character');
    expect(exchange(world, 1)).toMatchObject({ results: [{ outcome: 'conflict', lost: ['*'] }] });
    everywhere(world);
    expect(stored(world.server)['wishPool/character']).toEqual(json(secondPull));
    expect(lost(world, 1)).toMatchObject([{ kind: 'wishPool', id: 'character', whole: true }]);
    expect(device(world, 1).items.get('wishPool/character')).toMatchObject({ dirty: [], rejected: null });
  });
});

describe('種類の値の型（SyncKindName・SyncValues）', () => {
  it('種類の名前は、SYNC_KINDS の名前だけ', () => {
    expectTypeOf<SyncKindName>().toEqualTypeOf<
      | 'routeVersion'
      | 'route'
      | 'routeDraft'
      | 'run'
      | 'referenceSegment'
      | 'enteredArtifact'
      | 'ownedCharacter'
      | 'characterEquipment'
      | 'artifactScan'
      | 'wishPool'
    >();
    expectTypeOf<keyof SyncValues>().toEqualTypeOf<SyncKindName>();
    const names: readonly SyncKindName[] = SAMPLES.map(([name]) => name);
    expect([...names].sort()).toEqual(Object.keys(SYNC_KINDS).sort());
  });

  it('種類の名前 → 1件の値の型は、@eliterundb/domain の型と同じ', () => {
    expectTypeOf<SyncValues['routeVersion']>().toEqualTypeOf<RouteVersion>();
    expectTypeOf<SyncValues['route']>().toEqualTypeOf<Route>();
    expectTypeOf<SyncValues['routeDraft']>().toEqualTypeOf<RouteDraft>();
    expectTypeOf<SyncValues['run']>().toEqualTypeOf<Run>();
    expectTypeOf<SyncValues['referenceSegment']>().toEqualTypeOf<ReferenceSegment>();
    expectTypeOf<SyncValues['enteredArtifact']>().toEqualTypeOf<EnteredArtifact>();
    expectTypeOf<SyncValues['ownedCharacter']>().toEqualTypeOf<OwnedCharacter>();
    expectTypeOf<SyncValues['characterEquipment']>().toEqualTypeOf<CharacterEquipment>();
    expectTypeOf<SyncValues['artifactScan']>().toEqualTypeOf<ArtifactScan>();
    expectTypeOf<SyncValues['wishPool']>().toEqualTypeOf<WishPool>();
    // ほかの種類の型とは、違う（どれも any・unknown になっていない）。
    expectTypeOf<SyncValues['route']>().not.toEqualTypeOf<Run>();
    expectTypeOf<SyncValues['run']>().not.toBeAny();
    expectTypeOf<SyncValues['run']>().not.toBeUnknown();
    expectTypeOf<SyncValues['wishPool']>().not.toBeNever();
  });

  it('作り手は、種類（SyncKind）に、値の型の印（Typed）を付けて返す。印は、型の上だけ（実行時には、無い）', () => {
    expectTypeOf(written(routeSchema, (route) => route.id, 'fields')).toEqualTypeOf<SyncKind & Typed<Route>>();
    expectTypeOf(observed(ownedCharacterSchema, (owned) => owned.character, () => true)).toEqualTypeOf<SyncKind & Typed<OwnedCharacter>>();
    expectTypeOf(merged(wishPoolSchema, (pool) => pool.pool, mergeWishPools)).toEqualTypeOf<SyncKind & Typed<WishPool>>();
    expectTypeOf(SYNC_KINDS.run).toExtend<SyncKind>();
    expectTypeOf(SYNC_KINDS.run).toExtend<Typed<Run>>();
    expectTypeOf(SYNC_KINDS.run).not.toExtend<Typed<Route>>();
    const keys: Record<SyncKind['rule'], string[]> = {
      fields: ['idOf', 'rule'],
      frozen: ['idOf', 'rule'],
      observed: ['idOf', 'isImport', 'replaces', 'rule'],
      merged: ['idOf', 'merge', 'rule'],
    };
    for (const [name, kind] of Object.entries(SYNC_KINDS)) {
      expect(Object.keys(kind).sort(), name).toEqual(keys[kind.rule]);
      expect('__value' in kind, name).toBe(false);
    }
  });
});
