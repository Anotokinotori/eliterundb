// ゲームの物の部品が、自分で持つ文と、区分の呼び名（DK-0128）。画面ごとの文は、画面が渡す。
import type { ArtifactSlot, CostDivision, Element, PickupRule, RecordCondition, RecordMode, WeaponType } from '@eliterundb/domain';

/** 元素。1字で通じるので、絞る札と、顔の印は、この字のまま出す。 */
export const ELEMENT_NAMES: Readonly<Record<Element, string>> = { pyro: '炎', hydro: '水', anemo: '風', electro: '雷', dendro: '草', cryo: '氷', geo: '岩' };
export const WEAPON_TYPE_NAMES: Readonly<Record<WeaponType, string>> = { sword: '片手剣', claymore: '両手剣', polearm: '長柄武器', bow: '弓', catalyst: '法器' };
/** 部位。1字のほうは、絵の無いときに、面に載せる。 */
export const SLOT_NAMES: Readonly<Record<ArtifactSlot, readonly [mark: string, name: string]>> = {
  flower: ['花', '生の花'],
  plume: ['羽', '死の羽'],
  sands: ['砂', '時の砂'],
  goblet: ['杯', '空の杯'],
  circlet: ['冠', '理の冠'],
};
export const DIVISION_NAMES: Readonly<Record<CostDivision, string>> = { unlimited: 'Unlimited', high: 'High', middle: 'Middle', low: 'Low' };
/** 記録の区分の、呼び名の元（1つの文にするのは、category-name.ts）。 */
export const PICKUP_NAMES: Readonly<Record<PickupRule, string>> = { npui: 'NPuI', pua: 'PuA', pui: 'PuI' };
export const MODE_NAMES: Readonly<Record<RecordMode, string>> = { solo: 'Solo', coop: 'Co-op' };
export const CONDITION_NAMES: Readonly<Record<RecordCondition, string>> = { enkanomiya: '淵下宮', leyline: '地脈あり', wl8: 'WL8', food: '飯あり', anything: 'なんでもあり' };

export const ELEMENTS = Object.keys(ELEMENT_NAMES) as Element[];
export const WEAPON_TYPES = Object.keys(WEAPON_TYPE_NAMES) as WeaponType[];

export const SAYS = {
  /** 表に無いもの。番号は出さない。 */
  noSuchPerson: '不明なキャラ',
  noSuchWeapon: '不明な武器',
  noSuchSet: '不明なセット',
  /** 編成の、だれだったか分からない人。人数を、うしろに付ける。 */
  someone: '分からない人',
  noTeam: '編成の記録なし',
  team: '編成',
  people: '人',
  /** 同じキャラの、2人めから。 */
  nth: '人め',
  constellation: '凸',
  level: 'Lv.',
  levelSaid: 'レベル',
  refinement: '精錬',
  unknown: '不明',
  element: '元素',
  weapon: '武器',
  character: 'キャラ',
  owned: '持っているキャラから',
  byElement: '元素で絞る',
  byType: '種類で絞る',
  chooseWeapon: '武器を選ぶ',
  /** Co-op で、別の人が、同じキャラを使っているとき。 */
  again: '同じキャラをもう1人',
  fillOwned: '持っている状態を入れる',
  takeOut: 'を外す',
  star: '★',
  below: '以下',
} as const;

/** 精錬の、短い書き方（R1）。 */
export const refinementMark = (refinement: number | string) => `R${refinement}`;
