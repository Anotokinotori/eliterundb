// キャラ・武器・聖遺物の形と、編成の決まり（DK-0039・DK-0040）。
import { describe, expect, it } from 'vitest';
import type { ZodType } from 'zod';
import {
  BUILD_LIMITS,
  artifactLoadoutSchema,
  artifactPieceSchema,
  artifactSetCounts,
  baseAndTotalSchema,
  characterBuildSchema,
  characterStateSchema,
  characterStatsSchema,
  statValueSchema,
  talentLevelsSchema,
  teamSchema,
  weaponBuildSchema,
} from './build.ts';
import {
  ARTIFACT_MAX_LEVEL,
  ARTIFACT_SLOTS,
  BONUS_STATS,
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
  stats: null,
  artifacts: null,
};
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
const fullBuild = {
  character: 'char-a',
  level: 90,
  constellation: 2,
  talents: { normal: 6, skill: 9, burst: 10 },
  weapon: { weapon: 'weapon-a', level: 90, refinement: 1 },
  stats,
  artifacts: { kind: 'pieces', pieces: [circlet] },
};
const loadout = (...pieces: unknown[]) => ({ kind: 'pieces', pieces });

describe('ゲームのデータの表が付けた名前', () => {
  it('英数字と - と _ で、1文字から64文字まで', () => {
    for (const schema of [characterKeySchema, weaponKeySchema, artifactSetKeySchema]) {
      for (const name of ['a', 'Char_01', '10000002', 'traveler-anemo', 'a'.repeat(64)]) passes(schema, name);
      for (const name of ['', 'a'.repeat(65), 'a b', 'あ', 'a.b', null, 1]) fails(schema, name);
    }
  });

  it('表の中身（値そのもの）', () => {
    const body = ['hpPercent', 'atkPercent', 'defPercent', 'elementalMastery'];
    const damage = ['pyroDamage', 'hydroDamage', 'electroDamage', 'cryoDamage', 'anemoDamage', 'geoDamage', 'dendroDamage', 'physicalDamage'];
    expect(MAIN_STATS).toEqual({
      flower: ['hp'],
      plume: ['atk'],
      sands: [...body, 'energyRecharge'],
      goblet: [...body, ...damage],
      circlet: [...body, 'critRate', 'critDamage', 'healingBonus'],
    });
    expect(SUB_STATS).toEqual(['hp', 'hpPercent', 'atk', 'atkPercent', 'def', 'defPercent', 'elementalMastery', 'energyRecharge', 'critRate', 'critDamage']);
    expect(ARTIFACT_MAX_LEVEL).toEqual({ 1: 4, 2: 4, 3: 12, 4: 16, 5: 20 });
    expect(BONUS_STATS).toEqual(['healingBonus', ...damage]);
    expect(BUILD_LIMITS).toEqual({
      characterLevel: 100,
      constellation: 6,
      talentLevel: 15,
      weaponLevel: 90,
      refinement: 5,
      statValue10: 999_999,
      statTotal10: 9_999_999,
      teamMembers: 4,
    });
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
      // 全体の上限ちょうど（+20）も、そのレア度の上限を越えていれば、断る。
      if (max < ARTIFACT_MAX_LEVEL[5]) {
        expect(failedAt(artifactPieceSchema, { ...piece, level: ARTIFACT_MAX_LEVEL[5] }), rarity).toEqual(['level']);
      }
    }
    expect(failedAt(artifactPieceSchema, { ...circlet, set: null })).toEqual(['set']);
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
    // 入れ物そのものは、いつも持つ（null にしない）。
    fails(talentLevelsSchema, null);
    expect(failedAt(characterBuildSchema, { ...unknownBuild, talents: null })).toEqual(['talents']);
  });
});

describe('キャラ1人の状態', () => {
  it('分からない値は、null のまま通す', () => {
    passes(characterBuildSchema, unknownBuild);
    passes(characterBuildSchema, fullBuild);
    passes(characterBuildSchema, { ...fullBuild, artifacts: loadout() });
    passes(characterBuildSchema, { ...fullBuild, artifacts: { kind: 'sets', sets: [{ set: 'set-a', count: 4 }] } });
    expect(failedAt(characterBuildSchema, { ...fullBuild, character: null })).toEqual(['character']);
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

  it('聖遺物を1つずつ持つとき：部位ごとに1つまで（5つまで）', () => {
    const pieces = ARTIFACT_SLOTS.map((slot) => ({ ...circlet, slot, main: { stat: MAIN_STATS[slot][0], value10: 10 }, subs: [] }));
    passes(artifactLoadoutSchema, loadout(...pieces));
    passes(artifactLoadoutSchema, loadout());
    expect(failedAt(artifactLoadoutSchema, loadout(circlet, circlet))).toEqual(['pieces']);
    expect(failedAt(artifactLoadoutSchema, loadout(...pieces, circlet))).toEqual(['pieces']);
    // 中の聖遺物の決まりも、キャラの中で効く。
    expect(failedAt(characterBuildSchema, { ...fullBuild, artifacts: loadout({ ...circlet, level: 21 }) })).toEqual([
      'artifacts.pieces.0.level',
    ]);
  });

  it('セットごとの数だけ持つとき：1つ以上。同じセットを2回書かず、合わせて5つまで', () => {
    const sets = (...entries: [string, number][]) => ({ kind: 'sets', sets: entries.map(([set, count]) => ({ set, count })) });
    for (const value of [sets(['a', 4]), sets(['a', 2], ['b', 2]), sets(['a', 1]), sets(['a', 5]), sets(['a', 4], ['b', 1]), sets(['a', 1], ['b', 1], ['c', 1], ['d', 1], ['e', 1])]) {
      passes(artifactLoadoutSchema, value);
    }
    expect(failedAt(artifactLoadoutSchema, sets())).toEqual(['sets']);
    expect(failedAt(artifactLoadoutSchema, sets(['a', 2], ['a', 2]))).toEqual(['sets']);
    expect(failedAt(artifactLoadoutSchema, sets(['a', 4], ['b', 2]))).toEqual(['sets']);
    expect(failedAt(artifactLoadoutSchema, sets(['a', 0]))).toEqual(['sets.0.count']);
    expect(failedAt(artifactLoadoutSchema, sets(['a', 6]))).toEqual(['sets.0.count']);
    expect(failedAt(artifactLoadoutSchema, sets(['a', 1.5]))).toEqual(['sets.0.count']);
  });

  it('持ち方は、2つのどちらか。混ぜない', () => {
    fails(artifactLoadoutSchema, { kind: 'pieces', sets: [{ set: 'a', count: 4 }] });
    fails(artifactLoadoutSchema, { kind: 'sets', pieces: [] });
    fails(artifactLoadoutSchema, { kind: 'pieces', pieces: [], sets: [{ set: 'a', count: 4 }] });
    fails(artifactLoadoutSchema, { kind: 'none' });
    fails(artifactLoadoutSchema, [circlet]);
    for (const value of [{ kind: 'pieces', pieces: null }, { kind: 'sets', sets: null }, { kind: 'sets', sets: [null] }, {}]) {
      expect(() => artifactLoadoutSchema.safeParse(value), JSON.stringify(value)).not.toThrow();
      fails(artifactLoadoutSchema, value);
    }
  });

  it('セットごとの数：1つずつ持つときは、数えて出す。数だけ持つときは、そのまま', () => {
    const piece = (set: string, slot: string) => ({ ...circlet, set, slot, main: { stat: MAIN_STATS[slot as 'flower'][0], value10: 10 }, subs: [] });
    const pieces = artifactLoadoutSchema.parse(loadout(piece('b', 'flower'), piece('a', 'plume'), piece('b', 'sands'), piece('b', 'goblet'), piece('b', 'circlet')));
    expect(artifactSetCounts(pieces)).toEqual([
      { set: 'b', count: 4 },
      { set: 'a', count: 1 },
    ]);
    expect(artifactSetCounts(artifactLoadoutSchema.parse(loadout()))).toEqual([]);
    const sets = artifactLoadoutSchema.parse({ kind: 'sets', sets: [{ set: 'a', count: 2 }, { set: 'b', count: 2 }] });
    expect(artifactSetCounts(sets)).toEqual([
      { set: 'a', count: 2 },
      { set: 'b', count: 2 },
    ]);
    // 返した並びを書き換えても、もとの値は変わらない。
    const counted = artifactSetCounts(sets);
    counted.reverse();
    for (const entry of counted) entry.count = 5;
    expect(sets).toEqual({ kind: 'sets', sets: [{ set: 'a', count: 2 }, { set: 'b', count: 2 }] });
  });
});

describe('キャラの能力値', () => {
  it('基礎の値と、合わせた値：0 から上限ちょうどまで。合わせた値は、基礎の値より小さくならない', () => {
    for (const value of [{ base10: 0, total10: 0 }, { base10: 10, total10: 10 }, { base10: 0, total10: BUILD_LIMITS.statTotal10 }]) {
      passes(baseAndTotalSchema, value);
    }
    expect(failedAt(baseAndTotalSchema, { base10: 11, total10: 10 })).toEqual(['total10']);
    expect(failedAt(baseAndTotalSchema, { base10: -1, total10: 10 })).toEqual(['base10']);
    expect(failedAt(baseAndTotalSchema, { base10: 0, total10: BUILD_LIMITS.statTotal10 + 1 })).toEqual(['total10']);
    expect(failedAt(baseAndTotalSchema, { base10: 0.5, total10: 10 })).toEqual(['base10']);
    // 幅の外の値は、その値だけを、1回だけ断る（正しい方の値を、断らない）。
    expect(failedAt(baseAndTotalSchema, { base10: 0, total10: -1 })).toEqual(['total10']);
    expect(failedAt(baseAndTotalSchema, { base10: BUILD_LIMITS.statTotal10 + 1, total10: 5 })).toEqual(['base10']);
    expect(failedAt(baseAndTotalSchema, { base10: 5, total10: 0.5 })).toEqual(['total10']);
    expect(new Set(failedAt(baseAndTotalSchema, { base10: 1e300, total10: 0 }))).toEqual(new Set(['base10']));
    fails(baseAndTotalSchema, { base10: 0 });
    fails(baseAndTotalSchema, { base10: 0, total10: 0, extra: 0 });
  });

  it('全部の項目を持つ。0 でもよい', () => {
    passes(characterStatsSchema, stats);
    passes(characterStatsSchema, { ...stats, elementalMastery10: 0, critRate10: 0, critDamage10: 0, energyRecharge10: 0, bonuses: [] });
    for (const key of Object.keys(stats)) {
      const { [key as 'hp']: _dropped, ...rest } = stats;
      fails(characterStatsSchema, rest);
    }
    for (const key of ['elementalMastery10', 'critRate10', 'critDamage10', 'energyRecharge10']) {
      expect(failedAt(characterStatsSchema, { ...stats, [key]: -1 }), key).toEqual([key]);
      expect(failedAt(characterStatsSchema, { ...stats, [key]: BUILD_LIMITS.statTotal10 + 1 }), key).toEqual([key]);
      expect(failedAt(characterStatsSchema, { ...stats, [key]: null }), key).toEqual([key]);
    }
    fails(characterStatsSchema, { ...stats, extra: 0 });
  });

  it('上乗せ：治療と、元素・物理のダメージだけ。同じ種類を2つ持たず、0 を入れない', () => {
    passes(characterStatsSchema, { ...stats, bonuses: BONUS_STATS.map((stat) => ({ stat, value10: 1 })) });
    for (const stat of STAT_KEYS.filter((key) => !BONUS_STATS.includes(key))) {
      expect(failedAt(characterStatsSchema, { ...stats, bonuses: [{ stat, value10: 1 }] }), stat).toEqual(['bonuses']);
    }
    const pyro = { stat: 'pyroDamage', value10: 466 };
    expect(failedAt(characterStatsSchema, { ...stats, bonuses: [pyro, pyro] })).toEqual(['bonuses']);
    expect(failedAt(characterStatsSchema, { ...stats, bonuses: [{ stat: 'pyroDamage', value10: 0 }] })).toEqual(['bonuses.0.value10']);
    fails(characterStatsSchema, { ...stats, bonuses: [...BONUS_STATS, 'pyroDamage'].map((stat) => ({ stat, value10: 1 })) });
    for (const value of [{ ...stats, bonuses: null }, { ...stats, bonuses: [null] }, { ...stats, hp: null }, null, []]) {
      expect(() => characterStatsSchema.safeParse(value), JSON.stringify(value)).not.toThrow();
      fails(characterStatsSchema, value);
    }
  });

  it('キャラの状態は、能力値を持つか、null。聖遺物のほかの状態だけの形には、聖遺物を入れない', () => {
    passes(characterBuildSchema, { ...fullBuild, stats: null });
    expect(failedAt(characterBuildSchema, { ...fullBuild, stats: { ...stats, critRate10: -1 } })).toEqual(['stats.critRate10']);
    const { artifacts: _artifacts, ...state } = fullBuild;
    passes(characterStateSchema, state);
    fails(characterStateSchema, fullBuild);
    const { stats: _stats, ...withoutStats } = fullBuild;
    fails(characterBuildSchema, withoutStats);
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
