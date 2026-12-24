// キャラを選ぶ所に並べる品（DK-0131）。同じ表なら、同じ品を使い回す（選ぶたびに、全部を描き直さない）。
import { type Catalog, type CharacterKey, type Element, isBranched, type WeaponKey, type WeaponType } from '@eliterundb/domain';
import type { PickGroup, PickItem } from '../ui/picker.tsx';
import { SAYS } from './labels.ts';
import { fullName, ownNames, personOf, shortName } from './names.ts';

/** 元素を選べる人（旅人とドール）か。 */
export const hasBranches = (key: CharacterKey) => isBranched(Number(personOf(key)));

export type Person = PickItem & { id: CharacterKey; element: Element | null };
export type People = {
  /** 1人に1つ。新しい人（番号の大きい人）から。 */
  persons: readonly CharacterKey[];
  item: (key: CharacterKey) => Person;
  /** その人の、その元素のときの名前（鍵）。元素を選べない人は、そのまま。表に無ければ null。 */
  as: (person: CharacterKey, element: Element) => CharacterKey | null;
  /** 持てる武器の種類。元素の決まっていない旅人は、元素の決まった旅人から。分からなければ null。 */
  arms: (key: CharacterKey) => WeaponType | null;
};

const people = new WeakMap<Catalog, People>();
export function peopleOf(catalog: Catalog): People {
  const before = people.get(catalog);
  if (before) return before;
  const items = new Map<CharacterKey, Person>();
  const branches = new Map<string, CharacterKey>();
  const types = new Map<CharacterKey, WeaponType>();
  for (const { key, element, weaponType } of catalog.characters) {
    branches.set(`${personOf(key)} ${element}`, key);
    if (weaponType) types.set(personOf(key), weaponType);
  }
  const made: People = {
    persons: [...new Set(catalog.characters.map((entry) => personOf(entry.key)))].sort((a, b) => Number(b) - Number(a)),
    item: (key) => {
      let item = items.get(key);
      if (!item) {
        const entry = catalog.character(key);
        const whole = hasBranches(key) ? fullName(catalog, key) : shortName(catalog, key);
        item = { id: key, name: whole, also: entry ? [entry.name.en, entry.name.ja, ...ownNames(key)] : [], element: entry?.element ?? null };
        items.set(key, item);
      }
      return item;
    },
    as: (person, element) => branches.get(`${person} ${element}`) ?? null,
    arms: (key) => types.get(personOf(key)) ?? null,
  };
  people.set(catalog, made);
  return made;
}

/** 1人に1つの並びに、1人を足す。元素の違う同じ人がいれば、入れ替える。 */
export const addPerson = (chosen: readonly CharacterKey[], added: CharacterKey) => {
  const at = chosen.findIndex((key) => personOf(key) === personOf(added));
  return at < 0 ? [...chosen, added] : chosen.map((key, i) => (i === at ? added : key));
};

export type Arm = PickItem & { id: WeaponKey; type: WeaponType; rarity: number };
const arms = new WeakMap<Catalog, readonly PickGroup<Arm>[]>();
/** 武器の全部。★ごとのまとまり。 */
export function armsOf(catalog: Catalog): readonly PickGroup<Arm>[] {
  let groups = arms.get(catalog);
  if (!groups) {
    const all = catalog.weapons.map(({ key, name, weaponType, rarity }): Arm => ({ id: key, name: name.en, also: [name.ja], type: weaponType, rarity }));
    groups = [
      { name: `${SAYS.star}5`, items: all.filter((arm) => arm.rarity === 5) },
      { name: `${SAYS.star}4`, items: all.filter((arm) => arm.rarity === 4) },
      { name: `${SAYS.star}3${SAYS.below}`, items: all.filter((arm) => arm.rarity <= 3).sort((a, b) => b.rarity - a.rarity) },
    ];
    arms.set(catalog, groups);
  }
  return groups;
}
