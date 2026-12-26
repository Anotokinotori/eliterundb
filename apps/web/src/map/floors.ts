// 階のある場所（地下など）の、選び方（DK-0177）。DOM を使わない、ただの関数。
import type { MapFloors } from '@eliterundb/domain';
import { type Box, isInside, middleSpot, overlaps, type View, scaleOf } from './view.ts';

export type MapFloor = MapFloors['groups'][number]['floors'][number];
/** 階のある場所。`floors` は、上の階から。 */
export interface FloorPlace {
  readonly id: string;
  /** 公式の名前から、階を除いたもの。無ければ、空の文字。 */
  readonly name: string;
  readonly floors: readonly MapFloor[];
  readonly box: Box;
}

/** 場所の枠が、画面で、これより小さければ、階を選ばせない（px）。 */
const NEAR = 96;

/** 階の、短い名前。公式に無ければ、長い名前か、上からの番号。 */
export const floorLabel = ({ short, name }: MapFloor, at: number): string => short || name || `${at + 1}つめ`;

/** 枠のある（どこにあるか分かる）場所だけを、読む。 */
export function placesOf({ groups }: MapFloors): FloorPlace[] {
  return groups.flatMap(({ id, floors }) => {
    const boxes = floors.flatMap(({ box }) => (box === null ? [] : [box]));
    if (boxes.length === 0) return [];
    // 名前は「場所_階」の形。階の短い名前が、終わりに付いているときだけ、除く。
    const names = floors.map(({ name, short }) => (short !== '' && name.endsWith(short) ? name.slice(0, -short.length).replace(/[\s_・-]+$/, '') : name));
    const edge = (at: 0 | 1 | 2 | 3, of: (...all: number[]) => number): number => of(...boxes.map((box) => box[at]));
    return [{ id, name: names.find((name) => name !== '') ?? '', floors, box: [edge(0, Math.min), edge(1, Math.min), edge(2, Math.max), edge(3, Math.max)] as const }];
  });
}

/**
 * いま階を選べる場所。無ければ null。
 * - `box`：板に隠れていない、見える範囲。階を選んである場所（`picked`）は、少しでも見えていれば、どれだけ引いても、選べる（地上へ戻せる）。
 * - ほかは、枠が画面で十分に大きいもののうち、真ん中を含む、いちばん狭いもの。含むものが無ければ、真ん中に、いちばん近いもの。
 */
export function placeNear(places: readonly FloorPlace[], view: View, box: Box, picked: FloorPlace | null): FloorPlace | null {
  if (picked !== null && overlaps(picked.box, box)) return picked;
  let best: { readonly place: FloorPlace; readonly rank: number } | null = null;
  for (const place of places) {
    const [left, top, right, bottom] = place.box;
    if (!overlaps(place.box, box) || Math.max(right - left, bottom - top) * scaleOf(view.zoom) < NEAR) continue;
    const middle = middleSpot(place.box);
    // 真ん中を含むものは、負の数（狭いほど小さい）。
    const rank = isInside(place.box, view) ? -1 / Math.max(1, (right - left) * (bottom - top)) : Math.hypot(middle.x - view.x, middle.y - view.y);
    if (best === null || rank < best.rank) best = { place, rank };
  }
  return best?.place ?? null;
}
