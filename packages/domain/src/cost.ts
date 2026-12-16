// 編成の金数と、コストの部門（DK-0044。RANK-DEC-0008・0009・0010・0011・0013）。
//
// - 金数は、実走・記録に残した編成から数える。Solo は、残した編成（1人から4人）。Co-op は、いつも4人で、数え方は同じ。
//   編成に残していないキャラは、走りの中で使っていても、数に入らない（RANK-DEC-0013）。
// - キャラと武器が、限定の★5 か、恒常の★5 か、そのほかかは、ゲームのデータの表から引く（表は、引数で受ける）。
// - 分からない所（編成が無い・Co-op で4人に足りない・表に無い・凸や精錬を残していない）を、0 と数えない。
//   分かった分は「少なくとも」として返す。
import type { Team } from './build.ts';
import type { RecordCategory, RecordMode } from './category.ts';
import type { CharacterKey, WeaponKey } from './game.ts';

/** 金数の数え方での分け。`limited5`：限定の★5。`standard5`：恒常の★5。`other`：そのほか（★4 以下）。 */
export const COST_CLASSES = ['limited5', 'standard5', 'other'] as const;
export type CostClass = (typeof COST_CLASSES)[number];

/** ゲームのデータの表から、分けを引く。表に無ければ null。 */
export interface CostCatalog {
  readonly character: (key: CharacterKey) => CostClass | null;
  readonly weapon: (key: WeaponKey) => CostClass | null;
}

/**
 * 編成の金数。
 * - `character`・`weapon`：キャラの金数と、武器の金数（別々に数える）。
 * - `exact`：全部分かって数えたか。偽なら、どちらの金数も、分かった分だけ（少なくとも、この数）。
 * - `limitedC6`：限定の★5 で、6凸のキャラの数（分かった分）。
 * - `lowConstellation`：低凸の、凸と精錬の条件（限定の★5 のキャラは、どれも2凸まで・合わせて4凸まで。限定の★5 の武器は、
 *   精錬2まで）を満たすか。全部は分かっていなければ null。ただし、分かった分だけで、もう外れていれば、偽。
 *   見ているのは、凸と精錬だけ。「低凸」の札を付けるかは `hasLowConstellationTag`、区分に合うかは `teamFitsCategory`。
 */
export interface TeamCost {
  readonly character: number;
  readonly weapon: number;
  readonly exact: boolean;
  readonly limitedC6: number;
  readonly lowConstellation: boolean | null;
}

export const LOW_CONSTELLATION = { each: 2, total: 4, refinement: 2 } as const;

/** Co-op の編成の人数。足りない編成は、全部は分かっていない編成として数える。 */
export const COOP_TEAM_SIZE = 4;

/**
 * 編成の金数を数える。
 * - `team`：その走りの編成。残していなければ null（何も分からない編成として数える）。
 * - `mode`：遊び方。Co-op で、編成が4人に足りなければ、残りの人は、分からない。
 *   遊び方が分からなければ null（Co-op かもしれないので、4人に足りなければ、全部は分かっていない）。
 */
export function teamCost(team: Team | null, mode: RecordMode | null, catalog: CostCatalog): TeamCost {
  let character = 0;
  let weapon = 0;
  let exact = team !== null && (mode === 'solo' || team.length === COOP_TEAM_SIZE);
  let limitedC6 = 0;
  let constellations = 0;
  let outOfLow = false;
  for (const member of team ?? []) {
    const memberClass = catalog.character(member.character);
    if (memberClass === null) {
      exact = false;
    } else if (memberClass === 'standard5') {
      character += 1;
    } else if (memberClass === 'limited5') {
      // 凸が分からなくても、無凸の分（1）は、必ず数えられる。
      character += 1 + (member.constellation ?? 0);
      if (member.constellation === null) exact = false;
      else {
        constellations += member.constellation;
        if (member.constellation === 6) limitedC6 += 1;
        if (member.constellation > LOW_CONSTELLATION.each) outOfLow = true;
      }
    }

    if (member.weapon === null) {
      exact = false;
      continue;
    }
    const weaponClass = catalog.weapon(member.weapon.weapon);
    if (weaponClass === null) {
      exact = false;
    } else if (weaponClass === 'standard5') {
      weapon += 1;
    } else if (weaponClass === 'limited5') {
      // 精錬が分からなくても、精錬1 の分は、必ず数えられる。
      weapon += member.weapon.refinement ?? 1;
      if (member.weapon.refinement === null) exact = false;
      else if (member.weapon.refinement > LOW_CONSTELLATION.refinement) outOfLow = true;
    }
  }
  if (constellations > LOW_CONSTELLATION.total) outOfLow = true;
  return { character, weapon, exact, limitedC6, lowConstellation: outOfLow ? false : exact ? true : null };
}

/** コストの部門（軽い順）。 */
export const COST_DIVISIONS = ['low', 'middle', 'high', 'unlimited'] as const;
export type CostDivision = (typeof COST_DIVISIONS)[number];

/** 部門の上限。`limitedC6`：限定の★5 の6凸を、使えるか。`unlimited` には、上限が無い。 */
export const COST_CAPS = {
  low: { character: 4, weapon: 1, limitedC6: false },
  middle: { character: 8, weapon: 4, limitedC6: false },
  high: { character: 13, weapon: 8, limitedC6: true },
} as const;

/**
 * その編成が並ぶ部門（軽い順）。軽い編成は、上の部門にも並ぶ。
 * 全部は分かっていない編成は、上限のある部門に並ばない（上限なしにだけ並ぶ）。
 */
export function costDivisions(cost: TeamCost): CostDivision[] {
  const fits = (division: keyof typeof COST_CAPS) => {
    const cap = COST_CAPS[division];
    return cost.exact && cost.character <= cap.character && cost.weapon <= cap.weapon && (cap.limitedC6 || cost.limitedC6 === 0);
  };
  return COST_DIVISIONS.filter((division) => division === 'unlimited' || fits(division));
}

/** その編成が合う、いちばん軽い部門。 */
export function lightestDivision(cost: TeamCost): CostDivision {
  return costDivisions(cost)[0] ?? 'unlimited';
}

/**
 * その編成で、その区分に入れるか。
 * `food` がオンの区分に入れるのは、低凸の、凸と精錬の条件を満たす編成だけ。ほかの区分は、編成を問わない。
 * 全部は分かっていなくて決まらなければ null（どう扱うかは、使う側が決める）。
 */
export function teamFitsCategory(category: RecordCategory, cost: TeamCost): boolean | null {
  return category.conditions.food ? cost.lowConstellation : true;
}

/**
 * 「低凸」の札を付けるか。
 * 付けるのは、`anything` がオフの区分で、低凸の、凸と精錬の条件を満たす編成の記録。`anything` がオンの区分（Co-op を含む）には、
 * 付けない。全部は分かっていなくて決まらなければ null。
 */
export function hasLowConstellationTag(category: RecordCategory, cost: TeamCost): boolean | null {
  return category.conditions.anything ? false : cost.lowConstellation;
}
