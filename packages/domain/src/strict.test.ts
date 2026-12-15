// どの段でも、知らない項目と、欠けた項目を断る。確かめは、値を書き換えない。JSON を通しても同じ（DK-0035）。
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { recordCategorySchema, recordRulesSchema } from './category.ts';
import { runnerNameSchema } from './name.ts';
import { publicRouteSchema, publicRouteVersionSchema } from './publicRoute.ts';
import { publishChoicesSchema, recordContentSchema, submittedRecordSchema } from './record.ts';
import { referenceSegmentSchema } from './reference.ts';
import { artifactScanSchema, characterEquipmentSchema, enteredArtifactSchema, ownedCharacterSchema } from './roster.ts';
import { routeDraftSchema, routeSchema, routeVersionSchema } from './route.ts';
import { runSchema } from './run.ts';
import { jst, run, version } from './testing.ts';
import { youtubeRefSchema } from './video.ts';
import { wishPoolSchema } from './wish.ts';

const ID = {
  a: '0f8fad5b-d9cb-469f-a165-70867728950e',
  b: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  c: '16fd2706-8baf-433b-82eb-8c7fada847da',
  d: 'b5c3d4e6-1f2a-4b3c-bd4e-5f6a7b8c9d0e',
};
const CREATED = jst('2026-12-01T12:00:00');
const STOPS = [
  { kind: 'warp', warp: 'mondstadt-1', at: { map: 'teyvat', floor: null, x: -1250.5, y: 330.25 }, name: '出発' },
  { kind: 'enemyGroup', at: { map: 'teyvat', floor: null, x: -1200, y: 310 }, name: 'ボス前', plannedCount: 5 },
  { kind: 'via', at: { map: 'enkanomiya', floor: 'B2', x: 3, y: -4 } },
  { kind: 'enemyGroup', at: { map: 'enkanomiya', floor: 'B2', x: 10, y: -8 }, name: null, plannedCount: 0 },
  { kind: 'warp', warp: 'enkanomiya_2', at: { map: 'enkanomiya', floor: 'B2', x: 20, y: -20 }, name: null },
];

const PIECE = {
  set: 'set-a',
  slot: 'circlet',
  rarity: 5,
  level: 20,
  main: { stat: 'critRate', value10: 311 },
  subs: [
    { stat: 'critDamage', value10: 210 },
    { stat: 'atk', value10: 190 },
  ],
};
const STATS = {
  hp: { base10: 130_000, total10: 205_113 },
  atk: { base10: 8_470, total10: 21_034 },
  def: { base10: 7_630, total10: 9_021 },
  elementalMastery10: 800,
  critRate10: 702,
  critDamage10: 1_884,
  energyRecharge10: 1_130,
  bonuses: [{ stat: 'pyroDamage', value10: 466 }],
};

/** 形ごとの、全部の項目を埋めた見本（確かめを通る、外から来た形のままの値）。 */
const samples: readonly (readonly [string, z.ZodType, object])[] = [
  ['ルート', routeSchema, { id: ID.a, name: 'いつものルート', currentVersion: ID.b, createdAt: CREATED }],
  ['ルートの版', routeVersionSchema, { id: ID.b, route: ID.a, parent: ID.c, createdAt: CREATED, stops: STOPS }],
  [
    '下書き（本人の版をもとに）',
    routeDraftSchema,
    { id: ID.d, origin: 'own', base: { route: ID.a, version: ID.b }, name: '案', createdAt: CREATED, stops: STOPS },
  ],
  ['下書き（新しい案）', routeDraftSchema, { id: ID.d, origin: 'ai', base: null, name: null, createdAt: CREATED, stops: [] }],
  [
    '実走（区切りつき）',
    runSchema,
    {
      id: ID.c,
      date: '2026-12-15',
      startedAt: jst('2026-12-15T21:00:00'),
      route: { route: ID.a, version: ID.b },
      outcome: 'finished',
      source: 'desktop',
      timing: {
        kind: 'splits',
        totalMs: 100_000,
        splits: [
          { at: 30_000, by: 'load', loadMs: 4_000 },
          { at: 50_000, by: 'manual', loadMs: null },
          { at: 70_000, by: 'load', loadMs: null },
        ],
      },
      kills: 402,
      tsurumi: { cycle: '1', layout: 'CBCCCBCCCB', entered: true, fullRound: false },
      team: [
        {
          character: 'char-a',
          level: 90,
          constellation: 0,
          talents: { normal: 1, skill: 9, burst: 10 },
          weapon: { weapon: 'weapon-a', level: 90, refinement: 1 },
          stats: STATS,
          artifacts: {
            kind: 'pieces',
            pieces: [
              {
                set: 'set-a',
                slot: 'circlet',
                rarity: 5,
                level: 20,
                main: { stat: 'critRate', value10: 311 },
                subs: [
                  { stat: 'critDamage', value10: 210 },
                  { stat: 'atk', value10: 190 },
                ],
              },
            ],
          },
        },
        { character: 'char-b', level: null, constellation: null, talents: { normal: null, skill: null, burst: null }, weapon: null, stats: null, artifacts: { kind: 'sets', sets: [{ set: 'set-a', count: 4 }] } },
      ],
    },
  ],
  [
    '実走（手で入れた総タイム）',
    runSchema,
    {
      id: ID.d,
      date: '2026-12-14',
      startedAt: null,
      route: null,
      outcome: 'interrupted',
      source: 'entered',
      timing: { kind: 'total', totalMs: 90_000 },
      kills: null,
      tsurumi: { cycle: null, layout: null, entered: null, fullRound: null },
      team: null,
    },
  ],
  [
    '手持ちのキャラ',
    ownedCharacterSchema,
    {
      character: 'char-a',
      level: 90,
      constellation: 0,
      talents: { normal: 1, skill: 9, burst: 10 },
      weapon: { weapon: 'weapon-a', level: 90, refinement: 1 },
      stats: STATS,
      observedAt: CREATED,
      origin: 'imported',
    },
  ],
  [
    'キャラの装備',
    characterEquipmentSchema,
    { character: 'char-a', artifacts: { kind: 'pieces', pieces: [PIECE] }, observedAt: CREATED, origin: 'imported' },
  ],
  [
    'スキャンの結果',
    artifactScanSchema,
    {
      observedAt: CREATED,
      pieces: [
        { piece: PIECE, equippedBy: 'char-a' },
        { piece: { ...PIECE, slot: 'flower', main: { stat: 'hp', value10: 47_800 } }, equippedBy: null },
      ],
    },
  ],
  ['手で入れた聖遺物', enteredArtifactSchema, { id: ID.a, piece: PIECE, observedAt: CREATED }],
  [
    '祈願履歴（種類1つ分）',
    wishPoolSchema,
    {
      pool: 'character',
      uid: '800000001',
      server: 'asia',
      entries: [
        { id: '1700000000000000001', time: '2026-12-01T19:03:11', type: 301, rarity: 5, item: { kind: 'character', character: 'char-a' }, gap: 4, gapComplete: false },
        { id: '1700000000000000002', time: '2026-12-01T19:03:11', type: 400, rarity: 4, item: { kind: 'weapon', weapon: 'weapon-a' }, gap: 0, gapComplete: true },
      ],
      end: { lastId: '1700000000000000009', since: 2, complete: true },
      coveredFrom: '2026-11-30T08:00:00',
      importedAt: CREATED,
    },
  ],
  ['記録の区分', recordCategorySchema, { mode: 'coop', pickup: 'pui', conditions: { enkanomiya: true, leyline: true, wl8: false, food: false, anything: true } }],
  [
    '記録の決まり（今の決まり）',
    recordRulesSchema,
    {
      kind: 'current',
      category: { mode: 'solo', pickup: 'npui', conditions: { enkanomiya: false, leyline: true, wl8: true, food: false, anything: true } },
      tools: 'restricted',
      blessing: false,
    },
  ],
  ['記録の決まり（古い決まり）', recordRulesSchema, { kind: 'legacy', label: 'Cost 16' }],
  ['動画への参照', youtubeRefSchema, { id: 'dQw4w9WgXcQ', startMs: 61_000 }],
  ['出すかどうかの選び方', publishChoicesSchema, { splits: true, route: false, tsurumi: true, artifacts: false }],
  [
    '記録の中身（じかの申請。任意の項目を、全部出す）',
    submittedRecordSchema,
    {
      rules: {
        kind: 'current',
        category: { mode: 'solo', pickup: 'npui', conditions: { enkanomiya: false, leyline: false, wl8: false, food: false, anything: false } },
        tools: null,
        blessing: false,
      },
      gameVersion: '6.2',
      date: '2026-12-15',
      timing: {
        kind: 'splits',
        totalMs: 100_000,
        splits: [
          { at: 30_000, by: 'load', loadMs: 4_000 },
          { at: 70_000, by: 'load', loadMs: 6_000 },
        ],
      },
      measuredBy: 'desktop',
      loadExcludedMs: 90_000,
      video: { id: 'dQw4w9WgXcQ', startMs: 61_000, kind: 'youtube' },
      team: [
        {
          character: 'char-a',
          level: 90,
          constellation: 0,
          talents: { normal: 1, skill: 9, burst: 10 },
          weapon: { weapon: 'weapon-a', level: 90, refinement: 1 },
          stats: STATS,
          artifacts: { kind: 'pieces', pieces: [PIECE] },
        },
      ],
      route: { route: ID.a, version: ID.b },
      tsurumi: { cycle: 'C', layout: 'CBCCCBCCCB' },
      description: '1行目\n2行目',
    },
  ],
  [
    '記録の中身（取り込んだ記録。分からない所は null）',
    recordContentSchema,
    {
      rules: { kind: 'legacy', label: 'Cost 16' },
      gameVersion: null,
      date: null,
      timing: { kind: 'total', totalMs: 90_000 },
      measuredBy: null,
      loadExcludedMs: null,
      video: { kind: 'link', url: 'https://www.twitch.tv/videos/123?t=1h2m' },
      team: null,
      route: null,
      tsurumi: null,
      description: null,
    },
  ],
  ['公開ルートの見出し', publicRouteSchema, { id: ID.a, name: 'いつものルート', reuse: true }],
  ['公開ルートの版', publicRouteVersionSchema, { id: ID.b, route: ID.a, stops: STOPS }],
  [
    '参考区間',
    referenceSegmentSchema,
    { id: ID.d, from: 'public', route: ID.a, version: ID.b, first: 1, last: 3, note: '北の崖を、先に回る。\n3区間目と入れ替える。', createdAt: CREATED },
  ],
  ['参考区間（メモ無し）', referenceSegmentSchema, { id: ID.d, from: 'own', route: ID.a, version: ID.b, first: 0, last: 0, note: null, createdAt: CREATED }],
  ['走者の名前', runnerNameSchema, { ja: 'かなで', romaji: 'Kanade' }],
];

type Path = readonly (string | number)[];

/** 値の中の、全部のオブジェクト（配列の要素も。根も含む）の場所。 */
function objectPaths(value: unknown, path: Path = []): Path[] {
  if (Array.isArray(value)) return value.flatMap((item: unknown, index) => objectPaths(item, [...path, index]));
  if (value === null || typeof value !== 'object') return [];
  return [path, ...Object.entries(value).flatMap(([key, item]) => objectPaths(item, [...path, key]))];
}

function objectAt(value: unknown, path: Path): Record<string, unknown> {
  let target = value;
  for (const key of path) target = (target as Record<string | number, unknown>)[key];
  return target as Record<string, unknown>;
}

function keysAt(value: object, path: Path): string[] {
  return Object.keys(objectAt(value, path));
}

/** 写しを作り、`path` のオブジェクトを `change` で変える。 */
function changed(value: object, path: Path, change: (target: Record<string, unknown>) => void): unknown {
  const copy: unknown = structuredClone(value);
  change(objectAt(copy, path));
  return copy;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}

describe.each(samples)('%s', (_, schema, sample) => {
  it('見本は通る', () => {
    expect(schema.safeParse(sample).success).toBe(true);
  });

  it('どの段のオブジェクトに知らない項目を足しても、その場所で断る', () => {
    const paths = objectPaths(sample);
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) {
      const result = schema.safeParse(
        changed(sample, path, (target) => {
          target['unknownField'] = null;
        }),
      );
      expect(result.success, path.join('.')).toBe(false);
      expect(result.error?.issues, path.join('.')).toContainEqual(
        expect.objectContaining({ code: 'unrecognized_keys', keys: ['unknownField'], path: [...path] }),
      );
    }
  });

  it('どの段のどの項目を欠いても断る（null で埋めずに省いた形を通さない）', () => {
    let count = 0;
    for (const path of objectPaths(sample)) {
      for (const key of keysAt(sample, path)) {
        const result = schema.safeParse(
          changed(sample, path, (target) => {
            delete target[key];
          }),
        );
        expect(result.success, [...path, key].join('.')).toBe(false);
        count++;
      }
    }
    expect(count).toBeGreaterThan(0);
  });

  it('確かめは、値を書き換えない（凍らせた値も通り、通った値は入れた値と同じ）', () => {
    const frozen = deepFreeze(structuredClone(sample));
    expect(schema.parse(frozen)).toStrictEqual(sample);
  });

  it('JSON にして戻しても、同じ値で通る', () => {
    const parsed: unknown = schema.parse(sample);
    expect(schema.parse(JSON.parse(JSON.stringify(parsed)))).toStrictEqual(parsed);
  });
});

describe('試験の道具で作った値', () => {
  it('JSON にして戻しても、同じ値で通る', () => {
    const route = version('W', 3, '.', 'W', 2);
    expect(routeVersionSchema.parse(JSON.parse(JSON.stringify(route)))).toStrictEqual(route);
    for (const value of [run(route, 100_000, [[30_000, 4_000]]), run(null, 90_000), run(null, 90_000, [[10_000, 'manual'], [20_000, null]])]) {
      expect(runSchema.parse(JSON.parse(JSON.stringify(value)))).toStrictEqual(value);
    }
  });
});
