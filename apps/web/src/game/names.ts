// ゲームの物の、出す名前（DK-0125。UI-DEC-0072）。キャラと武器は英語、聖遺物のセットは日本語。
import type { ArtifactSetKey, ArtifactSlot, Catalog, CharacterEntry, CharacterKey, WeaponKey } from '@eliterundb/domain';
import { ELEMENT_NAMES, SAYS, SLOT_NAMES } from './labels.ts';

/** 旅人とドールの、元素ごとの名前から、枝番を外す（DK-0099）。1人に、1つの名前。 */
export const personOf = (key: CharacterKey) => key.split('-', 1)[0] as CharacterKey;

/** これより長い2語の名前は、狭い所では、1語にする。 */
const SHORT = 11;
/** さいごの語が、呼び名でない人。 */
const CALLED: Readonly<Record<string, string>> = { '10000052': 'Raiden' };
/** 表では、2人とも同じ名前の人の、ひとりずつの名前。探すときと、絵が無いとき、読み上げで分ける。 */
const OWN_NAMES: Readonly<Record<string, readonly [en: string, ja: string]>> = { '10000005': ['Aether', '空'], '10000007': ['Lumine', '蛍'] };
export const ownNames = (key: CharacterKey): readonly string[] => OWN_NAMES[personOf(key)] ?? [];

const shorten = ({ key, name: { en } }: CharacterEntry) => {
  const called = CALLED[personOf(key)];
  if (called) return called;
  return en.length > SHORT ? (en.split(' ').at(-1) ?? en) : en;
};

const made = new WeakMap<Catalog, ReadonlyMap<CharacterKey, string>>();
/** 表の全部の、短い名前。縮めて、ほかの人と同じになる人は、縮めない（表に、あとから人が足されても、取り違えない）。 */
function shortNames(catalog: Catalog) {
  let names = made.get(catalog);
  if (!names) {
    const taken = new Map<string, Set<CharacterKey>>();
    for (const entry of catalog.characters) {
      for (const name of new Set([shorten(entry), entry.name.en])) taken.set(name, (taken.get(name) ?? new Set()).add(personOf(entry.key)));
    }
    names = new Map(catalog.characters.map((entry) => [entry.key, taken.get(shorten(entry))?.size === 1 ? shorten(entry) : entry.name.en]));
    made.set(catalog, names);
  }
  return names;
}

/** 札・格子に出す、短い名前。 */
export const shortName = (catalog: Catalog, key: CharacterKey) => shortNames(catalog).get(key) ?? SAYS.noSuchPerson;

/** 読み上げと、広い所の名前。表では同じ名前の人と、元素を選べる人には、ひとりに決まるように、添える（「Traveler（Lumine・水）」）。 */
export function fullName(catalog: Catalog, key: CharacterKey) {
  const entry = catalog.character(key);
  if (!entry) return SAYS.noSuchPerson;
  const element = key === personOf(key) ? null : entry.element;
  const more = [ownNames(key)[0], element && ELEMENT_NAMES[element]].filter(Boolean);
  return entry.name.en + (more.length ? `（${more.join('・')}）` : '');
}
export const weaponName = (catalog: Catalog, key: WeaponKey) => catalog.weapon(key)?.name.en ?? SAYS.noSuchWeapon;
export const setName = (catalog: Catalog, key: ArtifactSetKey) => catalog.artifactSet(key)?.name.ja ?? SAYS.noSuchSet;

/** 絵の代わりに、面に載せる字。狭い枠・中くらい・広い枠の3つ（どれを出すかは、枠の幅で決まる）。 */
export type Letters = readonly [narrow: string, middle: string, wide: string];
const UNKNOWN: Letters = ['？', '？', '？'];
/** 中くらいの枠に、そのまま入る字の数。 */
const FITS = 7;
const lettersOf = (name: string): Letters => [name.slice(0, 3), name.length > FITS ? name.slice(0, 5) : name, name];

export function personLetters(catalog: Catalog, key: CharacterKey): Letters {
  return catalog.character(key) ? lettersOf(ownNames(key)[0] ?? shortName(catalog, key)) : UNKNOWN;
}
/** 武器は、語の頭の字（Staff of Homa なら SOH）。1語なら、その名前から。 */
export function weaponLetters(catalog: Catalog, key: WeaponKey): Letters {
  const words = catalog.weapon(key)?.name.en.match(/[\p{L}\p{N}][\p{L}\p{N}'’]*/gu);
  if (!words) return UNKNOWN;
  const heads = words.map((word) => word.slice(0, 1)).join('');
  return words.length > 1 ? [heads.slice(0, 3), heads.slice(0, FITS), heads] : lettersOf(words.join(''));
}
/** 聖遺物は、部位の1字。部位を決めずに、セットの代表の絵を出す所では、セットの名前の頭。 */
export function artifactLetters(catalog: Catalog, key: ArtifactSetKey, slot?: ArtifactSlot): Letters {
  const mark = slot ? SLOT_NAMES[slot][0] : catalog.artifactSet(key)?.name.ja.slice(0, 2);
  return mark ? [mark, mark, mark] : UNKNOWN;
}
