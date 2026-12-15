// キャラ・武器・聖遺物の、ある時点の状態と、編成（DK-0039・DK-0040）。
//
// - 分からない値は null（0 にしない）。
// - 聖遺物は、値で持つ（どの個体かを指す ID は持たない）。
// - 効果の値は、ゲームの画面に出る数の10倍の整数で持つ（46.6% は 466、311 は 3110）。足しても、端数が出ない。
// - 天賦のレベルは、育てた値（凸などで上がる分を含めない）。
import { z } from 'zod';
import {
  ARTIFACT_MAX_LEVEL,
  ARTIFACT_SLOTS,
  MAIN_STATS,
  SUB_STATS,
  artifactSetKeySchema,
  artifactSlotSchema,
  characterKeySchema,
  statKeySchema,
  weaponKeySchema,
} from './game.ts';

/** 上限。`statValue10` は、効果の値（10倍の整数）の上限。 */
export const BUILD_LIMITS = {
  characterLevel: 100,
  constellation: 6,
  talentLevel: 10,
  weaponLevel: 90,
  refinement: 5,
  statValue10: 999_999,
  teamMembers: 4,
} as const;

/** 効果の1つ。`value10` は、画面に出る数の10倍。 */
export const statValueSchema = z.strictObject({
  stat: statKeySchema,
  value10: z.int().min(1).max(BUILD_LIMITS.statValue10),
});
export type StatValue = z.infer<typeof statValueSchema>;

// 確かめの中で引く表。項目の確かめが断った値（知らない部位・幅の外のレア度）で引いても、投げない。
const maxLevelByRarity = new Map<number, number>(Object.entries(ARTIFACT_MAX_LEVEL).map(([rarity, max]) => [Number(rarity), max]));
const mainStatsBySlot = new Map<string, readonly string[]>(Object.entries(MAIN_STATS));

/**
 * 聖遺物の1つ。
 * - 強化のレベルは、そのレア度の上限まで。
 * - メインの効果は、その部位でなれる種類だけ。
 * - サブの効果は、4つまで。なれる種類だけで、同じ種類を2つ持たず、メインと同じ種類を持たない。
 */
export const artifactPieceSchema = z
  .strictObject({
    set: artifactSetKeySchema,
    slot: artifactSlotSchema,
    rarity: z.int().min(1).max(5),
    level: z.int().min(0).max(ARTIFACT_MAX_LEVEL[5]),
    main: statValueSchema,
    subs: z.array(statValueSchema).max(4),
  })
  // 全体の上限を越えたレベルは、上の項目の確かめが断る（同じ所を、2回断らない）。
  .refine((piece) => piece.level > ARTIFACT_MAX_LEVEL[5] || piece.level <= (maxLevelByRarity.get(piece.rarity) ?? ARTIFACT_MAX_LEVEL[5]), {
    path: ['level'],
  })
  .refine((piece) => mainStatsBySlot.get(piece.slot)?.includes(piece.main.stat) ?? true, { path: ['main', 'stat'] })
  .refine(
    (piece) => {
      const kinds = piece.subs.map((sub) => sub.stat);
      return (
        kinds.every((kind) => (SUB_STATS as readonly string[]).includes(kind)) &&
        new Set(kinds).size === kinds.length &&
        !kinds.includes(piece.main.stat)
      );
    },
    { path: ['subs'] },
  );
export type ArtifactPiece = z.infer<typeof artifactPieceSchema>;

/** 武器の状態。レベルと精錬ランクは、分からなければ null。 */
export const weaponBuildSchema = z.strictObject({
  weapon: weaponKeySchema,
  level: z.int().min(1).max(BUILD_LIMITS.weaponLevel).nullable(),
  refinement: z.int().min(1).max(BUILD_LIMITS.refinement).nullable(),
});
export type WeaponBuild = z.infer<typeof weaponBuildSchema>;

const talentLevelSchema = z.int().min(1).max(BUILD_LIMITS.talentLevel).nullable();

/** 天賦のレベル（通常攻撃・元素スキル・元素爆発）。育てた値。分からないものは null。 */
export const talentLevelsSchema = z.strictObject({
  normal: talentLevelSchema,
  skill: talentLevelSchema,
  burst: talentLevelSchema,
});
export type TalentLevels = z.infer<typeof talentLevelsSchema>;

/**
 * キャラ1人の、ある時点の状態。
 * - `level`・`constellation`（凸の数）・天賦：分からなければ null。
 * - `weapon`：持っている武器。分からなければ null。
 * - `artifacts`：着けている聖遺物（部位ごとに1つまで）。何も着けていなければ空。分からなければ null。
 */
export const characterBuildSchema = z
  .strictObject({
    character: characterKeySchema,
    level: z.int().min(1).max(BUILD_LIMITS.characterLevel).nullable(),
    constellation: z.int().min(0).max(BUILD_LIMITS.constellation).nullable(),
    talents: talentLevelsSchema,
    weapon: weaponBuildSchema.nullable(),
    artifacts: z.array(artifactPieceSchema).max(ARTIFACT_SLOTS.length).nullable(),
  })
  .refine(
    (build) => build.artifacts === null || new Set(build.artifacts.map((piece) => piece.slot)).size === build.artifacts.length,
    { path: ['artifacts'] },
  );
export type CharacterBuild = z.infer<typeof characterBuildSchema>;

/**
 * 編成：その場で戦うキャラの並び（1人から4人）。同じキャラが2人いてもよい（2人以上で遊ぶと、起きる）。
 */
export const teamSchema = z.array(characterBuildSchema).min(1).max(BUILD_LIMITS.teamMembers);
export type Team = z.infer<typeof teamSchema>;
