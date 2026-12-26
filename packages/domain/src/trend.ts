// 公開の記録から、何が、どのくらい使われているかを出す計算（DK-0170。ECO-DEC-0003・0004、TIME-DEC-0017@r2、UI-DEC-0053@r2、AI-DEC-0004@r2、
// DATA-DEC-0020、OPS-DEC-0019@r2）。
//
// - もとは、サーバーの一覧の答え（ranking.ts の `RecordList`）と、集計に使う分の答え（`PartsList`。DK-0171）だけ。画面と、AI との接続は、同じ
//   ここの計算を使う。サーバーは、結果を持たない。
// - 出すのは、使っている人の割合。使いやすさ・速さのことは、何も言わない。
// - 記録の重みは、走った日からの日数で決まり、`HALF_LIFE_DAYS` ごとに半分になる。走った日の無い記録は、数えない。
// - 1人の中では、記録の重みで分け合う（何回走っても、1人ぶん）。人の重みは、その人の、いちばん新しい記録の重み。
//   割合 ＝ Σ（人の重み × その人の、使った記録の重みの和 ÷ 全部の重みの和）÷ Σ（人の重み）
// - 重みが `RECENT_WEIGHT` 以上の記録が、「このごろ」の記録。このごろの記録のある人が、`ENOUGH_PEOPLE` より少なければ、割合を出さずに、
//   `few` を返す。答えに付ける人の数（`people`）も、このごろの記録で数える。
// - 時刻は、外から渡す。渡したものは、書き換えない。投げない。重みを整数で持つので、記録を並べる順では、答えが変わらない。
import { has, hasNot, type Computed } from './basis.ts';
import type { ArtifactSetCount } from './build.ts';
import type { RecordRules } from './category.ts';
import type { ArtifactSetKey, CharacterKey, WeaponKey } from './game.ts';
import { gather, type Mark } from './gather.ts';
import type { FloorId, MapId, MapPosition, WarpPointId } from './map.ts';
import { isWhole, type ListedRecord, type RecordList } from './ranking.ts';
import type { RouteVersionId } from './id.ts';
import { DAY_MS, type EpochMs, runDateOf } from './time.ts';
import { TSURUMI_SPOTS, tsurumiPatternAt, type TsurumiLayout, type TsurumiPattern, type TsurumiSpot } from './tsurumi.ts';

// 数の決め方は、DK-0170。どれも、あとから替えられる。
const USUAL_DAYS = 84;
/** 重みが半分になる日数。物ごとに持つ。 */
export const HALF_LIFE_DAYS = { characters: USUAL_DAYS, teams: USUAL_DAYS, pairs: USUAL_DAYS, weapons: USUAL_DAYS, sets: USUAL_DAYS, warps: USUAL_DAYS, places: USUAL_DAYS, tsurumi: USUAL_DAYS } as const;
type Kind = keyof typeof HALF_LIFE_DAYS;
/** 「このごろ」とする、記録の重みの下限（半減期の2つ分）。 */
export const RECENT_WEIGHT = 1 / 4;
/** 割合を出すのに要る、このごろ走っている人の数。 */
export const ENOUGH_PEOPLE = 3;
/** 敵群の点を、同じ場所とする近さ（ゲームの座標。DK-0111）。 */
export const PLACE_RADIUS = 25;

/**
 * 1件の記録の、集計に使う分（一覧に無い、3つ）。
 * - `sets`：聖遺物の、セットごとの数。編成の並びと、同じ順・同じ数。分からない人は null。聖遺物などを出していない記録では、全体が null。
 * - `tsurumi`：鶴観の配置。出していなければ null。
 * - `route`：使った公開ルートの版。出していなければ null。
 */
export type ListedParts = {
  readonly id: string;
  readonly sets: readonly (readonly ArtifactSetCount[] | null)[] | null;
  readonly tsurumi: TsurumiLayout | null;
  readonly route: RouteVersionId | null;
};
/** 公開ルートの版の、集計に使う点：ワープと、敵群の場所（整数に丸めてある）。 */
export type RouteMarks = {
  readonly id: RouteVersionId;
  readonly warps: readonly (readonly [map: MapId, warp: WarpPointId])[];
  readonly groups: readonly (readonly [map: MapId, floor: FloorId | null, x: number, y: number])[];
};
/**
 * 集計に使う分の、1回の答え。`after`・`next` は、一覧（`RecordListPage`）と同じ。
 * - `records`：どれも出していない記録は、入らない。
 * - `routes`：この回の記録が使った、見せる版（1つの回の中では、1回ずつ）。
 */
export type PartsListPage = { readonly records: readonly ListedParts[]; readonly routes: readonly RouteMarks[]; readonly after: string | null; readonly next: string | null };

declare const WHOLE: unique symbol;
/** 全部のページをそろえた、集計に使う分（記録の番号・版の番号から引く。一覧の記録とは、番号で合わせる）。 */
export type PartsList = { readonly records: ReadonlyMap<string, ListedParts>; readonly routes: ReadonlyMap<string, RouteMarks>; readonly [WHOLE]: true };
/** 受け取ったページ（聞いた順）を、1つにする。そろっていなければ、null。 */
export function partsListOf(pages: readonly PartsListPage[]): PartsList | null {
  if (!isWhole(pages)) return null;
  const byId = <One extends { readonly id: string }>(all: readonly One[]) => new Map<string, One>(all.map((one) => [one.id, one]));
  return { records: byId(pages.flatMap((page) => page.records)), routes: byId(pages.flatMap((page) => page.routes)) } as unknown as PartsList;
}

declare const FOR_AI: unique symbol;
/**
 * AI に渡す集計の、もと：ほかの場所から読んだ記録（`source`）を除いた一覧。
 * 型が止めるのは、除く前の一覧の、渡し間違いだけ。この型の値を広げて `records` を差し替えた物も、型には合うので、一覧は、ここを通した物をそのまま渡す。
 */
export type RecordListForAi = RecordList & { readonly [FOR_AI]: true };
export const recordListForAi = (list: RecordList): RecordListForAi => ({ ...list, records: list.records.filter(({ source }) => source === null) }) as unknown as RecordListForAi;

declare const FROM: unique symbol;
/** 計算の答え。`few`：まだ足りない。`From` は、もとにした一覧。 */
export type Trend<Answer, From extends RecordList = RecordList> = Computed<Answer, 'few'> & { readonly [FROM]: From };
/** AI に渡してよい答え。`recordListForAi` を通した一覧から計算したものだけが、この型になる。 */
export type TrendForAi<Answer> = Trend<Answer, RecordListForAi>;

/** 使われている物の1つ。`share` は、使っている人の割合（0〜1）。`people` は、このごろの記録で使った人の数（昔の記録にしか無い物は、0）。 */
export type Use<What> = { readonly what: What; readonly share: number; readonly people: number };
/** 使われている物の並び（割合の大きい順）。`people` は、もとにした人のうち、このごろの記録のある人の数。 */
export type Uses<What> = { readonly people: number; readonly uses: readonly Use<What>[] };

/** 重みの 1。 */
const ONE = 2 ** 30;
const isRecent = (weight: number): boolean => weight >= ONE * RECENT_WEIGHT;
/** もとにする記録と、このごろの記録のある人の数。`weight` は、その記録が、全体の中で持つ重み（1 以上。0 になるほど軽い記録は、入らない）。 */
type Crowd = { readonly runs: readonly { readonly record: ListedRecord; readonly weight: number; readonly recent: boolean }[]; readonly people: number };

function crowdOf(records: readonly ListedRecord[], now: EpochMs, kind: Kind): Crowd | null {
  const today = Date.parse(runDateOf(now));
  const weights = new Map<string, { all: number; latest: number }>();
  const runs = records.flatMap((record) => {
    if (record.summary.date === null) return [];
    const days = Math.max(0, today - Date.parse(record.summary.date)) / DAY_MS;
    const own = Math.round(ONE * 2 ** (-days / HALF_LIFE_DAYS[kind]));
    if (own === 0) return [];
    for (const { id } of record.runners) {
      const { all, latest } = weights.get(id) ?? { all: 0, latest: 0 };
      weights.set(id, { all: all + own, latest: Math.max(latest, own) });
    }
    return [{ record, own }];
  });
  const people = [...weights.values()].filter(({ latest }) => isRecent(latest)).length;
  if (people < ENOUGH_PEOPLE) return null;
  const weightOf = (own: number, id: string): number => {
    const { all, latest } = weights.get(id) ?? { all: 1, latest: 0 };
    return Math.round((latest * own) / all);
  };
  const weighed = runs.map(({ record, own }) => ({ record, weight: record.runners.reduce((sum, { id }) => sum + weightOf(own, id), 0), recent: isRecent(own) }));
  return { runs: weighed.filter(({ weight }) => weight > 0), people };
}

/** 記録ごとに使った物（`usedIn`。名前と、物）から、割合を出す。並びは、割合 → このごろ使った人の数 → 名前。 */
function usesOf<What>({ runs, people }: Crowd, usedIn: (record: ListedRecord) => Iterable<readonly [name: string, what: What]>): Uses<What> {
  const found = new Map<string, { readonly what: What; weight: number; readonly who: Set<string> }>();
  let all = 0;
  for (const { record, weight, recent } of runs) {
    all += weight;
    for (const [name, what] of new Map(usedIn(record))) {
      const one = found.get(name) ?? { what, weight: 0, who: new Set<string>() };
      one.weight += weight;
      if (recent) for (const { id } of record.runners) one.who.add(id);
      found.set(name, one);
    }
  }
  const uses = [...found].map(([name, { what, weight, who }]) => ({ name, what, share: Math.round((weight / all) * 1e6) / 1e6, people: who.size }));
  uses.sort((a, b) => b.share - a.share || b.people - a.people || (a.name < b.name ? -1 : 1));
  return { people, uses: uses.map(({ what, share, people: users }) => ({ what, share, people: users })) };
}

const answer = <Answer, From extends RecordList>(crowd: Crowd | null, made: (crowd: Crowd) => Answer): Trend<Answer, From> => (crowd === null ? hasNot('few') : has(made(crowd))) as Trend<Answer, From>;

/** いつもの決まりか：今の決まりで、淵下宮・世界ランク8・なんでもあり の、どれでもない。 */
export const isUsual = (rules: RecordRules): boolean => rules.kind === 'current' && !rules.category.conditions.enkanomiya && !rules.category.conditions.wl8 && !rules.category.conditions.anything;
/** 編成の側の計算で、数える記録を選ぶもの。省くと、いつもの決まりだけ。 */
export type RulesWanted = (rules: RecordRules) => boolean;

/** 編成の分かっている記録と、その編成のキャラ（重ならない。名前の順）。 */
const membersOf = ({ summary }: ListedRecord): CharacterKey[] => [...new Set(summary.team?.map(({ character }) => character))].sort();
const withTeam = (list: RecordList, wanted: RulesWanted): readonly ListedRecord[] => list.records.filter(({ summary }) => summary.team !== null && wanted(summary.rules));

/** キャラ。もとは、編成の分かっている記録のある人。 */
export const characterTrend = <From extends RecordList>(list: From, now: EpochMs, wanted: RulesWanted = isUsual): Trend<Uses<CharacterKey>, From> =>
  answer(crowdOf(withTeam(list, wanted), now, 'characters'), (crowd) => usesOf(crowd, (record) => membersOf(record).map((key) => [key, key])));

/** 編成（席の順は、見ない）。もとは、`characterTrend` と同じ。 */
export const teamTrend = <From extends RecordList>(list: From, now: EpochMs, wanted: RulesWanted = isUsual): Trend<Uses<readonly CharacterKey[]>, From> =>
  answer(crowdOf(withTeam(list, wanted), now, 'teams'), (crowd) =>
    usesOf(crowd, (record) => {
      const team = membersOf(record);
      return [[team.join(' '), team]];
    }),
  );

/** 同じ編成に入った、キャラの2人組。もとは、`characterTrend` と同じ。 */
export const pairTrend = <From extends RecordList>(list: From, now: EpochMs, wanted: RulesWanted = isUsual): Trend<Uses<readonly [CharacterKey, CharacterKey]>, From> =>
  answer(crowdOf(withTeam(list, wanted), now, 'pairs'), (crowd) =>
    usesOf(crowd, (record) => {
      const team = membersOf(record);
      return team.flatMap((one, at) => team.slice(at + 1).map((other) => [`${one} ${other}`, [one, other]] as const));
    }),
  );

/** そのキャラの武器。もとは、そのキャラを使い、武器の分かっている記録のある人。 */
export function weaponTrend<From extends RecordList>(list: From, now: EpochMs, character: CharacterKey, wanted: RulesWanted = isUsual): Trend<Uses<WeaponKey>, From> {
  const held = ({ summary }: ListedRecord): WeaponKey[] => summary.team?.flatMap((member) => (member.character === character && member.weapon !== null ? [member.weapon.weapon] : [])) ?? [];
  const records = withTeam(list, wanted).filter((record) => held(record).length > 0);
  return answer(crowdOf(records, now, 'weapons'), (crowd) => usesOf(crowd, (record) => held(record).map((key) => [key, key])));
}

/** 効いているセット（4つか、2つ）。1つも無ければ、空。 */
export type SetsInUse = readonly { readonly set: ArtifactSetKey; readonly count: 2 | 4 }[];
const setsInUse = (counts: readonly ArtifactSetCount[]): SetsInUse =>
  counts.flatMap(({ set, count }) => (count >= 2 ? [{ set, count: count >= 4 ? (4 as const) : (2 as const) }] : [])).sort((a, b) => (a.set < b.set ? -1 : 1));

/** そのキャラの、聖遺物のセットの組み合わせ。もとは、そのキャラを使い、着けていた聖遺物を出している記録のある人。 */
export function setTrend<From extends RecordList>(list: From, parts: PartsList, now: EpochMs, character: CharacterKey, wanted: RulesWanted = isUsual): Trend<Uses<SetsInUse>, From> {
  const worn = ({ id, summary }: ListedRecord): SetsInUse[] =>
    summary.team?.flatMap((member, seat) => {
      const counts = member.character === character ? parts.records.get(id)?.sets?.[seat] : null;
      return counts ? [setsInUse(counts)] : [];
    }) ?? [];
  const records = withTeam(list, wanted).filter((record) => worn(record).length > 0);
  return answer(crowdOf(records, now, 'sets'), (crowd) => usesOf(crowd, (record) => worn(record).map((sets) => [sets.map(({ set, count }) => `${set}:${count}`).join(' '), sets])));
}

/** その記録が使った、見せるルートの点。 */
const marksOf = (parts: PartsList, { id }: ListedRecord): RouteMarks | null => parts.routes.get(parts.records.get(id)?.route ?? '') ?? null;
/** その地図に、ワープか敵群のあるルートを使った記録（決まりは、問わない）。 */
const through = (list: RecordList, parts: PartsList, map: MapId): readonly ListedRecord[] =>
  list.records.filter((record) => {
    const marks = marksOf(parts, record);
    return marks !== null && [...marks.warps, ...marks.groups].some(([on]) => on === map);
  });

/** その地図のワープ。もとは、その地図を通る公開ルートのある人。 */
export const warpTrend = <From extends RecordList>(list: From, parts: PartsList, now: EpochMs, map: MapId): Trend<Uses<WarpPointId>, From> =>
  answer(crowdOf(through(list, parts, map), now, 'warps'), (crowd) => usesOf(crowd, (record) => marksOf(parts, record)?.warps.flatMap(([on, warp]) => (on === map ? [[warp, warp] as const] : [])) ?? []));

/** その地図の、敵群の点を、近いものどうしまとめた場所（階が違えば、別の場所）。もとは、`warpTrend` と同じ。 */
export const placeTrend = <From extends RecordList>(list: From, parts: PartsList, now: EpochMs, map: MapId): Trend<Uses<MapPosition>, From> =>
  answer(crowdOf(through(list, parts, map), now, 'places'), (crowd) => {
    // 点の持ち主は、版（同じ版を使った記録は、まとめて1つ）。
    const routes = new Map<RouteMarks, { readonly of: number; weight: number; readonly places: [name: string, at: MapPosition][] }>();
    for (const { record, weight } of crowd.runs) {
      const marks = marksOf(parts, record);
      if (marks === null) continue;
      const route = routes.get(marks) ?? { of: routes.size, weight: 0, places: [] };
      route.weight += weight;
      routes.set(marks, route);
    }
    const floors = new Map<FloorId | null, Mark[]>();
    for (const [{ groups }, { of }] of routes) {
      for (const [on, floor, x, y] of groups) {
        if (on !== map) continue;
        const marks = floors.get(floor) ?? [];
        marks.push({ x, y, of });
        floors.set(floor, marks);
      }
    }
    const owners = [...routes.values()];
    const weights = owners.map(({ weight }) => weight);
    for (const [floor, marks] of floors) for (const { x, y, of } of gather(marks, weights, PLACE_RADIUS)) for (const owner of of) owners[owner]?.places.push([`${floor} ${x} ${y}`, { map, floor, x, y }]);
    return usesOf(crowd, (record) => {
      const marks = marksOf(parts, record);
      return marks === null ? [] : (routes.get(marks)?.places ?? []);
    });
  });

/** 使われている物の並びと、いちばん使われている物（`most`。割合のいちばん大きい物。使った人が、前の記録の人も数えて1人だけか、次の物と割合が並んでいれば、null）。 */
type Most<What> = { readonly most: What | null; readonly uses: readonly Use<What>[] };
/** 鶴観の配置。`layout` は、10 の地点の全部が同じ配置を、1つの物と数えたもの。`spots` は、地点ごとの、配置の種類。 */
export type TsurumiTrend = { readonly people: number; readonly layout: Most<TsurumiLayout>; readonly spots: Readonly<Record<TsurumiSpot, Most<TsurumiPattern>>> };
/** 鶴観の配置。もとは、配置を出している記録のある人（決まりは、問わない）。 */
export function tsurumiTrend<From extends RecordList>(list: From, parts: PartsList, now: EpochMs): Trend<TsurumiTrend, From> {
  const layoutOf = ({ id }: ListedRecord): TsurumiLayout | null => parts.records.get(id)?.tsurumi ?? null;
  return answer(crowdOf(list.records.filter((record) => layoutOf(record) !== null), now, 'tsurumi'), (crowd) => {
    const mostOf = <What extends string>(partOf: (layout: TsurumiLayout) => What): Most<What> => {
      const partIn = (record: ListedRecord): What | null => {
        const layout = layoutOf(record);
        return layout === null ? null : partOf(layout);
      };
      const { uses } = usesOf(crowd, (record) => {
        const part = partIn(record);
        return part === null ? [] : [[part, part] as const];
      });
      const [first, second] = uses;
      if (first === undefined || first.share === second?.share) return { most: null, uses };
      const users = new Set(crowd.runs.flatMap(({ record }) => (partIn(record) === first.what ? record.runners.map(({ id }) => id) : [])));
      return { most: users.size > 1 ? first.what : null, uses };
    };
    const spots = Object.fromEntries(TSURUMI_SPOTS.map((spot) => [spot, mostOf((layout) => tsurumiPatternAt(layout, spot))])) as TsurumiTrend['spots'];
    return { people: crowd.people, layout: mostOf((layout) => layout), spots };
  });
}
