// 公開の一覧（取得元）の中身を、表の形に読む（DK-0101。UI-DEC-0069）。取ってくるのは、catalog-watch.ts。はじめの表を作る道具
// （tools/game-data/make-base.mjs）も、ここで読む。
//
// - 1つずつ、形を確かめる。読めないもの（名前が無い・知らない元素・番号でない鍵・知らない形の絵の名前など）は、落とさずに、番号を `unreadable` に並べる。
// - 金数の分け（限定・恒常）は、取得元に無い。ここでは、付けない。
import { type CatalogFacts, catalogFactsSchema, type CatalogKind, characterKeyOf, type Element, isBranched, type WeaponType } from '@eliterundb/domain';

/** 取得元の、4つのファイル。 */
export const SOURCE_FILES = ['avatars', 'weapons', 'relics', 'locs'] as const;
export type SourceFile = (typeof SOURCE_FILES)[number];
/** 4つのファイルの中身（JSON を読んだまま。形は、確かめていない）。 */
export type SourceData = Readonly<Record<SourceFile, unknown>>;

/** 読んだ結果。`unreadable`：読めなかったものの、種類と、取得元での番号（`character:10000005-502` の形。番号に使わない字は、`?`）。 */
export type SourceRead = { readonly facts: readonly CatalogFacts[]; readonly unreadable: readonly string[] };

type Fields = Readonly<Record<string, unknown>>;
const fieldsOf = (value: unknown): Fields | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Fields) : null);
/** 欄を1つ読む。無ければ、undefined（知らない中身は、あとの形の確かめが断る）。 */
const own = (fields: Fields | null, key: unknown): unknown => fields?.[String(key)];

const ELEMENT_WORDS: Readonly<Record<string, Element | null>> = { Fire: 'pyro', Water: 'hydro', Wind: 'anemo', Electric: 'electro', Grass: 'dendro', Ice: 'cryo', Rock: 'geo', None: null };
const WEAPON_WORDS: Readonly<Record<string, WeaponType>> = { WEAPON_SWORD_ONE_HAND: 'sword', WEAPON_CLAYMORE: 'claymore', WEAPON_POLE: 'polearm', WEAPON_BOW: 'bow', WEAPON_CATALYST: 'catalyst' };
const WEAPON_NUMBERS: Readonly<Record<string, WeaponType>> = { 1: 'sword', 2: 'claymore', 3: 'bow', 4: 'polearm', 5: 'catalyst' };
/** 武器とセットの番号（数字だけ。先頭に 0 を付けない）。残るデータの名前になるので、ほかの形は、読まない。 */
const NUMBER = /^[1-9]\d{3,7}$/;
const QUALITIES: Readonly<Record<string, number>> = { QUALITY_ORANGE: 5, QUALITY_ORANGE_SP: 5, QUALITY_PURPLE: 4 };

/** 取得元での、絵の場所（`/ui/<名前>.png`）から、名前だけを取り出す。 */
const iconOf = (path: unknown): string | null => (typeof path === 'string' ? (/^\/ui\/(\w+)\.png$/.exec(path)?.[1] ?? null) : null);

/** 4つのファイルの中身を、読む。上の作りが違えば（並びが無い・日本語か英語の名前の表が無い）、null。 */
export function readSource({ avatars, weapons, relics, locs }: SourceData): SourceRead | null {
  const [characters, arms, sets, items, ja, en] = [fieldsOf(avatars), fieldsOf(weapons), fieldsOf(own(fieldsOf(relics), 'Sets')), fieldsOf(own(fieldsOf(relics), 'Items')), fieldsOf(own(fieldsOf(locs), 'ja')), fieldsOf(own(fieldsOf(locs), 'en'))];
  if (characters === null || arms === null || sets === null || items === null || ja === null || en === null) return null;
  const facts = new Map<string, CatalogFacts>();
  const unreadable = new Set<string>();
  const add = (kind: CatalogKind, id: string, made: object | null): void => {
    const read = catalogFactsSchema.safeParse({ kind, ...made });
    if (made !== null && read.success) facts.set(`${kind}:${read.data.key}`, read.data);
    // 管理者の画面に、そのまま出るので、改行などを、残さない。
    else unreadable.add(`${kind}:${id.slice(0, 32).replace(/[^\w-]/g, '?')}`);
  };
  const nameOf = (number: unknown) => ({ ja: own(ja, number), en: own(en, number) });

  for (const [id, value] of Object.entries(characters)) add('character', id, characterOf(id, fieldsOf(value), nameOf));
  for (const [id, value] of Object.entries(arms)) {
    const row = fieldsOf(value);
    const facts = { key: id, name: nameOf(own(row, 'NameTextMapHash')), rarity: own(row, 'Rarity'), weaponType: own(WEAPON_NUMBERS, own(row, 'WeaponType')), icon: iconOf(own(row, 'Icon')) };
    add('weapon', id, NUMBER.test(id) ? facts : null);
  }
  const icons = setIcons(items);
  for (const [id, value] of Object.entries(sets)) add('artifactSet', id, NUMBER.test(id) ? { key: id, name: nameOf(own(fieldsOf(value), 'Name')), icon: icons.get(id) } : null);
  return { facts: [...facts.values()], unreadable: [...unreadable] };
}

/** キャラ1つ。番号の形が違う・知らない元素や武器の語・枝番の付くはずのないキャラの枝番は、読めない（null）。 */
function characterOf(id: string, row: Fields | null, nameOf: (number: unknown) => object): object | null {
  const [, avatar, depot] = /^([1-9]\d{7})(?:-([1-9]\d{0,7}))?$/.exec(id) ?? [];
  if (avatar === undefined || (depot !== undefined && !isBranched(Number(avatar)))) return null;
  const weapon = own(row, 'WeaponType');
  const element = own(ELEMENT_WORDS, own(row, 'Element'));
  // 武器の種類の欄は、元素の無い姿の旅人とドールにだけ、無い。
  if (weapon === undefined && element !== null) return null;
  const icon = iconOf(own(row, 'SideIconName'));
  return {
    key: characterKeyOf(Number(avatar), depot === undefined ? null : Number(depot)),
    name: nameOf(own(row, 'NameTextMapHash')),
    rarity: own(QUALITIES, own(row, 'QualityType')),
    element,
    weaponType: weapon === undefined ? null : own(WEAPON_WORDS, weapon),
    // 取得元にあるのは、横顔の絵の名前。正面の絵は、名前の `Side_` が無いもの。
    icon: icon === null || !icon.startsWith('UI_AvatarIcon_Side_') ? null : icon.replace('_Side_', '_'),
  };
}

/** セットごとの、絵の名前（花の絵。花が無いセットは、部位の順で、はじめにあるもの）。 */
function setIcons(items: Fields): ReadonlyMap<string, string> {
  const icons = new Map<string, { readonly slot: number; readonly icon: string }>();
  for (const value of Object.values(items)) {
    const row = fieldsOf(value);
    const [set, slot, icon] = [String(own(row, 'SetId')), own(row, 'EquipType'), iconOf(own(row, 'Icon'))];
    if (typeof slot !== 'number' || icon === null) continue;
    const before = icons.get(set);
    if (before === undefined || slot < before.slot) icons.set(set, { slot, icon });
  }
  return new Map([...icons].map(([set, { icon }]) => [set, icon]));
}
