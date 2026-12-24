// 編成を選ぶ所の、値の替え方（DK-0132）。どれも、もとの値を変えずに、新しい編成を返す。
import type { CharacterBuild, CharacterKey, RecordMode, WeaponKey } from '@eliterundb/domain';
import { personOf } from './names.ts';

export type Members = readonly CharacterBuild[];
/** 持っているキャラの、今の状態。使う側が、手元の記録から作って渡す（buildNow）。 */
export type OwnedBuilds = ReadonlyMap<CharacterKey, CharacterBuild>;

const NO_TALENTS = { normal: null, skill: null, burst: null } as const;
/** だれか、だけが分かる状態。残りは、分からない（null）。 */
export const blank = (character: CharacterKey): CharacterBuild => ({ character, level: null, constellation: null, talents: NO_TALENTS, weapon: null, stats: null, artifacts: null });

/** 持っている状態を引く。元素の決まっていない旅人は、持っている旅人にする。 */
export const ownedOf = (owned: OwnedBuilds | undefined, key: CharacterKey) => owned?.get(key) ?? (key === personOf(key) ? [...(owned?.values() ?? [])].find((build) => personOf(build.character) === key) : undefined);

/** 部品が、持っている状態を、自分から入れてよい所でだけ、それを返す。solo のほかでは、ほかの人のキャラかもしれないので、持っているキャラから選んでいる間だけ。 */
export const autoOwned = (owned: OwnedBuilds | undefined, mode: RecordMode | null, onlyOwned: boolean) => (mode === 'solo' || onlyOwned ? owned : undefined);

const replaced = (team: Members, at: number, build: CharacterBuild): Members => team.map((one, i) => (i === at ? build : one));
/** 凸は、3 と 5 で、天賦のレベルを上げる。そこをまたいだら、前に読んだ天賦の値は、もう合わない。 */
const lifts = (constellation: number | null) => (constellation === null ? null : Number(constellation >= 3) + Number(constellation >= 5));

export function withConstellation(team: Members, at: number, constellation: number | null): Members {
  const was = team[at];
  if (!was || was.constellation === constellation) return team;
  return replaced(team, at, { ...was, constellation, talents: lifts(was.constellation) === lifts(constellation) ? was.talents : NO_TALENTS, stats: null });
}
export function withWeapon(team: Members, at: number, weapon: WeaponKey | null): Members {
  const was = team[at];
  if (!was || (was.weapon?.weapon ?? null) === weapon) return team;
  return replaced(team, at, { ...was, weapon: weapon && { weapon, level: null, refinement: null }, stats: null });
}
export function withRefinement(team: Members, at: number, refinement: number | null): Members {
  const was = team[at];
  if (!was?.weapon || was.weapon.refinement === refinement) return team;
  return replaced(team, at, { ...was, weapon: { ...was.weapon, refinement }, stats: null });
}
/**
 * 旅人の元素を決める。凸と天賦は、元素ごとに別なので、持っている状態が無ければ、「分からない」に戻す。レベル・武器・聖遺物は、その人の物なので残す。
 * 持っている状態を入れるときも、手で替えた武器は残す。owned は、自分から入れてよい所（autoOwned）でだけ渡す。
 */
export function withCharacter(team: Members, at: number, character: CharacterKey, owned?: OwnedBuilds): Members {
  const was = team[at];
  if (!was || was.character === character) return team;
  const own = owned?.get(character);
  if (!own) return replaced(team, at, { ...was, character, constellation: null, talents: NO_TALENTS, stats: null });
  // 凸も武器も分からない席は、だれか、だけを選んだまま。手で替えた物は無い。
  const untouched = (was.constellation === null && !was.weapon) || sameWeapon(was, ownedOf(owned, was.character));
  return replaced(team, at, untouched || sameWeapon(was, own) ? own : { ...own, weapon: was.weapon, stats: null });
}
export const withOwned = (team: Members, at: number, build: CharacterBuild): Members => replaced(team, at, build);
export const without = (team: Members, at: number): Members => team.filter((_, i) => i !== at);
export const again = (team: Members, character: CharacterKey): Members => [...team, blank(character)];

/** 格子で選んだあとの編成。前からいる人の状態は、そのまま。同じキャラが2人いて、格子で外したら、後ろの1人だけを外す。owned は、withCharacter と同じ。 */
export function picked(team: Members, keys: readonly CharacterKey[], owned?: OwnedBuilds): Members {
  // 元素の違う同じ旅人を選ぶと、席の並びはそのままで、1つの席の元素だけが替わる（addPerson）。席の欄で替えたのと、同じにする。
  if (keys.map(personOf).join() === team.map((build) => personOf(build.character)).join()) return keys.reduce((now, key, at) => withCharacter(now, at, key, owned), team);
  const twice = team.findLastIndex((build, i) => !keys.includes(build.character) && team.findIndex((other) => other.character === build.character) < i);
  if (twice >= 0) return without(team, twice);
  const rest = [...team];
  return keys.map((key) => {
    const at = rest.findIndex((build) => build.character === key);
    return (at < 0 ? undefined : rest.splice(at, 1)[0]) ?? ownedOf(owned, key) ?? blank(key);
  });
}

const sameWeapon = (a: CharacterBuild, b: CharacterBuild | undefined) => a.weapon?.weapon === b?.weapon?.weapon && a.weapon?.refinement === b?.weapon?.refinement;
/** 凸・武器・精錬が、持っている状態と同じか。 */
export const sameAs = (a: CharacterBuild, b: CharacterBuild) => a.constellation === b.constellation && sameWeapon(a, b);

/** 席に出ていない所も、全部。 */
const partsOf = ({ level, talents, weapon, stats, artifacts }: CharacterBuild) => [level, talents.normal, talents.skill, talents.burst, weapon?.level ?? null, stats, artifacts];
/**
 * 持っている状態を、入れる意味があるか：席に出ている所（凸・武器・精錬）が違うか、席では分からない所が、持っている状態では分かるとき。
 * ほかの所の値が、違うだけのときは、数えない（前の記録では、そのあと育っていることがある）。
 */
export function canFill(build: CharacterBuild, own: CharacterBuild) {
  const known = partsOf(own);
  return !sameAs(build, own) || partsOf(build).some((part, i) => part === null && known[i] !== null);
}
