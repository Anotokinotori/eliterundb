// 手持ちのキャラと聖遺物の形と、いまの状態の出し方（DK-0041）。
import { describe, expect, it } from 'vitest';
import type { ZodType } from 'zod';
import { artifactPieceSchema, characterBuildSchema, type ArtifactPiece } from './build.ts';
import { ARTIFACT_SLOTS, MAIN_STATS, characterKeySchema, type ArtifactSlot } from './game.ts';
import { newId, type EnteredArtifactId } from './id.ts';
import {
  ARTIFACT_SCAN_LIMIT,
  artifactScanSchema,
  buildNow,
  characterEquipmentSchema,
  enteredArtifactSchema,
  equippedNow,
  originSchema,
  ownedCharacterSchema,
  replacesObservation,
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

/** 聖遺物を作る。`mark` を変えると、値の違う聖遺物になる。 */
function piece(slot: ArtifactSlot, mark = 1, more: Record<string, unknown> = {}): ArtifactPiece {
  return artifactPieceSchema.parse({
    set: 'set-a',
    slot,
    rarity: 5,
    level: 20,
    main: { stat: MAIN_STATS[slot][0], value10: 466 },
    subs: [
      { stat: 'critRate', value10: 30 + mark },
      { stat: 'critDamage', value10: 70 + mark },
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

  it('両方あれば、新しい方。同じ時刻なら、キャラの装備', () => {
    const scanned = (at: number) => scan(at, [other[0] as ArtifactPiece, 'char-a']);
    expect(equippedNow(A, equipment(T2, worn), scanned(T1))).toEqual({ kind: 'pieces', pieces: worn });
    expect(equippedNow(A, equipment(T2, worn), scanned(T2))).toEqual({ kind: 'pieces', pieces: worn });
    expect(equippedNow(A, equipment(T2, worn), scanned(T2 + 1))).toEqual({ kind: 'pieces', pieces: [other[0]] });
    expect(equippedNow(A, equipment(T2, worn), scanned(T3))).toEqual({ kind: 'pieces', pieces: [other[0]] });
  });

  it('セットごとの数だけの装備も、そのまま出す', () => {
    const sets = characterEquipmentSchema.parse({ character: 'char-a', artifacts: { kind: 'sets', sets: [{ set: 'set-a', count: 4 }] }, observedAt: T2, origin: 'entered' });
    expect(equippedNow(A, sets, scan(T1))).toEqual({ kind: 'sets', sets: [{ set: 'set-a', count: 4 }] });
  });

  it('別のキャラの装備は、使わない', () => {
    expect(equippedNow(B, equipment(T2, worn), null)).toBeNull();
    expect(equippedNow(B, equipment(T2, worn), scan(T1, [other[0] as ArtifactPiece, 'char-b']))).toEqual({ kind: 'pieces', pieces: [other[0]] });
  });

  it('返した値を書き換えても、もとの値は変わらない', () => {
    const source = equipment(T2, worn);
    const scanned = scan(T3, [other[0] as ArtifactPiece, 'char-a']);
    const before = JSON.stringify([source, scanned]);
    for (const result of [equippedNow(A, source, null), equippedNow(A, source, scanned)]) {
      if (result === null || result.kind !== 'pieces') throw new Error('1つずつの形のはず');
      for (const entry of result.pieces) {
        entry.level = 0;
        entry.main.value10 = 1;
        entry.subs.length = 0;
      }
      result.pieces.length = 0;
    }
    expect(JSON.stringify([source, scanned])).toBe(before);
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

  it('能力値を出すのは、同じ取り込みの装備を、いまも着けているときだけ', () => {
    // 同じ取り込み。
    expect(buildNow(owned(), equipment(T2, worn), null).stats).toEqual(stats);
    expect(buildNow(owned(), equipment(T2, worn), scan(T1, [other[0] as ArtifactPiece, 'char-a'])).stats).toEqual(stats);
    // 装備が無い・別の時刻の取り込み・手で入れた装備。
    expect(buildNow(owned(), null, null).stats).toBeNull();
    expect(buildNow(owned(), equipment(T1, worn), null).stats).toBeNull();
    expect(buildNow(owned(), equipment(T3, worn), null).stats).toBeNull();
    expect(buildNow(owned(), equipment(T2, worn, { origin: 'entered' }), null).stats).toBeNull();
    // 手で直したキャラは、能力値を持たない。
    expect(buildNow(owned({ origin: 'entered', stats: null }), equipment(T2, worn), null).stats).toBeNull();
  });

  it('あとのスキャンで、着けている聖遺物が変わっていたら、能力値を出さない。値が同じなら、出す', () => {
    const same = scan(T3, ...[...worn].reverse().map((entry) => [entry, 'char-a'] as const), [other[0] as ArtifactPiece, 'char-b']);
    const afterSame = buildNow(owned(), equipment(T2, worn), same);
    expect(afterSame.stats).toEqual(stats);
    expect(afterSame.artifacts).toEqual({ kind: 'pieces', pieces: [...worn].reverse() });

    const swapped = scan(T3, ...worn.map((entry, index) => [index === 0 ? (other[0] as ArtifactPiece) : entry, 'char-a'] as const));
    expect(buildNow(owned(), equipment(T2, worn), swapped).stats).toBeNull();
    const fewer = scan(T3, ...worn.slice(1).map((entry) => [entry, 'char-a'] as const));
    expect(buildNow(owned(), equipment(T2, worn), fewer).stats).toBeNull();
    const none = scan(T3);
    expect(buildNow(owned(), equipment(T2, worn), none).stats).toBeNull();
    expect(buildNow(owned(), equipment(T2, worn), none).artifacts).toEqual({ kind: 'pieces', pieces: [] });
  });

  it('値が1つでも違えば、同じとは見ない', () => {
    const changes: Record<string, unknown>[] = [
      { set: 'set-b' },
      { level: 19 },
      { main: { stat: 'hp', value10: 467 } },
      { subs: [{ stat: 'critRate', value10: 31 }] },
      { subs: [{ stat: 'critRate', value10: 31 }, { stat: 'critDamage', value10: 72 }] },
      { subs: [{ stat: 'critRate', value10: 31 }, { stat: 'atk', value10: 71 }] },
    ];
    for (const change of changes) {
      const changed = scan(T3, ...worn.map((entry) => [entry.slot === 'flower' ? piece('flower', 1, change) : entry, 'char-a'] as const));
      expect(buildNow(owned(), equipment(T2, worn), changed).stats, JSON.stringify(change)).toBeNull();
    }
    // サブの効果の並びの順は、問わない。
    const reordered = scan(T3, ...worn.map((entry) => [{ ...entry, subs: [...entry.subs].reverse() }, 'char-a'] as const));
    expect(buildNow(owned(), equipment(T2, worn), reordered).stats).toEqual(stats);
  });

  it('別のキャラの装備は、使わない', () => {
    const forB = characterEquipmentSchema.parse({ character: 'char-b', artifacts: { kind: 'pieces', pieces: worn }, observedAt: T2, origin: 'imported' });
    const build = buildNow(owned(), forB, null);
    expect(build.artifacts).toBeNull();
    expect(build.stats).toBeNull();
  });

  it('返した値を書き換えても、もとの値は変わらない', () => {
    const source = owned();
    const worn2 = equipment(T2, worn);
    const before = JSON.stringify([source, worn2]);
    const build = buildNow(source, worn2, null);
    build.talents.normal = 1;
    if (build.weapon !== null) build.weapon.level = 1;
    if (build.stats !== null) {
      build.stats.hp.total10 = 0;
      build.stats.bonuses.length = 0;
    }
    expect(JSON.stringify([source, worn2])).toBe(before);
  });
});
