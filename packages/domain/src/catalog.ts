// ゲームの中のもの（キャラ・武器・聖遺物のセット）の表（DK-0099。UI-DEC-0069・OPS-DEC-0028）。
//
// - 名前（鍵）は、ゲームの番号を、そのまま文字にしたもの（キャラ `10000089`・武器 `11512`・セット `15001`）。記録・編成・持ち物に、
//   ずっと残るので、あとから変えない。表が無くても、番号から作れる（`characterKeyOf`）：表に載る前のものでも、残したものを失わない。
// - 表は、重ねて作る（`catalogOf`）：はじめの表（catalogBase.ts）の上に、管理者が承認したもの（サーバーが答える）を置く。同じ名前は、
//   上に置いたものが勝つ。
// - 表に無い名前は、null。名前が分からないものとして出し、金数は「少なくとも」になる（cost.ts の `exact`）。
// - 絵は、ファイルの名前だけを持つ。場所と、絵そのものは、ここに無い。
import { z } from 'zod';
import { COST_CLASSES, type CostCatalog } from './cost.ts';
import { artifactSetKeySchema, characterKeySchema, weaponKeySchema, type ArtifactSetKey, type CharacterKey, type WeaponKey } from './game.ts';
import { labelSchema } from './text.ts';

/** 元素。 */
export const ELEMENTS = ['pyro', 'hydro', 'anemo', 'electro', 'dendro', 'cryo', 'geo'] as const;
export const elementSchema = z.enum(ELEMENTS);
export type Element = z.infer<typeof elementSchema>;

/** 武器の種類（片手剣・両手剣・長柄武器・弓・法器）。 */
export const WEAPON_TYPES = ['sword', 'claymore', 'polearm', 'bow', 'catalyst'] as const;
export const weaponTypeSchema = z.enum(WEAPON_TYPES);
export type WeaponType = z.infer<typeof weaponTypeSchema>;

/** 表に載るものの種類。 */
export const CATALOG_KINDS = ['character', 'weapon', 'artifactSet'] as const;
export const catalogKindSchema = z.enum(CATALOG_KINDS);
export type CatalogKind = z.infer<typeof catalogKindSchema>;

export const CATALOG_LIMITS = { nameLength: 80 } as const;

const label = labelSchema(CATALOG_LIMITS.nameLength);
/** ゲームの中での名前。 */
const gameNameSchema = z.object({ ja: label, en: label });
export type GameName = z.infer<typeof gameNameSchema>;

/** 絵のファイルの名前（場所と、拡張子を除く）。 */
const iconSchema = z.string().regex(/^UI_[A-Za-z0-9_]{1,80}$/);
const costSchema = z.enum(COST_CLASSES);

// 知らない項目は、落とす（断らない）：前の版の画面が、新しい版のサーバーから、項目の増えた行を受け取っても、名前を出せるように。
const characterShape = z.object({
  kind: z.literal('character'),
  key: characterKeySchema,
  name: gameNameSchema,
  rarity: z.literal([4, 5]),
  element: elementSchema.nullable(),
  weaponType: weaponTypeSchema.nullable(),
  icon: iconSchema,
});
const weaponShape = z.object({
  kind: z.literal('weapon'),
  key: weaponKeySchema,
  name: gameNameSchema,
  rarity: z.literal([1, 2, 3, 4, 5]),
  weaponType: weaponTypeSchema,
  icon: iconSchema,
});
const artifactSetShape = z.object({
  kind: z.literal('artifactSet'),
  key: artifactSetKeySchema,
  name: gameNameSchema,
  icon: iconSchema,
});

/**
 * 取得元から分かる分（金数の分けは、取得元に無い）。
 * - `element`・`weaponType`：キャラで、決まっていないもの（元素を選ぶ前の旅人など）は、null。
 */
export const catalogFactsSchema = z.discriminatedUnion('kind', [characterShape, weaponShape, artifactSetShape]);
export type CatalogFacts = z.infer<typeof catalogFactsSchema>;

/** 金数に数えるのは、★5 だけ（★4 以下は、いつも `other`）。 */
const costFits = ({ rarity, cost }: { readonly rarity: number; readonly cost: string }): boolean => rarity === 5 || cost === 'other';

const characterEntrySchema = characterShape.extend({ cost: costSchema }).refine(costFits, { path: ['cost'] });
export type CharacterEntry = z.infer<typeof characterEntrySchema>;
const weaponEntrySchema = weaponShape.extend({ cost: costSchema }).refine(costFits, { path: ['cost'] });
export type WeaponEntry = z.infer<typeof weaponEntrySchema>;
export type ArtifactSetEntry = z.infer<typeof artifactSetShape>;

/** 表の1行。キャラと武器には、金数の分けが付く。 */
export const catalogEntrySchema = z.discriminatedUnion('kind', [characterEntrySchema, weaponEntrySchema, artifactSetShape]);
export type CatalogEntry = z.infer<typeof catalogEntrySchema>;

/** 表の中での、名前の引き方（種類が違えば、同じ番号でも、別のもの）。 */
export const catalogId = ({ kind, key }: { readonly kind: CatalogKind; readonly key: string }): string => `${kind}:${key}`;

/** ゲームの中のものの表。並びは、名前（番号）の順。 */
export interface Catalog {
  readonly characters: readonly CharacterEntry[];
  readonly weapons: readonly WeaponEntry[];
  readonly artifactSets: readonly ArtifactSetEntry[];
  /** 表から引く。無ければ、null。 */
  readonly character: (key: CharacterKey) => CharacterEntry | null;
  readonly weapon: (key: WeaponKey) => WeaponEntry | null;
  readonly artifactSet: (key: ArtifactSetKey) => ArtifactSetEntry | null;
  /** 金数の数え方に渡す表（cost.ts）。 */
  readonly costs: CostCatalog;
}

/** 表を作る。`layers` は、下から順。同じ名前は、あとの層が勝つ。 */
export function catalogOf(...layers: readonly (readonly CatalogEntry[])[]): Catalog {
  const characters = new Map<CharacterKey, CharacterEntry>();
  const weapons = new Map<WeaponKey, WeaponEntry>();
  const artifactSets = new Map<ArtifactSetKey, ArtifactSetEntry>();
  for (const entry of layers.flat()) {
    if (entry.kind === 'character') characters.set(entry.key, entry);
    else if (entry.kind === 'weapon') weapons.set(entry.key, entry);
    else artifactSets.set(entry.key, entry);
  }
  const sorted = <T extends { readonly key: string }>(entries: ReadonlyMap<string, T>): readonly T[] => [...entries.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
  return {
    characters: sorted(characters),
    weapons: sorted(weapons),
    artifactSets: sorted(artifactSets),
    character: (key) => characters.get(key) ?? null,
    weapon: (key) => weapons.get(key) ?? null,
    artifactSet: (key) => artifactSets.get(key) ?? null,
    costs: { character: (key) => characters.get(key)?.cost ?? null, weapon: (key) => weapons.get(key)?.cost ?? null },
  };
}

/**
 * 元素を選べるキャラ（旅人の2人と、ドールの2人）の番号と、その、元素の無い姿の枝番。枝番は、ゲームの、天賦の組の番号。
 * 元素ごとに、天賦も、凸も、別なので、別の名前にする（同じものとして出すのは、あとからできる。分けるのは、あとからできない）。
 */
const BRANCHED: Readonly<Record<string, string>> = { '10000005': '501', '10000007': '701', '10000117': '11701', '10000118': '11801' };

/** 番号に、枝番を付けて分けるキャラか（旅人と、ドール）。 */
export const isBranched = (avatarId: number): boolean => Object.hasOwn(BRANCHED, String(avatarId));

/**
 * ゲームの番号から、キャラの名前（鍵）を作る。表は、見ない（表に載る前のキャラでも、作れる）。
 * - `avatarId`：キャラの番号。
 * - `skillDepotId`：天賦の組の番号。使うのは、旅人とドールだけ（ほかのキャラの分は、見ない）。
 *   分からなければ null（元素の無い姿と、同じ名前になる）。
 */
export function characterKeyOf(avatarId: number, skillDepotId: number | null): CharacterKey {
  const [id, branch] = [String(avatarId), String(skillDepotId)];
  return characterKeySchema.parse(isBranched(avatarId) && skillDepotId !== null && branch !== BRANCHED[id] ? `${id}-${branch}` : id);
}
