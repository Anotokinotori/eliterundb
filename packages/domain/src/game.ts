// ゲームの中のもの（キャラ・武器・聖遺物）の指し方（DK-0039）と、ゲームのアカウントの指し方（DK-0043）。
//
// キャラ・武器・聖遺物のセットの名前は、ゲームのデータの表が付ける。ここでは、名前の中身を読まない。
// 聖遺物の部位と、効果の種類は、数が少ないので、ここで数え上げる。
import { z } from 'zod';

/** ゲームのデータの表が付けた名前（キャラ・武器・聖遺物のセット）。 */
const gameDataNameSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** キャラの名前。 */
export const characterKeySchema = gameDataNameSchema.brand<'CharacterKey'>();
export type CharacterKey = z.infer<typeof characterKeySchema>;

/** 武器の名前。 */
export const weaponKeySchema = gameDataNameSchema.brand<'WeaponKey'>();
export type WeaponKey = z.infer<typeof weaponKeySchema>;

/** 聖遺物のセットの名前。 */
export const artifactSetKeySchema = gameDataNameSchema.brand<'ArtifactSetKey'>();
export type ArtifactSetKey = z.infer<typeof artifactSetKeySchema>;

/** ゲームのアカウントの番号（UID）。数字だけで、先頭に 0 を付けない。 */
export const gameUidSchema = z
  .string()
  .regex(/^[1-9][0-9]{5,11}$/)
  .brand<'GameUid'>();
export type GameUid = z.infer<typeof gameUidSchema>;

/** ゲームのサーバー。 */
export const GAME_SERVERS = ['america', 'europe', 'asia', 'tw-hk-mo', 'china'] as const;
export const gameServerSchema = z.enum(GAME_SERVERS);
export type GameServer = z.infer<typeof gameServerSchema>;

/** 聖遺物の部位（花・羽・時計・杯・冠）。 */
export const ARTIFACT_SLOTS = ['flower', 'plume', 'sands', 'goblet', 'circlet'] as const;
export const artifactSlotSchema = z.enum(ARTIFACT_SLOTS);
export type ArtifactSlot = z.infer<typeof artifactSlotSchema>;

/** 聖遺物の効果の種類。`…Percent` と、ダメージ・会心・チャージ・治療は、割合（%）の値。ほかは、実数の値。 */
export const STAT_KEYS = [
  'hp',
  'hpPercent',
  'atk',
  'atkPercent',
  'def',
  'defPercent',
  'elementalMastery',
  'energyRecharge',
  'critRate',
  'critDamage',
  'healingBonus',
  'pyroDamage',
  'hydroDamage',
  'electroDamage',
  'cryoDamage',
  'anemoDamage',
  'geoDamage',
  'dendroDamage',
  'physicalDamage',
] as const;
export const statKeySchema = z.enum(STAT_KEYS);
export type StatKey = z.infer<typeof statKeySchema>;

/** 実数の値の効果。画面には、整数で出る。ほかの効果（割合）は、小数1桁で出る。 */
export const FLAT_STATS: readonly StatKey[] = ['hp', 'atk', 'def', 'elementalMastery'];

/** その効果の値の、画面の1目盛り（`value10` で数えて）。実数は 10（画面の 1）、割合は 1（画面の 0.1）。 */
export function displayStep10(stat: StatKey): number {
  return FLAT_STATS.includes(stat) ? 10 : 1;
}

const PERCENT_ON_BODY = ['hpPercent', 'atkPercent', 'defPercent', 'elementalMastery'] as const;

/** 部位ごとの、メインの効果になれる種類。 */
export const MAIN_STATS: Readonly<Record<ArtifactSlot, readonly StatKey[]>> = {
  flower: ['hp'],
  plume: ['atk'],
  sands: [...PERCENT_ON_BODY, 'energyRecharge'],
  goblet: [
    ...PERCENT_ON_BODY,
    'pyroDamage',
    'hydroDamage',
    'electroDamage',
    'cryoDamage',
    'anemoDamage',
    'geoDamage',
    'dendroDamage',
    'physicalDamage',
  ],
  circlet: [...PERCENT_ON_BODY, 'critRate', 'critDamage', 'healingBonus'],
};

/** サブの効果になれる種類。 */
export const SUB_STATS: readonly StatKey[] = [
  'hp',
  'hpPercent',
  'atk',
  'atkPercent',
  'def',
  'defPercent',
  'elementalMastery',
  'energyRecharge',
  'critRate',
  'critDamage',
];

/** キャラの能力値のうち、割合で出る上乗せ（治療と、元素・物理のダメージ）。 */
export const BONUS_STATS: readonly StatKey[] = [
  'healingBonus',
  'pyroDamage',
  'hydroDamage',
  'electroDamage',
  'cryoDamage',
  'anemoDamage',
  'geoDamage',
  'dendroDamage',
  'physicalDamage',
];

/** レア度（★の数）ごとの、強化の上限。 */
export const ARTIFACT_MAX_LEVEL: Readonly<Record<1 | 2 | 3 | 4 | 5, number>> = { 1: 4, 2: 4, 3: 12, 4: 16, 5: 20 };
