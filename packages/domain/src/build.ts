// キャラ・武器・聖遺物の、ある時点の状態と、編成（DK-0039・DK-0040）。
//
// - 分からない値は null（0 にしない）。
// - 聖遺物は、値で持つ（どの個体かを指す ID は持たない）。1つずつ分かっているときと、セットごとの数だけ分かっているときの、
//   2つの持ち方がある。
// - 効果の値は、ゲームの画面に出る数の10倍の整数で持つ（46.6% は 466、311 は 3110）。足しても、端数が出ない。
// - 天賦のレベルは、キャラの画面に出る値（凸などで上がった分を含む）。
// - 能力値は、ゲームから取り込んだ値だけを持つ（ここでは、計算しない）。
import { z } from 'zod';
import {
  ARTIFACT_MAX_LEVEL,
  ARTIFACT_SLOTS,
  BONUS_STATS,
  MAIN_STATS,
  SUB_STATS,
  artifactSetKeySchema,
  artifactSlotSchema,
  characterKeySchema,
  statKeySchema,
  weaponKeySchema,
} from './game.ts';

/** 上限。`statValue10` は、効果の値（10倍の整数）の上限。`statTotal10` は、キャラの能力値（10倍の整数）の上限。 */
export const BUILD_LIMITS = {
  characterLevel: 100,
  constellation: 6,
  talentLevel: 15,
  weaponLevel: 90,
  refinement: 5,
  statValue10: 999_999,
  statTotal10: 9_999_999,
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

/** 天賦のレベル（通常攻撃・元素スキル・元素爆発）。キャラの画面に出る値。分からないものは null。 */
export const talentLevelsSchema = z.strictObject({
  normal: talentLevelSchema,
  skill: talentLevelSchema,
  burst: talentLevelSchema,
});
export type TalentLevels = z.infer<typeof talentLevelsSchema>;

/** あるセットの聖遺物を、いくつ着けているか。 */
export const artifactSetCountSchema = z.strictObject({
  set: artifactSetKeySchema,
  count: z.int().min(1).max(ARTIFACT_SLOTS.length),
});
export type ArtifactSetCount = z.infer<typeof artifactSetCountSchema>;

/**
 * 着けている聖遺物。
 * - `pieces`：1つずつ分かっている（部位ごとに1つまで）。並びに無い部位は、着けていない。何も着けていなければ、空。
 * - `sets`：セットごとの数だけ分かっている（分かっている分だけ。同じセットを2回書かず、合わせて5つまで）。
 */
export const artifactLoadoutSchema = z.discriminatedUnion('kind', [
  z
    .strictObject({ kind: z.literal('pieces'), pieces: z.array(artifactPieceSchema).max(ARTIFACT_SLOTS.length) })
    .refine((loadout) => new Set(loadout.pieces.map((piece) => piece.slot)).size === loadout.pieces.length, {
      path: ['pieces'],
    }),
  z
    .strictObject({ kind: z.literal('sets'), sets: z.array(artifactSetCountSchema).min(1).max(ARTIFACT_SLOTS.length) })
    .refine(
      (loadout) => {
        const counts = loadout.sets.map((entry) => entry.count);
        // 幅の外の数は、上の項目の確かめが断る（同じ値を、2回断らない）。
        const inRange = counts.every((count) => count >= 1 && count <= ARTIFACT_SLOTS.length);
        const total = counts.reduce((sum, count) => sum + count, 0);
        return new Set(loadout.sets.map((entry) => entry.set)).size === loadout.sets.length && (!inRange || total <= ARTIFACT_SLOTS.length);
      },
      { path: ['sets'] },
    ),
]);
export type ArtifactLoadout = z.infer<typeof artifactLoadoutSchema>;

/** セットごとの数。1つずつ分かっているときは、数えて出す（出てきた順）。返すのは、新しい並び（入れた値を、そのまま返さない）。 */
export function artifactSetCounts(loadout: ArtifactLoadout): ArtifactSetCount[] {
  if (loadout.kind === 'sets') return loadout.sets.map((entry) => ({ ...entry }));
  const counts = new Map<ArtifactSetCount['set'], number>();
  for (const piece of loadout.pieces) counts.set(piece.set, (counts.get(piece.set) ?? 0) + 1);
  return Array.from(counts, ([set, count]) => ({ set, count }));
}

const statTotalSchema = z.int().min(0).max(BUILD_LIMITS.statTotal10);
const isStatTotal = (value: number) => Number.isInteger(value) && value >= 0 && value <= BUILD_LIMITS.statTotal10;

/** 基礎の値と、武器・聖遺物などを合わせた値。合わせた値は、基礎の値より小さくない。 */
export const baseAndTotalSchema = z
  .strictObject({ base10: statTotalSchema, total10: statTotalSchema })
  // 幅の外の値は、上の項目の確かめが断る（同じ所を2回断らず、正しい方の値を断らない）。
  .refine((value) => !isStatTotal(value.base10) || !isStatTotal(value.total10) || value.total10 >= value.base10, { path: ['total10'] });
export type BaseAndTotal = z.infer<typeof baseAndTotalSchema>;

/**
 * キャラの能力値。ゲームから取り込んだ値で、武器と聖遺物を着けた、そのときの値。どの値も、画面に出る数の10倍。
 * - `bonuses`：治療と、元素・物理のダメージの上乗せ。0 のものは、入れない。同じ種類を2つ持たない。
 */
export const characterStatsSchema = z
  .strictObject({
    hp: baseAndTotalSchema,
    atk: baseAndTotalSchema,
    def: baseAndTotalSchema,
    elementalMastery10: statTotalSchema,
    critRate10: statTotalSchema,
    critDamage10: statTotalSchema,
    energyRecharge10: statTotalSchema,
    bonuses: z.array(statValueSchema).max(BONUS_STATS.length),
  })
  .refine(
    (stats) => {
      const kinds = stats.bonuses.map((bonus) => bonus.stat);
      return kinds.every((kind) => BONUS_STATS.includes(kind)) && new Set(kinds).size === kinds.length;
    },
    { path: ['bonuses'] },
  );
export type CharacterStats = z.infer<typeof characterStatsSchema>;

/**
 * キャラ1人の、聖遺物のほかの状態。
 * - `level`・`constellation`（凸の数）・天賦：分からなければ null。
 * - `weapon`：持っている武器。分からなければ null。
 * - `stats`：能力値。取り込んでいなければ null。手で値を変えたら、null にする（取り込んだ時の値では、なくなるため）。
 */
export const characterStateSchema = z.strictObject({
  character: characterKeySchema,
  level: z.int().min(1).max(BUILD_LIMITS.characterLevel).nullable(),
  constellation: z.int().min(0).max(BUILD_LIMITS.constellation).nullable(),
  talents: talentLevelsSchema,
  weapon: weaponBuildSchema.nullable(),
  stats: characterStatsSchema.nullable(),
});
export type CharacterState = z.infer<typeof characterStateSchema>;

/**
 * キャラ1人の、ある時点の状態。聖遺物のほかの状態に、着けている聖遺物を足したもの。
 * - `artifacts`：着けている聖遺物。分からなければ null。
 */
export const characterBuildSchema = characterStateSchema.extend({
  artifacts: artifactLoadoutSchema.nullable(),
});
export type CharacterBuild = z.infer<typeof characterBuildSchema>;

/**
 * 編成：その場で戦うキャラの並び（1人から4人）。同じキャラが2人いてもよい（2人以上で遊ぶと、起きる）。
 */
export const teamSchema = z.array(characterBuildSchema).min(1).max(BUILD_LIMITS.teamMembers);
export type Team = z.infer<typeof teamSchema>;
