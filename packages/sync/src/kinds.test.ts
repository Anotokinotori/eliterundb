import {
  addWishes,
  artifactScanSchema,
  characterEquipmentSchema,
  chosenToPublishSchema,
  DATA_FORMAT_VERSION,
  enteredArtifactSchema,
  epochMsSchema,
  fetchedWishSchema,
  RUN_SAVED_MARK,
  firstTimesSchema,
  gameUidSchema,
  mergeWishPools,
  OBSERVED_AHEAD_MS,
  ownedCharacterSchema,
  PUBLISH_ITEMS,
  referenceSegmentSchema,
  routeDraftSchema,
  routeSchema,
  routeVersionSchema,
  runDateOf,
  runSchema,
  wishPoolSchema,
  type ArtifactScan,
  type CharacterEquipment,
  type ChosenToPublish,
  type EnteredArtifact,
  type FetchedWish,
  type FirstTimes,
  type OwnedCharacter,
  type PublishItem,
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
  FIRST_TIMES_ID,
  PUBLISH_CHOICES_ID,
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
import { newMemoryDevice, type MemoryDevice } from './memory.ts';
import { SYNC_LIMITS } from './wire.ts';
import { alive, effects, exchange, item, lost, newWorld, random, remove, restore, settleAll, stored, write, type World } from './testing.ts';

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

/** 初めて済ませたことの印（形の確かめを通した値）。 */
const firstTimes = (...marks: string[]): JsonObject => json(firstTimesSchema.parse({ marks }));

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
  ['firstTimes', FIRST_TIMES_ID, firstTimes(RUN_SAVED_MARK, 'tour.done')],
  ['publishChoices', PUBLISH_CHOICES_ID, json(chosenToPublishSchema.parse({ route: false }))],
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
      firstTimes: 'merged',
      publishChoices: 'fields',
    });
    expect(SAMPLES.map(([name]) => name).sort()).toEqual(Object.keys(SYNC_KINDS).sort());
    // 並べた順は、送る順。指される種類が、指す種類より、先。
    const at = (name: keyof typeof SYNC_KINDS): number => Object.keys(SYNC_KINDS).indexOf(name);
    for (const referrer of ['route', 'routeDraft', 'run', 'referenceSegment'] as const) {
      expect(at('routeVersion')).toBeLessThan(at(referrer));
    }
    expect(at('enteredArtifact')).toBeLessThan(at('characterEquipment'));
  });

  it('種類の一覧は、データの形の版ごとに決まっている（種類を足したら、形の版を上げる。DK-0035）', () => {
    const BEFORE_FIRST_TIMES = [
      'routeVersion',
      'route',
      'routeDraft',
      'run',
      'referenceSegment',
      'enteredArtifact',
      'ownedCharacter',
      'characterEquipment',
      'artifactScan',
      'wishPool',
    ];
    const KINDS_BY_FORMAT: Readonly<Record<number, readonly string[]>> = {
      1: BEFORE_FIRST_TIMES,
      // 印は、いちばん先に送る（送る側で、実走を残した印が、その実走より、あとの送りにならないように）。
      2: ['firstTimes', ...BEFORE_FIRST_TIMES],
      // 申請で最初から出すものの選び（DK-0178）。
      3: ['firstTimes', 'publishChoices', ...BEFORE_FIRST_TIMES],
    };
    expect(Object.keys(SYNC_KINDS)).toEqual(KINDS_BY_FORMAT[DATA_FORMAT_VERSION]);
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

  it('見た時刻を持つ種類は、どれも、サーバーの時計より、決めた幅を越えて先のものを、断る', () => {
    const timed = SAMPLES.filter(([, , value]) => Object.hasOwn(value, 'observedAt'));
    expect(timed.map(([kind]) => kind)).toEqual(['enteredArtifact', 'ownedCharacter', 'characterEquipment', 'artifactScan']);
    for (const [kind, id, value] of timed) {
      const world = newWorld(1, SYNC_KINDS);
      const observedAt = world.now + OBSERVED_AHEAD_MS;
      write(world, 0, kind, { ...value, observedAt: observedAt + 1 }, id);
      expect(exchange(world, 0), kind).toMatchObject({ results: [{ outcome: 'invalid', why: 'clock' }] });
      expect(stored(world.server)).toEqual({});
      write(world, 0, kind, { ...value, observedAt }, id);
      expect(exchange(world, 0), kind).toMatchObject({ results: [{ outcome: 'applied' }] });
    }
  });

  it('手で入れた聖遺物：項目ごとの直しでも、先の時刻は断る。時刻を変えない直しは、通る', () => {
    const world = newWorld(1, SYNC_KINDS);
    write(world, 0, 'enteredArtifact', enteredArtifact, ID.artifact);
    settleAll(world);
    const piece = { ...PIECE, main: { stat: 'critDamage', value10: 622 }, subs: [{ stat: 'critRate', value10: 105 }] };
    write(world, 0, 'enteredArtifact', { ...enteredArtifact, piece, observedAt: world.now + OBSERVED_AHEAD_MS + 1 }, ID.artifact);
    expect(exchange(world, 0)).toMatchObject({ results: [{ outcome: 'invalid', why: 'clock' }] });
    write(world, 0, 'enteredArtifact', { ...enteredArtifact, piece }, ID.artifact);
    expect(exchange(world, 0)).toMatchObject({ results: [{ outcome: 'applied' }] });
    expect(stored(world.server)[`enteredArtifact/${ID.artifact}`]).toEqual({ ...enteredArtifact, piece });
  });

  it('手で入れた聖遺物：先の時刻で断られたあとに、ほかの端末が時刻だけを変えたら、残りの直しは、本人が直さなくても、送る', () => {
    const piece = { ...PIECE, main: { stat: 'critDamage', value10: 622 }, subs: [{ stat: 'critRate', value10: 105 }] };
    const other = { ...PIECE, subs: [{ stat: 'critDamage', value10: 140 }] };
    for (const [arrives, left] of [['observedAt', { dirty: ['piece'], rejected: null }], ['piece', { dirty: ['observedAt'], rejected: 'clock' }]] as const) {
      const world = newWorld(2, SYNC_KINDS);
      write(world, 0, 'enteredArtifact', enteredArtifact, ID.artifact);
      settleAll(world);
      const wrong = world.now + OBSERVED_AHEAD_MS + 1;
      write(world, 0, 'enteredArtifact', { ...enteredArtifact, piece, observedAt: wrong }, ID.artifact);
      expect(exchange(world, 0)).toMatchObject({ results: [{ outcome: 'invalid', why: 'clock' }] });
      write(world, 1, 'enteredArtifact', { ...enteredArtifact, ...(arrives === 'observedAt' ? { observedAt: world.now } : { piece: other }) }, ID.artifact);
      exchange(world, 1);
      exchange(world, 0);
      expect(item(world, 0, 'enteredArtifact', ID.artifact), arrives).toMatchObject(left);
      expect(lost(world, 0)).toMatchObject([{ value: arrives === 'observedAt' ? { observedAt: wrong } : { piece }, whole: false }]);
      if (arrives === 'piece') continue;
      everywhere(world);
      expect(stored(world.server)[`enteredArtifact/${ID.artifact}`]).toEqual({ ...enteredArtifact, piece, observedAt: world.now });
    }
  });

  it('祈願履歴：消して、作り直したあとに、消したのをまだ受け取っていない端末が続きを取り込んでも、前の履歴は、戻らない', () => {
    const world = newWorld(2, SYNC_KINDS);
    write(world, 0, 'wishPool', json(firstPull), 'character');
    settleAll(world);
    const anew = imported(null, wishes('35', 1010));
    remove(world, 0, 'wishPool', 'character');
    write(world, 0, 'wishPool', json(anew), 'character');
    exchange(world, 0);
    exchange(world, 0);
    write(world, 1, 'wishPool', json(secondPull), 'character');
    expect(exchange(world, 1)).toMatchObject({ results: [{ outcome: 'conflict', lost: ['*'] }] });
    everywhere(world);
    expect(stored(world.server)['wishPool/character']).toEqual(json(anew));
    expect(lost(world, 1)).toMatchObject([{ kind: 'wishPool', id: 'character', value: json(secondPull), whole: true }]);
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

describe('初めて済ませたことの印（DK-0063）が、本物の形で働く', () => {
  const KEY = `firstTimes/${FIRST_TIMES_ID}`;
  const kind = SYNC_KINDS.firstTimes;
  /** サーバーの、印の並び（無い・消してあるなら、null）。 */
  const serverMarks = (world: World): readonly string[] | null => {
    const value = stored(world.server)[KEY];
    return value === undefined ? null : (value['marks'] as string[]);
  };
  /** 端末 `index` が、手元の今の値に、印を1つ足す（足す口〔`withMark`〕と同じく、今の値から作る）。 */
  const mark = (world: World, index: number, added: string): void => {
    const now = alive(device(world, index))[KEY];
    const marks = (now?.['marks'] as string[] | undefined) ?? [];
    write(world, index, 'firstTimes', firstTimes(...[...new Set([...marks, added])].sort()), FIRST_TIMES_ID);
  };
  /** ぶつかった扱いになったもの（ごみ箱・退避・知らせ）。 */
  const troubles = (world: World, index: number): unknown[] => [
    ...effects(world, index, 'trash'),
    ...effects(world, index, 'stash'),
    ...effects(world, index, 'notice'),
  ];

  it('ID は、中身によらず、いつも同じ（1人に1つ）。保存とサーバーに残る名前なので、変えない。形に合わない値には、ID が無い', () => {
    expect(FIRST_TIMES_ID).toBe('own');
    for (const value of [firstTimes(), firstTimes('a'), firstTimes('a', 'b'), firstTimes(RUN_SAVED_MARK)]) expect(kind.idOf(value)).toBe(FIRST_TIMES_ID);
    for (const value of [
      {},
      { marks: ['b', 'a'] },
      { marks: ['a', 'a'] },
      { marks: ['A'] },
      { marks: [''] },
      { marks: ['a b'] },
      { marks: ['x'.repeat(65)] },
      { marks: 'a' },
      { marks: [1] },
      { marks: ['a'], extra: true },
      { id: FIRST_TIMES_ID },
    ]) {
      expect(kind.idOf(value as JsonObject), JSON.stringify(value)).toBeNull();
    }
  });

  it('合わせると、両方の印を持つ（どちらが先でも、同じ）', () => {
    expect(kind.rule).toBe('merged');
    if (kind.rule !== 'merged') return;
    expect(kind.merge(firstTimes('a', 'c'), firstTimes('b'))).toEqual({ has: true, value: firstTimes('a', 'b', 'c') });
    expect(kind.merge(firstTimes('b'), firstTimes('a', 'c'))).toEqual({ has: true, value: firstTimes('a', 'b', 'c') });
    expect(kind.merge(firstTimes(), firstTimes())).toEqual({ has: true, value: firstTimes() });
  });

  it('2台が、別々の印を足してから同期すると、どちらも、両方の印を持つ。ぶつかった扱い（退避・知らせ）にならない', () => {
    const world = newWorld(2, SYNC_KINDS);
    // まだ、どちらも持っていない所に、それぞれが作る。
    write(world, 0, 'firstTimes', firstTimes('a'), FIRST_TIMES_ID);
    write(world, 1, 'firstTimes', firstTimes('b'), FIRST_TIMES_ID);
    expect(exchange(world, 0)).toMatchObject({ status: 'ok', results: [{ outcome: 'applied' }] });
    expect(exchange(world, 1)).toMatchObject({ status: 'ok', results: [{ outcome: 'applied' }] });
    everywhere(world);
    expect(serverMarks(world)).toEqual(['a', 'b']);
    // 届いたあとに、また、それぞれが足す。
    mark(world, 0, RUN_SAVED_MARK);
    mark(world, 1, 'tour.done');
    expect(exchange(world, 1)).toMatchObject({ status: 'ok', results: [{ outcome: 'applied' }] });
    expect(exchange(world, 0)).toMatchObject({ status: 'ok', results: [{ outcome: 'applied' }] });
    everywhere(world);
    expect(serverMarks(world)).toEqual(['a', 'b', RUN_SAVED_MARK, 'tour.done']);
    for (const index of [0, 1]) {
      expect(alive(device(world, index))[KEY], `端末 ${index}`).toEqual(firstTimes('a', 'b', RUN_SAVED_MARK, 'tour.done'));
      expect(troubles(world, index), `端末 ${index}`).toEqual([]);
      expect(item(world, index, 'firstTimes', FIRST_TIMES_ID), `端末 ${index}`).toMatchObject({ dirty: [], rejected: null, over: false });
    }
  });

  it('片方が古いまま（受け取ったものを見ずに、少ない印の値を書き続けて）、何度やりとりしても、印は、減らない', () => {
    const world = newWorld(2, SYNC_KINDS);
    write(world, 0, 'firstTimes', firstTimes('a'), FIRST_TIMES_ID);
    everywhere(world);
    const seen = new Set<string>(['a']);
    for (let round = 0; round < 6; round++) {
      // 端末0は、印を足していく。端末1は、古い値（a と、その回の印だけ）を、丸ごと書き続ける。
      mark(world, 0, `zero.${round}`);
      write(world, 1, 'firstTimes', firstTimes('a', `one.${round}`), FIRST_TIMES_ID);
      seen.add(`zero.${round}`).add(`one.${round}`);
      for (const index of round % 2 === 0 ? [1, 0] : [0, 1]) {
        const before = serverMarks(world) ?? [];
        const answer = exchange(world, index);
        expect(answer, `${round} 回め・端末 ${index}`).toMatchObject({ status: 'ok' });
        // サーバーの印は、前の印を、全部持ったまま。
        expect(serverMarks(world), `${round} 回め・端末 ${index}`).toEqual(expect.arrayContaining([...before]));
      }
    }
    everywhere(world);
    const all = [...seen].sort();
    expect(serverMarks(world)).toEqual(all);
    // 新しい印の無い、古い値だけを書いても、サーバーは、書き換えない（stale）。端末は、サーバーの値に戻る。
    write(world, 1, 'firstTimes', firstTimes('a'), FIRST_TIMES_ID);
    expect(exchange(world, 1)).toMatchObject({ status: 'ok', results: [{ outcome: 'stale' }] });
    everywhere(world);
    expect(serverMarks(world)).toEqual(all);
    for (const index of [0, 1]) {
      expect(alive(device(world, index))[KEY], `端末 ${index}`).toEqual(firstTimes(...all));
      expect(troubles(world, index), `端末 ${index}`).toEqual([]);
    }
  });

  it('でたらめに印を足して、やりとりしても（要求や返事が、届かないことも）、サーバーの印は減らず、終わりには、どの端末も、足した印の全部を持つ', () => {
    const seed = 0x5eed_0063;
    const rand = random(seed);
    const int = (below: number): number => Math.floor(rand() * below);
    const names = ['a', 'a-b', 'a.b', 'b', 'c0', RUN_SAVED_MARK, 'tour.done', 'x.y-z'];
    let exchanges = 0;
    for (let round = 0; round < 60; round++) {
      const label = `種 ${seed}・${round} 回め`;
      const world = newWorld(3, SYNC_KINDS);
      const added = new Set<string>();
      for (let step = 0; step < 30; step++) {
        const index = int(3);
        if (int(10) < 4) {
          const name = names[int(names.length)] as string;
          mark(world, index, name);
          added.add(name);
        } else {
          const before = serverMarks(world) ?? [];
          const lost = int(10);
          exchange(world, index, lost === 0 ? 'request' : lost === 1 ? 'response' : null);
          exchanges += 1;
          expect(serverMarks(world) ?? [], `${label}・${step} 手め`).toEqual(expect.arrayContaining([...before]));
        }
      }
      everywhere(world);
      const all = [...added].sort();
      if (all.length > 0) expect(serverMarks(world), label).toEqual(all);
      for (const index of [0, 1, 2]) {
        expect(alive(device(world, index))[KEY] ?? null, `${label}・端末 ${index}`).toEqual(all.length === 0 ? null : firstTimes(...all));
        expect(troubles(world, index), `${label}・端末 ${index}`).toEqual([]);
      }
    }
    expect(exchanges).toBeGreaterThan(60 * 10);
  });

  /** 実走を、`count` 件。 */
  const manyRuns = (count: number): JsonObject[] =>
    Array.from({ length: count }, (_, n) =>
      json(runSchema.parse({ ...run, id: `1b4e28ba-2fa1-41d2-883f-0016d3cc${String(n).padStart(4, '0')}`, route: null })),
    );
  const runsOf = (world: World, index: number): string[] => Object.keys(alive(device(world, index))).filter((key) => key.startsWith('run/'));

  it('送る側では、実走を残した印は、その実走より、あとの送りにならない（1回に送れる数より多くの実走を、書いても）', () => {
    const world = newWorld(2, SYNC_KINDS);
    const count = SYNC_LIMITS.pushChanges + 5;
    const runs = manyRuns(count);
    // 読む・書く口と同じく、実走のあとに、印を書く。
    for (const each of runs) write(world, 0, 'run', each, each['id'] as string);
    mark(world, 0, RUN_SAVED_MARK);
    // 1回めの往復では、全部は、送れない。届いた分の中に、印がある。
    exchange(world, 0);
    exchange(world, 1);
    expect(runsOf(world, 1).length).toBeGreaterThan(0);
    expect(runsOf(world, 1).length).toBeLessThan(count);
    expect(alive(device(world, 1))[KEY]).toEqual(firstTimes(RUN_SAVED_MARK));
    everywhere(world);
    expect(runsOf(world, 1)).toHaveLength(count);
  });

  // 受け取る側は、サーバーが変えた順に、区切って受け取る。印の1件は、足すたびに書き直されるので、実走より、あとに来ることがある。
  // 画面は、「残したことがあるか」を、印だけで読まない（今、持っている実走でも見る）。今の動きを留める。
  it('受け取る側では、実走が、印より先に届くことがある（続きを受け取ると、そろう）', () => {
    const world = newWorld(2, SYNC_KINDS);
    const count = 200;
    for (const each of manyRuns(count)) write(world, 0, 'run', each, each['id'] as string);
    mark(world, 0, RUN_SAVED_MARK);
    for (let round = 0; round < count; round += 1) exchange(world, 0);
    expect(Object.keys(stored(world.server))).toHaveLength(count + 1);
    // 全部を送ったあとで、別の印を足す（印の1件が、サーバーで、実走より、あとに変わったものになる）。
    mark(world, 0, 'tour.done');
    exchange(world, 0);
    expect(serverMarks(world)).toEqual([RUN_SAVED_MARK, 'tour.done']);
    // 新しい端末の、1回めのやりとり：実走は届くが、印は、まだ。
    exchange(world, 1);
    expect(runsOf(world, 1).length).toBeGreaterThan(0);
    expect(runsOf(world, 1).length).toBeLessThan(count);
    expect(alive(device(world, 1))[KEY]).toBeUndefined();
    everywhere(world);
    expect(runsOf(world, 1)).toHaveLength(count);
    expect(alive(device(world, 1))[KEY]).toEqual(firstTimes(RUN_SAVED_MARK, 'tour.done'));
    expect(troubles(world, 1)).toEqual([]);
  });

  // 読む・書く口（Records）は、この種類を消すのを断るが、入れ物の口を、じかに使えば、消せる。
  // 消したことと、足した印が、ぶつかったときの、今の動きを留める（どちらが先にサーバーへ届くかで、結果が分かれる）。
  it('消した1件と、足した印がぶつかったとき（消したのが先に届く）：消した印が残る。足した側の値は、ごみ箱（gone）に入り、知らせが出る。どちらの端末も、印を持たない', () => {
    const world = newWorld(2, SYNC_KINDS);
    write(world, 0, 'firstTimes', firstTimes('a'), FIRST_TIMES_ID);
    everywhere(world);
    remove(world, 0, 'firstTimes', FIRST_TIMES_ID);
    mark(world, 1, 'b');
    expect(exchange(world, 0)).toMatchObject({ status: 'ok', results: [{ outcome: 'applied' }] });
    expect(exchange(world, 1)).toMatchObject({ status: 'ok', results: [{ outcome: 'gone' }] });
    everywhere(world);
    expect(serverMarks(world)).toBeNull();
    expect(world.server.items.get(KEY)).toMatchObject({ value: null });
    for (const index of [0, 1]) expect(alive(device(world, index)), `端末 ${index}`).toEqual({});
    expect(effects(world, 0, 'trash')).toEqual([{ type: 'trash', kind: 'firstTimes', id: FIRST_TIMES_ID, value: firstTimes('a'), why: 'here' }]);
    expect(effects(world, 1, 'trash')).toEqual([{ type: 'trash', kind: 'firstTimes', id: FIRST_TIMES_ID, value: firstTimes('a', 'b'), why: 'gone' }]);
    expect(effects(world, 1, 'notice')).toEqual([{ type: 'notice', kind: 'firstTimes', id: FIRST_TIMES_ID, what: 'gone' }]);
    for (const index of [0, 1]) expect(effects(world, index, 'stash'), `端末 ${index}`).toEqual([]);
  });

  it('消した1件と、足した印がぶつかったとき（足したのが先に届く）：消すのは、取りやめになり（kept）、知らせが出る。どちらの端末も、足した印を持つ', () => {
    const world = newWorld(2, SYNC_KINDS);
    write(world, 0, 'firstTimes', firstTimes('a'), FIRST_TIMES_ID);
    everywhere(world);
    remove(world, 0, 'firstTimes', FIRST_TIMES_ID);
    mark(world, 1, 'b');
    expect(exchange(world, 1)).toMatchObject({ status: 'ok', results: [{ outcome: 'applied' }] });
    expect(exchange(world, 0)).toMatchObject({ status: 'ok', results: [{ outcome: 'kept' }] });
    everywhere(world);
    expect(serverMarks(world)).toEqual(['a', 'b']);
    for (const index of [0, 1]) expect(alive(device(world, index))[KEY], `端末 ${index}`).toEqual(firstTimes('a', 'b'));
    // 消した側のごみ箱には、消したときの値が、残る。
    expect(effects(world, 0, 'trash')).toEqual([{ type: 'trash', kind: 'firstTimes', id: FIRST_TIMES_ID, value: firstTimes('a'), why: 'here' }]);
    expect(effects(world, 0, 'notice')).toEqual([{ type: 'notice', kind: 'firstTimes', id: FIRST_TIMES_ID, what: 'kept' }]);
    expect(troubles(world, 1)).toEqual([]);
  });
});

describe('申請で最初から出すものの選び（DK-0178）が、本物の形で働く', () => {
  const KEY = `publishChoices/${PUBLISH_CHOICES_ID}`;
  /** 端末 `index` が、1つの項目を選ぶ（選ぶ口〔Records の `choosePublish`〕と同じく、手元の今の値に、その項目だけを足す）。 */
  const choose = (world: World, index: number, publish: PublishItem, on: boolean): void => {
    write(world, index, 'publishChoices', { ...alive(device(world, index))[KEY], [publish]: on }, PUBLISH_CHOICES_ID);
  };

  it('ID は、いつも同じ（1人に1つ）。保存とサーバーに残る名前なので、変えない', () => {
    expect(PUBLISH_CHOICES_ID).toBe('own');
    for (const value of [{ splits: true }, { route: false, artifacts: true }]) expect(SYNC_KINDS.publishChoices.idOf(value)).toBe(PUBLISH_CHOICES_ID);
    for (const value of [{}, { splits: null }, { description: true }]) expect(SYNC_KINDS.publishChoices.idOf(value as JsonObject)).toBeNull();
  });

  it('まだ何も選んでいない2台が、それぞれ別の項目を変えても、両方が残る。負けた扱い（退避・知らせ）にならない', () => {
    for (const first of [0, 1]) {
      const world = newWorld(2, SYNC_KINDS);
      choose(world, 0, 'route', false);
      choose(world, 1, 'artifacts', false);
      exchange(world, first);
      exchange(world, 1 - first);
      everywhere(world);
      expect(stored(world.server)[KEY]).toEqual({ route: false, artifacts: false });
      for (const index of [0, 1]) {
        expect(alive(device(world, index))[KEY], `端末 ${index}`).toEqual({ route: false, artifacts: false });
        for (const type of ['trash', 'stash', 'notice'] as const) expect(effects(world, index, type), `端末 ${index}：${type}`).toEqual([]);
        expect(item(world, index, 'publishChoices', PUBLISH_CHOICES_ID)).toMatchObject({ dirty: [], rejected: null, over: false });
      }
    }
  });

  it('同じ項目を、2台が別々に選んだら、先に届いた方。あとの端末には、変わったことが知らされる', () => {
    const world = newWorld(2, SYNC_KINDS);
    choose(world, 0, 'splits', false);
    settleAll(world);
    choose(world, 0, 'splits', true);
    choose(world, 1, 'splits', false);
    choose(world, 1, 'route', false);
    choose(world, 0, 'route', true);
    exchange(world, 1);
    everywhere(world);
    expect(stored(world.server)[KEY]).toEqual({ splits: true, route: false });
    expect(lost(world, 0)).toMatchObject([{ value: { route: true }, whole: false }]);
  });

  it('手元の記録を消した端末・新しい端末にも、選びが届く。サーバーが前の時点に戻っても、あとの選びは残る', () => {
    const world = newWorld(2, SYNC_KINDS);
    choose(world, 0, 'tsurumi', false);
    settleAll(world);
    world.devices[1] = newMemoryDevice('device-1-anew');
    everywhere(world);
    expect(alive(device(world, 1))[KEY]).toEqual({ tsurumi: false });
    const before = world.server;
    choose(world, 1, 'splits', false);
    settleAll(world);
    restore(world, before);
    everywhere(world);
    expect(stored(world.server)[KEY]).toEqual({ tsurumi: false, splits: false });
  });

  it('でたらめに選んで、やりとりしても（要求や返事が、届かないことも）、1台だけが変えた項目は、その端末が最後に選んだとおり。選んだ項目は、どれも残る', () => {
    const seed = 0x5eed_0174;
    const rand = random(seed);
    const int = (below: number): number => Math.floor(rand() * below);
    let alone = 0;
    for (let round = 0; round < 120; round++) {
      const world = newWorld(3, SYNC_KINDS);
      const last = new Map<PublishItem, Map<number, boolean>>();
      for (let step = 0; step < 24; step++) {
        const index = int(3);
        if (int(10) < 4) {
          const publish = PUBLISH_ITEMS[int(PUBLISH_ITEMS.length)] as PublishItem;
          const on = int(2) === 0;
          choose(world, index, publish, on);
          last.set(publish, (last.get(publish) ?? new Map<number, boolean>()).set(index, on));
        } else {
          const lost = int(10);
          exchange(world, index, lost === 0 ? 'request' : lost === 1 ? 'response' : null);
        }
      }
      everywhere(world);
      const value = stored(world.server)[KEY] ?? {};
      expect(Object.keys(value).sort(), `種 ${seed}・${round} 回め`).toEqual([...last.keys()].sort());
      for (const [publish, by] of last) {
        if (by.size !== 1) continue;
        alone += 1;
        expect(value[publish], `種 ${seed}・${round} 回め・${publish}`).toBe([...by.values()][0]);
      }
    }
    expect(alone).toBeGreaterThan(100);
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
      | 'firstTimes'
      | 'publishChoices'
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
    expectTypeOf<SyncValues['firstTimes']>().toEqualTypeOf<FirstTimes>();
    expectTypeOf<SyncValues['publishChoices']>().toEqualTypeOf<ChosenToPublish>();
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
