// キャラ・武器・聖遺物の形と、編成の決まり（DK-0039・DK-0040）。
import { describe, expect, it } from 'vitest';
import type { ZodType } from 'zod';
import {
  BUILD_LIMITS,
  artifactPieceSchema,
  characterBuildSchema,
  statValueSchema,
  talentLevelsSchema,
  teamSchema,
  weaponBuildSchema,
} from './build.ts';
import {
  ARTIFACT_MAX_LEVEL,
  ARTIFACT_SLOTS,
  MAIN_STATS,
  STAT_KEYS,
  SUB_STATS,
  artifactSetKeySchema,
  characterKeySchema,
  weaponKeySchema,
} from './game.ts';
import { runSchema } from './run.ts';
import { run } from './testing.ts';

/** 断られた所（項目の道筋）。通ったら null。 */
function failedAt(schema: ZodType, value: unknown): string[] | null {
  const result = schema.safeParse(value);
  return result.success ? null : result.error.issues.map((issue) => issue.path.join('.'));
}
const passes = (schema: ZodType, value: unknown) => expect(failedAt(schema, value), JSON.stringify(value)).toBeNull();
const fails = (schema: ZodType, value: unknown) => expect(failedAt(schema, value), JSON.stringify(value)).not.toBeNull();

const circlet = {
  set: 'set-a',
  slot: 'circlet',
  rarity: 5,
  level: 20,
  main: { stat: 'critRate', value10: 311 },
  subs: [
    { stat: 'critDamage', value10: 210 },
    { stat: 'atkPercent', value10: 99 },
    { stat: 'atk', value10: 190 },
    { stat: 'energyRecharge', value10: 65 },
  ],
};
const unknownBuild = {
  character: 'char-a',
  level: null,
  constellation: null,
  talents: { normal: null, skill: null, burst: null },
  weapon: null,
  artifacts: null,
};
const fullBuild = {
  character: 'char-a',
  level: 90,
  constellation: 2,
  talents: { normal: 6, skill: 9, burst: 10 },
  weapon: { weapon: 'weapon-a', level: 90, refinement: 1 },
  artifacts: [circlet],
};

describe('ゲームのデータの表が付けた名前', () => {
  it('英数字と - と _ で、1文字から64文字まで', () => {
    for (const schema of [characterKeySchema, weaponKeySchema, artifactSetKeySchema]) {
      for (const name of ['a', 'Char_01', '10000002', 'traveler-anemo', 'a'.repeat(64)]) passes(schema, name);
      for (const name of ['', 'a'.repeat(65), 'a b', 'あ', 'a.b', null, 1]) fails(schema, name);
    }
  });

  it('部位は5つ。メインになれる種類は、部位ごとに決まっている。サブになれる種類は10', () => {
    expect(ARTIFACT_SLOTS).toHaveLength(5);
    expect(Object.keys(MAIN_STATS).sort()).toEqual([...ARTIFACT_SLOTS].sort());
    expect(MAIN_STATS.flower).toEqual(['hp']);
    expect(MAIN_STATS.plume).toEqual(['atk']);
    expect(MAIN_STATS.sands).toHaveLength(5);
    expect(MAIN_STATS.goblet).toHaveLength(12);
    expect(MAIN_STATS.circlet).toHaveLength(7);
    expect(SUB_STATS).toHaveLength(10);
    // どの表の種類も、効果の種類の一覧にあり、表の中で重ならない。
    for (const kinds of [...Object.values(MAIN_STATS), SUB_STATS]) {
      expect(new Set(kinds).size).toBe(kinds.length);
      for (const kind of kinds) expect(STAT_KEYS).toContain(kind);
    }
    // どの種類も、メインかサブの、どこかで使う。
    const used = new Set([...Object.values(MAIN_STATS).flat(), ...SUB_STATS]);
    expect([...used].sort()).toEqual([...STAT_KEYS].sort());
  });
});

describe('効果の値', () => {
  it('画面に出る数の10倍の整数。1 から上限ちょうどまで', () => {
    for (const value10 of [1, 466, 3110, BUILD_LIMITS.statValue10]) passes(statValueSchema, { stat: 'hp', value10 });
    for (const value10 of [0, -1, 46.6, BUILD_LIMITS.statValue10 + 1, '466', null]) fails(statValueSchema, { stat: 'hp', value10 });
    fails(statValueSchema, { stat: 'luck', value10: 10 });
    fails(statValueSchema, { stat: 'hp', value10: 10, unit: '%' });
  });
});

describe('聖遺物の1つ', () => {
  it('強化のレベルは、0 から、そのレア度の上限ちょうどまで', () => {
    for (const [rarity, max] of Object.entries(ARTIFACT_MAX_LEVEL)) {
      const piece = { ...circlet, rarity: Number(rarity) };
      passes(artifactPieceSchema, { ...piece, level: 0 });
      passes(artifactPieceSchema, { ...piece, level: max });
      expect(failedAt(artifactPieceSchema, { ...piece, level: max + 1 }), rarity).toEqual(['level']);
    }
    for (const rarity of [0, 6, 4.5, '5', null]) expect(failedAt(artifactPieceSchema, { ...circlet, rarity }), String(rarity)).toEqual(['rarity']);
    expect(failedAt(artifactPieceSchema, { ...circlet, level: -1 })).toEqual(['level']);
    expect(failedAt(artifactPieceSchema, { ...circlet, level: 1.5 })).toEqual(['level']);
  });

  it('メインの効果は、その部位でなれる種類だけ', () => {
    for (const slot of ARTIFACT_SLOTS) {
      for (const stat of STAT_KEYS) {
        const piece = { ...circlet, slot, main: { stat, value10: 10 }, subs: [] };
        if (MAIN_STATS[slot].includes(stat)) passes(artifactPieceSchema, piece);
        else expect(failedAt(artifactPieceSchema, piece), `${slot}・${stat}`).toEqual(['main.stat']);
      }
    }
  });

  it('サブの効果は、0 個から4つまで。なれる種類だけで、同じ種類を2つ持たず、メインと同じ種類を持たない', () => {
    passes(artifactPieceSchema, { ...circlet, subs: [] });
    passes(artifactPieceSchema, circlet);
    expect(failedAt(artifactPieceSchema, { ...circlet, subs: [...circlet.subs, { stat: 'hp', value10: 2090 }] })).toEqual(['subs']);
    for (const stat of STAT_KEYS) {
      const piece = { ...circlet, main: { stat: 'healingBonus', value10: 359 }, subs: [{ stat, value10: 10 }] };
      if (SUB_STATS.includes(stat)) passes(artifactPieceSchema, piece);
      else expect(failedAt(artifactPieceSchema, piece), stat).toEqual(['subs']);
    }
    const twice = [
      { stat: 'atk', value10: 190 },
      { stat: 'atk', value10: 160 },
    ];
    expect(failedAt(artifactPieceSchema, { ...circlet, subs: twice })).toEqual(['subs']);
    expect(failedAt(artifactPieceSchema, { ...circlet, subs: [{ stat: 'critRate', value10: 39 }] })).toEqual(['subs']);
  });

  it('形の合わない値で、確かめが投げない', () => {
    const broken = [
      { ...circlet, slot: 'ring' },
      { ...circlet, rarity: 9, level: 30 },
      { ...circlet, main: null },
      { ...circlet, subs: null },
      { ...circlet, subs: [null] },
      { ...circlet, main: { stat: 'luck', value10: 1 }, subs: [{ stat: 'luck', value10: 1 }] },
      {},
      null,
    ];
    for (const value of broken) expect(() => artifactPieceSchema.safeParse(value), JSON.stringify(value)).not.toThrow();
    for (const value of broken) fails(artifactPieceSchema, value);
  });
});

describe('武器と天賦', () => {
  it('武器：レベルと精錬ランクは、null か、1 から上限ちょうどまで', () => {
    passes(weaponBuildSchema, { weapon: 'weapon-a', level: null, refinement: null });
    passes(weaponBuildSchema, { weapon: 'weapon-a', level: 1, refinement: 1 });
    passes(weaponBuildSchema, { weapon: 'weapon-a', level: BUILD_LIMITS.weaponLevel, refinement: BUILD_LIMITS.refinement });
    for (const level of [0, BUILD_LIMITS.weaponLevel + 1, 1.5, '90', undefined]) {
      expect(failedAt(weaponBuildSchema, { weapon: 'weapon-a', level, refinement: 1 }), String(level)).toEqual(['level']);
    }
    for (const refinement of [0, BUILD_LIMITS.refinement + 1, 1.5, undefined]) {
      expect(failedAt(weaponBuildSchema, { weapon: 'weapon-a', level: 90, refinement }), String(refinement)).toEqual(['refinement']);
    }
    fails(weaponBuildSchema, { weapon: null, level: 90, refinement: 1 });
  });

  it('天賦：3つとも持つ。それぞれ、null か、1 から上限ちょうどまで', () => {
    passes(talentLevelsSchema, { normal: null, skill: null, burst: null });
    passes(talentLevelsSchema, { normal: 1, skill: BUILD_LIMITS.talentLevel, burst: 9 });
    for (const key of ['normal', 'skill', 'burst']) {
      const levels = { normal: 1, skill: 1, burst: 1 };
      for (const level of [0, BUILD_LIMITS.talentLevel + 1, 1.5, undefined]) {
        expect(failedAt(talentLevelsSchema, { ...levels, [key]: level }), `${key}・${String(level)}`).toEqual([key]);
      }
    }
    fails(talentLevelsSchema, { normal: 1, skill: 1, burst: 1, extra: 1 });
  });
});

describe('キャラ1人の状態', () => {
  it('分からない値は、null のまま通す', () => {
    passes(characterBuildSchema, unknownBuild);
    passes(characterBuildSchema, fullBuild);
    passes(characterBuildSchema, { ...fullBuild, artifacts: [] });
  });

  it('レベルは 1 から上限ちょうどまで。凸は 0 から上限ちょうどまで', () => {
    for (const level of [1, 90, BUILD_LIMITS.characterLevel]) passes(characterBuildSchema, { ...fullBuild, level });
    for (const level of [0, BUILD_LIMITS.characterLevel + 1, 89.5]) {
      expect(failedAt(characterBuildSchema, { ...fullBuild, level }), String(level)).toEqual(['level']);
    }
    for (const constellation of [0, BUILD_LIMITS.constellation]) passes(characterBuildSchema, { ...fullBuild, constellation });
    for (const constellation of [-1, BUILD_LIMITS.constellation + 1, 0.5]) {
      expect(failedAt(characterBuildSchema, { ...fullBuild, constellation }), String(constellation)).toEqual(['constellation']);
    }
  });

  it('省いた項目は、null の代わりにならない', () => {
    for (const key of ['level', 'constellation', 'talents', 'weapon', 'artifacts']) {
      const { [key]: _, ...rest } = unknownBuild as Record<string, unknown>;
      expect(failedAt(characterBuildSchema, rest), key).toEqual([key]);
    }
  });

  it('聖遺物は、部位ごとに1つまで（5つまで）', () => {
    const pieces = ARTIFACT_SLOTS.map((slot) => ({ ...circlet, slot, main: { stat: MAIN_STATS[slot][0], value10: 10 }, subs: [] }));
    passes(characterBuildSchema, { ...fullBuild, artifacts: pieces });
    expect(failedAt(characterBuildSchema, { ...fullBuild, artifacts: [circlet, circlet] })).toEqual(['artifacts']);
    fails(characterBuildSchema, { ...fullBuild, artifacts: [...pieces, circlet] });
    // 中の聖遺物の決まりも、効く。
    expect(failedAt(characterBuildSchema, { ...fullBuild, artifacts: [{ ...circlet, level: 21 }] })).toEqual(['artifacts.0.level']);
  });
});

describe('編成', () => {
  it('1人から4人まで。同じキャラが2人いてもよい', () => {
    passes(teamSchema, [unknownBuild]);
    passes(teamSchema, [fullBuild, unknownBuild, fullBuild, { ...unknownBuild, character: 'char-b' }]);
    fails(teamSchema, []);
    fails(teamSchema, Array.from({ length: BUILD_LIMITS.teamMembers + 1 }, () => unknownBuild));
    fails(teamSchema, null);
  });

  it('実走は、そのときの編成を、値で持つ。残していなければ null', () => {
    const base = run(null, 100_000);
    passes(runSchema, base);
    passes(runSchema, { ...base, team: [fullBuild, unknownBuild] });
    expect(failedAt(runSchema, { ...base, team: [] })).toEqual(['team']);
    expect(failedAt(runSchema, { ...base, team: [{ ...fullBuild, constellation: 7 }] })).toEqual(['team.0.constellation']);
    const { team: _, ...without } = base;
    expect(failedAt(runSchema, without)).toEqual(['team']);
  });

  it('通った値は、入れた値と同じ（書き換えない）', () => {
    const team = [fullBuild, unknownBuild];
    expect(teamSchema.parse(team)).toEqual(team);
    expect(JSON.parse(JSON.stringify(teamSchema.parse(team)))).toEqual(team);
  });
});
