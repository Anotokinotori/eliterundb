// 2つの点の列のあいだで、同じ区間を見つける計算（DK-0209。TIME-DEC-0007・0008・0012・0016）。
//
// 本人の、2つの版か、2つのルートに使う。実走の区間のタイムは、`matchSegments` で、その実走の版の区間に付けてから、ここの答えで、もう1つの版へ引く。
import type { MapPosition } from './map.ts';
import { routeSegments, type RouteStop } from './route.ts';

/** この長さ（ゲームの座標）までの離れは、同じ場所とみる。 */
export const SAME_PLACE = 16;

/**
 * 同じ敵群の並びの、違うところ。
 * - `path`：通る所。`counts`：予定敵数。`next`：次のワープ（片方だけが、ルートの終わりの区間のときも）。
 * - `load`：片方だけが、ルートのはじめの区間（計った長さに、はじまりのロードが入らない）。
 */
export type SegmentDifference = 'path' | 'counts' | 'next' | 'load';

/**
 * 区間1つの、相手。`at`・`among` は、相手の列の、区間の番号（0 から。`routeSegments` の順）。
 * - `same`：同じ区間。`alike`：はじまりのワープと、敵群の並びは同じで、`differs` が違う。
 * - `unclear`：同じ（似ている）区間がいくつもあって、どれか分からない。`none`：無い。
 */
export type SegmentTie =
  | { readonly kind: 'same'; readonly at: number }
  | { readonly kind: 'alike'; readonly at: number; readonly differs: readonly SegmentDifference[] }
  | { readonly kind: 'unclear'; readonly among: readonly number[] }
  | { readonly kind: 'none' };

interface Segment {
  /** はじまりのワープの名前（ワープで始まらない、はじめの区間は null）。 */
  readonly warp: string | null;
  readonly next: string | null;
  readonly isLead: boolean;
  /** 敵群の場所と、通る所の場所を、順に。 */
  readonly groups: readonly MapPosition[];
  readonly path: readonly { readonly at: MapPosition; readonly before: number }[];
  readonly counts: readonly number[];
}

const nameOf = (stop: RouteStop | undefined): string | null => (stop?.kind === 'warp' ? stop.warp : null);

function read(stops: readonly RouteStop[]): Segment[] {
  return routeSegments(stops).map(({ first, last }, index) => {
    const groups: MapPosition[] = [];
    const counts: number[] = [];
    const path: { at: MapPosition; before: number }[] = [];
    for (const stop of stops.slice(first, last + 1)) {
      if (stop.kind === 'via') path.push({ at: stop.at, before: groups.length });
      if (stop.kind !== 'enemyGroup') continue;
      groups.push(stop.at);
      counts.push(stop.plannedCount);
    }
    return { warp: nameOf(stops[first]), next: nameOf(stops[last + 1]), isLead: index === 0, groups, path, counts };
  });
}

const isNear = (a: MapPosition, b: MapPosition, most: number): boolean => a.map === b.map && a.floor === b.floor && Math.hypot(a.x - b.x, a.y - b.y) <= most;

/** はじまりのワープが同じ2つの区間の、違うところ。敵群の並びが違えば null。`most`：同じ場所とみる離れ。 */
function differences(a: Segment, b: Segment, most: number): SegmentDifference[] | null {
  if (a.groups.length !== b.groups.length) return null;
  if (!a.groups.every((at, i) => isNear(at, b.groups[i] as MapPosition, most))) return null;
  const isSamePath = a.path.length === b.path.length && a.path.every(({ at, before }, i) => before === b.path[i]?.before && isNear(at, b.path[i].at, most));
  const differs: SegmentDifference[] = [];
  if (!isSamePath) differs.push('path');
  if (a.counts.some((count, i) => count !== b.counts[i])) differs.push('counts');
  if (a.next !== b.next) differs.push('next');
  if (a.isLead !== b.isLead) differs.push('load');
  return differs;
}

/** 見る順：ぴったり同じ → 離れを許して同じ → 似ている。前の段で組にした区間は、あとの段では見ない。 */
const TIERS: readonly { readonly most: number; readonly isAlike: boolean }[] = [
  { most: 0, isAlike: false },
  { most: SAME_PLACE, isAlike: false },
  { most: SAME_PLACE, isAlike: true },
];

/** 名前ごとに、番号を集める。 */
function gather<Key>(pairs: Iterable<readonly [Key, number]>): Map<Key, number[]> {
  const lists = new Map<Key, number[]>();
  for (const [key, at] of pairs) {
    const list = lists.get(key);
    if (list === undefined) lists.set(key, [at]);
    else list.push(at);
  }
  return lists;
}

/**
 * `to` の区間ごとの、`from` の中の相手（`to` の区間の順）。
 * 同じ区間がいくつもあるときは、両方に同じ数だけあれば、順に組にする。数が違えば、決めずに `unclear`。
 * 似ている区間は、どちらから見ても1つだけのときに、組にする。
 */
export function tieSegments(from: readonly RouteStop[], to: readonly RouteStop[]): readonly SegmentTie[] {
  const theirs = read(from);
  const ours = read(to);
  const ties = new Map<number, SegmentTie>();
  const taken = new Set<number>();
  const sharing = gather(theirs.map(({ warp }, i) => [warp, i] as const));

  for (const { most, isAlike } of TIERS) {
    // 組になりうる相手を、両方から引けるようにする。前の段で、どれか分からなかった区間も、残しておく（同じ相手に当たった区間も、分からないので）。
    const fits = new Map<number, number[]>();
    ours.forEach((our, j) => {
      if (ties.has(j) && ties.get(j)?.kind !== 'unclear') return;
      const found = (sharing.get(our.warp) ?? []).filter((i) => {
        const differs = taken.has(i) ? null : differences(theirs[i] as Segment, our, most);
        return differs !== null && (isAlike || differs.length === 0);
      });
      if (found.length > 0) fits.set(j, found);
    });
    const back = gather([...fits].flatMap(([j, found]) => found.map((i) => [i, j] as const)));

    // つながったかたまりごとに決める。
    for (const start of fits.keys()) {
      if (ties.has(start)) continue;
      const js = new Set([start]);
      const is = new Set<number>();
      for (const j of js) {
        for (const i of fits.get(j) ?? []) {
          if (is.has(i)) continue;
          is.add(i);
          for (const other of back.get(i) ?? []) js.add(other);
        }
      }
      const isEven = isAlike ? is.size === 1 && js.size === 1 : is.size === js.size && [...js].every((j) => fits.get(j)?.length === is.size);
      const isSure = isEven && ![...js].some((j) => ties.has(j));
      const order = [...is].toSorted((a, b) => a - b);
      [...js].toSorted((a, b) => a - b).forEach((j, k) => {
        const at = order[k] as number;
        if (ties.has(j)) return;
        if (!isSure) ties.set(j, { kind: 'unclear', among: fits.get(j) ?? [] });
        else if (!isAlike) ties.set(j, { kind: 'same', at });
        else ties.set(j, { kind: 'alike', at, differs: differences(theirs[at] as Segment, ours[j] as Segment, most) ?? [] });
      });
      if (isSure) for (const i of is) taken.add(i);
    }
  }
  return ours.map((_, j) => ties.get(j) ?? { kind: 'none' });
}
