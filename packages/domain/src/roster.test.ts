// 手持ちのキャラと聖遺物の形と、いまの状態の出し方（DK-0041）。
import { describe, expect, it } from 'vitest';
import type { ZodType } from 'zod';
import { artifactPieceSchema, characterBuildSchema, type ArtifactPiece } from './build.ts';
import { ARTIFACT_SLOTS, FLAT_STATS, MAIN_STATS, STAT_KEYS, characterKeySchema, displayStep10, type ArtifactSlot } from './game.ts';
import { newId, type EnteredArtifactId } from './id.ts';
import {
  ARTIFACT_SCAN_LIMIT,
  OBSERVED_AHEAD_MS,
  artifactScanSchema,
  buildNow,
  characterEquipmentSchema,
  enteredArtifactSchema,
  equippedNow,
  isAheadOf,
  originSchema,
  ownedCharacterSchema,
  replacesObservation,
  sameArtifactReading,
  scannedArtifactSchema,
  type ArtifactScan,
  type CharacterEquipment,
  type OwnedCharacter,
} from './roster.ts';
import { jst } from './testing.ts';

/** 断られた所（項目の道筋）。通ったら null。 */
function failedAt(schema: ZodType, value: unknown): string[] | null {
  const result = schema.safeParse(value);
  return result.success ? null : result.error.issues.map((issue) => issue.path.join('.'));
}
const passes = (schema: ZodType, value: unknown) => expect(failedAt(schema, value), JSON.stringify(value)).toBeNull();
const fails = (schema: ZodType, value: unknown) => expect(failedAt(schema, value), JSON.stringify(value)).not.toBeNull();

const T1 = jst('2026-12-10T12:00:00');
const T2 = jst('2026-12-11T12:00:00');
const T3 = jst('2026-12-12T12:00:00');
const A = characterKeySchema.parse('char-a');
const B = characterKeySchema.parse('char-b');

/** 聖遺物を作る。`mark` を変えると、値の違う聖遺物になる（読み取りの細かさの差より、大きく違う）。 */
function piece(slot: ArtifactSlot, mark = 1, more: Record<string, unknown> = {}): ArtifactPiece {
  return artifactPieceSchema.parse({
    set: 'set-a',
    slot,
    rarity: 5,
    level: 20,
    main: { stat: MAIN_STATS[slot][0], value10: 466 },
    subs: [
      { stat: 'critRate', value10: 30 + mark * 10 },
      { stat: 'critDamage', value10: 70 + mark * 10 },
    ],
    ...more,
  });
}
const fivePieces = (mark = 1) => ARTIFACT_SLOTS.map((slot) => piece(slot, mark));

const stats = {
  hp: { base10: 130_000, total10: 205_113 },
  atk: { base10: 8_470, total10: 21_034 },
  def: { base10: 7_630, total10: 9_021 },
  elementalMastery10: 800,
  critRate10: 702,
  critDamage10: 1_884,
  energyRecharge10: 1_130,
  bonuses: [{ stat: 'pyroDamage', value10: 466 }],
};
const ownedValue = {
  character: 'char-a',
  level: 90,
  constellation: 2,
  talents: { normal: 6, skill: 9, burst: 10 },
  weapon: { weapon: 'weapon-a', level: 90, refinement: 1 },
  stats,
  observedAt: T2,
  origin: 'imported',
};
const owned = (more: Record<string, unknown> = {}): OwnedCharacter => ownedCharacterSchema.parse({ ...ownedValue, ...more });
const equipment = (at: number, pieces: readonly ArtifactPiece[], more: Record<string, unknown> = {}): CharacterEquipment =>
  characterEquipmentSchema.parse({ character: 'char-a', artifacts: { kind: 'pieces', pieces }, observedAt: at, origin: 'imported', ...more });
const scan = (at: number, ...pieces: readonly (readonly [ArtifactPiece, string | null])[]): ArtifactScan =>
  artifactScanSchema.parse({ observedAt: at, pieces: pieces.map(([entry, equippedBy]) => ({ piece: entry, equippedBy })) });
/** そのキャラが、渡した聖遺物を着けている、スキャンの結果。 */
const scanOf = (at: number, pieces: readonly ArtifactPiece[]): ArtifactScan => scan(at, ...pieces.map((entry) => [entry, 'char-a'] as const));
/** 割合のサブの効果（会心）の値を、どれも `by` だけずらした聖遺物。 */
const shifted = (pieces: readonly ArtifactPiece[], by: number): ArtifactPiece[] =>
  pieces.map((entry) => artifactPieceSchema.parse({ ...entry, subs: entry.subs.map((sub) => ({ ...sub, value10: sub.value10 + by })) }));

/** 値の中の、全部の入れ物（オブジェクトと並び）。 */
function containers(value: unknown, found = new Set<object>()): Set<object> {
  if (typeof value !== 'object' || value === null || found.has(value)) return found;
  found.add(value);
  for (const inner of Object.values(value)) containers(inner, found);
  return found;
}
/** 返した値が、渡した値の入れ物を、どの深さでも、そのまま持っていないこと。 */
function expectFresh(result: unknown, ...sources: unknown[]): void {
  const given = new Set<object>();
  for (const source of sources) containers(source, given);
  const made = containers(result);
  expect(made.size).toBeGreaterThan(0);
  expect([...made].filter((entry) => given.has(entry)).map((entry) => JSON.stringify(entry))).toEqual([]);
}

describe('手持ちのキャラ', () => {
  it('聖遺物のほかの状態と、いつの状態か・どこから来たかを持つ', () => {
    passes(ownedCharacterSchema, ownedValue);
    passes(ownedCharacterSchema, {
      character: 'char-a',
      level: null,
      constellation: null,
      talents: { normal: null, skill: null, burst: null },
      weapon: null,
      stats: null,
      observedAt: T1,
      origin: 'entered',
    });
    for (const key of Object.keys(ownedValue)) {
      const { [key as 'level']: _dropped, ...rest } = ownedValue;
      fails(ownedCharacterSchema, rest);
    }
    // 聖遺物は、ここに入れない（キャラの装備に入れる）。
    fails(ownedCharacterSchema, { ...ownedValue, artifacts: null });
    expect(failedAt(ownedCharacterSchema, { ...ownedValue, observedAt: null })).toEqual(['observedAt']);
    expect(failedAt(ownedCharacterSchema, { ...ownedValue, observedAt: 1.5 })).toEqual(['observedAt']);
    expect(failedAt(ownedCharacterSchema, { ...ownedValue, origin: 'scan' })).toEqual(['origin']);
    expect(originSchema.options).toEqual(['imported', 'entered']);
  });

  it('能力値を持つのは、取り込んだままのものだけ', () => {
    passes(ownedCharacterSchema, { ...ownedValue, origin: 'imported', stats: null });
    passes(ownedCharacterSchema, { ...ownedValue, origin: 'entered', stats: null });
    expect(failedAt(ownedCharacterSchema, { ...ownedValue, origin: 'entered' })).toEqual(['stats']);
  });
});

describe('キャラの装備', () => {
  it('着けている聖遺物（1つずつか、セットごとの数だけ）を、必ず持つ', () => {
    passes(characterEquipmentSchema, { character: 'char-a', artifacts: { kind: 'pieces', pieces: fivePieces() }, observedAt: T1, origin: 'imported' });
    passes(characterEquipmentSchema, { character: 'char-a', artifacts: { kind: 'pieces', pieces: [] }, observedAt: T1, origin: 'imported' });
    passes(characterEquipmentSchema, { character: 'char-a', artifacts: { kind: 'sets', sets: [{ set: 'set-a', count: 4 }] }, observedAt: T1, origin: 'entered' });
    // 強化の途中のものも、着けていれば残す。
    passes(characterEquipmentSchema, { character: 'char-a', artifacts: { kind: 'pieces', pieces: [piece('flower', 1, { level: 0, rarity: 4 })] }, observedAt: T1, origin: 'imported' });
    expect(failedAt(characterEquipmentSchema, { character: 'char-a', artifacts: null, observedAt: T1, origin: 'imported' })).toEqual(['artifacts']);
    fails(characterEquipmentSchema, { character: 'char-a', observedAt: T1, origin: 'imported' });
    fails(characterEquipmentSchema, { character: 'char-a', artifacts: { kind: 'pieces', pieces: [] }, observedAt: T1 });
    expect(failedAt(characterEquipmentSchema, { character: 'char-a', artifacts: { kind: 'pieces', pieces: [piece('flower'), piece('flower', 2)] }, observedAt: T1, origin: 'imported' })).toEqual(['artifacts.pieces']);
  });
});

describe('スキャンの結果', () => {
  it('残すのは、★5 を上限まで強化したものと、キャラが着けているものだけ', () => {
    passes(scannedArtifactSchema, { piece: piece('flower'), equippedBy: null });
    passes(scannedArtifactSchema, { piece: piece('flower'), equippedBy: 'char-a' });
    passes(scannedArtifactSchema, { piece: piece('flower', 1, { level: 0 }), equippedBy: 'char-a' });
    passes(scannedArtifactSchema, { piece: piece('flower', 1, { rarity: 4, level: 16 }), equippedBy: 'char-a' });
    expect(failedAt(scannedArtifactSchema, { piece: piece('flower', 1, { level: 19 }), equippedBy: null })).toEqual(['piece']);
    expect(failedAt(scannedArtifactSchema, { piece: piece('flower', 1, { rarity: 4, level: 16 }), equippedBy: null })).toEqual(['piece']);
    fails(scannedArtifactSchema, { piece: piece('flower') });
    expect(failedAt(scannedArtifactSchema, { piece: { ...piece('flower'), level: 21 }, equippedBy: 'char-a' })).toEqual(['piece.level']);
  });

  it('幅の外のレア度・強化のレベルは、その値だけを、1回だけ断る', () => {
    expect(failedAt(scannedArtifactSchema, { piece: { ...piece('flower'), level: 21 }, equippedBy: null })).toEqual(['piece.level']);
    expect(failedAt(scannedArtifactSchema, { piece: { ...piece('flower'), level: -1 }, equippedBy: null })).toEqual(['piece.level']);
    expect(failedAt(scannedArtifactSchema, { piece: { ...piece('flower'), level: 19.5 }, equippedBy: null })).toEqual(['piece.level']);
    expect(failedAt(scannedArtifactSchema, { piece: { ...piece('flower'), rarity: 6 }, equippedBy: null })).toEqual(['piece.rarity']);
    expect(failedAt(scannedArtifactSchema, { piece: { ...piece('flower'), rarity: 0 }, equippedBy: null })).toEqual(['piece.rarity']);
    const id = newId<EnteredArtifactId>();
    expect(failedAt(enteredArtifactSchema, { id, piece: { ...piece('flower'), level: 21 }, observedAt: T1 })).toEqual(['piece.level']);
    expect(failedAt(enteredArtifactSchema, { id, piece: { ...piece('flower'), rarity: 6 }, observedAt: T1 })).toEqual(['piece.rarity']);
    // ★4 の上限を越えた強化と、残さないレア度は、別々の理由。
    expect(failedAt(scannedArtifactSchema, { piece: { ...piece('flower'), rarity: 4 }, equippedBy: null })).toEqual(['piece.level', 'piece']);
  });

  it('1人のキャラが、同じ部位に2つ着けていることはない。着けていないものは、いくつあってもよい', () => {
    passes(artifactScanSchema, { observedAt: T1, pieces: [] });
    passes(artifactScanSchema, {
      observedAt: T1,
      pieces: [
        { piece: piece('flower'), equippedBy: 'char-a' },
        { piece: piece('flower', 2), equippedBy: 'char-b' },
        { piece: piece('plume'), equippedBy: 'char-a' },
        { piece: piece('flower', 3), equippedBy: null },
        { piece: piece('flower', 3), equippedBy: null },
      ],
    });
    expect(
      failedAt(artifactScanSchema, {
        observedAt: T1,
        pieces: [
          { piece: piece('flower'), equippedBy: 'char-a' },
          { piece: piece('flower', 2), equippedBy: 'char-a' },
        ],
      }),
    ).toEqual(['pieces']);
  });

  it('上限ちょうどまで持てる', () => {
    const loose = { piece: piece('flower'), equippedBy: null };
    passes(artifactScanSchema, { observedAt: T1, pieces: Array.from({ length: ARTIFACT_SCAN_LIMIT }, () => loose) });
    expect(failedAt(artifactScanSchema, { observedAt: T1, pieces: Array.from({ length: ARTIFACT_SCAN_LIMIT + 1 }, () => loose) })).toEqual(['pieces']);
    expect(ARTIFACT_SCAN_LIMIT).toBe(3000);
  });

  it('形の合わない値で、確かめが投げない', () => {
    for (const value of [null, {}, { observedAt: T1, pieces: null }, { observedAt: T1, pieces: [null] }, { observedAt: T1, pieces: [{ piece: null, equippedBy: null }] }, { observedAt: T1, pieces: [{ piece: {}, equippedBy: 1 }] }]) {
      expect(() => artifactScanSchema.safeParse(value), JSON.stringify(value)).not.toThrow();
      fails(artifactScanSchema, value);
    }
  });
});

describe('手で入れた聖遺物', () => {
  it('★5 を上限まで強化したものだけ', () => {
    const id = newId<EnteredArtifactId>();
    passes(enteredArtifactSchema, { id, piece: piece('goblet'), observedAt: T1 });
    expect(failedAt(enteredArtifactSchema, { id, piece: piece('goblet', 1, { level: 16 }), observedAt: T1 })).toEqual(['piece']);
    expect(failedAt(enteredArtifactSchema, { id, piece: piece('goblet', 1, { rarity: 4, level: 16 }), observedAt: T1 })).toEqual(['piece']);
    expect(failedAt(enteredArtifactSchema, { id: 'x', piece: piece('goblet'), observedAt: T1 })).toEqual(['id']);
    fails(enteredArtifactSchema, { id, piece: piece('goblet') });
    fails(enteredArtifactSchema, { id, piece: piece('goblet'), observedAt: T1, equippedBy: 'char-a' });
  });
});

describe('取り込んだ項目が、いまの項目を置き換えるか', () => {
  it('新しい状態だけが、置き換える。同じ時刻なら、いまの項目を残す', () => {
    expect(replacesObservation({ observedAt: T2 }, null)).toBe(true);
    expect(replacesObservation({ observedAt: T2 }, { observedAt: T1 })).toBe(true);
    expect(replacesObservation({ observedAt: T2 }, { observedAt: T2 })).toBe(false);
    expect(replacesObservation({ observedAt: T1 }, { observedAt: T2 })).toBe(false);
  });

  it('届く順が違っても、残るのは、いちばん新しい状態', () => {
    const items = [T2, T1, T3, T1, T2].map((observedAt, index) => ({ observedAt, index }));
    const keep = (order: readonly number[]) => {
      let kept: (typeof items)[number] | null = null;
      for (const at of order) {
        const incoming = items[at] as (typeof items)[number];
        if (replacesObservation(incoming, kept)) kept = incoming;
      }
      return kept?.observedAt;
    };
    for (const order of [[0, 1, 2, 3, 4], [4, 3, 2, 1, 0], [2, 0, 4, 1, 3], [1, 3, 0, 4, 2]]) expect(keep(order), order.join()).toBe(T3);
  });

  it('見た時刻が、いまより先でも、10分までは、そのまま使う', () => {
    expect(OBSERVED_AHEAD_MS).toBe(600_000);
    expect([T1, T2, T2 + OBSERVED_AHEAD_MS, T2 + OBSERVED_AHEAD_MS + 1, T3].map((at) => isAheadOf(at, T2))).toEqual([false, false, false, true, true]);
  });
});

describe('読み取りの細かさの差', () => {
  it('実数の効果は、画面の 1。割合の効果は、画面の 0.1', () => {
    expect(FLAT_STATS).toEqual(['hp', 'atk', 'def', 'elementalMastery']);
    for (const stat of STAT_KEYS) expect(displayStep10(stat), stat).toBe(FLAT_STATS.includes(stat) ? 10 : 1);
  });

  const base = artifactPieceSchema.parse({
    set: 'set-a',
    slot: 'sands',
    rarity: 5,
    level: 20,
    main: { stat: 'atkPercent', value10: 466 },
    subs: [
      { stat: 'critRate', value10: 105 },
      { stat: 'critDamage', value10: 210 },
      { stat: 'atk', value10: 330 },
      { stat: 'elementalMastery', value10: 400 },
    ],
  });
  const make = (more: Record<string, unknown>) => artifactPieceSchema.parse({ ...base, ...more });
  const withSub = (index: number, value10: number) => make({ subs: base.subs.map((sub, at) => (at === index ? { ...sub, value10 } : sub)) });
  const flower = make({ slot: 'flower', main: { stat: 'hp', value10: 47_800 } });

  it('どの値も、画面の1目盛りまでの差なら、同じと見る', () => {
    const near: [string, ArtifactPiece, ArtifactPiece][] = [
      ['同じ値', base, make({})],
      ['割合のサブが 0.1 小さい', base, withSub(0, 104)],
      ['割合のサブが 0.1 大きい', base, withSub(1, 211)],
      ['実数のサブが 1 小さい', base, withSub(2, 320)],
      ['実数のサブが 1 大きい', base, withSub(3, 410)],
      ['実数のサブが 0.5 違う', base, withSub(2, 335)],
      ['割合のメインが 0.1 小さい', base, make({ main: { stat: 'atkPercent', value10: 465 } })],
      ['割合のメインが 0.1 大きい', base, make({ main: { stat: 'atkPercent', value10: 467 } })],
      ['実数のメインが 1 違う', flower, make({ slot: 'flower', main: { stat: 'hp', value10: 47_790 } })],
      ['全部の値が、少しずつ違う', base, make({ main: { stat: 'atkPercent', value10: 467 }, subs: [{ stat: 'critRate', value10: 104 }, { stat: 'critDamage', value10: 211 }, { stat: 'atk', value10: 340 }, { stat: 'elementalMastery', value10: 390 }] })],
      ['サブの並びの順が違う', base, make({ subs: [...base.subs].reverse() })],
      ['サブが無い', make({ subs: [] }), make({ subs: [] })],
    ];
    for (const [name, a, b] of near) {
      expect(sameArtifactReading(a, b), name).toBe(true);
      expect(sameArtifactReading(b, a), `${name}（逆）`).toBe(true);
    }
  });

  it('1目盛りを越えた差・種類の違い・数の違いは、同じと見ない', () => {
    const far: [string, ArtifactPiece, ArtifactPiece][] = [
      ['割合のサブが 0.2 小さい', base, withSub(0, 103)],
      ['割合のサブが 0.2 大きい', base, withSub(1, 212)],
      ['実数のサブが 1.1 小さい', base, withSub(2, 319)],
      ['実数のサブが 1.1 大きい', base, withSub(3, 411)],
      ['割合のメインが 0.2 違う', base, make({ main: { stat: 'atkPercent', value10: 468 } })],
      ['実数のメインが 1.1 違う', flower, make({ slot: 'flower', main: { stat: 'hp', value10: 47_811 } })],
      ['メインの種類が違う（値は同じ）', base, make({ main: { stat: 'hpPercent', value10: 466 } })],
      ['セットが違う', base, make({ set: 'set-b' })],
      ['部位が違う', base, make({ slot: 'goblet' })],
      ['強化のレベルが違う', base, make({ level: 19 })],
      ['レア度が違う', make({ level: 16 }), make({ rarity: 4, level: 16 })],
      ['サブの種類が違う（値は同じ）', base, make({ subs: [{ stat: 'energyRecharge', value10: 105 }, ...base.subs.slice(1)] })],
      ['サブが1つ少ない', base, make({ subs: base.subs.slice(0, 3) })],
      ['サブが無い', base, make({ subs: [] })],
    ];
    for (const [name, a, b] of far) {
      expect(sameArtifactReading(a, b), name).toBe(false);
      expect(sameArtifactReading(b, a), `${name}（逆）`).toBe(false);
    }
  });
});

describe('いま着けている聖遺物', () => {
  const worn = fivePieces(1);
  const other = fivePieces(2);

  it('どちらも無ければ、分からない', () => {
    expect(equippedNow(A, null, null)).toBeNull();
  });

  it('キャラの装備だけ・スキャンだけなら、ある方', () => {
    expect(equippedNow(A, equipment(T1, worn), null)).toEqual({ kind: 'pieces', pieces: worn });
    expect(equippedNow(A, null, scan(T1, [worn[0] as ArtifactPiece, 'char-a'], [other[0] as ArtifactPiece, 'char-b'], [other[1] as ArtifactPiece, null]))).toEqual({
      kind: 'pieces',
      pieces: [worn[0]],
    });
  });

  it('スキャンに、そのキャラの聖遺物が無ければ、何も着けていない', () => {
    expect(equippedNow(A, null, scan(T1, [other[0] as ArtifactPiece, 'char-b']))).toEqual({ kind: 'pieces', pieces: [] });
    expect(equippedNow(A, null, scan(T1))).toEqual({ kind: 'pieces', pieces: [] });
  });

  it('両方あれば、あとで見た方。同じ時刻なら、キャラの装備', () => {
    const scanned = (at: number) => scanOf(at, other);
    expect(equippedNow(A, equipment(T2, worn), scanned(T1))).toEqual({ kind: 'pieces', pieces: worn });
    expect(equippedNow(A, equipment(T2, worn), scanned(T2))).toEqual({ kind: 'pieces', pieces: worn });
    expect(equippedNow(A, equipment(T2, worn), scanned(T2 + 1))).toEqual({ kind: 'pieces', pieces: other });
    expect(equippedNow(A, equipment(T2, worn), scanned(T3))).toEqual({ kind: 'pieces', pieces: other });
  });

  it('スキャンの方があとでも、取り込んだ装備と、読み取りの細かさの差しか無ければ、取り込んだ値を出す', () => {
    const read = shifted(worn, 1);
    const later = scan(T3, ...[...read].reverse().map((entry) => [entry, 'char-a'] as const), [other[0] as ArtifactPiece, 'char-b'], [other[1] as ArtifactPiece, null]);
    expect(equippedNow(A, equipment(T2, worn), later)).toEqual({ kind: 'pieces', pieces: worn });
    expect(equippedNow(A, equipment(T2, worn), scanOf(T3, worn))).toEqual({ kind: 'pieces', pieces: worn });
    // どちらも、何も着けていない。
    expect(equippedNow(A, equipment(T2, []), scan(T3, [other[0] as ArtifactPiece, 'char-b']))).toEqual({ kind: 'pieces', pieces: [] });
  });

  it('1つでも、細かさの差を越えていれば、スキャンの値を、そのまま出す（一部だけを、取り込んだ値にしない）', () => {
    const read = shifted(worn, 1);
    const changed = read.map((entry, index) => (index === 2 ? (shifted([worn[2] as ArtifactPiece], 2)[0] as ArtifactPiece) : entry));
    expect(equippedNow(A, equipment(T2, worn), scanOf(T3, changed))).toEqual({ kind: 'pieces', pieces: changed });
    // 数が違う（外した・足した）。
    expect(equippedNow(A, equipment(T2, worn), scanOf(T3, read.slice(1)))).toEqual({ kind: 'pieces', pieces: read.slice(1) });
    expect(equippedNow(A, equipment(T2, worn.slice(1)), scanOf(T3, read))).toEqual({ kind: 'pieces', pieces: read });
    expect(equippedNow(A, equipment(T2, worn), scan(T3))).toEqual({ kind: 'pieces', pieces: [] });
    expect(equippedNow(A, equipment(T2, []), scanOf(T3, read.slice(0, 1)))).toEqual({ kind: 'pieces', pieces: read.slice(0, 1) });
    // 数は同じで、部位が違う。
    expect(equippedNow(A, equipment(T2, worn.slice(0, 2)), scanOf(T3, read.slice(1, 3)))).toEqual({ kind: 'pieces', pieces: read.slice(1, 3) });
  });

  it('手で入れた装備と、セットごとの数だけの装備には、当てない（あとのスキャンの値を出す）', () => {
    const read = shifted(worn, 1);
    expect(equippedNow(A, equipment(T2, worn, { origin: 'entered' }), scanOf(T3, read))).toEqual({ kind: 'pieces', pieces: read });
    const sets = characterEquipmentSchema.parse({ character: 'char-a', artifacts: { kind: 'sets', sets: [{ set: 'set-a', count: 5 }] }, observedAt: T2, origin: 'imported' });
    expect(equippedNow(A, sets, scanOf(T3, read))).toEqual({ kind: 'pieces', pieces: read });
  });

  it('セットごとの数だけの装備も、そのまま出す', () => {
    const sets = characterEquipmentSchema.parse({ character: 'char-a', artifacts: { kind: 'sets', sets: [{ set: 'set-a', count: 4 }] }, observedAt: T2, origin: 'entered' });
    expect(equippedNow(A, sets, scan(T1))).toEqual({ kind: 'sets', sets: [{ set: 'set-a', count: 4 }] });
  });

  it('別のキャラの装備は、使わない', () => {
    expect(equippedNow(B, equipment(T2, worn), null)).toBeNull();
    expect(equippedNow(B, equipment(T2, worn), scan(T1, [other[0] as ArtifactPiece, 'char-b']))).toEqual({ kind: 'pieces', pieces: [other[0]] });
    // あとのスキャンが、別のキャラの装備と同じ値でも、取り込んだ値にしない。
    const read = shifted(worn, 1);
    expect(equippedNow(B, equipment(T2, worn), scan(T3, ...read.map((entry) => [entry, 'char-b'] as const)))).toEqual({ kind: 'pieces', pieces: read });
  });

  it('返した値は、渡した値の入れ物を、どの深さでも、そのまま持たない', () => {
    const source = equipment(T2, worn);
    const sets = characterEquipmentSchema.parse({ character: 'char-a', artifacts: { kind: 'sets', sets: [{ set: 'set-a', count: 2 }, { set: 'set-b', count: 2 }] }, observedAt: T2, origin: 'entered' });
    const older = scanOf(T1, other);
    const newer = scanOf(T3, other);
    const near = scanOf(T3, shifted(worn, 1));
    const before = JSON.stringify([source, sets, older, newer, near]);
    for (const [name, result] of [
      ['キャラの装備だけ', equippedNow(A, source, null)],
      ['キャラの装備の方があと', equippedNow(A, source, older)],
      ['セットごとの数', equippedNow(A, sets, older)],
      ['スキャンだけ', equippedNow(A, null, newer)],
      ['スキャンの方があと', equippedNow(A, source, newer)],
      ['細かさの差だけ', equippedNow(A, source, near)],
    ] as const) {
      expect(result, name).not.toBeNull();
      expectFresh(result, source, sets, older, newer, near);
    }
    expect(JSON.stringify([source, sets, older, newer, near])).toBe(before);
  });
});

describe('キャラの、いまの状態', () => {
  const worn = fivePieces(1);
  const other = fivePieces(2);

  it('聖遺物のほかの状態に、いま着けている聖遺物を足す。実走に残す編成の形になる', () => {
    const build = buildNow(owned(), equipment(T2, worn), null);
    expect(build).toEqual({
      character: 'char-a',
      level: 90,
      constellation: 2,
      talents: { normal: 6, skill: 9, burst: 10 },
      weapon: { weapon: 'weapon-a', level: 90, refinement: 1 },
      stats,
      artifacts: { kind: 'pieces', pieces: worn },
    });
    expect(characterBuildSchema.parse(build)).toEqual(build);
    const unknown = buildNow(owned({ level: null, constellation: null, talents: { normal: null, skill: null, burst: null }, weapon: null, stats: null }), null, null);
    expect(unknown.artifacts).toBeNull();
    expect(characterBuildSchema.parse(unknown)).toEqual(unknown);
  });

  it('能力値を出すのは、出す聖遺物が、同じ取り込みの装備の値のときだけ', () => {
    // 同じ取り込み。
    expect(buildNow(owned(), equipment(T2, worn), null).stats).toEqual(stats);
    expect(buildNow(owned(), equipment(T2, worn), scanOf(T1, other)).stats).toEqual(stats);
    // 装備が無い・別の時刻の取り込み・手で入れた装備。
    expect(buildNow(owned(), null, null).stats).toBeNull();
    expect(buildNow(owned(), null, scanOf(T3, worn)).stats).toBeNull();
    expect(buildNow(owned(), equipment(T1, worn), null).stats).toBeNull();
    expect(buildNow(owned(), equipment(T3, worn), null).stats).toBeNull();
    expect(buildNow(owned(), equipment(T2, worn, { origin: 'entered' }), null).stats).toBeNull();
    // 手で直したキャラは、能力値を持たない。
    expect(buildNow(owned({ origin: 'entered', stats: null }), equipment(T2, worn), null).stats).toBeNull();
    // 取り込んだキャラに、能力値が無ければ、出さない。
    expect(buildNow(owned({ stats: null }), equipment(T2, worn), null).stats).toBeNull();
  });

  it('あとのスキャンが、読み取りの細かさの差しか無ければ、取り込んだ値と、能力値を出す', () => {
    const read = shifted(worn, 1);
    const later = scan(T3, ...[...read].reverse().map((entry) => [entry, 'char-a'] as const), [other[0] as ArtifactPiece, 'char-b']);
    const build = buildNow(owned(), equipment(T2, worn), later);
    expect(build.artifacts).toEqual({ kind: 'pieces', pieces: worn });
    expect(build.stats).toEqual(stats);
    // 取り込んだ時刻が、手持ちのキャラと違えば、取り込んだ値は出すが、能力値は出さない。
    const apart = buildNow(owned(), equipment(T1, worn), later);
    expect(apart.artifacts).toEqual({ kind: 'pieces', pieces: worn });
    expect(apart.stats).toBeNull();
  });

  it('あとのスキャンで、着けている聖遺物が変わっていたら、スキャンの値を出し、能力値は出さない', () => {
    const cases: [string, ArtifactPiece[]][] = [
      ['1つを着け替えた', worn.map((entry, index) => (index === 0 ? (other[0] as ArtifactPiece) : entry))],
      ['1つの値が、細かさの差を越えて違う', worn.map((entry, index) => (index === 4 ? (shifted([entry], 2)[0] as ArtifactPiece) : entry))],
      // 時計の攻撃力%と HP% は、同じ値になる。種類が違えば、別の聖遺物。
      ['メインの種類だけが違う', worn.map((entry) => (entry.slot === 'sands' ? piece('sands', 1, { main: { stat: MAIN_STATS.sands[1], value10: 466 } }) : entry))],
      ['1つ外した', worn.slice(1)],
      ['全部外した', []],
    ];
    for (const [name, now] of cases) {
      const build = buildNow(owned(), equipment(T2, worn), scanOf(T3, now));
      expect(build.artifacts, name).toEqual({ kind: 'pieces', pieces: now });
      expect(build.stats, name).toBeNull();
    }
  });

  it('セットごとの数だけの取り込みでも、同じ取り込みなら、能力値を出す。あとのスキャンがあれば、スキャンの値で、能力値は出さない', () => {
    const sets = characterEquipmentSchema.parse({ character: 'char-a', artifacts: { kind: 'sets', sets: [{ set: 'set-a', count: 5 }] }, observedAt: T2, origin: 'imported' });
    expect(buildNow(owned(), sets, null).stats).toEqual(stats);
    expect(buildNow(owned(), sets, scanOf(T1, worn)).artifacts).toEqual({ kind: 'sets', sets: [{ set: 'set-a', count: 5 }] });
    const after = buildNow(owned(), sets, scanOf(T3, worn));
    expect(after.artifacts).toEqual({ kind: 'pieces', pieces: worn });
    expect(after.stats).toBeNull();
  });

  it('別のキャラの装備は、使わない', () => {
    const forB = characterEquipmentSchema.parse({ character: 'char-b', artifacts: { kind: 'pieces', pieces: worn }, observedAt: T2, origin: 'imported' });
    const build = buildNow(owned(), forB, null);
    expect(build.artifacts).toBeNull();
    expect(build.stats).toBeNull();
    const withScan = buildNow(owned(), forB, scanOf(T3, shifted(worn, 1)));
    expect(withScan.artifacts).toEqual({ kind: 'pieces', pieces: shifted(worn, 1) });
    expect(withScan.stats).toBeNull();
  });

  it('返した値は、渡した値の入れ物を、どの深さでも、そのまま持たない', () => {
    const source = owned({ stats: { ...stats, bonuses: [{ stat: 'pyroDamage', value10: 466 }, { stat: 'healingBonus', value10: 120 }] } });
    const worn2 = equipment(T2, worn);
    const newer = scanOf(T3, other);
    const before = JSON.stringify([source, worn2, newer]);
    const fromEquipment = buildNow(source, worn2, null);
    expect(fromEquipment.stats).not.toBeNull();
    expect(fromEquipment.weapon).not.toBeNull();
    expectFresh(fromEquipment, source, worn2, newer);
    expectFresh(buildNow(source, worn2, newer), source, worn2, newer);
    expectFresh(buildNow(source, null, null), source, worn2, newer);
    expect(JSON.stringify([source, worn2, newer])).toBe(before);
  });
});
